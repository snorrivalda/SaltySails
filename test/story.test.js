import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeCoast, makeWorld, STORIES, runStory, thermalFactor, storyClock, ROST_ZONE, REGIONS, planRoute } from '../js/story.js';
import { distanceNm } from '../js/geo.js';

const coasts = Object.fromEntries(Object.entries(REGIONS).map(([k, f]) => [k, makeCoast(JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url))))]));
const coast = coasts.sw;
const story = (id) => STORIES.find((s) => s.id === id);
const runs = Object.fromEntries(STORIES.map((s) => [s.id, runStory(s, coasts[s.region])]));

test('coastline: towns on land, the sea at sea', () => {
  for (const p of [
    { lat: 64.135, lon: -21.88 }, // Reykjavík
    { lat: 63.845, lon: -22.43 }, // Grindavík
    { lat: 63.43, lon: -20.27 }, // Heimaey
  ])
    assert.ok(coast.isLand(p), JSON.stringify(p));
  for (const p of [
    { lat: 64.15, lon: -22.3 }, // Faxaflói
    { lat: 63.6, lon: -21.5 }, // off the south coast
    { lat: 63.785, lon: -22.83 }, // Reykjanesröst
  ])
    assert.ok(!coast.isLand(p), JSON.stringify(p));
  const off = coast.nearest({ lat: 63.8, lon: -22.43 }); // 2 NM off Grindavík
  assert.ok(off.d > 1 && off.d < 3, `distance ${off.d}`);
  assert.ok(Math.abs(off.outBrg - 180) < 40, `sea is to the south: ${off.outBrg}`);
});

test('every route stays at sea (as planned round the islands)', () => {
  for (const s of STORIES)
    for (const b of s.boats) {
      const route = runs[s.id].routes[b.id];
      const land = coasts[s.region];
      for (let i = 1; i < route.length; i++) {
        const a = route[i - 1];
        const c = route[i];
        const n = Math.ceil(distanceNm(a, c) / 0.1);
        for (let k = 0; k <= n; k++) {
          const p = { lat: a.lat + ((c.lat - a.lat) * k) / n, lon: a.lon + ((c.lon - a.lon) * k) / n };
          assert.ok(!land.isLand(p), `${s.id}/${b.id} leg ${i} crosses land at ${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`);
        }
      }
    }
});

test('route planner finds a way round an island', () => {
  const rvk = coasts.reykjavik;
  // straight through Engey
  const a = { lat: 64.168, lon: -21.94 };
  const b = { lat: 64.168, lon: -21.895 };
  const r = planRoute([a, b], rvk, { clearNm: 0.03 });
  assert.ok(r.length > 2, 'detours');
  for (let i = 1; i < r.length; i++)
    for (let k = 0; k <= 50; k++) {
      const p = { lat: r[i - 1].lat + ((r[i].lat - r[i - 1].lat) * k) / 50, lon: r[i - 1].lon + ((r[i].lon - r[i - 1].lon) * k) / 50 };
      assert.ok(!rvk.isLand(p));
    }
});

test('local stories: the boat that reads the place wins', () => {
  for (const id of ['breidafjordur', 'engey-lee', 'engey-sound', 'skerja-seabreeze', 'skerja-tide']) {
    const r = runs[id];
    assert.ok(r.finish.winner > 0 && r.finish.you > 0, `${id}: both finish`);
    assert.ok(r.finish.you - r.finish.winner > 3 / 60, `${id}: winner ahead by ${((r.finish.you - r.finish.winner) * 60).toFixed(1)} min`);
  }
  // the lee of Engey costs you even though you sail no further
  const lee = runs['engey-lee'];
  const len = (id) => lee.routes[id].slice(1).reduce((d, p, i) => d + Math.hypot(p.lat - lee.routes[id][i].lat, (p.lon - lee.routes[id][i].lon) * 0.44), 0);
  assert.ok(len('you') <= len('winner') * 1.02);
});

test('island effects: wind shadow behind land, faster stream in a narrow sound, slow close to the shore', () => {
  const s = story('breidafjordur');
  const w = makeWorld(s, coasts.breidafjordur);
  // somewhere downwind (SW) of an island in the north-easterly vs open water
  let shadowed = 0;
  for (let lat = 65.12; lat < 65.17; lat += 0.002)
    for (let lon = -22.72; lon < -22.6; lon += 0.004) if (!coasts.breidafjordur.isLand({ lat, lon }) && w.windAt({ lat, lon }, 0).kn < 8) shadowed++;
  assert.ok(shadowed > 10, `wind shadows among Suðureyjar: ${shadowed}`);
  assert.ok(w.windAt({ lat: 65.25, lon: -22.95 }, 0).kn > 11, 'open water: full wind');
  const t = s.tide.slackT + 3.1; // strongest ebb
  let fast = 0;
  for (let lat = 65.12; lat < 65.17; lat += 0.002)
    for (let lon = -22.72; lon < -22.6; lon += 0.004) if (w.currentAt({ lat, lon }, t).kn > 1.2) fast++;
  assert.ok(fast > 5, `fast streams in the sounds: ${fast}`);
  assert.ok(w.currentAt({ lat: 65.25, lon: -22.95 }, t).kn < 0.7, 'open water: weak stream');
  const sk = makeWorld(story('skerja-tide'), coasts.reykjavik);
  assert.ok(sk.currentAt({ lat: 64.128, lon: -21.9595 }, 0).kn < 0.5 * sk.currentAt({ lat: 64.127, lon: -21.99 }, 0).kn, 'weaker along the Ægisíða shore than in the middle');
});

