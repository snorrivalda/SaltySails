/* global L */
// Wind and current as animated flow particles on the chart, with stream speeds
// written on a sparse screen grid and Wind / Current switches on the map.
// Shared by the Sim tab's Lessons and Stories.
//
// The caller supplies samplers in lat/lon: wind(p) -> { dir (FROM, °T), kn } and
// current(p) -> { set (TO, °T), kn } for the moment being shown, and isSea(p) for
// where to draw. Fields are sampled on a fine screen grid (sampling per particle
// per frame would be too slow) and resampled when the moment changes (at most
// ~4 times a second), the map moves, or a switch changes.

const WIND_COLOURS = ['#b8c7d6', '#8ecae6', '#52b788', '#ffd166', '#f8961e', '#e63946'];
const windBucket = (kn) => (kn < 4 ? 0 : kn < 7 ? 1 : kn < 10 ? 2 : kn < 13 ? 3 : kn < 17 ? 4 : 5);
const CUR_COLOURS = ['rgba(29,78,216,0.45)', 'rgba(29,78,216,0.8)', 'rgba(10,40,160,1)'];
const CELL = 12; // px between field samples
const LABEL_PX = 56; // px between stream-speed labels

/** Visible height of the map: the bottom panel covers part of it. */
export function visibleMapHeight(map) {
  const size = map.getSize();
  const mapBox = map.getContainer().getBoundingClientRect();
  const sheet = document.getElementById('sheet')?.getBoundingClientRect();
  return size.y - (sheet && sheet.height ? Math.max(0, mapBox.bottom - sheet.top) : 0);
}

/**
 * Create a flow layer. `opts`: { wind(p), current(p), isSea(p), hasCurrent(),
 * labelMin (kn, default 0.6), curSpeed (px/frame per kn, default 0.8) }.
 */
