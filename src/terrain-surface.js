import {
  GROUND_BASE,
  terrainDisplacement,
  groundHeight as analyticGroundHeight,
  quayWeight,
  QUAY_Y,
  normalArray,
} from './heightfield.js';
import { TERRAIN_SOURCE_HASH } from './terrain-source-hash.js';

const CACHE_URL = '/terrain/manifest.json';
const cache = { manifest: null, levels: new Map() };

export function getTerrainBounds() {
  return cache.manifest?.bounds ?? { minX: -1700, maxX: 1700, minZ: -1700, maxZ: 1700 };
}

export function isTerrainCacheLoaded() {
  return Boolean(cache.manifest);
}

export async function loadTerrainCache(url = CACHE_URL) {
  try {
    const manifestResponse = await fetch(url, { cache: 'no-cache' });
    if (!manifestResponse.ok) return false;
    const manifest = await manifestResponse.json();
    if (manifest.source?.sha256 !== TERRAIN_SOURCE_HASH) {
      throw new Error('Terrain cache is stale; run npm run bake:terrain');
    }
    const levels = new Map();
    for (const level of manifest.levels) {
      const tiles = new Map();
      for (const tile of level.tiles) {
        const response = await fetch(`/terrain/${tile.file}`, { cache: 'no-cache' });
        if (!response.ok) throw new Error(`Unable to load terrain tile ${tile.file}`);
        const values = new Float32Array(await response.arrayBuffer());
        if (values.length !== tile.samples * tile.samples) {
          throw new Error(`Invalid terrain tile length: ${tile.file}`);
        }
        tiles.set(`${tile.x},${tile.z}`, { ...tile, values });
      }
      levels.set(level.lod, { ...level, tiles });
    }
    cache.manifest = manifest;
    cache.levels = levels;
    return true;
  } catch (error) {
    console.warn('Terrain cache unavailable; using analytic heightfield:', error);
    cache.manifest = null;
    cache.levels = new Map();
    return false;
  }
}

// Reload keeps the public query contract stable while replacing every tile in
// one generation. Runtime terrain owners can rebuild their meshes after this
// resolves; callers never observe a half-loaded level.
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
  return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
}

export function getTerrainHeight(x, z) {
  return sampleCached(x, z) ?? (GROUND_BASE + terrainDisplacement(x, z));
}

export function getGroundHeight(x, z) {
  if (!cache.manifest) return analyticGroundHeight(x, z);
  const natural = getTerrainHeight(x, z);
  const weight = quayWeight(x, z);
  return weight > 0 ? natural * (1 - weight) + QUAY_Y * weight : natural;
}

export function getTerrainNormal(x, z, eps = 1.2) {
  if (!cache.manifest) {
    const [nx, ny, nz] = normalArray((px, pz) => GROUND_BASE + terrainDisplacement(px, pz), x, z, eps);
    return { x: nx, y: ny, z: nz };
  }
  const step = cache.manifest.levels[0].tileSize / (cache.manifest.levels[0].samples - 1);
  const hx = getTerrainHeight(x + step, z) - getTerrainHeight(x - step, z);
  const hz = getTerrainHeight(x, z + step) - getTerrainHeight(x, z - step);
  const length = Math.hypot(hx, 2 * step, hz) || 1;
  return { x: -hx / length, y: (2 * step) / length, z: -hz / length };
}
