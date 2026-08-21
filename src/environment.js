import * as THREE from 'three';
import {
  createGrassTexture,
  createGrassBladeTexture,
  createTreeCardTexture,
  createBushCardTexture,
} from './textures.js';
import { distanceToNetwork, getRoadNetwork } from './roads.js';
import {
  GROUND_BASE,
  riverDistance,
  riverHalfWidth,
  RIDGE_HEIGHT,
  quayWeight,
  onCrossingCorridor,
} from './terrain.js';
import {
  getGroundHeight,
  getTerrainHeight,
  getTerrainTiles,
  isTerrainCacheLoaded,
  reloadTerrainCache,
  dequantizeHeight,
} from './terrain-surface.js';
import {
  reloadSurfaceCache,
  getSurfaceInfoAt,
  sampleSurfaceColour,
} from './surface-tiles.js';
import { composeAt } from './instancing.js';
import { createBucketGrid } from './buckets.js';
import { LOD } from './lod.js';
import {
  forEachParcel,
  collectBoundaries,
  isFarmland,
  landUseOf,
  parcelAt,
  fieldAngleOf,
  setFarmlandTest,
} from './parcels.js';
import { createBoundaries } from './boundaries.js';
import { applyCloudShadow } from './cloudshadow.js';

// ── Constants ──────────────────────────────────────────────────────────────
const GROUND_Y = GROUND_BASE;   // terrain base height (shared)
// The town sits to the north of the start point; bias scenery/hills that way.
const TOWN_CZ = -480;

// Scatter region: the road network's own bounds, padded so the countryside
// continues past the outermost road rather than stopping at it. Derived rather
// than hardcoded, so extending the network in design/roads.svg automatically
// extends the scenery.
const SCATTER_PAD = 260;
const _b = getRoadNetwork().bounds;
const SCATTER = {
  minX: _b.minX - SCATTER_PAD,
  maxX: _b.maxX + SCATTER_PAD,
  minZ: _b.minZ - SCATTER_PAD,
  maxZ: _b.maxZ + SCATTER_PAD,
};

const builtUpPoints = getRoadNetwork().roads
  .filter((road) => ['street', 'quay'].includes(road.class ?? road.type))
  .flatMap((road) => road.points);
const builtUpBounds = builtUpPoints.reduce((bounds, [x, z]) => ({
  minX: Math.min(bounds.minX, x),
  minZ: Math.min(bounds.minZ, z),
  maxX: Math.max(bounds.maxX, x),
  maxZ: Math.max(bounds.maxZ, z),
}), { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity });
const CITY_PAD = 80;
const CITY_CENTRE = [
  Math.round((builtUpBounds.minX + builtUpBounds.maxX) / 8) * 4,
  Math.round((builtUpBounds.minZ + builtUpBounds.maxZ) / 8) * 4,
];
const CITY_SIZE = Math.ceil(Math.max(
  builtUpBounds.maxX - builtUpBounds.minX,
  builtUpBounds.maxZ - builtUpBounds.minZ,
) / 4) * 4 + CITY_PAD * 2;

setFarmlandTest((x, z) => (
  !onCrossingCorridor(x, z) &&
  quayWeight(x, z) < 0.25 &&
  Math.hypot(x, z - TOWN_CZ) > 340
));

// ── Seeded RNG (task 40) ─────────────────────────────────────────────────────
// mulberry32: a tiny, fast PRNG with a good enough distribution for scatter
// placement — not cryptographic, the only goal is reproducibility. Every
// scatter function below (trees, bushes, billboard foliage, crop rows, hay
// bales, distant hills) takes one of these as an explicit `rng` parameter and
// calls `rng()` instead of `Math.random()`, so a full page load places every
// one of the ~11,200 instances in exactly the same spot every time, given the
// same WORLD_SEED and the same deterministic call order (createEnvironment
// runs these functions in a fixed sequence — see below).
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Arbitrary fixed constant — change it to reshuffle every scattered entity at
// once (a deliberate "new forest" reroll), never as a side effect of an
// unrelated edit.
const WORLD_SEED = 20260821;

function randomInScatter(rng) {
  return [
    SCATTER.minX + rng() * (SCATTER.maxX - SCATTER.minX),
    SCATTER.minZ + rng() * (SCATTER.maxZ - SCATTER.minZ),
  ];
}

// Keep scenery off the tarmac AND out of the river (with a little bank margin).
function clearOfWorld(x, z, roadClear) {
  if (distanceToNetwork(x, z) < roadClear) return false;
  if (riverDistance(x, z) < riverHalfWidth(x) + 6) return false;
  // Task 12: the river carve alone no longer covers the gorge sides (the bank
  // is now 165m wide), so trees/hedgerows scattering on the 13% slope is fine
  // and desirable — but this additionally keeps grass tufts and card foliage
  // off the flat, paved quayside terrace itself.
  if (quayWeight(x, z) > 0.25) return false;
  // Task 13: the viaduct approaches now run well past the river-margin check
  // above (to flatZ + rampZ, ~150m out at the main bridge) — without this, the
  // scatter above would still land trees and grass tufts on the viaduct deck.
  if (onCrossingCorridor(x, z)) return false;
  return true;
}

// ── Public entry point ─────────────────────────────────────────────────────
// The road network itself (tarmac, street lights, roadside buildings) is built
// separately in roads.js from the baked SVG. This module owns everything that
// is NOT road: terrain, trees, near-field grass, and distant hills.
// Returns a handle whose update(carPosition) keeps the grass ring around the car.
export function createEnvironment(scene) {
  const env = new THREE.Group();

  // Task 40: one seeded RNG for the whole scatter pass. createEnvironment runs
  // exactly once per page load (src/main.js) and these four functions run in
  // this fixed order every time, so a single shared generator — rather than
  // one per function — is what makes the *whole* sequence reproducible, not
  // just each piece in isolation.
  const rng = mulberry32(WORLD_SEED);

  const terrain = createTerrain(env);
  const { treeGrid, bushGrid } = createCountrysideTrees(env, rng);
  const { treeGrid: cardTreeGrid, bushGrid: cardBushGrid, cropGrid, baleGrid } = createCardFoliage(env, rng);
  createFarms(env);
  createDistantHills(env, rng);
  const boundaries = createBoundaries(env, SCATTER, getGroundHeight);
  let roadCorridors = null;
  let parcelPreview = null;

  scene.add(env);
  return {
    group: env,
    reloadTerrain: () => terrain.reload(),
    // Task 37: the sculpt tools mutate tile data in terrain-surface.js's
    // cache directly, then call this to rebuild just the affected meshes.
    rebuildTerrainTiles: (lod0Keys, lod1Keys) => terrain.rebuildTiles(lod0Keys, lod1Keys),
    rebuildCitySlab: () => terrain.rebuildCitySlab(),
    getCityFootprint: () => terrain.getCityFootprint(),
    // Task 38 Part F — debug overlay: flat palette colours + tile borders in
    // the shader, plus getSurfaceMaterialAt for the editor's readout panel.
    setSurfaceDebugOverlay: (v) => terrain.setSurfaceDebugOverlay(v),
    getSurfaceMaterialAt: (x, z) => getSurfaceInfoAt(x, z),
    toggleParcelPreview() {
      if (parcelPreview) {
        parcelPreview.visible = !parcelPreview.visible;
        return parcelPreview.visible;
      }
      parcelPreview = createParcelPreview();
      env.add(parcelPreview);
      return true;
    },
    // Every bucketed layer states its LOD ring (src/lod.js) here rather than
    // carrying its own private distance constant. ~168 cells x 5 grids is a
    // few hundred distance checks per frame — microseconds, not worth a
    // quadtree.
    update(carPosition) {
      terrain.update(carPosition);
      treeGrid.update(carPosition, { max: LOD.MID });
      bushGrid.update(carPosition, { max: LOD.MID });
      // Card foliage is deliberately excluded from NEAR — its flatness reads
      // up close, so the real 3D trees/bushes carry the close-ups instead.
      cardTreeGrid.update(carPosition, { min: LOD.NEAR, max: LOD.MID });
      cardBushGrid.update(carPosition, { min: LOD.NEAR, max: LOD.MID });
      cropGrid.update(carPosition, { max: LOD.CROP });
      baleGrid.update(carPosition, { max: LOD.MID });
      boundaries.hedgeGrid.update(carPosition, { max: LOD.BOUNDARY });
      boundaries.wallGrid.update(carPosition, { max: LOD.BOUNDARY });
      if (roadCorridors) roadCorridors.update(carPosition, { max: LOD.CORRIDOR });
    },
    setRoadCorridors(grid) {
      roadCorridors = grid;
    },
  };
}

