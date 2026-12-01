// Local waters: the typical sailing conditions in four Icelandic sailing areas,
// simulated from the place itself — the real coastline (wind shadow, the wind
// bending at the shore), the fjords and valleys that steer the wind along them,
// the mountains that send gusts down onto the water, the sea breeze coming in
// from the open sea, and the tidal stream. Pure data and maths — no DOM.
//
// Directions here are TRUE (degrees the wind comes from, the stream sets to);
// toLocalScenario() turns a situation into an ordinary lesson scenario in the
// course's own frame (see sim.js), plus the area's features in that frame.
//
// A simplified teaching model, not a forecast: heights and axes are rounded,
// and each situation is one typical day, not every day.

import { tideState } from './tides.js';

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
/** a − b, in −180…180. */
const diff = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;

/**
 * The areas. `spot`: where to lay a course. `coast`: which coastline (data/…).
 * `channels`: fjords and valleys that steer the wind along them (an axis, the
 * half-width over which they act, how strongly they steer, how much an
 * along-channel wind speeds up). `hills`: high ground that sends gusts down onto
 * the water downwind of it (height m, radius km).
 */
export const AREAS = {
  skerja: {
    name: 'Skerjafjörður & Fossvogur',
    short: 'Skerjafjörður',
    bbox: { s: 64.09, n: 64.15, w: -22.08, e: -21.86 },
    spot: { lat: 64.121, lon: -21.985 },
    coast: 'reykjavik',
    // the tidal stream: in on the flood, out on the ebb; its strength at mean springs
    tide: { station: 'reykjavik', flood: 100, ebb: 280, springKn: 1.0 },
    channels: [
      // Fossvogsdalur opens into Fossvogur and on into Skerjafjörður
      { name: 'Fossvogur', pts: [[64.107, -21.8], [64.112, -21.86], [64.117, -21.905], [64.12, -21.945]], width: 0.3, steer: 0.65, accel: 0.2 },
    ],
    hills: [
      { name: 'Öskjuhlíð and the city', lat: 64.13, lon: -21.92, h: 120, r: 1.5 },
      { name: 'Kársnes', lat: 64.108, lon: -21.93, h: 50, r: 0.8 },
      { name: 'Helgafell and the Reykjanes hills', lat: 64.02, lon: -21.86, h: 340, r: 3 },
      { name: 'Vífilsfell and Bláfjöll', lat: 64.03, lon: -21.6, h: 650, r: 6 },
    ],
  },
  kolla: {
    name: 'Kollafjörður & the Sundin (Faxaflói)',
    short: 'Kollafjörður',
    bbox: { s: 64.15, n: 64.24, w: -21.98, e: -21.7 },
    spot: { lat: 64.203, lon: -21.86 },
    coast: 'kollafjordur',
    tide: { station: 'reykjavik', flood: 80, ebb: 260, springKn: 0.4 },
    channels: [],
    hills: [
      { name: 'Esja (Kerhólakambur)', lat: 64.245, lon: -21.64, h: 850, r: 4 },
      { name: 'Esja (Þverfellshorn)', lat: 64.238, lon: -21.71, h: 780, r: 4 },
      { name: 'Esja, west end', lat: 64.255, lon: -21.79, h: 600, r: 3 },
      { name: 'Esja, slopes above Kollafjörður', lat: 64.233, lon: -21.765, h: 650, r: 2.5 },
      { name: 'Úlfarsfell', lat: 64.135, lon: -21.71, h: 295, r: 1.5 },
      { name: 'Viðey', lat: 64.165, lon: -21.85, h: 30, r: 0.6 },
    ],
  },
  hafnar: {
    name: 'Hafnarfjörður',
    short: 'Hafnarfjörður',
    bbox: { s: 64.05, n: 64.1, w: -22.08, e: -21.94 },
    spot: { lat: 64.074, lon: -21.997 },
    coast: 'hafnarfjordur',
    tide: { station: 'reykjavik:Hafnarfjörður', flood: 100, ebb: 280, springKn: 0.3 },
    channels: [
      // the fjord: from the inner harbour out between Hvaleyri and Álftanes
      { name: 'Hafnarfjörður', pts: [[64.064, -21.93], [64.067, -21.955], [64.071, -21.985], [64.076, -22.03], [64.08, -22.07]], width: 0.3, steer: 0.35, accel: 0.15 },
    ],
    hills: [
      { name: 'Ásfjall and the town', lat: 64.06, lon: -21.935, h: 130, r: 1.2 },
      { name: 'Helgafell', lat: 64.02, lon: -21.86, h: 340, r: 2 },
      { name: 'Álftanes and Garðabær', lat: 64.095, lon: -21.96, h: 40, r: 1.5 },
    ],
  },
  eyja: {
    name: 'Akureyri — Pollurinn & Eyjafjörður',
    short: 'Akureyri',
    bbox: { s: 65.66, n: 65.8, w: -18.2, e: -18.0 },
    spot: { lat: 65.708, lon: -18.088 },
    coast: 'eyjafjordur',
    // small tides in the north (about 1 m): only a weak stream up and down the fjord
    tide: { station: 'siglufjordur:Akureyri', flood: 170, ebb: 350, springKn: 0.15 },
    channels: [
      // the fjord, from the valley south of Akureyri out past Hjalteyri to Hrísey
      {
        name: 'Eyjafjörður',
        pts: [[65.6, -18.07], [65.68, -18.075], [65.72, -18.1], [65.76, -18.13], [65.8, -18.15], [65.85, -18.17], [65.9, -18.22], [65.96, -18.3], [66.04, -18.35]],
        width: 1.6,
        steer: 0.85,
        accel: 0.3,
      },
    ],
    hills: [
      { name: 'Hlíðarfjall', lat: 65.685, lon: -18.22, h: 1100, r: 3 },
      { name: 'Súlur', lat: 65.63, lon: -18.21, h: 1210, r: 3 },
      { name: 'Vaðlaheiði', lat: 65.7, lon: -17.97, h: 600, r: 3 },
      { name: 'Kaldbakur', lat: 65.87, lon: -17.99, h: 1170, r: 3 },
    ],
  },
};

