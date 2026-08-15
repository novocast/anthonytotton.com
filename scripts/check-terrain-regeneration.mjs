import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const terrainDir = path.join(root, 'public', 'terrain');
const sourceFile = path.join(root, 'src', 'heightfield.js');
const bakeScript = path.join(root, 'scripts', 'bake-terrain.mjs');
const manifest = JSON.parse(await fs.readFile(path.join(terrainDir, 'manifest.json'), 'utf8'));
const rectText = (process.argv.find((arg) => arg.startsWith('--rect=')) ?? '--rect=-20,-20,20,20')
  .slice('--rect='.length);
const rect = rectText
  .split(',').map(Number);
if (rect.length !== 4 || rect.some((value) => !Number.isFinite(value))) {
  throw new Error('Expected --rect=minX,minZ,maxX,maxZ');
}

const sourceBefore = await fs.readFile(sourceFile, 'utf8');
const roadsBefore = await fs.readFile(path.join(root, 'src', 'roads.data.json'));
const originalChecksums = new Map();
const selectedFiles = new Set();
const changedFiles = new Set();
const probe = 'const roll = rollFade === 0 ? 0 : rollFade * (';
const editedRoll = 'const probeEdit = x > -300 && x < -100 && z > -300 && z < -100 ? 0.25 : 0;\n  const roll = rollFade === 0 ? probeEdit : probeEdit + rollFade * (';
const probePoint = { x: -212.5, z: -212.5 };
let probeOriginalBuffer;

function checksum(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function runBake(...args) {
  execFileSync(process.execPath, [bakeScript, ...args], { cwd: root, stdio: 'inherit' });
}

for (const level of manifest.levels) {
  const step = level.tileSize / (level.samples - 1);
  const expanded = [rect[0] - step, rect[1] - step, rect[2] + step, rect[3] + step];
  for (const tile of level.tiles) {
    const minX = manifest.bounds.minX + tile.x * level.tileSize;
    const minZ = manifest.bounds.minZ + tile.z * level.tileSize;
    const maxX = minX + level.tileSize;
    const maxZ = minZ + level.tileSize;
    const buffer = await fs.readFile(path.join(terrainDir, tile.file));
    if (buffer.byteLength !== tile.bytes) throw new Error(`Missing or changed tile: ${tile.file}`);
    originalChecksums.set(tile.file, checksum(buffer));
    if (tile.x === 3 && tile.z === 3 && level.lod === 0) probeOriginalBuffer = buffer;
    if (maxX >= expanded[0] && minX <= expanded[2] && maxZ >= expanded[1] && minZ <= expanded[3]) {
      selectedFiles.add(tile.file);
    }
  }
}
if (selectedFiles.size === 0 || selectedFiles.size >= originalChecksums.size) {
  throw new Error(`Rectangle selected ${selectedFiles.size} of ${originalChecksums.size} tiles; expected a strict local subset`);
}

if (!sourceBefore.includes(probe)) throw new Error('Unable to locate the terrain probe insertion point');

try {
  await fs.writeFile(sourceFile, sourceBefore.replace(probe, editedRoll));
  const originalHash = manifest.source.sha256;
  runBake(`--rect=${rectText}`);
  const editedManifest = JSON.parse(await fs.readFile(path.join(terrainDir, 'manifest.json'), 'utf8'));
  if (editedManifest.source.sha256 === originalHash) throw new Error('Probe edit did not change the source hash');

  const fine = editedManifest.levels.find((level) => level.lod === 0);
  const tx = Math.floor((probePoint.x - editedManifest.bounds.minX) / fine.tileSize);
  const tz = Math.floor((probePoint.z - editedManifest.bounds.minZ) / fine.tileSize);
  const probeTile = fine.tiles.find((tile) => tile.x === tx && tile.z === tz);
  const probeBuffer = await fs.readFile(path.join(terrainDir, probeTile.file));
  const probeValues = new Float32Array(probeBuffer.buffer, probeBuffer.byteOffset, probeBuffer.byteLength / 4);
  const probeCol = Math.round(((probePoint.x - (editedManifest.bounds.minX + tx * fine.tileSize)) / fine.tileSize) * (fine.samples - 1));
  const probeRow = Math.round(((probePoint.z - (editedManifest.bounds.minZ + tz * fine.tileSize)) / fine.tileSize) * (fine.samples - 1));
  const probeIndex = probeRow * fine.samples + probeCol;
  const originalProbeValues = new Float32Array(probeOriginalBuffer.buffer, probeOriginalBuffer.byteOffset, probeOriginalBuffer.byteLength / 4);
  const probeDelta = probeValues[probeIndex] - originalProbeValues[probeIndex];
  if (probeDelta < 0.24 || probeDelta > 0.26) throw new Error(`Probe height delta was ${probeDelta.toFixed(3)}m, expected 0.25m`);

  for (const file of originalChecksums.keys()) {
    const buffer = await fs.readFile(path.join(terrainDir, file));
    if (checksum(buffer) !== originalChecksums.get(file)) changedFiles.add(file);
  }
  if (changedFiles.size === 0) throw new Error('Probe edit changed no cached tiles');
  for (const file of changedFiles) {
    if (!selectedFiles.has(file)) throw new Error(`Unexpected tile changed: ${file}`);
  }
  const roadsAfter = await fs.readFile(path.join(root, 'src', 'roads.data.json'));
  if (!roadsAfter.equals(roadsBefore)) throw new Error('Terrain regeneration changed baked road data');
  console.log(`Regeneration changed ${changedFiles.size} selected tile(s) of ${originalChecksums.size}`);
  console.log(`Source hash changed: ${originalHash} -> ${editedManifest.source.sha256}`);
} finally {
  await fs.writeFile(sourceFile, sourceBefore);
  runBake();
}

const restoredManifest = JSON.parse(await fs.readFile(path.join(terrainDir, 'manifest.json'), 'utf8'));
if (restoredManifest.source.sha256 !== manifest.source.sha256) {
  throw new Error('Restored bake did not recover the original source hash');
}
for (const [file, expected] of originalChecksums) {
  const actual = checksum(await fs.readFile(path.join(terrainDir, file)));
  if (actual !== expected) throw new Error(`Restored bake changed tile: ${file}`);
}
console.log(`Reversible regeneration passed for ${rect.join(',')}: ${changedFiles.size} local tile(s) changed and all checksums restored.`);