// ── Base terrain (grass field + darker town slab) ───────────────────────────
// Both are subdivided planes displaced by the shared height field, so the whole
// world rolls smoothly. Their vertices land on a common 4m grid (both size/segs
// ratios reduce to 4, and the slab is centred on a multiple of 4) so, where they
// overlap, the two surfaces stay parallel — a small lift + polygon offset on the
// slab then keeps them from z-fighting. If either plane's segment count changes,
// re-check that size/segs still equals 4 for both.
function displacedGround(size, segs, material, yBase, centre = [0, 0], tint = false) {
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);           // into the XZ plane, +Y up
  geo.translate(centre[0], 0, centre[1]);
  const pos = geo.attributes.position;
  const arr = pos.array;               // read/write the Float32Array directly —
                                        // this geometry's position attribute is
                                        // not interleaved, so arr[i*3 + 0/1/2] is
                                        // exactly getX/getY/setY without the
                                        // accessor call overhead, ~1.45M times.
  const colors = tint ? new Float32Array(pos.count * 3) : null;

  // Two-pass: displace every vertex first, then (if tinted) derive the slope
  // used by groundTint from the finished height grid's own neighbours rather
  // than re-evaluating terrainDisplacement 4 extra times per vertex. At 850
  // segments that difference is the whole load-time budget, so it matters.
  //
  // riverDistance(x, z) is computed exactly ONCE per vertex here and stashed
  // in `rds` alongside the height, then handed to BOTH terrainDisplacement
  // (for the channel carve) and groundTint (for the river-margin lush tint)
  // below — those two used to each call riverDistance(x, z) separately for
  // the same point (task 11 Part B follow-up). Same numbers, half the calls.
  const heights = new Float32Array(pos.count);
  const rds = colors ? new Float32Array(pos.count) : null;
  for (let i = 0; i < pos.count; i++) {
    const x = arr[i * 3];
    const z = arr[i * 3 + 2];
    const rd = riverDistance(x, z);
    const h = getTerrainHeight(x, z);
    heights[i] = h;
    if (rds) rds[i] = rd;
    arr[i * 3 + 1] = h;
  }
  if (colors) {
    const n = segs + 1; // PlaneGeometry row stride
    for (let i = 0; i < pos.count; i++) {
      const col = i % n;
      const row = (i / n) | 0;
      // Central difference against whichever neighbour exists at the edges
      // (one-sided there); good enough for a cosmetic tint.
      const hx = heights[i + (col < n - 1 ? 1 : 0)] - heights[i - (col > 0 ? 1 : 0)];
      const hz = heights[i + (row < segs ? n : 0)] - heights[i - (row > 0 ? n : 0)];
      groundTint(arr[i * 3], arr[i * 3 + 2], heights[i], hx, hz, rds[i]).toArray(colors, i * 3);
    }
  }
  pos.needsUpdate = true;
  if (colors) geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.y = yBase;
  mesh.receiveShadow = true;
  return mesh;
}

// ── Ground tint recipe ───────────────────────────────────────────────────────
// Static per-vertex colour so the countryside reads as farmed fields instead of
// one tiled green: a coarse field patchwork, dry ridge tops, browner slopes and
// lusher river banks. Baked once at load — zero per-frame cost. Multiplies the
// (near-white) field material's grass texture.
const _tint = new THREE.Color();
const _straw = new THREE.Color(0xb0a060);
const _brown = new THREE.Color(0x8a7a55);
const _riverLush = new THREE.Color(0x3f6a30);

// hx/hz are height differences between the grid vertices either side of (x, z)
// along X and Z (from displacedGround's finished height grid, already computed
// while displacing — no extra terrainDisplacement calls here). The grid is 4m,
// so each of hx/hz spans two 4m cells (8m), the same span the old eps=4 central
// difference used — the slope numbers below are unchanged, just cheaper to get.
//
// `rd` is the caller's already-computed riverDistance(x, z) (task 11 Part B
// follow-up) — displacedGround's vertex loop needed that value anyway for
// terrainDisplacement's channel carve, so it is passed through here instead
// of this function calling riverDistance(x, z) again for the same point.
// Task 38 Part D split: altitude straw / slope browning / river-margin
// lushness are broad, automatic responses to the terrain's own shape —
// nobody would hand-paint these across 3400m, and they should keep working
// on newly sculpted ground without anyone repainting it. Factored out of
// groundTint (below) so paintTint's LOD0 (paint) path can reuse the same
// shading terms, while groundTint itself keeps working unchanged for the
// analytic fallback, the town slab, and the coarse LOD1/stitch tiles (still
// parcel-hash-shaded — see paintTint's comment for why paint sampling stops
// at LOD0).
// Each factor is pre-scaled by the max blend amount it was always lerped by.
function shadeFactors(disp, hx, hz, rd) {
  const alt = Math.max(0, Math.min(1, disp / RIDGE_HEIGHT)) * 0.55;
  const slope = Math.min(1, Math.hypot(hx, hz) / 4) * 0.3;
  const river = rd < 30 ? (1 - rd / 30) * 0.6 : 0;
  return [alt, slope, river];
}

function groundTint(x, z, disp, hx, hz, rd, out = _tint) {
  const [i, j] = parcelAt(x, z);
  const use = landUseOf(i, j);
  out.setHex(isFarmland(x, z) ? use.colour : 0x6b6862);

  // Four-metre terrain vertices cannot carry fine furrows, but broad directional
  // bands survive the bake and make ploughed parcels read as worked ground.
  if (use.key === 'ploughed' && isFarmland(x, z)) {
    const angle = fieldAngleOf(i, j);
    const tramline = 0.5 + 0.5 * Math.sin((x * Math.cos(angle) + z * Math.sin(angle)) * 0.42);
    out.lerp(_brown, 0.08 + tramline * 0.16);
  }

  const [alt, slope, river] = shadeFactors(disp, hx, hz, rd);
  out.lerp(_straw, alt);
  out.lerp(_brown, slope);
  if (river > 0) out.lerp(_riverLush, river);

  return out;
}