/**
 * Typical situations in each area (true directions). `lay`: the wind to lay the
 * course to. `wind.from`/`kn`, plus the lesson wind fields (osc, trendDeg…);
 * `breeze`: a sea breeze coming in from `from`; `inshore`: strength of the
 * shore effects (0–1). The tidal stream is the area's, from the tide table at
 * the time of the race.
 */
export const LOCAL_SITUATIONS = [
  // ---------------------------------------------------------------- Skerjafjörður
  {
    id: 'skerja-austan',
    area: 'skerja',
    title: 'Austan: land wind off the city',
    intro: 'An easterly blowing off the land, over Öskjuhlíð, the city and down Fossvogsdalur. It funnels along Fossvogur and comes out into Skerjafjörður gusty and shifting, with light patches under the Kársnes and Reykjavík shores.',
    watch: 'Watch the wind arrows near Fossvogur bend along the valley. Where are the dark gusts, and where are the holes close under the land?',
    lesson: 'An offshore wind over a city is gusty and shifts a lot: keep your head out of the boat, sail the lifts and tack on the big headers. Stay off the shore that is upwind of you — the wind there is light and patchy. Where a valley like Fossvogsdalur opens onto the water, the wind blows along it and is stronger.',
    seed: 31,
    lay: 80,
    inshore: 1,
    wind: { from: 80, kn: 10, osc: { amp: 9, period: 4 } },
  },
  {
    id: 'skerja-hafgola',
    area: 'skerja',
    title: 'Hafgola: the sea breeze comes in from Faxaflói',
    intro: 'A sunny summer afternoon. It starts with a light, flukey land breeze off the city; then the sea breeze (hafgola) comes in from the west, from Faxaflói, through the mouth of Skerjafjörður, and spreads up the fjord towards Fossvogur.',
    watch: 'The white dashed line is the edge of the sea breeze. Which boats reach it first? What happens in the calm strip along it?',
    lesson: 'The sea breeze comes in from the open sea — here the mouth of the fjord, to the west. Sail towards it: the boats that get into it first are lifted and fast while the others sit in the dying land breeze. It then blows steadier than the land breeze. Check the tide too: on the flood the stream helps you up the fjord, on the ebb it is against you.',
    seed: 32,
    lay: 280,
    inshore: 0.8,
    wind: { from: 100, kn: 4, osc: { amp: 12, period: 4 } },
    breeze: { from: 285, kn: 11, startMin: 3, crossMin: 22 },
  },
  {
    id: 'skerja-sunnan',
    area: 'skerja',
    title: 'Sunnan: fresh southerly over Kársnes and Álftanes',
    intro: 'A fresh south-south-easterly ahead of a low. It comes over the Reykjanes hills and then over Kársnes and Álftanes, so close to the south shore it is light and gusty, and out in the fjord it is strong. The tidal stream runs in or out of the fjord, as the tide table says for the time of the race.',
    watch: 'Compare the boats that stay close under the south shore with the ones that sail out into the fjord. Watch the stream on the left side of the course.',
    lesson: 'In a fresh wind off the land, the wind is lighter but shiftier close under the shore and steadier and stronger further out. The stream is strongest in the middle of the fjord and weakest near the shores — against the tide, sail where it is weak; with it, use the strong stream. It is strongest half way between high and low water and slack at the turn.',
    seed: 33,
    lay: 160,
    inshore: 0.9,
    wind: { from: 160, kn: 15, osc: { amp: 6, period: 6 } },
  },
  // ---------------------------------------------------------------- Kollafjörður
  {
    id: 'kolla-nordaustan',
    area: 'kolla',
    title: 'Norðaustan: fallvindar off Esja',
    intro: 'A north-easterly over Esja. The air spills down the mountain and hits the water in violent gusts — the dark patches racing out of Kollafjörður — with lulls in between. Close under Esja the gusts are hardest; out by Viðey and the Sundin they are weaker and further apart.',
    watch: 'Watch the gusts start under Esja and race across the course. Who sails towards the mountain, and who stays out towards Viðey?',
    lesson: 'Downslope gusts (fallvindar) are strongest and most violent close under the mountain and spread out and weaken further away. Close in you gain in each gust but lose in the lulls and risk a capsize — ease the sheets before the gust hits. Out in the steadier wind you sail a cleaner race. Look upwind: the gusts are dark, ruffled patches on the water.',
    seed: 41,
    lay: 40,
    inshore: 0.4,
    wind: { from: 40, kn: 13, osc: { amp: 6, period: 5 } },
  },
  {
    id: 'kolla-hafgola',
    area: 'kolla',
    title: 'Hafgola from Faxaflói, light air under Esja',
    intro: 'A sunny day with a light northerly drainage wind coming off Esja in the morning. The sea breeze then comes in from the west-north-west, from Faxaflói, and spreads into Kollafjörður from the open side.',
    watch: 'Which side gets the sea breeze first? Look at the strip of calm along its edge.',
    lesson: 'The sea breeze always comes from the open sea. Here that is the west, out past Kjalarnes and Engey — head out to meet it rather than staying in the dying land wind under the mountain.',
    seed: 42,
    lay: 295,
    inshore: 0.6,
    wind: { from: 20, kn: 5, osc: { amp: 10, period: 5 } },
    breeze: { from: 295, kn: 10, startMin: 4, crossMin: 25 },
  },
  {
    id: 'kolla-sunnan',
    area: 'kolla',
    title: 'Sunnan over the city and Viðey',
    intro: 'A southerly blowing over Reykjavík, Viðey and Geldinganes. In the Sundin the islands make holes and bend the wind; further north, towards Esja, the wind is clear but meets the mountain and backs a little.',
    watch: 'Look for the light air in the lee of Viðey and Geldinganes. Which side of the course has clean wind?',
    lesson: 'Islands upwind of the course leave long wind shadows: keep out of the lee of Viðey and sail in the lanes of clear wind between the islands. The wind bends round the islands, so the shifts are tied to where you are, not just to time.',
    seed: 43,
    lay: 185,
    inshore: 0.8,
    wind: { from: 185, kn: 11, osc: { amp: 5, period: 7 }, trendDeg: -8, trendMin: 40 },
  },
  // ---------------------------------------------------------------- Hafnarfjörður
  {
    id: 'hafnar-austan',
    area: 'hafnar',
    title: 'Austan / landsunnan out of the fjord',
    intro: 'An east-south-easterly blowing out of Hafnarfjörður: over the lava and the town, down the fjord and out to sea. Inside, the fjord steers it along its length; the town and Ásfjall make it gusty with flat water.',
    watch: 'See how the wind lines up with the fjord. Where is it stronger, in the middle or close to Hvaleyri and the north shore?',
    lesson: 'A fjord steers the wind along it, so the shifts inside are smaller than outside but the pressure changes a lot from side to side: the middle of the fjord has the most wind, the shores the least. Beating back in, play the middle and tack on the gusts.',
    seed: 51,
    lay: 110,
    inshore: 1,
    wind: { from: 115, kn: 10, osc: { amp: 8, period: 4 } },
  },
  {
    id: 'hafnar-hafgola',
    area: 'hafnar',
    title: 'Hafgola up the fjord',
    intro: 'A sunny day. The light offshore morning wind dies, and the sea breeze comes in from the west-north-west, up the fjord past Álftanes, filling from the mouth.',
    watch: 'Watch the sea breeze come in from the mouth of the fjord. Who gets it first?',
    lesson: 'Get to the new wind first: in a fjord, the sea breeze comes in from the mouth. Once it is in, it is steered along the fjord and is steady — sail the long tack first and keep clear of the light air close under the shores.',
    seed: 52,
    lay: 285,
    inshore: 0.8,
    wind: { from: 110, kn: 4, osc: { amp: 12, period: 4 } },
    breeze: { from: 290, kn: 10, startMin: 3, crossMin: 18 },
  },
  {
    id: 'hafnar-nordan',
    area: 'hafnar',
    title: 'Norðan over Álftanes',
    intro: 'A fresh northerly blowing across the fjord, over Álftanes and Garðabær. The north side of the course is in the lee of the land; the south side, out towards Hvaleyri, has the full wind.',
    watch: 'Which boats go south into the stronger wind, and which stay in the lee of the north shore?',
    lesson: 'With the wind blowing across a fjord, one shore is upwind and shelters the water under it — lighter wind but flat water. More wind is usually worth more than flat water: head for the pressure on the far side, and expect the wind to bend as it crosses the fjord.',
    seed: 53,
    lay: 5,
    inshore: 0.9,
    wind: { from: 5, kn: 13, osc: { amp: 6, period: 6 } },
  },
  // ---------------------------------------------------------------- Akureyri
  {
    id: 'eyja-innlogn',
    area: 'eyja',
    title: 'Innlögn: the afternoon sea breeze up Eyjafjörður',
    intro: 'A sunny summer day in Akureyri. In the morning a light southerly drainage wind flows down the fjord. In the afternoon the sea breeze (innlögn, hafgola) comes up the fjord from the north and fills the whole Pollur — the fjord steers it right along its length.',
    watch: 'Watch the northerly come up the fjord. How much does the fjord bend the wind? Who is first into the new wind?',
    lesson: 'In a deep fjord like Eyjafjörður the wind almost always blows up or down the fjord, whatever the weather map says. The afternoon innlögn comes from the mouth of the fjord, from the north: go to meet it. Once in, it is steady — the gains are in the pressure differences across the fjord, not in big shifts.',
    seed: 61,
    lay: 355,
    inshore: 0.7,
    wind: { from: 190, kn: 4, osc: { amp: 10, period: 5 } },
    breeze: { from: 355, kn: 11, startMin: 3, crossMin: 22 },
  },
  {
    id: 'eyja-sudvestan',
    area: 'eyja',
    title: 'Suðvestan: warm gusts down off Hlíðarfjall and Súlur',
    intro: 'A warm south-westerly over the mountains. In the fjord it is turned to blow down it from the south, and it falls off Hlíðarfjall and Súlur in hard gusts onto the west side of the Pollur. The east side, towards Vaðlaheiði, has steadier wind.',
    watch: 'Watch where the gusts come down: which side of the fjord? Who sails into them and who stays on the steady side?',
    lesson: 'Downslope gusts come off the mountains on the windward side: here the west. They bring strong, shifty wind — great for speed downwind, hard work upwind. The wind in a fjord follows the fjord: the gradient wind is south-west, but on the water it blows from the south.',
    seed: 62,
    lay: 185,
    inshore: 0.8,
    wind: { from: 220, kn: 14, osc: { amp: 6, period: 5 } },
  },
  {
    id: 'eyja-nordan',
    area: 'eyja',
    title: 'Norðan: cold northerly up the fjord',
    intro: 'A fresh northerly coming in from the Arctic, straight up the fjord. The fjord channels it: strong and steady in the middle, lighter close to the shores, with little shifting.',
    watch: 'With so few shifts, what decides the race? Compare the middle and the sides.',
    lesson: 'Channelled wind in a fjord is steady in direction but not in strength: it is strongest in the middle and where the fjord narrows. With few shifts, sail the long tack first, avoid extra tacks and keep to the pressure.',
    seed: 63,
    lay: 350,
    inshore: 0.6,
    wind: { from: 345, kn: 14, osc: { amp: 3, period: 8 } },
  },
];

