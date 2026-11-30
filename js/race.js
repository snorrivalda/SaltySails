// Regatta planning: race-course templates, leg analysis, laylines (with current),
// start-line bias and start-line distance/time. Pure functions — no DOM.
//
// Conventions: TWD = true wind direction the wind blows FROM (°T). TWA = angle
// between boat heading and TWD (0 = head to wind). Starboard tack = wind over the
// starboard (right) side, i.e. heading = TWD − TWA; port tack heading = TWD + TWA.
// Distances in NM, speeds in knots.

import { distanceNm, bearing, destination, norm360 } from './geo.js';

const M_PER_NM = 1852;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
/** Signed smallest angle a − b in (−180, 180]. */
export const angleDiff = (a, b) => {
  const d = norm360(a - b);
  return d > 180 ? d - 360 : d;
};

// ---------------------------------------------------------------------------
// Boat performance (simple targets — edit to your boat)
// ---------------------------------------------------------------------------

/**
 * Targets for about 12 kn of wind: tacking angle and speed upwind, reaching
 * speed, gybing angle and speed downwind, length. Not class polars — starting
 * points to adjust. Optional: windUp / windDown, how speed scales with the wind
 * strength ([tws, factor] points; 1 at 12 kn), and tackSec / gybeSec, how long a
 * tack or gybe takes, and hoistSec / hoistLoss, how long after the windward
 * mark the boat is slow (hoisting the spinnaker, or bearing away and easing the
 * sheets) and how much speed it has meanwhile. Without them generic values are used.
 */
export const BOAT_PRESETS = {
  optimist: {
    label: 'Optimist',
    tackTwa: 46,
    upSpeed: 3.4,
    reachSpeed: 4.4,
    gybeTwa: 168, // runs almost dead downwind (often a little by the lee)
    downSpeed: 4,
    lengthM: 2.3,
    tackSec: 5,
    gybeSec: 5,
    hoistSec: 3, // bear away and ease the sheet at the windward mark
    hoistLoss: 0.8,
    // small and light: quick in light air, overpowered and slower in a breeze
    windUp: [[0, 0], [3, 0.45], [6, 0.78], [9, 0.96], [12, 1], [16, 0.93], [22, 0.8]],
    windDown: [[0, 0], [3, 0.45], [6, 0.78], [9, 0.96], [12, 1], [16, 1], [22, 0.95]],
  },
  ilca: {
    label: 'ILCA (Laser)',
    tackTwa: 42,
    upSpeed: 5.2,
    reachSpeed: 7.5,
    gybeTwa: 165, // sails by the lee downwind
    downSpeed: 6.2,
    lengthM: 4.2,
    tackSec: 6,
    gybeSec: 6,
    hoistSec: 3,
    hoistLoss: 0.8,
    // upwind it tops out once fully hiked; downwind it surfs and planes in a breeze
    windUp: [[0, 0], [3, 0.4], [6, 0.72], [9, 0.92], [12, 1], [16, 1.03], [22, 1.03]],
    windDown: [[0, 0], [3, 0.4], [6, 0.7], [9, 0.88], [12, 1], [16, 1.2], [22, 1.35]],
  },
  '29er': {
    label: '29er (skiff)',
    tackTwa: 40,
    upSpeed: 6.6,
    reachSpeed: 12.5,
    gybeTwa: 140, // asymmetric spinnaker: sails high and fast downwind, gybing through ~80°
    downSpeed: 11.5,
    lengthM: 4.4,
    tackSec: 8,
    gybeSec: 9,
    hoistSec: 8, // spinnaker hoist: slow until the kite is up and drawing
    hoistLoss: 0.55,
    // planes as soon as there is breeze, and downwind it keeps getting faster
    windUp: [[0, 0], [3, 0.35], [6, 0.68], [9, 0.9], [12, 1], [16, 1.05], [22, 1.05]],
    windDown: [[0, 0], [3, 0.3], [6, 0.52], [9, 0.8], [12, 1], [16, 1.3], [22, 1.45]],
  },
  dinghy: { label: 'Dinghy (generic)', tackTwa: 45, upSpeed: 4.5, reachSpeed: 6, gybeTwa: 150, downSpeed: 5, lengthM: 4.2 },
  sportboat: { label: 'Sportboat (generic)', tackTwa: 42, upSpeed: 6, reachSpeed: 8, gybeTwa: 145, downSpeed: 8.5, lengthM: 7, hoistSec: 8, hoistLoss: 0.6 },
  keelboat: { label: 'Keelboat / cruiser-racer (generic)', tackTwa: 40, upSpeed: 6, reachSpeed: 7, gybeTwa: 155, downSpeed: 6.5, lengthM: 10, hoistSec: 10, hoistLoss: 0.65 },
};

