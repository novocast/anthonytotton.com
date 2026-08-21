import fs from 'node:fs/promises';
import path from 'node:path';
import fsSync from 'node:fs';
import { fileURLToPath } from 'node:url';
import roadData from '../src/roads.data.json' with { type: 'json' };
import { ROAD_STYLE } from '../src/road-style.js';
import { createRoadGrid } from '../src/roadgrid.js';
import { materialIndexForKey } from '../src/surface-palette.js';
import { applySurfaceTexel } from '../src/surface-tiles.js';
import { encodePNG } from './png-encode.mjs';
import { decodePNG } from './png-decode.mjs';

// Task 42 — paint tarmac/pavement/gravel-shoulder into the committed surface
// layer (task 38/39), from the exact same widths src/road-style.js already
// hands to the ribbon-building code (now deleted from src/roads.js). Once
// this has been run and its output committed, roads render as paint, not
// ribbon meshes.
//
// This is NOT a from-scratch bake like scripts/bake-surface.mjs — it MERGES
// into whatever surface data already exists (parcel land use, task 39 hand
// painting), using the exact same two-index-plus-weight write rule
// (applySurfaceTexel, task 39 Part B) a brush stroke uses, so a texel at a
// field/road boundary blends rather than being clobbered.

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const surfaceDir = path.join(root, 'public', 'surface');

const PAVEMENT_W = 3.2; // src/roads.js's PAVEMENT_W
const SHOULDER_W = 2.0; // src/roads.js's SHOULDER_W

// Edge taper bands — how far outside each layer's nominal half-width the
// paint eases back to whatever surface was already there. Tarmac's edge is
// deliberately narrow (a road edge is a real seam); the gravel shoulder's
// outer edge is wider, matching src/roads.js's own comment on shoulders
// ("grades tarmac -> gravel -> verge instead of a razor line into grass").
// Judgment calls, not measured — same status as task 41's 8m corridor
// falloff; tune against a screenshot, not this comment.
const TARMAC_BAND = 0.4;
const PAVEMENT_BAND = 0.6;
const GRAVEL_BAND = 1.5;

function smoothstep(a, b, x) {
  if (a === b) return x < a ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function styleFor(road) {
  return ROAD_STYLE[road.type] || ROAD_STYLE[road.class] || ROAD_STYLE.lane;
}

// ── Load the committed manifest (this task only ever merges into it) ────────
const manifestPath = path.join(surfaceDir, 'manifest.json');
let manifest;
try {
  manifest = JSON.parse(fsSync.readFileSync(manifestPath, 'utf8'));
} catch {
  console.error(`No committed manifest at ${path.relative(root, manifestPath)} — run npm run bake:surface -- --from-parcels first (task 38).`);
  process.exit(1);
}
const TEXELS = manifest.texels;
const TILE_SIZE = manifest.tileSize;
const bounds = manifest.bounds;

const apply = process.argv.includes('--apply');
if (!apply) {
  console.error(
    'Refusing to run: this writes tarmac/pavement/gravel into the committed ' +
    'surface layer (task 38/39). Pass --apply to proceed: npm run bake:road-surface -- --apply',
  );
  process.exit(1);
}

// ── Build the two segment sets (flank layer, tarmac layer) ──────────────────
const TARMAC_IDX = materialIndexForKey('tarmac');
const PAVEMENT_IDX = materialIndexForKey('pavement');
const GRAVEL_IDX = materialIndexForKey('gravel');

const flankSegments = [];
const tarmacSegments = [];
let maxExtent = 0;

for (const road of roadData.roads) {
  const style = styleFor(road);
  const tarmacHalf = road.width / 2;
  maxExtent = Math.max(maxExtent, tarmacHalf + TARMAC_BAND);

  let flankHalf = 0;
  let flankIdx = null;
  let flankBand = 0;
  if (style.pavement) {
    flankHalf = tarmacHalf + (style.pavementWidth ?? PAVEMENT_W);
    flankIdx = PAVEMENT_IDX;
    flankBand = PAVEMENT_BAND;
  } else if (style.shoulder) {
    flankHalf = tarmacHalf + SHOULDER_W;
    flankIdx = GRAVEL_IDX;
    flankBand = GRAVEL_BAND;
  }
  if (flankIdx !== null) maxExtent = Math.max(maxExtent, flankHalf + flankBand);

  const pts = road.points;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    tarmacSegments.push({ ax, az, bx, bz, half: tarmacHalf, band: TARMAC_BAND, material: TARMAC_IDX, roadId: road.id });
    if (flankIdx !== null) {
      flankSegments.push({ ax, az, bx, bz, half: flankHalf, band: flankBand, material: flankIdx, roadId: road.id });
    }
  }
}