export function createFlowLayer(map, opts) {
  const shown = { wind: false, current: false };
  let on = false;
  let canvas = null;
  let ctx = null;
  let raf = 0;
  let dirty = true; // the moment changed: resample
  let lastSample = 0;
  let W = 0;
  let H = 0;
  let cw = 0;
  let field = null;
  let windPs = [];
  let curPs = [];
  const labels = L.layerGroup();
  let labelPts = [];
  const labelMin = opts.labelMin ?? 0.6;
  const curSpeed = opts.curSpeed ?? 0.8;
  const hasCurrent = () => (opts.hasCurrent ? opts.hasCurrent() : true);

  const spawn = (p) => {
    p.x = Math.random() * W;
    p.y = Math.random() * H;
    p.age = Math.floor(Math.random() * 60);
    return p;
  };
  const latLon = (x, y) => {
    const ll = map.containerPointToLatLng([x, y]);
    return { lat: ll.lat, lon: ll.lng };
  };

  function size() {
    const s = map.getSize();
    W = s.x;
    H = Math.max(0, visibleMapHeight(map));
    canvas.width = W;
    canvas.height = s.y;
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    windPs = Array.from({ length: Math.min(700, Math.round((W * H) / 900)) }, () => spawn({}));
    curPs = Array.from({ length: Math.min(500, Math.round((W * H) / 1400)) }, () => spawn({}));
    // stream-speed labels on a sparse grid
    labels.clearLayers();
    labelPts = [];
    const icon = L.divIcon({ className: '', iconSize: [0, 0], html: '<div class="st-kn"></div>' });
    for (let y = LABEL_PX / 2; y < H; y += LABEL_PX)
      for (let x = LABEL_PX / 2; x < W; x += LABEL_PX) {
        const p = latLon(x, y);
        if (opts.isSea(p)) labelPts.push({ p, m: L.marker([p.lat, p.lon], { interactive: false, keyboard: false, icon }).addTo(labels) });
      }
  }

  function sample() {
    cw = Math.ceil(W / CELL) + 1;
    const ch = Math.ceil(H / CELL) + 1;
    const n = cw * ch;
    field = { wu: new Float32Array(n), wv: new Float32Array(n), wk: new Float32Array(n), cu: new Float32Array(n), cv: new Float32Array(n), ck: new Float32Array(n) };
    const doCur = shown.current && hasCurrent();
    for (let j = 0; j < ch; j++)
      for (let i = 0; i < cw; i++) {
        const k = j * cw + i;
        const p = latLon(i * CELL, j * CELL);
        if (!opts.isSea(p)) {
          field.wk[k] = field.ck[k] = NaN;
          continue;
        }
        if (shown.wind) {
          const w = opts.wind(p);
          const to = ((w.dir + 180) * Math.PI) / 180; // blows towards
          field.wu[k] = Math.sin(to) * w.kn;
          field.wv[k] = -Math.cos(to) * w.kn; // screen y grows downwards
          field.wk[k] = w.kn;
        }
        if (doCur) {
          const c = opts.current(p);
          const to = (c.set * Math.PI) / 180;
          field.cu[k] = Math.sin(to) * c.kn;
          field.cv[k] = -Math.cos(to) * c.kn;
          field.ck[k] = c.kn;
        }
      }
    for (const l of labelPts) {
      const el = l.m.getElement()?.firstElementChild;
      if (!el) continue;
      const c = doCur ? opts.current(l.p) : null;
      el.textContent = c && c.kn >= labelMin ? c.kn.toFixed(1) : '';
    }
    dirty = false;
    lastSample = performance.now();
  }

  function step(ps, u, v, kn, speedK, maxAge, paths, bucketOf) {
    for (const p of ps) {
      const k = Math.round(p.y / CELL) * cw + Math.round(p.x / CELL);
      const s = kn[k];
      if (!(s > 0.05) || p.age++ > maxAge || p.x < 0 || p.y < 0 || p.x > W || p.y > H) {
        spawn(p);
        p.age = 0;
        continue;
      }
      const path = paths[bucketOf(s)];
      path.push(p.x, p.y);
      p.x += u[k] * speedK;
      p.y += v[k] * speedK;
      path.push(p.x, p.y);
    }
  }
  function stroke(paths, colours, width) {
    ctx.lineWidth = width;
    paths.forEach((pts, b) => {
      if (!pts.length) return;
      ctx.strokeStyle = colours[b];
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 4) {
        ctx.moveTo(pts[i], pts[i + 1]);
        ctx.lineTo(pts[i + 2], pts[i + 3]);
      }
      ctx.stroke();
    });
  }

  function frame() {
    raf = 0;
    if (!on || (!shown.wind && !shown.current) || document.hidden) return;
    if (!field || (dirty && performance.now() - lastSample > 250)) sample();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgba(0,0,0,0.9)';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    if (shown.wind) {
      const paths = WIND_COLOURS.map(() => []);
      step(windPs, field.wu, field.wv, field.wk, 0.12, 70, paths, windBucket);
      stroke(paths, WIND_COLOURS, 1.3);
    }
    if (shown.current && hasCurrent()) {
      const paths = [[], [], []];
      step(curPs, field.cu, field.cv, field.ck, curSpeed, 100, paths, (kn) => (kn < 0.6 ? 0 : kn < 1.5 ? 1 : 2));
      stroke(paths, CUR_COLOURS, 2.2);
    }
    raf = requestAnimationFrame(frame);
  }
  const start = () => {
    if (!raf && on) raf = requestAnimationFrame(frame);
  };
  const clear = () => ctx?.clearRect(0, 0, canvas.width, canvas.height);

  // pan/zoom: clear while moving, rebuild when the map settles
  let moveTimer = null;
  const onMoveStart = () => {
    clear();
    field = null;
  };
  const onMoveEnd = () => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (!on) return;
      size();
      clear();
      dirty = true;
      field = null;
      start();
    }, 120);
  };
  document.addEventListener('visibilitychange', () => start());

  // ---------------------------------------------------------------- switches
  const Toggles = L.Control.extend({
    options: { position: 'topleft' },
    onAdd() {
      const box = L.DomUtil.create('div', 'leaflet-bar st-toggles');
      for (const [key, label, title] of [
        ['wind', 'Wind', 'Show the wind on the chart'],
        ['current', 'Current', 'Show the current on the chart'],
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
          api.set(key, !shown[key]);
        });
      }
      L.DomEvent.disableClickPropagation(box);
      return box;
    },
  });
  const toggles = new Toggles();
  function syncButtons() {
    toggles.getContainer()?.querySelectorAll('.st-toggle').forEach((a) => {
      const k = a.dataset.key;
      a.classList.toggle('on', shown[k]);
      a.setAttribute('aria-pressed', String(shown[k]));
      a.hidden = k === 'current' && !hasCurrent();
    });
  }

  const api = {
    shown,
    /** Show the layer and its switches on the map (both overlays start off). */
    add() {
      if (on) return;
      on = true;
      shown.wind = shown.current = false;
      if (!map.getPane('flow')) {
        map.createPane('flow');
        map.getPane('flow').style.zIndex = 420;
        map.getPane('flow').style.pointerEvents = 'none';
      }
      canvas = L.DomUtil.create('canvas', 'st-flow', map.getPane('flow'));
      ctx = canvas.getContext('2d');
      labels.addTo(map);
      toggles.addTo(map);
      syncButtons();
      map.on('movestart zoomstart', onMoveStart);
      map.on('moveend resize', onMoveEnd);
      size();
    },
    remove() {
      if (!on) return;
      on = false;
      cancelAnimationFrame(raf);
      raf = 0;
      canvas?.remove();
      canvas = null;
      labels.remove();
      toggles.remove();
      map.off('movestart zoomstart', onMoveStart);
      map.off('moveend resize', onMoveEnd);
    },
    /** Switch an overlay on or off. */
    set(key, value) {
      shown[key] = value;
      syncButtons();
      if (!on) return;
      clear();
      field = null;
      dirty = true;
      if (!shown.current) for (const l of labelPts) l.m.getElement()?.firstElementChild && (l.m.getElement().firstElementChild.textContent = '');
      start();
    },
    /** The moment (or the field) changed: resample soon. */
    changed() {
      dirty = true;
      start();
    },
    /** Everything changed (new course or story): rebuild now. */
    reset() {
      if (!on) return;
      syncButtons();
      size();
      clear();
      field = null;
      dirty = true;
      start();
    },
  };
  return api;
}