/** The area a point (lat, lon) is in, or null. */
export function areaAt(p) {
  for (const [id, a] of Object.entries(AREAS)) if (p.lat > a.bbox.s && p.lat < a.bbox.n && p.lon > a.bbox.w && p.lon < a.bbox.e) return id;
  return null;
}

/** Lesson-style scenarios for the simulator's list (fields as in sim.js SCENARIOS). */
export const LOCAL_SCENARIOS = LOCAL_SITUATIONS.map((s) => ({
  id: s.id,
  title: s.title,
  intro: s.intro,
  watch: s.watch,
  lesson: s.lesson,
  seed: s.seed,
  area: s.area,
  local: s,
  // placeholder wind until the course is known (relative to a course laid to `lay`)
  wind: { ...s.wind, dir: diff(s.wind.from, s.lay) },
}));

/**
 * A local situation for a course in this frame: the scenario in course terms,
 * and the area's features (channels, hills) in the course frame.
 */
export function toLocalScenario(sc, frame) {
  const s = sc.local;
  const rel = (true_) => diff(true_, frame.axis);
  const area = AREAS[s.area];
  const { from, ...wind } = s.wind;
  const out = {
    ...sc,
    wind: { ...wind, dir: rel(from) },
    // the area's tidal stream: set and strength from the tide table at the time of the race
    current: area.tide ? { tide: true, flood: rel(area.tide.flood), ebb: rel(area.tide.ebb), kn: area.tide.springKn, sideKn: 0, turnMin: null, shore: true } : null,
  };
  if (s.breeze) out.wind.breeze = { ang: rel(s.breeze.from), deg: rel(s.breeze.from), kn: s.breeze.kn, startMin: s.breeze.startMin, crossMin: s.breeze.crossMin, reach: 1.6 };
  const channels = area.channels.map((c) => ({ ...c, pts: c.pts.map(([lat, lon]) => frame.toLocal({ lat, lon })) }));
  const hills = area.hills.map((h) => ({ ...h, ...frame.toLocal({ lat: h.lat, lon: h.lon }) }));
  return { scenario: out, features: { channels, hills } };
}

