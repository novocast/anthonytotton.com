import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { GROUND_BASE, terrainDisplacement } from '../src/heightfield.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(root, 'public', 'terrain');
const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
const { bounds } = manifest;
let maxError = 0;
let samplesChecked = 0;
let maxLodHeightError = 0;
let maxLodNormalAngle = 0;
let maxLodEdgeError = 0;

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
  return (a * (1 - txf) + b * txf) * (1 - tzf) + (c * (1 - txf) + d * txf) * tzf;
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
    const values = new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4);
    tiles.set(`${tile.x},${tile.z}`, { ...tile, values });
    for (const value of values) {
      if (!Number.isFinite(value)) throw new Error(`Non-finite height: ${tile.file}`);
    }
    const originX = bounds.minX + tile.x * level.tileSize;
    const originZ = bounds.minZ + tile.z * level.tileSize;
    for (let row = 0; row < tile.samples; row += Math.max(1, Math.floor(tile.samples / 16))) {
      for (let col = 0; col < tile.samples; col += Math.max(1, Math.floor(tile.samples / 16))) {
        const x = originX + col * level.tileSize / (tile.samples - 1);
        const z = originZ + row * level.tileSize / (tile.samples - 1);
        const expected = GROUND_BASE + terrainDisplacement(x, z);
        maxError = Math.max(maxError, Math.abs(values[row * tile.samples + col] - expected));
        samplesChecked++;
      }
    }
  }
  for (const tile of tiles.values()) {
    const right = tiles.get(`${tile.x + 1},${tile.z}`);
    const below = tiles.get(`${tile.x},${tile.z + 1}`);
    if (right) {
      for (let row = 0; row < tile.samples; row++) {
        const error = Math.abs(tile.values[row * tile.samples + tile.samples - 1] - right.values[row * right.samples]);
        if (error > 0.0001) throw new Error(`Vertical tile seam at ${tile.x},${tile.z}`);
      }
    }
    if (below) {
      for (let col = 0; col < tile.samples; col++) {
        const error = Math.abs(tile.values[(tile.samples - 1) * tile.samples + col] - below.values[col]);
        if (error > 0.0001) throw new Error(`Horizontal tile seam at ${tile.x},${tile.z}`);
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
  fineTiles.set(`${tile.x},${tile.z}`, { ...tile, values: new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4) });
}
for (const tile of coarse.tiles) {
  const buffer = await fs.readFile(path.join(dir, tile.file));
  coarseTiles.set(`${tile.x},${tile.z}`, { ...tile, values: new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4) });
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
        maxLodNormalAngle = Math.max(maxLodNormalAngle, Math.acos(dot));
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
if (maxLodNormalAngle > 0.12) throw new Error(`LOD normal transition error ${(maxLodNormalAngle * 180 / Math.PI).toFixed(2)}deg`);
if (manifest.surface !== 'natural-ground' || manifest.format !== 'Float32LE') {
  throw new Error('Unexpected terrain cache surface or format');
}
console.log(`Validated ${manifest.levels.length} LOD levels, ${samplesChecked} samples, max analytic error ${maxError.toFixed(6)}m`);
console.log(`LOD transition max height error ${maxLodHeightError.toFixed(6)}m, normal angle ${(maxLodNormalAngle * 180 / Math.PI).toFixed(3)}deg`);
console.log(`LOD cardinal edge max height error ${maxLodEdgeError.toFixed(6)}m (west/east/north/south)`);
