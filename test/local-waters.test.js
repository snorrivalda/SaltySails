import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCourse, BOAT_PRESETS } from '../js/race.js';
import { destination } from '../js/geo.js';
import { makeCoast } from '../js/story.js';
import { createSim, courseGeometry, SCENARIOS, RACE_FLEET } from '../js/sim.js';
import { AREAS, LOCAL_SITUATIONS, areaAt, channelWind, tideFor, tideSummary, stationTide } from '../js/local-waters.js';
import { buildStations, tideState } from '../js/tides.js';

const STATIONS = buildStations(JSON.parse(readFileSync(new URL('../data/tides-2026.json', import.meta.url))));
const REYKJAVIK = STATIONS.find((s) => s.id === 'reykjavik');
/** A high water in Reykjavík in the table (minutes since the epoch), around a date. */
const highWater = (date) => REYKJAVIK.events.find(([t, , k]) => k === 'H' && t >= Date.UTC(...date) / 60000);

const FILES = { reykjavik: 'coast-reykjavik.json', kollafjordur: 'coast-kollafjordur.json', hafnarfjordur: 'coast-hafnarfjordur.json', eyjafjordur: 'coast-eyjafjordur.json' };
const coasts = {};
const coastOf = (area) => (coasts[area] ??= makeCoast(JSON.parse(readFileSync(new URL(`../data/${FILES[AREAS[area].coast]}`, import.meta.url)))));
const norm = (d) => ((d % 360) + 360) % 360;
const off = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

/** A race in the situation's own place, laid as the app does ("Lay a course here"). */
function race(id, { fleet = RACE_FLEET, spot = null, start = null } = {}) {
  const sc = SCENARIOS.find((s) => s.id === id);
  const a = { ...AREAS[sc.area], ...(spot ? { spot } : {}) };
  const coast = coastOf(sc.area);
  const course = buildCourse({ type: 'training', committee: destination(a.spot, sc.local.lay + 180, 0.1), twd: sc.local.lay, legNm: 0.2, lineM: 30, laps: 2 });
  const geom = courseGeometry(course);
  const sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.dinghy, fleet, isLand: (u, v) => coast.isLand(geom.frame.toLatLon({ u, v })), tide: start == null ? null : tideFor(sc.area, STATIONS, start) });
  /** The wind (true direction, kn) at a place at time t. */
  const windAt = (p, t) => {
    const q = geom.frame.toLocal(p);
    const w = sim.windAt(q.u, q.v, t);
    return { from: norm(w.dir + geom.frame.axis), kn: w.kn };
  };
  return { sc, a, coast, course, geom, sim, windAt };
}

test('local waters: four areas, three situations each, in the lesson list', () => {
  assert.deepEqual(Object.keys(AREAS), ['skerja', 'kolla', 'hafnar', 'eyja']);
  for (const id of Object.keys(AREAS)) assert.equal(LOCAL_SITUATIONS.filter((s) => s.area === id).length, 3, id);
  for (const s of LOCAL_SITUATIONS) assert.ok(SCENARIOS.some((x) => x.id === s.id), s.id);
  assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length, 'ids are unique');
  // each area's course spot is on the water and in the area
  for (const [id, a] of Object.entries(AREAS)) {
    assert.ok(!coastOf(id).isLand(a.spot), `${id} spot on the water`);
    assert.equal(areaAt(a.spot), id);
  }
  assert.equal(areaAt({ lat: 64.15, lon: -20 }), null);
});

test('local waters: every situation sails in its place — marks on the water, every boat finishes', () => {
  for (const s of LOCAL_SITUATIONS) {
    const { course, sim } = race(s.id);
    for (const m of Object.values(course.marks)) assert.ok(!coastOf(s.area).isLand(m), `${s.id}: mark ${m.name} on the water`);
    sim.runToEnd();
    for (const b of sim.boats) assert.ok(b.finishedAt > 5 && b.finishedAt < 45, `${s.id}: ${b.id} finished at ${b.finishedAt}`);
  }
});