// ---------------------------------------------------------------------------
// Course templates
// ---------------------------------------------------------------------------

/**
 * Start line from the committee boat (starboard end, looking upwind) and the
 * pin, square to the wind.
 */
function lineSquareToWind(boat, twd, lengthM) {
  return { boat, pin: destination(boat, norm360(twd - 90), lengthM / M_PER_NM) };
}
const mid = (a, b) => ({ lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 });

/**
 * Gates in a course sequence and their two marks: [starboard mark, port mark].
 * Boats pass between the marks and round either one — the "s" mark to
 * starboard, the "p" mark to port.
 */
export const GATES = { GATE: ['G4S', 'G4P'], TOPGATE: ['T1S', 'T1P'] };

/**
 * Build a course. `type`: 'wl' (windward–leeward: one windward mark, or a
 * windward gate with `topGate`, and a leeward gate), 'triangle' (60°
 * Olympic-style triangle) or 'custom' (start/finish only). Single marks are
 * rounded to port. Returns { type, twd, topGate, marks: {id: {name, role, lat, lon}}, sequence }.
 */
export function buildCourse({ type = 'wl', committee, twd, legNm = 1, lineM = 150, laps = 2, gateM = 60, topGate = false }) {
  const { boat, pin } = lineSquareToWind(committee, twd, lineM);
  const startMid = mid(boat, pin);
  const up = twd;
  const down = norm360(twd + 180);
  const marks = {
    SB: { name: 'Committee boat', role: 'start', ...boat },
    SP: { name: 'Pin', role: 'start', ...pin },
  };
  const seq = ['START'];

  if (type === 'wl') {
    const m1 = destination(startMid, up, legNm);
    if (topGate) {
      // windward gate: 1s is the right-hand mark looking upwind (rounded to starboard), 1p the left
      marks.T1S = { name: '1s', role: 'gate', ...destination(m1, norm360(up + 90), gateM / 2 / M_PER_NM) };
      marks.T1P = { name: '1p', role: 'gate', ...destination(m1, norm360(up - 90), gateM / 2 / M_PER_NM) };
    } else marks.M1 = { name: '1', role: 'mark', ...m1 };
    // leeward gate just above the start line; 4s is the right-hand mark looking downwind
    const gc = destination(startMid, up, 0.1);
    marks.G4S = { name: '4s', role: 'gate', ...destination(gc, norm360(down + 90), gateM / 2 / M_PER_NM) };
    marks.G4P = { name: '4p', role: 'gate', ...destination(gc, norm360(down - 90), gateM / 2 / M_PER_NM) };
    for (let lap = 0; lap < laps; lap++) {
      seq.push(topGate ? 'TOPGATE' : 'M1');
      if (lap < laps - 1) seq.push('GATE');
    }
  } else if (type === 'triangle') {
    // equilateral triangle: leeward mark 3 near the start, 1 upwind, wing mark 2 to port (looking upwind)
    const m3 = destination(startMid, up, 0.05);
    const m1 = destination(m3, up, legNm);
    const m2 = destination(m3, norm360(twd - 60), legNm);
    marks.M1 = { name: '1', role: 'mark', ...m1 };
    marks.M2 = { name: '2', role: 'mark', ...m2 };
    marks.M3 = { name: '3', role: 'mark', ...m3 };
    for (let lap = 0; lap < laps; lap++) {
      seq.push('M1', lap === 0 ? 'M2' : null, 'M3');
    }
  } else if (type === 'training') {
    // simple training course: one windward mark; the start line is also the finish,
    // and on every lap but the last the pin end is the bottom mark (left to port)
    marks.M1 = { name: '1', role: 'mark', ...destination(startMid, up, legNm) };
    for (let lap = 0; lap < laps; lap++) seq.push('M1', lap < laps - 1 ? 'SP' : null);
  }
  if (type !== 'training') {
    // finish line just below the start line, square to the wind
    const fb = destination(boat, down, 0.05);
    const f = lineSquareToWind(fb, twd, lineM * 0.6);
    marks.FB = { name: 'Finish boat', role: 'finish', ...f.boat };
    marks.FP = { name: 'Finish pin', role: 'finish', ...f.pin };
  }
  seq.push('FINISH');
  return { type, twd, topGate: type === 'wl' && topGate, marks, sequence: seq.filter(Boolean) };
}

/** The finish line's two ends [pin, boat]: its own line, or the start line on a training course. */
export const finishLine = (marks) => (marks.FB ? [marks.FP, marks.FB] : [marks.SP, marks.SB]);