// Task 38 Part A/D, second design — the surface paint layer, CPU-sampled.
//
// The first version of this sampled paint per-FRAGMENT in a patched
// MeshStandardMaterial shader (custom `shade`/`vPaintUv` varyings, a
// `#include <uv_vertex>`/`#include <color_fragment>` patch). It never got
// correctly aligned: even after re-deriving and fixing the PlaneGeometry
// rotation's UV flip (v=1 lands at local -Z, not +Z, after
// geo.rotateX(-PI/2) — confirmed against three.js's actual source), and
// fixing a view-angle-dependent fwidth() threshold bug, painted boundaries
// still didn't line up with the real hedgerows/walls, and rendering a raw
// UV/attribute gradient straight to colour (bypassing the texture entirely,
// as a diagnostic) showed large flat facets instead of the smooth per-vertex
// gradient it should have been — a rendering-pipeline-level problem this
// investigation couldn't pin down through static analysis.
//
// Given that, this now uses the SAME CPU-side lookup the debug readout panel
// already trusts (surface-tiles.js's sampleSurfaceColour/getSurfaceInfoAt —
// plain world-position math, no geometry/UV involved at all) baked into a
// per-vertex `color` attribute, exactly like groundTint/LOD1 always has.
// Trade-off: paint detail is now capped at the 1.66m vertex spacing rather
// than the 0.83m texel spacing (Part A's stated reason for wanting
// per-fragment sampling in the first place) — but it is GUARANTEED to agree
// with the readout and the real field boundaries, because it's the exact
// same code path. Revisit per-fragment sampling once this simpler,
// correctness-first version is confirmed to actually align.
function paintTint(x, z, disp, hx, hz, rd, debug, out = _tint) {
  sampleSurfaceColour(x, z, out);
  if (!debug) {
    const [alt, slope, river] = shadeFactors(disp, hx, hz, rd);
    out.lerp(_straw, alt);
    out.lerp(_brown, slope);
    if (river > 0) out.lerp(_riverLush, river);
  }
  return out;
}

function createParcelPreview() {
  const preview = new THREE.Group();
  preview.name = 'parcel-debug-preview';
  forEachParcel(SCATTER, (i, j, poly) => {
    const use = landUseOf(i, j);
    const positions = [];
    for (const [x, z] of poly) {
      positions.push(x, getTerrainHeight(x, z) + 0.8, z);
    }
    const fillPositions = [];
    for (let k = 1; k < poly.length - 1; k++) {
      for (const index of [0, k, k + 1]) {
        const [x, z] = poly[index];
          fillPositions.push(x, getTerrainHeight(x, z) + 0.8, z);
      }
    }
    const fillGeometry = new THREE.BufferGeometry();
    fillGeometry.setAttribute('position', new THREE.Float32BufferAttribute(fillPositions, 3));
    const fill = new THREE.Mesh(fillGeometry, new THREE.MeshBasicMaterial({
      color: use.colour,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
    }));
    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const line = new THREE.LineLoop(lineGeometry, new THREE.LineBasicMaterial({
      color: 0x241f18,
      depthTest: false,
    }));
    preview.add(fill, line);
  });
  preview.visible = false;
  return preview;
}

