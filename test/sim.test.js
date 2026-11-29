import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCourse, BOAT_PRESETS } from '../js/race.js';
import { createSim, courseGeometry, makeFrame, boatSpeed, SCENARIOS } from '../js/sim.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);
const course = buildCourse({ type: 'wl', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 0.6, lineM: 120, laps: 2 });
const geom = courseGeometry(course);
const FLEET = ['left', 'right', 'middle', 'shifts', 'pressure'];
const scenario = (id) => SCENARIOS.find((s) => s.id === id);
const race = (id, boat = BOAT_PRESETS.dinghy) => {
  const sim = createSim({ scenario: scenario(id), geom, boat, fleet: FLEET });
  sim.runToEnd();
  return Object.fromEntries(sim.boats.map((b) => [b.id, b.finishedAt]));
};

test('course frame: round trip, windward mark straight up the axis', () => {
  const f = makeFrame({ lat: 64.15, lon: -22 }, 230);
  const p = { lat: 64.16, lon: -22.03 };
  const q = f.toLatLon(f.toLocal(p));
  near(q.lat, p.lat, 1e-12);
  near(q.lon, p.lon, 1e-12);
  near(geom.marks.M1.u, 0.6, 1e-3);
  near(geom.marks.M1.v, 0, 1e-3);
  assert.ok(geom.marks.SP.v < 0 && geom.marks.SB.v > 0, 'pin on the left, committee boat on the right');
});

test('polar: best VMG at the target angles, slower in light wind', () => {
  const b = BOAT_PRESETS.dinghy;
  const vmg = (a) => boatSpeed(a, 12, b) * Math.cos((a * Math.PI) / 180);
  for (const a of [25, 35, 55, 70]) assert.ok(vmg(a) < vmg(b.tackTwa), `upwind VMG at ${a}°`);
  for (const a of [110, 130, 170, 180]) assert.ok(-vmg(a) < -vmg(b.gybeTwa), `downwind VMG at ${a}°`);
  assert.ok(boatSpeed(90, 5, b) < boatSpeed(90, 12, b));
  assert.equal(boatSpeed(10, 12, b), 0);
});

test('scenarios are repeatable', () => {
  assert.deepEqual(race('gusts'), race('gusts'));
});

test('every scenario: the whole fleet finishes', () => {
  for (const sc of SCENARIOS) {
    const t = race(sc.id);
    for (const [id, fin] of Object.entries(t)) assert.ok(fin > 10 && fin < 120, `${sc.id}/${id} finished at ${fin}`);
  }
});

test('lessons hold: the strategy each scenario teaches wins', () => {
  for (const boat of [BOAT_PRESETS.dinghy, BOAT_PRESETS.keelboat]) {
    const veer = race('persistent', boat);
    assert.ok(veer.right < veer.left, 'veering wind: go right');
    const pressure = race('pressure', boat);
    assert.ok(pressure.left < pressure.right && pressure.left < pressure.shifts, 'more wind on the left: go left');
    const sea = race('seabreeze', boat);
    assert.ok(sea.right < sea.left && sea.right < sea.middle, 'sea breeze from the right: go right');
    const shifty = race('shifty', boat);
    assert.ok(shifty.shifts < shifty.left && shifty.shifts < shifty.right, 'oscillating: play the shifts');
    const tide = race('tide', boat);
    assert.ok(tide.left < tide.right && tide.left < tide.middle, 'foul tide: get into the weak current');
  }
});

test('sea breeze: light patch where the two winds meet', () => {
  const sim = createSim({ scenario: scenario('seabreeze'), geom, boat: BOAT_PRESETS.dinghy, fleet: ['left'] });
  sim.step(15 * 60);
  const front = sim.front();
  const atFront = sim.windAt(0.3, front, sim.t).kn;
  const inBreeze = sim.windAt(0.3, front + 0.5, sim.t).kn;
  assert.ok(atFront < inBreeze - 3, `front ${atFront} vs breeze ${inBreeze}`);
});

test('user boat only tacks when told to', () => {
  const sim = createSim({ scenario: scenario('shifty'), geom, boat: BOAT_PRESETS.dinghy, fleet: ['user'] });
  sim.step(120);
  const b = sim.boats[0];
  assert.equal(b.tacks, 0);
  assert.equal(b.tack, -1);
  sim.tack();
  sim.step(2);
  assert.equal(b.tacks, 1);
  assert.equal(b.tack, 1);
  assert.ok(Math.abs(sim.liftOf(b)) < 30);
});
