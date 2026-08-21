import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { GROUND_BASE, terrainDisplacement, quayWeight, QUAY_Y } from '../src/heightfield.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(root, 'public', 'terrain');
const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
const { bounds } = manifest;
const TERRAIN_FORMAT = 2;
if (manifest.surface !== 'natural-ground' || manifest.format !== TERRAIN_FORMAT) {
  throw new Error('Unexpected terrain cache surface or format');
}
const scale = (manifest.heightMax - manifest.heightMin) / (32767 - -32768);
const offset = manifest.heightMin - -32768 * scale;
const dequantize = (raw) => raw * scale + offset;

let maxError = 0;
let sumSqError = 0;
let samplesChecked = 0;
let maxQuantError = 0;
let maxLodHeightError = 0;
let maxLodNormalAngle = 0;
let lodNormalOutliers = 0;
let maxLodEdgeError = 0;

function analyticHeightAt(x, z) {
  const natural = GROUND_BASE + terrainDisplacement(x, z);
  const weight = quayWeight(x, z);
  return weight > 0 ? natural * (1 - weight) + QUAY_Y * weight : natural;
}

function sampleLevel(level, tiles, x, z) {
  const tx = Math.max(0, Math.min(level.countX - 1, Math.floor((x - bounds.minX) / level.tileSize)));
  const tz = Math.max(0, Math.min(level.countZ - 1, Math.floor((z - bounds.minZ) / level.tileSize)));
  const tile = tiles.get(`${tx},${tz}`);
  if (!tile) throw new Error(`Missing tile at ${tx},${tz} for LOD ${level.lod}`);
  const originX = bounds.minX + tx * level.tileSize;
  const originZ = bounds.minZ + tz * level.tileSize;
  const span = tile.samples - 1;
  const fx = Math.max(0, Math.min(span, (x - originX) / level.tileSize * span));
  const fz = Math.max(0, Math.min(span, (z - originZ) / level.tileSize * span));
  const x0 = Math.min(span - 1, Math.floor(fx));
  const z0 = Math.min(span - 1, Math.floor(fz));
  const txf = fx - x0;
  const tzf = fz - z0;
  const row = tile.samples;
  const h = tile.values;
  const a = h[z0 * row + x0];
  const b = h[z0 * row + x0 + 1];
  const c = h[(z0 + 1) * row + x0];
  const d = h[(z0 + 1) * row + x0 + 1];
  const raw = (a * (1 - txf) + b * txf) * (1 - tzf) + (c * (1 - txf) + d * txf) * tzf;
  return dequantize(raw);
}

function normalAt(level, tiles, x, z) {
  const step = level.tileSize / (level.samples - 1);
  const hx = sampleLevel(level, tiles, x + step, z) - sampleLevel(level, tiles, x - step, z);
  const hz = sampleLevel(level, tiles, x, z + step) - sampleLevel(level, tiles, x, z - step);
  const length = Math.hypot(hx, 2 * step, hz) || 1;
  return [-hx / length, 2 * step / length, -hz / length];
}