function createTerrain(group) {
  console.time('createTerrain'); // one-off load cost; watch this if segment counts grow further

  // Large countryside field (grass) — covers the whole map. 4m quads (3400/850)
  // so the river banks (task 12) and the start brow (task 14) don't facet
  // against the bright sky. One-off load cost; zero per-frame cost — it is a
  // single static draw call.
  const grassTex = createGrassTexture();
  const fieldMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    color: 0xd8d8cc,        // near-white: the per-vertex tint carries the tone
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.0,
  });
  // Task 26: the main event — the terrain field plane is ~55% of the frame,
  // so cloud shadows here are what breaks up the flat mid-distance.
  applyCloudShadow(fieldMat);
  let fallbackMesh = null;
  let terrainState = { update: () => {}, dispose: () => {} };
  if (isTerrainCacheLoaded()) {
    terrainState = createCachedTerrain(group, fieldMat);
  } else {
    fallbackMesh = displacedGround(3400, 850, fieldMat, GROUND_Y, [0, 0], true);
    group.add(fallbackMesh);
  }

  // Darker town slab under the current built-up road footprint, so the streets
  // read as a town rather than roads floating on grass. Its bounds come from
  // the live road source, with a modest margin for frontage buildings.
  const cityMat = new THREE.MeshStandardMaterial({
    color: 0x555555,
    roughness: 0.9,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  applyCloudShadow(cityMat);
  const citySegments = CITY_SIZE / 4;
  const buildCitySlab = () => displacedGround(CITY_SIZE, citySegments, cityMat, GROUND_Y + 0.04, CITY_CENTRE);
  let citySlabMesh = buildCitySlab();
  group.add(citySlabMesh);

  console.timeEnd('createTerrain');
  return {
    update: (carPosition) => terrainState.update(carPosition),
    // No-op on the analytic fallback mesh (pre-task-36 / cache load failure):
    // there's nothing addressable to rebuild, editing isn't possible there.
    rebuildTiles: (lod0Keys, lod1Keys) => terrainState.rebuildTiles?.(lod0Keys, lod1Keys),
    // Task 37: the town slab is a second, independent mesh sampling
    // getTerrainHeight once at load — it isn't one of the LOD0/LOD1 tiles
    // rebuildTiles() above knows about, so a sculpt under the town would
    // otherwise leave it floating at its stale pre-edit height. Full rebuild
    // rather than a partial one: it's a single coarse mesh (4m segments), so
    // redoing the whole thing is cheap next to the cost of tracking which
    // corner of it a stroke touched.
    rebuildCitySlab() {
      citySlabMesh.geometry.dispose();
      group.remove(citySlabMesh);
      citySlabMesh = buildCitySlab();
      group.add(citySlabMesh);
    },
    getCityFootprint: () => ({
      minX: CITY_CENTRE[0] - CITY_SIZE / 2,
      maxX: CITY_CENTRE[0] + CITY_SIZE / 2,
      minZ: CITY_CENTRE[1] - CITY_SIZE / 2,
      maxZ: CITY_CENTRE[1] + CITY_SIZE / 2,
    }),
    async reload() {
      if (!await reloadTerrainCache()) return false;
      await reloadSurfaceCache(); // task 38: paint reloads alongside height, same contract
      if (fallbackMesh) {
        fallbackMesh.geometry.dispose();
        group.remove(fallbackMesh);
        fallbackMesh = null;
      }
      terrainState.dispose();
      terrainState = createCachedTerrain(group, fieldMat);
      return true;
    },
    setSurfaceDebugOverlay: (v) => terrainState.setDebugOverlay?.(v),
  };
}

function createCachedTerrain(group, material) {
  const nearRadiusSq = 750 * 750;
  const near = [];
  const coarse = [];
  const stitches = [];

  // Debug overlay state (task 38 Part F) — LOD0 tiles are rebuilt (their
  // per-vertex colour recomputed via paintTint's debug branch) whenever this
  // toggles; see setDebugOverlay below.
  let debugPaint = false;

  for (const tile of getTerrainTiles(0)) {
    const centreX = -1700 + (tile.x + 0.5) * 425;
    const centreZ = -1700 + (tile.z + 0.5) * 425;
    const mesh = createTerrainTile(tile, material, 425, true, debugPaint);
    group.add(mesh);
    // colorCache keeps both the normal and debug colour arrays per tile —
    // computing 257² vertices × 64 tiles of paintTint is the genuinely
    // expensive part of a debug-overlay toggle (not, as first assumed, the
    // geometry rebuild), so recomputing it on every single toggle is wasted
    // work once you've already paid for it once. Keyed by the debugPaint
    // boolean; the entry for the mode just built is filled in immediately,
    // the other is filled lazily on first use in setDebugOverlay.
    near.push({ tile, mesh, x: centreX, z: centreZ, colorCache: { [debugPaint]: mesh.geometry.attributes.color.array.slice() } });
  }
  for (const tile of getTerrainTiles(1)) {
    const centreX = -1700 + (tile.x + 0.5) * 850;
    const centreZ = -1700 + (tile.z + 0.5) * 850;
    const fineCentres = [
      [centreX - 212.5, centreZ - 212.5],
      [centreX + 212.5, centreZ - 212.5],
      [centreX - 212.5, centreZ + 212.5],
      [centreX + 212.5, centreZ + 212.5],
    ];
    const mesh = createTerrainTile(tile, material, 850);
    group.add(mesh);
    coarse.push({ tile, mesh, x: centreX, z: centreZ, fineCentres });
  }
  for (const item of coarse) {
    if (item.tile.x < 3) {
      const mesh = createTerrainStitch(item.tile, 'east', material);
      group.add(mesh);
      stitches.push({ mesh, parent: item, edge: 'east' });
    }
    if (item.tile.z < 3) {
      const mesh = createTerrainStitch(item.tile, 'south', material);
      group.add(mesh);
      stitches.push({ mesh, parent: item, edge: 'south' });
    }
  }
  const update = (carPosition) => {
    const nearParents = new Set();
    for (const item of coarse) {
      const nearParent = item.fineCentres.some(([x, z]) =>
        (x - carPosition.x) ** 2 + (z - carPosition.z) ** 2 <= nearRadiusSq);
      if (nearParent) nearParents.add(`${item.tile.x},${item.tile.z}`);
      item.mesh.visible = !nearParent;
    }
    for (const stitch of stitches) stitch.mesh.visible = stitch.parent.mesh.visible;
    for (const item of near) {
      const parent = `${Math.floor(item.tile.x / 2)},${Math.floor(item.tile.z / 2)}`;
      item.mesh.visible = nearParents.has(parent);
    }
  };
  // Task 37 Part C: after a sculpt edit mutates a tile's Int16Array in place
  // (terrain-surface.js's cache is the source both this and the editor read),
  // only the touched tile's mesh — not the whole map — needs rebuilding.
  // `dispose()` above is the wrong hammer for that; this is the narrow one.
  // lod0Keys/lod1Keys are Sets of "tx,tz" strings.
  function rebuildTiles(lod0Keys, lod1Keys) {
    for (const item of near) {
      if (!lod0Keys.has(`${item.tile.x},${item.tile.z}`)) continue;
      item.mesh.geometry.dispose();
      group.remove(item.mesh);
      item.mesh = createTerrainTile(item.tile, material, 425, true, debugPaint);
      group.add(item.mesh);
      // Sculpting changes height, which shading (and hence both cached
      // colour arrays) depends on — reset the cache to just the mode this
      // rebuild recomputed; the other mode recomputes lazily next toggle.
      item.colorCache = { [debugPaint]: item.mesh.geometry.attributes.color.array.slice() };
    }
    for (const item of coarse) {
      if (!lod1Keys.has(`${item.tile.x},${item.tile.z}`)) continue;
      item.mesh.geometry.dispose();
      group.remove(item.mesh);
      item.mesh = createTerrainTile(item.tile, material, 850);
      group.add(item.mesh);
    }
    for (const stitch of stitches) {
      if (!lod1Keys.has(`${stitch.parent.tile.x},${stitch.parent.tile.z}`)) continue;
      stitch.mesh.geometry.dispose();
      group.remove(stitch.mesh);
      stitch.mesh = createTerrainStitch(stitch.parent.tile, stitch.edge, material);
      stitch.mesh.visible = stitch.parent.mesh.visible;
      group.add(stitch.mesh);
    }
    // update() runs every frame regardless of editor mode (main.js calls it
    // unconditionally), so any stale visibility on the freshly-built meshes
    // corrects itself on the very next frame — no need to reapply it here.
  }

  // Rebuilds every LOD0 tile's vertex colours with paintTint's debug branch
  // (flat material identity, no shading) — cheap enough as a one-off manual
  // toggle (64 tiles, same cost as the initial load) even though it isn't a
  // per-frame operation.
  function setDebugOverlay(v) {
    if (debugPaint === v) return;
    debugPaint = v;
    // Recolour in place from the cache (see near.push above) — no geometry
    // rebuild, and no recomputation at all past the first time each mode is
    // used. Measured: rebuilding geometry wasn't actually the expensive part
    // of this toggle, the 64 tiles × 257² vertices of paintTint/groundTint
    // calls were — caching both colour arrays turns every toggle after the
    // first into a plain typed-array copy.
    for (const item of near) {
      let colors = item.colorCache[debugPaint];
      if (!colors) {
        colors = computeTileColors(item.tile, 425, true, debugPaint);
        item.colorCache[debugPaint] = colors;
      }
      const colorAttr = item.mesh.geometry.attributes.color;
      colorAttr.array.set(colors);
      colorAttr.needsUpdate = true;
    }
  }

  return {
    update,
    rebuildTiles,
    setDebugOverlay,
    dispose() {
      for (const item of [...near, ...coarse]) {
        item.mesh.geometry.dispose();
        group.remove(item.mesh);
      }
      for (const stitch of stitches) {
        stitch.mesh.geometry.dispose();
        group.remove(stitch.mesh);
      }
    },
  };
}

function createTerrainStitch(tile, edge, material) {
  const size = 850;
  const samples = tile.samples;
  const step = size / (samples - 1);
  const width = step;
  const positions = [];
  const colors = [];
  const indices = [];
  const originX = -1700 + tile.x * size;
  const originZ = -1700 + tile.z * size;
  const addVertex = (x, z, value) => {
    positions.push(x - (originX + size / 2), value - GROUND_BASE + 0.008, z - (originZ + size / 2));
    groundTint(x, z, value - GROUND_BASE, 0, 0, riverDistance(x, z)).toArray(colors, colors.length);
    return positions.length / 3 - 1;
  };

  for (let i = 0; i < samples - 1; i++) {
    const a = i;
    const b = i + 1;
    const edgeA = edge === 'east'
      ? [originX + size, originZ + i * step, dequantizeHeight(tile.values[i * samples + samples - 1])]
      : [originX + i * step, originZ + size, dequantizeHeight(tile.values[(samples - 1) * samples + i])];
    const edgeB = edge === 'east'
      ? [originX + size, originZ + (i + 1) * step, dequantizeHeight(tile.values[(i + 1) * samples + samples - 1])]
      : [originX + (i + 1) * step, originZ + size, dequantizeHeight(tile.values[(samples - 1) * samples + i + 1])];
    const innerA = edge === 'east'
      ? [edgeA[0] - width, edgeA[1], dequantizeHeight(tile.values[a * samples + samples - 2])]
      : [edgeA[0], edgeA[1] - width, dequantizeHeight(tile.values[(samples - 2) * samples + a])];
    const innerB = edge === 'east'
      ? [edgeB[0] - width, edgeB[1], dequantizeHeight(tile.values[b * samples + samples - 2])]
      : [edgeB[0], edgeB[1] - width, dequantizeHeight(tile.values[(samples - 2) * samples + b])];
    const base = positions.length / 3;
    addVertex(...edgeA);
    addVertex(...edgeB);
    addVertex(...innerB);
    addVertex(...innerA);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.set(originX + size / 2, GROUND_Y, originZ + size / 2);
  mesh.receiveShadow = true;
  mesh.renderOrder = 1;
  return mesh;
}

// Split out of createTerrainTile so setDebugOverlay can recolour the near
// tiles WITHOUT rebuilding their geometry (PlaneGeometry construction +
// computeVertexNormals over 257² vertices was the actual cost of toggling
// the debug overlay — the height data hasn't changed, only which colour
// function runs, so redoing the geometry was pure waste).
function computeTileColors(tile, size, usePaint, debugPaint) {
  const segments = tile.samples - 1;
  const colors = new Float32Array(tile.values.length * 3);
  for (let i = 0; i < tile.values.length; i++) {
    const height = dequantizeHeight(tile.values[i]);
    const col = i % tile.samples;
    const row = (i / tile.samples) | 0;
    const x = -1700 + tile.x * size + (col / segments) * size;
    const z = -1700 + tile.z * size + (row / segments) * size;
    const left = dequantizeHeight(tile.values[row * tile.samples + Math.max(0, col - 1)]);
    const right = dequantizeHeight(tile.values[row * tile.samples + Math.min(segments, col + 1)]);
    const above = dequantizeHeight(tile.values[Math.max(0, row - 1) * tile.samples + col]);
    const below = dequantizeHeight(tile.values[Math.min(segments, row + 1) * tile.samples + col]);
    const disp = height - GROUND_BASE;
    const hx = right - left;
    const hz = below - above;
    const rd = riverDistance(x, z);
    if (usePaint) {
      paintTint(x, z, disp, hx, hz, rd, debugPaint).toArray(colors, i * 3);
    } else {
      groundTint(x, z, disp, hx, hz, rd).toArray(colors, i * 3);
    }
  }
  return colors;
}

// usePaint=true (LOD0 only, task 38 Part D) sources the `color` attribute
// from paintTint (paint data + shading) instead of groundTint (parcel-hash +
// shading) — debugPaint forwards to paintTint's flat/no-shading debug mode.
// LOD1/coarse tiles pass usePaint=false (the default) and keep groundTint.
function createTerrainTile(tile, material, size, usePaint = false, debugPaint = false) {
  const segments = tile.samples - 1;
  const geo = new THREE.PlaneGeometry(size, size, segments, segments);
  geo.rotateX(-Math.PI / 2);
  const positions = geo.attributes.position.array;
  for (let i = 0; i < tile.values.length; i++) {
    positions[i * 3 + 1] = dequantizeHeight(tile.values[i]) - GROUND_BASE;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(computeTileColors(tile, size, usePaint, debugPaint), 3));
  geo.attributes.position.needsUpdate = true;
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.set(
    -1700 + (tile.x + 0.5) * size,
    GROUND_Y,
    -1700 + (tile.z + 0.5) * size,
  );
  mesh.receiveShadow = true;
  return mesh;
}

// ── Countryside trees & bushes ───────────────────────────────────────────────
// All instanced: every trunk is one InstancedMesh, each canopy layer another,
// bushes a fourth — a handful of draw calls for the whole countryside instead
// of one per mesh. Per-instance colour keeps the natural variation.
const TREE_COUNT = 1800;
const BUSH_COUNT = 1400;
const BOUNDARY_BAND = 4.5;
const TREE_PLACEMENT = { boundary: 0.62, copse: 0.24, river: 0.10, loose: 0.04 };

const _color = new THREE.Color();

// Collect-then-bucket-then-build: placement/rejection logic is unchanged from
// before task 15, but instances land in per-cell InstancedMeshes (src/buckets.js)
// instead of one map-wide mesh each, so distance culling can actually drop the
// far field instead of submitting all 780+700 trees/bushes every frame.
function createCountrysideTrees(group, rng) {
  // Unit geometries, scaled per instance. Shared across every cell's meshes.
  const trunkGeo = new THREE.CylinderGeometry(0.12, 0.22, 1, 6);
  trunkGeo.translate(0, 0.5, 0); // base at origin so y-scale = height
  const canopyGeo = new THREE.SphereGeometry(1, 7, 7);

  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a3a2a, roughness: 0.9 });
  const canopyMatA = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
  const canopyMatB = canopyMatA.clone();
  const bushGeo = new THREE.SphereGeometry(1, 6, 6);
  const bushMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });

  const treeGrid = createBucketGrid();
  const bushGrid = createBucketGrid();

  const boundaryStats = collectBoundaries(SCATTER);
  const boundaryLengths = [];
  let boundaryTotal = 0;
  for (const edge of boundaryStats.edges) {
    boundaryTotal += Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1]);
    boundaryLengths.push(boundaryTotal);
  }
  const lowerBound = (values, target) => {
    let lo = 0;
    let hi = values.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(lo, values.length - 1);
  };
  const boundaryPoint = () => {
    const edge = boundaryStats.edges[lowerBound(boundaryLengths, rng() * boundaryTotal)];
    const length = Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1]);
    const tx = (edge.b[0] - edge.a[0]) / length;
    const tz = (edge.b[1] - edge.a[1]) / length;
    const t = rng();
    const offset = (rng() - 0.5) * BOUNDARY_BAND * 2;
    return [
      edge.a[0] + (edge.b[0] - edge.a[0]) * t - tz * offset,
      edge.a[1] + (edge.b[1] - edge.a[1]) * t + tx * offset,
    ];
  };
  const woodlandPoint = () => {
    for (let attempt = 0; attempt < 30; attempt++) {
      const [x, z] = randomInScatter(rng);
      const [i, j] = parcelAt(x, z);
      if (landUseOf(i, j).key === 'woodland') return [x, z];
    }
    return randomInScatter(rng);
  };
  const treePoint = () => {
    const roll = rng();
    if (roll < TREE_PLACEMENT.boundary && boundaryStats.edges.length) return boundaryPoint();
    if (roll < TREE_PLACEMENT.boundary + TREE_PLACEMENT.copse) return woodlandPoint();
    return randomInScatter(rng);
  };

  let placed = 0;
  let guard = 0;
  while (placed < TREE_COUNT && guard < 8000) {
    guard++;
    const [x, z] = treePoint();
    if (!clearOfWorld(x, z, 5)) continue;

    const ground = getGroundHeight(x, z);
    const trunkH = 1.8 + rng() * 2.5;
    const cs = 1.5 + rng() * 2.2;
    const cy = ground + trunkH + cs * 0.3;

    // id is stable across reloads because placement is now seeded (see
    // mulberry32 above) — same seed, same call order, same index every time.
    treeGrid.add(x, z, {
      id: `tree-${placed}`,
      x, ground, z, trunkH, cs, cy,
      yawA: rng() * Math.PI,
      yawB: rng() * Math.PI,
      offB: [(rng() - 0.5) * cs * 0.7, cs * 0.25, (rng() - 0.5) * cs * 0.7],
      colorA: 0x3a7a2a + Math.floor(rng() * 0x004400),
      colorB: 0x4a8a3a + Math.floor(rng() * 0x003300),
    });
    placed++;
  }

  treeGrid.build(group, (items) => {
    const n = items.length;
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, n);
    const canopyA = new THREE.InstancedMesh(canopyGeo, canopyMatA, n);
    const canopyB = new THREE.InstancedMesh(canopyGeo, canopyMatB, n);
    trunks.castShadow = true;
    canopyA.castShadow = true;
    canopyA.receiveShadow = true;
    canopyB.castShadow = true;

    items.forEach((it, i) => {
      composeAt(trunks, i, it.x, it.ground, it.z, 0, 1.4, it.trunkH, 1.4);
      composeAt(canopyA, i, it.x, it.cy, it.z, it.yawA, it.cs, it.cs * 0.9, it.cs);
      canopyA.setColorAt(i, _color.setHex(it.colorA));
      composeAt(
        canopyB, i,
        it.x + it.offB[0], it.cy + it.offB[1], it.z + it.offB[2],
        it.yawB, it.cs * 0.6, it.cs * 0.55, it.cs * 0.6,
      );
      canopyB.setColorAt(i, _color.setHex(it.colorB));
    });
    canopyA.instanceColor.needsUpdate = true;
    canopyB.instanceColor.needsUpdate = true;

    // Task 40: addressability without per-object meshes — the InstancedMesh
    // stays one draw call per cell/part, and instance i's id lives in a plain
    // array on userData alongside it (mirrors items' own order exactly).
    const ids = items.map((it) => it.id);
    trunks.userData.ids = ids;
    canopyA.userData.ids = ids;
    canopyB.userData.ids = ids;

    const cellGroup = new THREE.Group();
    cellGroup.add(trunks, canopyA, canopyB);
    return cellGroup;
  });

  let b = 0;
  guard = 0;
  while (b < BUSH_COUNT && guard < 5000) {
    guard++;
    const [x, z] = treePoint();
    if (!clearOfWorld(x, z, 3.5)) continue;
    const size = 0.5 + rng() * 1.0;
    bushGrid.add(x, z, {
      id: `bush-${b}`,
      x, y: getGroundHeight(x, z) + size * 0.6, z,
      yaw: rng() * Math.PI, size,
      color: 0x3a7a2a + Math.floor(rng() * 0x003300),
    });
    b++;
  }

  bushGrid.build(group, (items) => {
    const mesh = new THREE.InstancedMesh(bushGeo, bushMat, items.length);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    items.forEach((it, i) => {
      composeAt(mesh, i, it.x, it.y, it.z, it.yaw, it.size, it.size * 0.85, it.size);
      mesh.setColorAt(i, _color.setHex(it.color));
    });
    mesh.instanceColor.needsUpdate = true;
    mesh.userData.ids = items.map((it) => it.id);
    return mesh;
  });

  return { treeGrid, bushGrid };
}