/** Distance from a point to a polyline, and the polyline's direction there (angle in the frame). */
function nearestOn(pts, u, v) {
  let best = Infinity;
  let ang = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const du = b.u - a.u;
    const dv = b.v - a.v;
    const L2 = du * du + dv * dv || 1e-12;
    const t = clamp(((u - a.u) * du + (v - a.v) * dv) / L2, 0, 1);
    const d = Math.hypot(u - (a.u + t * du), v - (a.v + t * dv));
    if (d < best) [best, ang] = [d, deg(Math.atan2(dv, du))];
  }
  return { d: best, ang };
}

/**
 * Channelling: inside a fjord or valley the wind is turned to blow along it.
 * A wind along the channel speeds up; one across it is weak and fluky.
 */
export function channelWind(channels, u, v, t, dir, kn) {
  for (const c of channels) {
    const { d, ang } = nearestOn(c.pts, u, v);
    if (d >= c.width) continue;
    const w = 1 - (d / c.width) ** 2; // full effect along the middle, fading at the edges
    // the sense of the channel closest to the wind (wind comes from `dir`)
    const along = Math.abs(diff(dir, ang)) <= 90 ? ang : ang + 180;
    const cos = Math.abs(Math.cos(rad(diff(dir, along))));
    const turn = diff(along, dir) * c.steer * w;
    // a cross-channel wind is fluky: it can't decide which way to go
    const fluky = (1 - cos) * w * 18 * Math.sin(t * 1.7 + u * 23 + v * 11);
    dir += turn + fluky;
    kn *= 1 + w * (c.accel * cos - 0.45 * (1 - cos));
  }
  return { dir, kn: Math.max(0, kn) };
}

