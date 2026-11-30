/* global L */
// Stories mode of the Sim tab: replays passage races (story.js) on the real chart
// with the wind field, the tidal race, both boats, a timeline and chapter captions.
import { makeCoast, STORIES, runStory, storyClock, thermalFactor, ROST_ZONE } from './story.js';
import { distanceNm, norm360 } from './geo.js';
import { ARROW, HULL, windColour } from './sim-ui.js';

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);
const BOUNDS = [
  [63.33, -23.25],
  [64.25, -19.95],
];
const STATE_TEXT = {
  sailing: 'sailing',
  overfalls: 'in the overfalls',
  'steep seas': 'in steep seas',
  stuck: 'stuck',
  'going backwards': 'going backwards!',
  finished: 'finished',
};
const hm = (h) => `${Math.floor(h)} h ${String(Math.round((h % 1) * 60)).padStart(2, '0')} min`;

export function initStories({ map, store, race }) {
  const $ = (id) => document.getElementById(id);
  const layer = L.layerGroup();
  let coast = null;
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
    if (!coast) {
      $('st-chapter').textContent = 'Loading the coastline…';
      const res = await fetch('data/sw-coast.json');
      coast = makeCoast(await res.json());
    }
    const story = STORIES.find((s) => s.id === $('st-story').value) ?? STORIES[0];
    if (!cache.has(story.id)) cache.set(story.id, runStory(story, coast));
    run = cache.get(story.id);
    $('st-intro').textContent = story.intro;
    $('st-time').max = String(run.frames.length - 1);
    idx = 0;
    shownChapter = -1;
    build();
    draw();
  }

  // ------------------------------------------------------------------ map objects
  function build() {
    layer.clearLayers();
    const { story } = run;
    view = { arrows: [], currents: [], cgrid: [], boats: new Map() };
    // Landmælingar's coastline, so the story reads even without the chart.
    L.polyline(coast.lines, { color: '#3d2b1f', weight: 1.5, opacity: 0.8, interactive: false }).addTo(layer);
    // Wind arrows on a grid over the sea.
    for (let lat = 63.38; lat <= 64.22; lat += 0.07)
      for (let lon = -23.15; lon <= -20.0; lon += 0.17) {
        const p = { lat, lon };
        if (coast.isLand(p)) continue;
        const m = L.marker([lat, lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="sim-wa">${ARROW}<b></b></div>` }) }).addTo(layer);
        view.arrows.push({ p, m });
        // Current arrows halfway between the wind arrows.
        const q = { lat: lat + 0.035, lon: lon + 0.085 };
        if (story.rost && !coast.isLand(q) && distanceNm(q, ROST_ZONE) > ROST_ZONE.rNm * 1.2) {
          const c = L.marker([q.lat, q.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="sim-ca st-ca">${ARROW}<b></b></div>` }) }).addTo(layer);
          view.cgrid.push({ p: q, m: c });
        }
      }
    // Tidal stream arrows in and around Reykjanesröst.
    if (story.rost) {
      for (let dlat = -0.06; dlat <= 0.061; dlat += 0.06)
        for (let dlon = -0.14; dlon <= 0.141; dlon += 0.14) {
          const p = { lat: ROST_ZONE.lat + dlat, lon: ROST_ZONE.lon + dlon };
          if (coast.isLand(p) || distanceNm(p, ROST_ZONE) > ROST_ZONE.rNm * 1.4) continue;
          const m = L.marker([p.lat, p.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="sim-ca">${ARROW}<b></b></div>` }) }).addTo(layer);
          view.currents.push({ p, m });
        }
      view.rough = L.circle([ROST_ZONE.lat, ROST_ZONE.lon], { radius: ROST_ZONE.rNm * 1852 * 0.8, color: '#e63946', weight: 1, dashArray: '4 4', fillColor: '#e63946', fillOpacity: 0, interactive: false }).addTo(layer);
      view.roughLabel = L.marker([ROST_ZONE.lat - 0.2, ROST_ZONE.lon - 0.1], { interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="st-label">Reykjanesröst</div>' }) }).addTo(layer);
    }
    if (story.thermal) view.thermalLabel = L.marker([63.69, -21.0], { interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="st-label st-thermal"></div>' }) });
    // Planned routes, tracks and boats.
    for (const b of story.boats) {
      L.polyline(b.route.map((p) => [p.lat, p.lon]), { color: b.color, weight: 1.5, opacity: 0.5, dashArray: '3 6', interactive: false }).addTo(layer);
      const trail = L.polyline([], { color: b.color, weight: 3, opacity: 0.9, interactive: false }).addTo(layer);
      const m = L.marker([b.route[0].lat, b.route[0].lon], {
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
      el.lastElementChild.textContent = c.kn >= 0.3 ? c.kn.toFixed(1) : '';
      el.lastElementChild.style.transform = `rotate(${-c.set}deg)`;
    }
    // tidal stream in the röst, and rough water
    let roughest = 0;
    let steepest = 0;
    for (const a of view.currents) {
      const c = world.currentAt(a.p, f.t);
      const el = a.m.getElement()?.firstElementChild;
      if (!el) continue;
      el.style.cssText = `display:${shown.current ? 'block' : 'none'};opacity:${c.kn < 0.3 ? 0.15 : 1};transform:translate(-50%,-50%) rotate(${c.set}deg)`;
      el.lastElementChild.textContent = c.kn.toFixed(1);
      el.lastElementChild.style.transform = `rotate(${-c.set}deg)`;
      roughest = Math.max(roughest, c.kn);
      steepest = Math.max(steepest, world.wavesAgainst(a.p, f.t));
    }
    if (view.rough) {
      view.rough.setStyle({ fillOpacity: Math.min(0.45, steepest * 0.45 + Math.max(0, roughest - 2) * 0.05) });
      view.roughLabel.getElement() &&
        (view.roughLabel.getElement().firstElementChild.textContent = `Reykjanesröst: ${roughest < 0.5 ? 'slack water' : `stream ${roughest.toFixed(1)} kn ${streamWord(world, f.t)}`}${steepest > 0.2 ? ' · steep, breaking seas (wind against tide)' : roughest > 2 ? ' · overfalls' : ''}`);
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

  const streamWord = (world, t) => (world.currentAt(ROST_ZONE, t).signed >= 0 ? 'setting north' : 'setting south');

  function remainingNm(b, fb) {
    if (fb.state === 'finished') return 0;
    let d = distanceNm(fb, b.route[fb.wp]);
    for (let i = fb.wp; i + 1 < b.route.length; i++) d += distanceNm(b.route[i], b.route[i + 1]);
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
              : `<span class="${bad ? 'sim-header' : ''}">${esc(STATE_TEXT[fb.state] ?? fb.state)}</span> · <b>${fb.sog.toFixed(1)} kn</b> towards the next mark · ${remainingNm(b, fb).toFixed(0)} NM to go<br>
                 Wind ${Math.round(norm360(fb.wind.dir))}° ${fb.wind.kn.toFixed(1)} kn${fb.current.kn > 0.2 ? ` · stream ${fb.current.kn.toFixed(1)} kn to ${Math.round(fb.current.set)}°` : ''}`
          }</div>`;
      })
      .join('');
    const ids = story.boats.map((b) => b.id);
    if (ids.every((id) => run.finish[id] != null) && f.t >= Math.max(...ids.map((id) => run.finish[id]))) {
      const gap = run.finish.you - run.finish.winner;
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
        toggles.addTo(map);
        resetToggles();
        map.fitBounds(BOUNDS);
        if (!run) load().catch((e) => ($('st-chapter').textContent = `Could not load the story: ${e.message}`));
        else draw();
      } else {
        pause();
        map.removeLayer(layer);
        toggles.remove();
        if (raceWasOn) race.layer.addTo(map);
      }
    },
  };
}