// Shared crossed-quad geometry used by the card foliage below (trees, bushes,
// crop rows) — a cheap two-triangle-pair billboard shape reused across every
// alpha-carded scatter layer.
function grassTuftGeometry() {
  // Two crossed vertical quads, base on the origin, 1×1 before scaling.
  const positions = new Float32Array([
    -0.5, 0, 0,   0.5, 0, 0,   0.5, 1, 0,   -0.5, 1, 0,
    0, 0, -0.5,   0, 0, 0.5,   0, 1, 0.5,   0, 1, -0.5,
  ]);
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1]);
  const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// ── Flat card foliage — cheap mass greenery ──────────────────────────────────
// Crossed alpha-textured quads (no real geometry) scattered everywhere off the
// roads. Individually they're fakes; in the mid distance they fill the world
// out to feel grown-in. Two draw calls for ~1200 plants.
const CARD_TREES = 4500;
const CARD_BUSHES = 3200;

function createCardFoliage(group, rng) {
  const geo = grassTuftGeometry(); // same crossed-quad shape, taller textures

  const boundaryStats = collectBoundaries(SCATTER);
  const boundaryLengths = [];
  let boundaryTotal = 0;
  for (const edge of boundaryStats.edges) {
    boundaryTotal += Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1]);
    boundaryLengths.push(boundaryTotal);
  }
  const foliagePoint = () => {
    if (boundaryStats.edges.length && rng() < 0.72) {
      let lo = 0;
      let hi = boundaryLengths.length;
      const target = rng() * boundaryTotal;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (boundaryLengths[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      const edge = boundaryStats.edges[Math.min(lo, boundaryStats.edges.length - 1)];
      const length = Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1]);
      const t = rng();
      const offset = (rng() - 0.5) * 9;
      return [
        edge.a[0] + (edge.b[0] - edge.a[0]) * t - (edge.b[1] - edge.a[1]) / length * offset,
        edge.a[1] + (edge.b[1] - edge.a[1]) * t + (edge.b[0] - edge.a[0]) / length * offset,
      ];
    }
    return randomInScatter(rng);
  };

  // Collect into a bucket grid instead of one map-wide InstancedMesh, so the
  // MID-only LOD ring (src/lod.js) can drop cards both close to the car (where
  // the flatness reads) and far away (past MID) instead of drawing all ~2260
  // cards every frame regardless of distance.
  // idPrefix names the entity kind ('billboard-tree', 'billboard-bush') so
  // ids stay distinct from the real 3D tree/bush grids above, which own
  // 'tree-{i}'/'bush-{i}'. Index is the placement order within this scatter's
  // own guarded loop — stable across reloads once the point/roll sequence is
  // seeded (rng), same as every other entity in this file.
  const scatter = (count, texture, roadClear, place, idPrefix, pointGenerator = foliagePoint) => {
    const mat = new THREE.MeshStandardMaterial({
      map: texture,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
      roughness: 0.95,
      metalness: 0.0,
    });
    const grid = createBucketGrid();
    let placed = 0;
    let guard = 0;
    while (placed < count && guard < count * 12) {
      guard++;
      const [x, z] = pointGenerator();
      if (!clearOfWorld(x, z, roadClear)) continue;
      grid.add(x, z, { id: `${idPrefix}-${placed}`, ...place(x, z) });
      placed++;
    }
    grid.build(group, (items) => {
      const mesh = new THREE.InstancedMesh(geo, mat, items.length);
      mesh.receiveShadow = true;
      items.forEach((it, i) => {
        composeAt(mesh, i, it.x, it.y, it.z, it.yaw, it.sx, it.sy, it.sz);
        mesh.setColorAt(i, _color.setHex(0xffffff).offsetHSL(0, 0, it.darken));
      });
      mesh.instanceColor.needsUpdate = true;
      mesh.userData.ids = items.map((it) => it.id);
      return mesh;
    });
    return grid;
  };

  // Card trees: kept a little further off the tarmac so the flatness never
  // reads from the road; the instanced 3D trees carry the close-ups.
  const treeGrid = scatter(CARD_TREES, createTreeCardTexture(), 9, (x, z) => {
    const h = 5 + rng() * 6;
    return {
      x, y: getGroundHeight(x, z) - 0.05, z,
      yaw: rng() * Math.PI, sx: h * 0.85, sy: h, sz: h * 0.85,
      darken: -(rng() * 0.18),
    };
  }, 'billboard-tree');

  const bushGrid = scatter(CARD_BUSHES, createBushCardTexture(), 5, (x, z) => {
    const h = 1.3 + rng() * 1.4;
    return {
      x, y: getGroundHeight(x, z) - 0.05, z,
      yaw: rng() * Math.PI, sx: h * 2.1, sy: h, sz: h * 2.1,
      darken: -(rng() * 0.15),
    };
  }, 'billboard-bush');

  const cropGrid = createBucketGrid();
  const baleGrid = createBucketGrid();
  const cropMat = new THREE.MeshStandardMaterial({
    map: createGrassBladeTexture(), alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.95,
  });
  const baleGeo = new THREE.CylinderGeometry(1, 1, 1, 10);
  baleGeo.rotateZ(Math.PI / 2);
  const baleMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
  const wrappedBaleMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2c, roughness: 0.75 });

  const inside = (poly, x, z) => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i];
      const [xj, zj] = poly[j];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
    }
    return hit;
  };
  const parcelPoint = (poly) => {
    let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
    for (const [x, z] of poly) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    for (let attempt = 0; attempt < 40; attempt++) {
      const x = minX + rng() * (maxX - minX);
      const z = minZ + rng() * (maxZ - minZ);
      if (inside(poly, x, z) && clearOfWorld(x, z, 5)) return [x, z];
    }
    return null;
  };

  // The texture carries the fine stems; the lattice carries the visible field
  // direction without creating tens of thousands of single-stem instances.
  let cropCount = 0;
  forEachParcel(SCATTER, (i, j, poly) => {
    const use = landUseOf(i, j);
    if (!['cereal', 'rape', 'meadow', 'rough'].includes(use.key)) return;
    const angle = fieldAngleOf(i, j);
    const spacing = use.key === 'rough' ? 9 : use.key === 'meadow' ? 6 : 5.5;
    const [cx, cz] = poly.reduce((sum, point) => [sum[0] + point[0], sum[1] + point[1]], [0, 0]).map((v) => v / poly.length);
    for (let row = -3; row <= 3 && cropCount < 9000; row++) {
      for (let step = -12; step <= 12 && cropCount < 9000; step++) {
        const along = step * spacing + (rng() - 0.5) * spacing * 0.35;
        const across = row * spacing + (rng() - 0.5) * spacing * 0.35;
        const x = cx + Math.cos(angle) * along - Math.sin(angle) * across;
        const z = cz + Math.sin(angle) * along + Math.cos(angle) * across;
        if (!inside(poly, x, z) || !clearOfWorld(x, z, 5)) continue;
        const h = use.key === 'meadow' ? 1.2 : use.key === 'rough' ? 0.9 : 1.35;
        cropGrid.add(x, z, {
          id: `crop-${cropCount}`,
          x, z, y: getGroundHeight(x, z) - 0.03, yaw: angle,
          sx: use.key === 'rape' ? 1.5 : 1.15, sy: h, sz: 1.15,
          color: use.key === 'rape' ? 0xc3b83a : use.key === 'cereal' ? 0xc4a84d : 0x6e994e,
          colorJitter: (rng() - 0.5) * 0.08,
        });
        cropCount++;
      }
    }
  });

  let baleCount = 0;
  forEachParcel(SCATTER, (i, j, poly) => {
    if (landUseOf(i, j).key !== 'mown') return;
    const angle = fieldAngleOf(i, j);
    for (let k = 0; k < 18; k++) {
      const point = parcelPoint(poly);
      if (!point) continue;
      baleGrid.add(point[0], point[1], {
        id: `bale-${baleCount}`,
        x: point[0], z: point[1], y: getGroundHeight(point[0], point[1]) + 0.74,
        yaw: angle + (rng() - 0.5) * 0.12, wrapped: rng() < 0.12,
      });
      baleCount++;
    }
  });

  cropGrid.build(group, (items) => {
    const mesh = new THREE.InstancedMesh(geo, cropMat, items.length);
    mesh.receiveShadow = true;
    items.forEach((it, index) => {
      composeAt(mesh, index, it.x, it.y, it.z, it.yaw, it.sx, it.sy, it.sz);
      mesh.setColorAt(index, _color.setHex(it.color).offsetHSL(0, 0, it.colorJitter));
    });
    mesh.instanceColor.needsUpdate = true;
    mesh.userData.ids = items.map((it) => it.id);
    return mesh;
  });
  baleGrid.build(group, (items) => {
    const normal = items.filter((it) => !it.wrapped);
    const wrapped = items.filter((it) => it.wrapped);
    const make = (list, material) => {
      if (!list.length) return null;
      const mesh = new THREE.InstancedMesh(baleGeo, material, list.length);
      mesh.castShadow = false;
      list.forEach((it, index) => composeAt(mesh, index, it.x, it.y, it.z, it.yaw, 0.75, 1.2, 0.75));
      mesh.userData.ids = list.map((it) => it.id);
      return mesh;
    };
    const cellGroup = new THREE.Group();
    const normalMesh = make(normal, baleMat);
    const wrappedMesh = make(wrapped, wrappedBaleMat);
    if (normalMesh) cellGroup.add(normalMesh);
    if (wrappedMesh) cellGroup.add(wrappedMesh);
    return cellGroup;
  });

  console.info(`Field props: ${cropCount} crop clumps, ${baleCount} hay bales`);
  return { treeGrid, bushGrid, cropGrid, baleGrid };
}