/**
 * Downslope gusts (fallvindar) off the hills upwind of the course: puffs that
 * race downwind across the race area, strong when the course is close under a
 * high hill and weaker further away, with lulls in between. Only the gusts that
 * cross the race area are made (they start at its upwind edge). `rnd` seeded.
 */
export function hillGusts(hills, { dir, kn, centre, rnd, extent }) {
  const puffs = [];
  if (kn < 8) return puffs; // a light wind just flows down the slopes
  // the way the wind blows (towards), in the frame, and across it
  const to = dir + 180;
  const tu = Math.cos(rad(to));
  const tv = Math.sin(rad(to));
  const E = extent + 0.3;
  for (const h of hills) {
    // the course must be downwind of the hill
    const du = centre.u - h.u;
    const dv = centre.v - h.v;
    const down = du * tu + dv * tv; // NM downwind of the hill
    const across = -du * tv + dv * tu; // NM to the side of the hill's lee
    const rNm = h.r / 1.852;
    const reach = (2 + (12 * h.h) / 1000) / 1.852; // gusts reach further from higher hills (NM)
    const band = rNm + 0.3 * Math.max(0, down); // the lee spreads out downwind
    if (down <= 0 || down > reach + E || Math.abs(across) > band + E) continue;
    // stronger for higher hills and stronger winds; they spread out and weaken
    // with distance from the foot of the hill (over about 1–3 km)
    const fade = (0.5 + (2.5 * h.h) / 1000) / 1.852;
    const at = (d) => clamp(h.h / 800, 0.1, 1.4) * clamp(kn / 12, 0.3, 1.5) * Math.exp(-Math.max(0, d - rNm) / fade);
    const k = at(down - E);
    if (k < 0.05) continue;
    const n = Math.round(clamp(10 + 36 * k, 6, 40));
    for (let i = 0; i < n; i++) {
      const b = (rnd() * 2 - 1) * E; // across the race area
      const side = Math.max(0, Math.abs(across + b) - band) / band; // outside the lee: weaker
      const kk = k * Math.exp(-side * side * 2);
      if (kk < 0.04) continue;
      const k0 = at(down - E) / at(down + E); // strength at the upwind edge vs the downwind edge
      const lull = rnd() < 0.3;
      puffs.push({
        src: { u: centre.u - tu * E - tv * b, v: centre.v - tv * E + tu * b },
        way: { u: tu, v: tv },
        len: 2 * E,
        s0: rnd() * 2 * E,
        speed: (kn * 1.3) / 60, // gusts move faster than the mean wind
        r: clamp(0.025 + 0.035 * kk, 0.025, 0.06) * (0.7 + 0.6 * rnd()), // radius: gusts ~70–250 m across
        kn: (lull ? -0.5 : 1.4) * kn * kk * (0.7 + 0.6 * rnd()),
        deg: (rnd() * 2 - 1) * 20 * kk,
        decay: (2 * E) / Math.log(Math.max(1.0001, k0)), // weaker as it gets further from the hill
        fan: 0,
      });
    }
  }
  return puffs;
}

