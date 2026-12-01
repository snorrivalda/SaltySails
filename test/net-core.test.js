import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCourse, BOAT_PRESETS } from '../js/race.js';
import { createSim, courseGeometry, SCENARIOS, STRATEGIES } from '../js/sim.js';
import {
  MAX_PLAYERS,
  cleanName,
  initial,
  newCode,
  parseCode,
  playersFrom,
  seats,
  buildFleet,
  boatLetters,
  roomsFrom,
  cleanSetup,
  resultsFrom,
  ordinal,
  esc,
} from '../js/play/net-core.js';

const KNOWN = { strategies: Object.keys(STRATEGIES), boats: Object.keys(BOAT_PRESETS), scenarios: SCENARIOS.map((s) => s.id) };
const course = buildCourse({ type: 'training', committee: { lat: 64.12, lon: -21.97 }, twd: 200, legNm: 0.2, lineM: 30, laps: 1 });
const presence = (list) => Object.fromEntries(list.map(([id, meta]) => [id, [{ ...meta, presence_ref: 'x' }]]));

test('names: one line, no control or direction characters, 16 characters', () => {
  assert.equal(cleanName('  Anna \n Jóns  '), 'Anna Jóns');
  assert.equal(cleanName('a‮b\u0007c'), 'abc');
  assert.equal(cleanName('x'.repeat(40)).length, 16);
  assert.equal(Array.from(cleanName('🚤'.repeat(20))).length, 16, 'counts characters, not UTF-16 units');
  assert.equal(cleanName(null), '');
  assert.equal(cleanName({ toString: () => '<b>' }), '<b>');
  assert.equal(esc('<img src=x onerror="a">'), '&lt;img src=x onerror=&quot;a&quot;&gt;');
  assert.equal(initial('ásta'), 'Á');
  assert.equal(initial(''), '?');
});

test('room codes: 4 letters, no I or O, avoids codes in use; parse links and typing', () => {
  const taken = [];
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 200; i++) {
    const c = newCode(taken, rand);
    assert.match(c, /^[A-HJ-NP-Z]{4}$/);
    assert.ok(!taken.includes(c));
    taken.push(c);
  }
  // a rigged random that first hits a taken code
  const seq = [0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5];
  assert.notEqual(newCode(['AAAA'], () => seq.shift() ?? 0.1), 'AAAA');
  assert.equal(parseCode(' ab cd'), 'ABCD');
  assert.equal(parseCode('https://x.app/play/#qrst'), 'QRST');
  assert.equal(parseCode('ABIO'), null, 'I and O are never used');
  assert.equal(parseCode('ABC'), null);
});

test('players from presence: cleaned, in the order they came; seats for 12, the rest watch', () => {
  const ps = playersFrom(
    presence([
      ['p2', { name: 'Bob', at: 20 }],
      ['p1', { name: ' Anna ', at: 10, host: true, autoLay: false }],
      ['bad id!', { name: 'X', at: 1 }],
      ['p3', { name: '', at: 30 }],
    ]),
  );
  assert.deepEqual(
    ps.map((p) => [p.id, p.name, p.host, p.autoLay]),
    [
      ['p1', 'Anna', true, false],
      ['p2', 'Bob', false, true],
      ['p3', 'Sailor', false, true],
    ],
  );
  const many = playersFrom(presence(Array.from({ length: 15 }, (_, i) => [`p${i}`, { name: `S${i}`, at: i }])));
  const { sail, watch } = seats(many);
  assert.equal(sail.length, MAX_PLAYERS);
  assert.deepEqual(
    watch.map((p) => p.id),
    ['p12', 'p13', 'p14'],
  );
  const fleet = buildFleet(many, ['left', 'right']);
  assert.equal(fleet.length, MAX_PLAYERS + 2);
  assert.equal(new Set(fleet.slice(0, 12).map((e) => e.color)).size, 12, 'every sailor a different colour');
  assert.deepEqual(fleet[0], { id: 'p0', strategy: 'user', label: 'S0', color: '#ff006e', short: 'S1', you: { autoLayline: true } });
  assert.deepEqual(fleet.slice(-2), ['left', 'right']);
  assert.equal(fleet[0].short, 'S1', 'names that share an initial get numbers');
  assert.equal(new Set(fleet.slice(0, 12).map((e) => e.short)).size, 12);
  assert.deepEqual(boatLetters(['Anna', 'Bob', 'bjarni', '']), ['A', 'B1', 'B2', '?']);
});

test('lobby: rooms cleaned, a clashing code shows the first room, waiting rooms first', () => {
  const rooms = roomsFrom(
    presence([
      ['h1', { code: 'ABCD', host: 'Old', title: 'Shifty', n: 3, status: 'racing', at: 100 }],
      ['h2', { code: 'EFGH', host: 'New<script>', n: 1, status: 'waiting', at: 300 }],
      ['h3', { code: 'ABCD', host: 'Clash', n: 1, status: 'waiting', at: 200 }],
      ['h4', { code: 'nope', host: 'Bad' }],
      ['h5', { name: 'just in the lobby' }],
    ]),
  );
  assert.deepEqual(
    rooms.map((r) => [r.code, r.host, r.status]),
    [
      ['EFGH', 'New<script>', 'waiting'],
      ['ABCD', 'Old', 'racing'],
    ],
  );
});

