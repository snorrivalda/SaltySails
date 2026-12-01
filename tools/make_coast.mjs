// Extract simplified coastlines from Landmælingar's coastline tiles
// (lmi_strandlina), as served by sjolag.is, for the Stories mode:
//   sw           SW Iceland (Faxaflói – Reykjanes – south coast – Vestmannaeyjar)
//   breidafjordur  Breiðafjörður with its islands, in detail
//   reykjavik    Reykjavík, Engey, Viðey and Skerjafjörður, in fine detail
//   kollafjordur Kollafjörður under Esja, Viðey to Kjalarnes, in fine detail
//   hafnarfjordur Hafnarfjörður and Álftanes, in fine detail
//   eyjafjordur  Eyjafjörður from Akureyri out to Hrísey, in detail
//
//   NODE_USE_ENV_PROXY=1 node tools/make_coast.mjs [region ...]
//
// Output: { bbox, land: [[[lat, lon], ...], ...] }  — land polygons (outer rings),
// clipped to tiles, simplified to ~100 m. Tile-edge segments are flagged in
// `edge` per ring so they are not mistaken for coastline.
import { writeFileSync } from 'node:fs';
import { PMTiles, VectorTile, Pbf } from '../vendor/pmtiles-vt.js';

const SRC = 'https://sjolag.is/static/tiles/base/map-v1.pmtiles';
const REGIONS = {
  sw: { bbox: { s: 63.25, n: 64.3, w: -23.3, e: -19.6 }, z: 10, tol: 0.0009, minArea: 40, out: 'sw-coast.json' },
  breidafjordur: { bbox: { s: 64.95, n: 65.62, w: -23.95, e: -22.0 }, z: 12, tol: 0.0004, minArea: 600, out: 'coast-breidafjordur.json' },
  reykjavik: { bbox: { s: 64.07, n: 64.22, w: -22.12, e: -21.78 }, z: 13, tol: 0.00012, minArea: 400, out: 'coast-reykjavik.json' },
  kollafjordur: { bbox: { s: 64.12, n: 64.3, w: -22.0, e: -21.6 }, z: 13, tol: 0.00012, minArea: 400, out: 'coast-kollafjordur.json' },
  hafnarfjordur: { bbox: { s: 64.02, n: 64.12, w: -22.15, e: -21.88 }, z: 13, tol: 0.00012, minArea: 400, out: 'coast-hafnarfjordur.json' },
  eyjafjordur: { bbox: { s: 65.6, n: 66.1, w: -18.6, e: -17.85 }, z: 12, tol: 0.0003, minArea: 500, out: 'coast-eyjafjordur.json' },
};
const pm = new PMTiles(SRC);
for (const name of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(REGIONS)) await extract(name, REGIONS[name]);

async function extract(name, { bbox: BBOX, z: Z, tol: TOL, minArea, out: OUT }) {
const lon2x = (lon) => ((lon + 180) / 360) * 2 ** Z;
const lat2y = (lat) => ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** Z;
const x2lon = (x) => (x / 2 ** Z) * 360 - 180;
const y2lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** Z))) * 180) / Math.PI;

/** Douglas–Peucker on [lat, lon, isEdge] points. */
function simplify(pts, tol) {
  if (pts.length < 4) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1;
    let bi = -1;
    const [ay, ax] = pts[a];
    const [by, bx] = pts[b];
    const dx = bx - ax;
    const dy = by - ay;
    const L = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][1] - ax) * dy - (pts[i][0] - ay) * dx) / L;
      if (d > best) [best, bi] = [d, i];
    }
    if (best > tol) {
      keep[bi] = 1;
      stack.push([a, bi], [bi, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

const land = [];
const x0 = Math.floor(lon2x(BBOX.w));
const x1 = Math.floor(lon2x(BBOX.e));
const y0 = Math.floor(lat2y(BBOX.n));
const y1 = Math.floor(lat2y(BBOX.s));
for (let tx = x0; tx <= x1; tx++)
  for (let ty = y0; ty <= y1; ty++) {
    const tile = await pm.getZxy(Z, tx, ty);
    if (!tile?.data) continue; // open sea
    const vt = new VectorTile(new Pbf(new Uint8Array(tile.data)));
    const layer = vt.layers.lmi_strandlina;
    if (!layer) continue;
    const ext = layer.extent;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 3) continue;
      for (const ring of f.loadGeometry()) {
        // signed area in tile coords: outer rings and holes have opposite signs
        let area = 0;
        for (let k = 0; k < ring.length; k++) {
          const p = ring[k];
          const q = ring[(k + 1) % ring.length];
          area += p.x * q.y - q.x * p.y;
        }
        if (Math.abs(area) < minArea) continue; // skip tiny islets/rocks
        const onEdge = (p) => p.x <= 0 || p.y <= 0 || p.x >= ext || p.y >= ext;
        const pts = ring.map((p) => [
          +y2lat(ty + p.y / ext).toFixed(5),
          +x2lon(tx + p.x / ext).toFixed(5),
          onEdge(p) ? 1 : 0,
        ]);
        // Rings are closed (first point = last), so simplify the two halves separately.
        const mid = Math.floor(pts.length / 2);
        const s = [...simplify(pts.slice(0, mid + 1), TOL).slice(0, -1), ...simplify(pts.slice(mid), TOL)];
        if (s.length >= 4) land.push({ hole: area < 0, pts: s });
      }
    }
  }

// VT polygons: outer rings are clockwise in screen coordinates (positive area here).
const out = {
  source: 'Landmælingar Íslands coastline (lmi_strandlina) via sjolag.is, simplified',
  bbox: BBOX,
  rings: land.map((r) => ({ hole: r.hole, pts: r.pts.map(([la, lo]) => [la, lo]), edge: r.pts.map((p) => p[2]) })),
};
writeFileSync(new URL(`../data/${OUT}`, import.meta.url), JSON.stringify(out));
console.log(`${name}: rings: ${out.rings.length}, points: ${out.rings.reduce((a, r) => a + r.pts.length, 0)}, holes: ${out.rings.filter((r) => r.hole).length}`);
}
