import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCourse, BOAT_PRESETS } from '../js/race.js';
import { destination } from '../js/geo.js';
import { makeCoast } from '../js/story.js';
import { createSim, courseGeometry, SCENARIOS, RACE_FLEET } from '../js/sim.js';
import { AREAS, LOCAL_SITUATIONS, areaAt, channelWind } from '../js/local-waters.js';

const FILES = { reykjavik: 'coast-reykjavik.json', kollafjordur: 'coast-kollafjordur.json', hafnarfjordur: 'coast-hafnarfjordur.json', eyjafjordur: 'coast-eyjafjordur.json' };
const coasts = {};
const coastOf = (area) => (coasts[area] ??= makeCoast(JSON.parse(readFileSync(new URL(`../data/${FILES[AREAS[area].coast]}`, import.meta.url)))));
const norm = (d) => ((d % 360) + 360) % 360;
const off = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

/** A race in the situation's own place, laid as the app does ("Lay a course here"). */
function race(id, { fleet = RACE_FLEET, spot = null } = {}) {
  const sc = SCENARIOS.find((s) => s.id === id);
  const a = { ...AREAS[sc.area], ...(spot ? { spot } : {}) };
  const coast = coastOf(sc.area);
  const course = buildCourse({ type: 'training', committee: destination(a.spot, sc.local.lay + 180, 0.1), twd: sc.local.lay, legNm: 0.2, lineM: 30, laps: 2 });
  const geom = courseGeometry(course);
  const sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS.dinghy, fleet, isLand: (u, v) => coast.isLand(geom.frame.toLatLon({ u, v })) });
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
  const { sim, geom, coast } = race('skerja-sunnan', { fleet: ['left'] });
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