test('sólfarsvindur: builds in the afternoon, onshore and strongest near the coast', () => {
  assert.equal(thermalFactor(8), 0);
  assert.equal(thermalFactor(15), 1);
  assert.ok(thermalFactor(12) > 0 && thermalFactor(12) < 1);
  assert.ok(thermalFactor(2) < 0, 'land breeze at night');
  const s = story('solfar');
  const world = makeWorld(s, coast);
  const t = 15 - s.startHour; // 15:00 on day 1
  const near = world.thermalAt({ lat: 63.8, lon: -21.65 }, t); // ~2 NM off Selvogur
  const far = world.thermalAt({ lat: 63.55, lon: -21.3 }, t); // the rhumb line, far out
  assert.ok(near.kn > 8 && far.kn < 2, `near ${near.kn}, far ${far.kn}`);
  assert.ok(near.dir > 150 && near.dir < 250, `onshore from the south: ${near.dir}`);
  assert.ok(world.windAt({ lat: 63.8, lon: -21.65 }, t).kn > 2 * world.windAt({ lat: 63.55, lon: -21.3 }, t).kn);
});

test('story 1: the inshore boat wins by many hours', () => {
  const r = runs.solfar;
  const gap = r.finish.you - r.finish.winner;
  assert.ok(gap > 8 && gap < 14, `gap ${gap} h`);
});

test('story 2: stuck in Reykjanesröst, the boat outside Eldey wins', () => {
  const r = runs.rost;
  assert.ok(r.finish.you - r.finish.winner > 1.5, `gap ${r.finish.you - r.finish.winner}`);
  const you = r.frames.map((f) => f.boats.find((b) => b.id === 'you'));
  const stuckH = you.filter((b) => b.state === 'stuck' || b.state === 'going backwards').length * r.dt;
  assert.ok(stuckH > 2, `stuck ${stuckH} h`);
  assert.ok(you.some((b) => b.state === 'going backwards'), 'pushed backwards by the stream');
  // Past Garðskagi (which both boats sail through together), outside Eldey the stream is weak.
  const south = r.frames.map((f) => f.boats.find((b) => b.id === 'winner')).filter((b) => b.lat < 63.95);
  const winnerMaxStream = Math.max(...south.map((b) => b.current.kn));
  assert.ok(winnerMaxStream < 1.2, `outside Eldey the stream is weak: ${winnerMaxStream}`);
});

test('röst: the stream reverses, and runs against the wind = steep seas', () => {
  const s = story('rost');
  const world = makeWorld(s, coast);
  const north = world.currentAt(ROST_ZONE, s.tide.slackT - 3.1);
  const south = world.currentAt(ROST_ZONE, s.tide.slackT + 3.1);
  const off = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  assert.ok(north.kn > 4 && off(north.set, 340) < 25, `north ${JSON.stringify(north)}`);
  assert.ok(south.kn > 4 && off(south.set, 160) < 25, `south ${JSON.stringify(south)}`);
  assert.equal(world.wavesAgainst(ROST_ZONE, s.tide.slackT - 3.1), 0, 'north-going stream with a southerly: wind with tide');
  assert.ok(world.wavesAgainst(ROST_ZONE, s.tide.slackT + 3.1) > 0.5, 'south-going stream against a southerly: steep seas');
});

test('tidal streams: along the coast near the shore, the races off the points, turning with the tide', () => {
  const s = story('rost');
  const world = makeWorld(s, coast);
  const t = s.tide.slackT - 3.1; // strongest "north-going" stream
  const nearShore = world.currentAt({ lat: 63.8, lon: -21.65 }, t); // off Selvogur
  const offshore = world.currentAt({ lat: 63.5, lon: -21.65 }, t);
  assert.ok(nearShore.kn > 0.5 && nearShore.kn > 2 * offshore.kn, `near ${nearShore.kn} vs off ${offshore.kn}`);
  assert.ok(Math.abs(((nearShore.set - 270 + 540) % 360) - 180) < 30, `runs west along the south coast: ${nearShore.set}`);
  const later = world.currentAt({ lat: 63.8, lon: -21.65 }, t + 6.21);
  assert.ok(Math.abs(((later.set - 90 + 540) % 360) - 180) < 30, `then east: ${later.set}`);
  assert.ok(world.currentAt({ lat: 64.1, lon: -22.76 }, t).kn > 2, 'Garðskagaröst');
});

test('chapters in time order, story clock', () => {
  for (const r of Object.values(runs)) for (let i = 1; i < r.chapters.length; i++) assert.ok(r.chapters[i].t >= r.chapters[i - 1].t);
  assert.equal(storyClock(story('solfar'), 0), 'Day 1 01:00');
  assert.equal(storyClock(story('solfar'), 30.5), 'Day 2 07:30');
});
