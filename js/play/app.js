/* global L */
// SaltySails Play: the tactics game and teaching app. Lessons and stories from
// the shared simulator, a course of your own, and online races with friends.
import { addBaseLayers } from '../basemap.js';
import { distanceNm } from '../geo.js';
import { initCourse } from './course.js';
import { initSim } from '../sim-ui.js';
import { initStories } from '../story-ui.js';
import { initOnline } from './online.js';

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`ss.${key}`);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`ss.${key}`, JSON.stringify(value));
    } catch {
      /* storage full or blocked */
    }
  },
};
const $ = (id) => document.getElementById(id);

function toast(msg, ms = 3000) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

// ---------------------------------------------------------------- map
const map = L.map('map', {
  // default: Skerjafjörður / Reykjavík, where the club sails
  center: store.get('playMapCenter', [64.125, -21.97]),
  zoom: store.get('playMapZoom', 14),
  zoomControl: true,
});
const { baseLayers, overlays } = addBaseLayers(map, { store, toast });
map.on('moveend', () => {
  const c = map.getCenter();
  store.set('playMapCenter', [c.lat, c.lng]);
  store.set('playMapZoom', map.getZoom());
});

// picking a point on the chart
let pickCallback = null;
function pickPoint(cb) {
  pickCallback = cb;
  $('pick-banner').hidden = false;
}
map.on('click', (e) => {
  if (!pickCallback) return;
  const cb = pickCallback;
  pickCallback = null;
  $('pick-banner').hidden = true;
  cb({ lat: e.latlng.lat, lon: e.latlng.lng });
});
$('pick-cancel').addEventListener('click', () => {
  pickCallback = null;
  $('pick-banner').hidden = true;
});

// ---------------------------------------------------------------- modules
const course = initCourse({ map, store, toast, pickPoint });
overlays['Course'] = course.layer;
const stories = initStories({ map, store, race: course });
const sim = initSim({ map, store, toast, race: course, stories });
const online = initOnline({ map, store, toast, course, sim, selectTab: (t) => selectTab(t) });

L.control.layers(baseLayers, overlays, { position: 'topright' }).addTo(map);
L.control.scale({ imperial: false, metric: true, position: 'bottomleft' }).addTo(map);
const NmScale = L.Control.extend({
  options: { position: 'bottomleft' },
  onAdd() {
    this._el = L.DomUtil.create('div', 'leaflet-control-scale-line');
    map.on('moveend zoomend', () => this._update());
    this._update();
    return this._el;
  },
  _update() {
    const y = map.getSize().y / 2;
    const a = map.containerPointToLatLng([0, y]);
    const b = map.containerPointToLatLng([100, y]);
    const nmPer100px = distanceNm({ lat: a.lat, lon: a.lng }, { lat: b.lat, lon: b.lng });
    const nice = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200].find((n) => n >= nmPer100px * 0.6) ?? 200;
    this._el.style.width = `${Math.round((nice / nmPer100px) * 100)}px`;
    this._el.textContent = `${nice} NM`;
  },
});
new NmScale().addTo(map);

// ---------------------------------------------------------------- top bar, tabs, sheet
function updateTopHeight() {
  document.documentElement.style.setProperty('--top-h', `${$('topbar').offsetHeight}px`);
  map.invalidateSize();
}
window.addEventListener('resize', updateTopHeight);
updateTopHeight();

function setNight(on) {
  document.documentElement.dataset.night = on ? '1' : '0';
  document.querySelector('meta[name="theme-color"]').content = on ? '#000000' : '#0b2236';
  store.set('night', on);
}
$('night').addEventListener('click', () => setNight(document.documentElement.dataset.night !== '1'));
setNight(store.get('night', false));

function selectTab(name) {
  document.querySelectorAll('#tabs [role="tab"]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  document.querySelectorAll('.panel').forEach((p) => (p.hidden = p.dataset.panel !== name));
  document.body.classList.remove('sheet-collapsed');
  $('sheet-toggle').textContent = '▾';
  store.set('playTab', name);
  // the race view (lessons or an online race) stays on the chart under the Online tab too
  sim.setActive(name === 'sim' || name === 'online');
  online.setActive(name === 'online');
  setTimeout(() => map.invalidateSize(), 50);
}
document.querySelectorAll('#tabs [role="tab"]').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
$('sheet-toggle').addEventListener('click', () => {
  const collapsed = document.body.classList.toggle('sheet-collapsed');
  $('sheet-toggle').textContent = collapsed ? '▴' : '▾';
  setTimeout(() => map.invalidateSize(), 50);
});

// a room code in the address (…/play/#ABCD) opens the Online tab and joins it
const hashCode = location.hash.replace('#', '').toUpperCase();
selectTab(/^[A-Z]{4}$/.test(hashCode) ? 'online' : store.get('playTab', 'sim'));
if (/^[A-Z]{4}$/.test(hashCode)) online.joinCode(hashCode);

// offline: the shared service worker caches the app shell for both apps
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
