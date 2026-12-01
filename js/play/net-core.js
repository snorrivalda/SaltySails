// The parts of online races that don't need a browser or a network: names,
// room codes, who sails, checking what other phones send, the results table.
// Everything that arrives over the network comes from strangers: it is cleaned
// here before it is used or shown.

export const MAX_PLAYERS = 12;
export const COLOURS = ['#ff006e', '#3a86ff', '#ffbe0b', '#8338ec', '#06d6a0', '#fb5607', '#00b4d8', '#e63946', '#2a9d8f', '#f4a261', '#9b5de5', '#43aa8b'];
export const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O (they look like 1 and 0)
export const CODE_RE = /^[A-HJ-NP-Z]{4}$/;

export const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);

/** A name as shown to others: one line, no control characters, at most 16 characters. */
export function cleanName(s) {
  return Array.from(
    String(s ?? '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, 16)
    .join('');
}

/** The letter on a player's boat: the first letter of the name, upper case. */
export const initial = (name) => (Array.from(cleanName(name))[0] || '?').toUpperCase();

/** A room code that isn't one of `taken`. */
export function newCode(taken = [], rand = Math.random) {
  const used = new Set(taken);
  for (let i = 0; i < 1000; i++) {
    const c = Array.from({ length: 4 }, () => LETTERS[Math.floor(rand() * LETTERS.length)]).join('');
    if (!used.has(c)) return c;
  }
  throw new Error('no free room code');
}

/** "abcd", " ab cd ", "…/play/#ABCD" → "ABCD", or null if it isn't a room code. */
export function parseCode(s) {
  const m = String(s ?? '')
    .toUpperCase()
    .replace(/.*#/, '')
    .replace(/\s+/g, '');
  return CODE_RE.test(m) ? m : null;
}

const num = (x, d = 0) => (Number.isFinite(x) ? x : d);
const ID_RE = /^[\w-]{1,24}$/;

/**
 * The people in a room, from the channel's presence state ({ key: [meta, …] }),
 * in the order they came in: [{ id, name, host, autoLay, at, watch }].
 */
export function playersFrom(state) {
  return Object.entries(state ?? {})
    .filter(([id, ps]) => ID_RE.test(id) && Array.isArray(ps) && ps[0])
    .map(([id, ps]) => {
      const p = ps[0];
      return { id, name: cleanName(p.name) || 'Sailor', host: p.host === true, autoLay: p.autoLay !== false, at: num(p.at, Infinity), watch: p.watch === true };
    })
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

/** Who sails (the first MAX_PLAYERS who came in and aren't just watching) and who watches. */
export function seats(players) {
  const sail = [];
  const watch = [];
  for (const p of players) (!p.watch && sail.length < MAX_PLAYERS ? sail : watch).push(p);
  return { sail, watch };
}

/** The colour for a sailor: by their place in the room, the same on every phone. */
export const colourOf = (i) => COLOURS[i % COLOURS.length];

/**
 * The letters on the boats: each name's initial, or (when names share one) the
 * initial and a number — A, B1, B2 — so every boat can be told apart.
 */
export function boatLetters(names) {
  const first = names.map(initial);
  const seen = {};
  return first.map((c) => (first.filter((x) => x === c).length > 1 ? `${c}${(seen[c] = (seen[c] ?? 0) + 1)}` : c));
}

/** The fleet for a race: the players' boats, then the computer boats. */
export function buildFleet(players, computers = []) {
  const { sail } = seats(players);
  const letters = boatLetters(sail.map((p) => p.name));
  return [
    ...sail.map((p, i) => ({ id: p.id, strategy: 'user', label: p.name, color: colourOf(i), short: letters[i], you: { autoLayline: !!p.autoLay } })),
    ...computers,
  ];
}

/** A room as announced in the lobby, cleaned; null if it doesn't look like one. */
export function cleanRoom(r) {
  if (!r || !CODE_RE.test(r.code)) return null;
  const status = ['waiting', 'racing', 'finished'].includes(r.status) ? r.status : 'waiting';
  return {
    code: r.code,
    host: cleanName(r.host) || 'Sailor',
    title: String(r.title ?? '').slice(0, 60),
    boat: String(r.boat ?? '').slice(0, 20),
    n: Math.max(0, Math.min(99, Math.round(num(r.n)))),
    status,
    at: num(r.at),
  };
}

/** The open rooms from the lobby's presence state: waiting rooms first, newest first. */
export function roomsFrom(state) {
  const seen = new Map();
  for (const ps of Object.values(state ?? {}))
    for (const p of Array.isArray(ps) ? ps : []) {
      const r = cleanRoom(p);
      if (r && (!seen.has(r.code) || seen.get(r.code).at > r.at)) seen.set(r.code, r); // a clash: the first one counts
    }
  const rank = { waiting: 0, racing: 1, finished: 2 };
  return [...seen.values()].sort((a, b) => rank[a.status] - rank[b.status] || b.at - a.at);
}

const COLOUR_RE = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i;

/**
 * Check a race set-up from the host before using it. Returns the cleaned set-up,
 * or null if it can't be sailed. `strategies` and `boats` are the known ids.
 */
export function cleanSetup(m, { strategies, boats, scenarios }) {
  if (!m || typeof m !== 'object' || !m.cfg || !m.course || typeof m.raceId !== 'string') return null;
  const c = m.cfg;
  if (!Array.isArray(c.fleet) || !c.fleet.length || c.fleet.length > MAX_PLAYERS + 20) return null;
  const fleet = [];
  for (const e of c.fleet) {
    if (typeof e === 'string') {
      if (!strategies.includes(e) || e === 'user') return null;
      fleet.push(e);
    } else if (e && typeof e === 'object' && ID_RE.test(e.id)) {
      fleet.push({
        id: e.id,
        strategy: 'user',
        label: cleanName(e.label) || 'Sailor',
        color: COLOUR_RE.test(e.color) ? e.color : '#888888',
        short: /^[\p{L}\p{N}?]{1,3}$/u.test(e.short) ? e.short : initial(e.label),
        you: { autoLayline: !!e.you?.autoLayline },
      });
    } else return null;
  }
  if (new Set(fleet.map((e) => (typeof e === 'string' ? e : e.id))).size !== fleet.length) return null;
  const course = cleanCourse(m.course);
  if (!course) return null;
  // Plain data only (numbers, short strings): the wind and current settings.
  const data = (x) => (x == null ? null : JSON.parse(JSON.stringify(x, (k, v) => (typeof v === 'string' ? v.slice(0, 40) : v))));
  return {
    raceId: m.raceId.slice(0, 40),
    course,
    countdown: Math.max(0, Math.min(10000, num(m.countdown))),
    paused: m.paused === true,
    cfg: {
      scenarioId: scenarios.includes(c.scenarioId) ? c.scenarioId : scenarios[0],
      title: String(c.title ?? '').slice(0, 60),
      wind: data(c.wind),
      lessonCurrent: data(c.lessonCurrent),
      boat: boats.includes(c.boat) ? c.boat : boats[0],
      shadow: c.shadow !== false,
      current: data(c.current),
      others: data(c.others),
      inshore: Math.max(0, Math.min(1, num(c.inshore))),
      speed: [1, 2, 3, 5].includes(c.speed) ? c.speed : 1,
      // minutes of countdown before the gun, sailing into position (0: straight into the race)
      prestart: [0, 1, 2, 3].includes(c.prestart) ? c.prestart : 0,
      // local waters: the race's time, for the tidal stream (minutes since 1970, UTC)
      tideStart: Number.isFinite(c.tideStart) ? c.tideStart : null,
      fleet,
    },
  };
}

/** A course from another phone: marks with numeric positions and short names. */
export function cleanCourse(c) {
  if (!c || typeof c !== 'object' || !c.marks || typeof c.marks !== 'object') return null;
  let copy;
  try {
    copy = JSON.parse(JSON.stringify(c, (k, v) => (typeof v === 'string' ? v.slice(0, 40) : v)));
  } catch {
    return null;
  }
  for (const m of Object.values(copy.marks)) if (!m || !Number.isFinite(m.lat) || !Number.isFinite(m.lon)) return null;
  return copy;
}

/** The final order: [{ place, id, label, color, short, time (min) | null, gap (min) | null, player }]. */
export function resultsFrom(ranking) {
  const winner = ranking.find((b) => b.finishedAt != null);
  return ranking.map((b, i) => ({
    place: i + 1,
    id: b.id,
    label: b.label,
    color: b.color,
    short: b.short,
    time: b.finishedAt ?? null,
    gap: b.finishedAt != null && winner ? b.finishedAt - winner.finishedAt : null,
    player: b.strategy === 'user',
  }));
}

/** "1st", "2nd", "3rd", "11th", "22nd". */
export function ordinal(n) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${s}`;
}
