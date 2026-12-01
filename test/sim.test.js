import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCourse, BOAT_PRESETS } from '../js/race.js';
import { createSim, courseGeometry, makeFrame, boatSpeed, SCENARIOS, RACE_FLEET, recoverSec } from '../js/sim.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);
const course = buildCourse({ type: 'wl', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 0.6, lineM: 120, laps: 2 });
const geom = courseGeometry(course);
const FLEET = RACE_FLEET;
const scenario = (id) => SCENARIOS.find((s) => s.id === id);
// Fast skiffs sail a longer course (a 0.6 NM beat is over in a few minutes).
const geomLong = courseGeometry(buildCourse({ type: 'wl', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 1, lineM: 120, laps: 2 }));
const raceWith = (id, boat = BOAT_PRESETS.dinghy, shadow = true) => {
  const sc = scenario(id);
  const g = boat === BOAT_PRESETS['29er'] && id !== 'start' ? geomLong : geom;
  const sim = createSim({ scenario: sc, geom: g, boat, fleet: sc.fleet ?? FLEET, shadow });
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
    // the boats that play the shifts (pressure and current play them too when there's no difference to chase)
    const player = Math.min(shifty.shifts, shifty.middle, shifty.pressure);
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

test('training course: boats round the pin from outside the line and finish through the start line', () => {
  const tc = buildCourse({ type: 'training', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 0.5, lineM: 100, laps: 2 });
  const g = courseGeometry(tc);
  const sim = createSim({ scenario: scenario('shifty'), geom: g, boat: BOAT_PRESETS.dinghy, fleet: ['left', 'right', 'shifts'] });
  const pin = g.marks.SP;
  const outside = new Map();
  while (!sim.done && sim.boats.some((b) => b.finishedAt == null)) {
    sim.step(1);
    for (const b of sim.boats)
      if (g.sequence[b.leg] === 'SP' && Math.hypot(b.u - pin.u, b.v - pin.v) < 0.03) outside.set(b.id, Math.min(outside.get(b.id) ?? 9, b.v - pin.v));
  }
  for (const b of sim.boats) {
    assert.ok(b.finishedAt > 0, `${b.id} finished`);
    assert.equal(b.roundings.length, g.sequence.length - 1);
    assert.ok(outside.get(b.id) < -0.005, `${b.id} went round the pin on the outside (left of it looking upwind)`);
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

test('cloud puffs fan out: veered on the left of a puff, backed on the right, strongest at the front', () => {
  const sc = { ...scenario('cloudpuffs'), wind: { kn: 8, puffs: { n: 1, kn: 7, deg: 8, r: 0.3, fan: 0.6 } } };
  const sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.dinghy, fleet: ['left'] });
  const p = sim.puffs()[0];
  const at = (du, dv) => sim.windAt(p.u + du * p.r, p.v + dv * p.r, 0);
  assert.ok(at(0, -0.6).dir > at(0, 0).dir + 8, 'left side veered');
  assert.ok(at(0, 0.6).dir < at(0, 0).dir - 8, 'right side backed');
  assert.ok(at(-0.6, 0).kn > at(0.6, 0).kn + 3, 'front (downwind edge) strongest');
  assert.ok(at(0, 0).kn > 8 + 3, 'stronger than the wind outside');
});

test('cloud puffs lesson: over many races, reading the puffs gives the best result', () => {
  // Puffs bring luck, so judge by the average gap to the winner over different courses and boats.
  const gap = {};
  let n = 0;
  for (const legNm of [0.5, 0.8])
    for (const twd of [0, 230]) {
      const g = courseGeometry(buildCourse({ type: 'wl', committee: { lat: 64.15, lon: -22 }, twd, legNm, lineM: 100, laps: 2 }));
      for (const k of ['optimist', 'ilca', 'dinghy', 'keelboat']) {
        const sc = scenario('cloudpuffs');
        const sim = createSim({ scenario: sc, geom: g, boat: BOAT_PRESETS[k], fleet: sc.fleet });
        sim.runToEnd();
        const best = Math.min(...sim.boats.map((b) => b.finishedAt));
        for (const b of sim.boats) gap[b.id] = (gap[b.id] ?? 0) + b.finishedAt - best;
        n++;
      }
    }
  const order = Object.keys(gap).sort((a, b) => gap[a] - gap[b]);
  assert.equal(order[0], 'puffs', `average gaps: ${order.map((k) => `${k} ${(gap[k] / n).toFixed(2)}`).join(', ')}`);
});

test('boat types: Optimist slowest, 29er fastest downwind at high angles; Optimist overpowered in a breeze, skiff planes', () => {
  const { optimist: o, ilca: l } = BOAT_PRESETS;
  const s9 = BOAT_PRESETS['29er'];
  const vmgUp = (b, tws) => Math.max(...Array.from({ length: 60 }, (_, i) => boatSpeed(20 + i, tws, b) * Math.cos(((20 + i) * Math.PI) / 180)));
  const vmgDown = (b, tws) => Math.max(...Array.from({ length: 90 }, (_, i) => -boatSpeed(90 + i, tws, b) * Math.cos(((90 + i) * Math.PI) / 180)));
  for (const tws of [6, 12, 18]) {
    assert.ok(vmgUp(o, tws) < vmgUp(l, tws) && vmgUp(l, tws) < vmgUp(s9, tws), `upwind order at ${tws} kn`);
    assert.ok(vmgDown(o, tws) < vmgDown(l, tws) && vmgDown(l, tws) < vmgDown(s9, tws), `downwind order at ${tws} kn`);
  }
  // best downwind angle: the 29er sails much higher than the Optimist and the ILCA
  const bestDown = (b) => {
    let best = 0;
    let at = 0;
    for (let a = 90; a <= 180; a++) {
      const v = -boatSpeed(a, 12, b) * Math.cos((a * Math.PI) / 180);
      if (v > best) [best, at] = [v, a];
    }
    return at;
  };
  assert.ok(bestDown(s9) < 150 && bestDown(o) > 160 && bestDown(l) > 155);
  assert.ok(boatSpeed(o.tackTwa, 20, o) < boatSpeed(o.tackTwa, 12, o), 'Optimist overpowered upwind in 20 kn');
  assert.ok(boatSpeed(s9.gybeTwa, 20, s9) > 1.3 * boatSpeed(s9.gybeTwa, 12, s9), '29er planes downwind in a breeze');
  assert.ok(o.tackSec < l.tackSec && l.tackSec < s9.gybeSec);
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

test('your boat does not tack itself at the layline: sit still and you sail past it', () => {
  const sim = createSim({ scenario: scenario('shifty'), geom, boat: BOAT_PRESETS.dinghy, fleet: ['user', 'shifts'] });
  const me = sim.boats.find((b) => b.id === 'user');
  let past = false;
  while (sim.t < 40 && me.leg <= 1) {
    sim.step(5);
    if (me.hint === 'past') past = true;
  }
  assert.ok(past, 'shown as past the layline');
  assert.equal(me.leg, 1, 'never reaches the windward mark without tacking');
  assert.equal(me.tacks, 0);
});

test('your settings: better tacks and a quicker hoist make your boat faster', () => {
  // the same student (tacking on the laylines automatically) with different tack efficiency / hoist time
  const sail = (you, boatKey = 'ilca') => {
    const sim = createSim({ scenario: scenario('shifty'), geom, boat: BOAT_PRESETS[boatKey], fleet: ['user'], you: { ...you, autoLayline: true } });
    const me = sim.boats[0];
    while (me.finishedAt == null && sim.t < 120) sim.step(2);
    return me.finishedAt;
  };
  assert.ok(sail({ tackEff: 1 }) < sail({ tackEff: 0.5 }) && sail({ tackEff: 0.5 }) < sail({ tackEff: 0 }), 'tack efficiency');
  assert.ok(sail({ tackEff: 0.5, hoistSec: 2 }, '29er') < sail({ tackEff: 0.5, hoistSec: 25 }, '29er'), 'spinnaker hoist');
  assert.ok(sail({ gybeEff: 0.9 }) < sail({ gybeEff: 0.1 }), 'gybe efficiency');
  assert.equal(sail({ gybeEff: 0.9 }) < sail({ gybeEff: 0.5 }), true, 'gybe efficiency (smaller step)');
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

test('auto-layline: your boat tacks on the layline by itself when asked to', () => {
  const run = (autoLayline) => {
    const sim = createSim({ scenario: scenario('shifty'), geom, boat: BOAT_PRESETS.dinghy, fleet: ['user'], you: { autoLayline } });
    sim.step(60 * 40);
    return sim.boats[0];
  };
  const off = run(false);
  const on = run(true);
  assert.equal(off.tacks, 0, 'without it, the boat sails on past the layline');
  assert.ok(on.leg >= 2 && on.tacks > 0, 'with it, the boat tacks for the mark and rounds it');
});

test('boats tack and gybe off the shore', () => {
  // land a little to the left of the course: everything with v < -0.15 NM
  const isLand = (u, v) => v < -0.15;
  for (const fleet of [['left'], ['user']]) {
    const sim = createSim({ scenario: scenario('shifty'), geom, boat: BOAT_PRESETS.dinghy, fleet, isLand });
    let minV = 0;
    for (let i = 0; i < 60 * 20 && !sim.done; i++) {
      sim.step(1);
      minV = Math.min(minV, sim.boats[0].v);
    }
    assert.ok(minV > -0.15, `${fleet[0]} stayed off the land (reached v ${minV.toFixed(3)})`);
    assert.ok(/shore/.test(sim.boats[0].why) || sim.boats[0].tacks > 0, `${fleet[0]} tacked`);
  }
});

test('boats round marks outside, not over them', () => {
  const sim = createSim({ scenario: scenario('shifty'), geom, boat: BOAT_PRESETS.ilca, fleet: RACE_FLEET });
  const m = geom.marks.M1;
  let closest = 1;
  while (!sim.done) {
    sim.step(1);
    for (const b of sim.boats) if (b.finishedAt == null) closest = Math.min(closest, Math.hypot(b.u - m.u, b.v - m.v));
  }
  assert.ok(closest * 1852 > 5, `closest pass of the windward mark ${Math.round(closest * 1852)} m`);
});

test('inshore effects: bigger gaps between the boats on a small course', () => {
  const small = courseGeometry(buildCourse({ type: 'training', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 0.2, lineM: 30, laps: 2 }));
  const spread = (inshore) => {
    let total = 0;
    for (const id of ['shifty', 'pressure', 'gusts']) {
      const sim = createSim({ scenario: scenario(id), geom: small, boat: BOAT_PRESETS.optimist, fleet: RACE_FLEET, inshore });
      sim.runToEnd();
      const t = sim.boats.map((b) => b.finishedAt);
      total += Math.max(...t) - Math.min(...t);
    }
    return total;
  };
  assert.ok(spread(1) > 1.3 * spread(0), `strong ${spread(1).toFixed(1)} vs off ${spread(0).toFixed(1)} min`);
  // off is exactly the lesson as before
  const a = createSim({ scenario: scenario('shifty'), geom: small, boat: BOAT_PRESETS.optimist, fleet: ['left'] });
  const b = createSim({ scenario: scenario('shifty'), geom: small, boat: BOAT_PRESETS.optimist, fleet: ['left'], inshore: 0 });
  assert.deepEqual(a.windAt(0.1, 0.05, 3), b.windAt(0.1, 0.05, 3));
});

test('inshore effects: less wind in the lee of the land, recovering further out', () => {
  // land upwind of the course: everything beyond u = 0.4 NM
  const isLand = (u) => u > 0.4;
  const sc = { ...scenario('custom'), wind: { kn: 10 } };
  const sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.optimist, fleet: ['left'], isLand, inshore: 1 });
  const at = (u) => {
    let k = 0;
    for (let v = -0.2; v <= 0.2; v += 0.02) k += sim.windAt(u, v, 0).kn;
    return k / 21;
  };
  assert.ok(at(0.37) < 0.7 * at(-0.1), `close under the shore ${at(0.37).toFixed(1)} kn vs ${at(-0.1).toFixed(1)} kn out on the water`);
  assert.ok(at(0.3) > at(0.37) && at(0.1) > at(0.3), 'more wind further from the shore');
  const off = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.optimist, fleet: ['left'], isLand });
  assert.equal(off.windAt(0.37, 0, 0).kn, 10, 'no land effect on the wind with inshore effects off');
});

test('tack efficiency: at 0% it takes about 5 minutes to get back on course and up to speed', () => {
  assert.equal(recoverSec(0.5), 0, '50% is like the computer boats');
  assert.equal(recoverSec(1), 0);
  assert.ok(Math.abs(recoverSec(0) - 300) < 1);
  assert.ok(recoverSec(0.25) > 30 && recoverSec(0.25) < recoverSec(0.1));
  const sc = { ...scenario('custom'), wind: { kn: 8 } };
  const long = courseGeometry(buildCourse({ type: 'wl', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 1, lineM: 100, laps: 1 }));
  const after = (eff, sec) => {
    const sim = createSim({ scenario: sc, geom: long, boat: BOAT_PRESETS.optimist, fleet: ['user'], you: { tackEff: eff } });
    const b = sim.boats[0];
    sim.step(120);
    sim.tack();
    sim.step(sec);
    return { speed: b.speed, recovering: b.recovering, twa: b.twa };
  };
  const full = after(0.5, 120).speed;
  assert.ok(after(0, 120).recovering && after(0, 120).speed < 0.7 * full, 'still slow 2 minutes after the tack');
  assert.ok(after(0, 60).twa > BOAT_PRESETS.optimist.tackTwa + 5, 'and sailing too low');
  assert.ok(!after(0, 320).recovering && after(0, 320).speed > 0.97 * full, 'back on course and up to speed after about 5 minutes');
});

test('computer boats: adjustable tack and gybe efficiency (50% = as before)', () => {
  const small = courseGeometry(buildCourse({ type: 'training', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 0.2, lineM: 30, laps: 2 }));
  const race = (others) => {
    const sim = createSim({ scenario: scenario('shifty'), geom: small, boat: BOAT_PRESETS.optimist, fleet: RACE_FLEET, others });
    sim.runToEnd();
    return Object.fromEntries(sim.boats.map((b) => [b.id, b.finishedAt]));
  };
  assert.deepEqual(race({ tackEff: 0.5, gybeEff: 0.5 }), race(null), '50% is exactly the default');
  const avg = (t) => Object.values(t).reduce((a, x) => a + x, 0) / 6;
  assert.ok(avg(race({ tackEff: 0, gybeEff: 0 })) > avg(race(null)) + 3, 'clumsy tacks make the fleet much slower');
  assert.ok(avg(race({ tackEff: 1, gybeEff: 1 })) < avg(race(null)), 'clean tacks make it faster');
});

test('online: several players, each steered by id; snapshots replay the race on another copy', () => {
  const players = [
    { id: 'p1', strategy: 'user', label: 'Anna', color: '#f00', short: 'A', you: { autoLayline: true } },
    { id: 'p2', strategy: 'user', label: 'Bjarni', color: '#0f0', short: 'B', you: { autoLayline: true, tackEff: 0 } },
  ];
  const make = () => createSim({ scenario: scenario('shifty'), geom, boat: BOAT_PRESETS.optimist, fleet: [...players, 'left'] });
  const host = make();
  const copy = make();
  assert.deepEqual(host.boats.map((b) => b.id), ['p1', 'p2', 'left']);
  assert.equal(host.boats[1].label, 'Bjarni');
  host.step(120);
  host.tack('p2');
  host.step(60);
  assert.ok(host.boats[1].tacks >= 1 && host.boats[0].tacks === 0, 'only the player who pressed tacks');
  copy.applySnapshot(JSON.parse(JSON.stringify(host.snapshot())));
  assert.ok(Math.abs(copy.t - host.t) < 1e-4);
  for (let i = 0; i < 3; i++) assert.ok(Math.hypot(copy.boats[i].u - host.boats[i].u, copy.boats[i].v - host.boats[i].v) < 1e-4);
  assert.equal(copy.boats[1].tacks, host.boats[1].tacks);
  while (!host.done && host.t < 120) host.step(30);
  assert.ok(host.boats.every((b) => b.finishedAt > 0), 'everyone finishes');
});

test('your boat can head up or bear away downwind, and goes back to the best angle upwind', () => {
  const boat = BOAT_PRESETS.dinghy;
  const sim = createSim({ scenario: scenario('shifty'), geom, boat, fleet: ['user'], you: { autoLayline: true } });
  const me = sim.boats[0];
  sim.go('user');
  let n = 0;
  while (me.mode !== 'down' && n++ < 20000) sim.step(1);
  assert.equal(me.mode, 'down', 'reaches a run');
  for (let i = 0; i < 1200 && (me.recovering || sim.t < me.maneuverUntil || me.hoistUntil > sim.t); i++) sim.step(1);
  sim.step(1);
  const best = me.twa;
  sim.steer('user', -20);
  sim.step(1);
  if (me.mode === 'down' && !me.recovering) near(me.twa, Math.max(95, best - 20), 1.5, 'headed up 20°');
  sim.steer('user', 99);
  assert.equal(me.steer, 180 - boat.gybeTwa, 'bearing away stops at a dead run');
  sim.steer('user', -99);
  assert.equal(me.steer, 95 - boat.gybeTwa, 'heading up stops just below a beam reach');
  while (me.mode !== 'up' && me.finishedAt == null && n++ < 40000) sim.step(1);
  if (me.mode === 'up') assert.equal(me.steer, 0, 'back to the best angle on the beat');
  assert.ok(sim.snapshot().b[0].length > 1);
});

test('before the gun you can sail your boat into position, then GO for the line from there', () => {
  const sc = { ...scenario('shifty'), prestartMin: 2 };
  const sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.dinghy, fleet: ['user', 'shifts'] });
  const me = sim.boats[0];
  assert.ok(sim.t < -1.9 && me.leg === 0);
  const start = { u: me.u, v: me.v };
  sim.step(10);
  assert.ok(Math.hypot(me.u - start.u, me.v - start.v) < 0.005, 'waits (luffing) until you steer');
  sim.preSteer('user', me.wind.dir + 100); // a reach along the line
  for (let i = 0; i < 40; i++) sim.step(1);
  assert.ok(Math.hypot(me.u - start.u, me.v - start.v) > 0.03, 'sails where you steer it');
  assert.ok(Math.abs(me.heading - ((me.wind.dir + 100 + 360) % 360)) < 1 || Math.abs(me.heading - (me.wind.dir + 100)) < 1);
  sim.go('user');
  assert.equal(me.preHdg, null);
  while (me.leg === 0 && sim.t < 3) sim.step(1);
  assert.ok(me.leg >= 1 || me.ocs, 'started (or over early)');
  // a snapshot carries the pre-start heading for online races
  assert.ok(sim.snapshot().b[0].length > 20);
});
