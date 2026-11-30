// Stories from Icelandic waters: passage races replayed on the real map with a
// simple model of the local weather that decided them. Pure — no DOM.
//
// Not a forecast or a tidal-stream atlas: the wind and current are illustrative
// models built to show one effect clearly (sólfarsvindar along the south coast,
// the tidal race off Reykjanes). The coastline is Landmælingar's, simplified.
//
// Time t is in hours since the story starts; clock time = startHour + t (GMT,
// which is Iceland's local time). Distances NM, speeds knots, directions °T
// (wind = direction it blows FROM, current = direction it sets TO).

import { distanceNm, bearing, destination, norm360 } from './geo.js';
import { boatSpeed } from './sim.js';
import { BOAT_PRESETS } from './race.js';

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (x) => {
  x = clamp(x, 0, 1);
  return x * x * (3 - 2 * x);
};
const KX = 60 * Math.cos(rad(63.8)); // NM per degree of longitude around 63.8°N
const toXY = (lat, lon) => ({ x: lon * KX, y: lat * 60 });

// ---------------------------------------------------------------------------
// Coast
// ---------------------------------------------------------------------------

/** Prepare data/sw-coast.json: rings for land tests, coast segments for distances. */
export function makeCoast(json) {
  const rings = json.rings.map((r) => r.pts);
  const segs = [];
  for (const r of json.rings) {
    for (let i = 0; i + 1 < r.pts.length; i++) {
      if (r.edge[i] && r.edge[i + 1]) continue; // tile boundary, not coastline
      const a = toXY(...r.pts[i]);
      const b = toXY(...r.pts[i + 1]);
      segs.push({ a, b, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
    }
  }
  // The sea breeze is driven by the mainland; leave out islands (Vestmannaeyjar, Eldey).
  const VEY = toXY(63.43, -20.27);
  const ELDEY = toXY(63.74, -22.96);
  const mainlandSegs = segs.filter(
    (s) => Math.hypot(s.a.x - VEY.x, s.a.y - VEY.y) > 12 && Math.hypot(s.a.x - ELDEY.x, s.a.y - ELDEY.y) > 2,
  );
  /** Is the point on land? */
  function isLand(p) {
    for (const pts of rings) {
      let ins = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [yi, xi] = pts[i];
        const [yj, xj] = pts[j];
        if (yi > p.lat !== yj > p.lat && p.lon < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) ins = !ins;
      }
      if (ins) return true;
    }
    return false;
  }
  /** Distance to the nearest coast (NM) and the bearing from that coast point out to p. */
  function nearest(p, { mainland = false } = {}) {
    const q = toXY(p.lat, p.lon);
    const list = mainland ? mainlandSegs : segs;
    let best = Infinity;
    let bx = 0;
    let by = 0;
    for (const s of list) {
      // quick reject: farther than the best so far in x or y
      if (q.x < s.minX - best || q.x > s.maxX + best || q.y < s.minY - best || q.y > s.maxY + best) continue;
      const dx = s.b.x - s.a.x;
      const dy = s.b.y - s.a.y;
      const L2 = dx * dx + dy * dy || 1e-12;
      const k = clamp(((q.x - s.a.x) * dx + (q.y - s.a.y) * dy) / L2, 0, 1);
      const cx = s.a.x + k * dx;
      const cy = s.a.y + k * dy;
      const d = Math.hypot(q.x - cx, q.y - cy);
      if (d < best) [best, bx, by] = [d, cx, cy];
    }
    return { d: best, outBrg: norm360(deg(Math.atan2(q.x - bx, q.y - by))) };
  }
  // Coastline as polylines (tile-boundary edges left out), for drawing.
  const lines = [];
  for (const r of json.rings) {
    let run = [];
    for (let i = 0; i < r.pts.length; i++) {
      run.push(r.pts[i]);
      const edgeNext = i + 1 < r.pts.length && r.edge[i] && r.edge[i + 1];
      if (edgeNext || i + 1 === r.pts.length) {
        if (run.length > 1) lines.push(run);
        run = [];
      }
    }
  }
  return { isLand, nearest, rings, lines };
}

// ---------------------------------------------------------------------------
// Stories
// ---------------------------------------------------------------------------

const START = { lat: 64.168, lon: -21.985 }; // just outside Reykjavík harbour
const FINISH = { lat: 63.452, lon: -20.27 }; // off the harbour mouth, Heimaey
// Out of Faxaflói and round Reykjanes, common to both boats.
const TO_ROST = [START, { lat: 64.13, lon: -22.2 }, { lat: 64.11, lon: -22.6 }, { lat: 64.1, lon: -22.8 }, { lat: 63.93, lon: -22.82 }];
const ROST = { lat: 63.745, lon: -22.8 }; // through Reykjanesröst, between Reykjanes and Eldey
// Along the south coast about 1½–2 NM off.
const INSHORE = [
  { lat: 63.8, lon: -22.43 }, // off Grindavík
  { lat: 63.8, lon: -22.05 }, // off Krýsuvíkurberg
  { lat: 63.8, lon: -21.65 }, // off Selvogur
  { lat: 63.82, lon: -21.36 }, // off Þorlákshöfn
  { lat: 63.8, lon: -21.06 }, // off Stokkseyri
  { lat: 63.73, lon: -20.76 }, // off Þjórsá
  { lat: 63.62, lon: -20.45 }, // off Landeyjar
  { lat: 63.49, lon: -20.3 },
  FINISH,
];
// Straight for Heimaey: the rhumb line, 10–15 NM off the coast.
const OFFSHORE = [{ lat: 63.7, lon: -22.4 }, { lat: 63.55, lon: -21.3 }, { lat: 63.47, lon: -20.45 }, FINISH];
// Round outside Eldey, clear of the tidal race: a few miles longer.
const OUTSIDE_ELDEY = [{ lat: 63.86, lon: -23.0 }, { lat: 63.72, lon: -23.12 }, { lat: 63.64, lon: -22.7 }];

export const STORIES = [
  {
    id: 'solfar',
    title: 'Sólfarsvindar: Reykjavík – Vestmannaeyjar',
    intro:
      'A sunny summer day with high pressure: only a light, fickle easterly over the sea. On days like this the sun heats the land and the sólfarsvindur — a sea breeze — blows in towards the south coast in the afternoon, strongest close to the shore and fading a few miles out. The winner knew it and sailed along the coast. You took the straight line to Heimaey.',
    startHour: 1,
    boat: 'keelboat',
    gradient: [
      { t: 0, dir: 35, kn: 12 },
      { t: 5, dir: 50, kn: 8 },
      { t: 8, dir: 80, kn: 3.5 },
      { t: 12, dir: 95, kn: 2.5 },
      { t: 60, dir: 95, kn: 2.5 },
    ],
    thermal: { kn: 14, reachNm: 5, veer: 30, nightKn: 4 },
    rost: { maxKn: 1.5, slackT: 3, coastKn: 0.8 },
    boats: [
      { id: 'winner', name: 'The winner (inshore)', color: '#2ec27e', route: [...TO_ROST, ROST, ...INSHORE] },
      { id: 'you', name: 'You (straight line)', color: '#ff006e', route: [...TO_ROST, ROST, ...OFFSHORE] },
    ],
    chapters: [
      { t: 0, text: 'A night start off Reykjavík in a fresh north-easterly that will die away by morning. Clear sky: high pressure.' },
      { t: 5.5, text: 'Off Hafnir, heading for Reykjanesröst. The gradient wind is dying to a light easterly.' },
      { t: 8, text: 'Through the röst together. Now the choice: straight for Heimaey, or along the coast?' },
      { t: 11, text: 'Midday: the sólfarsvindur builds along the south coast — see the stronger wind blowing in towards the shore. The inshore boat reaches along at 6–7 knots.' },
      { t: 13, text: 'Offshore, the sea breeze never reaches you: under 3 knots of easterly, almost on the nose.' },
      { t: 19, text: 'Evening: the sea breeze fades. In the night a light land breeze comes off the shore — again only close to the coast. The inshore boat keeps moving; you barely do.' },
      { t: 33, text: 'Morning of day 2. The winner is already in Heimaey. The sólfarsvindur builds again near the coast — but you are far out at sea.' },
      { finish: 'winner', text: 'The winner finishes at Heimaey.' },
      { finish: 'you', text: 'You finish — about half a day behind. Lesson: on a sunny day with light gradient wind, stay close to the coast where the sólfarsvindur blows.' },
    ],
  },
  {
    id: 'rost',
    title: 'Reykjanesröst: stuck in the tidal race',
    intro:
      'The next year, a fresh southerly. Between Reykjanes and Eldey the tidal stream runs hard through Reykjanesröst — several knots at its strongest — over an uneven bottom, so the water is full of overfalls, and whenever the stream runs against the wind the sea becomes short, steep and breaking. You went straight in, beating into the southerly with the stream running north, against you. The winner checked the tide and went round outside Eldey.',
    startHour: 6,
    boat: 'keelboat',
    gradient: [
      { t: 0, dir: 165, kn: 14 },
      { t: 12, dir: 160, kn: 13 },
      { t: 60, dir: 155, kn: 12 },
    ],
    thermal: null,
    rost: { maxKn: 5, slackT: 11, coastKn: 1 },
    boats: [
      { id: 'winner', name: 'The winner (outside Eldey)', color: '#2ec27e', route: [...TO_ROST, ...OUTSIDE_ELDEY, ...OFFSHORE.slice(1)] },
      { id: 'you', name: 'You (through the röst)', color: '#ff006e', route: [...TO_ROST, ROST, ...OFFSHORE] },
    ],
    chapters: [
      { t: 0, text: 'The start off Reykjavík in a fresh southerly. A fast reach out of Faxaflói.' },
      { t: 4.6, text: 'Off Hafnir the routes split. The winner has checked the tide: the stream in the röst will be running north for hours. They head out to pass west of Eldey — a few miles longer, but clear of the race.' },
      { t: 5.9, text: 'You beat into Reykjanesröst. The stream runs north at several knots — as fast as you can sail to windward.' },
      { t: 8, text: 'Hours later you are still in the röst, tacking back and forth and sometimes going backwards over the ground, while the winner sails on outside Eldey.' },
      { t: 10.1, text: 'Towards slack water the stream eases and you finally get through, four hours after you arrived. Soon the stream turns south against the wind and the röst becomes a mess of short, steep, breaking seas — watch it on the map.' },
      { finish: 'winner', text: 'The winner finishes at Heimaey.' },
      { finish: 'you', text: 'You finish hours behind. Lesson: check the tidal stream before the rastir (Reykjanesröst, Garðskagaröst). With the wind against the tide, wait for slack — or give the race a wide berth.' },
    ],
  },
];

// ---------------------------------------------------------------------------
// Wind and current
// ---------------------------------------------------------------------------

/** Wind from a gradient table (vector interpolation). */
function gradientAt(table, t) {
  let i = 0;
  while (i + 1 < table.length && table[i + 1].t <= t) i++;
  const a = table[i];
  const b = table[Math.min(i + 1, table.length - 1)];
  const f = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
  return addWind({ dir: a.dir, kn: a.kn * (1 - f) }, { dir: b.dir, kn: b.kn * f });
}

/** Sum of two winds as vectors (both given as FROM directions). */
export function addWind(a, b) {
  const x = a.kn * Math.sin(rad(a.dir)) + b.kn * Math.sin(rad(b.dir));
  const y = a.kn * Math.cos(rad(a.dir)) + b.kn * Math.cos(rad(b.dir));
  return { dir: norm360(deg(Math.atan2(x, y))), kn: Math.hypot(x, y) };
}

/**
 * Sólfarsvindur strength factor by hour of day: builds from about 10, strongest
 * 14–17, gone by about 21. Negative at night = light land breeze.
 */
export function thermalFactor(hour) {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 10 && h < 14) return smooth((h - 10) / 4);
  if (h >= 14 && h < 17) return 1;
  if (h >= 17 && h < 21) return 1 - smooth((h - 17) / 4);
  if (h >= 23 || h < 6) return -1;
  return 0;
}

