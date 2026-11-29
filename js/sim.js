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

import { angleDiff, pointOf } from './race.js';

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
  const k = Math.min(1.1, Math.max(0, tws / 12) ** 0.6);
  return v * k;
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
  user: { label: 'You', color: '#ff006e', short: '★', tip: 'You decide when to tack and gybe.' },
};

/**
 * Lesson scenarios. Angles relative to the course axis (+ = veer, wind shifts
 * clockwise / to the right). `lesson` is shown after the race as the debrief.
 */
export const SCENARIOS = [
  {
    id: 'shifty',
    title: 'Shifty offshore breeze',
    intro: 'Wind blowing off the land swings back and forth, about 10° each way every 6 minutes. Typical of an offshore wind coming down off hills and buildings.',
    watch: 'Watch the wind arrows swing. When your bow is pushed away from the mark (a header), tack — you will be lifted on the new tack.',
    lesson: 'In oscillating wind: tack on the headers, sail the lifts, and stay near the middle so you are ready for the next shift. Boats that sail far to one side miss half the shifts.',
    seed: 11,
    wind: { kn: 10, osc: { amp: 10, period: 6, phase: 0.6 } },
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
    wind: { kn: 10, side: { kn: -3.5, deg: 0 }, osc: { amp: 4, period: 7 } },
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
    id: 'tide',
    title: 'Tide against you',
    intro: 'The tidal current flows straight down the course, against you upwind. It is strongest in the deep water on the right and weakest in the shallows on the left. After 35 minutes the tide turns.',
    watch: 'Watch the blue current arrows. Who gets to the first mark first? What changes after the tide turns?',
    lesson: 'Upwind against the tide, get out of the current — sail in the shallow water where it is weaker. When the tide is with you, go where it is strongest. Always check the tide table before racing!',
    seed: 16,
    wind: { kn: 9, osc: { amp: 4, period: 7 } },
    current: { set: 180, kn: 0.8, sideKn: 0.8, turnMin: 35 },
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

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

const ROUND_NM = 0.025; // ~45 m: close enough to call the mark rounded
const TACK_SEC = 8; // manoeuvre time; speed drops during it
const MIN_TACK_MIN = 0.75; // AI won't tack more often than this (except at the layline)
const MAX_MIN = 180;

/**
 * Create a simulation. `geom` from courseGeometry(); `boat` targets (BOAT_PRESETS);
 * `fleet` list of strategy ids (one boat each; 'user' is steered by you).
 */
export function createSim({ scenario, geom, boat, fleet }) {
  const sc = scenario;
  const W = geom.W;
  const rnd = mulberry32(sc.seed ?? 1);

  // Gust patches, seeded so a scenario always plays the same.
  const area = { uMin: geom.uMin - 0.6, uMax: geom.uMax + 0.6 };
  const puffs = [];
  const P = sc.wind.puffs;
  for (let i = 0; P && i < P.n; i++) {
    puffs.push({
      u0: area.uMin + rnd() * (area.uMax - area.uMin),
      v: (rnd() * 2 - 1) * 1.4 * W,
      r: P.r * (0.7 + 0.6 * rnd()),
      kn: P.kn * (0.6 + 0.6 * rnd()),
      deg: P.deg * (0.6 + 0.6 * rnd()),
    });
  }
  const puffRate = (sc.wind.kn * 0.9) / 60; // NM per minute, drifting down the course

  function puffAt(p, t) {
    const L = area.uMax - area.uMin;
    const travelled = area.uMax - p.u0 + puffRate * t;
    return { u: area.uMax - (((travelled % L) + L) % L), v: p.v, r: p.r, kn: p.kn, deg: p.deg };
  }

  /** Sea-breeze front position across the course (v), or null before it starts. */
  function frontAt(t) {
    const b = sc.wind.breeze;
    if (!b || t < b.startMin) return null;
    return b.side * 1.6 * W - b.side * 3.2 * W * clamp((t - b.startMin) / b.crossMin, 0, 1);
  }

  function windAt(u, v, t) {
    const w = sc.wind;
    const s = clamp(v / W, -1.5, 1.5);
    let dir = (w.dir || 0) + (w.side?.deg || 0) * s;
    if (w.osc?.amp) dir += w.osc.amp * Math.sin((2 * Math.PI * t) / w.osc.period + (w.osc.phase || 0));
    if (w.trendDeg) dir += w.trendDeg * clamp(t / (w.trendMin || 40), 0, 1);
    let kn = w.kn + (w.side?.kn || 0) * s;
    for (const p0 of puffs) {
      const p = puffAt(p0, t);
      const d2 = (u - p.u) ** 2 + (v - p.v) ** 2;
      if (d2 < p.r * p.r) {
        const f = 1 - d2 / (p.r * p.r);
        kn += p.kn * f;
        dir += p.deg * f;
      }
    }
    kn = Math.max(0, kn);
    const front = frontAt(t);
    if (front != null) {
      const b = w.breeze;
      const f = smooth(0.5 + ((v - front) * b.side) / 0.25);
      if (f > 0) {
        // Blend as vectors: where the two winds meet they partly cancel (the calm zone).
        const x = (1 - f) * kn * Math.sin(rad(dir)) + f * b.kn * Math.sin(rad(b.deg));
        const y = (1 - f) * kn * Math.cos(rad(dir)) + f * b.kn * Math.cos(rad(b.deg));
        kn = Math.hypot(x, y);
        dir = deg(Math.atan2(x, y));
      }
    }
    return { dir, kn };
  }

  function currentAt(u, v, t) {
    const c = sc.current;
    if (!c || !(c.kn || c.sideKn)) return { set: 0, kn: 0 };
    let k = Math.max(0, c.kn + (c.sideKn || 0) * clamp(v / W, -1.5, 1.5));
    if (c.turnMin != null) k *= clamp((c.turnMin - t) / 8, -1, 1); // slack, then the other way
    return { set: c.set, kn: k };
  }

  const sim = {
    t: 0,
    scenario: sc,
    geom,
    boat,
    puffs: () => puffs.map((p) => puffAt(p, sim.t)),
    front: () => frontAt(sim.t),
    windAt,
    currentAt,
    boats: [],
    done: false,
  };

  // Line up the fleet along the start line, just below it, on starboard.
  const lineA = geom.marks.SP;
  const lineB = geom.marks.SB;
  fleet.forEach((strategy, i) => {
    const f = (i + 0.5) / fleet.length;
    const pos = { u: lineA.u + (lineB.u - lineA.u) * f - 0.004, v: lineA.v + (lineB.v - lineA.v) * f };
    const w = windAt(pos.u, pos.v, 0);
    sim.boats.push({
      id: strategy,
      strategy,
      ...STRATEGIES[strategy],
      u: pos.u,
      v: pos.v,
      tack: -1,
      heading: w.dir - boat.tackTwa,
      speed: boatSpeed(boat.tackTwa, w.kn, boat) * 0.8,
      leg: 1,
      lastTackAt: -10,
      maneuverUntil: -1,
      tacks: 0,
      roundings: [],
      finishedAt: null,
      trail: [{ u: pos.u, v: pos.v }],
      avgDir: w.dir,
      wind: w,
      mode: 'up',
      dist: 0,
      pendingTack: false,
    });
  });

  function target(b) {
    const id = geom.sequence[b.leg];
    const m = geom.marks;
    if (id === 'GATE') return dist(b, m.G4S) < dist(b, m.G4P) ? m.G4S : m.G4P;
    if (id === 'FINISH') return { u: (m.FB.u + m.FP.u) / 2, v: (m.FB.v + m.FP.v) / 2 };
    if (id === 'START') return { u: (m.SB.u + m.SP.u) / 2, v: (m.SB.v + m.SP.v) / 2 };
    return m[id];
  }

  function arrived(b) {
    const id = geom.sequence[b.leg];
    const m = geom.marks;
    if (id === 'GATE') return dist(b, m.G4S) < ROUND_NM || dist(b, m.G4P) < ROUND_NM;
    if (id === 'FINISH' || id === 'START') {
      const [a, c] = id === 'FINISH' ? [m.FP, m.FB] : [m.SP, m.SB];
      // distance to the line segment
      const L2 = (c.u - a.u) ** 2 + (c.v - a.v) ** 2 || 1e-9;
      const k = clamp(((b.u - a.u) * (c.u - a.u) + (b.v - a.v) * (c.v - a.v)) / L2, 0, 1);
      return Math.hypot(b.u - (a.u + k * (c.u - a.u)), b.v - (a.v + k * (c.v - a.v))) < ROUND_NM;
    }
    return dist(b, m[id]) < ROUND_NM;
  }

  /** Course over ground for a heading, with the current. */
  function cogOf(h, spd, cur) {
    const x = spd * Math.cos(rad(h)) + cur.kn * Math.cos(rad(cur.set));
    const y = spd * Math.sin(rad(h)) + cur.kn * Math.sin(rad(cur.set));
    return { cog: deg(Math.atan2(y, x)), sog: Math.hypot(x, y), du: x, dv: y };
  }

  function doTack(b) {
    b.tack = -b.tack;
    b.lastTackAt = sim.t;
    b.maneuverUntil = sim.t + TACK_SEC / 60;
    b.tacks += 1;
  }

  /** Which tack the boat's strategy wants, given what it can see. */
  function decide(b, ctx) {
    const { up, A, brg, w, cur, spd, tgt } = ctx;
    const score = (tk) => Math.abs(angleDiff(cogOf(w.dir + tk * A, spd, cur).cog, brg));
    const shifts = () => (score(-b.tack) + 5 < score(b.tack) ? -b.tack : b.tack);
    switch (b.strategy) {
      case 'left':
        return -1;
      case 'right':
        return 1;
      case 'middle': {
        const off = b.v - tgt.v;
        if (off > 0.3 * W) return -1;
        if (off < -0.3 * W) return 1;
        return shifts();
      }
      case 'pressure': {
        const ahead = up ? 0.15 : -0.15;
        const L = windAt(b.u + ahead, b.v - 0.3, sim.t).kn;
        const R = windAt(b.u + ahead, b.v + 0.3, sim.t).kn;
        if (R - L > 1) return 1;
        if (L - R > 1) return -1;
        return shifts();
      }
      default:
        return shifts();
    }
  }

  function stepBoat(b, dt) {
    if (b.finishedAt != null) return;
    const t = sim.t;
    const w = windAt(b.u, b.v, t);
    const cur = currentAt(b.u, b.v, t);
    b.wind = w;
    b.avgDir += (angleDiff(w.dir, b.avgDir) * dt) / 240; // ~4-minute running average
    const tgt = target(b);
    const brg = brgTo(b, tgt);
    b.dist = dist(b, tgt);
    const twaT = Math.abs(angleDiff(brg, w.dir));
    const spdEst = Math.max(1, b.speed);

    let heading;
    // Heading that makes good the bearing to the mark, allowing for the current.
    const direct = brg - angleDiff(cogOf(brg, spdEst, cur).cog, brg);
    const twaDirect = Math.abs(angleDiff(direct, w.dir));
    if (twaT > boat.tackTwa + 2 && twaT < boat.gybeTwa - 2 && twaDirect >= boat.tackTwa && twaDirect <= boat.gybeTwa + 10) {
      b.mode = 'reach';
      heading = direct;
      // On a reach, sail on whichever tack the wind puts you.
      const side = angleDiff(w.dir, heading) > 0 ? -1 : 1;
      if (side !== b.tack) b.tack = side;
    } else {
      const up = Math.min(twaT, twaDirect) <= boat.tackTwa + 2;
      b.mode = up ? 'up' : 'down';
      const A = up ? boat.tackTwa : boat.gybeTwa;
      const sgn = up ? 1 : -1;
      const fetches = (tk) => tk * angleDiff(brg, cogOf(w.dir + tk * A, spdEst, cur).cog) * sgn >= 0;
      if (b.strategy === 'user') {
        if (b.pendingTack && t >= b.maneuverUntil) doTack(b);
      } else if (!fetches(b.tack)) {
        let want;
        if (fetches(-b.tack)) want = -b.tack; // layline
        else if (Math.abs(b.v) > 1.7 * W && Math.sign(b.v) === b.tack) want = -b.tack; // edge of the area
        else want = decide(b, { up, A, brg, w, cur, spd: spdEst, tgt });
        const layline = fetches(-b.tack);
        if (want !== b.tack && (layline || t - b.lastTackAt > MIN_TACK_MIN) && t >= b.maneuverUntil) doTack(b);
      }
      b.pendingTack = false;
      if (fetches(b.tack)) {
        // On the layline: steer for the mark, allowing for the current.
        heading = direct;
        if (up && Math.abs(angleDiff(heading, w.dir)) < A) heading = w.dir + b.tack * A;
      } else heading = w.dir + b.tack * A;
    }
    b.heading = heading;
    b.twa = Math.abs(angleDiff(heading, w.dir));
    const maneuver = t < b.maneuverUntil;
    const tgtSpeed = boatSpeed(b.twa, w.kn, boat) * (maneuver ? 0.45 : 1);
    b.speed += (tgtSpeed - b.speed) * Math.min(1, dt / 6);
    const c = cogOf(heading, b.speed, cur);
    b.cog = c.cog;
    b.sog = c.sog;
    b.u += (c.du * dt) / 3600;
    b.v += (c.dv * dt) / 3600;
    const last = b.trail[b.trail.length - 1];
    if (Math.hypot(b.u - last.u, b.v - last.v) > 0.01) b.trail.push({ u: b.u, v: b.v });

    if (arrived(b)) {
      b.roundings.push(t);
      b.leg += 1;
      if (b.leg >= geom.sequence.length) {
        b.finishedAt = t;
        b.dist = 0;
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

  /** Leaderboard: finished first by time, then by legs completed, then by distance to the next mark. */
  sim.ranking = () =>
    sim.boats
      .slice()
      .sort((a, b) => (a.finishedAt ?? Infinity) - (b.finishedAt ?? Infinity) || b.leg - a.leg || a.dist - b.dist);

  /** Is boat b lifted (+) or headed (−) compared with the recent average wind, in degrees? */
  sim.liftOf = (b) => -b.tack * angleDiff(b.wind.dir, b.avgDir);

  return sim;
}
