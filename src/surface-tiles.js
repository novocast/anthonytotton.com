/**
 * Surface paint tile cache (task 38 Part B/D) — the paint-layer analogue of
 * terrain-surface.js. Loads public/surface/manifest.json plus every painted
 * tile's two PNGs, decodes each to a 2-channel (R,G) byte buffer kept both as
 * a GPU texture (for the fragment-shader sampling in environment.js) and as a
 * plain typed array (for the CPU-side sampling the coarse LOD1/stitch meshes
 * use — see sampleSurfaceColour below).
 *
 * A tile with no `files` in the manifest is uniform (task 38 Part B) — no
 * fetch happens for it, it just carries a single material index.
 */
import * as THREE from 'three';
import { materialAtIndex, DEFAULT_MATERIAL_INDEX } from './surface-palette.js';

const CACHE_URL = '/surface/manifest.json';
const SURFACE_FORMAT = 1;
const cache = { manifest: null, tiles: new Map() };

export function isSurfaceCacheLoaded() {
  return Boolean(cache.manifest);
}

export function getSurfaceBounds() {
  return cache.manifest?.bounds ?? { minX: -1700, maxX: 1700, minZ: -1700, maxZ: 1700 };
}

export function getSurfaceTileSize() {
  return cache.manifest?.tileSize ?? 425;
}

export function getSurfaceTexels() {
  return cache.manifest?.texels ?? 512;
}

export function getSurfaceCounts() {
  return { countX: cache.manifest?.countX ?? 8, countZ: cache.manifest?.countZ ?? 8 };
}

// Decodes a PNG (as fetched bytes) via an offscreen canvas and returns its
// R,G channels packed as a tight Uint8Array(width*height*2) — the B channel
// is the "wastes a third of the file" padding from Part B, discarded on load.
async function decodeRG(url) {
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`Unable to load surface tile ${url}`);
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);
  // Capture width/height BEFORE close() — a closed ImageBitmap reports 0×0,
  // and every size/return use below used to read them off the (by-then
  // closed) bitmap directly, silently producing a 0-length buffer for every
  // non-uniform tile. Real bug, not a fluke: caught it by finding the ground
  // rendered as flat/uniform everywhere in-game despite the bake having real
  // per-field variation.
  const width = bitmap.width;
  const height = bitmap.height;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  const { data } = ctx.getImageData(0, 0, width, height);
  bitmap.close?.();
  const rg = new Uint8Array(width * height * 2);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 2) {
    rg[p] = data[i];       // R
    rg[p + 1] = data[i + 1]; // G
  }
  return { width, height, data: rg };
}

function makeTexture(rg, width, height, filter) {
  const texture = new THREE.DataTexture(rg, width, height, THREE.RGFormat, THREE.UnsignedByteType);
  texture.magFilter = filter;
  texture.minFilter = filter;
  texture.generateMipmaps = false;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.flipY = false; // PlaneGeometry's default UV already matches PNG row order (row 0 = v=0)
  texture.needsUpdate = true;
  return texture;
}

async function loadTile(entry) {
  if (entry.files) {
    const [id, blend] = await Promise.all([
      decodeRG(`/surface/${entry.files.id}`),
      decodeRG(`/surface/${entry.files.blend}`),
    ]);
    return {
      x: entry.x,
      z: entry.z,
      uniform: false,
      idData: id.data,
      blendData: blend.data,
      texels: id.width,
      idTexture: makeTexture(id.data, id.width, id.height, THREE.NearestFilter),
      blendTexture: makeTexture(blend.data, blend.width, blend.height, THREE.LinearFilter),
    };
  }
  // Uniform tiles get a synthetic 1×1 id/blend pair (idA=idB=materialIndex,
  // weight=0) rather than no texture at all — so environment.js's shared LOD0
  // paint material can always sample a texture, uniform or not, instead of
  // needing a second flat-colour shader path just for this case.
  const idData = new Uint8Array([entry.material, entry.material]);
  const blendData = new Uint8Array([0, 128]);
  return {
    x: entry.x,
    z: entry.z,
    uniform: true,
    materialIndex: entry.material,
    idData,
    blendData,
    texels: 1,
    idTexture: makeTexture(idData, 1, 1, THREE.NearestFilter),
    blendTexture: makeTexture(blendData, 1, 1, THREE.NearestFilter),
  };
}

export async function loadSurfaceCache(url = CACHE_URL) {
  const manifestResponse = await fetch(url, { cache: 'no-cache' });
  if (!manifestResponse.ok) return false;
  const manifest = await manifestResponse.json();
  if (manifest.format !== SURFACE_FORMAT) {
    throw new Error(`Surface cache format ${manifest.format} != ${SURFACE_FORMAT}; run npm run bake:surface -- --from-parcels`);
  }
  const tiles = new Map();
  for (const entry of manifest.tiles) {
    tiles.set(`${entry.x},${entry.z}`, await loadTile(entry));
  }
  cache.manifest = manifest;
  cache.tiles = tiles;
  return true;
}