test('Eyjafjörður: a south-westerly over the mountains blows down the fjord on the water', () => {
  const { windAt } = race('eyja-sudvestan');
  const fjord = [
    { lat: 65.7, lon: -18.085 },
    { lat: 65.72, lon: -18.1 },
    { lat: 65.75, lon: -18.125 },
  ];
  for (const p of fjord) {
    const w = windAt(p, 10);
    assert.ok(off(w.from, 180) < 25, `in the fjord the wind is from about south: ${w.from.toFixed(0)}°`);
  }
  // the northerly is channelled too, and is not turned (it already blows along the fjord)
  const n = race('eyja-nordan');
  const w = n.windAt({ lat: 65.72, lon: -18.1 }, 10);
  assert.ok(off(w.from, 345) < 12 && w.kn > 14, `northerly up the fjord ${w.from.toFixed(0)}° ${w.kn.toFixed(1)} kn`);
});

test('channelling: along-channel wind speeds up, cross-channel wind is turned and weakened', () => {
  const ch = [{ pts: [{ u: -5, v: 0 }, { u: 5, v: 0 }], width: 1, steer: 0.8, accel: 0.3 }];
  const along = channelWind(ch, 0, 0, 0, 0, 10);
  assert.ok(Math.abs(along.dir) < 1e-9 && along.kn > 12.5);
  const cross = channelWind(ch, 0, 0, 0, 80, 10);
  assert.ok(Math.abs(cross.dir) < 60 && cross.kn < 8, `cross wind turned to ${cross.dir.toFixed(0)}°, ${cross.kn.toFixed(1)} kn`);
  const outside = channelWind(ch, 0, 3, 0, 80, 10);
  assert.deepEqual(outside, { dir: 80, kn: 10 });
});

test('Kollafjörður north-easterly: gusts off Esja, hardest close under the mountain', () => {
  const near = race('kolla-nordaustan');
  assert.ok(near.sim.puffs().length > 20, 'gusts coming off Esja');
  // the same race laid out towards Engey, further from the mountain
  const far = race('kolla-nordaustan', { spot: { lat: 64.178, lon: -21.935 } });
  // gusts on the water in the race area (the inshore puffs and holes are the same in both)
  const strength = ({ sim }) => sim.puffs().reduce((a, p) => a + Math.max(0, p.kn), 0);
  assert.ok(strength(near) > 1.5 * strength(far), `gusts under Esja ${strength(near).toFixed(0)}, towards Engey ${strength(far).toFixed(0)} (sum of kn)`);
  // and the wind on the course gusts well above the mean
  let max = 0;
  for (let t = 0; t < 60; t += 0.05) max = Math.max(max, near.windAt(AREAS.kolla.spot, t).kn);
  assert.ok(max > 17, `gusts to ${max.toFixed(1)} kn under Esja (13 kn mean)`);
  // with a southerly the course is not downwind of Esja: no gusts off it
  const s = race('kolla-sunnan');
  assert.ok(s.sim.puffs().length < near.sim.puffs().length / 2);
});

test('Skerjafjörður sea breeze: land wind first, then the hafgola comes in from the west', () => {
  const { windAt, sc } = race('skerja-hafgola', { fleet: ['left'] });
  const mid = AREAS.skerja.spot;
  const early = windAt(mid, 1);
  assert.ok(off(early.from, 100) < 35 && early.kn < 7, `light easterly first: ${early.from.toFixed(0)}° ${early.kn.toFixed(1)} kn`);
  const late = windAt(mid, 30);
  assert.ok(off(late.from, 285) < 25 && late.kn > 8, `then the westerly: ${late.from.toFixed(0)}° ${late.kn.toFixed(1)} kn`);
  // half way, the west of the course already has it, the east not yet
  const t = sc.local.breeze.startMin + sc.local.breeze.crossMin / 2 - 2;
  const west = windAt(destination(mid, 270, 0.25), t);
  const east = windAt(destination(mid, 90, 0.25), t);
  assert.ok(off(west.from, 285) < 30 && off(east.from, 285) > 60, `west ${west.from.toFixed(0)}°, east ${east.from.toFixed(0)}°`);
});

