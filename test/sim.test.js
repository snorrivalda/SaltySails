import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCourse, BOAT_PRESETS } from '../js/race.js';
import { createSim, courseGeometry, makeFrame, boatSpeed, SCENARIOS, RACE_FLEET } from '../js/sim.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);
const course = buildCourse({ type: 'wl', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 0.6, lineM: 120, laps: 2 });
const geom = courseGeometry(course);
const FLEET = RACE_FLEET;
const scenario = (id) => SCENARIOS.find((s) => s.id === id);
const raceWith = (id, boat = BOAT_PRESETS.dinghy, shadow = true) => {
  const sc = scenario(id);
  const sim = createSim({ scenario: sc, geom, boat, fleet: sc.fleet ?? FLEET, shadow });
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

const race = (id, boat) => raceWith(id, boat);

test('scenarios are repeatable', () => {
  assert.deepEqual(race('gusts'), race('gusts'));
});

test('every scenario: the whole fleet finishes', () => {
  for (const sc of SCENARIOS) {
    const t = race(sc.id);
    for (const [id, fin] of Object.entries(t)) assert.ok(fin > 10 && fin < 120, `${sc.id}/${id} finished at ${fin}`);
  }
});

test('lessons hold: the strategy each scenario teaches wins (with and without wind shadow)', () => {
  for (const boat of Object.values(BOAT_PRESETS))
    for (const shadow of [true, false]) {
    const race = (id, b) => raceWith(id, b, shadow);
    const veer = race('persistent', boat);
    assert.ok(veer.right < veer.left, 'veering wind: go right');
    const pressure = race('pressure', boat);
    assert.ok(pressure.left < pressure.right && pressure.left < pressure.shifts, 'more wind on the left: go left');
    const sea = race('seabreeze', boat);
    assert.ok(sea.right < sea.left && sea.right < sea.middle, 'sea breeze from the right: go right');
    const shifty = race('shifty', boat);
    const player = Math.min(shifty.shifts, shifty.middle);
    assert.ok(player < shifty.left && player < shifty.right, 'oscillating: play the shifts');
    const tide = race('tide', boat);
    assert.ok(tide.left < tide.right && tide.left < tide.middle, 'foul tide: get into the weak current');
    // The start decides who leads at the windward mark (the race goes on with tactics after that).
    const sc = scenario('start');
    const s = createSim({ scenario: sc, geom, boat, fleet: sc.fleet, shadow });
    s.runToEnd();
    const m1 = Object.fromEntries(s.boats.map((b) => [b.id, b.roundings[1]]));
    assert.ok(m1.pin < m1.late && m1.pin < m1.early, 'pin end (favoured, on time) ahead of the late and OCS boats at mark 1');
    const order = Object.keys(m1).sort((a, b) => m1[a] - m1[b]);
    assert.ok(order.indexOf('pin') <= 1, `pin end leads at mark 1: ${order}`);
    assert.ok(s.boats.every((b) => b.finishedAt > 0), 'everyone finishes the full race');
    }
});

test('boats sail right round the marks, leaving them to port', () => {
  const sim = createSim({ scenario: scenario('shifty'), geom, boat: BOAT_PRESETS.dinghy, fleet: ['shifts'] });
  const b = sim.boats[0];
  const m1 = geom.marks.M1;
  let passedAbove = false;
  let passedRight = false;
  while (b.leg <= 1) {
    sim.step(1);
    if (Math.hypot(b.u - m1.u, b.v - m1.v) < 0.03) {
      if (b.u > m1.u + 0.004) passedAbove = true; // went past the mark upwind
      if (b.v > m1.v + 0.005) passedRight = true; // on the mark's right: mark on the boat's port side going up
    }
  }
  assert.ok(passedAbove && passedRight, 'went round the windward mark');
  // the whole race ends at the finish line
  sim.runToEnd();
  assert.ok(b.finishedAt > 0);
  assert.equal(b.roundings.length, geom.sequence.length - 1);
});

test('windward gate: boats round either mark, 1s to starboard and 1p to port', () => {
  const gcourse = buildCourse({ type: 'wl', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 0.6, lineM: 120, laps: 2, topGate: true });
  const g = courseGeometry(gcourse);
  for (const strategy of ['left', 'right']) {
    const sim = createSim({ scenario: scenario('shifty'), geom: g, boat: BOAT_PRESETS.dinghy, fleet: [strategy] });
    const b = sim.boats[0];
    let rounded = null;
    while (b.leg <= 1) {
      sim.step(1);
      if (b.rounding) rounded = b.rounding[0].mark;
    }
    assert.ok(rounded === 'T1S' || rounded === 'T1P', `${strategy}: rounded ${rounded}`);
    // a boat coming from the right takes the right-hand (1s) mark, from the left the 1p
    assert.equal(rounded, strategy === 'right' ? 'T1S' : 'T1P');
    sim.runToEnd();
    assert.ok(b.finishedAt > 0);
  }
});

test('wind shadow: less wind close behind (downwind of) another boat, none ahead', () => {
  const sc = { ...scenario('shifty'), wind: { kn: 10 } };
  const sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.dinghy, fleet: ['left', 'right'] });
  const [a, b] = sim.boats;
  a.u = 0.3;
  a.v = 0;
  b.v = 0;
  b.u = 0.3 - 0.005; // ~9 m straight downwind
  sim.step(1);
  assert.ok(b.shadowLoss > 0.12, `behind: ${b.shadowLoss}`);
  assert.equal(a.shadowLoss, 0);
  const off = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.dinghy, fleet: ['left', 'right'], shadow: false });
  Object.assign(off.boats[0], { u: 0.3, v: 0 });
  Object.assign(off.boats[1], { u: 0.295, v: 0 });
  off.step(1);
  assert.equal(off.boats[1].shadowLoss, 0);
});

