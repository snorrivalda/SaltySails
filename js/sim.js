// Tactics & weather simulator for teaching. Pure functions — no DOM.
//
// Everything runs in the course's own flat frame: u = NM upwind (along the
// course axis, which is the wind direction at the start), v = NM to the right
// looking upwind. Angles are relative to that axis: 0 = wind straight down the
// course, + = veered (shifted right / clockwise), − = backed. Time t is in
// minutes from the start gun. Speeds in knots.
//
// Port tack = wind over the port side: heading = wind + A, the boat moves to the
// right. Starboard: heading = wind − A, moves left. A is the tacking angle
// upwind and the gybing angle downwind, so the same rules work on runs.

import { angleDiff, pointOf, GATES, finishLine } from './race.js';
import { LOCAL_SCENARIOS, toLocalScenario, channelWind, hillGusts } from './local-waters.js';

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (x) => {
  x = clamp(x, 0, 1);
  return x * x * (3 - 2 * x);
};
const dist = (a, b) => Math.hypot(a.u - b.u, a.v - b.v);
const brgTo = (a, b) => deg(Math.atan2(b.v - a.v, b.u - a.u));

/** Small seeded random generator so a scenario plays out the same every time. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Course frame
// ---------------------------------------------------------------------------

/** Local frame centred on `origin`, with u pointing towards bearing `axis`. */
export function makeFrame(origin, axis) {
  const kx = 60 * Math.cos(rad(origin.lat));
  const s = Math.sin(rad(axis));
  const c = Math.cos(rad(axis));
  // (east, north) -> (u, v) is [[s, c], [c, −s]], which is its own inverse.
  return {
    origin,
    axis,
    toLocal(p) {
      const x = (p.lon - origin.lon) * kx;
      const y = (p.lat - origin.lat) * 60;
      return { u: x * s + y * c, v: x * c - y * s };
    },
    toLatLon({ u, v }) {
      const x = u * s + v * c;
      const y = u * c - v * s;
      return { lat: origin.lat + y / 60, lon: origin.lon + x / kx };
    },
  };
}

/** Course marks and sequence in the local frame; W is the half-width scale of the race area. */
export function courseGeometry(course) {
  const start = pointOf(course, 'START');
  const frame = makeFrame(start, course.twd);
  const marks = {};
  for (const [id, m] of Object.entries(course.marks)) marks[id] = { id, name: m.name, ...frame.toLocal(m) };
  const pts = course.sequence.map((id) => frame.toLocal(pointOf(course, id)));
  const uMax = Math.max(...pts.map((p) => p.u), 0.3);
  const uMin = Math.min(...pts.map((p) => p.u), 0);
  const legNm = uMax - uMin;
  return { frame, marks, sequence: course.sequence.slice(), uMin, uMax, W: Math.max(0.2, legNm * 0.5) };
}

// ---------------------------------------------------------------------------
// Boat speed
// ---------------------------------------------------------------------------

/**
 * Simple polar from the boat's targets (race.js BOAT_PRESETS), which are taken
 * as the numbers for about 12 kn of wind. Too close to the wind the boat slows
 * sharply; dead downwind it is slower than at the gybing angle, so the best VMG
 * is at the target angles.
 */
export function boatSpeed(twa, tws, boat) {
  const a = Math.abs(twa);
  let v;
  if (a <= 15) v = 0;
  else if (a < boat.tackTwa) v = boat.upSpeed * ((a - 15) / (boat.tackTwa - 15)) ** 1.5;
  else if (a <= 90) v = boat.upSpeed + ((boat.reachSpeed - boat.upSpeed) * (a - boat.tackTwa)) / (90 - boat.tackTwa);
  else if (a <= boat.gybeTwa) v = boat.reachSpeed + ((boat.downSpeed - boat.reachSpeed) * (a - 90)) / (boat.gybeTwa - 90);
  else v = boat.downSpeed * (1 - (0.4 * (a - boat.gybeTwa)) / (180 - boat.gybeTwa));
  return v * windFactor(a, tws, boat);
}

