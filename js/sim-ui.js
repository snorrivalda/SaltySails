/* global L */
// Sim tab: plays out lesson scenarios on the Race-tab course with a fleet of
// computer boats (one per strategy) and, optionally, a boat you steer yourself.
import { createSim, courseGeometry, SCENARIOS, STRATEGIES } from './sim.js';
import { BOAT_PRESETS } from './race.js';

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);
const clock = (min) => {
  const s = Math.max(0, Math.round(min * 60));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const ARROW = '<svg viewBox="-10 -10 20 20" width="100%" height="100%"><path d="M0,-9 L6,0 L2,0 L2,9 L-2,9 L-2,0 L-6,0 Z"/></svg>';
const HULL = '<svg viewBox="-10 -14 20 28" width="18" height="26"><path d="M0,-13 C6,-5 6,6 4,12 L-4,12 C-6,6 -6,-5 0,-13 Z" fill="var(--c)" stroke="#fff" stroke-width="2"/></svg>';
const windColour = (kn) => (kn < 4 ? '#b8c7d6' : kn < 7 ? '#8ecae6' : kn < 10 ? '#52b788' : kn < 13 ? '#ffd166' : kn < 17 ? '#f8961e' : '#e63946');
const NEXT_LABEL = { GATE: 'gate', FINISH: 'finish', START: 'start' };

export function initSim({ map, store, toast, race }) {
  const $ = (id) => document.getElementById(id);
  const layer = L.layerGroup();
  let sim = null;
  let geom = null;
  let playing = false;
  let active = false;
  let lastFrame = 0;
  let lastWind = 0;
  let lastBoard = 0;
  let view = null; // map objects for the current sim
  let simKey = '';
  const courseKey = (c) => (c ? `${c.id}:${c.twd}:${JSON.stringify(c.marks)}` : '');

  // ------------------------------------------------------------------ controls
  for (const sc of SCENARIOS) $('sim-scenario').add(new Option(sc.title, sc.id));
  $('sim-scenario').value = store.get('simScenario', 'shifty');
  for (const [k, p] of Object.entries(BOAT_PRESETS)) $('sim-boat').add(new Option(p.label, k));
  $('sim-boat').value = store.get('simBoat', 'dinghy');
  const fleetBox = $('sim-fleet');
  const savedFleet = store.get('simFleet', ['left', 'right', 'middle', 'shifts', 'pressure', 'user']);
  fleetBox.innerHTML = Object.entries(STRATEGIES)
    .map(
      ([id, s]) =>
        `<label class="check"><input type="checkbox" value="${id}" ${savedFleet.includes(id) ? 'checked' : ''}>
         <span class="sim-dot" style="background:${s.color}">${esc(s.short)}</span> ${id === 'user' ? '<b>Sail a boat yourself</b>' : esc(s.label)}<small class="muted"> — ${esc(s.tip)}</small></label>`,
    )
    .join('');
  const fleet = () => [...fleetBox.querySelectorAll('input:checked')].map((i) => i.value);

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
      reset();
    });
  }

  function describe() {
    const sc = SCENARIOS.find((s) => s.id === $('sim-scenario').value) ?? SCENARIOS[0];
    $('sim-intro').innerHTML = `<p>${esc(sc.intro)}</p><p class="sim-watch"><b>Watch for:</b> ${esc(sc.watch)}</p>`;
    $('sim-custom').hidden = !sc.custom;
    return sc;
  }

  $('sim-scenario').addEventListener('change', () => {
    store.set('simScenario', $('sim-scenario').value);
    reset();
  });
  $('sim-boat').addEventListener('change', () => {
    store.set('simBoat', $('sim-boat').value);
    reset();
  });
  fleetBox.addEventListener('change', () => {
    store.set('simFleet', fleet());
    reset();
  });
  $('sim-speed').value = String(store.get('simSpeed', 10));
  $('sim-speed').addEventListener('change', () => store.set('simSpeed', Number($('sim-speed').value)));
  $('sim-play').addEventListener('click', () => (playing ? pause() : play()));
  $('sim-reset').addEventListener('click', () => reset());
  $('sim-skip').addEventListener('click', () => {
    if (!sim) return;
    sim.runToEnd();
    pause();
    draw(true);
  });
  $('sim-tack').addEventListener('click', () => sim?.tack('user'));
  $('sim-lay').addEventListener('click', () => {
    const c = map.getCenter();
    race.createTrainingCourse({ lat: c.lat, lon: c.lng }, Number($('rc-twd').value) || 0);
    reset();
    fit();
  });
  document.addEventListener('keydown', (e) => {
    if (!active || !sim || e.target.matches('input, select, textarea')) return;
    if (e.code === 'Space' || e.key === 't') {
      e.preventDefault();
      sim.tack('user');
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
    sim.step(realDt * Number($('sim-speed').value));
    draw();
    if (sim.done || (sim.boats.every((b) => b.finishedAt != null || b.strategy === 'user') && userDone())) {
      pause();
      draw(true);
      return;
    }
    requestAnimationFrame(frame);
  }
  const userDone = () => !sim.boats.some((b) => b.strategy === 'user' && b.finishedAt == null);

  function reset() {
    pause();
    const sc = describe();
    const course = race.getCourse();
    $('sim-nocourse').hidden = !!course;
    $('sim-main').hidden = !course;
    clearView();
    sim = null;
    if (!course) return;
    const f = fleet();
    if (!f.length) {
      $('sim-board').innerHTML = '<p class="muted">Pick at least one boat below.</p>';
      return;
    }
    geom = courseGeometry(course);
    simKey = courseKey(course);
    sim = createSim({ scenario: sc, geom, boat: BOAT_PRESETS[$('sim-boat').value] ?? BOAT_PRESETS.dinghy, fleet: f });
    buildView();
    draw(true);
    $('sim-play').textContent = '▶ Start';
  }

  // ------------------------------------------------------------------ map view
  const toLL = (p) => {
    const q = geom.frame.toLatLon(p);
    return [q.lat, q.lon];
  };

  function clearView() {
    layer.clearLayers();
    view = null;
  }

  function buildView() {
    const W = geom.W;
    view = { arrows: [], currents: [], puffs: [], boats: new Map(), front: null };
    // wind grid
    const cols = 7;
    const rows = 8;
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < cols; j++) {
        const p = { u: geom.uMin - 0.2 + ((geom.uMax - geom.uMin + 0.4) * (i + 0.5)) / rows, v: -1.6 * W + (3.2 * W * (j + 0.5)) / cols };
        const m = L.marker(toLL(p), { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="sim-wa">${ARROW}<b></b></div>` }) }).addTo(layer);
        view.arrows.push({ p, m });
      }
    // current arrows
    if (sim.scenario.current && (sim.scenario.current.kn || sim.scenario.current.sideKn)) {
      // in the gaps between the wind arrows
      const span = geom.uMax - geom.uMin + 0.4;
      for (const i of [2, 4, 6])
        for (const j of [1, 3, 4, 6]) {
          const p = { u: geom.uMin - 0.2 + (span * i) / rows, v: -1.6 * W + (3.2 * W * j) / cols };
          const m = L.marker(toLL(p), { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="sim-ca">${ARROW}<b></b></div>` }) }).addTo(layer);
          view.currents.push({ p, m });
        }
    }
    for (let i = 0; i < sim.puffs().length; i++)
      view.puffs.push(L.circle([0, 0], { radius: 10, stroke: false, fillColor: '#0b3d91', fillOpacity: 0.28, interactive: false }).addTo(layer));
    if (sim.scenario.wind.breeze) view.front = L.polyline([], { color: '#fff', weight: 2, dashArray: '8 6', opacity: 0.9, interactive: false }).addTo(layer);
    for (const b of sim.boats) {
      const trail = L.polyline([], { color: b.color, weight: 2, opacity: 0.75, interactive: false }).addTo(layer);
      const m = L.marker(toLL(b), {
        keyboard: false,
        zIndexOffset: b.strategy === 'user' ? 900 : 800,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="sim-boat" style="--c:${b.color}">${HULL}</div><span class="sim-bl" style="background:${b.color}">${esc(b.short)}</span>` }),
      })
        .bindTooltip(esc(b.label), { direction: 'top', offset: [0, -14] })
        .addTo(layer);
      view.boats.set(b.id, { m, trail });
    }
  }

  function draw(force = false) {
    if (!sim || !view) return;
    const now = performance.now();
    const axis = geom.frame.axis;
    // boats every frame
    for (const b of sim.boats) {
      const v = view.boats.get(b.id);
      v.m.setLatLng(toLL(b));
      const el = v.m.getElement()?.querySelector('.sim-boat');
      if (el) el.style.transform = `translate(-50%,-50%) rotate(${axis + b.heading}deg)`;
      if (force || b.trail.length !== v.n) {
        v.trail.setLatLngs([...b.trail, b].map(toLL));
        v.n = b.trail.length;
      }
    }
    for (const [i, p] of sim.puffs().entries()) {
      view.puffs[i].setLatLng(toLL(p));
      view.puffs[i].setRadius(p.r * 1852);
    }
    if (view.front) {
      const f = sim.front();
      view.front.setLatLngs(f == null ? [] : [toLL({ u: geom.uMin - 0.5, v: f }), toLL({ u: geom.uMax + 0.5, v: f })]);
    }
    if (force || now - lastWind > 250) {
      lastWind = now;
      for (const a of view.arrows) {
        const w = sim.windAt(a.p.u, a.p.v, sim.t);
        const el = a.m.getElement()?.firstElementChild;
        if (!el) continue;
        const size = 16 + Math.min(20, w.kn * 1.1);
        el.style.cssText = `width:${size}px;height:${size}px;fill:${windColour(w.kn)};transform:translate(-50%,-50%) rotate(${axis + w.dir + 180}deg)`;
        el.lastElementChild.textContent = Math.round(w.kn);
        el.lastElementChild.style.transform = `rotate(${-(axis + w.dir + 180)}deg)`;
      }
      for (const a of view.currents) {
        const c = sim.currentAt(a.p.u, a.p.v, sim.t);
        const el = a.m.getElement()?.firstElementChild;
        if (!el) continue;
        const dirAbs = axis + c.set + (c.kn < 0 ? 180 : 0);
        el.style.cssText = `opacity:${Math.abs(c.kn) < 0.05 ? 0.15 : 1};transform:translate(-50%,-50%) rotate(${dirAbs}deg)`;
        el.lastElementChild.textContent = Math.abs(c.kn).toFixed(1);
        el.lastElementChild.style.transform = `rotate(${-dirAbs}deg)`;
      }
    }
    if (force || now - lastBoard > 400) {
      lastBoard = now;
      board();
    }
  }

  // ------------------------------------------------------------------ panel
  const nextName = (b) => {
    const id = geom.sequence[b.leg];
    return NEXT_LABEL[id] ?? `mark ${geom.marks[id]?.name ?? id}`;
  };

  function board() {
    $('sim-clock').textContent = clock(sim.t);
    const rank = sim.ranking();
    $('sim-board').innerHTML = `<table class="rc-tbl sim-tbl"><thead><tr><th></th><th>Boat</th><th>Next</th><th>m</th><th>kn</th><th>Tacks</th></tr></thead><tbody>${rank
      .map(
        (b, i) => `<tr${b.strategy === 'user' ? ' class="sim-me"' : ''}><td>${i + 1}</td><td><span class="sim-dot" style="background:${b.color}">${esc(b.short)}</span> ${esc(b.label)}</td>
        <td>${b.finishedAt != null ? `🏁 ${clock(b.finishedAt)}` : esc(nextName(b))}</td><td>${b.finishedAt != null ? '' : Math.round(b.dist * 1852)}</td>
        <td>${b.finishedAt != null ? '' : (b.sog ?? 0).toFixed(1)}</td><td>${b.tacks}</td></tr>`,
      )
      .join('')}</tbody></table>`;

    const me = sim.boats.find((b) => b.strategy === 'user');
    $('sim-you').hidden = !me;
    if (me) {
      const lift = sim.liftOf(me);
      const shift = Math.abs(lift) < 2 ? 'steady' : lift > 0 ? `<span class="sim-lift">lifted ${Math.round(lift)}°</span>` : `<span class="sim-header">headed ${Math.round(-lift)}° — tack?</span>`;
      $('sim-tack').textContent = me.mode === 'down' ? 'GYBE' : 'TACK';
      $('sim-tack').disabled = me.finishedAt != null || me.mode === 'reach';
      $('sim-you-info').innerHTML =
        me.finishedAt != null
          ? `Finished in <b>${clock(me.finishedAt)}</b>, place ${rank.indexOf(me) + 1} of ${rank.length}`
          : `${me.tack > 0 ? 'Port' : 'Starboard'} ${me.mode === 'up' ? 'tack' : me.mode === 'down' ? 'gybe' : 'reach'} · <b>${(me.sog ?? 0).toFixed(1)} kn</b><br>
             Wind ${Math.round(me.wind.kn)} kn, ${me.mode === 'reach' ? '' : shift}<br>Next: ${esc(nextName(me))}, ${Math.round(me.dist * 1852)} m`;
    }

    const finished = sim.done || (sim.boats.every((b) => b.finishedAt != null || b.strategy === 'user') && userDone());
    $('sim-debrief').hidden = !finished;
    if (finished) {
      const done = rank.filter((b) => b.finishedAt != null);
      const first = done[0];
      const last = done[done.length - 1];
      const gap = first && last && first !== last ? Math.round((last.finishedAt - first.finishedAt) * 60) : 0;
      $('sim-debrief').innerHTML = `<h3>Debrief</h3>
        ${first ? `<p><b style="color:${first.color}">${esc(first.label)}</b> won${gap ? `, ${Math.floor(gap / 60)} min ${gap % 60} s ahead of the last boat` : ''}. ${esc(first.tip)}</p>` : ''}
        <p>${esc(sim.scenario.lesson)}</p>
        <p class="muted small">Press Reset to sail it again — the wind does exactly the same, so you can try a different plan.</p>`;
    }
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

  return {
    layer,
    /** Called when the Sim tab is shown or hidden. */
    setActive(on) {
      if (on === active) return;
      active = on;
      if (on) {
        race.setSimMode(true);
        layer.addTo(map);
        const course = race.getCourse();
        // Start afresh if the course was changed on the Race tab since last time.
        if (!sim || courseKey(course) !== simKey) reset();
        if (course) fit();
      } else {
        pause();
        map.removeLayer(layer);
        race.setSimMode(false);
      }
    },
    toast,
  };
}