export async function reloadSurfaceCache(url = CACHE_URL) {
  return loadSurfaceCache(`${url}${url.includes('?') ? '&' : '?'}reload=${Date.now()}`);
}

export function getSurfaceTileByIndex(tx, tz) {
  return cache.tiles.get(`${tx},${tz}`) ?? null;
}

// Task 39 Part B — turns a uniform (manifest-only, no files) tile into a full
// TEXELS² id/blend pair the brush can write into, in place. Every texel
// starts as idA=idB=the tile's uniform material, weight=0 — the exact same
// "solid" representation a fully-painted texel collapses back down to (see
// applySurfaceTexel below), so there is nothing visually different about a
// tile the instant it's materialised, only that it now has real per-texel
// storage a brush stroke can edit. No-op (returns the existing tile) if
// already materialised. Textures are rebuilt too, even though nothing
// currently samples them (task 38 Part D's reality check) — keeping the
// texture data honest to idData/blendData costs almost nothing next to a
// brush stroke's own per-texel work, and a future per-fragment sampler
// shouldn't inherit a stale GPU copy.
export function materialiseSurfaceTile(tx, tz) {
  const key = `${tx},${tz}`;
  const tile = cache.tiles.get(key);
  if (!tile) throw new Error(`Surface tile ${tx},${tz} missing from the loaded manifest`);
  if (!tile.uniform) return tile;
  const texels = getSurfaceTexels();
  const material = tile.materialIndex;
  const idData = new Uint8Array(texels * texels * 2);
  const blendData = new Uint8Array(texels * texels * 2);
  for (let p = 0; p < texels * texels; p++) {
    idData[p * 2] = material;
    idData[p * 2 + 1] = material;
    blendData[p * 2] = 0;
    blendData[p * 2 + 1] = 128; // variation — flat mid value, same placeholder the bake used
  }
  tile.idTexture?.dispose();
  tile.blendTexture?.dispose();
  const materialised = {
    x: tx,
    z: tz,
    uniform: false,
    idData,
    blendData,
    texels,
    idTexture: makeTexture(idData, texels, texels, THREE.NearestFilter),
    blendTexture: makeTexture(blendData, texels, texels, THREE.LinearFilter),
  };
  cache.tiles.set(key, materialised);
  return materialised;
}

// Scans a materialised tile's full texel data and reports whether painting
// has actually left it as one uniform material (every texel idA===idB===the
// same index, weight 0) — the mirror image of materialiseSurfaceTile, used by
// the editor/save path to decide whether a tile that started painted should
// collapse back to a manifest-only entry (task 39 Part C).
export function scanSurfaceTileUniform(tile) {
  if (tile.uniform) return tile.materialIndex;
  const first = tile.idData[0];
  for (let p = 0; p < tile.idData.length; p += 2) {
    if (tile.idData[p] !== first || tile.idData[p + 1] !== first || tile.blendData[p] !== 0) return null;
  }
  return first;
}

function tileIndexAt(x, z) {
  const bounds = getSurfaceBounds();
  const size = getSurfaceTileSize();
  const countX = cache.manifest?.countX ?? 8;
  const countZ = cache.manifest?.countZ ?? 8;
  const tx = Math.max(0, Math.min(countX - 1, Math.floor((x - bounds.minX) / size)));
  const tz = Math.max(0, Math.min(countZ - 1, Math.floor((z - bounds.minZ) / size)));
  return [tx, tz];
}

// World → (tile, texel) resolution for the brush (task 39 Part A/B) — the
// exported counterpart of tileIndexAt/resolveAt's private one, plus the
// texel column/row within that tile. Clamped to the tile's own texel range,
// same edge policy as tileIndexAt/resolveAt above.
export function surfaceTexelAt(x, z) {
  const [tx, tz] = tileIndexAt(x, z);
  const bounds = getSurfaceBounds();
  const size = getSurfaceTileSize();
  const texels = getSurfaceTexels();
  const originX = bounds.minX + tx * size;
  const originZ = bounds.minZ + tz * size;
  const col = Math.max(0, Math.min(texels - 1, Math.floor(((x - originX) / size) * texels)));
  const row = Math.max(0, Math.min(texels - 1, Math.floor(((z - originZ) / size) * texels)));
  return { tx, tz, col, row };
}

