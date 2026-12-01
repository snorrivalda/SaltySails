// Stories from Icelandic waters: passage races replayed on the real map with a
// simple model of the local weather that decided them. Pure — no DOM.
//
// Not a forecast or a tidal-stream atlas: the wind and current are illustrative
// models built to show one effect clearly (sólfarsvindar along the south coast,
// the tidal race off Reykjanes). The coastline is Landmælingar's, simplified.
//
// Time t is in hours since the story starts; clock time = startHour + t (GMT,
// which is Iceland's local time). Distances NM, speeds knots, directions °T
// (wind = direction it blows FROM, current = direction it sets TO).

import { distanceNm, bearing, destination, norm360 } from './geo.js';
import { boatSpeed } from './sim.js';
import { BOAT_PRESETS } from './race.js';

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (x) => {
  x = clamp(x, 0, 1);
  return x * x * (3 - 2 * x);
};
const KX = 60 * Math.cos(rad(63.8)); // NM per degree of longitude around 63.8°N (SW Iceland)
const toXY = (lat, lon, kx = KX) => ({ x: lon * kx, y: lat * 60 });

/** Coastline file for each story region (made by tools/make_coast.mjs). */
export const REGIONS = {
  sw: 'data/sw-coast.json',
  breidafjordur: 'data/coast-breidafjordur.json',
  reykjavik: 'data/coast-reykjavik.json',
  // detailed coastlines for the simulator's local waters (local-waters.js)
  kollafjordur: 'data/coast-kollafjordur.json',
  hafnarfjordur: 'data/coast-hafnarfjordur.json',
  eyjafjordur: 'data/coast-eyjafjordur.json',
};

// ---------------------------------------------------------------------------
// Coast
// ---------------------------------------------------------------------------

/** Prepare data/sw-coast.json: rings for land tests, coast segments for distances. */
export function makeCoast(json) {
  const midLat = json.bbox ? (json.bbox.s + json.bbox.n) / 2 : 63.8;
  const kx = 60 * Math.cos(rad(midLat));
  const xy = (lat, lon) => toXY(lat, lon, kx);
  const rings = json.rings.map((r) => r.pts);
  const segs = [];
  for (const r of json.rings) {
    for (let i = 0; i + 1 < r.pts.length; i++) {
      if (r.edge[i] && r.edge[i + 1]) continue; // tile boundary, not coastline
      const a = xy(...r.pts[i]);
      const b = xy(...r.pts[i + 1]);
      segs.push({ a, b, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
    }
  }
  // Index rings by grid cell (by their bounding boxes) so land tests stay fast
  // with thousands of islands.
  const GL = 0.02;
  const GO = 0.05;
  const ringIndex = new Map();
  json.rings.forEach((r, ri) => {
    let s = 90, n = -90, w = 180, e = -180;
    for (const [la, lo] of r.pts) [s, n, w, e] = [Math.min(s, la), Math.max(n, la), Math.min(w, lo), Math.max(e, lo)];
    for (let i = Math.floor(s / GL); i <= Math.floor(n / GL); i++)
      for (let j = Math.floor(w / GO); j <= Math.floor(e / GO); j++) {
        const k = `${i},${j}`;
        if (!ringIndex.has(k)) ringIndex.set(k, []);
        ringIndex.get(k).push(ri);
      }
  });
  // Segments by cell too, for nearest-coast searches.
  const SC = 0.5; // NM
  const segIndex = new Map();
  for (const sg of segs)
    for (let i = Math.floor(sg.minX / SC); i <= Math.floor(sg.maxX / SC); i++)
      for (let j = Math.floor(sg.minY / SC); j <= Math.floor(sg.maxY / SC); j++) {
        const k = `${i},${j}`;
        if (!segIndex.has(k)) segIndex.set(k, []);
        segIndex.get(k).push(sg);
      }
  // The sea breeze is driven by the mainland; leave out islands (Vestmannaeyjar, Eldey).
  // (Islands only: the Landeyjar coast, 6 NM from Heimaey, is mainland.)
  const ISLANDS = [
    [xy(63.43, -20.27), 4.5], // Heimaey and its skerries
    [xy(63.303, -20.605), 2.5], // Surtsey
    [xy(63.74, -22.96), 2], // Eldey
  ];
  const mainlandSegs = segs.filter((s) => ISLANDS.every(([c, r]) => Math.hypot(s.a.x - c.x, s.a.y - c.y) > r));
  /** Is the point on land? */
  function isLand(p) {
    for (const ri of ringIndex.get(`${Math.floor(p.lat / GL)},${Math.floor(p.lon / GO)}`) ?? []) {
      const pts = rings[ri];
      let ins = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [yi, xi] = pts[i];
        const [yj, xj] = pts[j];
        if (yi > p.lat !== yj > p.lat && p.lon < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) ins = !ins;
      }
      if (ins) return true;
    }
    return false;
  }
  /** Distance to the nearest coast (NM) and the bearing from that coast point out to p. */
  function nearest(p, { mainland = false } = {}) {
    const q = xy(p.lat, p.lon);
    let best = Infinity;
    let bx = 0;
    let by = 0;
    const test = (s) => {
      // quick reject: farther than the best so far in x or y
      if (q.x < s.minX - best || q.x > s.maxX + best || q.y < s.minY - best || q.y > s.maxY + best) return;
      const dx = s.b.x - s.a.x;
      const dy = s.b.y - s.a.y;
      const L2 = dx * dx + dy * dy || 1e-12;
      const k = clamp(((q.x - s.a.x) * dx + (q.y - s.a.y) * dy) / L2, 0, 1);
      const cx = s.a.x + k * dx;
      const cy = s.a.y + k * dy;
      const d = Math.hypot(q.x - cx, q.y - cy);
      if (d < best) [best, bx, by] = [d, cx, cy];
    };
    if (mainland) mainlandSegs.forEach(test);
    else {
      // search outwards ring by ring of cells until nothing closer can be left
      const ci = Math.floor(q.x / SC);
      const cj = Math.floor(q.y / SC);
      for (let r = 0; r < 60; r++) {
        for (let i = ci - r; i <= ci + r; i++)
          for (let j = cj - r; j <= cj + r; j++) {
            if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== r) continue;
            for (const sg of segIndex.get(`${i},${j}`) ?? []) test(sg);
          }
        if (best <= r * SC) break;
      }
      if (best === Infinity) segs.forEach(test);
    }
    return { d: best, outBrg: norm360(deg(Math.atan2(q.x - bx, q.y - by))) };
  }
  // Coastline as polylines (tile-boundary edges left out), for drawing.
  const lines = [];
  for (const r of json.rings) {
    let run = [];
    for (let i = 0; i < r.pts.length; i++) {
      run.push(r.pts[i]);
      const edgeNext = i + 1 < r.pts.length && r.edge[i] && r.edge[i + 1];
      if (edgeNext || i + 1 === r.pts.length) {
        if (run.length > 1) lines.push(run);
        run = [];
      }
    }
  }
  return { isLand, nearest, rings, lines, bbox: json.bbox };
}