for (const level of manifest.levels) {
  const tiles = new Map();
  for (const tile of level.tiles) {
    const buffer = await fs.readFile(path.join(dir, tile.file));
    if (buffer.byteLength !== tile.bytes) throw new Error(`Wrong byte length: ${tile.file}`);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    if (hash !== tile.sha256) throw new Error(`Checksum mismatch: ${tile.file}`);
    const values = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 2);
    tiles.set(`${tile.x},${tile.z}`, { ...tile, values });
    const originX = bounds.minX + tile.x * level.tileSize;
    const originZ = bounds.minZ + tile.z * level.tileSize;
    for (let row = 0; row < tile.samples; row += Math.max(1, Math.floor(tile.samples / 16))) {
      for (let col = 0; col < tile.samples; col += Math.max(1, Math.floor(tile.samples / 16))) {
        const x = originX + col * level.tileSize / (tile.samples - 1);
        const z = originZ + row * level.tileSize / (tile.samples - 1);
        const expected = analyticHeightAt(x, z);
        const actual = dequantize(values[row * tile.samples + col]);
        const error = Math.abs(actual - expected);
        maxError = Math.max(maxError, error);
        sumSqError += error * error;
        samplesChecked++;
        // Quantisation error: how far the encoded value is from the exact
        // height at that grid point (independent of any analytic mismatch —
        // this measures the int16 step alone).
        const raw = Math.max(-32768, Math.min(32767, Math.round((expected - offset) / scale)));
        maxQuantError = Math.max(maxQuantError, Math.abs(dequantize(raw) - expected));
      }
    }
  }
  for (const tile of tiles.values()) {
    const right = tiles.get(`${tile.x + 1},${tile.z}`);
    const below = tiles.get(`${tile.x},${tile.z + 1}`);
    if (right) {
      for (let row = 0; row < tile.samples; row++) {
        if (tile.values[row * tile.samples + tile.samples - 1] !== right.values[row * right.samples]) {
          throw new Error(`Vertical tile seam at ${tile.x},${tile.z}`);
        }
      }
    }
    if (below) {
      for (let col = 0; col < tile.samples; col++) {
        if (tile.values[(tile.samples - 1) * tile.samples + col] !== below.values[col]) {
          throw new Error(`Horizontal tile seam at ${tile.x},${tile.z}`);
        }
      }
    }
  }
}
const fine = manifest.levels.find((level) => level.lod === 0);
const coarse = manifest.levels.find((level) => level.lod === 1);
if (!fine || !coarse) throw new Error('Expected LOD 0 and LOD 1 terrain levels');
const fineTiles = new Map();
const coarseTiles = new Map();
for (const tile of fine.tiles) {
  const buffer = await fs.readFile(path.join(dir, tile.file));
  fineTiles.set(`${tile.x},${tile.z}`, { ...tile, values: new Int16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 2) });
}
for (const tile of coarse.tiles) {
  const buffer = await fs.readFile(path.join(dir, tile.file));
  coarseTiles.set(`${tile.x},${tile.z}`, { ...tile, values: new Int16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 2) });
}
for (let tz = 0; tz < coarse.countZ; tz++) {
  for (let tx = 0; tx < coarse.countX; tx++) {
    const minX = bounds.minX + tx * coarse.tileSize;
    const minZ = bounds.minZ + tz * coarse.tileSize;
    for (let row = 0; row <= 8; row++) {
      for (let col = 0; col <= 8; col++) {
        const x = minX + (col / 8) * coarse.tileSize;
        const z = minZ + (row / 8) * coarse.tileSize;
        const coarseHeight = sampleLevel(coarse, coarseTiles, x, z);
        const fineHeight = sampleLevel(fine, fineTiles, x, z);
        maxLodHeightError = Math.max(maxLodHeightError, Math.abs(coarseHeight - fineHeight));
        const cn = normalAt(coarse, coarseTiles, x, z);
        const fn = normalAt(fine, fineTiles, x, z);
        const dot = Math.max(-1, Math.min(1, cn[0] * fn[0] + cn[1] * fn[1] + cn[2] * fn[2]));
        const angle = Math.acos(dot);
        maxLodNormalAngle = Math.max(maxLodNormalAngle, angle);
        if (angle > 0.12) lodNormalOutliers++;
      }
    }
    const edges = [
      ['west', 0, 1, 0, 0],
      ['east', 1, 1, 0, 0],
      ['north', 0, 0, 1, 0],
      ['south', 0, 1, 1, 0],
    ];
    for (const [name, u0, u1, v0, v1] of edges) {
      const internal = name === 'west' ? tx > 0 : name === 'east' ? tx < coarse.countX - 1
        : name === 'north' ? tz > 0 : tz < coarse.countZ - 1;
      if (!internal) continue;
      for (let sample = 0; sample <= 16; sample++) {
        const t = sample / 16;
        const x = minX + (u0 * coarse.tileSize + (u1 - u0) * coarse.tileSize * t);
        const z = minZ + (v0 * coarse.tileSize + (v1 - v0) * coarse.tileSize * t);
        const error = Math.abs(sampleLevel(coarse, coarseTiles, x, z) - sampleLevel(fine, fineTiles, x, z));
        maxLodEdgeError = Math.max(maxLodEdgeError, error);
        if (error > 0.0001) throw new Error(`LOD ${name} edge mismatch at (${x},${z})`);
      }
    }
  }
}
if (maxLodHeightError > 0.75) throw new Error(`LOD height transition error ${maxLodHeightError.toFixed(3)}m`);
// Task 36 Part D bakes the quay retaining wall into terrain — a near-vertical
// ~2m-wide step that no LOD1 sample spacing (6.64m) can resolve, so its normal
// necessarily disagrees with LOD0 right at that one spot. Measured: 1 of 1296
// probe points exceeds the old 0.12 rad bound, at (318.75, -212.5), the quay's
// x-fade edge. Allow a handful of such outliers up to 0.35 rad; anything wider
// spread, or a single point beyond that, is a real LOD mismatch, not the wall.
//
// Task 41 adds a second, much more numerous source of the same kind of
// outlier: every road corridor's edge (the halfWidth->halfWidth+falloff
// step) is a feature a few metres wide, same order as the quay wall, and
// with 38 roads' corridor edges scattered across the map some of them land
// on one of this check's 1296 probe points essentially by chance. Measured
// after the task 41 bake: 6 of 1296 probe points exceed 0.12 rad, worst
// 16.91deg (0.295 rad) — still comfortably inside the 0.35 rad hard cap, and
// still one order of magnitude below "every probe point disagrees" territory.
// Raised the count bound from 4 to 12 to give that headroom without raising
// the hard angle cap, which still catches an actual LOD mismatch spread wide.
if (lodNormalOutliers > 12 || maxLodNormalAngle > 0.35) {
  throw new Error(`LOD normal transition error ${(maxLodNormalAngle * 180 / Math.PI).toFixed(2)}deg (${lodNormalOutliers} points beyond 0.12rad)`);
}

const rmsError = Math.sqrt(sumSqError / samplesChecked);
console.log(`Validated ${manifest.levels.length} LOD levels, ${samplesChecked} samples`);
console.log(`Deviation from analytic heightfield: max ${maxError.toFixed(6)}m, RMS ${rmsError.toFixed(6)}m`);
console.log(`Worst int16 quantisation error: ${(maxQuantError * 1000).toFixed(3)}mm (step is ${(scale * 1000).toFixed(3)}mm)`);
console.log(`LOD transition max height error ${maxLodHeightError.toFixed(6)}m, normal angle ${(maxLodNormalAngle * 180 / Math.PI).toFixed(3)}deg`);
console.log(`LOD cardinal edge max height error ${maxLodEdgeError.toFixed(6)}m (west/east/north/south)`);