function createFarms(group) {
  const candidates = [];
  const nearestRoad = (x, z) => {
    let best = Infinity;
    let target = null;
    for (const road of getRoadNetwork().roads) {
      for (const [rx, rz] of road.points) {
        const distance = Math.hypot(x - rx, z - rz);
        if (distance < best) { best = distance; target = [rx, rz]; }
      }
    }
    return { distance: best, target };
  };
  const slopeAt = (x, z) => {
    const dx = getGroundHeight(x + 3, z) - getGroundHeight(x - 3, z);
    const dz = getGroundHeight(x, z + 3) - getGroundHeight(x, z - 3);
    return Math.hypot(dx, dz) / 6;
  };
  forEachParcel(SCATTER, (i, j, poly) => {
    if (landUseOf(i, j).key === 'woodland') return;
    for (const [x, z] of poly) {
      const road = nearestRoad(x, z);
      if (!road.target || road.distance > 260 || slopeAt(x, z) > 0.12) continue;
      if (!clearOfWorld(x, z, 8) || Math.hypot(x, z - TOWN_CZ) < 420) continue;
      candidates.push({ x, z, road, score: road.distance + slopeAt(x, z) * 500 });
    }
  });
  candidates.sort((a, b) => a.score - b.score);
  const farms = [];
  for (const candidate of candidates) {
    if (farms.some((farm) => Math.hypot(farm.x - candidate.x, farm.z - candidate.z) < 120)) continue;
    farms.push(candidate);
    if (farms.length >= 9) break;
  }
  if (!farms.length) return;

  const houseGeo = new THREE.BoxGeometry(1, 1, 1);
  const barnGeo = new THREE.BoxGeometry(1, 1, 1);
  const roofGeo = new THREE.BoxGeometry(1, 1, 1);
  const yardGeo = new THREE.BoxGeometry(1, 1, 1);
  const trackGeo = new THREE.BoxGeometry(1, 1, 1);
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x938b78, roughness: 0.92 });
  const barnMat = new THREE.MeshStandardMaterial({ color: 0x6d604b, roughness: 0.9 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x343738, roughness: 0.85 });
  const yardMat = new THREE.MeshStandardMaterial({ color: 0x8b806d, roughness: 1 });
  const trackMat = new THREE.MeshStandardMaterial({ color: 0x76684f, roughness: 1 });
  const houses = new THREE.InstancedMesh(houseGeo, stoneMat, farms.length);
  const barns = new THREE.InstancedMesh(barnGeo, barnMat, farms.length);
  const roofs = new THREE.InstancedMesh(roofGeo, roofMat, farms.length * 2);
  const yards = new THREE.InstancedMesh(yardGeo, yardMat, farms.length);
  const tracks = new THREE.InstancedMesh(trackGeo, trackMat, farms.length);
  for (let i = 0; i < farms.length; i++) {
    const farm = farms[i];
    const angle = Math.atan2(farm.road.target[1] - farm.z, farm.road.target[0] - farm.x);
    composeAt(houses, i, farm.x, getGroundHeight(farm.x, farm.z) + 3.2, farm.z, angle, 9, 6.4, 7);
    composeAt(barns, i, farm.x + Math.cos(angle + Math.PI / 2) * 10, getGroundHeight(farm.x, farm.z) + 2.2, farm.z + Math.sin(angle + Math.PI / 2) * 10, angle, 20, 4.4, 8);
    for (let side = -1; side <= 1; side += 2) composeAt(roofs, i * 2 + (side > 0 ? 1 : 0), farm.x + side * 2.2, getGroundHeight(farm.x, farm.z) + 6.5, farm.z, angle, 9.8, 0.45, 7.8);
    composeAt(yards, i, farm.x, getGroundHeight(farm.x, farm.z) + 0.04, farm.z + 4, angle, 28, 0.08, 24);
    const trackLength = farm.road.distance;
    composeAt(tracks, i, (farm.x + farm.road.target[0]) / 2, getGroundHeight(farm.x, farm.z) - 0.01, (farm.z + farm.road.target[1]) / 2, angle, 3.5, 0.05, trackLength);
  }
  group.add(houses, barns, roofs, yards, tracks);
  console.info(`Farms: ${farms.length} farm clusters`);
}