test('set-up from the host: cleaned; rejects what could not be sailed or would be unsafe to show', () => {
  const good = {
    raceId: 'ABCD-1',
    course,
    countdown: 5000,
    cfg: { scenarioId: 'shifty', title: 'Shifty', boat: 'optimist', shadow: true, speed: 2, inshore: 0.5, fleet: [{ id: 'p1', strategy: 'user', label: 'Anna', color: '#ff006e', short: 'A', you: { autoLayline: true } }, 'left'] },
  };
  const s = cleanSetup(JSON.parse(JSON.stringify(good)), KNOWN);
  assert.equal(s.cfg.fleet.length, 2);
  assert.equal(s.countdown, 5000);
  assert.equal(s.cfg.speed, 2);
  // a colour that would break out of the style attribute is replaced
  const evil = JSON.parse(JSON.stringify(good));
  evil.cfg.fleet[0].color = 'red" onmouseover="alert(1)';
  evil.cfg.fleet[0].label = 'x'.repeat(100);
  evil.cfg.speed = 1000;
  evil.cfg.boat = 'rocket';
  evil.cfg.scenarioId = '<x>';
  evil.countdown = 1e9;
  const e = cleanSetup(evil, KNOWN);
  assert.equal(e.cfg.fleet[0].color, '#888888');
  assert.equal(e.cfg.fleet[0].label.length, 16);
  assert.equal(e.cfg.speed, 1);
  assert.equal(e.cfg.boat, KNOWN.boats[0]);
  assert.equal(e.cfg.scenarioId, KNOWN.scenarios[0]);
  assert.equal(e.countdown, 10000);
  const bad = (f) => {
    const m = JSON.parse(JSON.stringify(good));
    f(m);
    return cleanSetup(m, KNOWN);
  };
  assert.equal(bad((m) => (m.cfg.fleet = [])), null);
  assert.equal(bad((m) => m.cfg.fleet.push('nonsense')), null);
  assert.equal(bad((m) => m.cfg.fleet.push({ ...m.cfg.fleet[0] })), null, 'the same id twice');
  assert.equal(bad((m) => (m.cfg.fleet[0].id = '../x')), null);
  assert.equal(bad((m) => (m.course.marks.SB.lat = 'x')), null);
  assert.equal(bad((m) => delete m.raceId), null);
  assert.equal(cleanSetup(null, KNOWN), null);
});

test('a guest copy follows the host: snapshots, others\' tacks, own tack kept until the host has it', () => {
  const geom = courseGeometry(course);
  const players = buildFleet(
    playersFrom(
      presence([
        ['p1', { name: 'Host', at: 1, host: true }],
        ['p2', { name: 'Guest', at: 2, autoLay: true }],
      ]),
    ),
    ['left', 'shifts'],
  );
  const cfg = { scenario: SCENARIOS.find((s) => s.id === 'shifty'), geom, boat: BOAT_PRESETS.optimist, fleet: players };
  const host = createSim(cfg);
  const guest = createSim(cfg);
  for (let s = 0; s < 120; s++) {
    host.step(1);
    guest.step(1.02); // the copies run at slightly different rates
    if (s === 30) {
      host.tack('p1'); // the host's own tack, sent to everyone
      guest.tack('p1');
    }
    if (s % 3 === 2) guest.applySnapshot(JSON.parse(JSON.stringify(host.snapshot())));
  }
  guest.applySnapshot(host.snapshot());
  for (let i = 0; i < host.boats.length; i++) assert.ok(Math.hypot(host.boats[i].u - guest.boats[i].u, host.boats[i].v - guest.boats[i].v) < 2e-5, "same place after a snapshot (to 1e-5 NM)");
  assert.equal(guest.boats[0].tacks, host.boats[0].tacks);

  // the guest tacks: their copy tacks now; a snapshot from before the host had it leaves the guest's boat alone
  const before = host.snapshot();
  guest.tack('p2');
  guest.step(5);
  const tacked = guest.boats[1].tacks;
  assert.equal(tacked, host.boats[1].tacks + 1);
  const pending = { tacks: tacked - 1 };
  guest.applySnapshot(before, { keep: (id, row) => id === 'p2' && !(row.tacks > pending.tacks) });
  assert.equal(guest.boats[1].tacks, tacked, 'own tack not undone by an old snapshot');
  assert.equal(guest.boats[0].u, before.b[0][1], 'the other boats follow the snapshot');
  // garbage is ignored
  guest.applySnapshot({ t: 'x', b: 5 });
  guest.applySnapshot({ t: 1, b: [['p1', 'nan']] });
  assert.ok(Number.isFinite(guest.boats[0].u));
});

test('results: finishing order, gaps to the winner, players marked; ordinals', () => {
  const ranking = [
    { id: 'a', label: 'A', strategy: 'user', finishedAt: 10 },
    { id: 'b', label: 'B', strategy: 'left', finishedAt: 10.5 },
    { id: 'c', label: 'C', strategy: 'user', finishedAt: null },
  ];
  const r = resultsFrom(ranking);
  assert.deepEqual(
    r.map((x) => [x.place, x.time, x.gap, x.player]),
    [
      [1, 10, 0, true],
      [2, 10.5, 0.5, false],
      [3, null, null, true],
    ],
  );
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st']);
});
