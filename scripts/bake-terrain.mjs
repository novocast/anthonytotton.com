import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import { fileURLToPath } from 'node:url';
import { terrainDisplacement, GROUND_BASE } from '../src/heightfield.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDir = path.join(root, 'public', 'terrain');
const bounds = { minX: -1700, maxX: 1700, minZ: -1700, maxZ: 1700 };
const settings = [
  { lod: 0, tileSize: 425, samples: 129 },
  { lod: 1, tileSize: 850, samples: 65 },
];

function checksum(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sourceHash() {
  return crypto.createHash('sha256')
    .update(requireSource(), 'utf8')
    .digest('hex');
}

function requireSource() {
  return fsSync.readFileSync(path.join(root, 'src', 'heightfield.js'), 'utf8');
}

await fs.mkdir(outputDir, { recursive: true });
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

async function bakeTile(setting, tx, tz) {
  const values = new Float32Array(setting.samples * setting.samples);
  for (let row = 0; row < setting.samples; row++) {
    const z = bounds.minZ + (tz + row / (setting.samples - 1)) * setting.tileSize;
    for (let col = 0; col < setting.samples; col++) {
      const x = bounds.minX + (tx + col / (setting.samples - 1)) * setting.tileSize;
      values[row * setting.samples + col] = GROUND_BASE + terrainDisplacement(x, z);
    }
  }
  const buffer = Buffer.from(values.buffer);
  const file = `lod-${setting.lod}-${tx}-${tz}.f32`;
  await fs.writeFile(path.join(outputDir, file), buffer);
  return { x: tx, z: tz, samples: setting.samples, file, bytes: buffer.byteLength, sha256: checksum(buffer) };
}

const levels = [];
const heightfieldHash = sourceHash();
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
  format: 'Float32LE',
  bounds,
  levels,
  source: { file: 'src/heightfield.js', sha256: heightfieldHash },
};
await fs.writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
await fs.writeFile(path.join(root, 'src', 'terrain-source-hash.js'), `export const TERRAIN_SOURCE_HASH = '${heightfieldHash}';\n`);
console.log(`Baked ${levels.reduce((n, level) => n + level.tiles.length, 0)} terrain tiles to ${path.relative(root, outputDir)}`);