/** Linear interpolation in a [[x, y], ...] table. */
const interp = (table, x) => {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++)
    if (x <= table[i][0]) {
      const [x0, y0] = table[i - 1];
      const [x1, y1] = table[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  return table[table.length - 1][1];
};

/**
 * How the boat's speed scales with the wind strength (1 at 12 kn). Boats with
 * their own curves use the upwind one up to a beam reach and the downwind one
 * from 110° (blended between); others get a generic curve.
 */
export function windFactor(twa, tws, boat) {
  if (!boat.windUp) return Math.min(1.1, Math.max(0, tws / 12) ** 0.6);
  const up = interp(boat.windUp, tws);
  const down = interp(boat.windDown ?? boat.windUp, tws);
  const f = Math.min(1, Math.max(0, (Math.abs(twa) - 90) / 20));
  return up * (1 - f) + down * f;
}

// ---------------------------------------------------------------------------
// Strategies and lesson scenarios
// ---------------------------------------------------------------------------

export const STRATEGIES = {
  left: { label: 'Goes left', color: '#e63946', short: 'L', tip: 'Sails to the left side of the course, tacks on the layline.' },
  right: { label: 'Goes right', color: '#2a9d8f', short: 'R', tip: 'Sails to the right side of the course, tacks on the layline.' },
  middle: { label: 'Stays in the middle', color: '#f4a261', short: 'M', tip: 'Plays the shifts but never strays far from the middle.' },
  shifts: { label: 'Plays the shifts', color: '#9b5de5', short: 'S', tip: 'Always sails the tack that points closest to the mark (tacks on headers).' },
  pressure: { label: 'Looks for more wind', color: '#00b4d8', short: 'P', tip: 'Heads for the side with more wind; otherwise plays the shifts.' },
  current: { label: 'Plays the current', color: '#3a86ff', short: 'C', tip: 'Heads for the side where the current helps most (or hurts least); otherwise plays the shifts.' },
  puffs: { label: 'Reads the puffs', color: '#06d6a0', short: 'W', tip: 'Looks upwind along both tacks and sails the one that leads into more wind on a lift.' },
  pin: { label: 'Pin end', color: '#e63946', short: 'P', tip: 'Starts at the pin (left) end, on time.', start: { f: 0.08, late: 0, early: 0 } },
  boatEnd: { label: 'Committee-boat end', color: '#2a9d8f', short: 'B', tip: 'Starts at the committee-boat (right) end, on time.', start: { f: 0.92, late: 0, early: 0 } },
  midline: { label: 'Middle, on time', color: '#f4a261', short: 'M', tip: 'Starts in the middle of the line, on time.', start: { f: 0.5, late: 0, early: 0 } },
  late: { label: 'Middle, late', color: '#9b5de5', short: 'L', tip: 'Starts in the middle but 15 seconds late.', start: { f: 0.38, late: 15, early: 0 } },
  early: { label: 'Too early (OCS)', color: '#00b4d8', short: 'X', tip: 'Crosses the line before the gun and has to go back.', start: { f: 0.65, late: 0, early: 10 } },
  user: { label: 'You', color: '#ff006e', short: '★', tip: 'You decide when to tack and gybe.', start: { f: 0.25, late: 0, early: 0 } },
};

/** Boats raced in a scenario unless it says otherwise. */
export const RACE_FLEET = ['left', 'right', 'middle', 'shifts', 'pressure', 'current'];

/**
 * Your boat: extra time (s) after a tack or gybe to get back on course and up to
 * speed, by efficiency 0–1. 50% and better: none beyond what the computer boats
 * take; below that it grows to about 5 minutes at 0% (25%: about 1¼ min).
 */
export function recoverSec(eff) {
  const e = clamp(eff, 0, 1);
  return e >= 0.5 ? 0 : 300 * ((0.5 - e) / 0.5) ** 2;
}

/** Inshore version of a lesson: bigger shifts and pressure differences (strength 0–1). */
export function amplify(sc, ins) {
  const w = sc.wind;
  const k = 1 + 0.8 * ins;
  const wind = {
    ...w,
    osc: w.osc ? { ...w.osc, amp: w.osc.amp * k } : { amp: 6 * ins, period: 4 },
    ...(w.side ? { side: { ...w.side, kn: w.side.kn * k, deg: (w.side.deg || 0) * k } } : {}),
    ...(w.puffs ? { puffs: { ...w.puffs, kn: w.puffs.kn * (1 + 0.5 * ins), deg: w.puffs.deg * k } } : {}),
    ...(w.trendDeg ? { trendDeg: w.trendDeg * (1 + 0.4 * ins), trendMin: (w.trendMin || 40) * (1 - 0.5 * ins) } : {}),
  };
  return { ...sc, wind, inshore: ins };
}

/**
 * Sample the land on a grid around the course (course frame, NM): land tests,
 * and for sea cells the distance to the nearest land and the direction out to
 * sea (a chamfer distance transform, so it's quick).
 */
export function landGrid(landFn, geom) {
  const pad = 0.45;
  const u0 = geom.uMin - pad;
  const u1 = geom.uMax + pad;
  const vMax = 2 * geom.W + pad;
  const C = Math.max(0.008, Math.max(u1 - u0, 2 * vMax) / 260);
  const nu = Math.ceil((u1 - u0) / C) + 1;
  const nv = Math.ceil((2 * vMax) / C) + 1;
  const L = new Uint8Array(nu * nv);
  let any = false;
  for (let i = 0; i < nu; i++)
    for (let j = 0; j < nv; j++)
      if (landFn(u0 + i * C, -vMax + j * C)) {
        L[i * nv + j] = 1;
        any = true;
      }
  // distance (in cells) to the nearest land cell: two chamfer passes
  const D = new Float32Array(nu * nv).fill(1e9);
  for (let k = 0; k < L.length; k++) if (L[k]) D[k] = 0;
  const R2 = Math.SQRT2;
  const relax = (i, j, di, dj, w) => {
    const a = i + di;
    const b = j + dj;
    if (a < 0 || b < 0 || a >= nu || b >= nv) return;
    const c = D[a * nv + b] + w;
    if (c < D[i * nv + j]) D[i * nv + j] = c;
  };
  if (any) {
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++) {
        relax(i, j, -1, 0, 1);
        relax(i, j, 0, -1, 1);
        relax(i, j, -1, -1, R2);
        relax(i, j, -1, 1, R2);
      }
    for (let i = nu - 1; i >= 0; i--)
      for (let j = nv - 1; j >= 0; j--) {
        relax(i, j, 1, 0, 1);
        relax(i, j, 0, 1, 1);
        relax(i, j, 1, 1, R2);
        relax(i, j, 1, -1, R2);
      }
  }
  const fields = new Map();
  const cell = (u, v) => {
    const i = Math.round((u - u0) / C);
    const j = Math.round((v + vMax) / C);
    return i < 0 || j < 0 || i >= nu || j >= nv ? -1 : i * nv + j;
  };
  return {
    any,
    isLand(u, v) {
      const k = cell(u, v);
      return k < 0 ? !!landFn(u, v) : L[k] === 1;
    },
    /** Distance (NM) to the nearest land and the direction out to sea (course-frame angle), or null. */
    shore(u, v) {
      if (!any) return null;
      const k = cell(u, v);
      if (k < 0 || L[k] || D[k] > 1e8) return null;
      const i = Math.floor(k / nv);
      const j = k % nv;
      const at = (a, b) => (a < 0 || b < 0 || a >= nu || b >= nv ? D[k] : D[a * nv + b]);
      const gu = at(i + 1, j) - at(i - 1, j);
      const gv = at(i, j + 1) - at(i, j - 1);
      if (!gu && !gv) return null;
      return { d: D[k] * C, out: deg(Math.atan2(gv, gu)) };
    },
    /**
     * The way round the land: if land lies between `from` and `to`, the farthest
     * point along the shortest sea route to `to` that can be seen from `from`
     * (sail for that, then the next); null when the way is clear.
     */
    via(from, to) {
      if (!any || clear(from, to)) return null;
      const kt = sea(cell(to.u, to.v));
      const kf = sea(cell(from.u, from.v));
      if (kt < 0 || kf < 0) return null;
      const F = field(kt);
      if (!(F[kf] < Infinity)) return { cut: true }; // no way round by sea (at the chart's detail)
      let k = kf;
      let best = null;
      for (let s = 0; s < 4 * (nu + nv); s++) {
        const i = Math.floor(k / nv);
        const j = k % nv;
        let next = -1;
        for (const [di, dj] of NB) {
          const a = i + di;
          const b = j + dj;
          if (a < 0 || b < 0 || a >= nu || b >= nv) continue;
          const n = a * nv + b;
          if (F[n] < (next < 0 ? F[k] : F[next])) next = n;
        }
        if (next < 0) break;
        k = next;
        const p = pt(k);
        if (clear(from, p)) best = p;
        else if (best) break;
      }
      return best ?? pt(k);
    },
  };

  /** The cell itself if it is water, else the nearest water cell within ~4 cells (a mark or a boat right by the shore). */
  function sea(k) {
    if (k < 0 || !L[k]) return k;
    const i = Math.floor(k / nv);
    const j = k % nv;
    let best = -1;
    let bd = Infinity;
    for (let di = -4; di <= 4; di++)
      for (let dj = -4; dj <= 4; dj++) {
        const a = i + di;
        const b = j + dj;
        if (a < 0 || b < 0 || a >= nu || b >= nv || L[a * nv + b]) continue;
        const d = di * di + dj * dj;
        if (d < bd) [bd, best] = [d, a * nv + b];
      }
    return best;
  }
  function pt(k) {
    return { u: u0 + Math.floor(k / nv) * C, v: -vMax + (k % nv) * C };
  }
  /** Open water all the way from a to b (checked every half cell)? */
  function clear(a, b) {
    const n = Math.ceil(Math.hypot(b.u - a.u, b.v - a.v) / (C / 2));
    for (let s = 1; s < n; s++) {
      const k = cell(a.u + ((b.u - a.u) * s) / n, a.v + ((b.v - a.v) * s) / n);
      if (k >= 0 && L[k]) return false;
    }
    return true;
  }
  /** Sea distance (cells) to the cell k0, round the land (Dijkstra; kept per target). */
  function field(k0) {
    let F = fields.get(k0);
    if (F) return F;
    F = new Float32Array(nu * nv).fill(Infinity);
    // binary min-heap in typed arrays (cost, cell): no garbage, fast on a phone
    let cap = 4096;
    let hc = new Float32Array(cap);
    let hk = new Int32Array(cap);
    let size = 0;
    const push = (c, n) => {
      if (size === cap) {
        cap *= 2;
        const c2 = new Float32Array(cap);
        const k2 = new Int32Array(cap);
        c2.set(hc);
        k2.set(hk);
        hc = c2;
        hk = k2;
      }
      let x = size++;
      while (x > 0) {
        const y = (x - 1) >> 1;
        if (hc[y] <= c) break;
        hc[x] = hc[y];
        hk[x] = hk[y];
        x = y;
      }
      hc[x] = c;
      hk[x] = n;
    };
    F[k0] = 0;
    push(0, k0);
    while (size) {
      const c = hc[0];
      const k = hk[0];
      // pop: move the last entry down from the top
      const lc = hc[--size];
      const lk = hk[size];
      let x = 0;
      for (;;) {
        const l = 2 * x + 1;
        if (l >= size) break;
        const m = l + 1 < size && hc[l + 1] < hc[l] ? l + 1 : l;
        if (hc[m] >= lc) break;
        hc[x] = hc[m];
        hk[x] = hk[m];
        x = m;
      }
      hc[x] = lc;
      hk[x] = lk;
      if (c > F[k]) continue;
      const i = Math.floor(k / nv);
      const j = k % nv;
      for (let q = 0; q < 8; q++) {
        const di = NB[q][0];
        const dj = NB[q][1];
        const a = i + di;
        const b = j + dj;
        if (a < 0 || b < 0 || a >= nu || b >= nv) continue;
        const n = a * nv + b;
        if (L[n]) continue;
        // keep a little off the shore: the cells right by it cost more
        const w = (di && dj ? R2 : 1) * (D[n] < 2 ? 1.6 : 1);
        if (c + w < F[n]) {
          F[n] = c + w;
          push(c + w, n);
        }
      }
    }
    if (fields.size > 40) fields.clear();
    fields.set(k0, F);
    return F;
  }
}
const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/**
 * Lesson scenarios. Angles relative to the course axis (+ = veer, wind shifts
 * clockwise / to the right). `lesson` is shown after the race as the debrief.
 */