// ---------------------------------------------------------------------------
// Stories
// ---------------------------------------------------------------------------

/** Reykjanesröst: centre between Reykjanes and Eldey, stream along the channel (N–S). */
export const ROST_ZONE = { name: 'Reykjanesröst', lat: 63.785, lon: -22.83, rNm: 3.5, axis: 340, share: 1, overfalls: true, labelAt: [63.585, -22.93] };
/** Garðskagaröst, off Garðskagi: a smaller race, in step with Reykjanesröst. */
export const GARDSKAGI_ZONE = { name: 'Garðskagaröst', lat: 64.1, lon: -22.76, rNm: 1.8, axis: 20, share: 0.55, overfalls: true };
const SW_RACES = [ROST_ZONE, GARDSKAGI_ZONE];
const SW = { region: 'sw', bounds: [[63.33, -23.25], [64.25, -19.95]] };

/** A closed course sailed n times (route starts and ends at the start/finish). */
const laps = (route, n) => [route[0], ...Array.from({ length: n }, () => route.slice(1)).flat()];

const RVK_ENGEY = { region: 'reykjavik', bounds: [[64.155, -21.975], [64.19, -21.845]] };
const RVK_SKERJA = { region: 'reykjavik', bounds: [[64.1, -22.06], [64.142, -21.92]] };

const START = { lat: 64.168, lon: -21.985 }; // just outside Reykjavík harbour
const FINISH = { lat: 63.452, lon: -20.27 }; // off the harbour mouth, Heimaey
// Out of Faxaflói and round Reykjanes, common to both boats.
const TO_ROST = [START, { lat: 64.13, lon: -22.2 }, { lat: 64.11, lon: -22.6 }, { lat: 64.1, lon: -22.8 }, { lat: 63.93, lon: -22.82 }];
const ROST = { lat: 63.745, lon: -22.8 }; // through Reykjanesröst, between Reykjanes and Eldey
// Along the south coast about 1½–2 NM off.
const INSHORE = [
  { lat: 63.8, lon: -22.43 }, // off Grindavík
  { lat: 63.8, lon: -22.05 }, // off Krýsuvíkurberg
  { lat: 63.8, lon: -21.65 }, // off Selvogur
  { lat: 63.82, lon: -21.36 }, // off Þorlákshöfn
  { lat: 63.8, lon: -21.06 }, // off Stokkseyri
  { lat: 63.73, lon: -20.76 }, // off Þjórsá
  { lat: 63.62, lon: -20.45 }, // off Landeyjar
  { lat: 63.49, lon: -20.3 },
  FINISH,
];
// Straight for Heimaey: the rhumb line, 10–15 NM off the coast.
const OFFSHORE = [{ lat: 63.7, lon: -22.4 }, { lat: 63.55, lon: -21.3 }, { lat: 63.47, lon: -20.45 }, FINISH];
// Round outside Eldey, clear of the tidal race: a few miles longer.
const OUTSIDE_ELDEY = [{ lat: 63.86, lon: -23.0 }, { lat: 63.72, lon: -23.12 }, { lat: 63.64, lon: -22.7 }];

