import fs from 'node:fs/promises';
import path from 'node:path';
import fsSync from 'node:fs';
import { fileURLToPath } from 'node:url';
import { onCrossingCorridor, quayWeight } from '../src/heightfield.js';
import { parcelAt, landUseOf, isFarmland as parcelsIsFarmland, setFarmlandTest } from '../src/parcels.js';
import { materialIndexForKey, SURFACE_MATERIAL_COUNT } from '../src/surface-palette.js';
import { encodePNG } from './png-encode.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outputDir = path.join(root, 'public', 'surface');

// Same map footprint as terrain (scripts/bake-terrain.mjs), same 425 m tile
// grid as terrain LOD0 — a paint tile lines up 1:1 with one LOD0 terrain tile.
const bounds = { minX: -1700, maxX: 1700, minZ: -1700, maxZ: 1700 };
const TILE_SIZE = 425;
const TEXELS = 512; // 0.83 m/texel (task 38 Part A)
const FORMAT = 1;

// Mirrors environment.js's setFarmlandTest(...) (TOWN_CZ = -480, same test) —
// duplicated rather than imported because environment.js builds a live THREE
// scene as a side effect of import and isn't safe to load under Node. If that
// formula changes, this bake goes stale until re-run with --from-parcels.
const TOWN_CZ = -480;
setFarmlandTest((x, z) => (
  !onCrossingCorridor(x, z) &&
  quayWeight(x, z) < 0.25 &&
  Math.hypot(x, z - TOWN_CZ) > 340
));

// Land not classed as farmland (town fringe, road verges, quayside surrounds)
// had no parcel colour before this task — it fell back to a flat grey-brown
// (environment.js's groundTint default 0x6b6862). 'dirt' is the closest
// palette entry to that fallback tone; this keeps the initial bake matching
// today's look outside the fields (task 38's stated goal), not inventing a
// new material this task hasn't earned.
const NON_FARMLAND_KEY = 'dirt';

// The blend band width is an explicit guess (task 38 Part E) — parcel
// boundaries have no soft transition today, so there is nothing to match it
// against. Verify by screenshotting a few boundaries and adjust here.
const BAND_M = 4;

function materialIndexAt(x, z) {
  if (!parcelsIsFarmland(x, z)) return materialIndexForKey(NON_FARMLAND_KEY);
  const [i, j] = parcelAt(x, z);
  return materialIndexForKey(landUseOf(i, j).key);
}

// Deterministic variation/wear channel (task 38 Part A) — not visual yet
// (nothing samples it until task 39), but the channel exists in every baked
// tile so the format doesn't reshape when something does. Low spatial
// frequency deliberately: per-texel white noise here blew up blend-*.png to
// tens of MB (an uncorrelated byte per pixel is incompressible, and it sits
// interleaved with the compressible weight channel in the same IDAT stream),
// failing task 38's "a few MB, not tens" bar. A slow sine is still "not
// uniform," compresses well, and is a placeholder either way until task 39
// gives this channel real meaning.
function variationAt(x, z) {
  return 128 + Math.round(24 * Math.sin(x * 0.05) * Math.cos(z * 0.07));
}

// 3x3 supersample around the texel centre, spaced across the blend band, to
// find whether this texel sits in a transition and how far across it. Cheap
// (9 materialIndexAt calls/texel) and gives a ~10-level ramp over ~BAND_M —
// see the note above re: this being an unverified first guess at the width.
const OFFSETS = [];
for (let oz = -1; oz <= 1; oz++) {
  for (let ox = -1; ox <= 1; ox++) {
    OFFSETS.push([(ox * BAND_M) / 2, (oz * BAND_M) / 2]);
  }
}

// Reused across every texel — a fixed-size typed array is far cheaper here
// than a fresh Map per texel (this runs TEXELS² × OFFSETS.length times per
// tile, ~2.4M calls/tile).
const counts = new Int32Array(SURFACE_MATERIAL_COUNT);

const DIRT_INDEX = materialIndexForKey(NON_FARMLAND_KEY);