export const SCENARIOS = [
  {
    id: 'shifty',
    title: 'Shifty offshore breeze',
    intro: 'Wind blowing off the land swings back and forth, about 12° each way every 5 minutes. Typical of an offshore wind coming down off hills and buildings.',
    watch: 'Watch the wind arrows swing. When your bow is pushed away from the mark (a header), tack — you will be lifted on the new tack.',
    lesson: 'In oscillating wind: tack on the headers, sail the lifts, and stay near the middle so you are ready for the next shift. Boats that sail far to one side miss half the shifts.',
    seed: 11,
    wind: { kn: 10, osc: { amp: 12, period: 5, phase: 0.6 } },
  },
  {
    id: 'persistent',
    title: 'Wind veering all race',
    intro: 'The wind turns steadily clockwise, 25° over 40 minutes — for example as a front or a trough approaches, or as the sea breeze swings round in the afternoon.',
    watch: 'Compare the boats that went right and left at the first mark. Which side was closer to the new wind?',
    lesson: 'In a persistent shift, sail towards the new wind first (right when it veers, left when it backs). Tacking on every "header" here sails you away from the new wind — it is a trap.',
    seed: 12,
    wind: { kn: 11, osc: { amp: 3, period: 5 }, trendDeg: 25, trendMin: 40 },
  },
  {
    id: 'pressure',
    title: 'More wind on one side',
    intro: 'The wind is stronger on the left of the course — for instance where it funnels along a fjord shore or round a headland, and lighter in the wind shadow of land on the right.',
    watch: 'Look at the wind arrow colours and sizes. Which side has the darker, stronger wind?',
    lesson: 'Pressure beats shifts: more wind means more speed and better pointing. Get to the stronger wind first, even if it means sailing an extra tack.',
    seed: 13,
    wind: { kn: 8, side: { kn: -4, deg: 0 }, osc: { amp: 4, period: 7 } },
  },
  {
    id: 'seabreeze',
    title: 'Sea breeze fills in (hafgola)',
    intro: 'A sunny day: in the morning a light land breeze blows off the shore. As the land warms, the sea breeze (hafgola) comes in from the sea — here from the right — and spreads across the course. Common on sunny summer days around Iceland.',
    watch: 'Watch the new wind spread from the right. Notice the light, confused patch where the old and new wind meet.',
    lesson: 'Get into the new wind first. The boats nearest the sea breeze get more wind and a big lift before the others. Avoid getting caught in the calm zone between the two winds.',
    seed: 14,
    wind: { kn: 5, dir: -25, osc: { amp: 4, period: 5 }, breeze: { side: 1, startMin: 3, crossMin: 30, deg: 25, kn: 12 } },
  },
  {
    id: 'gusts',
    title: 'Gusts off the mountains (fallvindar)',
    intro: 'Strong, gusty wind coming down off the mountains, like the gusts off Esja or down the fjords. Gusts are dark patches on the water moving down the course, stronger and shifted in direction.',
    watch: 'Look upwind for the gusts (dark circles). Who sails into them? In a gust, are you lifted or headed?',
    lesson: 'Look upwind and sail towards the gusts. Here gusts come veered, so on port you are headed in a gust and on starboard you are lifted — tack to the lifted tack in each gust. In a strong gust, ease the sails and keep the boat flat.',
    seed: 15,
    wind: { kn: 12, osc: { amp: 4, period: 8 }, puffs: { n: 12, kn: 8, deg: 12, r: 0.12 } },
  },
  {
    id: 'cloudpuffs',
    title: 'Puffs from clouds',
    intro: 'Cumulus clouds drift over the course on a moderate breeze. Under each cloud a downdraft brings stronger wind down from higher up — usually a little veered — and spreads out over the water, so the wind fans out from the middle of the puff. On the right-hand side of a puff (looking upwind) the wind is backed, on the left-hand side it is veered, and at its front edge it blows hardest.',
    watch: 'Turn on Wind and watch each puff (dark patch) fan out as it crosses the course. Which tack is lifted on each side of a puff? Follow the boat that reads the puffs.',
    lesson: 'Look upwind for the puffs — the dark patches on the water under the clouds — and sail into them. Then sail the lifted tack: on the right-hand side of a puff (looking upwind) the wind is backed and port tack is lifted; on the left-hand side it is veered and starboard is lifted. If a puff hits you headed, tack. There is luck in puffs — one race the boat that reads them wins, the next a boat that just happened to be in the right place — but over many races reading the puffs wins.',
    seed: 27,
    fleet: ['left', 'right', 'middle', 'shifts', 'pressure', 'puffs'],
    wind: { kn: 8, puffs: { n: 6, kn: 7, deg: 8, r: 0.3, fan: 0.6, worth: 6 } },
  },
  {
    id: 'tide',
    title: 'Tide against you',
    intro: 'The tidal stream runs straight down the course on the ebb (falling tide), against you upwind, and up it on the flood (rising tide). It is strongest in the deep water on the right and weakest in the shallows on the left. Its strength and when it turns come from the tide table at the nearest tide station, at the race time you pick: strongest half way between high and low water, slack at the turn, stronger at springs than at neaps.',
    watch: 'Watch the blue current arrows. Who gets to the first mark first? What changes when the tide turns?',
    lesson: 'Upwind against the tide, get out of the current — sail in the shallow water where it is weaker. When the tide is with you, go where it is strongest. Always check the tide table before racing!',
    seed: 16,
    wind: { kn: 9, osc: { amp: 4, period: 7 } },
    // without a tide table: foul, turning after 35 minutes. With one (`tidal`): the
    // ebb runs down the course, the flood up it; kn and sideKn are for mean springs.
    current: { set: 180, kn: 0.8, sideKn: 0.8, turnMin: 35, tidal: { flood: 0, ebb: 180 } },
  },
  {
    id: 'start',
    title: 'The start: line bias and timing',
    intro: 'The wind has backed 10° since the line was laid, so the pin (left) end is closer to the wind and to the first mark. The race starts with 1½ minutes to go. Each boat waits below the line, then sheets in and goes. After the gun the wind starts to swing and the boats race with tactics: playing the shifts, tacking for clear air and covering the boats behind.',
    watch: 'Who is first to the windward mark? Compare the pin end and the committee-boat end, and the boat that was late. What happens to the boat that was over early? Then watch the "Last move" column: why does each boat tack? Sailing yourself: press GO when the time to the line equals the time left.',
    lesson: 'Start at the favoured end — here the pin, because the wind backed. Cross the line at full speed exactly at the gun: know your time to the line and burn the extra time below it. A late start leaves you in the bad air of the boats ahead; an early start (OCS) means going back and starting last. After the start: tack on the headers, keep your air clear, and once you are ahead, cover the boats behind — stay on the same tack, between them and the mark.',
    seed: 18,
    prestartMin: 1.5,
    fleet: ['pin', 'boatEnd', 'midline', 'late', 'early'],
    wind: { kn: 10, dir: -10, osc: { amp: 7, period: 6, phase: 0.25 } },
  },
  {
    id: 'custom',
    title: 'Make your own',
    intro: 'Set up your own wind and current below and test ideas.',
    watch: 'Change one thing at a time and see which strategy wins.',
    lesson: 'Compare how each strategy did. Change one thing and run it again!',
    seed: 17,
    custom: true,
    wind: { kn: 10, osc: { amp: 6, period: 6 }, trendDeg: 0, trendMin: 40, side: { kn: 0, deg: 0 }, puffs: { n: 0, kn: 6, deg: 0, r: 0.12 } },
    current: { set: 180, kn: 0, sideKn: 0, turnMin: null },
  },
];

// Local waters (local-waters.js): typical days in Skerjafjörður, Kollafjörður,
// Hafnarfjörður and Akureyri, simulated from the place (coast, fjords, mountains).
SCENARIOS.push(...LOCAL_SCENARIOS);

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

const ROUND_R = 0.012; // ~22 m: how wide of the mark the boats round it
const ARRIVE_NM = 0.007; // ~13 m: close enough to a rounding point
const MARK_CLEAR = 0.005; // ~9 m: the closest a boat may pass the mark itself
const LAY_OVER = 2; // ° a computer boat overstands the layline by, so a small header doesn't make it tack again
const LAY_MIN = 0.5;
const LAND_LOOK_S = 40; // boats look this far ahead (s of sailing) for land
const LAND_LOOK_NM = 0.016; // …and at least ~30 m
const LEE_NM = 0.35; // look this far upwind for land (wind shadow)
const LEE_DECAY = 0.1; // the shadow fades over about this distance (NM)
const SHORE_BEND_NM = 0.12; // the wind bends to the shoreline within this distance
const STEER_MIN_TWA = 95; // your boat can head up downwind as far as just below a beam reach
const STEER_STEP = 5; // ° per press of Head up / Bear away
const RECOVER_OFF = 15; // ° off the best angle just after a tack/gybe, while recovering
const MARK_ZONE = 0.03; // ~55 m: inside this boats just round the mark
const SHORE_MIN = 0.4; // min between tacks off the shore (otherwise boats ping-pong in a bay) // min between layline tacks (no dithering on the layline)
const SHADOW_LEN = 7; // wind shadow reaches this many boat lengths downwind
const TACK_SEC = 8; // manoeuvre time; speed drops during it
const ACCEL_MIN = 0.16; // ~10 s lost getting up to speed from a standstill
const MIN_TACK_MIN = 1.5; // AI won't tack more often than this (except at the layline or a mark)
const SHIFT_DEG_UP = 10; // header worth tacking for (degrees)
const SHIFT_DEG_DOWN = 15; // shift worth gybing for
const CLEAR_AIR_MIN = 2; // tack away from bad air at most this often
const COVER_NM = 0.12; // cover boats this close behind
const MAX_MIN = 180;

/**
 * Create a simulation. `geom` from courseGeometry(); `boat` targets (BOAT_PRESETS);
 * `fleet` list of strategy ids (one boat each; 'user' is steered by you), or player
 * entries { id, strategy: 'user', label, color, short, you } for online races.
 */
/**
 * Current you can add to any lesson, relative to the course: 'foul' runs down the
 * course (against you upwind), 'fair' up it, 'left'/'right' = coming from that side.
 */
export const CURRENT_PRESETS = {
  foul: { set: 180, label: 'Against you upwind (foul)' },
  fair: { set: 0, label: 'With you upwind (fair)' },
  left: { set: 90, label: 'Across, from the left' },
  right: { set: 270, label: 'Across, from the right' },
};

