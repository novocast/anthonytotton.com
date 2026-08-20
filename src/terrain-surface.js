// Bumped whenever the tile encoding/layout changes (scripts/bake-terrain.mjs).
// Terrain is committed, editable data (task 36): an unrelated edit to
// heightfield.js must never invalidate the map, so this checks a version
// integer instead of a hash of the analytic source.
const TERRAIN_FORMAT = 2;

const CACHE_URL = '/terrain/manifest.json';
const cache = { manifest: null, levels: new Map(), scale: 1, offset: 0 };

export function getTerrainBounds() {
  return cache.manifest?.bounds ?? { minX: -1700, maxX: 1700, minZ: -1700, maxZ: 1700 };
}

export function isTerrainCacheLoaded() {
  return Boolean(cache.manifest);
}

// Raw tile samples are int16; callers that read tile.values directly (the
// terrain mesh builders in environment.js) dequantise per-sample with this
// rather than the cache expanding every tile to float32 on load, which would
// throw away the whole point of the int16 encoding.
export function dequantizeHeight(raw) {
  return raw * cache.scale + cache.offset;
}

// Inverse of dequantizeHeight, for the sculpt tools (task 37) writing an
// edited float height back into a tile's Int16Array through the same
// scale/offset the tile was loaded with — "what you see is what gets saved".
export function quantizeHeight(height) {
  const raw = Math.round((height - cache.offset) / cache.scale);
  return Math.max(-32768, Math.min(32767, raw));
}

export async function loadTerrainCache(url = CACHE_URL) {
  try {
    const manifestResponse = await fetch(url, { cache: 'no-cache' });
    if (!manifestResponse.ok) return false;
    const manifest = await manifestResponse.json();
    if (manifest.format !== TERRAIN_FORMAT) {
      throw new Error(`Terrain cache format ${manifest.format} != ${TERRAIN_FORMAT}; run npm run bake:terrain -- --from-analytic`);
    }
    const scale = (manifest.heightMax - manifest.heightMin) / (32767 - -32768);
    const offset = manifest.heightMin - -32768 * scale;
    const levels = new Map();
    for (const level of manifest.levels) {
      const tiles = new Map();
      for (const tile of level.tiles) {
        const response = await fetch(`/terrain/${tile.file}`, { cache: 'no-cache' });
        if (!response.ok) throw new Error(`Unable to load terrain tile ${tile.file}`);
        const values = new Int16Array(await response.arrayBuffer());
        if (values.length !== tile.samples * tile.samples) {
          throw new Error(`Invalid terrain tile length: ${tile.file}`);
        }
        tiles.set(`${tile.x},${tile.z}`, { ...tile, values });
      }
      levels.set(level.lod, { ...level, tiles });
    }
    cache.manifest = manifest;
    cache.levels = levels;
    cache.scale = scale;
    cache.offset = offset;
    return true;
  } catch (error) {
    console.error('Terrain cache unavailable:', error);
    cache.manifest = null;
    cache.levels = new Map();
    throw error;
  }
}

// Reload keeps the public query contract stable while replacing every tile in
// one generation. Runtime terrain owners can rebuild their meshes after this
// resolves; callers never observe a half-loaded state.
export async function reloadTerrainCache(url = CACHE_URL) {
  return loadTerrainCache(`${url}${url.includes('?') ? '&' : '?'}reload=${Date.now()}`);
}

function levelFor(lod) {
  if (cache.levels.has(lod)) return cache.levels.get(lod);
  return cache.levels.values().next().value;
}

function tileAt(x, z, lod = 0) {
  const level = levelFor(lod);
  if (!level) return null;
  const bounds = cache.manifest.bounds;
  const tx = Math.max(0, Math.min(level.countX - 1, Math.floor((x - bounds.minX) / level.tileSize)));
  const tz = Math.max(0, Math.min(level.countZ - 1, Math.floor((z - bounds.minZ) / level.tileSize)));
  return level.tiles.get(`${tx},${tz}`) ?? null;
}

export function getTerrainTile(x, z, lod = 0) {
  return tileAt(x, z, lod);
}

export function getTerrainTiles(lod = 0) {
  return levelFor(lod)?.tiles.values() ?? [];
}

// Direct tile-index access (as opposed to tileAt's world-coordinate lookup)
// for the sculpt tools, which reason in tile/sample-index space so a brush
// stroke's edits land on exactly the same sample a neighbouring tile shares
// at a seam — going via world coordinates risks a boundary sample rounding
// into the wrong tile. Returns the live tile object (values is the actual
// Int16Array backing the mesh/query data, not a copy) so writes are visible
// everywhere immediately.
export function getTerrainTileByIndex(tx, tz, lod = 0) {
  return levelFor(lod)?.tiles.get(`${tx},${tz}`) ?? null;
}

// Tile geometry for a level, for code that needs to reason in sample-index
// space (the sculpt tools) rather than calling getTerrainTile per point.
export function getTerrainLevelInfo(lod = 0) {
  const level = levelFor(lod);
  if (!level) return null;
  return { tileSize: level.tileSize, samples: level.samples, countX: level.countX, countZ: level.countZ };
}

function sampleCached(x, z, lod = 0) {
  const tile = tileAt(x, z, lod);
  if (!tile) return null;
  const level = levelFor(lod);
  const bounds = cache.manifest.bounds;
  const originX = bounds.minX + tile.x * level.tileSize;
  const originZ = bounds.minZ + tile.z * level.tileSize;
  const u = Math.max(0, Math.min(1, (x - originX) / level.tileSize));
  const v = Math.max(0, Math.min(1, (z - originZ) / level.tileSize));
  const span = tile.samples - 1;
  const fx = u * span;
  const fz = v * span;
  const x0 = Math.min(span - 1, Math.floor(fx));
  const z0 = Math.min(span - 1, Math.floor(fz));
  const tx = fx - x0;
  const tz = fz - z0;
  const row = tile.samples;
  const h = tile.values;
  const a = h[z0 * row + x0];
  const b = h[z0 * row + x0 + 1];
  const c = h[(z0 + 1) * row + x0];
  const d = h[(z0 + 1) * row + x0 + 1];
  // Bilinear on the raw int16 samples, then one multiply-add to dequantise —
  // affine, so it doesn't matter whether the scale is applied before or after.
  const raw = (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  return dequantizeHeight(raw);
}

export function getTerrainHeight(x, z) {
  const height = sampleCached(x, z);
  if (height === null) throw new Error('Terrain cache not loaded');
  return height;
}

// The quayside terrace is baked into the committed tiles (task 36 Part D), so
// this is now a plain alias — kept as its own export because ~46 call sites
// outside the terrain modules use groundHeight/getGroundHeight.
export function getGroundHeight(x, z) {
  return getTerrainHeight(x, z);
}

export function getTerrainNormal(x, z, eps = 1.2) {
  const step = cache.manifest.levels[0].tileSize / (cache.manifest.levels[0].samples - 1);
  const hx = getTerrainHeight(x + step, z) - getTerrainHeight(x - step, z);
  const hz = getTerrainHeight(x, z + step) - getTerrainHeight(x, z - step);
  const length = Math.hypot(hx, 2 * step, hz) || 1;
  return { x: -hx / length, y: (2 * step) / length, z: -hz / length };
}
