/* global L */
// Stories mode of the Sim tab: replays passage races (story.js) on the real chart
// with the wind field, the tidal race, both boats, a timeline and chapter captions.
import { makeCoast, STORIES, runStory, storyClock, thermalFactor, REGIONS } from './story.js';
import { distanceNm, norm360, destination } from './geo.js';
import { ARROW, HULL, windColour } from './sim-ui.js';

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);
const STATE_TEXT = {
  sailing: 'sailing',
  overfalls: 'in the overfalls',
  'steep seas': 'in steep seas',
  stuck: 'stuck',
  'going backwards': 'going backwards!',
  finished: 'finished',
};
const hm = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${Math.floor(h)} h ${String(Math.round((h % 1) * 60)).padStart(2, '0')} min`);

export function initStories({ map, store, race }) {
  const $ = (id) => document.getElementById(id);
  const layer = L.layerGroup();
  let coast = null;
  const coasts = new Map(); // region -> coast
  let run = null; // runStory() result for the current story
  let view = null;
  let idx = 0; // current frame
  let playing = false;
  let active = false;
  let lastFrame = 0;
  let acc = 0;
  let shownChapter = -1;
  let raceWasOn = false;
  const cache = new Map();

  for (const s of STORIES) $('st-story').add(new Option(s.title, s.id));
  $('st-story').value = store.get('storyId', STORIES[0].id);
  $('st-speed').value = String(store.get('storySpeed', 1800));
  $('st-pause').checked = store.get('storyPause', true);

  async function load() {
    const story = STORIES.find((s) => s.id === $('st-story').value) ?? STORIES[0];
    if (!coasts.has(story.region)) {
      $('st-chapter').textContent = 'Loading the coastline…';
      const res = await fetch(REGIONS[story.region]);
      coasts.set(story.region, makeCoast(await res.json()));
    }
    coast = coasts.get(story.region);
    if (active) fit(story.bounds);
    if (!cache.has(story.id)) cache.set(story.id, runStory(story, coast));
    run = cache.get(story.id);
    $('st-intro').textContent = story.intro;
    $('st-time').max = String(run.frames.length - 1);
    idx = 0;
    shownChapter = -1;
    build();
    draw();
  }

  /** Fit the story area into the part of the map the panel doesn't cover. */
  function fit(bounds) {
    const mapBox = map.getContainer().getBoundingClientRect();
    const sheet = document.getElementById('sheet')?.getBoundingClientRect();
    const hidden = sheet ? Math.max(0, mapBox.bottom - sheet.top) : 0;
    map.fitBounds(bounds, { paddingTopLeft: [10, 10], paddingBottomRight: [10, hidden + 10] });
  }

  // ------------------------------------------------------------------ map objects
  const GRID_PX = 56; // spacing of the wind (and current) arrows on screen

  /**
   * Lay the wind arrows on an even screen grid over the visible sea, with the
   * current arrows halfway between them — the same density at every zoom.
   */
  function buildGrid() {
    if (!view?.grid) return;
    view.grid.clearLayers();
    view.arrows = [];
    view.cgrid = [];
    const size = map.getSize();
    const mapBox = map.getContainer().getBoundingClientRect();
    const sheet = document.getElementById('sheet')?.getBoundingClientRect();
    const visibleH = size.y - (sheet ? Math.max(0, mapBox.bottom - sheet.top) : 0);
    const bb = coast.bbox;
    const inData = (p) => !bb || (p.lat > bb.s && p.lat < bb.n && p.lon > bb.w && p.lon < bb.e);
    const arrow = (cls) => L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="${cls}">${ARROW}<b></b></div>` });
    const at = (x, y) => {
      const ll = map.containerPointToLatLng([x, y]);
      return { lat: ll.lat, lon: ll.lng };
    };
    for (let y = GRID_PX / 2; y < visibleH; y += GRID_PX)
      for (let x = GRID_PX / 2; x < size.x; x += GRID_PX) {
        const p = at(x, y);
        if (inData(p) && !coast.isLand(p)) view.arrows.push({ p, m: L.marker([p.lat, p.lon], { interactive: false, keyboard: false, icon: arrow('sim-wa') }).addTo(view.grid) });
        const q = at(x + GRID_PX / 2, y + GRID_PX / 2);
        if (run.story.tide && y + GRID_PX / 2 < visibleH && inData(q) && !coast.isLand(q))
          view.cgrid.push({ p: q, m: L.marker([q.lat, q.lon], { interactive: false, keyboard: false, icon: arrow('sim-ca st-ca') }).addTo(view.grid) });
      }
  }
  let gridTimer = null;
  const onMapMove = () => {
    clearTimeout(gridTimer);
    gridTimer = setTimeout(() => {
      if (!active || !run) return;
      buildGrid();
      draw();
    }, 120);
  };
  function build() {
    layer.clearLayers();
    const { story } = run;
    view = { arrows: [], currents: [], cgrid: [], boats: new Map() };
    // Landmælingar's coastline, so the story reads even without the chart.
    L.polyline(coast.lines, { color: '#3d2b1f', weight: 1.5, opacity: 0.8, interactive: false }).addTo(layer);
    // Wind and current arrows: an even grid on the screen, rebuilt on pan/zoom.
    view.grid = L.layerGroup().addTo(layer);
    buildGrid();
    // Each tidal race: a rough-water ring and a live label (sampled at a few points).
    const zones = story.tide?.zones ?? [];
    view.zones = zones.map((z) => {
      const r = z.rNm;
      const arrows = [[0, 0], ...[0, 60, 120, 180, 240, 300].map((b) => [b, r * 0.55])]
        .map(([db, dd]) => (dd ? destination(z, db, dd) : { lat: z.lat, lon: z.lon }))
        .filter((p) => !coast.isLand(p))
        .map((p) => ({ p }));
      const ring = L.circle([z.lat, z.lon], { radius: r * 1852 * 0.8, color: '#e63946', weight: 1, dashArray: '4 4', fillColor: '#e63946', fillOpacity: 0, interactive: false }).addTo(layer);
      const at = z.labelAt ?? [z.lat - r / 60, z.lon];
      const label = L.marker(at, { interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="st-label">${esc(z.name)}</div>` }) }).addTo(layer);
      return { z, arrows, ring, label };
    });
    // Place names.
    for (const l of story.labels ?? [])
      L.marker([l.lat, l.lon], { interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="st-place">${esc(l.text)}</div>` }) }).addTo(layer);
    // Sea breeze: a label (coast type) or the moving front line (front type).
    const th = story.thermal;
    if (th?.type === 'coast') view.thermalLabel = L.marker(th.labelAt, { interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="st-label st-thermal"></div>' }) });
    if (th?.type === 'front') {
      view.front = L.polyline([], { color: '#f8961e', weight: 3, dashArray: '8 6', interactive: false }).addTo(layer);
      view.frontLabel = L.marker([0, 0], { interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="st-label st-thermal">${esc(th.label ?? 'Sea breeze')}</div>` }) });
    }
    // Planned routes, tracks and boats.
    for (const b of story.boats) {
      L.polyline(run.routes[b.id].map((p) => [p.lat, p.lon]), { color: b.color, weight: 1.5, opacity: 0.5, dashArray: '3 6', interactive: false }).addTo(layer);
      const trail = L.polyline([], { color: b.color, weight: 3, opacity: 0.9, interactive: false }).addTo(layer);
      const m = L.marker([run.routes[b.id][0].lat, run.routes[b.id][0].lon], {
        keyboard: false,
        zIndexOffset: 900,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="sim-boat" style="--c:${b.color}">${HULL}</div><span class="sim-bl st-bl" style="background:${b.color}">${esc(b.id === 'you' ? 'You' : 'Winner')}</span>` }),
      })
        .bindTooltip(esc(b.name), { direction: 'top', offset: [0, -14] })
        .addTo(layer);
      view.boats.set(b.id, { m, trail, b });
    }
  }

  function draw() {
    if (!run || !view) return;
    const f = run.frames[idx];
    const { story, world } = run;
    $('st-time').value = String(idx);
    $('st-clock').textContent = storyClock(story, f.t);
    // boats and their tracks so far
    for (const fb of f.boats) {
      const v = view.boats.get(fb.id);
      v.m.setLatLng([fb.lat, fb.lon]);
      const el = v.m.getElement()?.querySelector('.sim-boat');
      if (el) el.style.transform = `translate(-50%,-50%) rotate(${fb.heading}deg)`;
      const pts = [];
      const step = Math.max(1, Math.floor(idx / 400));
      for (let i = 0; i <= idx; i += step) {
        const b = run.frames[i].boats.find((x) => x.id === fb.id);
        pts.push([b.lat, b.lon]);
      }
      pts.push([fb.lat, fb.lon]);
      v.trail.setLatLngs(pts);
    }
    // wind field: small, see-through arrows so the boats and the coast stay clear
    for (const a of view.arrows) {
      const el = a.m.getElement()?.firstElementChild;
      if (!el) continue;
      if (!shown.wind) {
        el.style.display = 'none';
        continue;
      }
      const w = world.windAt(a.p, f.t);
      const size = 8 + Math.min(8, w.kn * 0.5);
      el.style.cssText = `width:${size}px;height:${size}px;opacity:0.75;fill:${windColour(w.kn)};transform:translate(-50%,-50%) rotate(${w.dir + 180}deg)`;
    }
    // tidal streams over the whole area
    for (const a of view.cgrid) {
      const el = a.m.getElement()?.firstElementChild;
      if (!el) continue;
      if (!shown.current) {
        el.style.display = 'none';
        continue;
      }
      const c = world.currentAt(a.p, f.t);
      const size = 12 + Math.min(14, c.kn * 7);
      el.style.cssText = `display:block;width:${size}px;height:${size}px;opacity:${c.kn < 0.1 ? 0.12 : 0.95};transform:translate(-50%,-50%) rotate(${c.set}deg)`;
      el.lastElementChild.textContent = c.kn >= 0.6 ? c.kn.toFixed(1) : '';
      el.lastElementChild.style.transform = `rotate(${-c.set}deg)`;
    }
    // tidal races: arrows, rough water and a live label
    for (const zv of view.zones) {
      let roughest = 0;
      let steepest = 0;
      for (const a of zv.arrows) {
        const c = world.currentAt(a.p, f.t);
        roughest = Math.max(roughest, c.kn);
        steepest = Math.max(steepest, world.wavesAgainst(a.p, f.t));
      }
      zv.ring.setStyle({ fillOpacity: Math.min(0.45, steepest * 0.45 + Math.max(0, roughest - 2) * 0.05) });
      const el = zv.label.getElement()?.firstElementChild;
      const c0 = world.currentAt(zv.z, f.t);
      if (el)
        el.textContent = `${zv.z.name}: ${roughest < 0.3 ? 'slack water' : `stream ${roughest.toFixed(1)} kn to ${compass(c0.set)}`}${steepest > 0.2 ? ' · steep, breaking seas (wind against tide)' : zv.z.overfalls && roughest > 2 ? ' · overfalls' : ''}`;
    }
    // the sea-breeze front moving in
    if (view.front) {
      const th = story.thermal;
      const hour = story.startHour + f.t;
      const along = th.speedNmH * (hour - th.startHour);
      if (hour >= th.startHour && hour < (th.endHour ?? 99)) {
        const toward = norm360(th.dir + 180);
        const c = destination(th.origin, toward, along);
        const a = destination(c, toward + 90, 3);
        const b = destination(c, toward - 90, 3);
        view.front.setLatLngs([[a.lat, a.lon], [b.lat, b.lon]]);
        if (!map.hasLayer(view.frontLabel)) view.frontLabel.addTo(layer);
        const mid = destination(c, toward + 180, 0.15);
        view.frontLabel.setLatLng([mid.lat, mid.lon]);
      } else {
        view.front.setLatLngs([]);
        if (map.hasLayer(view.frontLabel)) layer.removeLayer(view.frontLabel);
      }
    }
    if (view.thermalLabel) {
      const th = thermalFactor(story.startHour + f.t);
      const text = th > 0.25 ? '↑ Sólfarsvindur: sea breeze blowing onshore ↑' : th < 0 ? '↓ Land breeze off the shore at night ↓' : '';
      if (text && !map.hasLayer(view.thermalLabel)) view.thermalLabel.addTo(layer);
      if (!text && map.hasLayer(view.thermalLabel)) layer.removeLayer(view.thermalLabel);
      const el = view.thermalLabel.getElement()?.firstElementChild;
      if (el) el.textContent = text;
    }
    panel(f);
  }

  const compass = (d) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(norm360(d) / 45) % 8];

  function remainingNm(b, fb) {
    if (fb.state === 'finished') return 0;
    const route = run.routes[b.id];
    let d = distanceNm(fb, route[fb.wp]);
    for (let i = fb.wp; i + 1 < route.length; i++) d += distanceNm(route[i], route[i + 1]);
    return d;
  }

  function panel(f) {
    const { story } = run;
    // chapter: the latest one that has happened
    let ci = -1;
    for (let i = 0; i < run.chapters.length; i++) if (run.chapters[i].t <= f.t + 1e-6) ci = i;
    if (ci !== shownChapter) {
      shownChapter = ci;
      const c = run.chapters[ci];
      $('st-chapter').innerHTML = c ? `<b>${esc(storyClock(story, c.t))}</b> — ${esc(c.text)}` : '';
      if (playing && ci > 0 && $('st-pause').checked) pause();
    }
    $('st-boats').innerHTML = story.boats
      .map((b) => {
        const fb = f.boats.find((x) => x.id === b.id);
        const fin = run.finish[b.id];
        const bad = fb.state === 'stuck' || fb.state === 'going backwards' || fb.state === 'steep seas';
        return `<div class="st-boat" style="border-color:${b.color}"><b style="color:${b.color}">${esc(b.name)}</b><br>
          ${
            fb.state === 'finished'
              ? `Finished ${esc(storyClock(story, fin))} — ${hm(fin)}`
              : `<span class="${bad ? 'sim-header' : ''}">${esc(STATE_TEXT[fb.state] ?? fb.state)}</span> · <b>${fb.sog.toFixed(1)} kn</b> towards the next mark · ${((r) => r.toFixed(r < 10 ? 2 : 0))(remainingNm(b, fb))} NM to go<br>
                 Wind ${Math.round(norm360(fb.wind.dir))}° ${fb.wind.kn.toFixed(1)} kn${fb.current.kn > 0.2 ? ` · stream ${fb.current.kn.toFixed(1)} kn to ${Math.round(fb.current.set)}°` : ''}`
          }</div>`;
      })
      .join('');
    const ids = story.boats.map((b) => b.id);
    if (ids.every((id) => run.finish[id] != null) && f.t >= Math.max(...ids.map((id) => run.finish[id]))) {
      const gap = run.finish.you - run.finish.winner;
      if (!(gap > 0)) return;
      $('st-boats').innerHTML += `<p class="sim-debrief">The winner finished <b>${hm(gap)}</b> ahead.</p>`;
    }
  }

  // ------------------------------------------------------------------ playback
  function play() {
    if (!run) return;
    if (idx >= run.frames.length - 1) idx = 0;
    playing = true;
    $('st-play').textContent = '⏸ Pause';
    lastFrame = performance.now();
    acc = 0;
    requestAnimationFrame(tick);
  }
  function pause() {
    playing = false;
    $('st-play').textContent = '▶ Play';
  }
  function tick(now) {
    if (!playing || !active) return;
    const realDt = Math.min(0.25, (now - lastFrame) / 1000);
    lastFrame = now;
    // story hours advanced = real seconds × speed (story seconds per real second)
    acc += (realDt * Number($('st-speed').value)) / 3600 / run.dt;
    const n = Math.floor(acc);
    if (n > 0) {
      acc -= n;
      // stop on a chapter boundary so its caption is read
      const next = Math.min(run.frames.length - 1, idx + n);
      for (let i = idx + 1; i <= next; i++) {
        idx = i;
        if ($('st-pause').checked && run.chapters.some((c) => c.t > run.frames[i - 1].t && c.t <= run.frames[i].t)) break;
      }
      draw();
    }
    if (idx >= run.frames.length - 1) pause();
    if (playing) requestAnimationFrame(tick);
  }

  $('st-play').addEventListener('click', () => (playing ? pause() : play()));
  $('st-time').addEventListener('input', () => {
    idx = Number($('st-time').value);
    draw();
  });
  $('st-story').addEventListener('change', () => {
    store.set('storyId', $('st-story').value);
    pause();
    load();
  });
  $('st-speed').addEventListener('change', () => store.set('storySpeed', Number($('st-speed').value)));
  $('st-pause').addEventListener('change', () => store.set('storyPause', $('st-pause').checked));
  // On-map switches for the wind and current overlays (both off when the stories open).
  const shown = { wind: false, current: false };
  const Toggles = L.Control.extend({
    options: { position: 'topleft' },
    onAdd() {
      const box = L.DomUtil.create('div', 'leaflet-bar st-toggles');
      for (const [key, label, title] of [
        ['wind', 'Wind', 'Show the wind on the chart'],
        ['current', 'Current', 'Show the tidal streams on the chart'],
      ]) {
        const a = L.DomUtil.create('a', 'st-toggle', box);
        a.href = '#';
        a.role = 'button';
        a.title = title;
        a.textContent = label;
        a.dataset.key = key;
        a.setAttribute('aria-pressed', 'false');
        L.DomEvent.on(a, 'click', (e) => {
          L.DomEvent.preventDefault(e);
          shown[key] = !shown[key];
          a.classList.toggle('on', shown[key]);
          a.setAttribute('aria-pressed', String(shown[key]));
          draw();
        });
      }
      L.DomEvent.disableClickPropagation(box);
      return box;
    },
  });
  const toggles = new Toggles();
  function resetToggles() {
    shown.wind = shown.current = false;
    toggles.getContainer()?.querySelectorAll('.st-toggle').forEach((a) => {
      a.classList.remove('on');
      a.setAttribute('aria-pressed', 'false');
    });
  }
  $('st-restart').addEventListener('click', () => {
    pause();
    idx = 0;
    shownChapter = -1;
    draw();
  });

  return {
    setActive(on) {
      if (on === active) return;
      active = on;
      if (on) {
        raceWasOn = map.hasLayer(race.layer);
        if (raceWasOn) map.removeLayer(race.layer);
        layer.addTo(map);
        map.on('moveend', onMapMove);
        toggles.addTo(map);
        resetToggles();
        if (run) fit(run.story.bounds);
        if (!run) load().catch((e) => ($('st-chapter').textContent = `Could not load the story: ${e.message}`));
        else draw();
      } else {
        pause();
        map.removeLayer(layer);
        map.off('moveend', onMapMove);
        toggles.remove();
        if (raceWasOn) race.layer.addTo(map);
      }
    },
  };
}