// Task 39 Part B — writes one texel of a materialised tile toward `material`
// by coverage `c` ∈ [0,1], following the two rules that keep neighbouring
// texels from evicting different sides of a shared boundary:
//   - never replace the side that currently dominates the texel (always
//     evict whichever of idA/idB has the smaller share);
//   - collapse to idA===idB, weight 0 the moment a texel becomes fully one
//     material, so the *next* stroke of a third material has an unambiguous
//     weak side to evict instead of a stale leftover id.
// Returns the previous [idA, idB, weight, variation] for the caller's undo
// log, or null if this texel was already fully `material` (nothing to do,
// nothing to undo).
export function applySurfaceTexel(tile, col, row, material, c) {
  const texels = tile.texels;
  const p = (row * texels + col) * 2;
  const idA = tile.idData[p];
  const idB = tile.idData[p + 1];
  const weight = tile.blendData[p];
  const variation = tile.blendData[p + 1];
  if (idA === material && idB === material) return null; // already fully painted with this material
  let nextA = idA;
  let nextB = idB;
  let w = weight;
  // Rounding TOWARD the target (floor when shrinking toward 0, ceil when
  // growing toward 255) rather than to nearest is deliberate, not cosmetic:
  // Math.round on a plain geometric decay can get permanently stuck one step
  // short of collapsing — e.g. weight=1, c=0.3 gives 1*0.7=0.7, which rounds
  // BACK to 1 forever, so the texel never reaches the idA===idB collapse
  // below no matter how many strokes land on it. That is exactly the
  // "stale second id" bug Part B calls out as the one to watch for. Floor/
  // ceil guarantee every application strictly narrows the remaining gap by
  // at least one integer step (floor(x) < x for any non-integer x < weight;
  // ceil ditto growing), so a held stroke always finishes converging.
  if (idA === material) {
    w = Math.floor(weight * (1 - c)); // more A (this material)
  } else if (idB === material) {
    w = Math.ceil(weight + (255 - weight) * c); // more B (this material)
  } else if (weight >= 128) {
    // B dominates (weight high) → A is the weaker side; evict it.
    nextA = material;
    w = Math.floor(weight * (1 - c));
  } else {
    // A dominates (weight low) → B is the weaker side; evict it.
    nextB = material;
    w = Math.ceil(weight + (255 - weight) * c);
  }
  w = Math.max(0, Math.min(255, w));
  if (w <= 0) { nextB = nextA; w = 0; } // fully A — collapse idB to match (Part B's stated bug to watch for)
  else if (w >= 255) { nextA = nextB; w = 0; } // fully B — collapse idA to match, canonical weight 0
  tile.idData[p] = nextA;
  tile.idData[p + 1] = nextB;
  tile.blendData[p] = w;
  return [idA, idB, weight, variation];
}

// Undo/redo (task 39 Part C) — restores one texel to a previously-recorded
// [idA, idB, weight, variation] tuple, mirroring terrain-editor.js's own
// writeRaw/applyLog pattern for height.
export function restoreSurfaceTexel(tile, col, row, [idA, idB, weight, variation]) {
  const p = (row * tile.texels + col) * 2;
  tile.idData[p] = idA;
  tile.idData[p + 1] = idB;
  tile.blendData[p] = weight;
  tile.blendData[p + 1] = variation;
}

// CPU-side sample, for the coarse LOD1/stitch terrain meshes (environment.js)
// that don't carry per-fragment paint sampling (task 38's "the doc" leaves
// full per-fragment paint to the near tiles; see environment.js's comment on
// why). Returns the blended colour as a THREE.Color, missing tile = hard
// error like the texture-load path, per task 38 Part B's stated policy.
// Shared by sampleSurfaceColour (LOD1/stitch shading) and getSurfaceInfoAt
// (the debug overlay readout) — resolves a world (x,z) to the raw idA/idB/
// weight the paint data holds there, hard-erroring on a manifest entry with
// no loaded tile behind it (task 38 Part B's stated missing-file policy).
function resolveAt(x, z) {
  const [tx, tz] = tileIndexAt(x, z);
  const tile = getSurfaceTileByIndex(tx, tz);
  if (!tile) throw new Error(`Surface tile ${tx},${tz} missing from a loaded manifest that should contain it`);
  if (tile.uniform) return { tx, tz, idA: tile.materialIndex, idB: tile.materialIndex, weight: 0, uniform: true };
  const bounds = getSurfaceBounds();
  const size = getSurfaceTileSize();
  const texels = tile.texels;
  const u = Math.max(0, Math.min(texels - 1, Math.floor(((x - bounds.minX - tx * size) / size) * texels)));
  const v = Math.max(0, Math.min(texels - 1, Math.floor(((z - bounds.minZ - tz * size) / size) * texels)));
  const p = (v * texels + u) * 2;
  return { tx, tz, idA: tile.idData[p], idB: tile.idData[p + 1], weight: tile.blendData[p] / 255, uniform: false };
}

const _colourA = new THREE.Color();
const _colourB = new THREE.Color();
export function sampleSurfaceColour(x, z, out) {
  if (!cache.manifest) return out.setHex(materialAtIndex(DEFAULT_MATERIAL_INDEX).colour);
  const { idA, idB, weight } = resolveAt(x, z);
  _colourA.setHex(materialAtIndex(idA).colour);
  _colourB.setHex(materialAtIndex(idB).colour);
  return out.copy(_colourA).lerp(_colourB, weight);
}

// For the task 38 Part F debug overlay's readout — material keys rather than
// a blended colour, at whatever point the caller (the editor's raymarch
// cursor) is looking at.
export function getSurfaceInfoAt(x, z) {
  if (!cache.manifest) return null;
  const { tx, tz, idA, idB, weight, uniform } = resolveAt(x, z);
  return {
    tx, tz, uniform, weight,
    keyA: materialAtIndex(idA).key,
    keyB: materialAtIndex(idB).key,
  };
}