/** Reykjanesröst: centre between Reykjanes and Eldey, stream along the channel (N–S). */
export const ROST_ZONE = { lat: 63.785, lon: -22.83, rNm: 3.5, axis: 340, share: 1 };
/** Garðskagaröst, off Garðskagi: a smaller race, in step with Reykjanesröst. */
export const GARDSKAGI_ZONE = { lat: 64.1, lon: -22.76, rNm: 1.8, axis: 20, share: 0.55 };

export function makeWorld(story, coast) {
  const cache = new Map();
  const coastAt = (p) => {
    const k = `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
    let c = cache.get(k);
    if (!c) {
      c = coast.nearest(p, { mainland: true });
      if (cache.size > 50000) cache.clear();
      cache.set(k, c);
    }
    return c;
  };

  /** The sea-breeze / land-breeze part of the wind at p, time t. */
  function thermalAt(p, t) {
    const th = story.thermal;
    if (!th) return { dir: 0, kn: 0 };
    const f = thermalFactor(story.startHour + t);
    if (!f) return { dir: 0, kn: 0 };
    const { d, outBrg } = coastAt(p);
    if (f > 0) {
      // Blows in from the sea, veering through the afternoon.
      const hour = (story.startHour + t) % 24;
      const veer = th.veer * clamp((hour - 12) / 6, 0, 1);
      return { dir: norm360(outBrg + veer), kn: f * th.kn * Math.exp(-d / th.reachNm) };
    }
    return { dir: norm360(outBrg + 180), kn: th.nightKn * Math.exp(-d / 2.5) }; // off the land at night
  }

  function windAt(p, t) {
    return addWind(gradientAt(story.gradient, t), thermalAt(p, t));
  }

  /**
   * Tidal stream in Reykjanesröst: reverses every ~6¼ h (semidiurnal), strongest in
   * the middle of the channel, fading outside it. Positive = setting north along
   * the channel axis. Slack at t = slackT (turning from north-going to south-going).
   */
  function currentAt(p, t) {
    const r = story.rost;
    if (!r) return { set: 0, kn: 0, signed: 0 };
    // One tide drives it all: + = the "north-going" half of the cycle in the röst.
    const phase = -Math.sin((2 * Math.PI * (t - r.slackT)) / 12.42);
    let x = 0;
    let y = 0;
    const add = (set, kn) => {
      x += kn * Math.sin(rad(set));
      y += kn * Math.cos(rad(set));
    };
    // The tidal races off the points: Reykjanesröst and Garðskagaröst.
    let signed = 0;
    for (const z of [ROST_ZONE, GARDSKAGI_ZONE]) {
      const v = r.maxKn * z.share * phase * Math.exp(-((distanceNm(p, z) / z.rNm) ** 2));
      if (z === ROST_ZONE) signed = v;
      add(z.axis, v);
    }
    // The tidal stream along the coast: strongest near the shore, fading offshore.
    // It runs west along the south coast while the röst runs north, then turns.
    if (r.coastKn) {
      const { d, outBrg } = coastAt(p);
      add(norm360(outBrg + 90), r.coastKn * phase * Math.exp(-d / 5));
    }
    const kn = Math.hypot(x, y);
    return { set: norm360(deg(Math.atan2(x, y))), kn, signed };
  }

  /** Steep seas: a strong stream running against the wind. */
  function wavesAgainst(p, t) {
    const c = currentAt(p, t);
    if (c.kn < 1) return 0;
    const w = windAt(p, t);
    const windTo = norm360(w.dir + 180);
    const opp = Math.cos(rad(windTo - c.set)); // −1 = straight against
    return opp < -0.3 ? clamp(c.kn / 3, 0, 1) * clamp(w.kn / 12, 0, 1) * -opp : 0;
  }

  return { windAt, currentAt, thermalAt, wavesAgainst, coastAt };
}

// ---------------------------------------------------------------------------
// The passage
// ---------------------------------------------------------------------------

/** Boat speed with very light wind: below ~2½ kn a keelboat barely moves. */
const speedIn = (twa, tws, boat) => boatSpeed(twa, tws, boat) * (tws < 2.5 ? tws / 2.5 : 1);

/**
 * Best speed made good towards `brg` in the wind w: tries every heading within
 * 90° of the bearing (so beating and reaching both work), returns the VMG.
 */
export function bestVmg(brg, w, boat) {
  let best = 0;
  let bestH = brg;
  for (let dh = -90; dh <= 90; dh += 2) {
    const h = brg + dh;
    const twa = Math.abs(((((h - w.dir) % 360) + 540) % 360) - 180);
    const v = speedIn(twa, w.kn, boat) * Math.cos(rad(dh));
    if (v > best) [best, bestH] = [v, h];
  }
  return { vmg: best, heading: norm360(bestH) };
}

/**
 * Sail the whole story ahead of time, every `dtMin` minutes, so it can be
 * played and scrubbed. Each boat follows its route at its best VMG along the
 * route, plus the current along the route (it can be pushed backwards).
 */
export function runStory(story, coast, { dtMin = 2, maxH = 60 } = {}) {
  const world = makeWorld(story, coast);
  const boat = BOAT_PRESETS[story.boat] ?? BOAT_PRESETS.keelboat;
  const dt = dtMin / 60;
  const boats = story.boats.map((b) => ({ ...b, pos: { ...b.route[0] }, wp: 1, finishedAt: null, sailed: 0, track: [] }));
  const frames = [];
  for (let t = 0; t <= maxH + 1e-9; t += dt) {
    const frame = { t, boats: [] };
    for (const b of boats) {
      const w = world.windAt(b.pos, t);
      const c = world.currentAt(b.pos, t);
      let sog = 0;
      let heading = 0;
      let state = 'sailing';
      if (b.finishedAt != null) state = 'finished';
      else {
        const target = b.route[b.wp];
        const brg = bearing(b.pos, target);
        const v = bestVmg(brg, w, boat);
        heading = v.heading;
        // Rough water slows the boat: overfalls wherever the stream runs strongly in
        // the tidal race, and short, steep seas when it runs against the wind.
        const steep = world.wavesAgainst(b.pos, t);
        const rough = Math.min(0.65, 0.6 * steep + 0.08 * c.kn);
        if (steep > 0.2) state = 'steep seas';
        else if (c.kn > 2) state = 'overfalls';
        const along = c.kn * Math.cos(rad(c.set - brg)); // current along the route
        sog = v.vmg * (1 - rough) + along;
        const dist = distanceNm(b.pos, target);
        const step = sog * dt;
        if (step >= dist) {
          b.pos = { ...target };
          b.wp += 1;
          if (b.wp >= b.route.length) b.finishedAt = t + dist / Math.max(0.1, sog);
        } else b.pos = destination(b.pos, brg, step); // negative step = pushed back
        b.sailed += Math.max(0, step);
      }
      if (sog < 0) state = 'going backwards';
      else if (state !== 'finished' && sog < 1) state = 'stuck';
      frame.boats.push({ id: b.id, lat: b.pos.lat, lon: b.pos.lon, sog, heading, state, wind: w, current: c, wp: b.wp });
    }
    frames.push(frame);
    if (boats.every((b) => b.finishedAt != null) && t > Math.max(...boats.map((b) => b.finishedAt)) + 0.5) break;
  }
  const finish = Object.fromEntries(boats.map((b) => [b.id, b.finishedAt]));
  // Chapters that happen at a boat's finish get their time now.
  const chapters = story.chapters
    .map((c) => ({ ...c, t: c.finish ? finish[c.finish] : c.t }))
    .filter((c) => c.t != null)
    .sort((a, b) => a.t - b.t);
  return { story, world, frames, dt, finish, chapters, boat };
}

/** Route length in NM. */
export const routeNm = (route) => route.slice(1).reduce((a, p, i) => a + distanceNm(route[i], p), 0);

/** "Day 1 14:20" for a story time. */
export function storyClock(story, t) {
  const total = Math.round((story.startHour + t) * 60);
  const day = Math.floor(total / 1440) + 1;
  const m = total % 1440;
  return `Day ${day} ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