// ---------------------------------------------------------------------------
// Tidal streams from the tide table
// ---------------------------------------------------------------------------

const springRates = new WeakMap();
/**
 * The tide's fastest rate of rise or fall at mean springs at a station (m/h):
 * from the larger ranges in its table (the cosine curve's steepest point).
 */
function springRateOf(station) {
  if (springRates.has(station)) return springRates.get(station);
  const ev = station.events;
  const rates = [];
  for (let i = 0; i + 1 < ev.length; i++) {
    const dt = ev[i + 1][0] - ev[i][0];
    if (dt > 0) rates.push((Math.PI * Math.abs(ev[i + 1][1] - ev[i][1])) / (2 * dt) * 60);
  }
  rates.sort((a, b) => a - b);
  const r = rates.length ? rates[Math.floor(rates.length * 0.85)] : 1; // a typical spring tide
  springRates.set(station, r);
  return r;
}

/** The tide station an area's stream follows, from buildStations() (tides.js). */
export const tideStationOf = (areaId, stations) => stations?.find((s) => s.id === AREAS[areaId]?.tide?.station) ?? null;

/**
 * For createSim's `tide`: the tide at a station at race time t (minutes after
 * `start`, minutes since the epoch, UTC): { rate m/h (+ rising), springRate };
 * null outside the table.
 */