test('Skerjafjörður ebb: the stream is weaker close to the shore', () => {
  // three hours after high water: the ebb running hard
  const { sim, geom, coast } = race('skerja-sunnan', { fleet: ['left'], start: highWater([2026, 5, 10])[0] + 180 });
  // walk south from the course to the Kársnes / Álftanes shore
  let near = null;
  for (let d = 0; d < 1.5 && !near; d += 0.01) {
    const p = destination(AREAS.skerja.spot, 180, d);
    if (coast.isLand(p)) near = destination(AREAS.skerja.spot, 180, d - 0.02);
  }
  assert.ok(near, 'found the south shore');
  const at = (p) => {
    const q = geom.frame.toLocal(p);
    return sim.currentAt(q.u, q.v, 5).kn;
  };
  assert.ok(at(near) < 0.6 * at(AREAS.skerja.spot), `${at(near).toFixed(2)} kn by the shore, ${at(AREAS.skerja.spot).toFixed(2)} kn in the fjord`);
});

test('a local situation on a course elsewhere still sails (its wind turned to that course)', () => {
  const course = buildCourse({ type: 'wl', committee: { lat: 64.15, lon: -22.4 }, twd: 0, legNm: 0.5, lineM: 80, laps: 1 });
  const geom = courseGeometry(course);
  const sim = createSim({ scenario: SCENARIOS.find((s) => s.id === 'eyja-innlogn'), geom, boat: BOAT_PRESETS.dinghy, fleet: RACE_FLEET });
  sim.runToEnd();
  assert.ok(sim.boats.every((b) => b.finishedAt > 0));
});

test('tidal stream follows the tide table: slack at high water, ebb then flood, turning on time', () => {
  const [hw] = highWater([2026, 5, 10]);
  const lw = REYKJAVIK.events.find(([t, , k]) => k === 'L' && t > hw)[0];
  // a race starting at high water in Skerjafjörður, followed through the ebb
  const { sim, geom } = race('skerja-sunnan', { fleet: ['left'], start: hw });
  const mid = geom.frame.toLocal(AREAS.skerja.spot);
  const at = (t) => {
    const c = sim.currentAt(mid.u, mid.v, t);
    return { kn: c.kn, set: norm(c.set + geom.frame.axis) };
  };
  assert.ok(at(0).kn < 0.05, `slack at high water: ${at(0).kn.toFixed(2)} kn`);
  const half = (lw - hw) / 2;
  const ebb = at(half);
  assert.ok(ebb.kn > 0.5 && off(ebb.set, 280) < 1, `mid-ebb out of the fjord: ${ebb.kn.toFixed(2)} kn to ${ebb.set.toFixed(0)}°`);
  assert.ok(at(lw - hw).kn < 0.05, 'slack at low water');
  const flood = at(lw - hw + 120);
  assert.ok(flood.kn > 0.3 && off(flood.set, 100) < 1, `then the flood into the fjord: ${flood.kn.toFixed(2)} kn to ${flood.set.toFixed(0)}°`);
  // stronger at springs than at neaps: the strongest ebb of each tide over a fortnight
  const peaks = [];
  for (let d = 0; d < 15; d++) {
    const [h] = highWater([2026, 5, 10 + d]);
    const s = race('skerja-sunnan', { fleet: ['left'], start: h + 180 });
    peaks.push(s.sim.currentAt(mid.u, mid.v, 0).kn);
  }
  assert.ok(Math.max(...peaks) > 1.6 * Math.min(...peaks), `springs ${Math.max(...peaks).toFixed(2)} vs neaps ${Math.min(...peaks).toFixed(2)} kn`);
  // the stream the panel shows is the same
  const now = race('skerja-sunnan', { fleet: ['left'], start: hw + 180 });
  assert.ok(Math.abs(now.sim.tideNow().kn - tideSummary('skerja', STATIONS, hw + 180).stream.kn) < 1e-9);
});