// ── Distant hills — the horizon backdrop ─────────────────────────────────────
// A near-continuous ring of big, overlapping dome hills encircling the whole
// map, tall enough to break the flat ground/sky line from any vantage. They sit
// out near the fog's far plane, so the sunset haze washes over them and they
// dissolve into the sky — a soft, layered horizon instead of a hard edge (and
// no more little green boxes). One InstancedMesh, so the whole range is a single
// draw call.
const HILL_COUNT = 80;
const HILL_W_MAX = 740;             // widest hill

// Outer radius of the drivable world — the hill ring must start beyond this
// plus the widest hill's half-extent, or hills swallow roads.
function networkOuterRadius() {
  let max = 0;
  for (const r of getRoadNetwork().roads) {
    for (const [x, z] of r.points) max = Math.max(max, Math.hypot(x, z));
  }
  return max;
}
const HILL_INNER = networkOuterRadius() + HILL_W_MAX / 2 + 80;

function createDistantHills(group, rng) {
  // Low-poly lumpy dome; flat-shaded so it reads as faceted hillside, not a ball.
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff, // tinted per-instance below
    roughness: 0.98,
    metalness: 0.0,
    flatShading: true,
  });
  const hills = new THREE.InstancedMesh(geo, mat, HILL_COUNT);
  hills.castShadow = false;
  hills.receiveShadow = false;
  hills.frustumCulled = false;

  // Guarded placement loop — same shape as the tree/bush scatters. The ring is
  // circular but the network is not, so a hill on a short radius in one
  // direction can still catch a long road in another; reject and retry.
  const hillIds = [];
  let placed = 0;
  let guard = 0;
  while (placed < HILL_COUNT && guard < HILL_COUNT * 20) {
    guard++;
    // Even sweep around the ring (by placed slot, so rejections don't leave
    // gaps) with a little jitter, so the ridge overlaps into one continuous
    // silhouette rather than a dotted necklace.
    const ang = (placed / HILL_COUNT) * Math.PI * 2 + (rng() - 0.5) * 0.06;
    const r = HILL_INNER + rng() * 300;
    const x = Math.cos(ang) * r;
    const z = Math.sin(ang) * r;

    const w = 320 + rng() * 420;        // wide, so neighbours overlap
    const h = 95 + rng() * 150;         // low — fringe the horizon, don't tower into the dark upper sky
    const d = 260 + rng() * 360;

    // A hill's footprint is an ellipse; approximate with its larger half-extent.
    const reach = Math.max(w, d) / 2;
    if (distanceToNetwork(x, z) < reach + 40) continue;

    // Sink the dome so only its upper hillside shows above the ground contour.
    composeAt(hills, placed, x, getGroundHeight(x, z) - h * 0.40, z, rng() * Math.PI, w, h, d);
    // Deep wooded greens, kept dark + a touch desaturated so the fog haze can't
    // wash them lighter than the sky behind. Slight variation for depth.
    hills.setColorAt(placed, _color.setHex(0x3f5029).offsetHSL(
      (rng() - 0.5) * 0.04, -(rng() * 0.14), -(rng() * 0.05)));
    hillIds.push(`hill-${placed}`);
    placed++;
  }
  hills.count = placed;
  hills.instanceMatrix.needsUpdate = true;
  if (hills.instanceColor) hills.instanceColor.needsUpdate = true;
  hills.userData.ids = hillIds;
  group.add(hills);
}