export function stationTide(st, start) {
  if (!st || !Number.isFinite(start)) return null;
  const springRate = springRateOf(st);
  return (t) => {
    const s = tideState(st.events, start + t);
    return s ? { rate: s.rate, springRate } : null;
  };
}
/** The same for a local-waters area (its own station). */
export const tideFor = (areaId, stations, start) => stationTide(tideStationOf(areaId, stations), start);

/**
 * The tide for the panel: the station, the state at `start` and the turns
 * around it, and the stream (`springKn` at mean springs) setting to `flood` or `ebb`.
 */
export function stationSummary(st, start, { springKn, flood, ebb }) {
  const s = st && Number.isFinite(start) ? tideState(st.events, start) : null;
  if (!s) return null;
  const kn = (springKn * Math.abs(s.rate)) / springRateOf(st);
  return {
    station: st.name,
    height: s.height,
    rising: s.rising,
    prev: s.prev, // [time, height, 'H'|'L']
    next: s.next,
    upcoming: s.upcoming,
    stream: { kn, set: s.rising ? flood : ebb, flooding: s.rising },
  };
}
/** The tide for a local-waters area, for the panel. */
export const tideSummary = (areaId, stations, start) => stationSummary(tideStationOf(areaId, stations), start, AREAS[areaId].tide);
