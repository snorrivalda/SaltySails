/* global L */
// Sim tab: plays out lesson scenarios on the Race-tab course with a fleet of
// computer boats (one per strategy) and, optionally, a boat you steer yourself.
import { createSim, courseGeometry, SCENARIOS, STRATEGIES, RACE_FLEET, recoverSec, mulberry32 } from './sim.js';
import { BOAT_PRESETS } from './race.js';
import { createFlowLayer } from './flow-layer.js';
import { makeCoast, REGIONS } from './story.js';
import { AREAS, areaAt, tideStationOf, stationTide, stationSummary } from './local-waters.js';
import { buildStations, nearestStations } from './tides.js';
import { destination } from './geo.js';

// Coastlines we have (the Stories' regions), most detailed first: boats in the
// simulator tack and gybe off the shore when the course is in these waters.
// (the first whose box holds the whole race area; else the first that holds its middle)
const COAST_ORDER = ['kollafjordur', 'reykjavik', 'hafnarfjordur', 'eyjafjordur', 'breidafjordur', 'sw'];
// Skerjafjörður and Fossvogur: small, sheltered water where the shore shapes the wind
const INSHORE_STRONG = { s: 64.095, n: 64.135, w: -22.06, e: -21.88 };
const COAST_BBOX = {
  reykjavik: { s: 64.07, n: 64.22, w: -22.12, e: -21.78 },
  kollafjordur: { s: 64.12, n: 64.3, w: -22.0, e: -21.6 },
  hafnarfjordur: { s: 64.02, n: 64.12, w: -22.15, e: -21.88 },
  eyjafjordur: { s: 65.6, n: 66.1, w: -18.6, e: -17.85 },
  breidafjordur: { s: 64.95, n: 65.62, w: -23.95, e: -22 },
  sw: { s: 63.25, n: 64.3, w: -23.3, e: -19.6 },
};

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);
const clock = (min) => {
  const s = Math.round(Math.abs(min) * 60);
  return `${min < -1 / 120 ? '−' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const ARROW = '<svg viewBox="-10 -10 20 20" width="100%" height="100%"><path d="M0,-9 L6,0 L2,0 L2,9 L-2,9 L-2,0 L-6,0 Z"/></svg>';
export const HULL = '<svg viewBox="-10 -14 20 28" width="18" height="26"><path d="M0,-13 C6,-5 6,6 4,12 L-4,12 C-6,6 -6,-5 0,-13 Z" fill="var(--c)" stroke="#fff" stroke-width="2"/></svg>';
export const windColour = (kn) => (kn < 4 ? '#b8c7d6' : kn < 7 ? '#8ecae6' : kn < 10 ? '#52b788' : kn < 13 ? '#ffd166' : kn < 17 ? '#f8961e' : '#e63946');
const SPEED_COLOURS = ['#d62828', '#f77f00', '#fcbf49', '#a7c957', '#43aa8b', '#277da1'];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const NEXT_LABEL = { GATE: 'leeward gate', TOPGATE: 'windward gate', FINISH: 'finish', START: 'start line' };

export function initSim({ map, store, toast, race, stories }) {
  const $ = (id) => document.getElementById(id);
  const layer = L.layerGroup();
  let sim = null;
  let geom = null;
  let playing = false;
  let active = false;
  let lastFrame = 0;
  let lastBoard = 0;
  let view = null; // map objects for the current sim
  let simKey = '';
  // Online race (SaltySails Play): { role: 'host'|'guest', cfg, myId, send(cmd), onFrame(sim) }.
  let online = null;
  // Guest: own TACK/GO not yet seen in the host's snapshots; display offsets that
  // ease each boat from where this copy had it to where the host says it is.
  let mine = null;
  const smooth = new Map();
  let lastSmooth = 0;
  const myId = () => online?.myId ?? 'user';
  const isMe = (b) => b.id === myId();
  const courseKey = (c) => (c ? `${c.id}:${c.twd}:${JSON.stringify(c.marks)}` : '');

  // Boats hidden from the chart (they keep racing): toggled from the leaderboard.
  const hiddenBoats = new Set(store.get('simHidden', []));
  // (on press, not release: the leaderboard is redrawn a few times a second)
  const onEye = (e) => {
    const btn = e.target.closest('.sim-eye');
    if (!btn || (e.type === 'click' && e.detail !== 0)) return; // click only from the keyboard
    e.preventDefault();
    const id = btn.dataset.boat;
    if (hiddenBoats.has(id)) hiddenBoats.delete(id);
    else hiddenBoats.add(id);
    store.set('simHidden', [...hiddenBoats]);
    draw(true);
  };
  $('sim-board').addEventListener('pointerdown', onEye);
  $('sim-board').addEventListener('click', onEye);

  // ------------------------------------------------------------------ controls
  {
    const groups = [['Lessons', SCENARIOS.filter((sc) => !sc.area)], ...Object.entries(AREAS).map(([id, a]) => [`Local waters — ${a.name}`, SCENARIOS.filter((sc) => sc.area === id)])];
    for (const [label, list] of groups) {
      const g = document.createElement('optgroup');
      g.label = label;
      for (const sc of list) g.append(new Option(sc.title, sc.id));
      $('sim-scenario').append(g);
    }
  }
  $('sim-scenario').value = store.get('simScenario', 'shifty');
  for (const [k, p] of Object.entries(BOAT_PRESETS)) $('sim-boat').add(new Option(p.label, k));
  $('sim-boat').value = store.get('simBoat', 'dinghy');
  const fleetBox = $('sim-fleet');
  // Boats left out by the teacher (remembered); each lesson has its own fleet.
  let fleetOff = store.get('simFleetOff', []);
  function fillFleet(sc) {
    const ids = [...(sc.fleet ?? RACE_FLEET), 'user'];
    fleetBox.innerHTML = ids
      .map((id) => {
        const st = STRATEGIES[id];
        return `<label class="check"><input type="checkbox" value="${id}" ${fleetOff.includes(id) ? '' : 'checked'}>
         <span class="sim-dot" style="background:${st.color}">${esc(st.short)}</span> ${id === 'user' ? '<b>Sail a boat yourself</b>' : esc(st.label)}<small class="muted"> — ${esc(st.tip)}</small></label>`;
      })
      .join('');
  }
  const fleet = () => [...fleetBox.querySelectorAll('input:checked')].map((i) => i.value);
  // Current added to any lesson (or "as in the lesson").
  const cur = store.get('simCurrent', { preset: 'lesson', kn: 0.8, side: 'even' });
  $('sim-current').value = cur.preset;
  $('sim-cur-kn').value = cur.kn;
  $('sim-cur-side').value = cur.side;
  function addedCurrent() {
    const preset = $('sim-current').value;
    const kn = Math.max(0, Number($('sim-cur-kn').value) || 0);
    const side = $('sim-cur-side').value;
    $('sim-cur-kn').disabled = $('sim-cur-side').disabled = preset === 'lesson' || preset === 'none';
    if (preset === 'lesson') return null;
    // "Stronger on one side": none on the other side, double on that side (same average).
    return { preset, kn, sideKn: side === 'right' ? kn : side === 'left' ? -kn : 0 };
  }
  for (const id of ['sim-current', 'sim-cur-kn', 'sim-cur-side'])
    $(id).addEventListener('change', () => {
      store.set('simCurrent', { preset: $('sim-current').value, kn: Number($('sim-cur-kn').value) || 0.8, side: $('sim-cur-side').value });
      changed();
    });
  addedCurrent();
  $('sim-inshore').value = store.get('simInshore', 'auto');
  $('sim-inshore').addEventListener('change', () => {
    store.set('simInshore', $('sim-inshore').value);
    changed();
  });
  /**
   * How strong the inshore effects are for this course: chosen, or (Auto) strong in
   * Skerjafjörður and Fossvogur, normal on a short course or near a coast we know,
   * otherwise off.
   */
  function inshoreFor(g, coast) {
    const pick = $('sim-inshore').value;
    const leg = g.uMax - g.uMin;
    const c = g.frame.toLatLon({ u: leg / 2, v: 0 });
    const inSkerja = c.lat > INSHORE_STRONG.s && c.lat < INSHORE_STRONG.n && c.lon > INSHORE_STRONG.w && c.lon < INSHORE_STRONG.e;
    const nearLand = !!coast && coast.nearest(c).d < 0.6;
    let k;
    let why;
    if (pick !== 'auto') [k, why] = [Number(pick), ''];
    else if (inSkerja) [k, why] = [1, 'Skerjafjörður / Fossvogur'];
    else if (leg < 0.35 || nearLand) [k, why] = [0.5, leg < 0.35 ? 'a short course' : 'close to land'];
    else [k, why] = [0, 'open water'];
    const name = { 0: 'off', 0.5: 'normal', 1: 'strong' }[k] ?? `${Math.round(k * 100)}%`;
    $('sim-inshore-note').textContent =
      k > 0
        ? `Inshore effects ${name}${why ? ` (${why})` : ''}: bigger shifts and more difference across the course, small puffs and holes drifting down it${coast ? ', and the shore: much less wind in its lee (shifty and gusty too) and wind bending to cross the shoreline' : ''}. Expect bigger gaps between the boats — and the land can matter more than the lesson's own effect.`
        : `Inshore effects off${why ? ` (${why})` : ''}: the lesson's wind only.`;
    return k;
  }

  $('sim-shadow').checked = store.get('simShadow', true);
  $('sim-shadow').addEventListener('change', () => {
    store.set('simShadow', $('sim-shadow').checked);
    changed();
  });

  const customFields = {
    'sim-c-kn': ['wind', 'kn'],
    'sim-c-amp': ['wind', 'osc', 'amp'],
    'sim-c-period': ['wind', 'osc', 'period'],
    'sim-c-trend': ['wind', 'trendDeg'],
    'sim-c-side': ['wind', 'side', 'kn'],
    'sim-c-puffs': ['wind', 'puffs', 'n'],
    'sim-c-puffkn': ['wind', 'puffs', 'kn'],
    'sim-c-puffdeg': ['wind', 'puffs', 'deg'],
    'sim-c-cur': ['current', 'kn'],
    'sim-c-curside': ['current', 'sideKn'],
    'sim-c-turn': ['current', 'turnMin'],
  };
  const custom = SCENARIOS.find((s) => s.custom);
  Object.assign(custom.wind, store.get('simCustomWind', {}));
  Object.assign(custom.current, store.get('simCustomCurrent', {}));
  const getPath = (o, p) => p.reduce((a, k) => a?.[k], o);
  const setPath = (o, p, v) => {
    const last = p[p.length - 1];
    p.slice(0, -1).reduce((a, k) => a[k], o)[last] = v;
  };
  for (const [id, path] of Object.entries(customFields)) {
    const v = getPath(custom, path);
    $(id).value = v ?? '';
    $(id).addEventListener('change', () => {
      const raw = $(id).value.trim();
      setPath(custom, path, raw === '' ? (id === 'sim-c-turn' ? null : 0) : Number(raw));
      store.set('simCustomWind', custom.wind);
      store.set('simCustomCurrent', custom.current);
      changed();
    });
  }

  function describe() {
    const sc = SCENARIOS.find((s) => s.id === $('sim-scenario').value) ?? SCENARIOS[0];
    $('sim-intro').innerHTML = `${localNote(sc)}${tideBlock(sc)}<p>${esc(sc.intro)}</p><p class="sim-watch"><b>Watch for:</b> ${esc(sc.watch)}</p>`;
    $('sim-custom').hidden = !sc.custom;
    if (fleetBox.dataset.sc !== sc.id) {
      fillFleet(sc);
      fleetBox.dataset.sc = sc.id;
    }
    return sc;
  }

  // ---- local waters: the tidal stream from the tide table, at the time of the race
  let tideStations = null; // loaded once (data/tides-2026.json)
  let tideLoading = false;
  function loadTides() {
    if (tideStations || tideLoading) return;
    tideLoading = true;
    fetch(new URL('../data/tides-2026.json', import.meta.url))
      .then((r) => r.json())
      .then((j) => {
        tideStations = buildStations(j);
        if (!playing || online?.role === 'guest') reset();
      })
      .catch(() => {})
      .finally(() => (tideLoading = false));
  }
  /** The race's start time (minutes since the epoch, UTC = Icelandic time): chosen, or now. */
  function raceStart() {
    if (online?.cfg) return online.cfg.tideStart;
    const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(store.get('simTideTime', '') || '');
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000 : Math.floor(Date.now() / 60000);
  }
  const hhmm = (min) => new Date(min * 60000).toISOString().slice(11, 16);
  const forInput = (min) => new Date(min * 60000).toISOString().slice(0, 16);
  const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const compass = (d) => COMPASS[Math.round((((d % 360) + 360) % 360) / 22.5) % 16];
  /**
   * Does this race's stream follow the tide table? Local waters and the tide
   * lesson, while their own current is used (not one added on the Sail tab).
   */
  const usesTide = (sc) => (online?.cfg ? online.cfg.tideStart != null : !!(sc.local || sc.current?.tidal) && $('sim-current').value === 'lesson');
  /** The tide station for a race: the area's own, or (the lesson) the nearest to the course: { st, nm }. */
  function tideStationFor(sc) {
    if (!tideStations) return null;
    if (sc.local) return { st: tideStationOf(sc.area, tideStations), nm: 0 };
    const c = race.getCourse();
    if (!c) return null;
    const g = courseGeometry(c);
    const n = nearestStations(tideStations, g.frame.toLatLon({ u: (g.uMin + g.uMax) / 2, v: 0 }), 1)[0];
    return n ? { st: n.station, nm: n.nm } : null;
  }
  /** The tide at the start of the race, for the panel. */
  function tideLine(sc) {
    if (!tideStations) return 'Loading the tide table…';
    const start = raceStart();
    const at = tideStationFor(sc);
    if (!at) return 'Lay a course to get the tide at the nearest tide station.';
    const sense = sc.local ? AREAS[sc.area].tide : { springKn: sc.current.kn, ...sc.current.tidal };
    const t = stationSummary(at.st, start, sense);
    if (!t) return 'The tide table covers 2026 only: no tidal stream at this time.';
    const ev = ([time, h, k]) => `${k === 'H' ? 'high' : 'low'} water ${hhmm(time)} (${h.toFixed(1)} m)`;
    const where = at.nm > 1 ? ` (the nearest tide station, ${Math.round(at.nm)} NM away)` : '';
    let st;
    if (t.stream.kn < 0.05) st = 'slack water — the stream is turning';
    else if (sc.local) st = `${t.stream.flooding ? 'flooding in' : 'ebbing out'}, ${t.stream.kn.toFixed(1)} kn towards ${compass(t.stream.set)} in the open water, less by the shore`;
    else st = `${t.stream.flooding ? 'flood, running up the course — with you upwind' : 'ebb, running down the course — against you upwind'}, about ${t.stream.kn.toFixed(1)} kn (more on the right, less on the left)`;
    return `${esc(t.station)}${where} ${hhmm(start)}: ${t.rising ? 'rising' : 'falling'}, ${t.height.toFixed(1)} m — ${ev(t.prev)}, ${ev(t.next)}. Stream: ${st}.`;
  }
  /** Race time and the tide at the start (local waters and the tide lesson). */
  function tideBlock(sc) {
    if (!usesTide(sc)) return '';
    loadTides();
    const off = online ? 'disabled' : '';
    const quick = sc.local
      ? ''
      : `<span class="row sim-tide-quick"><button type="button" id="sim-tide-ebb" ${off}>Tide against you</button><button type="button" id="sim-tide-turn" ${off}>Tide turning in the race</button></span>`;
    return `<div class="sim-tide"><label>Race time <small class="muted">(Icelandic time)</small>
      <span class="row"><input type="datetime-local" id="sim-tide-when" value="${forInput(raceStart())}" ${off}><button type="button" id="sim-tide-now" ${off}>Now</button></span></label>
      ${quick}<p class="small" id="sim-tide-info">${tideLine(sc)}</p></div>`;
  }
  /**
   * Quick race times for the tide lesson, from the next turns of the tide: a strong
   * ebb (two hours after high water), or the ebb dying and the flood coming in
   * during the race (20 minutes before low water).
   */
  function quickTime(kind) {
    const sc = SCENARIOS.find((x) => x.id === $('sim-scenario').value);
    const at = sc && tideStationFor(sc);
    if (!at) return toast(tideStations ? 'Lay a course first' : 'Loading the tide table…');
    const from = Math.max(raceStart(), at.st.events[0]?.[0] ?? 0);
    const shift = kind === 'ebb' ? 120 : -20;
    const fits = ([t, , k]) => t + shift > from && k === (kind === 'ebb' ? 'H' : 'L');
    // the next one in sailing hours (08:00–21:00), else the next one at all
    const day = ([t]) => {
      const h = new Date((t + shift) * 60000).getUTCHours();
      return h >= 8 && h <= 21;
    };
    const ev = at.st.events.find((e) => fits(e) && day(e)) ?? at.st.events.find(fits);
    if (!ev) return toast('The tide table covers 2026 only');
    store.set('simTideTime', forInput(ev[0] + shift));
    changed();
  }

  /** Local waters: where it is, and a button to lay a course there for this wind. */
  function localNote(sc) {
    if (!sc.local) return '';
    const a = AREAS[sc.area];
    const c = race.getCourse();
    const g = c ? courseGeometry(c) : null;
    const here = g && areaAt(g.frame.toLatLon({ u: (g.uMin + g.uMax) / 2, v: 0 })) === sc.area;
    return `<p class="sim-local">📍 <b>${esc(a.name)}</b> — ${
      here
        ? 'your course is here: the coast, the fjords and the hills shape the wind.'
        : 'your course is somewhere else, so you only get this wind, not the place. Lay a course here to sail it with the shore, the fjords and the hills.'
    } <button type="button" class="sim-lay-local">${here ? 'Lay the course again, to this wind' : `Lay a course in ${esc(a.short)}`}</button></p>`;
  }
  $('sim-intro').addEventListener('change', (e) => {
    if (e.target.id !== 'sim-tide-when') return;
    store.set('simTideTime', e.target.value);
    changed();
  });
  $('sim-intro').addEventListener('click', (e) => {
    if (e.target.id === 'sim-tide-now') {
      store.set('simTideTime', '');
      return changed();
    }
    if (e.target.id === 'sim-tide-ebb') return quickTime('ebb');
    if (e.target.id === 'sim-tide-turn') return quickTime('turn');
    if (!e.target.closest('.sim-lay-local')) return;
    if (online) return toast('Online race on: the course is the host’s');
    const sc = SCENARIOS.find((s) => s.id === $('sim-scenario').value);
    if (!sc?.local) return;
    // the course's middle on the area's spot: the start line half a beat downwind of it
    race.createTrainingCourse(destination(AREAS[sc.area].spot, sc.local.lay + 180, 0.1), sc.local.lay);
    reset();
    fit();
    toast(`Course laid in ${AREAS[sc.area].short}, to the ${Math.round(sc.local.lay)}° wind`);
  });

  $('sim-scenario').addEventListener('change', () => {
    store.set('simScenario', $('sim-scenario').value);
    changed();
  });
  $('sim-boat').addEventListener('change', () => {
    store.set('simBoat', $('sim-boat').value);
    syncYourBoat(true);
    changed();
  });

  // Your boat's tack efficiency and spinnaker-hoist / sheet-easing time.
  const you = { tackEff: 50, gybeEff: 50, hoist: {}, ...store.get('simYou', {}) };
  function syncYourBoat(boatChanged) {
    const key = $('sim-boat').value;
    const preset = BOAT_PRESETS[key] ?? BOAT_PRESETS.dinghy;
    $('sim-hoist-label').textContent = key === '29er' ? 'Spinnaker hoist' : 'Bear away & ease sheets';
    if (boatChanged || $('sim-hoist').value === '') $('sim-hoist').value = you.hoist?.[key] ?? preset.hoistSec ?? 4;
    $('sim-eff').value = you.tackEff;
    $('sim-eff-val').textContent = effLabel(you.tackEff);
    $('sim-geff').value = you.gybeEff;
    $('sim-geff-val').textContent = effLabel(you.gybeEff);
  }
  /** "25% · ~1¼ min to get back on course and up to speed" */
  function effLabel(pct) {
    const sec = recoverSec(pct / 100);
    const when = pct > 50 ? 'quick, clean tacks' : pct === 50 ? 'normal' : sec < 90 ? `~${Math.round(sec / 5) * 5} s extra to get back on course and up to speed` : `~${(sec / 60).toFixed(1).replace(/\.0$/, '')} min extra to get back on course and up to speed`;
    return `${pct}% · ${when}`;
  }
  function yourBoat() {
    return { tackEff: you.tackEff / 100, gybeEff: you.gybeEff / 100, hoistSec: Number($('sim-hoist').value), autoLayline: !!you.autoLayline };
  }
  // Trails coloured by speed (red = slow … blue = fast), scaled to the boat type.
  let speedTrails = store.get('simSpeedTrails', true);
  $('sim-speedtrails').checked = speedTrails;
  $('sim-speedtrails').addEventListener('change', () => {
    speedTrails = $('sim-speedtrails').checked;
    store.set('simSpeedTrails', speedTrails);
    if (sim) {
      clearView();
      buildView();
      draw(true);
    }
  });
  // A countdown before the race: sail your boat into position, then GO for the line.
  $('sim-prestart').value = String(store.get('simPrestart', 2));
  $('sim-prestart').addEventListener('change', () => {
    store.set('simPrestart', Number($('sim-prestart').value));
    changed();
  });
  // How much of each boat's track to show (race minutes): the whole race gets busy.
  let trailLen = Number(store.get('simTrailLen', 2));
  $('sim-traillen').value = String(trailLen);
  if ($('sim-traillen').value !== String(trailLen)) $('sim-traillen').value = '2';
  $('sim-traillen').addEventListener('change', () => {
    trailLen = Number($('sim-traillen').value);
    store.set('simTrailLen', trailLen);
    draw(true);
  });
  /** Index of the first trail point to draw (trail points are in time order). */
  const trailStart = (tr) => {
    if (trailLen >= 1e8) return 0;
    const from = sim.t - trailLen;
    let lo = 0;
    let hi = tr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((tr[mid].t ?? -Infinity) < from) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const topSpeed = () => (BOAT_PRESETS[$('sim-boat').value] ?? BOAT_PRESETS.dinghy).reachSpeed;
  const speedBand = (kn) => clamp(Math.floor(((kn || 0) / topSpeed()) * SPEED_COLOURS.length), 0, SPEED_COLOURS.length - 1);
  function speedKey() {
    const top = topSpeed();
    $('sim-speedkey').hidden = !speedTrails;
    $('sim-speedkey').innerHTML = `<span>Trail speed</span><span>0</span>${SPEED_COLOURS.map((c) => `<i style="background:${c}"></i>`).join('')}<span>${top.toFixed(1)}+ kn</span>`;
  }

  // The computer boats' tack and gybe efficiency (all of them).
  const others = { tackEff: 50, gybeEff: 50, ...store.get('simOthers', {}) };
  const othersSettings = () => ({ tackEff: others.tackEff / 100, gybeEff: others.gybeEff / 100 });
  for (const [id, key] of [['sim-oeff', 'tackEff'], ['sim-ogeff', 'gybeEff']]) {
    $(id).value = others[key];
    $(`${id}-val`).textContent = effLabel(others[key]);
    $(id).addEventListener('input', () => {
      others[key] = Number($(id).value);
      $(`${id}-val`).textContent = effLabel(others[key]);
    });
    $(id).addEventListener('change', () => {
      store.set('simOthers', others);
      changed();
    });
  }
  $('sim-autolay').checked = !!you.autoLayline;
  $('sim-autolay').addEventListener('change', () => {
    you.autoLayline = $('sim-autolay').checked;
    store.set('simYou', you);
    changed();
  });
  $('sim-eff').addEventListener('input', () => {
    you.tackEff = Number($('sim-eff').value);
    $('sim-eff-val').textContent = effLabel(you.tackEff);
  });
  $('sim-eff').addEventListener('change', () => {
    store.set('simYou', you);
    changed();
  });
  $('sim-geff').addEventListener('input', () => {
    you.gybeEff = Number($('sim-geff').value);
    $('sim-geff-val').textContent = effLabel(you.gybeEff);
  });
  $('sim-geff').addEventListener('change', () => {
    store.set('simYou', you);
    changed();
  });
  $('sim-hoist').addEventListener('change', () => {
    you.hoist = { ...you.hoist, [$('sim-boat').value]: Number($('sim-hoist').value) };
    store.set('simYou', you);
    changed();
  });
  syncYourBoat(true);
  fleetBox.addEventListener('change', (e) => {
    const id = e.target.value;
    fleetOff = fleetOff.filter((x) => x !== id);
    if (!e.target.checked) fleetOff.push(id);
    store.set('simFleetOff', fleetOff);
    changed();
  });
  $('sim-speed').value = String(store.get('simSpeed', 10));
  $('sim-speed').addEventListener('change', () => store.set('simSpeed', Number($('sim-speed').value)));
  $('sim-play').addEventListener('click', () => {
    if (online?.role === 'guest') return toast('The host starts and pauses an online race');
    if (online?.role === 'host') {
      online.held = playing;
      online.setPaused?.(playing);
    }
    playing ? pause() : play();
  });
  $('sim-reset').addEventListener('click', () => {
    if (online) return toast('Online race: leave it on the Online tab first');
    changed();
  });
  $('sim-skip').addEventListener('click', () => {
    if (!sim || online) return;
    sim.runToEnd();
    pause();
    draw(true);
  });
  // One big button: GO before the start, then TACK / GYBE.
  const userAction = () => {
    const me = sim?.boats.find(isMe);
    if (!me) return;
    if (me.finishedAt != null) return;
    const action = me.leg === 0 && !me.go ? 'go' : 'tack';
    if (online?.role === 'host') online.send({ a: action }); // so the other phones show it at once
    if (online?.role === 'guest') {
      // the host decides; act now on this copy too, and keep it until the host's snapshots show it
      online.send({ a: action });
      mine = { action, tacks: me.tacks, until: performance.now() + 2500 };
    }
    if (action === 'go') sim.go(me.id);
    else sim.tack(me.id);
    if (!playing && !sim.done && !online) play();
  };
  $('sim-tack').addEventListener('click', userAction);
  // Downwind: steer hotter or deeper than the best angle to sail into a puff.
  let mySteer = null; // guest: what you set, kept until the host's snapshots catch up
  const steer = (dir) => {
    const me = sim?.boats.find(isMe);
    if (!me || me.finishedAt != null || me.mode !== 'down') return;
    sim.steer(me.id, (me.steer || 0) + dir * sim.STEER_STEP);
    if (online) online.send({ a: 'steer', d: me.steer });
    if (online?.role === 'guest') mySteer = { d: me.steer, until: performance.now() + 2500 };
    draw(true);
  };
  // Before the gun: turn your boat 10° at a time and sail it into position.
  let myTurn = null;
  const turn = (dir) => {
    const me = sim?.boats.find(isMe);
    if (!me || me.leg !== 0 || me.finishedAt != null || sim.t >= 0) return;
    const h = (me.preHdg ?? me.heading) + dir * 10;
    sim.preSteer(me.id, h);
    if (online) online.send({ a: 'turn', d: me.preHdg });
    if (online?.role === 'guest') myTurn = { d: me.preHdg, until: performance.now() + 2500 };
    if (!playing && !sim.done && !online) play();
    draw(true);
  };
  $('sim-turn-left').addEventListener('click', () => turn(-1));
  $('sim-turn-right').addEventListener('click', () => turn(1));
  $('sim-steer-up').addEventListener('click', () => steer(-1));
  $('sim-steer-down').addEventListener('click', () => steer(1));
  $('sim-lay').addEventListener('click', () => {
    const c = map.getCenter();
    race.createTrainingCourse({ lat: c.lat, lon: c.lng }, race.windDir?.() ?? (Number(document.getElementById('rc-twd')?.value) || 0));
    changed();
    fit();
  });
  document.addEventListener('keydown', (e) => {
    if (!active || !sim || e.target.matches('input, select, textarea')) return;
    if (e.code === 'Space' || e.key === 't') {
      e.preventDefault();
      userAction();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !$('sim-turn').hidden) {
      e.preventDefault();
      turn(e.key === 'ArrowLeft' ? -1 : 1);
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !$('sim-steer').hidden) {
      e.preventDefault();
      steer(e.key === 'ArrowUp' ? -1 : 1);
    }
  });

  // ------------------------------------------------------------------ lifecycle
  function play() {
    if (!sim) reset();
    if (!sim) return;
    if (sim.done) reset();
    playing = true;
    $('sim-play').textContent = '⏸ Pause';
    lastFrame = performance.now();
    requestAnimationFrame(frame);
  }
  function pause() {
    playing = false;
    $('sim-play').textContent = sim && sim.t > 0 && !sim.done ? '▶ Continue' : '▶ Start';
  }
  function frame(now) {
    if (!playing) return;
    const realDt = Math.min(0.25, (now - lastFrame) / 1000);
    lastFrame = now;
    sim.step(realDt * (online ? online.cfg.speed : Number($('sim-speed').value)));
    draw();
    online?.onFrame?.(sim);
    if (sim.done || (sim.boats.every((b) => b.finishedAt != null || b.strategy === 'user') && userDone())) {
      online?.onFrame?.(sim, true);
      pause();
      draw(true);
      return;
    }
    requestAnimationFrame(frame);
  }
  const userDone = () => !sim.boats.some((b) => b.strategy === 'user' && b.finishedAt == null);

  // Coastline for the course's waters (loaded once; the lesson restarts when it arrives).
  const coasts = new Map();
  let warnedShore = null;
  function coastFor(g) {
    const p = g.frame.toLatLon({ u: (g.uMin + g.uMax) / 2, v: 0 });
    const inBox = (r, m) => {
      const b = COAST_BBOX[r];
      const mLon = m / Math.cos((p.lat * Math.PI) / 180);
      return p.lat - m > b.s && p.lat + m < b.n && p.lon - mLon > b.w && p.lon + mLon < b.e;
    };
    // the race area reaches about 0.9 NM from its middle
    const region = COAST_ORDER.find((r) => inBox(r, 0.015)) ?? COAST_ORDER.find((r) => inBox(r, 0));
    if (!region) return null;
    const c = coasts.get(region);
    if (c === undefined) {
      coasts.set(region, null); // loading
      fetch(new URL(`../${REGIONS[region]}`, import.meta.url))
        .then((r) => r.json())
        .then((j) => {
          coasts.set(region, makeCoast(j));
          if (!playing || online?.role === 'guest') reset();
        })
        .catch(() => coasts.delete(region));
    }
    return c ?? null;
  }

  /** A lesson setting changed: start the lesson again (not during an online race: its settings are the host's). */
  function changed() {
    if (online) return toast('Online race on: settings apply to the next lesson');
    reset();
  }

  function reset() {
    pause();
    let sc = describe();
    // online: the host's lesson and settings, the same on every phone
    const cfg = online?.cfg;
    if (cfg?.wind) sc = { ...sc, wind: cfg.wind, current: cfg.lessonCurrent ?? sc.current };
    const pre = cfg ? cfg.prestart ?? 0 : Number($('sim-prestart').value);
    if (pre > 0) sc = { ...sc, prestartMin: pre };
    const course = race.getCourse();
    $('sim-nocourse').hidden = !!course;
    $('sim-main').hidden = !course;
    clearView();
    sim = null;
    if (!course) return;
    const f = cfg ? cfg.fleet : fleet();
    if (!f.length) {
      $('sim-board').innerHTML = '<p class="muted">Pick at least one boat below.</p>';
      return;
    }
    geom = courseGeometry(course);
    simKey = courseKey(course);
    const coast = coastFor(geom);
    const g = geom;
    const isLand = coast ? (u, v) => coast.isLand(g.frame.toLatLon({ u, v })) : null;
    // a mark laid right by the shore can't be rounded properly: say so (once per course)
    if (coast && warnedShore !== simKey) {
      const close = Object.values(course.marks).filter((m) => coast.isLand(m) || coast.nearest(m).d < 0.022);
      if (close.length) {
        warnedShore = simKey;
        toast(`Mark ${close.map((m) => m.name).join(', ')} is very close to land — boats may cut over the shore rounding it. Move the course out a little (drag ✥).`);
      }
    }
    // local waters: the tidal stream from the tide table at the race's time
    let tide = null;
    // (and the tide lesson: the nearest tide station to the course)
    if (cfg ? cfg.tideStart != null : usesTide(sc)) {
      loadTides();
      tide = stationTide(tideStationFor(sc)?.st, raceStart());
    }
    sim = cfg
      ? createSim({ scenario: sc, geom, boat: BOAT_PRESETS[cfg.boat] ?? BOAT_PRESETS.dinghy, fleet: f, shadow: cfg.shadow, current: cfg.current, others: cfg.others, isLand, inshore: cfg.inshore, tide })
      : createSim({ scenario: sc, geom, boat: BOAT_PRESETS[$('sim-boat').value] ?? BOAT_PRESETS.dinghy, fleet: f, shadow: $('sim-shadow').checked, current: addedCurrent(), you: yourBoat(), others: othersSettings(), isLand, inshore: inshoreFor(geom, coast), tide });
    if (sc.local)
      $('sim-inshore-note').textContent = `${AREAS[sc.area].short}: the shore effects are this place's own (${Math.round(sc.local.inshore * 100)}%) — the Inshore setting is for the lessons.`;
    buildView();
    flow.reset();
    draw(true);
    $('sim-play').textContent = '▶ Start';
  }

  // ------------------------------------------------------------------ map view
  const toLL = (p) => {
    const q = geom.frame.toLatLon(p);
    return [q.lat, q.lon];
  };

  // Wind and current as animated particles over the race area, with switches on the map.
  const local = (p) => geom.frame.toLocal(p);
  const flow = createFlowLayer(map, {
    isSea: (p) => {
      if (!sim || !geom) return false;
      const q = local(p);
      return q.u > geom.uMin - 0.5 && q.u < geom.uMax + 0.5 && Math.abs(q.v) < 1.8 * geom.W;
    },
    wind: (p) => {
      const q = local(p);
      const w = sim.windAt(q.u, q.v, sim.t);
      return { dir: geom.frame.axis + w.dir, kn: w.kn };
    },
    current: (p) => {
      const q = local(p);
      const c = sim.currentAt(q.u, q.v, sim.t);
      return { set: geom.frame.axis + c.set + (c.kn < 0 ? 180 : 0), kn: Math.abs(c.kn) };
    },
    hasCurrent: () => !!(sim?.scenario.current && (sim.scenario.current.kn || sim.scenario.current.sideKn)),
    labelMin: 0.1,
  });

  // ------------------------------------------------------------------ puffs
  // Each puff gets a seeded outline: a few slow ripples round its edge, stretched
  // along the wind (patches of breeze are longer than they are wide), drawn twice:
  // a large faint halo and a smaller darker core set off-centre, both blurred.
  const PUFF_PTS = 36;
  function ripples(rnd, n, amp) {
    return Array.from({ length: n }, (_, j) => ({ k: j + 2, a: amp * (0.4 + 0.6 * rnd()) / (1 + 0.35 * j), ph: rnd() * 2 * Math.PI, w: (rnd() * 2 - 1) * 0.02 }));
  }
  function puffShape(i) {
    const rnd = mulberry32(9173 * (i + 1) + 17);
    const hole = sim.puffs()[i]?.kn < 0;
    return {
      halo: { s: 1.15, along: 1.3 + 0.3 * rnd(), across: 0.85, du: 0, dv: 0, rip: ripples(rnd, 5, 0.22), turn: (rnd() * 2 - 1) * 0.35 },
      core: { s: 0.6, along: 1.2 + 0.4 * rnd(), across: 0.8, du: (rnd() * 2 - 1) * 0.25, dv: (rnd() * 2 - 1) * 0.25, rip: ripples(rnd, 4, 0.28), turn: (rnd() * 2 - 1) * 0.5 },
      haloOp: hole ? 0.22 : 0.17,
      coreOp: hole ? 0.3 : 0.26,
    };
  }
  function blob(p, sh, t) {
    const pts = [];
    const c = Math.cos(sh.turn);
    const sn = Math.sin(sh.turn);
    for (let j = 0; j < PUFF_PTS; j++) {
      const th = (j / PUFF_PTS) * 2 * Math.PI;
      let r = 1;
      for (const q of sh.rip) r += q.a * Math.sin(q.k * th + q.ph + q.w * t);
      const x = Math.cos(th) * r * sh.along; // along the wind (the course axis)
      const y = Math.sin(th) * r * sh.across;
      const R = p.r * sh.s;
      pts.push(toLL({ u: p.u + (sh.du + x * c - y * sn) * R, v: p.v + (sh.dv + x * sn + y * c) * R }));
    }
    return pts;
  }
  // soft edges: an SVG blur sized to each patch (so it looks the same at any zoom)
  function blur(poly, id) {
    const el = poly.getElement?.();
    const svg = el?.ownerSVGElement;
    if (!svg) return;
    if (!svg.querySelector('#ss-puff-halo')) {
      const NS = 'http://www.w3.org/2000/svg';
      const defs = svg.querySelector('defs') ?? svg.insertBefore(document.createElementNS(NS, 'defs'), svg.firstChild);
      for (const [fid, sd] of [['ss-puff-halo', 0.09], ['ss-puff-core', 0.07]]) {
        const f = document.createElementNS(NS, 'filter');
        f.setAttribute('id', fid);
        f.setAttribute('primitiveUnits', 'objectBoundingBox');
        for (const [k, v] of [['x', '-40%'], ['y', '-40%'], ['width', '180%'], ['height', '180%']]) f.setAttribute(k, v);
        const g = document.createElementNS(NS, 'feGaussianBlur');
        g.setAttribute('stdDeviation', String(sd));
        f.appendChild(g);
        defs.appendChild(f);
      }
    }
    el.setAttribute('filter', `url(#${id})`);
  }

  function clearView() {
    layer.clearLayers();
    view = null;
  }

  function buildView() {
    const W = geom.W;
    view = { puffs: [], boats: new Map(), front: null, shadows: new Map() };
    speedKey();
    // puffs dark (ruffled water), holes pale (glassy water): irregular soft-edged
    // patches, a faint wide halo round a darker core, slowly changing shape
    for (const [i, p] of sim.puffs().entries()) {
      const hole = p.kn < 0;
      const fill = hole ? '#e8f4ff' : '#0b3d91';
      const halo = L.polygon([[0, 0]], { stroke: false, fillColor: fill, fillOpacity: hole ? 0.22 : 0.17, interactive: false, smoothFactor: 0, className: 'sim-puff' }).addTo(layer);
      const core = L.polygon([[0, 0]], { stroke: false, fillColor: fill, fillOpacity: hole ? 0.3 : 0.24, interactive: false, smoothFactor: 0, className: 'sim-puff' }).addTo(layer);
      blur(halo, 'ss-puff-halo');
      blur(core, 'ss-puff-core');
      view.puffs.push({ halo, core, shape: puffShape(i), ref: Math.abs(p.kn) || 1 });
    }
    if (sim.scenario.wind.breeze) view.front = L.polyline([], { color: '#fff', weight: 2, dashArray: '8 6', opacity: 0.9, interactive: false }).addTo(layer);
    for (const b of sim.boats) {
      view.shadows.set(b.id, L.polygon([], { stroke: false, fillColor: '#0a1a2a', fillOpacity: 0.22, interactive: false }).addTo(layer));
      // the trail: a faint band in the boat's colour, with the speed drawn along it
      const trail = L.polyline([], speedTrails ? { color: b.color, weight: 6, opacity: 0.3, interactive: false } : { color: b.color, weight: 2, opacity: 0.75, interactive: false }).addTo(layer);
      const speed = speedTrails ? SPEED_COLOURS.map((c) => L.polyline([], { color: c, weight: 2.5, opacity: 0.95, interactive: false }).addTo(layer)) : [];
      const m = L.marker(toLL(b), {
        keyboard: false,
        zIndexOffset: isMe(b) ? 900 : b.strategy === 'user' ? 850 : 800,
        icon: L.divIcon({
          className: '',
          iconSize: [0, 0],
          html: `${online && isMe(b) ? '<div class="sim-me-ring"></div><span class="sim-me-tag">YOU</span>' : ''}<div class="sim-boat" style="--c:${esc(b.color)}">${HULL}</div><span class="sim-bl" style="background:${esc(b.color)}">${esc(b.short)}</span>`,
        }),
      })
        .bindTooltip(esc(b.label), { direction: 'top', offset: [0, -14] })
        .addTo(layer);
      view.boats.set(b.id, { m, trail, speed });
    }
  }

  function draw(force = false) {
    if (!sim || !view) return;
    const now = performance.now();
    const axis = geom.frame.axis;
    const ease = Math.exp(-Math.max(0, now - lastSmooth) / 350);
    lastSmooth = now;
    // boats every frame (hidden ones stay in the race but off the chart)
    for (const b of sim.boats) {
      const v = view.boats.get(b.id);
      const hide = hiddenBoats.has(b.id);
      const box = v.m.getElement();
      if (box) box.style.display = hide ? 'none' : '';
      if (hide) {
        if (v.n !== -1) {
          v.trail.setLatLngs([]);
          for (const l of v.speed) l.setLatLngs([]);
        }
        v.n = -1;
        continue;
      }
      const o = smooth.get(b.id);
      if (o) {
        o.du *= ease;
        o.dv *= ease;
        o.dh *= ease;
        if (Math.hypot(o.du, o.dv) < 1e-6 && Math.abs(o.dh) < 0.2) smooth.delete(b.id);
      }
      v.m.setLatLng(toLL(o ? { u: b.u + o.du, v: b.v + o.dv } : b));
      const el = box?.querySelector('.sim-boat');
      if (el) el.style.transform = `translate(-50%,-50%) rotate(${axis + b.heading + (o?.dh ?? 0)}deg)`;
      const first = trailLen > 0 ? trailStart(b.trail) : b.trail.length;
      if (force || b.trail.length !== v.n || first !== v.first) {
        v.first = first;
        const pts = trailLen > 0 ? [...b.trail.slice(first), { u: b.u, v: b.v, s: b.sog }] : [];
        v.trail.setLatLngs(pts.map(toLL));
        if (v.speed.length) {
          // one multi-line per colour band: each piece coloured by its speed
          const bands = SPEED_COLOURS.map(() => []);
          for (let i = 1; i < pts.length; i++) bands[speedBand((pts[i - 1].s + pts[i].s) / 2)].push([toLL(pts[i - 1]), toLL(pts[i])]);
          v.speed.forEach((l, k) => l.setLatLngs(bands[k]));
        }
        v.n = b.trail.length;
      }
    }
    const live = new Set();
    for (const sh of sim.shadows()) {
      if (hiddenBoats.has(sh.id)) continue;
      view.shadows.get(sh.id)?.setLatLngs(sh.pts.map(toLL));
      live.add(sh.id);
    }
    for (const [id, poly] of view.shadows) if (!live.has(id)) poly.setLatLngs([]);
    for (const [i, p] of sim.puffs().entries()) {
      const v = view.puffs[i];
      if (!v) continue;
      // a hill gust fades as it runs out across the water
      const k = Math.min(1, Math.max(0.25, Math.abs(p.kn) / v.ref));
      v.halo.setLatLngs(blob(p, v.shape.halo, sim.t)).setStyle({ fillOpacity: v.shape.haloOp * k });
      v.core.setLatLngs(blob(p, v.shape.core, sim.t)).setStyle({ fillOpacity: v.shape.coreOp * k });
    }
    if (view.front) {
      const f = sim.frontLine();
      view.front.setLatLngs(f == null ? [] : [toLL(f.a), toLL(f.b)]);
    }
    flow.changed(); // particles follow the wind and current of this moment
    if (force || now - lastBoard > 400) {
      lastBoard = now;
      board();
    }
  }

  // ------------------------------------------------------------------ panel
  const nextName = (b) => {
    if (b.ocs) return 'OCS — back!';
    const id = geom.sequence[b.leg];
    return NEXT_LABEL[id] ?? `mark ${geom.marks[id]?.name ?? id}`;
  };

  function board() {
    mapStats();
    $('sim-clock').textContent = clock(sim.t);
    const rank = sim.ranking();
    const startLesson = !!sim.scenario.prestartMin;
    const startCell = (b) => (b.wasOcs && b.startedAt == null ? 'OCS' : b.startedAt == null ? '—' : `+${clock(b.startedAt)}${b.wasOcs ? ' OCS' : ''}`);
    $('sim-board').innerHTML = `<table class="rc-tbl sim-tbl"><thead><tr><th></th><th>Boat</th><th>Next</th><th>m</th><th>kn</th>${startLesson ? '<th>Start</th>' : ''}<th>Tacks</th><th>Last move</th></tr></thead><tbody>${rank
      .map(
        (b, i) => `<tr class="${isMe(b) ? 'sim-me' : ''}${hiddenBoats.has(b.id) ? ' sim-hidden' : ''}"><td><button class="sim-eye" data-boat="${b.id}" aria-pressed="${!hiddenBoats.has(b.id)}" title="${hiddenBoats.has(b.id) ? 'Show this boat on the chart' : 'Hide this boat from the chart'}">${hiddenBoats.has(b.id) ? '◌' : '👁'}</button>${i + 1}</td><td><span class="sim-dot" style="background:${b.color}">${esc(b.short)}</span> ${esc(b.label)}${b.shadowLoss > 0.08 && b.finishedAt == null ? ' <span title="In another boat\'s wind shadow">💨</span>' : ''}${b.recovering && b.finishedAt == null ? ' <span title="Still getting back on course and up to speed after the last tack or gybe">🐢</span>' : ''}</td>
        <td>${b.finishedAt != null ? `🏁 ${clock(b.finishedAt)}` : esc(nextName(b))}</td><td>${b.finishedAt != null ? '' : Math.round(b.dist * 1852)}</td>
        <td>${b.finishedAt != null ? '' : (b.sog ?? 0).toFixed(1)}</td>${startLesson ? `<td>${startCell(b)}</td>` : ''}<td>${b.tacks}</td>
        <td class="sim-why">${b.finishedAt == null && b.why && sim.t - b.whyAt < 3 ? `tacked: ${esc(b.why)}` : ''}</td></tr>`,
      )
      .join('')}</tbody></table>`;

    const me = sim.boats.find(isMe);
    $('sim-you').hidden = !me;
    $('sim-tack').hidden = !me;
    const turning = !!me && me.leg === 0 && sim.t < 0 && me.finishedAt == null;
    $('sim-turn').hidden = !turning;
    if (turning) {
      const twa = Math.round(Math.abs(((((me.heading - me.wind.dir) % 360) + 540) % 360) - 180));
      $('sim-pre').textContent = me.preHdg == null ? (me.go ? 'going' : 'waiting') : twa < 35 ? 'head to wind' : `${twa}° to wind`;
    }
    const steering = !!me && me.mode === 'down' && me.finishedAt == null && me.leg > 0;
    $('sim-steer').hidden = !steering;
    if (steering) {
      const s = me.steer || 0;
      $('sim-twa').textContent = s ? `${Math.abs(s)}° ${s > 0 ? 'deeper' : 'hotter'}` : 'best angle';
      $('sim-twa').title = `Wind angle now ${Math.round(me.twa)}°`;
    }
    if (me && me.leg === 0 && me.finishedAt == null) {
      // Before (and just after) the gun: time and distance to the line.
      const li = sim.lineInfo(me);
      const left = -sim.t; // minutes to the gun
      $('sim-tack').textContent = me.go ? 'TACK' : 'GO!';
      $('sim-tack').disabled = me.go;
      const spare = left - li.minutes;
      $('sim-you-info').innerHTML = me.ocs
        ? '<span class="sim-header">Over the line early (OCS)! Going back to start again…</span>'
        : sim.t < 0
          ? `Gun in <b>${clock(left)}</b> · ${Math.round(Math.max(0, li.below) * 1852)} m below the line<br>
             At full speed you reach the line in <b>${clock(li.minutes)}</b><br>
             ${me.go ? 'Going!' : spare > 0.02 ? `<span class="sim-lift">Time to burn: ${clock(spare)}</span> — press GO when it reaches 0:00` : '<span class="sim-header">GO now!</span>'}<br>
             <span class="muted">↺ Left / Right ↻ (or the ← → keys) to sail into position, then GO for the line</span>`
          : me.go
            ? `Gun! ${Math.round(Math.max(0, li.below) * 1852)} m to the line`
            : '<span class="sim-header">The gun has gone — GO!</span>';
      if (me.shadowLoss > 0.08) $('sim-you-info').innerHTML += `<br><span class="sim-header">Bad air: ${Math.round(me.shadowLoss * 100)}% less wind</span>`;
    } else if (me) {
      // Downwind it is the other way round: a shift that lifts you upwind sends you away from the mark.
      const down = me.mode === 'down';
      const lift = down ? -sim.liftOf(me) : sim.liftOf(me);
      const shift =
        Math.abs(lift) < 2
          ? 'steady'
          : lift > 0
            ? `<span class="sim-lift">${down ? 'good shift' : 'lifted'} ${Math.round(lift)}°</span>`
            : `<span class="sim-header">${down ? 'bad shift' : 'headed'} ${Math.round(-lift)}° — ${down ? 'gybe' : 'tack'}?</span>`;
      $('sim-tack').textContent = me.mode === 'down' ? 'GYBE' : 'TACK';
      $('sim-tack').disabled = me.finishedAt != null || me.mode === 'reach';
      $('sim-you-info').innerHTML =
        me.finishedAt != null
          ? `Finished in <b>${clock(me.finishedAt)}</b>, place ${rank.indexOf(me) + 1} of ${rank.length}`
          : `${me.tack > 0 ? 'Port' : 'Starboard'} ${me.mode === 'up' ? 'tack' : me.mode === 'down' ? 'gybe' : 'reach'} · <b>${(me.sog ?? 0).toFixed(1)} kn</b><br>
             Wind ${Math.round(me.wind.kn)} kn${me.mode === 'reach' ? '' : `, ${shift}`}${down ? ` · wind angle ${Math.round(me.twa)}°` : ''}<br>Next: ${esc(nextName(me))}, ${Math.round(me.dist * 1852)} m
             ${me.shadowLoss > 0.08 ? `<br><span class="sim-header">Bad air: ${Math.round(me.shadowLoss * 100)}% less wind — tack for clear air?</span>` : ''}
             ${me.hint === 'layline' ? `<br><span class="sim-lift">On the layline — ${me.mode === 'down' ? 'gybe' : 'tack'} now!</span>` : me.hint === 'past' ? `<br><span class="sim-header">Past the layline — ${me.mode === 'down' ? 'gybe' : 'tack'}!</span>` : ''}`;
    }

    const finished = sim.done || (sim.boats.every((b) => b.finishedAt != null || b.strategy === 'user') && userDone());
    $('sim-debrief').hidden = !finished;
    if (finished) {
      const done = rank.filter((b) => b.finishedAt != null);
      const first = done[0];
      const last = done[done.length - 1];
      const gap = first && last && first !== last ? Math.round((last.finishedAt - first.finishedAt) * 60) : 0;
      $('sim-debrief').innerHTML = `<h3>Debrief</h3>
        ${(() => {
          if (!first) return '';
          const verb = (b, you, other) => (isMe(b) ? you : other);
          const name = (b) => `<b style="color:${b.color}">${esc(b.label)}</b>`;
          if (startLesson) {
            // Who led at the windward mark (the start), and who won the race (start + tactics).
            const atMark = sim.boats.filter((b) => b.roundings[1] != null).sort((a, b) => a.roundings[1] - b.roundings[1]);
            const m1 = atMark[0];
            return `${m1 ? `<p>${name(m1)} ${verb(m1, 'were', 'was')} first to the windward mark. ${esc(m1.tip)}</p>` : ''}
              <p>${name(first)} ${verb(first, 'won', 'won')} the race${gap ? `, ${Math.floor(gap / 60)} min ${gap % 60} s ahead of the last boat` : ''}${m1 && m1 !== first ? ' — the start gave a lead, but tactics on the course changed the order' : ''}.</p>`;
          }
          return `<p>${name(first)} won${gap ? `, ${Math.floor(gap / 60)} min ${gap % 60} s ahead of the last boat` : ''}. ${esc(first.tip)}</p>`;
        })()}
        <p>${esc(sim.scenario.lesson)}</p>${currentNote()}
        ${online ? '' : '<p class="muted small">Press Reset to sail it again — the wind does exactly the same, so you can try a different plan.</p>'}`;
    }
  }

  /** Debrief line about a current the teacher added to the lesson. */
  function currentNote() {
    const c = addedCurrent();
    if (!c || c.preset === 'none' || !c.kn) return '';
    const cb = sim.boats.find((b) => b.strategy === 'current');
    const place = cb ? sim.ranking().indexOf(cb) + 1 : 0;
    const tips = {
      foul: 'Against the current, go where it is weakest — often the shallow side — and avoid the strong stream.',
      fair: 'With the current, stay in the strongest stream for as long as you can.',
      left: 'A cross current moves the laylines: the tack that is pushed up towards the mark by the current (lee-bowing it) gains.',
      right: 'A cross current moves the laylines: the tack that is pushed up towards the mark by the current (lee-bowing it) gains.',
    };
    return `<p><b>The current:</b> ${esc(tips[c.preset])}${c.sideKn ? ' Here it was stronger on one side, so which side you chose mattered.' : ''}${place ? ` “Plays the current” came ${place}${['st', 'nd', 'rd'][place - 1] ?? 'th'}.` : ''}</p>`;
  }

  function fit() {
    const c = race.getCourse();
    if (!c) return;
    const g = courseGeometry(c);
    const pts = [
      { u: g.uMin - 0.15, v: -1.6 * g.W },
      { u: g.uMax + 0.15, v: 1.6 * g.W },
    ].map((p) => g.frame.toLatLon(p));
    map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lon])), { padding: [10, 10] });
  }

  describe();

  /**
   * The playback bar lives on the map (so it works with the panel collapsed):
   * shown only on the Sim tab, just above the panel.
   */
  function placeBar() {
    const bar = $('sim-bar');
    bar.hidden = !tabOn;
    $('sim-bar-lessons').hidden = mode !== 'lessons';
    $('sim-bar-stories').hidden = mode !== 'stories';
    if (!tabOn) return liftScale();
    const sheet = $('sheet').getBoundingClientRect();
    bar.style.bottom = `${Math.max(8, window.innerHeight - sheet.top + 8)}px`;
    liftScale();
  }
  /** Keep the map's scale bar (bottom left) clear of the playback bar. */
  function liftScale() {
    const corner = map.getContainer().querySelector('.leaflet-bottom.leaflet-left');
    if (!corner) return;
    if (!tabOn) {
      corner.style.marginBottom = '';
      return;
    }
    const bar = $('sim-bar').getBoundingClientRect();
    const box = corner.getBoundingClientRect();
    const overlap = box.bottom - bar.top;
    corner.style.marginBottom = `${Math.max(0, (parseFloat(corner.style.marginBottom) || 0) + overlap + 6)}px`;
  }
  window.addEventListener('resize', placeBar);
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(placeBar);
    ro.observe($('sheet'));
    ro.observe($('sim-bar'));
  }
  $('sheet').addEventListener('transitionend', placeBar);
  $('sheet-toggle').addEventListener('click', () => setTimeout(placeBar, 60));

  // Lessons (on the Race-tab course) or Stories (real passages on the chart).
  let tabOn = false;
  let mode = store.get('simMode', 'lessons');
  /** The course was moved or changed on the chart: restart the lesson on it (keep the view). */
  let courseTimer = null;
  function onCourseChanged(course) {
    if (!active || !course || online) return;
    clearTimeout(courseTimer);
    courseTimer = setTimeout(() => {
      if (active && courseKey(race.getCourse()) !== simKey) reset();
    }, 50);
  }

  race.onChange?.(onCourseChanged);

  // ------------------------------------------------------------------ race stats on the map
  // A compact leaderboard on the chart (works with the panel collapsed): tap the
  // heading to fold it away.
  let statsOpen = store.get('simStatsOpen', true);
  const Stats = L.Control.extend({
    options: { position: 'topright' },
    onAdd() {
      const box = L.DomUtil.create('div', 'sim-stats');
      box.innerHTML = '<button class="sim-stats-h" aria-expanded="true">Race ▾</button><div class="sim-stats-b"></div>';
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.disableScrollPropagation(box);
      box.querySelector('.sim-stats-h').addEventListener('click', () => {
        statsOpen = !statsOpen;
        store.set('simStatsOpen', statsOpen);
        mapStats();
      });
      return box;
    },
  });
  const stats = new Stats();
  function mapStats() {
    const box = stats.getContainer();
    if (!box || !sim) return;
    const h = box.querySelector('.sim-stats-h');
    const body = box.querySelector('.sim-stats-b');
    h.setAttribute('aria-expanded', String(statsOpen));
    const rank = sim.ranking();
    const leader = rank[0];
    const laps = geom.sequence.filter((id) => id !== 'START' && id !== 'FINISH').length;
    const legsDone = leader ? Math.min(leader.leg, geom.sequence.length - 1) : 0;
    h.textContent = `${statsOpen ? '▾' : '▸'} Race ${clock(sim.t)}${laps ? ` · leg ${Math.max(1, legsDone)}/${geom.sequence.length - 1}` : ''}`;
    body.hidden = !statsOpen;
    if (!statsOpen) return;
    const lead = leader ? sim.toGo(leader) : 0;
    const winner = rank.find((b) => b.finishedAt != null);
    body.innerHTML = `<table><tbody>${rank
      .filter((b) => !hiddenBoats.has(b.id))
      .map((b) => {
        const pos = rank.indexOf(b) + 1;
        let gap;
        if (b.finishedAt != null) gap = b === winner ? `🏁 ${clock(b.finishedAt)}` : `+${clock(b.finishedAt - winner.finishedAt)}`;
        else if (b === leader) gap = sim.t < 0 ? '' : 'lead';
        else gap = winner ? `${Math.round(sim.toGo(b) * 1852)} m to go` : `+${Math.round((sim.toGo(b) - lead) * 1852)} m`;
        const flags = `${b.shadowLoss > 0.08 && b.finishedAt == null ? '💨' : ''}${b.recovering && b.finishedAt == null ? '🐢' : ''}`;
        return `<tr class="${isMe(b) ? 'me' : ''}"><td>${pos}</td><td><span class="sim-dot" style="background:${b.color}">${esc(b.short)}</span></td><td class="g">${gap}</td><td>${b.finishedAt != null ? '' : `${(b.sog ?? 0).toFixed(1)}<small>kn</small>`}</td><td>${b.tacks}<small>⟲</small></td><td>${flags}</td></tr>`;
      })
      .join('')}</tbody></table>`;
  }

  function setLessons(on) {
    if (on === active) return;
    active = on;
    if (on) {
      race.setSimMode(true);
      layer.addTo(map);
      flow.add();
      stats.addTo(map);
      const course = race.getCourse();
      // Start afresh if the course was changed on the Race tab since last time.
      if (!sim || courseKey(course) !== simKey) reset();
      if (course) fit();
    } else {
      pause();
      map.removeLayer(layer);
      flow.remove();
      stats.remove();
      race.setSimMode(false);
    }
  }
  function setMode(m) {
    mode = m;
    store.set('simMode', m);
    $('sim-mode-lessons').setAttribute('aria-pressed', String(m === 'lessons'));
    $('sim-mode-stories').setAttribute('aria-pressed', String(m === 'stories'));
    $('sim-lessons').hidden = m !== 'lessons';
    $('sim-stories').hidden = m !== 'stories';
    placeBar();
    if (tabOn) {
      // switch off the old mode first so its map layers go before the new ones come
      if (m === 'lessons') stories?.setActive(false);
      else setLessons(false);
      setLessons(m === 'lessons');
      stories?.setActive(m === 'stories');
    }
  }
  $('sim-mode-lessons').addEventListener('click', () => setMode('lessons'));
  $('sim-mode-stories').addEventListener('click', () => setMode('stories'));
  setMode(mode);

  return {
    layer,
    /**
     * The lesson set up on this phone, for an online race: everything the other
     * phones need to build exactly the same race (the course comes separately).
     */
    onlineSetup() {
      const sc = describe();
      const course = race.getCourse();
      const g = course ? courseGeometry(course) : null;
      const coast = g ? coastFor(g) : null;
      return {
        scenarioId: sc.id,
        title: sc.title,
        wind: sc.custom ? JSON.parse(JSON.stringify(sc.wind)) : null,
        lessonCurrent: sc.custom ? JSON.parse(JSON.stringify(sc.current)) : null,
        boat: $('sim-boat').value,
        shadow: $('sim-shadow').checked,
        current: addedCurrent(),
        others: othersSettings(),
        inshore: g ? inshoreFor(g, coast) : 0,
        computers: fleet().filter((x) => x !== 'user'),
        prestart: Number($('sim-prestart').value),
        tideStart: usesTide(sc) ? raceStart() : null,
        coastReady: (!g || !!coast || !COAST_ORDER.some((r) => coasts.get(r) === null)) && (!usesTide(sc) || !!tideStations || (loadTides(), false)),
      };
    },
    /**
     * Start an online race on this phone: host (runs it) or guest (runs a copy and
     * follows the host's snapshots). `hold`: set it up but wait (the countdown).
     */
    startOnline(o) {
      online = o;
      mine = null;
      smooth.clear();
      $('sim-scenario').value = o.cfg.scenarioId;
      $('sim-scenario').disabled = true;
      // lesson controls that don't apply: guests can't pause or reset, nobody skips or changes speed
      document.body.classList.add('sim-online', `sim-online-${o.role}`);
      reset();
      fit();
      if (!o.hold) play();
    },
    /** Guest: take the host's latest snapshot, easing the boats there. */
    applySnapshot(snap) {
      if (!sim || online?.role !== 'guest') return;
      const was = new Map(sim.boats.map((b) => [b.id, { u: b.u, v: b.v, h: b.heading }]));
      const me = myId();
      if (mine && performance.now() > mine.until) mine = null;
      sim.applySnapshot(snap, {
        keep: (id, row) => {
          if (!mine || id !== me) return false;
          const seen = mine.action === 'go' ? row.go : row.tacks > mine.tacks;
          if (seen) mine = null;
          return !seen;
        },
      });
      if (mySteer && performance.now() > mySteer.until) mySteer = null;
      const meB = mySteer && sim.boats.find((b) => b.id === me);
      if (meB) meB.steer = mySteer.d;
      if (myTurn && performance.now() > myTurn.until) myTurn = null;
      const meT = myTurn && sim.boats.find((b) => b.id === me);
      if (meT && !meT.go) meT.preHdg = myTurn.d;
      for (const b of sim.boats) {
        const w = was.get(b.id);
        if (!w) continue;
        const o = smooth.get(b.id) ?? { du: 0, dv: 0, dh: 0 };
        const du = w.u + o.du - b.u;
        const dv = w.v + o.dv - b.v;
        // small corrections glide; big ones (a missed tack, a long gap) jump
        if (Math.hypot(du, dv) < 0.03) smooth.set(b.id, { du, dv, dh: (((w.h + o.dh - b.heading) % 360) + 540) % 360 - 180 });
        else smooth.delete(b.id);
      }
      draw();
      if (snap.done) {
        smooth.clear();
        pause();
        draw(true);
      } else if (!playing && !online.held) play();
    },
    /** A player pressed TACK/GYBE or GO (host: it counts; guest: show it on this copy). */
    command(id, a, d) {
      if (!sim || !online || (online.role === 'guest' && id === myId())) return;
      const b = sim.boats.find((x) => x.id === id);
      if (!b || b.strategy !== 'user') return;
      if (a === 'go') sim.go(id);
      else if (a === 'tack') sim.tack(id);
      else if (a === 'steer') sim.steer(id, Number(d));
      else if (a === 'turn') sim.preSteer(id, Number(d));
      else if (a === 'auto') b.autoLayline = b.go = true; // the player left: sail their boat home
    },
    /** Pause or run this phone's copy (host's pause, the countdown, the host's phone asleep). */
    pauseOnline(on) {
      if (!online) return;
      online.held = on;
      if (on) pause();
      else if (sim && !sim.done) play();
    },
    stopOnline() {
      online = null;
      mine = null;
      smooth.clear();
      document.body.classList.remove('sim-online', 'sim-online-host', 'sim-online-guest');
      $('sim-scenario').disabled = false;
      $('sim-scenario').value = store.get('simScenario', 'shifty');
      reset();
    },
    /** Fit the chart to the course. */
    fit,
    getSim: () => sim,
    isPlaying: () => playing,
    /** Called when the Sim tab is shown or hidden. */
    setActive(on) {
      tabOn = on;
      placeBar();
      setLessons(on && mode === 'lessons');
      stories?.setActive(on && mode === 'stories');
    },
    toast,
  };
}
