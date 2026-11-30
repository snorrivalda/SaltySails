import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeCoast, makeWorld, STORIES, runStory, thermalFactor, storyClock, ROST_ZONE } from '../js/story.js';
import { distanceNm } from '../js/geo.js';

const coast = makeCoast(JSON.parse(readFileSync(new URL('../data/sw-coast.json', import.meta.url))));
const story = (id) => STORIES.find((s) => s.id === id);
const runs = Object.fromEntries(STORIES.map((s) => [s.id, runStory(s, coast)]));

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

test('every route stays at sea', () => {
  for (const s of STORIES)
    for (const b of s.boats)
      for (let i = 1; i < b.route.length; i++) {
        const a = b.route[i - 1];
        const c = b.route[i];
        const n = Math.ceil(distanceNm(a, c) / 0.1);
        for (let k = 0; k <= n; k++) {
          const p = { lat: a.lat + ((c.lat - a.lat) * k) / n, lon: a.lon + ((c.lon - a.lon) * k) / n };
          assert.ok(!coast.isLand(p), `${s.id}/${b.id} leg ${i} crosses land at ${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}`);
        }
      }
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
  const north = world.currentAt(ROST_ZONE, s.rost.slackT - 3.1);
  const south = world.currentAt(ROST_ZONE, s.rost.slackT + 3.1);
  const off = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  assert.ok(north.kn > 4 && off(north.set, 340) < 25, `north ${JSON.stringify(north)}`);
  assert.ok(south.kn > 4 && off(south.set, 160) < 25, `south ${JSON.stringify(south)}`);
  assert.equal(world.wavesAgainst(ROST_ZONE, s.rost.slackT - 3.1), 0, 'north-going stream with a southerly: wind with tide');
  assert.ok(world.wavesAgainst(ROST_ZONE, s.rost.slackT + 3.1) > 0.5, 'south-going stream against a southerly: steep seas');
});

test('tidal streams: along the coast near the shore, the races off the points, turning with the tide', () => {
  const s = story('rost');
  const world = makeWorld(s, coast);
  const t = s.rost.slackT - 3.1; // strongest "north-going" stream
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