export function createSim({ scenario, geom, boat, fleet, shadow: shadowOn = true, current = null, you = null, others = null, isLand: landFn = null, inshore = 0, tide = null }) {
  // Local waters: the situation turned to this course, and the area's fjords and hills.
  let base = scenario;
  let feats = null;
  if (scenario.local) ({ scenario: base, features: feats } = toLocalScenario(scenario, geom.frame));
  // An added current replaces the lesson's own: { preset: 'foul'|'fair'|'left'|'right', kn, sideKn }.
  const sc0 =
    current && CURRENT_PRESETS[current.preset]
      ? { ...base, current: { set: CURRENT_PRESETS[current.preset].set, kn: current.kn, sideKn: current.sideKn || 0, turnMin: null } }
      : current && current.preset === 'none'
        ? { ...base, current: null }
        : base;
  const W = geom.W;
  const look = Math.min(1, W / 0.25); // how far boats look around for wind/current, scaled to small courses
  // Inshore effects (0 = off, 0.5 = normal, 1 = strong): on a small course close to
  // land the wind is far more uneven than out in open water — bigger shifts, more
  // difference across the course, small puffs and holes, and the shore itself.
  // (a local situation has its own: it is the place, not a lesson made inshore)
  const ins = clamp(Number(base.local ? base.local.inshore : inshore) || 0, 0, 1);
  const sc = ins && !base.local ? amplify(sc0, ins) : ins ? { ...sc0, inshore: ins } : sc0;
  const rnd = mulberry32(sc.seed ?? 1);

  // ------------------------------------------------------------ land grid
  // The coast sampled once on a grid in the course frame: fast land tests for the
  // boats, distance to the shore and the way out to sea (for the wind near land).
  const land = landFn ? landGrid(landFn, geom) : null;
  const isLand = land ? land.isLand : null;

  // Gust patches, seeded so a scenario always plays the same.
  const area = { uMin: geom.uMin - 0.6, uMax: geom.uMax + 0.6 };
  const puffs = [];
  const P = sc.wind.puffs;
  for (let i = 0; P && i < P.n; i++) {
    puffs.push({
      u0: area.uMin + rnd() * (area.uMax - area.uMin),
      v: (rnd() * 2 - 1) * 1.4 * W,
      // inshore, on a small course, the cloud puffs are smaller than the course is wide
      r: P.r * (0.7 + 0.6 * rnd()) * (ins ? clamp((geom.uMax - geom.uMin) / 0.6, 0.35, 1) : 1),
      kn: P.kn * (0.6 + 0.6 * rnd()),
      deg: P.deg * (0.6 + 0.6 * rnd()),
      fan: P.fan || 0,
    });
  }
  // Inshore: small puffs and holes, sized to the course, drifting down it with the wind.
  if (ins) {
    const prnd = mulberry32((sc.seed ?? 1) * 7919 + 3);
    const leg = geom.uMax - geom.uMin;
    const n = Math.round(6 + 10 * ins);
    for (let i = 0; i < n; i++) {
      const hole = prnd() < 0.45;
      puffs.push({
        u0: area.uMin + prnd() * (area.uMax - area.uMin),
        v: (prnd() * 2 - 1) * 1.6 * W,
        r: clamp(0.3 * leg, 0.04, 0.16) * (0.6 + 0.8 * prnd()),
        kn: (hole ? -1 : 1) * sc.wind.kn * (0.25 + 0.3 * ins) * (0.6 + 0.6 * prnd()),
        deg: (prnd() * 2 - 1) * 14 * ins,
        fan: 0,
      });
    }
  }
  // Local waters: gusts falling off the hills upwind and racing across the water.
  if (feats)
    puffs.push(
      ...hillGusts(feats.hills, {
        dir: sc.wind.dir,
        kn: sc.wind.kn,
        centre: { u: (geom.uMin + geom.uMax) / 2, v: 0 },
        extent: (geom.uMax - geom.uMin) / 2 + W,
        rnd: mulberry32((sc.seed ?? 1) * 104729 + 11),
      }),
    );
  const puffRate = (sc.wind.kn * 0.9) / 60; // NM per minute, drifting down the course

  function puffAt(p, t) {
    if (p.src) {
      // a gust off a hill: from the hill's foot downwind, weakening as it goes
      const s = (((p.s0 + p.speed * t) % p.len) + p.len) % p.len;
      return { u: p.src.u + p.way.u * s, v: p.src.v + p.way.v * s, r: p.r * (1 + 0.4 * (s / p.len)), kn: p.kn * Math.exp(-s / p.decay), deg: p.deg, fan: 0 };
    }
    const L = area.uMax - area.uMin;
    const travelled = area.uMax - p.u0 + puffRate * t;
    return { u: area.uMax - (((travelled % L) + L) % L), v: p.v, r: p.r, kn: p.kn, deg: p.deg, fan: p.fan };
  }

  /**
   * Sea breeze: it comes in from one direction (`side` ±1 = from the right/left of
   * the course, or `ang` = the direction it comes from, in the frame) and its front
   * crosses the course. frontAt: how far the front is from the middle of the
   * course, measured towards where the breeze comes from; null before it starts.
   */
  const uMid = (geom.uMin + geom.uMax) / 2;
  const B = sc.wind.breeze;
  const bReach = (B?.reach ?? 1.6) * W;
  const bU = B?.ang != null ? Math.cos(rad(B.ang)) : 0;
  const bV = B?.ang != null ? Math.sin(rad(B.ang)) : B?.side ?? 0;
  const towardBreeze = (u, v) => (B?.ang != null ? (u - uMid) * bU + v * bV : v * bV);
  function frontAt(t) {
    if (!B || t < B.startMin) return null;
    return bReach - 2 * bReach * clamp((t - B.startMin) / B.crossMin, 0, 1);
  }

  function windAt(u, v, t) {
    const w = sc.wind;
    const s = clamp(v / W, -1.5, 1.5);
    let dir = (w.dir || 0) + (w.side?.deg || 0) * s;
    if (w.osc?.amp) {
      // In the start lesson the wind holds steady until the gun, then starts to swing.
      const ramp = sc.prestartMin ? smooth(t / 1.5) : 1;
      dir += ramp * w.osc.amp * Math.sin((2 * Math.PI * t) / w.osc.period + (w.osc.phase || 0));
    }
    if (w.trendDeg) dir += w.trendDeg * clamp(t / (w.trendMin || 40), 0, 1);
    let kn = w.kn + (w.side?.kn || 0) * s;
    // Cloud puffs fan out: add them as vectors (blowing towards), with an outflow from their centre.
    let pu = 0;
    let pv = 0;
    for (const p0 of puffs) {
      const p = puffAt(p0, t);
      const d2 = (u - p.u) ** 2 + (v - p.v) ** 2;
      if (d2 < p.r * p.r) {
        const f = 1 - d2 / (p.r * p.r);
        if (p.fan) {
          // stronger wind brought down from aloft (veered by p.deg)…
          pu -= p.kn * f * Math.cos(rad(dir + p.deg));
          pv -= p.kn * f * Math.sin(rad(dir + p.deg));
          // …spreading out from where the downdraft hits the water
          const r = Math.sqrt(d2);
          if (r > 1e-6) {
            const out = p.kn * p.fan * 2.6 * (r / p.r) * f;
            pu += (out * (u - p.u)) / r;
            pv += (out * (v - p.v)) / r;
          }
        } else {
          kn += p.kn * f;
          dir += p.deg * f;
        }
      }
    }
    if (pu || pv) {
      const tu = -kn * Math.cos(rad(dir)) + pu;
      const tv = -kn * Math.sin(rad(dir)) + pv;
      kn = Math.hypot(tu, tv);
      dir = deg(Math.atan2(-tv, -tu));
    }
    kn = Math.max(0, kn);
    const front = frontAt(t);
    if (front != null) {
      const b = w.breeze;
      const f = smooth(0.5 + (towardBreeze(u, v) - front) / 0.25);
      if (f > 0) {
        // Blend as vectors: where the two winds meet they partly cancel (the calm zone).
        const x = (1 - f) * kn * Math.sin(rad(dir)) + f * b.kn * Math.sin(rad(b.deg));
        const y = (1 - f) * kn * Math.cos(rad(dir)) + f * b.kn * Math.cos(rad(b.deg));
        kn = Math.hypot(x, y);
        dir = deg(Math.atan2(x, y));
      }
    }
    if (feats?.channels.length) ({ dir, kn } = channelWind(feats.channels, u, v, t, dir, kn));
    if (land && ins) ({ dir, kn } = landEffect(u, v, t, dir, kn));
    return { dir, kn };
  }

  /**
   * The shore's effect on the wind (inshore effects on, coastline known):
   *  - wind shadow (lee) downwind of land: much less wind close under the shore,
   *    recovering over a few hundred metres, and gusty and shifty in between;
   *  - near the shore the wind bends to cross the shoreline more squarely.
   */
  function landEffect(u, v, t, dir, kn) {
    // fetch: how far upwind is the land? (march up the wind)
    const cu = Math.cos(rad(dir));
    const cv = Math.sin(rad(dir));
    let dl = Infinity;
    for (let d = 0.01; d <= LEE_NM; d += 0.012)
      if (land.isLand(u + d * cu, v + d * cv)) {
        dl = d;
        break;
      }
    if (dl < Infinity) {
      const lee = Math.exp(-dl / LEE_DECAY);
      kn *= 1 - 0.6 * ins * lee;
      // churned-up air coming off the land: shifts that move down the course with the wind
      const along = u * cu + v * cv;
      const across = -u * cv + v * cu;
      const noise = 0.6 * Math.sin(along * 31 + t * 1.3 + 1.1) + 0.4 * Math.sin(across * 43 - t * 0.9 + 2.3);
      dir += 22 * ins * Math.exp(-dl / 0.15) * noise;
    }
    // bending at the shoreline
    const sh = land.shore(u, v);
    if (sh && sh.d < SHORE_BEND_NM) {
      const prox = 1 - sh.d / SHORE_BEND_NM;
      const square = Math.abs(angleDiff(sh.out, dir)) < 90 ? sh.out : sh.out + 180; // onshore or offshore
      const bend = clamp(angleDiff(square, dir) * 0.4 * ins * prox, -14 * ins, 14 * ins);
      dir += bend;
    }
    return { dir, kn: Math.max(0, kn) };
  }

  /**
   * A tidal stream that follows the tide table: `tide(t)` gives the tide's rate of
   * rise (m/h, + = rising) at race time t and the rate at mean springs. The stream
   * floods in while the tide rises and ebbs out while it falls, as strong as the
   * tide changes: slack at high and low water, strongest half way.
   */
  function tidalStream(c, t, kn = c.kn) {
    const s = tide?.(t);
    if (!s || !s.springRate) return null;
    const sense = c.tide ? c : c.tidal;
    return { set: s.rate >= 0 ? sense.flood : sense.ebb, kn: (kn * Math.abs(s.rate)) / s.springRate };
  }

  function currentAt(u, v, t) {
    const c = sc.current;
    if (!c || !(c.kn || c.sideKn)) return { set: 0, kn: 0 };
    let set = c.set;
    let k;
    const across = Math.max(0, c.kn + (c.sideKn || 0) * clamp(v / W, -1.5, 1.5)); // stronger on one side
    if (c.tide || (c.tidal && tide)) {
      // follows the tide table (a local area always; the tide lesson when there is a table)
      const s = tidalStream(c, t, across);
      if (!s) return { set: 0, kn: 0 }; // no tide table for this time
      ({ set, kn: k } = s);
    } else {
      k = across;
      if (c.turnMin != null) k *= clamp((c.turnMin - t) / 8, -1, 1); // slack, then the other way
    }
    if (c.shore && land) {
      // a tidal stream runs weaker close to the shore
      const sh = land.shore(u, v);
      if (sh) k *= clamp(0.25 + sh.d / 0.15, 0.25, 1);
    }
    return { set, kn: k };
  }

  const sim = {
    t: sc.prestartMin ? -sc.prestartMin : 0,
    scenario: sc,
    geom,
    boat,
    shadow: shadowOn,
    puffs: () => puffs.map((p) => puffAt(p, sim.t)),
    /** Sea-breeze front: for a breeze from the side, its position across the course (v). */
    front: () => {
      const f = frontAt(sim.t);
      return f == null ? null : B?.ang != null ? f : f * bV;
    },
    /** Sea-breeze front as a line across the race area ({ a, b } in the frame), or null. */
    frontLine: () => {
      const f = frontAt(sim.t);
      if (f == null) return null;
      const c = { u: uMid + bU * f, v: bV * f };
      const half = (geom.uMax - geom.uMin) / 2 + 0.5;
      return { a: { u: c.u - bV * half, v: c.v + bU * half }, b: { u: c.u + bV * half, v: c.v - bU * half } };
    },
    windAt,
    currentAt,
    /** The tidal stream now (set relative to the course, kn), when it follows the tide table. */
    tideNow: () => (sc.current?.tide || (sc.current?.tidal && tide) ? tidalStream(sc.current, sim.t) : null),
    inshore: ins,
    hasLand: !!land?.any,
    isLand: (u, v) => !!isLand && isLand(u, v),
    boats: [],
    done: false,
  };

  const lenNm = (boat.lengthM || 5) / 1852;
  const lineA = geom.marks.SP; // pin, left end
  const lineB = geom.marks.SB; // committee boat, right end
  const lineAt = (f) => ({ u: lineA.u + (lineB.u - lineA.u) * f, v: lineA.v + (lineB.v - lineA.v) * f });
  // Unit normal of the start line pointing down the course (to the pre-start side).
  const lineN = (() => {
    const du = lineB.u - lineA.u;
    const dv = lineB.v - lineA.v;
    const L = Math.hypot(du, dv) || 1;
    const n = { u: dv / L, v: -du / L };
    return n.u > 0 ? { u: -n.u, v: -n.v } : n;
  })();
  const SPOT_OVER = 0.01; // boats aim this far past the line, so they cross it at speed
  const spotAt = (f) => {
    const p = lineAt(f);
    return { u: p.u - lineN.u * SPOT_OVER, v: p.v - lineN.v * SPOT_OVER };
  };
  /** Where along the line (0 = pin, 1 = committee boat) a point is. */
  const lineFrac = (p) => {
    const du = lineB.u - lineA.u;
    const dv = lineB.v - lineA.v;
    return ((p.u - lineA.u) * du + (p.v - lineA.v) * dv) / (du * du + dv * dv || 1);
  };
  /** NM below the start line (negative = over it, on the course side). */
  const belowLine = (p) => (p.u - lineA.u) * lineN.u + (p.v - lineA.v) * lineN.v;

  // Line up the fleet. Normal races: just below the line at the gun, on starboard.
  // Start lesson: each boat waits at its chosen spot below the line before the gun.
  // A fleet entry is a strategy id, or (online races) a player's boat:
  // { id, strategy: 'user', label, color, short, you: { tackEff, … } }.
  fleet.forEach((entry, i) => {
    const player = typeof entry === 'object' ? entry : null;
    const strategy = player ? player.strategy ?? 'user' : entry;
    const st = { ...STRATEGIES[strategy], ...(player ? { label: player.label, color: player.color, short: player.short, tip: 'A player.' } : {}) };
    const humans = fleet.filter((e) => typeof e === 'object').length;
    // several players: spread them along the line (start lesson too)
    const start = player && humans > 1 ? { f: (i + 0.5) / fleet.length, late: 0, early: 0 } : st.start;
    const plan = sc.prestartMin ? start ?? { f: (i + 0.5) / fleet.length, late: 0, early: 0 } : null;
    const f = plan ? plan.f : (i + 0.5) / fleet.length;
    const onLine = lineAt(f);
    let pos = { u: onLine.u + lineN.u * 0.004, v: onLine.v + lineN.v * 0.004 };
    if (plan) {
      // Wait on the close-hauled starboard line that leads to the chosen spot.
      const h = rad(windAt(onLine.u, onLine.v, sim.t).dir - boat.tackTwa);
      pos = { u: onLine.u - 0.065 * Math.cos(h), v: onLine.v - 0.065 * Math.sin(h) };
    }
    const w = windAt(pos.u, pos.v, sim.t);
    sim.boats.push({
      id: player ? player.id : strategy,
      strategy,
      ...st,
      plan,
      spot: plan ? spotAt(f) : null,
      u: pos.u,
      v: pos.v,
      tack: -1,
      heading: w.dir - boat.tackTwa,
      speed: plan ? 0.5 : boatSpeed(boat.tackTwa, w.kn, boat) * 0.8,
      leg: plan ? 0 : 1,
      sub: 0,
      rounding: null,
      lastTackAt: -10,
      maneuverUntil: -10,
      tacks: 0,
      roundings: [],
      finishedAt: null,
      startedAt: plan ? null : 0,
      ocs: false,
      wasOcs: false,
      go: false,
      trail: [{ u: pos.u, v: pos.v, s: 0, t: -Infinity }], // s = speed over the ground there (kn), t = race time (min)
      avgDir: w.dir,
      wind: w,
      shadowLoss: 0,
      mode: 'up',
      dist: 0,
      pendingTack: false,
      steer: 0, // your boat downwind: degrees deeper (+, bear away) or hotter (−, head up) than the best angle
      // manoeuvres: speed kept through a tack/gybe, how long it takes (× the boat's time),
      // and the slow spell after the windward mark (spinnaker hoist / easing the sheets)
      keep: 0.45, // speed kept through the current manoeuvre
      tackKeep: 0.45,
      tackDurK: 1,
      gybeKeep: 0.45,
      gybeDurK: 1,
      hoistSec: boat.hoistSec ?? 4,
      hoistUntil: -10,
      wasUp: false,
      // your boat's settings, and the computer boats' tack/gybe efficiency (default 50%)
      ...(strategy === 'user' && (player?.you || you) ? youSettings(player?.you || you) : {}),
      ...(strategy !== 'user' && others ? youSettings({ tackEff: others.tackEff ?? 0.5, gybeEff: others.gybeEff ?? 0.5 }) : {}),
    });
  });

  /** Your boat's settings: tack efficiency 0–1 (0.5 = like the computer boats), hoist time in s. */
  function youSettings({ tackEff = 0.5, gybeEff = 0.5, hoistSec, autoLayline = false } = {}) {
    const t = clamp(tackEff, 0, 1);
    const g = clamp(gybeEff, 0, 1);
    return {
      autoLayline: !!autoLayline,
      tackKeep: 0.25 + 0.4 * t,
      tackDurK: 1.5 - t,
      tackRecoverSec: recoverSec(t),
      gybeKeep: 0.25 + 0.4 * g,
      gybeDurK: 1.5 - g,
      gybeRecoverSec: recoverSec(g),
      ...(Number.isFinite(hoistSec) ? { hoistSec: Math.max(0, hoistSec) } : {}),
    };
  }

  // ------------------------------------------------------------ marks & rounding
  const seq = geom.sequence;
  const M = geom.marks;
  const mid = (a, b) => ({ u: (a.u + b.u) / 2, v: (a.v + b.v) / 2 });
  function seqPoint(i) {
    const id = seq[i];
    if (id === 'START') return mid(M.SB, M.SP);
    if (id === 'FINISH') return mid(...finishLine(M));
    if (GATES[id]) return mid(M[GATES[id][0]], M[GATES[id][1]]);
    return M[id];
  }

  /**
   * Points a boat sails through to round mark `markId` (sequence entry i): the
   * mark is left to port (to starboard for the starboard gate mark 4s), so the
   * points sit a few boat lengths outside the turn. Big turns (windward mark,
   * gate) get three points so the boat goes right round the mark.
   */
  function roundingPlan(i, markId) {
    const m = M[markId];
    const prev = seqPoint(i - 1);
    const next = i + 1 < seq.length ? seqPoint(i + 1) : m;
    const dIn = brgTo(prev, m);
    const dOut = brgTo(m, next);
    // the starboard mark of a gate is rounded to starboard, everything else to port
    const side = Object.values(GATES).some(([sb]) => sb === markId) ? -1 : 1;
    const nrm = (h) => ({ u: Math.cos(rad(h + 90 * side)), v: Math.sin(rad(h + 90 * side)) });
    const nIn = nrm(dIn);
    const nOut = nrm(dOut);
    // a point on land (a mark laid close to the shore) is pulled in towards the mark
    const at = (n, r = ROUND_R) => {
      while (isLand && r > ROUND_R / 4 && isLand(m.u + r * n.u, m.v + r * n.v)) r *= 0.6;
      return { u: m.u + r * n.u, v: m.v + r * n.v, mark: markId };
    };
    const bis = { u: nIn.u + nOut.u, v: nIn.v + nOut.v };
    const L = Math.hypot(bis.u, bis.v);
    const outside = L > 0.5 ? { u: bis.u / L, v: bis.v / L } : { u: Math.cos(rad(dIn)), v: Math.sin(rad(dIn)) };
    // over the top of a windward mark keep close (no beating up to a point above it)
    const top = at(outside, outside.u > 0.5 ? ROUND_R / 2 : ROUND_R);
    const pts = Math.abs(angleDiff(dOut, dIn)) > 80 ? [at(nIn), top, at(nOut)] : [top];
    // the direction a boat moves as it passes each point (towards the next one)
    const out = { u: Math.cos(rad(dOut)), v: Math.sin(rad(dOut)) };
    pts.forEach((q, k) => {
      const nx = pts[k + 1];
      q.way = nx ? { u: nx.u - q.u, v: nx.v - q.v } : out;
    });
    return pts;
  }

  function target(b) {
    const id = seq[b.leg];
    if (id === 'START' || id === 'FINISH') return seqPoint(b.leg);
    if (!b.rounding) {
      let markId = id;
      if (GATES[id]) {
        // Pick the nearer gate mark; commit once close.
        const [sb, pt] = GATES[id];
        markId = dist(b, M[sb]) < dist(b, M[pt]) ? sb : pt;
        if (Math.min(dist(b, M[sb]), dist(b, M[pt])) > 0.12) return M[markId];
      }
      b.rounding = roundingPlan(b.leg, markId);
      b.sub = 0;
    }
    return b.rounding[b.sub];
  }

  /**
   * Has the boat gone past rounding point p on the right side of the mark? It
   * must cross the line from the mark out through p (beyond MARK_CLEAR of the
   * mark, so it can't cut the mark or touch it) moving the way round the mark.
   */
  function passedOutside(p0, p1, p) {
    const m = M[p.mark];
    const r = Math.hypot(p.u - m.u, p.v - m.v);
    const n = { u: (p.u - m.u) / r, v: (p.v - m.v) / r };
    const clr = Math.min(MARK_CLEAR, r * 0.8); // (points pulled in off the land are closer)
    const a = { u: m.u + clr * n.u, v: m.v + clr * n.v };
    const c = { u: m.u + 4 * ROUND_R * n.u, v: m.v + 4 * ROUND_R * n.v };
    if (!crosses(p0, p1, a, c)) return false;
    // the way round: towards the next point (or out along the next leg)
    const way = p.way;
    return (p1.u - p0.u) * way.u + (p1.v - p0.v) * way.v > 0;
  }

  /** Distance from point m to the segment a–c. */
  function segDist(m, a, c) {
    const du = c.u - a.u;
    const dv = c.v - a.v;
    const L2 = du * du + dv * dv;
    const k = L2 ? clamp(((m.u - a.u) * du + (m.v - a.v) * dv) / L2, 0, 1) : 0;
    return Math.hypot(a.u + k * du - m.u, a.v + k * dv - m.v);
  }

  /** Did the path p0→p1 cross the segment a–c? */
  function crosses(p0, p1, a, c) {
    const o = (p, q, r) => (q.u - p.u) * (r.v - p.v) - (q.v - p.v) * (r.u - p.u);
    return o(p0, p1, a) * o(p0, p1, c) <= 0 && o(a, c, p0) * o(a, c, p1) <= 0;
  }

  function nextLeg(b, t) {
    b.roundings.push(t);
    b.leg += 1;
    b.rounding = null;
    b.sub = 0;
    if (b.leg >= seq.length || (sc.finishAfterLeg && b.leg >= sc.finishAfterLeg)) {
      b.finishedAt = t;
      b.dist = 0;
    }
  }

  // ------------------------------------------------------------ wind shadow
  /**
   * Fraction of the wind left at boat b after the wind shadows of the other boats:
   * a cone up to SHADOW_LEN boat lengths downwind of each boat, strongest close behind.
   */
  function shadowAt(b, dir) {
    if (!sim.shadow) return 1;
    const dd = rad(dir + 180);
    const cu = Math.cos(dd);
    const sv = Math.sin(dd);
    const Ln = lenNm * SHADOW_LEN;
    let f = 1;
    for (const o of sim.boats) {
      if (o === b || o.finishedAt != null) continue;
      const du = b.u - o.u;
      const dv = b.v - o.v;
      const d = du * cu + dv * sv;
      if (d <= 0 || d >= Ln) continue;
      const l = Math.abs(-du * sv + dv * cu);
      const hw = lenNm * (0.8 + (1.5 * d) / Ln);
      if (l < hw) f *= 1 - 0.35 * (1 - d / Ln) * (1 - l / hw);
    }
    return f;
  }

  /** Shadow cones for drawing: [apex-left, apex-right, far-right, far-left] per boat. */
  sim.shadows = () =>
    !sim.shadow
      ? []
      : sim.boats
          .filter((b) => b.finishedAt == null)
          .map((b) => {
            const dd = rad(b.wind.dir + 180);
            const a = { u: Math.cos(dd), v: Math.sin(dd) };
            const n = { u: -a.v, v: a.u };
            const Ln = lenNm * SHADOW_LEN;
            const pt = (d, l) => ({ u: b.u + a.u * d + n.u * l, v: b.v + a.v * d + n.v * l });
            return { id: b.id, pts: [pt(0, -0.8 * lenNm), pt(0, 0.8 * lenNm), pt(Ln, 2.3 * lenNm), pt(Ln, -2.3 * lenNm)] };
          });

  /** Course over ground for a heading, with the current. */
  function cogOf(h, spd, cur) {
    const x = spd * Math.cos(rad(h)) + cur.kn * Math.cos(rad(cur.set));
    const y = spd * Math.sin(rad(h)) + cur.kn * Math.sin(rad(cur.set));
    return { cog: deg(Math.atan2(y, x)), sog: Math.hypot(x, y), du: x, dv: y };
  }

  function doTack(b, why = '') {
    b.why = why;
    b.whyAt = sim.t;
    b.tack = -b.tack;
    b.lastTackAt = sim.t;
    // a tack or a gybe takes the boat's own time (a skiff's gybe costs more than an Optimist's tack)
    const gybe = b.mode === 'down';
    b.keep = gybe ? b.gybeKeep : b.tackKeep;
    b.maneuverUntil = sim.t + (((gybe ? boat.gybeSec : boat.tackSec) ?? TACK_SEC) * (gybe ? b.gybeDurK : b.tackDurK)) / 60;
    // then getting back on course and up to speed (your boat: longer the less efficient)
    const rec = (gybe ? b.gybeRecoverSec : b.tackRecoverSec) || 0;
    b.recoverFrom = b.maneuverUntil;
    b.recoverUntil = b.maneuverUntil + rec / 60;
    b.tacks += 1;
  }

  /**
   * Land within the next ~40 s of sailing on heading h (or 30 m, whichever is
   * more)? Uses the coastline when the course is in waters we have one for.
   */
  const lookNm = (b) => Math.max(LAND_LOOK_NM, (Math.max(b.speed, 2) * LAND_LOOK_S) / 3600);
  /** How far (NM) the boat can sail on heading h before land, up to 3 × its look-ahead. */
  const seaRoom = (b, h) => {
    if (!isLand) return Infinity;
    const far = 3 * lookNm(b);
    for (let f = 0.1; f <= 1.001; f += 0.1) if (isLand(b.u + far * f * Math.cos(rad(h)), b.v + far * f * Math.sin(rad(h)))) return far * f;
    return Infinity;
  };
  /**
   * Land ahead that matters: not the shore beyond the mark the boat is sailing to
   * (a mark laid close to the shore is reached first, then rounded).
   */
  const landAhead = (b, h, room = seaRoom(b, h)) => {
    if (room > lookNm(b)) return false;
    const m = M[b.rounding?.[b.sub]?.mark ?? seq[b.leg]];
    return !(m && room > dist(b, m) + MARK_CLEAR && Math.abs(angleDiff(brgTo(b, m), h)) < 60);
  };
  /** The next point on the sea route to `mark` when land is in the way (worked out every 2 s). */
  const viaFor = (b, mark) => {
    const c = b.viaCache;
    if (c && c.key !== `${mark.u.toFixed(4)},${mark.v.toFixed(4)}`) b.landCut = false; // a new mark: look again
    if (!land?.any || (!b.landCut && atMark(b))) return null;
    const key = `${mark.u.toFixed(4)},${mark.v.toFixed(4)}`;
    if (c && c.key === key && Math.abs(sim.t - c.t) < 2 / 60) return c.p;
    let p = land.via(b, mark);
    // the mark can't be reached by sea at the chart's detail (a narrow gap, a mark laid
    // right by the shore): don't dodge the land for it, just sail there
    b.landCut = !!p?.cut;
    if (b.landCut) p = null;
    b.viaCache = { key, t: sim.t, p };
    return p;
  };
  /** Close to the mark being rounded: round it, whatever the shore (the mark is in the water). */
  const atMark = (b) => {
    const id = b.rounding?.[b.sub]?.mark ?? seq[b.leg];
    const m = M[id];
    return (!!m && dist(b, m) < MARK_ZONE) || (!!isLand && isLand(b.u, b.v)) || !!b.landCut; // (or already over the shore line: sail on out)
  };

  /**
   * Which tack the boat's strategy wants, given what it can see, and why
   * (shown to the class as the reason for the boat's last tack).
   */
  function decide(b, ctx) {
    const { up, A, brg, w, cur, spd, tgt } = ctx;
    const score = (tk) => Math.abs(angleDiff(cogOf(w.dir + tk * A, spd, cur).cog, brg));
    // tack for a real header (gybe only for a bigger shift): small wiggles aren't worth a tack
    const worth = up ? SHIFT_DEG_UP : SHIFT_DEG_DOWN;
    const shifts = (deg = worth) => (score(-b.tack) + deg < score(b.tack) ? [-b.tack, up ? 'header' : 'shift'] : [b.tack, '']);
    // Start lesson: after the gun the boats race like a tactician would.
    if (b.plan && b.strategy !== 'user') return tactician(b, up, tgt, shifts);
    switch (b.strategy) {
      case 'left':
        return [-1, 'going left'];
      case 'right':
        return [1, 'going right'];
      case 'middle': {
        const off = b.v - tgt.v;
        if (off > 0.3 * W) return [-1, 'back to the middle'];
        if (off < -0.3 * W) return [1, 'back to the middle'];
        return shifts();
      }
      case 'puffs': {
        // Read the puffs: look further upwind on each side (where the next puffs are
        // coming from) and head for the side with more wind; inside a puff, sail
        // the lifted tack (the puff fans out, so one tack is lifted on each side).
        const dirUp = up ? 1 : -1;
        let L = 0;
        let R = 0;
        for (const du of [0.15, 0.3, 0.45].map((x) => x * look))
          for (const dv of [0.2, 0.35].map((x) => x * look)) {
            L += windAt(b.u + dirUp * du, b.v - dv, sim.t).kn;
            R += windAt(b.u + dirUp * du, b.v + dv, sim.t).kn;
          }
        const margin = sc.wind.puffs?.worth ?? 4; // kn summed over the 6 samples
        if (R - L > margin) return [1, 'towards the puffs on the right'];
        if (L - R > margin) return [-1, 'towards the puffs on the left'];
        // reading the puffs means reacting to their shifts sooner than the others do
        const sh = shifts(up ? 6 : 10);
        return sh[0] !== b.tack ? [sh[0], 'headed in the puff'] : sh;
      }
      case 'current': {
        // Compare the current along the way to the mark on each side of the boat.
        const ahead = (up ? 0.15 : -0.15) * look;
        const help = (dv) => {
          const c = currentAt(b.u + ahead, b.v + dv, sim.t);
          return c.kn * Math.cos(rad(c.set - brg));
        };
        const L = help(-0.3 * look);
        const R = help(0.3 * look);
        if (R - L > 0.15) return [1, R > 0 ? 'more fair current right' : 'less foul current right'];
        if (L - R > 0.15) return [-1, L > 0 ? 'more fair current left' : 'less foul current left'];
        return shifts();
      }
      case 'pressure': {
        const ahead = (up ? 0.15 : -0.15) * look;
        const L = windAt(b.u + ahead, b.v - 0.3 * look, sim.t).kn;
        const R = windAt(b.u + ahead, b.v + 0.3 * look, sim.t).kn;
        if (R - L > 1) return [1, 'more wind right'];
        if (L - R > 1) return [-1, 'more wind left'];
        return shifts();
      }
      default:
        return shifts();
    }
  }

  /**
   * Race tactics: keep out of the corners, cover the nearest boat behind once
   * ahead (same tack, between it and the mark), otherwise play the shifts.
   * (Laylines and clear air are handled before this is asked.)
   */
  function tactician(b, up, tgt, shifts) {
    const off = b.v - tgt.v;
    if (Math.abs(off) > 0.45 * W && Math.sign(off) === b.tack) return [-b.tack, 'out of the corner'];
    if (up) {
      const rival = sim.boats
        .filter(
          (o) =>
            o !== b &&
            o.finishedAt == null &&
            o.leg === b.leg &&
            o.mode === 'up' &&
            o.dist > b.dist &&
            o.dist - b.dist < COVER_NM &&
            Math.abs(o.v - b.v) < 0.25,
        )
        .sort((x, y) => x.dist - y.dist)[0];
      if (rival && rival.tack !== b.tack) return [rival.tack, `covering ${rival.label}`];
    }
    return shifts();
  }

  /** Minutes to reach the boat's spot on the line from a standstill, sailing close-hauled. */
  function timeToLine(b, w) {
    const full = Math.max(0.3, boatSpeed(boat.tackTwa, w.kn, boat));
    const below = Math.max(0, belowLine(b));
    // The spot is SPOT_OVER beyond the line on the same path: scale down to the line.
    const toLine = (dist(b, b.spot) * below) / (below + SPOT_OVER);
    return (toLine / full) * 60 + (b.go ? 0 : ACCEL_MIN);
  }

  /** Before the gun and until the boat has started properly. Returns the heading. */
  function startHeading(b, w, t) {
    const below = belowLine(b);
    // Aim for the boat's spot on the line, but no higher than close-hauled.
    const toSpot = brgTo(b, b.spot);
    const closeHauled = Math.abs(angleDiff(toSpot, w.dir)) < boat.tackTwa ? w.dir - boat.tackTwa : toSpot;
    // Your boat before the gun: sail where you steer it (find a gap, check the line),
    // then GO to sheet in for the line from wherever you are.
    if (b.strategy === 'user' && !b.go && b.preHdg != null && !b.ocs) {
      b.spot = spotAt(clamp(lineFrac(b), 0.05, 0.95));
      if (t >= 0.5) b.go = true;
      else {
        b.tack = angleDiff(b.preHdg, w.dir) > 0 ? 1 : -1;
        return b.preHdg;
      }
    }
    if (t < 0) {
      if (!b.go) {
        if (b.strategy !== 'user') {
          // Time to sail to the spot at full speed, plus a few seconds to speed up.
          const need = timeToLine(b, w) + (b.plan.early - b.plan.late) / 60;
          if (-t <= need) b.go = true;
        }
      }
      return b.go ? closeHauled : w.dir - 30; // luffing, sails flapping, while waiting
    }
    if (b.strategy === 'user' && !b.go && t > 0.5) b.go = true; // don't sit there all race
    if (b.ocs) {
      // Over early: dip back below the line, then start again.
      if (below > 0.006) {
        b.ocs = false;
        b.spot = spotAt(clamp(lineFrac(b), 0.15, 0.85)); // start again from here
        return closeHauled;
      }
      return brgTo(b, { u: b.u + lineN.u, v: b.v + lineN.v });
    }
    return b.go ? closeHauled : w.dir - 30;
  }

  function stepBoat(b, dt) {
    if (b.finishedAt != null) return;
    const t = sim.t;
    const w0 = windAt(b.u, b.v, t);
    const sh = shadowAt(b, w0.dir);
    const w = { dir: w0.dir, kn: w0.kn * sh };
    b.shadowLoss = 1 - sh;
    const cur = currentAt(b.u, b.v, t);
    b.wind = w;
    b.avgDir += (angleDiff(w.dir, b.avgDir) * dt) / 240; // ~4-minute running average
    const prev = { u: b.u, v: b.v };
    let heading;

    if (b.leg === 0) {
      b.mode = 'start';
      heading = startHeading(b, w, t);
      b.dist = Math.max(0, belowLine(b));
    } else {
      const mark = target(b);
      // land in the way: sail for the next point on the way round it
      const tgt = viaFor(b, mark) ?? mark;
      const brg = brgTo(b, tgt);
      b.dist = dist(b, mark);
      const twaT = Math.abs(angleDiff(brg, w.dir));
      const spdEst = Math.max(1, b.speed);
      // Heading that makes good the bearing to the target, allowing for the current.
      const direct = brg - angleDiff(cogOf(brg, spdEst, cur).cog, brg);
      const twaDirect = Math.abs(angleDiff(direct, w.dir));
      const rounding = b.rounding && b.sub > 0; // in the middle of rounding a mark
      const reachable = twaT > boat.tackTwa + 2 && twaT < boat.gybeTwa - 2 && twaDirect >= boat.tackTwa && twaDirect <= boat.gybeTwa + 10;
      const reachSide = angleDiff(w.dir, direct) > 0 ? -1 : 1; // the tack the wind puts you on, heading for the mark
      // Your boat changes tack only when you say so (mark roundings apart): past the
      // layline it keeps sailing on, as it would on the water.
      const userHolds = b.strategy === 'user' && !b.autoLayline && !rounding && reachable && reachSide !== b.tack;
      b.hint = userHolds ? 'past' : '';
      if (reachable && !userHolds) {
        b.mode = 'reach';
        heading = direct;
        if (reachSide !== b.tack) doTack(b, b.why === 'you' ? 'you' : 'layline'); // a real tack or gybe, not a free one
      } else {
        const up = userHolds ? twaT < 90 : Math.min(twaT, twaDirect) <= boat.tackTwa + 2;
        b.mode = up ? 'up' : 'down';
        const A = up ? boat.tackTwa : boat.gybeTwa;
        const sgn = up ? 1 : -1;
        const fetchBy = (tk) => tk * angleDiff(brg, cogOf(w.dir + tk * A, spdEst, cur).cog) * sgn;
        const fetches = (tk) => fetchBy(tk) >= 0;
        const ready = t >= b.maneuverUntil;
        // land ahead: tack (or gybe) if the other way has more room
        const room = seaRoom(b, w.dir + b.tack * A);
        const shore = !atMark(b) && landAhead(b, w.dir + b.tack * A, room) && seaRoom(b, w.dir - b.tack * A) > room && t - b.lastTackAt > SHORE_MIN;
        if (shore && ready) doTack(b, up ? 'tacked off the shore' : 'gybed off the shore');
        else if (b.strategy === 'user' && !rounding) {
          if (b.pendingTack && ready) doTack(b, 'you');
          else if (b.autoLayline && ready && !fetches(b.tack) && fetches(-b.tack)) doTack(b, 'layline');
        } else if (!fetches(b.tack)) {
          // on the layline: tack once it can lay the mark with a little to spare, and
          // don't tack straight back for a small header (that's how boats dither)
          const layline = fetchBy(-b.tack) >= (rounding ? 0 : LAY_OVER) && (rounding || b.why !== 'layline' || t - b.lastTackAt > LAY_MIN);
          let want;
          let why = '';
          if (layline || rounding) [want, why] = [-b.tack, rounding ? 'rounding' : 'layline'];
          else if (Math.abs(b.v) > 1.7 * W && Math.sign(b.v) === b.tack) [want, why] = [-b.tack, 'edge of the course'];
          else if (up && b.shadowLoss > 0.12 && t - b.lastTackAt > CLEAR_AIR_MIN) [want, why] = [-b.tack, 'clear air'];
          else [want, why] = decide(b, { up, A, brg, w, cur, spd: spdEst, tgt });
          // don't tack (for tactics) straight back towards the shore
          if (want !== b.tack && !rounding && landAhead(b, w.dir + want * A) && seaRoom(b, w.dir + b.tack * A) > seaRoom(b, w.dir + want * A)) want = b.tack;
          // rounding: don't tack onto a course that runs into the mark; sail on a bit first
          if (rounding && want !== b.tack) {
            const m = M[b.rounding[b.sub].mark];
            const h = rad(w.dir - b.tack * A);
            const ahead = { u: b.u + 0.03 * Math.cos(h), v: b.v + 0.03 * Math.sin(h) };
            if (segDist(m, b, ahead) < MARK_CLEAR && dist(b, m) < 0.03) want = b.tack;
          }
          const clearAir = why === 'clear air';
          if (want !== b.tack && ready && (layline || rounding || t - b.lastTackAt > (clearAir ? CLEAR_AIR_MIN : MIN_TACK_MIN))) doTack(b, why);
        }
        b.pendingTack = false;
        if (b.strategy === 'user' && !userHolds && !rounding && !fetches(b.tack) && fetches(-b.tack)) b.hint = 'layline';
        if (fetches(b.tack) && !userHolds) {
          heading = direct;
          if (up && Math.abs(angleDiff(heading, w.dir)) < A) heading = w.dir + b.tack * A;
        } else heading = w.dir + b.tack * A;
        // Your boat downwind: steer hotter or deeper than the best angle to chase a puff
        // (hotter is faster but further to sail; deeper is slower but more straight at the mark).
        if (b.strategy === 'user' && !up && !rounding && b.steer) {
          const a = angleDiff(heading, w.dir);
          heading = w.dir + (Math.sign(a) || b.tack) * clamp(Math.abs(a) + b.steer, STEER_MIN_TWA, 180);
        }
      }
    }
    if (b.mode !== 'down') b.steer = 0; // back to the best angle at the next run

    // Land close ahead even so (a bay, an island upwind on both tacks, a mark course over
    // a point): steer along the shore — the nearest heading on this tack with sea room.
    // Recovering from a tack or gybe: not yet back on the best angle (too low upwind,
    // too high downwind), and the speed is still building.
    const recF = b.recoverUntil > t ? clamp((t - b.recoverFrom) / (b.recoverUntil - b.recoverFrom), 0, 1) : 1;
    b.recovering = t >= b.maneuverUntil && recF < 1;
    if (b.recovering && (b.mode === 'up' || b.mode === 'down')) heading += b.tack * (b.mode === 'up' ? 1 : -1) * RECOVER_OFF * (1 - recF);

    if (isLand && b.leg > 0 && !atMark(b) && landAhead(b, heading)) {
      const side = Math.sign(angleDiff(heading, w.dir)) || b.tack;
      let found = null;
      for (let d = 10; d <= 170 && found == null; d += 10)
        for (const h of [heading + d, heading - d]) {
          const a = angleDiff(h, w.dir);
          if (Math.sign(a) !== side || Math.abs(a) < boat.tackTwa) continue;
          if (!landAhead(b, h)) {
            found = h;
            break;
          }
        }
      if (found != null) heading = found;
    }

    b.heading = heading;
    b.twa = Math.abs(angleDiff(heading, w.dir));
    const maneuver = t < b.maneuverUntil;
    const luffing = b.leg === 0 && !b.go && !b.ocs && b.preHdg == null;
    // the slow spell after the windward mark: hoisting the spinnaker / bearing away and easing
    if (b.mode === 'up') b.wasUp = true;
    else if (b.mode === 'down' && b.wasUp) {
      b.wasUp = false;
      b.hoistUntil = t + b.hoistSec / 60;
    }
    const hoisting = t < b.hoistUntil;
    const recovering = b.recovering ? b.keep + (1 - b.keep) * recF : 1;
    let tgtSpeed = luffing ? 0.3 : boatSpeed(b.twa, w.kn, boat) * (maneuver ? b.keep : recovering) * (hoisting ? (boat.hoistLoss ?? 0.8) : 1);
    // Computer boats burn off spare seconds before the gun by easing the sails.
    if (b.leg === 0 && b.go && t < 0 && b.strategy !== 'user' && !b.ocs) {
      const full = Math.max(0.3, boatSpeed(boat.tackTwa, w.kn, boat));
      const below = Math.max(0, belowLine(b));
      const atFull = ((dist(b, b.spot) * below) / (below + SPOT_OVER) / full) * 60;
      const aimAt = -t - (b.plan.early - b.plan.late) / 60;
      const relag = 0.1 * (1 - Math.min(1, b.speed / full)); // time to get back up to speed
      if (atFull + relag < aimAt - 0.01) tgtSpeed *= 0.45;
    }
    b.speed += (tgtSpeed - b.speed) * Math.min(1, dt / 6);
    const c = cogOf(heading, b.speed, cur);
    b.cog = c.cog;
    b.sog = c.sog;
    b.u += (c.du * dt) / 3600;
    b.v += (c.dv * dt) / 3600;
    const last = b.trail[b.trail.length - 1];
    if (Math.hypot(b.u - last.u, b.v - last.v) > 0.004) b.trail.push({ u: b.u, v: b.v, s: b.sog ?? 0, t: sim.t });

    // Progress: start, mark roundings, finish.
    const tNew = t + dt / 60;
    if (b.leg === 0) {
      if (t < 0 && tNew >= 0 && belowLine(b) < 0) {
        b.ocs = b.wasOcs = true; // over the line at the gun
      } else if (tNew >= 0 && !b.ocs && belowLine(prev) > 0 && belowLine(b) <= 0) {
        if (crosses(prev, b, lineA, lineB)) {
          b.startedAt = tNew;
          nextLeg(b, tNew);
        } else b.ocs = true; // missed the line: go back round and cross it properly
      }
    } else if (seq[b.leg] === 'FINISH') {
      if (crosses(prev, b, ...finishLine(M))) nextLeg(b, tNew);
    } else if (b.rounding) {
      const p = b.rounding[b.sub];
      const nextP = b.rounding[b.sub + 1];
      const m = M[p.mark];
      // near enough to the point, as long as the way on to the next one keeps clear of the mark
      const onward = nextP ?? { u: m.u + 4 * ROUND_R * p.way.u, v: m.v + 4 * ROUND_R * p.way.v };
      const clear = segDist(m, b, onward) > Math.min(MARK_CLEAR, dist(p, m) * 0.8);
      const near = dist(b, p) < ARRIVE_NM || (nextP && dist(b, p) < 2 * ARRIVE_NM && dist(b, nextP) < dist(p, nextP));
      if ((near && clear) || passedOutside(prev, b, p)) {
        b.sub += 1;
        if (b.sub >= b.rounding.length) nextLeg(b, tNew);
      }
    }
  }

  /** Advance the simulation by dt seconds (internally in 1-second steps). */
  sim.step = (seconds) => {
    let left = seconds;
    while (left > 0 && !sim.done) {
      const dt = Math.min(1, left);
      left -= dt;
      for (const b of sim.boats) stepBoat(b, dt);
      sim.t += dt / 60;
      if (sim.boats.every((b) => b.finishedAt != null) || sim.t > MAX_MIN) sim.done = true;
    }
  };

  /** Run until every boat (except a user boat nobody is steering) has finished. */
  sim.runToEnd = () => {
    while (!sim.done && sim.boats.some((b) => b.finishedAt == null && b.strategy !== 'user')) sim.step(30);
  };

  sim.tack = (id = 'user') => {
    const b = sim.boats.find((x) => x.id === id);
    if (b && b.finishedAt == null) b.pendingTack = true;
  };

  /**
   * Your boat downwind: steer `deg` degrees deeper (+) or hotter (−) than the best
   * gybing angle (absolute, so a repeated online message does no harm). Kept within
   * a broad reach and a dead run.
   */
  sim.steer = (id = 'user', deg = 0) => {
    const b = sim.boats.find((x) => x.id === id);
    if (!b || b.finishedAt != null || !Number.isFinite(deg)) return;
    b.steer = clamp(Math.round(deg), STEER_MIN_TWA - boat.gybeTwa, 180 - boat.gybeTwa);
  };
  sim.STEER_STEP = STEER_STEP;

  /** Start lesson: the user's boat sheets in and goes for the line. */
  sim.go = (id = 'user') => {
    const b = sim.boats.find((x) => x.id === id);
    if (!b) return;
    b.go = true;
    b.preHdg = null;
  };
  /**
   * Before the gun: steer your boat yourself (course-frame heading, absolute so a
   * repeated online message does no harm). It stops waiting and sails; GO again
   * to sheet in for the line.
   */
  sim.preSteer = (id = 'user', hdg) => {
    const b = sim.boats.find((x) => x.id === id);
    if (!b || b.leg !== 0 || b.finishedAt != null || !Number.isFinite(hdg)) return;
    b.preHdg = ((hdg % 360) + 360) % 360;
    b.go = false;
  };

  /** Pre-start numbers for a boat: NM below the line, minutes to the line at full speed. */
  sim.lineInfo = (b) => ({ below: belowLine(b), minutes: b.spot ? timeToLine(b, b.wind) : NaN });

  /** Leaderboard: finished first by time, then by legs and rounding progress, then distance to go. */
  sim.ranking = () =>
    sim.boats
      .slice()
      .sort(
        (a, b) =>
          (a.finishedAt ?? Infinity) - (b.finishedAt ?? Infinity) || b.leg - a.leg || (b.sub || 0) - (a.sub || 0) || a.dist - b.dist,
      );

  // ---- online races: the host sends snapshots, the other players show them
  const SNAP_KEYS = ['u', 'v', 'heading', 'sog', 'speed', 'tack', 'mode', 'leg', 'sub', 'dist', 'finishedAt', 'tacks', 'shadowLoss', 'recovering', 'why', 'whyAt', 'go', 'ocs', 'wasOcs', 'startedAt', 'hint', 'steer', 'preHdg'];
  const r4 = (x) => (typeof x === 'number' ? Math.round(x * 1e5) / 1e5 : x);
  /** The race now, compactly: { t, done, b: [[id, …SNAP_KEYS]] }. */
  sim.snapshot = () => ({ t: r4(sim.t), done: sim.done, b: sim.boats.map((b) => [b.id, ...SNAP_KEYS.map((k) => r4(b[k] ?? null))]) });
  /**
   * Take the race from a host's snapshot (this copy keeps running between them).
   * `keep(id, row)` can leave a boat as it is here (row: the snapshot's values for
   * it) — e.g. your own boat while the host hasn't seen your last TACK yet.
   */
  sim.applySnapshot = (snap, { keep } = {}) => {
    if (!snap || !Number.isFinite(snap.t) || !Array.isArray(snap.b)) return;
    sim.t = snap.t;
    sim.done = !!snap.done;
    for (const row of snap.b) {
      if (!Array.isArray(row) || row.length !== SNAP_KEYS.length + 1) continue;
      const b = sim.boats.find((x) => x.id === row[0]);
      if (!b || !Number.isFinite(row[1]) || !Number.isFinite(row[2])) continue;
      if (keep?.(b.id, Object.fromEntries(SNAP_KEYS.map((k, i) => [k, row[i + 1]])))) continue;
      SNAP_KEYS.forEach((k, i) => (b[k] = row[i + 1]));
      if (b.finishedAt == null) b.pendingTack = false;
      b.wind = windAt(b.u, b.v, sim.t);
      b.avgDir += angleDiff(b.wind.dir, b.avgDir) * 0.05;
      const last = b.trail[b.trail.length - 1];
      if (Math.hypot(b.u - last.u, b.v - last.v) > 0.004) b.trail.push({ u: b.u, v: b.v, s: b.sog ?? 0, t: sim.t });
    }
  };

  /** Distance still to sail (NM) along the course, mark to mark (0 once finished). */
  sim.toGo = (b) => {
    if (b.finishedAt != null) return 0;
    let d = b.leg === 0 ? Math.max(0, belowLine(b)) : b.dist;
    for (let i = b.leg; i + 1 < seq.length; i++) d += dist(seqPoint(i), seqPoint(i + 1));
    return d;
  };

  /** Is boat b lifted (+) or headed (−) compared with the recent average wind, in degrees? */
  sim.liftOf = (b) => -b.tack * angleDiff(b.wind.dir, b.avgDir);

  return sim;
}