test('start lesson: countdown, OCS boat goes back, on-time boats start near the gun', () => {
  const sc = scenario('start');
  const sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.dinghy, fleet: sc.fleet });
  assert.equal(sim.t, -sc.prestartMin);
  sim.runToEnd();
  const by = Object.fromEntries(sim.boats.map((b) => [b.id, b]));
  assert.ok(by.early.wasOcs, 'early boat was over at the gun');
  assert.ok(!by.pin.wasOcs && !by.midline.wasOcs && !by.late.wasOcs);
  for (const id of ['pin', 'midline', 'boatEnd']) assert.ok(by[id].startedAt * 60 < 13, `${id} started ${by[id].startedAt * 60} s after the gun`);
  assert.ok(by.late.startedAt * 60 > 15);
});

test('sea breeze: light patch where the two winds meet', () => {
  const sim = createSim({ scenario: scenario('seabreeze'), geom, boat: BOAT_PRESETS.dinghy, fleet: ['left'] });
  sim.step(15 * 60);
  const front = sim.front();
  const atFront = sim.windAt(0.3, front, sim.t).kn;
  const inBreeze = sim.windAt(0.3, front + 0.5, sim.t).kn;
  assert.ok(atFront < inBreeze - 3, `front ${atFront} vs breeze ${inBreeze}`);
});

test('start lesson: boats race with tactics after the gun (shifts, cover, clear air)', () => {
  const sc = scenario('start');
  const sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.sportboat, fleet: sc.fleet });
  const why = new Set();
  const seen = new Map();
  while (!sim.done && sim.boats.some((b) => b.finishedAt == null)) {
    sim.step(1);
    for (const b of sim.boats)
      if (b.whyAt != null && seen.get(b.id) !== b.whyAt) {
        seen.set(b.id, b.whyAt);
        why.add(b.why.replace(/^covering .*/, 'covering'));
      }
  }
  for (const w of ['header', 'covering', 'layline']) assert.ok(why.has(w), `${w} in ${[...why]}`);
  // the wind holds steady until the gun so the starts are fair
  assert.equal(sim.windAt(0, 0, -1).dir, sim.windAt(0, 0, -0.2).dir);
});

test('added current: drawn into the lesson, and the boat that plays the current wins when it is stronger on one side', () => {
  const sc = scenario('custom');
  for (const boat of [BOAT_PRESETS.dinghy, BOAT_PRESETS.keelboat])
    for (const [preset, sideKn] of [
      ['foul', 0.8],
      ['foul', -0.8],
      ['fair', 0.8],
    ]) {
      const sim = createSim({ scenario: sc, geom, boat, fleet: FLEET, current: { preset, kn: 0.8, sideKn } });
      assert.equal(sim.scenario.current.set, preset === 'foul' ? 180 : 0);
      sim.runToEnd();
      const order = sim.ranking().map((b) => b.id);
      assert.ok(order.indexOf('current') <= 1, `${preset} ${sideKn}: ${order}`);
      const t = Object.fromEntries(sim.boats.map((b) => [b.id, b.finishedAt]));
      assert.ok(t.current < t.shifts && t.current < t.middle, `${preset} ${sideKn}: beats the boats that ignore it`);
    }
  // 'none' removes the lesson's own current; 'lesson' (null) keeps it
  assert.equal(createSim({ scenario: scenario('tide'), geom, boat: BOAT_PRESETS.dinghy, fleet: ['left'], current: { preset: 'none' } }).scenario.current, null);
  assert.ok(createSim({ scenario: scenario('tide'), geom, boat: BOAT_PRESETS.dinghy, fleet: ['left'] }).scenario.current.kn > 0);
});

test('user boat waits for GO in the start lesson', () => {
  const sc = scenario('start');
  const sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.dinghy, fleet: ['user'] });
  const b = sim.boats[0];
  sim.step(30);
  const info = sim.lineInfo(b);
  assert.ok(info.below > 0.02 && info.minutes > 0.5, JSON.stringify(info));
  assert.ok(b.speed < 0.5, 'luffing');
  sim.go();
  sim.step(30);
  assert.ok(b.speed > 2, `going: ${b.speed}`);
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