const tarmacGrid = createRoadGrid(tarmacSegments, 60, Math.ceil(maxExtent));
const flankGrid = createRoadGrid(flankSegments, 60, Math.ceil(maxExtent));

// Best (coverage, material) at (x, z) for one layer's grid — same shape as
// road-corridor.mjs's sample(), but returning a paint coverage/material pair
// instead of a height. Two segments of the SAME road sharing a vertex both
// cover the joint texel at coverage 1; two DIFFERENT roads' segments both
// reaching coverage 1 over the same texel (a junction) is exactly the "union,
// not a fight" case — max() picks either, and since both intend the same
// material for a shared layer (tarmac is tarmac regardless of which road)
// the result is unambiguous.
function bestCoverage(grid, x, z) {
  const candidates = grid.candidates(x, z);
  let bestC = 0;
  let bestMaterial = null;
  for (const index of candidates) {
    const s = (grid === tarmacGrid ? tarmacSegments : flankSegments)[index];
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const lenSq = dx * dx + dz * dz || 1e-6;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const px = s.ax + t * dx;
    const pz = s.az + t * dz;
    const lateral = Math.hypot(x - px, z - pz);
    const outer = s.half + s.band;
    if (lateral >= outer) continue;
    const c = lateral <= s.half ? 1 : 1 - smoothstep(s.half, outer, lateral);
    if (c > bestC) { bestC = c; bestMaterial = s.material; }
  }
  return bestC > 0 ? { coverage: bestC, material: bestMaterial } : null;
}

// ── Which tiles does any of this touch? ──────────────────────────────────────
function segBBox(segments) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const s of segments) {
    const pad = s.half + s.band;
    minX = Math.min(minX, s.ax - pad, s.bx - pad);
    maxX = Math.max(maxX, s.ax + pad, s.bx + pad);
    minZ = Math.min(minZ, s.az - pad, s.bz - pad);
    maxZ = Math.max(maxZ, s.az + pad, s.bz + pad);
  }
  return { minX, maxX, minZ, maxZ };
}
const bbox = segBBox([...tarmacSegments, ...flankSegments]);

const countX = manifest.countX;
const countZ = manifest.countZ;
const touchedTiles = [];
for (let tz = 0; tz < countZ; tz++) {
  for (let tx = 0; tx < countX; tx++) {
    const tileMinX = bounds.minX + tx * TILE_SIZE;
    const tileMinZ = bounds.minZ + tz * TILE_SIZE;
    const tileMaxX = tileMinX + TILE_SIZE;
    const tileMaxZ = tileMinZ + TILE_SIZE;
    if (tileMaxX >= bbox.minX && tileMinX <= bbox.maxX && tileMaxZ >= bbox.minZ && tileMinZ <= bbox.maxZ) {
      touchedTiles.push([tx, tz]);
    }
  }
}

// ── Load (and materialise) each touched tile ─────────────────────────────────
function toRG(rgb) {
  const rg = new Uint8Array((rgb.length / 3) * 2);
  for (let p = 0, q = 0; p < rgb.length; p += 3, q += 2) {
    rg[q] = rgb[p];
    rg[q + 1] = rgb[p + 1];
  }
  return rg;
}
function toRGB(rg) {
  const rgb = new Uint8Array((rg.length / 2) * 3);
  for (let p = 0, q = 0; p < rg.length; p += 2, q += 3) {
    rgb[q] = rg[p];
    rgb[q + 1] = rg[p + 1];
  }
  return rgb;
}