function resolveTexel(x, z) {
  // Fast path: away from any field, the whole ~4m neighbourhood is 'dirt'
  // regardless of which parcel it lands in, so skip the 9-sample supersample
  // entirely. This is the common case off-farmland (road verges, town
  // fringe, quayside) and is what makes the full-resolution bake tractable.
  if (!parcelsIsFarmland(x, z)) {
    const variation = variationAt(x, z);
    return { idA: DIRT_INDEX, idB: DIRT_INDEX, weight: 0, variation };
  }
  counts.fill(0);
  let idA = -1;
  for (let k = 0; k < OFFSETS.length; k++) {
    const idx = materialIndexAt(x + OFFSETS[k][0], z + OFFSETS[k][1]);
    if (OFFSETS[k][0] === 0 && OFFSETS[k][1] === 0) idA = idx;
    counts[idx]++;
  }
  let idB = idA;
  let idBCount = 0;
  for (let idx = 0; idx < counts.length; idx++) {
    if (idx === idA) continue;
    if (counts[idx] > idBCount) {
      idB = idx;
      idBCount = counts[idx];
    }
  }
  const weight = idB === idA ? 0 : idBCount / OFFSETS.length;
  const variation = variationAt(x, z);
  return { idA, idB, weight: Math.round(weight * 255), variation };
}

await fs.mkdir(outputDir, { recursive: true });

const fromParcels = process.argv.includes('--from-parcels');
let previousManifest = null;
try {
  previousManifest = JSON.parse(fsSync.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
} catch {}

if (!fromParcels) {
  console.error(
    'Refusing to run: surface paint is committed, editable data (task 38) — this ' +
    'would overwrite it from parcel land-use and throw away any hand painting.',
  );
  if (previousManifest) {
    const painted = previousManifest.tiles.filter((tile) => tile.files).length;
    console.error(`Would overwrite ${painted} painted tiles (of ${previousManifest.tiles.length}) under ${path.relative(root, outputDir)}.`);
  } else {
    console.error(`No committed manifest found at ${path.relative(root, outputDir)} — this would create the initial bake.`);
  }
  console.error('Pass --from-parcels to proceed anyway (DESTRUCTIVE): npm run bake:surface -- --from-parcels');
  process.exit(1);
}

const countX = (bounds.maxX - bounds.minX) / TILE_SIZE;
const countZ = (bounds.maxZ - bounds.minZ) / TILE_SIZE;
if (!Number.isInteger(countX) || !Number.isInteger(countZ)) throw new Error('Bounds must divide evenly into tiles');

const tiles = [];
let uniformCount = 0;
for (let tz = 0; tz < countZ; tz++) {
  for (let tx = 0; tx < countX; tx++) {
    const originX = bounds.minX + tx * TILE_SIZE;
    const originZ = bounds.minZ + tz * TILE_SIZE;
    const idRGB = new Uint8Array(TEXELS * TEXELS * 3);
    const blendRGB = new Uint8Array(TEXELS * TEXELS * 3);
    let uniform = true;
    let uniformIndex = null;
    for (let row = 0; row < TEXELS; row++) {
      const z = originZ + ((row + 0.5) / TEXELS) * TILE_SIZE;
      for (let col = 0; col < TEXELS; col++) {
        const x = originX + ((col + 0.5) / TEXELS) * TILE_SIZE;
        const { idA, idB, weight, variation } = resolveTexel(x, z);
        const at = (row * TEXELS + col) * 3;
        idRGB[at] = idA;
        idRGB[at + 1] = idB;
        blendRGB[at] = weight;
        blendRGB[at + 1] = variation;
        if (uniformIndex === null) uniformIndex = idA;
        if (idA !== uniformIndex || idB !== uniformIndex) uniform = false;
      }
    }

    if (uniform) {
      uniformCount++;
      tiles.push({ x: tx, z: tz, material: uniformIndex });
      continue;
    }

    const idFile = `id-${tx}-${tz}.png`;
    const blendFile = `blend-${tx}-${tz}.png`;
    await fs.writeFile(path.join(outputDir, idFile), encodePNG(TEXELS, TEXELS, idRGB));
    await fs.writeFile(path.join(outputDir, blendFile), encodePNG(TEXELS, TEXELS, blendRGB));
    tiles.push({ x: tx, z: tz, files: { id: idFile, blend: blendFile } });
  }
}

const manifest = {
  version: 1,
  format: FORMAT,
  tileSize: TILE_SIZE,
  texels: TEXELS,
  bounds,
  countX,
  countZ,
  palette: 'src/surface-palette.js', // where the index → material mapping lives; not duplicated here
  paletteCount: SURFACE_MATERIAL_COUNT,
  tiles,
};
await fs.writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Baked ${tiles.length} surface tiles (${uniformCount} uniform, ${tiles.length - uniformCount} painted) to ${path.relative(root, outputDir)}`);