/** A point representing a sequence entry (lines and gates by their middle). */
export function pointOf(course, id) {
  const m = course.marks;
  if (id === 'START') return mid(m.SB, m.SP);
  if (id === 'FINISH') return m.FB ? mid(m.FB, m.FP) : mid(m.SB, m.SP); // a training course finishes on the start line
  if (GATES[id]) return mid(m[GATES[id][0]], m[GATES[id][1]]);
  return m[id];
}
/** Bearing the course is laid along: from the start line's middle to the first mark. */
export const courseAxis = (course) => bearing(pointOf(course, 'START'), pointOf(course, course.sequence[1] ?? 'FINISH'));

/**
 * Turn the whole course, keeping its shape, about the middle of the start line so
 * the first mark lies straight upwind of `twd`. Returns a new course with the
 * marks moved and `twd` set; `pivot` defaults to the start line's middle.
 */
export function rotateCourse(course, twd, pivot = pointOf(course, 'START')) {
  const turn = norm360(twd) - courseAxis(course);
  const marks = {};
  for (const [id, m] of Object.entries(course.marks)) {
    const d = distanceNm(pivot, m);
    marks[id] = d < 1e-9 ? { ...m } : { ...m, ...destination(pivot, norm360(bearing(pivot, m) + turn), d) };
  }
  return { ...course, marks, twd: norm360(twd) };
}

export const labelOf = (course, id) =>
  id === 'START' ? 'Start' : id === 'FINISH' ? 'Finish' : id === 'SP' ? 'Pin (bottom mark)' : id === 'GATE' ? 'Gate 4s/4p' : id === 'TOPGATE' ? 'Gate 1s/1p' : course.marks[id]?.name ?? id;

// ---------------------------------------------------------------------------
// Legs and timing
// ---------------------------------------------------------------------------

/** Kind of leg for a given TWA of the rhumb line. */
export function legKind(twa, boat) {
  const a = Math.abs(twa);
  if (a < boat.tackTwa) return 'beat';
  if (a > boat.gybeTwa) return 'run';
  return 'reach';
}

/**
 * Time for a leg with simple targets. Beats and runs are sailed at the target
 * TWA, so the distance sailed is longer than the rhumb line (VMG); reaches are
 * sailed straight. Current (set °T, drift kn) is added as a vector.
 * Returns { kind, twa, sailedNm, minutes, longTack }.
 */
export function legEstimate(from, to, twd, boat, current = null) {
  const dist = distanceNm(from, to);
  const brg = bearing(from, to);
  const twa = angleDiff(brg, twd); // + = rhumb line to the right of the wind (port tack side)
  const kind = legKind(twa, boat);
  let speedAlong; // knots along the rhumb line, through the water
  let sailedNm = dist;
  let longTack = null;
  if (kind === 'beat' || kind === 'run') {
    const t = kind === 'beat' ? boat.tackTwa : boat.gybeTwa;
    const v = kind === 'beat' ? boat.upSpeed : boat.downSpeed;
    // VMG along the rhumb line for the better tack/gybe and its mirror
    const a1 = Math.abs(angleDiff(norm360(twd + t), brg)); // port-tack heading vs rhumb
    const a2 = Math.abs(angleDiff(norm360(twd - t), brg)); // starboard-tack heading vs rhumb
    // sailing two boards that add up to the rhumb line
    const s = Math.sin(rad(a1 + a2));
    const legA = s > 1e-6 ? (dist * Math.sin(rad(a2))) / s : dist; // distance on port board
    const legB = s > 1e-6 ? (dist * Math.sin(rad(a1))) / s : 0; // on starboard board
    sailedNm = legA + legB;
    speedAlong = (v * dist) / sailedNm;
    longTack = legA >= legB ? 'port' : 'starboard';
  } else {
    speedAlong = boat.reachSpeed;
  }
  // current component along the rhumb line
  if (current && Number.isFinite(current.kn) && Number.isFinite(current.set)) {
    speedAlong += current.kn * Math.cos(rad(angleDiff(current.set, brg)));
  }
  const minutes = speedAlong > 0.1 ? (dist / speedAlong) * 60 : Infinity;
  return { from, to, dist, brg, twa, kind, sailedNm, minutes, longTack };
}

/** All legs of a course with estimates and the running total. */
export function analyseCourse(course, boat, twd = course.twd, current = null) {
  const pts = course.sequence.map((id) => ({ id, p: pointOf(course, id) }));
  let total = 0;
  return pts.slice(1).map(({ id, p }, i) => {
    const e = legEstimate(pts[i].p, p, twd, boat, current);
    total += e.minutes;
    return { n: i + 1, fromId: pts[i].id, toId: id, ...e, totalMinutes: total };
  });
}

// ---------------------------------------------------------------------------
// Laylines
// ---------------------------------------------------------------------------

/** Course over ground (°T) and speed for a heading/boat speed plus current. */
export function cog(heading, speed, current) {
  let e = speed * Math.sin(rad(heading));
  let n = speed * Math.cos(rad(heading));
  if (current && Number.isFinite(current.kn)) {
    e += current.kn * Math.sin(rad(current.set));
    n += current.kn * Math.cos(rad(current.set));
  }
  return { cog: norm360(deg(Math.atan2(e, n))), sog: Math.hypot(e, n) };
}