export const STORIES = [
  {
    id: 'solfar',
    ...SW,
    title: 'Sólfarsvindar: Reykjavík – Vestmannaeyjar',
    intro:
      'A sunny summer day with high pressure: only a light, fickle easterly over the sea. On days like this the sun heats the land and the sólfarsvindur — a sea breeze — blows in towards the south coast in the afternoon, strongest close to the shore and fading a few miles out. The winner knew it and sailed along the coast. You took the straight line to Heimaey.',
    startHour: 1,
    boat: 'keelboat',
    gradient: [
      { t: 0, dir: 35, kn: 12 },
      { t: 5, dir: 50, kn: 8 },
      { t: 8, dir: 80, kn: 3.5 },
      { t: 12, dir: 95, kn: 2.2 },
      { t: 60, dir: 95, kn: 2.2 },
    ],
    thermal: { type: 'coast', kn: 14, reachNm: 5, veer: 30, nightKn: 4, labelAt: [63.69, -21.0] },
    tide: { maxKn: 1.5, slackT: 3, coastKn: 0.8, zones: SW_RACES },
    boats: [
      { id: 'winner', name: 'The winner (inshore)', color: '#2ec27e', route: [...TO_ROST, ROST, ...INSHORE] },
      { id: 'you', name: 'You (straight line)', color: '#ff006e', route: [...TO_ROST, ROST, ...OFFSHORE] },
    ],
    chapters: [
      { t: 0, text: 'A night start off Reykjavík in a fresh north-easterly that will die away by morning. Clear sky: high pressure.' },
      { t: 5.5, text: 'Off Hafnir, heading for Reykjanesröst. The gradient wind is dying to a light easterly.' },
      { t: 8, text: 'Through the röst together. Now the choice: straight for Heimaey, or along the coast?' },
      { t: 11, text: 'Midday: the sólfarsvindur builds along the south coast — see the stronger wind blowing in towards the shore. The inshore boat reaches along at 6–7 knots.' },
      { t: 13, text: 'Offshore, the sea breeze never reaches you: under 3 knots of easterly, almost on the nose.' },
      { t: 19, text: 'Evening: the sea breeze fades. In the night a light land breeze comes off the shore — again only close to the coast. The inshore boat keeps moving; you barely do.' },
      { t: 33, text: 'Morning of day 2. The winner is already in Heimaey. The sólfarsvindur builds again near the coast — but you are far out at sea.' },
      { finish: 'winner', text: 'The winner finishes at Heimaey.' },
      { finish: 'you', text: 'You finish — about half a day behind. Lesson: on a sunny day with light gradient wind, stay close to the coast where the sólfarsvindur blows.' },
    ],
  },
  {
    id: 'rost',
    ...SW,
    title: 'Reykjanesröst: stuck in the tidal race',
    intro:
      'The next year, a fresh southerly. Between Reykjanes and Eldey the tidal stream runs hard through Reykjanesröst — several knots at its strongest — over an uneven bottom, so the water is full of overfalls, and whenever the stream runs against the wind the sea becomes short, steep and breaking. You went straight in, beating into the southerly with the stream running north, against you. The winner checked the tide and went round outside Eldey.',
    startHour: 6,
    boat: 'keelboat',
    gradient: [
      { t: 0, dir: 165, kn: 14 },
      { t: 12, dir: 160, kn: 13 },
      { t: 60, dir: 155, kn: 12 },
    ],
    thermal: null,
    tide: { maxKn: 5, slackT: 11, coastKn: 1, zones: SW_RACES },
    boats: [
      { id: 'winner', name: 'The winner (outside Eldey)', color: '#2ec27e', route: [...TO_ROST, ...OUTSIDE_ELDEY, ...OFFSHORE.slice(1)] },
      { id: 'you', name: 'You (through the röst)', color: '#ff006e', route: [...TO_ROST, ROST, ...OFFSHORE] },
    ],
    chapters: [
      { t: 0, text: 'The start off Reykjavík in a fresh southerly. A fast reach out of Faxaflói.' },
      { t: 4.6, text: 'Off Hafnir the routes split. The winner has checked the tide: the stream in the röst will be running north for hours. They head out to pass west of Eldey — a few miles longer, but clear of the race.' },
      { t: 5.9, text: 'You beat into Reykjanesröst. The stream runs north at several knots — as fast as you can sail to windward.' },
      { t: 8, text: 'Hours later you are still in the röst, tacking back and forth and sometimes going backwards over the ground, while the winner sails on outside Eldey.' },
      { t: 10.1, text: 'Towards slack water the stream eases and you finally get through, four hours after you arrived. Soon the stream turns south against the wind and the röst becomes a mess of short, steep, breaking seas — watch it on the map.' },
      { finish: 'winner', text: 'The winner finishes at Heimaey.' },
      { finish: 'you', text: 'You finish hours behind. Lesson: check the tidal stream before the rastir (Reykjanesröst, Garðskagaröst). With the wind against the tide, wait for slack — or give the race a wide berth.' },
    ],
  },
  // ------------------------------------------------------------------ Breiðafjörður
  {
    id: 'breidafjordur',
    region: 'breidafjordur',
    bounds: [[65.06, -23.05], [65.41, -22.58]],
    title: 'Breiðafjörður: among the islands',
    intro:
      'Stykkishólmur to Flatey on a north-easterly breeze. You took the inside passage through the islands — the water looked smooth and the way sheltered. The winner sailed out into open water and up the west side. In Breiðafjörður, with one of the biggest tides in Iceland, the stream squeezes through the sounds between thousands of islands and skerries, and every island throws a wind shadow.',
    startHour: 10,
    boat: 'keelboat',
    dtMin: 1,
    maxH: 12,
    plan: { clearNm: 0.04, cellNm: 0.05 },
    gradient: [
      { t: 0, dir: 40, kn: 12 },
      { t: 12, dir: 45, kn: 11 },
    ],
    thermal: null,
    lee: { reachNm: 0.4, strength: 0.65 },
    tide: { slackT: -1, flow: { dir: 50, kn: 0.5, amp: 5, gapNm: 0.3, shoreNm: 0.05 } },
    labels: [
      { lat: 65.073, lon: -22.71, text: 'Stykkishólmur' },
      { lat: 65.385, lon: -22.94, text: 'Flatey' },
      { lat: 65.14, lon: -22.6, text: 'Suðureyjar' },
    ],
    boats: [
      { id: 'winner', name: 'The winner (open water)', color: '#2ec27e', route: [{ lat: 65.088, lon: -22.735 }, { lat: 65.11, lon: -22.8 }, { lat: 65.29, lon: -22.93 }, { lat: 65.378, lon: -22.898 }] },
      {
        id: 'you',
        name: 'You (through the islands)',
        color: '#ff006e',
        route: [
          { lat: 65.088, lon: -22.735 },
          { lat: 65.118, lon: -22.705 },
          { lat: 65.138, lon: -22.67 },
          { lat: 65.16, lon: -22.68 },
          { lat: 65.21, lon: -22.74 },
          { lat: 65.33, lon: -22.79 },
          { lat: 65.372, lon: -22.8 },
          { lat: 65.386, lon: -22.832 },
          { lat: 65.378, lon: -22.898 },
        ],
      },
    ],
    chapters: [
      { t: 0, text: 'Off Stykkishólmur in a fresh north-easterly. The ebb is starting to run out of the fjord.' },
      { t: 0.4, text: 'The routes split: you head in among the Suðureyjar islands, the winner out into open water.' },
      { t: 1.2, text: 'Among the islands: behind each one the wind drops away (turn on Wind to see the shadows), and in the narrow sounds the ebb runs hard against you (turn on Current).' },
      { t: 3, text: 'Out in the open the winner has steady wind and only a weak stream.' },
      { finish: 'winner', text: 'The winner reaches Flatey.' },
      { finish: 'you', text: 'You reach Flatey behind. Lesson: among islands the wind is patchy and the tide runs hard in the sounds. Go through only with the stream, and keep clear of the lee of the islands — open water is often faster.' },
    ],
  },
  // ------------------------------------------------------------------ Engey (Faxaflói)
  {
    id: 'engey-lee',
    ...RVK_ENGEY,
    title: 'Round Engey: the wind shadow',
    intro:
      'An evening race round Engey, the island just off Reykjavík harbour, in a fresh easterly. Behind an island — even a low one like Engey — the wind is lighter and fickle for a long way downwind. You cut close round the island to sail the shortest way; the winner gave it room.',
    startHour: 18.5,
    boat: 'keelboat',
    dtMin: 0.25,
    maxH: 3,
    plan: { clearNm: 0.03, cellNm: 0.01 },
    gradient: [
      { t: 0, dir: 95, kn: 12 },
      { t: 3, dir: 100, kn: 11 },
    ],
    thermal: null,
    lee: { reachNm: 0.2, strength: 0.8 },
    tide: null,
    labels: [
      { lat: 64.1695, lon: -21.921, text: 'Engey' },
      { lat: 64.172, lon: -21.965, text: 'Akurey' },
      { lat: 64.175, lon: -21.862, text: 'Viðey' },
    ],
    boats: [
      { id: 'winner', name: 'The winner (gave Engey room)', color: '#2ec27e', route: laps([{ lat: 64.166, lon: -21.955 }, { lat: 64.1705, lon: -21.933 }, { lat: 64.1795, lon: -21.929 }, { lat: 64.1695, lon: -21.9065 }, { lat: 64.1605, lon: -21.9045 }, { lat: 64.164, lon: -21.95 }], 2) },
      {
        id: 'you',
        name: 'You (close round Engey)',
        color: '#ff006e',
        route: laps([{ lat: 64.166, lon: -21.955 }, { lat: 64.17, lon: -21.9215 }, { lat: 64.1762, lon: -21.9255 }, { lat: 64.1695, lon: -21.9065 }, { lat: 64.1605, lon: -21.9045 }, { lat: 64.164, lon: -21.95 }], 2),
      },
    ],
    chapters: [
      { t: 0, text: 'The start west of Engey in a fresh easterly. Two laps round Engey, leaving it to starboard.' },
      { t: 0.08, text: 'Along the west side of Engey: the island is upwind of you. Close in, its wind shadow makes the breeze light and shifty (turn on Wind). The winner sails a little further, in full wind.' },
      { t: 0.25, text: 'Round the north end: once out of the lee you have the full breeze again — but the boat that kept its speed is ahead.' },
      { finish: 'winner', text: 'The winner finishes.' },
      { finish: 'you', text: 'You finish behind. Lesson: give islands, headlands and big boats room on the downwind side — the wind shadow reaches ten to twenty times their height.' },
    ],
  },
  {
    id: 'engey-sound',
    ...RVK_ENGEY,
    title: 'Engeyjarsund: with the tide, against the tide',
    intro:
      'A two-lap race from Reykjavík harbour out to a mark between Engey and Viðey and back, in a light southerly. The flood runs east into Kollafjörður, and it runs fastest through the sound between Engey and the harbour. The winner used the sound on the way out, with the stream, and went outside Engey on the way back, out of it. You did the opposite.',
    startHour: 13,
    boat: 'keelboat',
    dtMin: 0.25,
    maxH: 3,
    plan: { clearNm: 0.03, cellNm: 0.01 },
    gradient: [{ t: 0, dir: 185, kn: 6 }],
    thermal: null,
    lee: null,
    tide: {
      slackT: 3.1,
      maxKn: 2,
      zones: [{ name: 'Engeyjarsund', lat: 64.1612, lon: -21.918, rNm: 0.32, axis: 85, share: 1, labelAt: [64.1575, -21.905] }],
      flow: { dir: 85, kn: 0.35, amp: 0, gapNm: 0.2, shoreNm: 0.03 },
    },
    labels: [
      { lat: 64.1695, lon: -21.921, text: 'Engey' },
      { lat: 64.175, lon: -21.862, text: 'Viðey' },
      { lat: 64.1608, lon: -21.92, text: 'the sound' },
    ],
    boats: [
      {
        id: 'winner',
        name: 'The winner (sound out, outside back)',
        color: '#2ec27e',
        route: laps([{ lat: 64.164, lon: -21.952 }, { lat: 64.1622, lon: -21.928 }, { lat: 64.1618, lon: -21.905 }, { lat: 64.168, lon: -21.885 }, { lat: 64.182, lon: -21.915 }, { lat: 64.178, lon: -21.945 }, { lat: 64.164, lon: -21.952 }], 2),
      },
      {
        id: 'you',
        name: 'You (outside out, sound back)',
        color: '#ff006e',
        route: laps([{ lat: 64.164, lon: -21.952 }, { lat: 64.178, lon: -21.945 }, { lat: 64.182, lon: -21.915 }, { lat: 64.168, lon: -21.885 }, { lat: 64.1618, lon: -21.905 }, { lat: 64.1622, lon: -21.928 }, { lat: 64.164, lon: -21.952 }], 2),
      },
    ],
    chapters: [
      { t: 0, text: 'The start off the harbour mouth. The flood is running east, into Kollafjörður — fastest in the narrow sound between Engey and the harbour (turn on Current).' },
      { t: 0.1, text: 'The winner goes through the sound with the stream pushing them along. You go round outside Engey, where the stream is weaker.' },
      { t: 0.3, text: 'Round the mark and back west — now against the stream. The winner goes outside Engey, out of the strongest stream; you come back through the sound and meet it head on.' },
      { finish: 'winner', text: 'The winner finishes.' },
      { finish: 'you', text: 'You finish behind. Lesson: with the tide, go where it runs strongest; against it, go where it is weakest. Narrow sounds speed it up both ways.' },
    ],
  },
  // ------------------------------------------------------------------ Skerjafjörður
  {
    id: 'skerja-seabreeze',
    ...RVK_SKERJA,
    title: 'Skerjafjörður: the hafgola fills in',
    intro:
      'A sunny afternoon dinghy race in Skerjafjörður. A light north-easterly land breeze is dying, and the sea breeze — hafgola — is coming in from the south-west over Álftanes. The course goes from off Nauthólsvík up to a mark towards the mouth of the fjord and back. You went right, along the Reykjavík shore; the winner went left, towards Álftanes and the new wind.',
    startHour: 13,
    boat: 'dinghy',
    dtMin: 0.25,
    maxH: 3,
    plan: { clearNm: 0.03, cellNm: 0.01 },
    gradient: [
      { t: 0, dir: 45, kn: 5 },
      { t: 1, dir: 50, kn: 3 },
      { t: 3, dir: 50, kn: 3 },
    ],
    thermal: { type: 'front', dir: 225, kn: 11, startHour: 12.8, speedNmH: 1.6, origin: { lat: 64.095, lon: -22.07 }, width: 0.35, endHour: 19, label: 'Hafgola (sea breeze) filling in from the south-west' },
    lee: null,
    tide: null,
    labels: [
      { lat: 64.108, lon: -22.0, text: 'Álftanes' },
      { lat: 64.118, lon: -21.928, text: 'Nauthólsvík' },
    ],
    boats: [
      { id: 'winner', name: 'The winner (left, towards Álftanes)', color: '#2ec27e', route: [{ lat: 64.117, lon: -21.962 }, { lat: 64.121, lon: -21.99 }, { lat: 64.122, lon: -22.012 }, { lat: 64.13, lon: -22.022 }, { lat: 64.117, lon: -21.962 }] },
      { id: 'you', name: 'You (right, along the Reykjavík shore)', color: '#ff006e', route: [{ lat: 64.117, lon: -21.962 }, { lat: 64.127, lon: -21.975 }, { lat: 64.135, lon: -21.995 }, { lat: 64.13, lon: -22.022 }, { lat: 64.117, lon: -21.962 }] },
    ],
    chapters: [
      { t: 0, text: 'The start off Nauthólsvík in a dying north-easterly. Out over Álftanes the sea breeze is coming — see the line where it starts (turn on Wind).' },
      { t: 0.15, text: 'The winner heads left towards Álftanes and the new wind. You go right, along the Reykjavík shore, holding on to the old breeze.' },
      { t: 0.35, text: 'Where the two winds meet they cancel out: a band of calm. The winner is through it and into the hafgola; you are parked in it.' },
      { finish: 'winner', text: 'The winner finishes.' },
      { finish: 'you', text: 'You finish behind. Lesson: when a sea breeze is coming, get to it first — sail towards where it comes from, and get through the calm band between the two winds quickly.' },
    ],
  },
  {
    id: 'skerja-tide',
    ...RVK_SKERJA,
    title: 'Skerjafjörður: cheating the tide',
    intro:
      'A dinghy race in Skerjafjörður in a north-westerly. The first leg is a beat out of the fjord — straight into the flood, which runs in from Faxaflói. The stream is strongest in the middle of the channel and weak close to the shore, where the shallow water holds it back. The winner short-tacked along the Ægisíða shore; you sailed out in the middle.',
    startHour: 15,
    boat: 'dinghy',
    dtMin: 0.25,
    maxH: 3,
    plan: { clearNm: 0.025, cellNm: 0.01 },
    gradient: [{ t: 0, dir: 320, kn: 9 }],
    thermal: null,
    lee: null,
    tide: {
      slackT: 3.1,
      maxKn: 1.4,
      zones: [{ name: 'Skerjafjörður narrows', lat: 64.127, lon: -21.99, rNm: 0.5, axis: 125, share: 1, labelAt: [64.1205, -22.012] }],
      flow: { dir: 125, kn: 0.4, amp: 1, gapNm: 0.25, shoreNm: 0.06 },
    },
    labels: [
      { lat: 64.108, lon: -22.0, text: 'Álftanes' },
      { lat: 64.135, lon: -21.968, text: 'Ægisíða' },
    ],
    boats: [
      {
        id: 'winner',
        name: 'The winner (along the shore)',
        color: '#2ec27e',
        route: [{ lat: 64.117, lon: -21.962 }, { lat: 64.124, lon: -21.956 }, { lat: 64.128, lon: -21.9595 }, { lat: 64.131, lon: -21.9615 }, { lat: 64.135, lon: -21.9655 }, { lat: 64.138, lon: -21.9675 }, { lat: 64.142, lon: -21.995 }, { lat: 64.117, lon: -21.962 }],
      },
      { id: 'you', name: 'You (in the middle)', color: '#ff006e', route: [{ lat: 64.117, lon: -21.962 }, { lat: 64.127, lon: -21.985 }, { lat: 64.142, lon: -21.995 }, { lat: 64.117, lon: -21.962 }] },
    ],
    chapters: [
      { t: 0, text: 'The start off Nauthólsvík. The first leg is a beat into the north-westerly — and into the flood, running in from Faxaflói (turn on Current).' },
      { t: 0.12, text: 'The winner tacks up the Ægisíða shore where the stream is weak. You sail out in the middle of the channel where it runs strongest.' },
      { t: 0.45, text: 'Round the mark and run home with the stream — now the middle is the place to be, and both boats go fast.' },
      { finish: 'winner', text: 'The winner finishes.' },
      { finish: 'you', text: 'You finish behind. Lesson: against the tide, get out of it — the stream is weakest close to the shore and in the shallows. Short-tack up the shore, but watch the depth!' },
    ],
  },
];

