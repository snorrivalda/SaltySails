/* global L */
// Chart layers shared by the SaltySails apps: OSM, the Icelandic nautical chart
// (LHG), satellite, seamarks and the Coast Guard's open-data overlays (depth
// areas and contours with depth numbers, maritime limits). The chosen base map
// and overlays are remembered.

/**
 * Add the base map and overlays to `map`. Returns { baseLayers, overlays } for a
 * layer switcher (callers may add their own overlays to `overlays`).
 * `only`: optional list of overlay names to offer (default: all).
 */
export function addBaseLayers(map, { store, toast = () => {}, only = null } = {}) {
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);

  const seamarks = L.tileLayer('https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: 'Seamarks &copy; <a href="https://www.openseamap.org">OpenSeaMap</a>',
  }).addTo(map);

  const satellite = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 18, attribution: 'Imagery &copy; Esri' },
  );

  // Official Icelandic nautical charts (Landhelgisgæslan / Sjómælingar Íslands), as
  // served to the LHG map viewer at atlas.lmi.is. Web-mercator tile cache, so it
  // lines up with the other layers. The chart is transparent outside chart
  // coverage, so it is drawn over an OSM background.
  const LHG_ATTR = 'Sjókort &copy; <a href="https://www.lhg.is">Landhelgisgæslan</a> / <a href="https://www.natt.is">Náttúrufræðistofnun</a>';
  const sjokort = L.layerGroup([
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }),
    L.tileLayer.wms('https://gis.natt.is/mapcache/sjokort/web-mercator/wmst', {
      layers: 'Sjomaelingar:Sjokort_Sjomaelinga',
      format: 'image/png',
      transparent: true,
      version: '1.3.0',
      tiled: true,
      maxZoom: 19,
      attribution: LHG_ATTR,
    }),
  ]);

  // Vector overlays published by the Coast Guard as open data (gis.lmi.is, LHG workspace).
  const lhgWms = (layer, extra = {}) =>
    L.tileLayer.wms('https://gis.lmi.is/geoserver/LHG/wms', {
      layers: `LHG:${layer}`,
      format: 'image/png',
      transparent: true,
      version: '1.3.0',
      maxZoom: 19,
      attribution: 'LHG / Náttúrufræðistofnun (open data)',
      ...extra,
    });

  // Depth numbers for the contour lines. The LHG server cannot label lines itself
  // (custom styles are disabled), so the label positions are precomputed from the
  // LHG:dypislinur open data (see tools/make_depth_labels.py) and shipped with the
  // app, which also makes them work offline. Entries: [lat, lon, depth m, angle°, minZoom].
  const MAX_DEPTH_LABELS = 350;
  const DepthLabels = L.Layer.extend({
    onAdd(m) {
      this._group = L.layerGroup().addTo(m);
      m.on('moveend', this._render, this);
      if (!DepthLabels.data) {
        DepthLabels.data = fetch(new URL('../data/depth-labels.json', import.meta.url))
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
          .then((j) => j.l)
          .catch(() => {
            DepthLabels.data = null; // retry next time the layer is switched on
            toast('Depth numbers could not be loaded');
            return [];
          });
      }
      DepthLabels.data.then(() => this._map && this._render());
    },
    onRemove(m) {
      m.off('moveend', this._render, this);
      m.removeLayer(this._group);
    },
    async _render() {
      const m = this._map;
      if (!m) return;
      const z = m.getZoom();
      const all = await DepthLabels.data;
      this._group.clearLayers();
      if (z < 9 || !all) return;
      const b = m.getBounds().pad(0.1);
      const s = b.getSouth(), n = b.getNorth(), w = b.getWest(), e = b.getEast();
      let shown = 0;
      // Skip labels that would overlap one already placed (e.g. 10 m and 20 m lines
      // running side by side). Coarser tiers come first in the data, so they win.
      const CELL = 30;
      const taken = new Set();
      for (const [lat, lon, depth, ang, minz] of all) {
        if (minz > z || lat < s || lat > n || lon < w || lon > e) continue;
        const pt = m.latLngToContainerPoint([lat, lon]);
        const cx = Math.floor(pt.x / CELL);
        const cy = Math.floor(pt.y / CELL);
        let clash = false;
        for (let dx = -1; dx <= 1 && !clash; dx++) {
          for (let dy = -1; dy <= 1 && !clash; dy++) clash = taken.has(`${cx + dx},${cy + dy}`);
        }
        if (clash) continue;
        taken.add(`${cx},${cy}`);
        if (++shown > MAX_DEPTH_LABELS) break;
        L.marker([lat, lon], {
          interactive: false,
          keyboard: false,
          icon: L.divIcon({
            className: 'depth-label-icon',
            iconSize: [0, 0],
            html: `<span class="depth-label" style="transform:translate(-50%,-50%) rotate(${ang}deg)">${depth}</span>`,
          }),
        }).addTo(this._group);
      }
    },
  });

  const baseLayers = { 'Chart (OSM)': osm, 'Sjókort (LHG)': sjokort, Satellite: satellite };
  const overlays = {
    'Seamarks (OpenSeaMap)': seamarks,
    'Depth areas (LHG)': lhgWms('dyptarflakar', { opacity: 0.6 }),
    'Depth contours (LHG)': L.layerGroup([lhgWms('dypislinur'), new DepthLabels()]),
    'Territorial sea 12 NM': lhgWms('landhelgi_12_milur_lina'),
    'Contiguous zone 24 NM': lhgWms('adlaekt_belti_24_milur_lina'),
    'EEZ 200 NM': lhgWms('efnahagslogsaga_lina'),
    Baseline: lhgWms('grunnlina'),
  };

  // Restore the last chosen base map and overlays.
  const savedBase = store.get('baseLayer', null);
  if (savedBase && baseLayers[savedBase] && savedBase !== 'Chart (OSM)') {
    map.removeLayer(osm);
    baseLayers[savedBase].addTo(map);
  }
  const savedOverlays = store.get('overlays', null);
  if (Array.isArray(savedOverlays)) {
    for (const [name, layer] of Object.entries(overlays)) {
      if (savedOverlays.includes(name)) layer.addTo(map);
      else map.removeLayer(layer);
    }
  }
  map.on('baselayerchange', (e) => store.set('baseLayer', e.name));
  map.on('overlayadd overlayremove', () =>
    store.set('overlays', Object.keys(overlays).filter((n) => map.hasLayer(overlays[n]))),
  );
  if (only) for (const name of Object.keys(overlays)) if (!only.includes(name)) delete overlays[name];
  return { baseLayers, overlays, savedOverlays };
}
