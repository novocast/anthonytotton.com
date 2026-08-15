/**
 * Deterministic field parcels. This module has no rendering or application
 * imports so it can be used by terrain baking and future boundary scatter.
 */
export const PARCEL_CELL = 170;
const JITTER = 0.38;

function hash2(i, j, salt = 0) {
  const s = Math.sin(i * 127.1 + j * 311.7 + salt * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

export function siteOf(i, j) {
  return [
    (i + 0.5 + (hash2(i, j, 1) - 0.5) * 2 * JITTER) * PARCEL_CELL,
    (j + 0.5 + (hash2(i, j, 2) - 0.5) * 2 * JITTER) * PARCEL_CELL,
  ];
}

export function parcelAt(x, z) {
  const gi = Math.floor(x / PARCEL_CELL);
  const gj = Math.floor(z / PARCEL_CELL);
  let bi = gi;
  let bj = gj;
  let best = Infinity;
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      const i = gi + di;
      const j = gj + dj;
      const [sx, sz] = siteOf(i, j);
      const distance = (x - sx) ** 2 + (z - sz) ** 2;
      if (distance < best) {
        best = distance;
        bi = i;
        bj = j;
      }
    }
  }
  return [bi, bj];
}

function clipToBisector(poly, a, b) {
  const mx = (a[0] + b[0]) / 2;
  const mz = (a[1] + b[1]) / 2;
  const nx = b[0] - a[0];
  const nz = b[1] - a[1];
  const side = (p) => (p[0] - mx) * nx + (p[1] - mz) * nz;
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const sp = side(p);
    const sq = side(q);
    if (sp <= 0) out.push(p);
    if ((sp < 0 && sq > 0) || (sp > 0 && sq < 0)) {
      const t = sp / (sp - sq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

export function parcelPolygon(i, j) {
  const site = siteOf(i, j);
  const radius = PARCEL_CELL * 2;
  let poly = [
    [site[0] - radius, site[1] - radius],
    [site[0] + radius, site[1] - radius],
    [site[0] + radius, site[1] + radius],
    [site[0] - radius, site[1] + radius],
  ];
  for (let di = -2; di <= 2; di++) {
    for (let dj = -2; dj <= 2; dj++) {
      if (di === 0 && dj === 0) continue;
      poly = clipToBisector(poly, site, siteOf(i + di, j + dj));
      if (poly.length < 3) return null;
    }
  }
  return poly;
}

export const LAND_USE = [
  { key: 'pasture', weight: 30, colour: 0x6f8f4a, crop: null },
  { key: 'meadow', weight: 16, colour: 0x7d9850, crop: 'longgrass' },
  { key: 'cereal', weight: 14, colour: 0xc0aa63, crop: 'wheat' },
  { key: 'mown', weight: 8, colour: 0xbdae76, crop: 'bales' },
  { key: 'ploughed', weight: 9, colour: 0x7a6247, crop: 'furrow' },
  { key: 'rape', weight: 5, colour: 0xd4c24a, crop: 'rape' },
  { key: 'rough', weight: 10, colour: 0x5e7442, crop: null },
  { key: 'woodland', weight: 8, colour: 0x3d5a2c, crop: 'trees' },
];

const cumulative = [];
let totalWeight = 0;
for (const use of LAND_USE) {
  totalWeight += use.weight;
  cumulative.push(totalWeight);
}

export function landUseOf(i, j) {
  const value = hash2(i, j, 7) * totalWeight;
  for (let k = 0; k < cumulative.length; k++) {
    if (value <= cumulative[k]) return LAND_USE[k];
  }
  return LAND_USE[0];
}

export function fieldAngleOf(i, j) {
  return hash2(i, j, 11) * Math.PI;
}

let farmlandTest = () => true;
export function setFarmlandTest(test) {
  farmlandTest = test;
}

export function isFarmland(x, z) {
  return farmlandTest(x, z);
}

export function forEachParcel(bounds, callback) {
  const i0 = Math.floor(bounds.minX / PARCEL_CELL) - 1;
  const i1 = Math.floor(bounds.maxX / PARCEL_CELL) + 1;
  const j0 = Math.floor(bounds.minZ / PARCEL_CELL) - 1;
  const j1 = Math.floor(bounds.maxZ / PARCEL_CELL) + 1;
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const poly = parcelPolygon(i, j);
      if (poly) callback(i, j, poly, siteOf(i, j));
    }
  }
}

/**
 * Collect parcel edges once. Shared Voronoi edges have the same midpoint, so
 * midpoint quantisation removes the duplicate emitted by the neighbouring
 * parcel without requiring parcel ownership bookkeeping.
 */
export function collectBoundaries(bounds) {
  const seen = new Set();
  const edges = [];
  let perimeter = 0;
  forEachParcel(bounds, (i, j, poly) => {
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k];
      const b = poly[(k + 1) % poly.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 6) continue;
      perimeter += length;
      const mx = Math.round(a[0] + b[0]) / 2;
      const mz = Math.round(a[1] + b[1]) / 2;
      const key = `${mx.toFixed(1)},${mz.toFixed(1)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ a, b, parcel: [i, j] });
    }
  });
  return { edges, perimeter, emittedLength: edges.reduce((sum, edge) => (
    sum + Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1])
  ), 0) };
}