async function loadTile(entry) {
  if (entry.files) {
    const [idPng, blendPng] = await Promise.all([
      fs.readFile(path.join(surfaceDir, entry.files.id)),
      fs.readFile(path.join(surfaceDir, entry.files.blend)),
    ]);
    const id = decodePNG(idPng);
    const blend = decodePNG(blendPng);
    return { x: entry.x, z: entry.z, texels: id.width, idData: toRG(id.rgb), blendData: toRG(blend.rgb) };
  }
  // Uniform, manifest-only tile — materialise to a full array, same shape as
  // src/surface-tiles.js's materialiseSurfaceTile.
  const idData = new Uint8Array(TEXELS * TEXELS * 2);
  const blendData = new Uint8Array(TEXELS * TEXELS * 2);
  for (let p = 0; p < TEXELS * TEXELS; p++) {
    idData[p * 2] = entry.material;
    idData[p * 2 + 1] = entry.material;
    blendData[p * 2] = 0;
    blendData[p * 2 + 1] = 128;
  }
  return { x: entry.x, z: entry.z, texels: TEXELS, idData, blendData };
}

function scanUniform(tile) {
  const first = tile.idData[0];
  for (let p = 0; p < tile.idData.length; p += 2) {
    if (tile.idData[p] !== first || tile.idData[p + 1] !== first || tile.blendData[p] !== 0) return null;
  }
  return first;
}

let painted = { tarmac: 0, pavement: 0, gravel: 0 };
let tilesWritten = 0;
let tilesCollapsedToUniform = 0;

for (const [tx, tz] of touchedTiles) {
  const entry = manifest.tiles.find((t) => t.x === tx && t.z === tz);
  if (!entry) throw new Error(`Manifest missing tile ${tx},${tz}`);
  const tile = await loadTile(entry);

  const originX = bounds.minX + tx * TILE_SIZE;
  const originZ = bounds.minZ + tz * TILE_SIZE;

  // Flank layer first, tarmac layer second — tarmac painted LAST means the
  // carriageway always wins over a pavement/shoulder at a junction, which is
  // the "union, not a fight" behaviour the plan asks for: nobody writes a
  // fill polygon, the wider/more-authoritative surface simply paints over
  // whatever a narrower flank already put down.
  for (const grid of [flankGrid, tarmacGrid]) {
    for (let row = 0; row < tile.texels; row++) {
      const z = originZ + ((row + 0.5) / tile.texels) * TILE_SIZE;
      for (let col = 0; col < tile.texels; col++) {
        const x = originX + ((col + 0.5) / tile.texels) * TILE_SIZE;
        const hit = bestCoverage(grid, x, z);
        if (!hit) continue;
        const before = applySurfaceTexel(tile, col, row, hit.material, hit.coverage);
        if (before !== null) {
          if (hit.material === TARMAC_IDX) painted.tarmac++;
          else if (hit.material === PAVEMENT_IDX) painted.pavement++;
          else if (hit.material === GRAVEL_IDX) painted.gravel++;
        }
      }
    }
  }

  const uniformIndex = scanUniform(tile);
  if (uniformIndex !== null) {
    if (entry.files) {
      await fs.rm(path.join(surfaceDir, entry.files.id), { force: true });
      await fs.rm(path.join(surfaceDir, entry.files.blend), { force: true });
    }
    delete entry.files;
    entry.material = uniformIndex;
    tilesCollapsedToUniform++;
  } else {
    const idFile = `id-${tx}-${tz}.png`;
    const blendFile = `blend-${tx}-${tz}.png`;
    await fs.writeFile(path.join(surfaceDir, idFile), encodePNG(tile.texels, tile.texels, toRGB(tile.idData)));
    await fs.writeFile(path.join(surfaceDir, blendFile), encodePNG(tile.texels, tile.texels, toRGB(tile.blendData)));
    delete entry.material;
    entry.files = { id: idFile, blend: blendFile };
    tilesWritten++;
  }
}

await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

const texelArea = (TILE_SIZE / TEXELS) ** 2;
console.log(`Road surface bake: ${touchedTiles.length} tiles touched, ${tilesWritten} written, ${tilesCollapsedToUniform} collapsed to uniform.`);
console.log(`Newly painted texels — tarmac: ${painted.tarmac} (${(painted.tarmac * texelArea).toFixed(0)} m^2), pavement: ${painted.pavement} (${(painted.pavement * texelArea).toFixed(0)} m^2), gravel/shoulder: ${painted.gravel} (${(painted.gravel * texelArea).toFixed(0)} m^2).`);
