#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  groundHeight,
  bridgeSurfaceHeight,
  BRIDGES,
} from '../src/heightfield.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const terrainDir = path.join(root, 'public', 'terrain');
const manifest = JSON.parse(await fs.readFile(path.join(terrainDir, 'manifest.json'), 'utf8'));
const roads = JSON.parse(await fs.readFile(path.join(root, 'src', 'roads.data.json'), 'utf8'));
const level = manifest.levels.find((entry) => entry.lod === 0);
const tiles = new Map();

// Task 36: tiles are int16 + a manifest-level scale/offset, and the quayside
// terrace is baked into the committed height rather than blended on read.
const scale = (manifest.heightMax - manifest.heightMin) / (32767 - -32768);
const offset = manifest.heightMin - -32768 * scale;
const dequantize = (raw) => raw * scale + offset;

for (const tile of level.tiles) {
  const buffer = await fs.readFile(path.join(terrainDir, tile.file));
  tiles.set(`${tile.x},${tile.z}`, new Int16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 2));
}

function sampleTerrain(x, z) {
  const tx = Math.max(0, Math.min(level.countX - 1,
    Math.floor((x - manifest.bounds.minX) / level.tileSize)));
  const tz = Math.max(0, Math.min(level.countZ - 1,
    Math.floor((z - manifest.bounds.minZ) / level.tileSize)));
  const values = tiles.get(`${tx},${tz}`);
  const originX = manifest.bounds.minX + tx * level.tileSize;
  const originZ = manifest.bounds.minZ + tz * level.tileSize;
  const span = level.samples - 1;
  const fx = Math.max(0, Math.min(1, (x - originX) / level.tileSize)) * span;
  const fz = Math.max(0, Math.min(1, (z - originZ) / level.tileSize)) * span;
  const x0 = Math.min(span - 1, Math.floor(fx));
  const z0 = Math.min(span - 1, Math.floor(fz));
  const txf = fx - x0;
  const tzf = fz - z0;
  const a = values[z0 * level.samples + x0];
  const b = values[z0 * level.samples + x0 + 1];
  const c = values[(z0 + 1) * level.samples + x0];
  const d = values[(z0 + 1) * level.samples + x0 + 1];
  const raw = (a * (1 - txf) + b * txf) * (1 - tzf) +
    (c * (1 - txf) + d * txf) * tzf;
  return dequantize(raw);
}

// The quayside terrace is baked into the committed tiles (task 36 Part D), so
// the cached sample is already the finished ground surface — no runtime blend.
function cachedGroundHeight(x, z) {
  return sampleTerrain(x, z);
}

function roadHeight(road, cached, x, z) {
  if (road.deck) {
    const bridges = (road.deckBridges ?? []).map((index) => BRIDGES[index]);
    return bridges.length ? bridgeSurfaceHeight(x, z, bridges) : groundHeight(x, z);
  }
  return cached ? cachedGroundHeight(x, z) : groundHeight(x, z);
}

let maxError = 0;
let maxGradeDelta = 0;
let worstError = null;
let worstGrade = null;
let roadGradeFailures = 0;
for (const [index, road] of roads.roads.entries()) {
  let analyticMax = 0;
  let cachedMax = 0;
  for (let point = 0; point < road.points.length - 1; point++) {
    const [ax, az] = road.points[point];
    const [bx, bz] = road.points[point + 1];
    const run = Math.hypot(bx - ax, bz - az);
    if (run < 1e-3) continue;
    const analyticRise = Math.abs(roadHeight(road, false, bx, bz) - roadHeight(road, false, ax, az));
    const cachedRise = Math.abs(roadHeight(road, true, bx, bz) - roadHeight(road, true, ax, az));
    const errorA = Math.abs(roadHeight(road, true, ax, az) - roadHeight(road, false, ax, az));
    const errorB = Math.abs(roadHeight(road, true, bx, bz) - roadHeight(road, false, bx, bz));
    const pointError = Math.max(errorA, errorB);
    if (pointError > maxError) {
      maxError = pointError;
      worstError = { road: index, x: ax, z: az };
    }
    const analyticGrade = analyticRise / run;
    const cachedGrade = cachedRise / run;
    analyticMax = Math.max(analyticMax, analyticGrade);
    cachedMax = Math.max(cachedMax, cachedGrade);
    if (Math.abs(cachedGrade - analyticGrade) > maxGradeDelta) {
      maxGradeDelta = Math.abs(cachedGrade - analyticGrade);
      worstGrade = { road: index, x: (ax + bx) / 2, z: (az + bz) / 2 };
    }
  }
  if (analyticMax > 0.20) roadGradeFailures++;
  console.log(`[check-gradient:cached] road ${index}: analytic ${(analyticMax * 100).toFixed(2)}%, cached ${(cachedMax * 100).toFixed(2)}%`);
}

console.log(`[check-gradient:cached] max height error ${maxError.toFixed(6)}m at road ${worstError?.road} (${worstError?.x.toFixed(0)}, ${worstError?.z.toFixed(0)})`);
console.log(`[check-gradient:cached] max grade delta ${(maxGradeDelta * 100).toFixed(3)} percentage points at road ${worstGrade?.road} (${worstGrade?.x.toFixed(0)}, ${worstGrade?.z.toFixed(0)})`);
console.log(`[check-gradient:cached] analytic road-grade gate: ${roadGradeFailures} road(s) remain above 20%; this is pre-existing route geometry, not cache drift.`);
if (maxError > 0.05 || maxGradeDelta > 0.01) {
  console.error('[check-gradient:cached] FAIL: cached road surface diverges beyond tolerance.');
  process.exitCode = 1;
} else {
  console.log('[check-gradient:cached] cached and analytic road surfaces agree within tolerance.');
}