/**
 * Laylines for a mark approached upwind ('up') or downwind ('down'): the two
 * lines through the mark that a boat on each tack/gybe sails along to fetch it,
 * over the ground (so current bends them). Returns
 * [{ tack: 'starboard'|'port', heading, cog, bearingFromMark }].
 */
export function laylines(twd, boat, approach = 'up', current = null) {
  const twa = approach === 'up' ? boat.tackTwa : boat.gybeTwa;
  const v = approach === 'up' ? boat.upSpeed : boat.downSpeed;
  return [
    { tack: 'starboard', heading: norm360(twd - twa) },
    { tack: 'port', heading: norm360(twd + twa) },
  ].map((l) => {
    const g = cog(l.heading, v, current);
    return { ...l, cog: g.cog, sog: g.sog, bearingFromMark: norm360(g.cog + 180) };
  });
}

// ---------------------------------------------------------------------------
// Start line
// ---------------------------------------------------------------------------

/**
 * Start-line bias. Positive = committee-boat (starboard) end favoured.
 * gainM = how much further upwind the favoured end is (metres);
 * gainBoatLengths for a given boat length.
 */
export function lineBias(boatEnd, pinEnd, twd, boatLengthM = 7) {
  const lineBrg = bearing(boatEnd, pinEnd); // committee boat -> pin
  const square = norm360(lineBrg + 90); // perpendicular pointing upwind when square
  const bias = angleDiff(twd, square);
  const lengthM = distanceNm(boatEnd, pinEnd) * M_PER_NM;
  const gainM = lengthM * Math.sin(rad(Math.abs(bias)));
  return {
    bias,
    favoured: Math.abs(bias) < 2 ? 'square' : bias > 0 ? 'boat' : 'pin',
    lengthM,
    gainM,
    gainBoatLengths: gainM / boatLengthM,
    lineBrg,
  };
}

/**
 * Own position relative to the start line: signed distance (m) — positive on
 * the pre-start (downwind) side — the closest point, and time to reach the line
 * at current SOG/COG (seconds; Infinity when not closing).
 */
export function lineDistance(pos, boatEnd, pinEnd, twd, sog = NaN, cogDeg = NaN) {
  // local flat projection around the line (metres)
  const o = boatEnd;
  const toXY = (p) => {
    const d = distanceNm(o, p) * M_PER_NM;
    const b = rad(bearing(o, p));
    return [d * Math.sin(b), d * Math.cos(b)];
  };
  const [px, py] = toXY(pos);
  const [qx, qy] = toXY(pinEnd);
  const L2 = qx * qx + qy * qy;
  const t = Math.max(0, Math.min(1, (px * qx + py * qy) / L2));
  const cx = t * qx;
  const cy = t * qy;
  const dist = Math.hypot(px - cx, py - cy);
  // side: compare with the upwind direction
  const ux = Math.sin(rad(twd));
  const uy = Math.cos(rad(twd));
  // normal of the line pointing downwind
  let nx = -qy;
  let ny = qx;
  if (nx * ux + ny * uy > 0) {
    nx = -nx;
    ny = -ny;
  }
  const nlen = Math.hypot(nx, ny);
  const signed = ((px * nx + py * ny) / nlen) >= 0 ? dist : -dist; // + = below the line (pre-start side)
  let seconds = Infinity;
  if (Number.isFinite(sog) && Number.isFinite(cogDeg) && sog > 0.2) {
    const vx = sog * Math.sin(rad(cogDeg));
    const vy = sog * Math.cos(rad(cogDeg));
    const closing = -(vx * nx + vy * ny) / nlen; // knots towards the line (upwind side)
    if (closing > 0.05 && signed > 0) seconds = (signed / M_PER_NM / closing) * 3600;
  }
  return { distM: signed, onCourseSide: signed < 0, fraction: t, seconds };
}

// ---------------------------------------------------------------------------
// Start sequence timer
// ---------------------------------------------------------------------------

/** Seconds left to the start (negative after), for a start time (ms). */
export const secondsToStart = (startAt, now = Date.now()) => (startAt - now) / 1000;

/**
 * Sync the countdown to the nearest whole minute (pressed on a sound/flag
 * signal). Returns the new start time (ms).
 */
export function syncToMinute(startAt, now = Date.now()) {
  const left = (startAt - now) / 1000;
  const mins = Math.max(0, Math.round(left / 60));
  return now + mins * 60 * 1000;
}

/** "4:59", "-0:12" */
export function formatCountdown(sec) {
  const s = Math.round(Math.abs(sec));
  return `${sec < 0 ? '+' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