test('tide for each area: its own station; Akureyri has small tides and a weak stream', () => {
  const start = Date.UTC(2026, 6, 1, 12) / 60000;
  const names = Object.fromEntries(Object.keys(AREAS).map((a) => [a, tideSummary(a, STATIONS, start).station]));
  assert.deepEqual(names, { skerja: 'Reykjavík', kolla: 'Reykjavík', hafnar: 'Hafnarfjörður', eyja: 'Akureyri' });
  const ak = STATIONS.find((s) => s.name === 'Akureyri');
  let maxAk = 0;
  for (let t = start; t < start + 1440 * 15; t += 30) maxAk = Math.max(maxAk, tideSummary('eyja', STATIONS, t).stream.kn);
  assert.ok(maxAk < 0.25, `Eyjafjörður stream at most ${maxAk.toFixed(2)} kn`);
  assert.ok(tideState(ak.events, start).height < 2, 'Akureyri tide heights are about 1 m');
  // outside the table (another year): no stream, and the race still sails
  const { sim } = race('skerja-sunnan', { fleet: ['left', 'current'], start: Date.UTC(2031, 0, 1) / 60000 });
  assert.equal(sim.currentAt(0, 0, 0).kn, 0);
  sim.runToEnd();
  assert.ok(sim.boats.every((b) => b.finishedAt > 0));
});

test('"Tide against you" lesson with the tide table: ebb down the course, flood up it, turning when the table says', () => {
  const course = buildCourse({ type: 'wl', committee: { lat: 64.15, lon: -22 }, twd: 230, legNm: 0.6, lineM: 120, laps: 2 });
  const geom = courseGeometry(course);
  const lesson = SCENARIOS.find((s) => s.id === 'tide');
  const make = (start) => createSim({ scenario: lesson, geom, boat: BOAT_PRESETS.dinghy, fleet: RACE_FLEET, tide: stationTide(REYKJAVIK, start) });
  const [hw] = highWater([2026, 5, 10]);
  const lw = REYKJAVIK.events.find(([t, , k]) => k === 'L' && t > hw)[0];
  // two hours after high water: the ebb runs down the course (against you upwind), more on the right
  const ebb = make(hw + 120);
  const right = ebb.currentAt(0.3, 0.3, 0);
  const left = ebb.currentAt(0.3, -0.3, 0);
  assert.equal(right.set, 180);
  assert.ok(right.kn > 0.6 && left.kn < 0.5 * right.kn, `right ${right.kn.toFixed(2)}, left ${left.kn.toFixed(2)} kn`);
  // starting 20 minutes before low water: the ebb dies, then the flood runs up the course
  const turn = make(lw - 20);
  assert.equal(turn.currentAt(0.3, 0.3, 0).set, 180);
  assert.ok(turn.currentAt(0.3, 0.3, 20).kn < 0.03, 'slack at low water, 20 min into the race');
  const after = turn.currentAt(0.3, 0.3, 60);
  assert.ok(after.set === 0 && after.kn > 0.2, `flood up the course an hour in: ${after.kn.toFixed(2)} kn`);
  turn.runToEnd();
  assert.ok(turn.boats.every((b) => b.finishedAt > 0));
  // without a tide table it is the old lesson: foul, turning after 35 minutes
  const old = createSim({ scenario: lesson, geom, boat: BOAT_PRESETS.dinghy, fleet: ['left'] });
  assert.deepEqual([old.currentAt(0.3, 0, 0).set, old.currentAt(0.3, 0, 0).kn], [180, 0.8]);
  assert.ok(old.currentAt(0.3, 0, 50).kn < 0);
});
