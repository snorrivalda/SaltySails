import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distanceNm, bearing, destination } from '../js/geo.js';
import {
  angleDiff,
  BOAT_PRESETS,
  buildCourse,
  rotateCourse,
  courseAxis,
  pointOf,
  legKind,
  legEstimate,
  analyseCourse,
  cog,
  laylines,
  lineBias,
  lineDistance,
  syncToMinute,
  formatCountdown,
} from '../js/race.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);
const CB = { lat: 64.15, lon: -22.0 }; // committee boat off Reykjavík
const boat = BOAT_PRESETS.sportboat;

test('angleDiff wraps', () => {
  assert.equal(angleDiff(10, 350), 20);
  assert.equal(angleDiff(350, 10), -20);
  assert.equal(angleDiff(180, 0), 180);
});

test('windward–leeward course: line square, windward mark dead upwind at leg length', () => {
  const c = buildCourse({ type: 'wl', committee: CB, twd: 230, legNm: 1.2, lineM: 200, laps: 2 });
  const start = pointOf(c, 'START');
  near(bearing(start, c.marks.M1), 230, 0.2, 'mark 1 upwind');
  near(distanceNm(start, c.marks.M1), 1.2, 1e-6);
  near(distanceNm(c.marks.SB, c.marks.SP) * 1852, 200, 0.5, 'line length');
  near(lineBias(c.marks.SB, c.marks.SP, 230).bias, 0, 0.1, 'square line');
  // pin is to the left of the committee boat looking upwind
  near(bearing(c.marks.SB, c.marks.SP), 140, 0.2);
  // 4s is to the right looking downwind (= to the left looking upwind... i.e. towards 140°)
  near(angleDiff(bearing(pointOf(c, 'GATE'), c.marks.G4S), 50 + 90), 0, 1);
  assert.deepEqual(c.sequence, ['START', 'M1', 'GATE', 'M1', 'FINISH']);
  assert.equal(c.marks.M1A, undefined, 'no offset mark');
});

test('training course: one top mark, pin as the bottom mark, finish on the start line', () => {
  const c = buildCourse({ type: 'training', committee: CB, twd: 230, legNm: 0.5, lineM: 100, laps: 3 });
  assert.deepEqual(c.sequence, ['START', 'M1', 'SP', 'M1', 'SP', 'M1', 'FINISH']);
  assert.equal(c.marks.FB, undefined, 'no separate finish line');
  near(distanceNm(pointOf(c, 'FINISH'), pointOf(c, 'START')), 0, 1e-9);
  near(bearing(pointOf(c, 'START'), c.marks.M1), 230, 0.2);
  assert.deepEqual(buildCourse({ type: 'training', committee: CB, twd: 230, laps: 1 }).sequence, ['START', 'M1', 'FINISH']);
  const legs = analyseCourse(c, BOAT_PRESETS.dinghy);
  assert.deepEqual(legs.map((l) => l.kind), ['beat', 'run', 'beat', 'run', 'beat', 'run']);
});

test('windward–leeward with a windward gate', () => {
  const c = buildCourse({ type: 'wl', committee: CB, twd: 230, legNm: 1, lineM: 150, laps: 2, gateM: 60, topGate: true });
  assert.deepEqual(c.sequence, ['START', 'TOPGATE', 'GATE', 'TOPGATE', 'FINISH']);
  assert.equal(c.marks.M1, undefined);
  assert.equal(c.topGate, true);
  // gate centred 1 NM upwind of the line, 60 m wide, square to the wind; 1s on the right looking upwind
  near(distanceNm(pointOf(c, 'START'), pointOf(c, 'TOPGATE')), 1, 1e-6);
  near(bearing(pointOf(c, 'START'), pointOf(c, 'TOPGATE')), 230, 0.2);
  near(distanceNm(c.marks.T1S, c.marks.T1P) * 1852, 60, 0.5);
  near(bearing(c.marks.T1P, c.marks.T1S), 320, 0.5);
  assert.deepEqual(c.marks.T1S.name, '1s');
  const legs = analyseCourse(c, BOAT_PRESETS.keelboat);
  assert.deepEqual(legs.map((l) => l.kind), ['beat', 'run', 'beat', 'run']);
});

test('triangle course: equilateral, wing mark to port looking upwind', () => {
  const c = buildCourse({ type: 'triangle', committee: CB, twd: 0, legNm: 1, laps: 2 });
  near(distanceNm(c.marks.M3, c.marks.M1), 1, 1e-6);
  near(distanceNm(c.marks.M3, c.marks.M2), 1, 1e-6);
  near(distanceNm(c.marks.M1, c.marks.M2), 1, 0.01);
  assert.ok(c.marks.M2.lon < c.marks.M1.lon, 'wing mark west of the beat when wind is from N');
  assert.deepEqual(c.sequence, ['START', 'M1', 'M2', 'M3', 'M1', 'M3', 'FINISH']);
  const legs = analyseCourse(c, BOAT_PRESETS.keelboat);
  assert.deepEqual(
    legs.map((l) => l.kind),
    ['beat', 'reach', 'reach', 'beat', 'run', 'run'],
  );
});

test('leg kinds from TWA', () => {
  assert.equal(legKind(0, boat), 'beat');
  assert.equal(legKind(-41, boat), 'beat');
  assert.equal(legKind(90, boat), 'reach');
  assert.equal(legKind(-170, boat), 'run');
});