// ---------------------------------------------------------------------------
// Wind and current
// ---------------------------------------------------------------------------

/** Wind from a gradient table (vector interpolation). */
function gradientAt(table, t) {
  let i = 0;
  while (i + 1 < table.length && table[i + 1].t <= t) i++;
  const a = table[i];
  const b = table[Math.min(i + 1, table.length - 1)];
  const f = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
  return addWind({ dir: a.dir, kn: a.kn * (1 - f) }, { dir: b.dir, kn: b.kn * f });
}

/** Sum of two winds as vectors (both given as FROM directions). */
export function addWind(a, b) {
  const x = a.kn * Math.sin(rad(a.dir)) + b.kn * Math.sin(rad(b.dir));
  const y = a.kn * Math.cos(rad(a.dir)) + b.kn * Math.cos(rad(b.dir));
  return { dir: norm360(deg(Math.atan2(x, y))), kn: Math.hypot(x, y) };
}

/**
 * Sólfarsvindur strength factor by hour of day: builds from about 10, strongest
 * 14–17, gone by about 21. Negative at night = light land breeze.
 */
export function thermalFactor(hour) {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 10 && h < 14) return smooth((h - 10) / 4);
  if (h >= 14 && h < 17) return 1;
  if (h >= 17 && h < 21) return 1 - smooth((h - 17) / 4);
  if (h >= 23 || h < 6) return -1;
  return 0;
}

