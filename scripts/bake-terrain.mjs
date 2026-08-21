import fs from 'node:fs/promises';
import path from 'node:path';
import fsSync from 'node:fs';
import { fileURLToPath } from 'node:url';
import { terrainDisplacement, GROUND_BASE, quayWeight, QUAY_Y } from '../src/heightfield.js';
import { checksum } from './terrain-checksum.mjs';
import { buildRoadCorridors } from './road-corridor.mjs';
import { ROAD_STYLE } from '../src/road-style.js';
import roadData from '../src/roads.data.json' with { type: 'json' };

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDir = path.join(root, 'public', 'terrain');
const bounds = { minX: -1700, maxX: 1700, minZ: -1700, maxZ: 1700 };
const settings = [
  { lod: 0, tileSize: 425, samples: 257 },  // 1.660 m/sample
  { lod: 1, tileSize: 850, samples: 129 },  // 6.64 m/sample
];

// Terrain becomes authored, committed data as of task 36 — this script is now
// an explicit, rarely-run generator, not something `npm run dev`/`build` calls.
// Fixed encoding range: the measured world span is -31.0..155.9m. Pinning this
// rather than deriving it from the actual min/max at bake time means the
// encoding never changes when the terrain is edited (task 37), so committed
// tiles don't churn just because a sculpt pushed the extremes a little.
const HEIGHT_MIN = -80;
const HEIGHT_MAX = 260;   // 340 m span -> 5.19 mm per int16 step
const INT16_MIN = -32768;
const INT16_MAX = 32767;
const SCALE = (HEIGHT_MAX - HEIGHT_MIN) / (INT16_MAX - INT16_MIN);
const OFFSET = HEIGHT_MIN - INT16_MIN * SCALE;
const FORMAT = 2; // bump whenever the encoding/layout changes; checked instead of a source hash

function quantize(height) {
  const raw = Math.round((height - OFFSET) / SCALE);
  return Math.max(INT16_MIN, Math.min(INT16_MAX, raw));
}

await fs.mkdir(outputDir, { recursive: true });

const fromAnalytic = process.argv.includes('--from-analytic');
const rectArg = process.argv.find((arg) => arg.startsWith('--rect='));
const editRect = rectArg
  ? rectArg.slice('--rect='.length).split(',').map(Number)
  : null;
if (editRect && (editRect.length !== 4 || editRect.some((value) => !Number.isFinite(value)))) {
  throw new Error('Expected --rect=minX,minZ,maxX,maxZ');
}

let previousManifest = null;
try {
  previousManifest = JSON.parse(fsSync.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
} catch {}

if (!fromAnalytic) {
  console.error(
    'Refusing to run: terrain is committed, editable data (task 36) — this would ' +
    'overwrite it from the analytic heightfield and throw away any hand edits.',
  );
  if (previousManifest) {
    const tileCount = previousManifest.levels.reduce((n, level) => n + level.tiles.length, 0);
    console.error(`Would overwrite ${tileCount} committed tiles under ${path.relative(root, outputDir)}.`);
  } else {
    console.error(`No committed manifest found at ${path.relative(root, outputDir)} — this would create the initial bake.`);
  }
  console.error('Pass --from-analytic to proceed anyway (DESTRUCTIVE): npm run bake:terrain -- --from-analytic');
  process.exit(1);
}

function shouldBake(setting, tx, tz) {
  if (!editRect || !previousManifest) return true;
  const step = setting.tileSize / (setting.samples - 1);
  const expanded = [editRect[0] - step, editRect[1] - step, editRect[2] + step, editRect[3] + step];
  const tileMinX = bounds.minX + tx * setting.tileSize;
  const tileMinZ = bounds.minZ + tz * setting.tileSize;
  const tileMaxX = tileMinX + setting.tileSize;
  const tileMaxZ = tileMinZ + setting.tileSize;
  return tileMaxX >= expanded[0] && tileMinX <= expanded[2] &&
    tileMaxZ >= expanded[1] && tileMinZ <= expanded[3];
}

function groundAt(x, z) {
  const natural = GROUND_BASE + terrainDisplacement(x, z);
  const weight = quayWeight(x, z);
  return weight > 0 ? natural * (1 - weight) + QUAY_Y * weight : natural;
}

// Task 41 — fold every road's corridor into the same baked height, the same
// way Part D (task 36) folded the quay terrace in: groundAt() stays the
// "natural" ground (terrain + quay), and buildRoadCorridors() computes, per
// road, a smoothed longitudinal profile and a flat cross-section blended over
// it. `--no-roads` skips this (debugging only — the committed terrain is
// expected to always include it).
const includeRoads = !process.argv.includes('--no-roads');
const corridors = includeRoads ? buildRoadCorridors(roadData, ROAD_STYLE, groundAt) : null;
if (includeRoads) {
  console.log(`Road corridor bake: ${roadData.roads.length} roads, ${corridors.segmentCount} corridor segments.`);
}

function heightAt(x, z) {
  const ground = groundAt(x, z);
  if (!corridors) return ground;
  const hit = corridors.sample(x, z);
  return hit ? ground * (1 - hit.weight) + hit.height * hit.weight : ground;
}

async function bakeTile(setting, tx, tz) {
  const values = new Int16Array(setting.samples * setting.samples);
  for (let row = 0; row < setting.samples; row++) {
    const z = bounds.minZ + (tz + row / (setting.samples - 1)) * setting.tileSize;
    for (let col = 0; col < setting.samples; col++) {
      const x = bounds.minX + (tx + col / (setting.samples - 1)) * setting.tileSize;
      values[row * setting.samples + col] = quantize(heightAt(x, z));
    }
  }
  const buffer = Buffer.from(values.buffer);
  const file = `lod-${setting.lod}-${tx}-${tz}.i16`;
  await fs.writeFile(path.join(outputDir, file), buffer);
  return { x: tx, z: tz, samples: setting.samples, file, bytes: buffer.byteLength, sha256: checksum(buffer) };
}

const levels = [];
for (const setting of settings) {
  const countX = (bounds.maxX - bounds.minX) / setting.tileSize;
  const countZ = (bounds.maxZ - bounds.minZ) / setting.tileSize;
  if (!Number.isInteger(countX) || !Number.isInteger(countZ)) throw new Error('Bounds must divide evenly into tiles');
  const tiles = [];
  for (let tz = 0; tz < countZ; tz++) {
    for (let tx = 0; tx < countX; tx++) {
      const existing = previousManifest?.levels.find((level) => level.lod === setting.lod)?.tiles
        .find((tile) => tile.x === tx && tile.z === tz);
      tiles.push(shouldBake(setting, tx, tz) || !existing
        ? await bakeTile(setting, tx, tz)
        : existing);
    }
  }
  levels.push({ ...setting, countX, countZ, tiles });
}
const manifest = {
  version: 1,
  surface: 'natural-ground',
  format: FORMAT,
  heightMin: HEIGHT_MIN,
  heightMax: HEIGHT_MAX,
  bounds,
  levels,
};
await fs.writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Baked ${levels.reduce((n, level) => n + level.tiles.length, 0)} terrain tiles to ${path.relative(root, outputDir)}`);