test('dead-upwind beat: sailed distance d/cos(tack angle), equal tacks', () => {
  const a = { lat: 64, lon: -22 };
  const b = destination(a, 0, 1);
  const e = legEstimate(a, b, 0, boat);
  assert.equal(e.kind, 'beat');
  near(e.sailedNm, 1 / Math.cos((boat.tackTwa * Math.PI) / 180), 1e-3);
  near(e.minutes, (e.sailedNm / boat.upSpeed) * 60, 1e-6);
  // wind 10° right of the rhumb line: starboard (heading 328°) points closest to the mark -> long tack
  const e2 = legEstimate(a, b, 10, boat);
  assert.equal(e2.longTack, 'starboard');
  assert.equal(legEstimate(a, b, -10, boat).longTack, 'port');
  assert.ok(e2.sailedNm < e.sailedNm, 'less tacking when the mark is not dead upwind');
});

test('current along the rhumb line changes leg time', () => {
  const a = { lat: 64, lon: -22 };
  const b = destination(a, 90, 1); // beam reach, wind from N
  const still = legEstimate(a, b, 0, boat);
  const fair = legEstimate(a, b, 0, boat, { set: 90, kn: 1 });
  const foul = legEstimate(a, b, 0, boat, { set: 270, kn: 1 });
  near(still.minutes, (1 / boat.reachSpeed) * 60, 1e-6);
  near(fair.minutes, (1 / (boat.reachSpeed + 1)) * 60, 1e-6);
  near(foul.minutes, (1 / (boat.reachSpeed - 1)) * 60, 1e-6);
});

test('laylines: symmetric without current, bent by current', () => {
  const [s, p] = laylines(0, boat, 'up');
  near(s.heading, 360 - boat.tackTwa, 1e-9);
  near(p.heading, boat.tackTwa, 1e-9);
  near(s.bearingFromMark, 180 - boat.tackTwa, 1e-9);
  near(p.bearingFromMark, 180 + boat.tackTwa, 1e-9);
  // current setting east pushes both tracks to the east
  const [s2, p2] = laylines(0, boat, 'up', { set: 90, kn: 1 });
  assert.ok(angleDiff(s2.cog, s.cog) > 0 && angleDiff(p2.cog, p.cog) > 0);
  near(cog(0, 5, { set: 90, kn: 5 }).cog, 45, 1e-9);
});

test('start-line bias: wind veer favours the committee-boat end', () => {
  const pin = destination(CB, 270, 200 / 1852); // line square to a northerly
  near(lineBias(CB, pin, 0).bias, 0, 0.1);
  const veer = lineBias(CB, pin, 10, 7);
  assert.equal(veer.favoured, 'boat');
  near(veer.gainM, 200 * Math.sin((10 * Math.PI) / 180), 0.5);
  near(veer.gainBoatLengths, veer.gainM / 7, 1e-9);
  assert.equal(lineBias(CB, pin, -10).favoured, 'pin');
});

test('distance and time to the line', () => {
  const pin = destination(CB, 270, 200 / 1852); // wind from N, line runs E–W
  const midLine = destination(CB, 270, 100 / 1852);
  const below = destination(midLine, 180, 50 / 1852); // 50 m below the line
  const r = lineDistance(below, CB, pin, 0, 5, 0); // 5 kn straight at the line
  near(r.distM, 50, 0.5);
  assert.equal(r.onCourseSide, false);
  near(r.seconds, (50 / 1852 / 5) * 3600, 0.5);
  const over = destination(midLine, 0, 20 / 1852);
  const r2 = lineDistance(over, CB, pin, 0);
  near(r2.distM, -20, 0.5);
  assert.equal(r2.onCourseSide, true);
  assert.equal(lineDistance(below, CB, pin, 0, 5, 180).seconds, Infinity, 'sailing away');
});

test('countdown sync and format', () => {
  const now = 1_000_000;
  assert.equal(syncToMinute(now + 4 * 60e3 + 50e3, now), now + 5 * 60e3);
  assert.equal(syncToMinute(now + 4 * 60e3 + 10e3, now), now + 4 * 60e3);
  assert.equal(formatCountdown(299.6), '5:00');
  assert.equal(formatCountdown(65), '1:05');
  assert.equal(formatCountdown(-12), '+0:12');
});

test('rotating a course turns it about the start line and keeps its shape', () => {
  const committee = { lat: 64.15, lon: -21.95 };
  for (const type of ['training', 'wl', 'triangle']) {
    const c = buildCourse({ type, committee, twd: 230, legNm: 0.2, lineM: 30 });
    assert.ok(Math.abs(angleDiff(courseAxis(c), 230)) < 0.5, `${type} laid to the wind`);
    const r = rotateCourse(c, 275);
    assert.equal(r.twd, 275);
    assert.ok(Math.abs(angleDiff(courseAxis(r), 275)) < 0.5, `${type} turned to the new wind`);
    const s0 = pointOf(c, 'START');
    const s1 = pointOf(r, 'START');
    assert.ok(distanceNm(s0, s1) < 1e-4, 'start line stays put');
    const ids = Object.keys(c.marks);
    for (const a of ids)
      for (const b of ids) assert.ok(Math.abs(distanceNm(c.marks[a], c.marks[b]) - distanceNm(r.marks[a], r.marks[b])) < 1e-4, `${type} ${a}-${b} distance kept`);
    assert.equal(c.twd, 230, 'original untouched');
  }
});