export function makeWorld(story, coast) {
  const memo = (fn) => {
    const cache = new Map();
    return (p) => {
      const k = `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
      let v = cache.get(k);
      if (v === undefined) {
        v = fn(p);
        if (cache.size > 80000) cache.clear();
        cache.set(k, v);
      }
      return v;
    };
  };
  const coastAt = memo((p) => coast.nearest(p, { mainland: true })); // mainland coast (sea breeze)
  const shoreAt = memo((p) => coast.nearest(p)); // any shore, islands too (currents)
  const tide = story.tide;

  /** The sea-breeze / land-breeze part of the wind at p, time t. */
  function thermalAt(p, t) {
    const th = story.thermal;
    if (!th) return { dir: 0, kn: 0 };
    const hour = story.startHour + t;
    if (th.type === 'front') {
      // A sea breeze that fills in from the open sea: its front moves in from
      // `origin` (on the seaward side) at speedNmH from startHour, then fades at endHour.
      if (hour < th.startHour) return { dir: 0, kn: 0 };
      const toward = rad(th.dir + 180);
      const dn = distanceNm(th.origin, p);
      const b = rad(bearing(th.origin, p));
      const along = dn * Math.cos(b - toward); // NM downwind of the origin
      const front = th.speedNmH * (hour - th.startHour);
      const fade = th.endHour ? 1 - smooth((hour - th.endHour) / 2) : 1;
      return { dir: th.dir, kn: th.kn * smooth((front - along) / th.width) * fade * smooth((hour - th.startHour) / 0.75) };
    }
    const f = thermalFactor(hour);
    if (!f) return { dir: 0, kn: 0 };
    const { d, outBrg } = coastAt(p);
    if (f > 0) {
      // Blows in from the sea, veering through the afternoon.
      const h = hour % 24;
      const veer = th.veer * clamp((h - 12) / 6, 0, 1);
      return { dir: norm360(outBrg + veer), kn: f * th.kn * Math.exp(-d / th.reachNm) };
    }
    return { dir: norm360(outBrg + 180), kn: th.nightKn * Math.exp(-d / 2.5) }; // off the land at night
  }

  /**
   * Wind shadow: land upwind (an island, a headland) takes the wind away for a
   * distance downwind — roughly ten to twenty times its height. Returns the
   * fraction of the wind left.
   */
  function leeFactor(p, dir) {
    const lee = story.lee;
    if (!lee) return 1;
    for (let i = 1; i <= 6; i++) {
      const d = (lee.reachNm * i) / 4;
      if (coast.isLand(destination(p, dir, d))) return 1 - lee.strength * Math.exp(-(d - lee.reachNm / 4) / lee.reachNm);
    }
    return 1;
  }

  function windAt(p, t) {
    const w = addWind(gradientAt(story.gradient, t), thermalAt(p, t));
    return { dir: w.dir, kn: w.kn * leeFactor(p, w.dir) };
  }

  /** How hemmed in by land a point is (0 = open water, 1 = a narrow sound). */
  const narrowness = memo((p) => {
    const r = tide.flow.gapNm;
    let land = 0;
    for (let k = 0; k < 12; k++) if (coast.isLand(destination(p, k * 30, r))) land++;
    // two sides of a sound: land roughly opposite each other
    return clamp(land / 6, 0, 1);
  });

  /**
   * Tidal streams. One semidiurnal tide drives everything (period 12.42 h, slack
   * at slackT): the races off the points, the stream along the coast, and in
   * island waters the flood/ebb that squeezes through the sounds — faster where
   * the water is narrow, slower close to the shore, turned to run along it.
   * Positive phase = the flood (sets `flow.dir`; north-going in Reykjanesröst).
   */
  const onLand = memo((p) => coast.isLand(p));
  function currentAt(p, t) {
    if (!tide) return { set: 0, kn: 0, signed: 0 };
    if (onLand(p)) return { set: 0, kn: 0, signed: 0 };
    const phase = -Math.sin((2 * Math.PI * (t - tide.slackT)) / 12.42);
    let x = 0;
    let y = 0;
    const add = (set, kn) => {
      x += kn * Math.sin(rad(set));
      y += kn * Math.cos(rad(set));
    };
    let signed = 0;
    let overfalls = 0; // stream in a tidal race over an uneven bottom (rastir)
    for (const [i, z] of (tide.zones ?? []).entries()) {
      const v = tide.maxKn * z.share * phase * Math.exp(-((distanceNm(p, z) / z.rNm) ** 2));
      if (i === 0) signed = v;
      if (z.overfalls) overfalls += Math.abs(v);
      add(z.axis, v);
    }
    if (tide.coastKn) {
      const { d, outBrg } = coastAt(p);
      add(norm360(outBrg + 90), tide.coastKn * phase * Math.exp(-d / 5));
    }
    const f = tide.flow;
    if (f) {
      const { d, outBrg } = shoreAt(p);
      // the shallows near the shore hold back the races too
      const friction = 1 - Math.exp(-d / f.shoreNm);
      x *= friction;
      y *= friction;
      // near a shore the stream turns to run along it
      const t1 = norm360(outBrg + 90);
      const t2 = norm360(outBrg - 90);
      const along = Math.cos(rad(t1 - f.dir)) >= 0 ? t1 : t2;
      const wAlong = Math.exp(-d / f.gapNm);
      const bx = (1 - wAlong) * Math.sin(rad(f.dir)) + wAlong * Math.sin(rad(along));
      const by = (1 - wAlong) * Math.cos(rad(f.dir)) + wAlong * Math.cos(rad(along));
      const dir = deg(Math.atan2(bx, by));
      const speed = f.kn * (1 + f.amp * narrowness(p)) * (1 - Math.exp(-d / f.shoreNm));
      add(dir, speed * phase);
      if (!tide.zones?.length) signed = phase;
    }
    const kn = Math.hypot(x, y);
    return { set: norm360(deg(Math.atan2(x, y))), kn, signed, overfalls };
  }

  /** Steep seas: a strong stream running against the wind. */
  function wavesAgainst(p, t) {
    const c = currentAt(p, t);
    if (c.kn < 1) return 0;
    const w = windAt(p, t);
    const windTo = norm360(w.dir + 180);
    const opp = Math.cos(rad(windTo - c.set)); // −1 = straight against
    return opp < -0.3 ? clamp(c.kn / 3, 0, 1) * clamp(w.kn / 12, 0, 1) * -opp : 0;
  }

  return { windAt, currentAt, thermalAt, wavesAgainst, coastAt, leeFactor };
}

// ---------------------------------------------------------------------------
// The passage
// ---------------------------------------------------------------------------

/** Boat speed with very light wind: below ~2½ kn a keelboat barely moves. */
const speedIn = (twa, tws, boat) => boatSpeed(twa, tws, boat) * (tws < 2.5 ? tws / 2.5 : 1);

/**
 * Best speed made good towards `brg` in the wind w: tries every heading within
 * 90° of the bearing (so beating and reaching both work), returns the VMG.
 */
export function bestVmg(brg, w, boat) {
  let best = 0;
  let bestH = brg;
  for (let dh = -90; dh <= 90; dh += 2) {
    const h = brg + dh;
    const twa = Math.abs(((((h - w.dir) % 360) + 540) % 360) - 180);
    const v = speedIn(twa, w.kn, boat) * Math.cos(rad(dh));
    if (v > best) [best, bestH] = [v, h];
  }
  return { vmg: best, heading: norm360(bestH) };
}

/**
 * Sail the whole story ahead of time, every `dtMin` minutes, so it can be
 * played and scrubbed. Each boat follows its route at its best VMG along the
 * route, plus the current along the route (it can be pushed backwards).
 */
export function runStory(story, coast, { dtMin = story.dtMin ?? 2, maxH = story.maxH ?? 60 } = {}) {
  const world = makeWorld(story, coast);
  const boat = BOAT_PRESETS[story.boat] ?? BOAT_PRESETS.keelboat;
  const dt = dtMin / 60;
  const routes = Object.fromEntries(story.boats.map((b) => [b.id, story.plan ? planRoute(b.route, coast, story.plan) : b.route]));
  const boats = story.boats.map((b) => ({ ...b, route: routes[b.id], pos: { ...routes[b.id][0] }, wp: 1, finishedAt: null, sailed: 0, track: [] }));
  const frames = [];
  for (let t = 0; t <= maxH + 1e-9; t += dt) {
    const frame = { t, boats: [] };
    for (const b of boats) {
      const w = world.windAt(b.pos, t);
      const c = world.currentAt(b.pos, t);
      let sog = 0;
      let heading = 0;
      let state = 'sailing';
      if (b.finishedAt != null) state = 'finished';
      else {
        const target = b.route[b.wp];
        const brg = bearing(b.pos, target);
        const v = bestVmg(brg, w, boat);
        heading = v.heading;
        // Rough water slows the boat: overfalls wherever the stream runs strongly in
        // the tidal race, and short, steep seas when it runs against the wind.
        const steep = world.wavesAgainst(b.pos, t);
        const rough = Math.min(0.65, 0.6 * steep + 0.08 * (c.overfalls ?? 0));
        if (steep > 0.2) state = 'steep seas';
        else if (c.overfalls > 2) state = 'overfalls';
        const along = c.kn * Math.cos(rad(c.set - brg)); // current along the route
        sog = v.vmg * (1 - rough) + along;
        const dist = distanceNm(b.pos, target);
        const step = sog * dt;
        if (step >= dist) {
          b.pos = { ...target };
          b.wp += 1;
          if (b.wp >= b.route.length) b.finishedAt = t + dist / Math.max(0.1, sog);
        } else b.pos = destination(b.pos, brg, step); // negative step = pushed back
        b.sailed += Math.max(0, step);
      }
      if (sog < 0) state = 'going backwards';
      else if (state !== 'finished' && sog < 1) state = 'stuck';
      frame.boats.push({ id: b.id, lat: b.pos.lat, lon: b.pos.lon, sog, heading, state, wind: w, current: c, wp: b.wp });
    }
    frames.push(frame);
    if (boats.every((b) => b.finishedAt != null) && t > Math.max(...boats.map((b) => b.finishedAt)) + 0.5) break;
  }
  const finish = Object.fromEntries(boats.map((b) => [b.id, b.finishedAt]));
  // Chapters that happen at a boat's finish get their time now.
  const chapters = story.chapters
    .map((c) => ({ ...c, t: c.finish ? finish[c.finish] : c.t }))
    .filter((c) => c.t != null)
    .sort((a, b) => a.t - b.t);
  return { story, world, frames, dt, finish, chapters, boat, routes };
}

// ---------------------------------------------------------------------------
// Routes that find their way round the land
// ---------------------------------------------------------------------------

/**
 * Turn a route of a few points into one that stays at sea, keeping `clearNm`
 * off the land: each leg that would cross land is replaced by the shortest way
 * round on a grid (A*), then straightened to as few legs as possible.
 */
export function planRoute(points, coast, { clearNm = 0.03, cellNm = 0.05 } = {}) {
  const blockedAt = new Map();
  const blocked = (p) => {
    const k = `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
    let v = blockedAt.get(k);
    if (v === undefined) {
      v = coast.isLand(p) || [0, 90, 180, 270].some((b) => coast.isLand(destination(p, b, clearNm)));
      blockedAt.set(k, v);
    }
    return v;
  };
  const clear = (a, b) => {
    const n = Math.max(1, Math.ceil(distanceNm(a, b) / (clearNm * 0.8)));
    for (let i = 1; i < n; i++) if (blocked({ lat: a.lat + ((b.lat - a.lat) * i) / n, lon: a.lon + ((b.lon - a.lon) * i) / n })) return false;
    return true;
  };
  function leg(a, b) {
    if (clear(a, b)) return [b];
    const dist = distanceNm(a, b);
    for (const grow of [1, 2.5]) {
      const m = Math.max(0.6, 0.4 * dist) * grow; // NM of sea around the leg to search
      const cell = Math.max(cellNm, (dist + 2 * m) / 180);
      const kLat = 1 / 60;
      const kLon = 1 / (60 * Math.cos(rad((a.lat + b.lat) / 2)));
      const s = Math.min(a.lat, b.lat) - m * kLat;
      const w = Math.min(a.lon, b.lon) - m * kLon;
      const ny = Math.ceil((Math.max(a.lat, b.lat) + m * kLat - s) / (cell * kLat)) + 1;
      const nx = Math.ceil((Math.max(a.lon, b.lon) + m * kLon - w) / (cell * kLon)) + 1;
      const at = (i, j) => ({ lat: s + i * cell * kLat, lon: w + j * cell * kLon });
      const cellOf = (p) => [Math.round((p.lat - s) / (cell * kLat)), Math.round((p.lon - w) / (cell * kLon))];
      const [si, sj] = cellOf(a);
      const [gi, gj] = cellOf(b);
      const N = nx * ny;
      const g = new Float64Array(N).fill(Infinity);
      const from = new Int32Array(N).fill(-1);
      const done = new Uint8Array(N);
      const open = [[0, si * nx + sj]];
      g[si * nx + sj] = 0;
      const h = (i, j) => Math.hypot(i - gi, j - gj);
      let found = false;
      while (open.length) {
        // small binary heap
        let top = open[0];
        const last = open.pop();
        if (open.length) {
          open[0] = last;
          for (let k = 0; ; ) {
            const l = 2 * k + 1;
            const r = l + 1;
            let mIdx = k;
            if (l < open.length && open[l][0] < open[mIdx][0]) mIdx = l;
            if (r < open.length && open[r][0] < open[mIdx][0]) mIdx = r;
            if (mIdx === k) break;
            [open[k], open[mIdx]] = [open[mIdx], open[k]];
            k = mIdx;
          }
        } else top = last ?? top;
        const id = top[1];
        if (done[id]) continue;
        done[id] = 1;
        const i = Math.floor(id / nx);
        const j = id % nx;
        if (i === gi && j === gj) {
          found = true;
          break;
        }
        for (let di = -1; di <= 1; di++)
          for (let dj = -1; dj <= 1; dj++) {
            if (!di && !dj) continue;
            const ii = i + di;
            const jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= ny || jj >= nx) continue;
            const nid = ii * nx + jj;
            if (done[nid]) continue;
            const isGoal = ii === gi && jj === gj;
            if (!isGoal && blocked(at(ii, jj))) continue;
            const ng = g[id] + (di && dj ? Math.SQRT2 : 1);
            if (ng < g[nid]) {
              g[nid] = ng;
              from[nid] = id;
              open.push([ng + h(ii, jj), nid]);
              for (let k = open.length - 1; k > 0; ) {
                const pk = (k - 1) >> 1;
                if (open[pk][0] <= open[k][0]) break;
                [open[pk], open[k]] = [open[k], open[pk]];
                k = pk;
              }
            }
          }
      }
      if (!found) continue;
      const path = [];
      for (let id = gi * nx + gj; id !== -1; id = from[id]) path.unshift(at(Math.floor(id / nx), id % nx));
      path[0] = a;
      path[path.length - 1] = b;
      // Straighten: from each point jump to the farthest one still in clear water.
      const out = [];
      let k = 0;
      while (k < path.length - 1) {
        let far = k + 1;
        for (let m2 = path.length - 1; m2 > k + 1; m2--)
          if (clear(path[k], path[m2])) {
            far = m2;
            break;
          }
        out.push(path[far]);
        k = far;
      }
      return out.map((p, i) => (i === out.length - 1 ? b : { lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5) }));
    }
    return [b]; // no way round found: sail straight (shouldn't happen)
  }
  const out = [points[0]];
  for (let i = 1; i < points.length; i++) out.push(...leg(out[out.length - 1], points[i]));
  return out;
}

/** Route length in NM. */
export const routeNm = (route) => route.slice(1).reduce((a, p, i) => a + distanceNm(route[i], p), 0);

/** "Day 1 14:20" for a story time. */
export function storyClock(story, t) {
  const total = Math.round((story.startHour + t) * 60);
  const day = Math.floor(total / 1440) + 1;
  const m = total % 1440;
  return `Day ${day} ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
