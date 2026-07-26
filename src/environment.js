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
  terrainDisplacement,
  terrainHeight,
  riverDistance,
  riverHalfWidth,
  RIDGE_HEIGHT,
  quayWeight,
  onCrossingCorridor,
  START_X,
  START_Z,
} from './terrain.js';
import { composeAt } from './instancing.js';
import { createBucketGrid } from './buckets.js';
import { LOD } from './lod.js';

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

function randomInScatter() {
  return [
    SCATTER.minX + Math.random() * (SCATTER.maxX - SCATTER.minX),
    SCATTER.minZ + Math.random() * (SCATTER.maxZ - SCATTER.minZ),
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

  createTerrain(env);
  const { treeGrid, bushGrid } = createCountrysideTrees(env);
  const { treeGrid: cardTreeGrid, bushGrid: cardBushGrid } = createCardFoliage(env);
  createDistantHills(env);
  createStartWall(env);
  const vergeGrid = createVergeShrubs(env);
  const grass = createGrassRing(env);

  scene.add(env);
  return {
    group: env,
    // Every bucketed layer states its LOD ring (src/lod.js) here rather than
    // carrying its own private distance constant. ~168 cells x 5 grids is a
    // few hundred distance checks per frame — microseconds, not worth a
    // quadtree.
    update(carPosition) {
      grass.update(carPosition);
      treeGrid.update(carPosition, { max: LOD.MID });
      bushGrid.update(carPosition, { max: LOD.MID });
      // Card foliage is deliberately excluded from NEAR — its flatness reads
      // up close, so the real 3D trees/bushes carry the close-ups instead.
      cardTreeGrid.update(carPosition, { min: LOD.NEAR, max: LOD.MID });
      cardBushGrid.update(carPosition, { min: LOD.NEAR, max: LOD.MID });
      vergeGrid.update(carPosition, { max: LOD.MID });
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
    const h = terrainDisplacement(x, z, rd);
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
const MEADOWS = [0x6f8f4a, 0x7d9850, 0x5e8442, 0x869a58];

// Cheap deterministic 2D hash → [0,1).
function hash2(i, j) {
  const s = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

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
function groundTint(x, z, disp, hx, hz, rd, out = _tint) {
  // Field patchwork: coarse ~75×80m cells each pick a meadow tone.
  const pick = Math.floor(hash2(Math.floor(x / 75), Math.floor(z / 80)) * MEADOWS.length);
  out.setHex(MEADOWS[pick]);

  // Altitude: dry straw as the ground climbs toward the ridge top.
  const alt = Math.max(0, Math.min(1, disp / RIDGE_HEIGHT));
  out.lerp(_straw, alt * 0.7);

  // Slope: steeper ground reads a touch browner/thinner.
  const slope = Math.min(1, Math.hypot(hx, hz) / 4);
  out.lerp(_brown, slope * 0.3);

  // River margin: darker, lusher within ~30m of the water.
  if (rd < 30) out.lerp(_riverLush, (1 - rd / 30) * 0.6);

  return out;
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
  group.add(displacedGround(3400, 850, fieldMat, GROUND_Y, [0, 0], true));

  // Darker town slab under the town road grid, so the streets read as a
  // built-up area rather than roads floating on grass. Same 4m grid, lifted a
  // touch and polygon-offset so it never fights the field beneath it. Centred
  // on -512 (= 4×128), not -510, so its vertices actually land on the field's
  // 4m grid instead of sitting 2m out of phase with it.
  const cityMat = new THREE.MeshStandardMaterial({
    color: 0x555555,
    roughness: 0.9,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  group.add(displacedGround(720, 180, cityMat, GROUND_Y + 0.04, [0, -512]));

  console.timeEnd('createTerrain');
}

// ── Countryside trees & bushes ───────────────────────────────────────────────
// All instanced: every trunk is one InstancedMesh, each canopy layer another,
// bushes a fourth — a handful of draw calls for the whole countryside instead
// of one per mesh. Per-instance colour keeps the natural variation.
const TREE_COUNT = 780;
const BUSH_COUNT = 700;

const _color = new THREE.Color();

// Collect-then-bucket-then-build: placement/rejection logic is unchanged from
// before task 15, but instances land in per-cell InstancedMeshes (src/buckets.js)
// instead of one map-wide mesh each, so distance culling can actually drop the
// far field instead of submitting all 780+700 trees/bushes every frame.
function createCountrysideTrees(group) {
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

  let placed = 0;
  let guard = 0;
  while (placed < TREE_COUNT && guard < 8000) {
    guard++;
    const [x, z] = randomInScatter();
    if (!clearOfWorld(x, z, 5)) continue;

    const ground = terrainHeight(x, z);
    const trunkH = 1.8 + Math.random() * 2.5;
    const cs = 1.5 + Math.random() * 2.2;
    const cy = ground + trunkH + cs * 0.3;

    treeGrid.add(x, z, {
      x, ground, z, trunkH, cs, cy,
      yawA: Math.random() * Math.PI,
      yawB: Math.random() * Math.PI,
      offB: [(Math.random() - 0.5) * cs * 0.7, cs * 0.25, (Math.random() - 0.5) * cs * 0.7],
      colorA: 0x3a7a2a + Math.floor(Math.random() * 0x004400),
      colorB: 0x4a8a3a + Math.floor(Math.random() * 0x003300),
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

    const cellGroup = new THREE.Group();
    cellGroup.add(trunks, canopyA, canopyB);
    return cellGroup;
  });

  let b = 0;
  guard = 0;
  while (b < BUSH_COUNT && guard < 5000) {
    guard++;
    const [x, z] = randomInScatter();
    if (!clearOfWorld(x, z, 3.5)) continue;
    const size = 0.5 + Math.random() * 1.0;
    bushGrid.add(x, z, {
      x, y: terrainHeight(x, z) + size * 0.6, z,
      yaw: Math.random() * Math.PI, size,
      color: 0x3a7a2a + Math.floor(Math.random() * 0x003300),
    });
    b++;
  }

  bushGrid.build(group, (items) => {
    const mesh = new THREE.InstancedMesh(bushGeo, bushMat, items.length);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    items.forEach((it, i) => {
      composeAt(mesh, i, it.x, it.y, it.z, it.yaw, it.size, it.size * 0.85, it.size);
      mesh.setColorAt(i, _color.setHex(it.color));
    });
    mesh.instanceColor.needsUpdate = true;
    return mesh;
  });

  return { treeGrid, bushGrid };
}

// ── Near-field grass ring ────────────────────────────────────────────────────
// Dense alpha-carded grass tufts that only exist within GRASS_RADIUS of the
// car. Instances that fall too far behind are recycled to fresh spots near the
// car (checked a slice per frame), so the immediate frame is always lush while
// the far field stays bare — the fog and distance hide the transition.
const GRASS_COUNT = 3000;
const GRASS_RADIUS = 70;
const GRASS_CHECKS_PER_FRAME = 120;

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

function createGrassRing(group) {
  const mat = new THREE.MeshStandardMaterial({
    map: createGrassBladeTexture(),
    alphaTest: 0.4,
    side: THREE.DoubleSide,
    roughness: 0.9,
    metalness: 0.0,
  });
  const mesh = new THREE.InstancedMesh(grassTuftGeometry(), mat, GRASS_COUNT);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false; // instances span the whole ring; skip the box test
  group.add(mesh);

  // Track instance XZ so recycling checks don't have to decompose matrices.
  const px = new Float32Array(GRASS_COUNT);
  const pz = new Float32Array(GRASS_COUNT);
  let seeded = false;
  let cursor = 0;

  function placeInstance(i, cx, cz) {
    // A few attempts to land off the tarmac and out of the river; keep the old
    // spot on failure (it gets rechecked next round).
    for (let a = 0; a < 4; a++) {
      const ang = Math.random() * Math.PI * 2;
      const r = 3 + Math.sqrt(Math.random()) * (GRASS_RADIUS - 3);
      const x = cx + Math.cos(ang) * r;
      const z = cz + Math.sin(ang) * r;
      if (distanceToNetwork(x, z) < 0.8) continue;
      if (riverDistance(x, z) < riverHalfWidth(x) + 4) continue;
      if (quayWeight(x, z) > 0.25) continue; // no meadow tufts on the paved quayside

      const s = 0.5 + Math.random() * 0.9;
      composeAt(mesh, i, x, terrainHeight(x, z) - 0.02, z, Math.random() * Math.PI, s, s * (0.6 + Math.random() * 0.5), s);
      // Tint: meadow greens with the odd sun-dried straw tuft.
      const straw = Math.random() < 0.15;
      mesh.setColorAt(i, _color.setHex(straw ? 0xb5a05a : 0x6a9a4a).offsetHSL(0, 0, (Math.random() - 0.5) * 0.08));
      px[i] = x;
      pz[i] = z;
      return true;
    }
    return false;
  }

  return {
    update(carPosition) {
      const cx = carPosition.x;
      const cz = carPosition.z;

      if (!seeded) {
        // First frame: scatter the whole ring around wherever the car starts.
        for (let i = 0; i < GRASS_COUNT; i++) placeInstance(i, cx, cz);
        seeded = true;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        return;
      }

      // Round-robin slice: recycle any instance that has fallen behind.
      let moved = false;
      for (let n = 0; n < GRASS_CHECKS_PER_FRAME; n++) {
        const i = cursor;
        cursor = (cursor + 1) % GRASS_COUNT;
        const dx = px[i] - cx;
        const dz = pz[i] - cz;
        if (dx * dx + dz * dz > (GRASS_RADIUS + 10) * (GRASS_RADIUS + 10)) {
          if (placeInstance(i, cx, cz)) moved = true;
        }
      }
      if (moved) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    },
  };
}

// ── Dry-stone wall along the start lane ──────────────────────────────────────
// The inspo shot has a weathered wall running down the left of the hilltop
// road. Instanced stone blocks hug the lane the car actually spawns on — the
// road passing closest to the start point — walking from the spawn toward the
// bridge (downhill, north) so the wall tracks the real opening curve.
// START_X/START_Z now come from terrain.js (task 14 Part B) — no more
// hand-duplicated copy to drift out of sync with main.js.
const WALL_LENGTH = 400;   // metres of wall from the start — raised (task 14
                           // Part E) so it still tracks the lane down through
                           // the switchbacks instead of stopping partway down.
const WALL_SPACING = 2.25; // block pitch

function createStartWall(group) {
  const roads = getRoadNetwork().roads;
  // Find the lane the car spawns on: the road (and the point on it) nearest the
  // start. The spawn lane is part of a longer loop, so we anchor on the closest
  // point rather than a road's endpoint.
  let lane = null;
  let si = 0;
  let best = Infinity;
  for (const r of roads) {
    r.points.forEach((p, k) => {
      const d = Math.hypot(p[0] - START_X, p[1] - START_Z);
      if (d < best) { best = d; lane = r; si = k; }
    });
  }
  if (!lane || best > 20) return; // no lane at the start — nothing to line

  // Order the lane's points from the spawn heading toward the bridge (whichever
  // neighbour runs more north / lower z), then follow that run for WALL_LENGTH.
  const src = lane.points;
  const forward = (si < src.length - 1 && (si === 0 || src[si + 1][1] < src[si - 1][1])) ? 1 : -1;
  const pts = [];
  for (let k = si; k >= 0 && k < src.length; k += forward) pts.push(src[k]);

  const count = Math.ceil(WALL_LENGTH / WALL_SPACING);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  const wall = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, count);
  wall.castShadow = true;
  wall.receiveShadow = true;

  const offset = lane.width / 2 + 3.2; // set back off the verge, west side
  let placed = 0;
  let along = 0;
  let next = 0;
  for (let i = 0; i < pts.length - 1 && placed < count; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const segLen = Math.hypot(bx - ax, bz - az);
    if (segLen < 1e-4) continue;
    const dx = (bx - ax) / segLen;
    const dz = (bz - az) / segLen;
    while (next <= along + segLen && placed < count) {
      const t = next - along;
      // Left of the direction of travel (the lane runs north, so this is west).
      const x = ax + dx * t - (-dz) * offset;
      const z = az + dz * t - dx * offset;
      const h = 0.75 + Math.random() * 0.3;
      composeAt(
        wall, placed,
        x, terrainHeight(x, z) + h / 2 - 0.12, z,
        Math.atan2(-dz, dx) + (Math.random() - 0.5) * 0.08, // long axis along the lane
        WALL_SPACING + 0.15, h, 0.55,
      );
      wall.setColorAt(placed, _color.setHex(0x8a8278).offsetHSL(0, 0, (Math.random() - 0.5) * 0.12));
      placed++;
      next += WALL_SPACING;
    }
    along += segLen;
    if (along > WALL_LENGTH) break;
  }
  wall.count = placed;
  group.add(wall);
}

// ── Flat card foliage — cheap mass greenery ──────────────────────────────────
// Crossed alpha-textured quads (no real geometry) scattered everywhere off the
// roads. Individually they're fakes; in the mid distance they fill the world
// out to feel grown-in. Two draw calls for ~1200 plants.
const CARD_TREES = 950;
const CARD_BUSHES = 1310;

function createCardFoliage(group) {
  const geo = grassTuftGeometry(); // same crossed-quad shape, taller textures

  // Collect into a bucket grid instead of one map-wide InstancedMesh, so the
  // MID-only LOD ring (src/lod.js) can drop cards both close to the car (where
  // the flatness reads) and far away (past MID) instead of drawing all ~2260
  // cards every frame regardless of distance.
  const scatter = (count, texture, roadClear, place) => {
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
      const [x, z] = randomInScatter();
      if (!clearOfWorld(x, z, roadClear)) continue;
      grid.add(x, z, place(x, z));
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
      return mesh;
    });
    return grid;
  };

  // Card trees: kept a little further off the tarmac so the flatness never
  // reads from the road; the instanced 3D trees carry the close-ups.
  const treeGrid = scatter(CARD_TREES, createTreeCardTexture(), 9, (x, z) => {
    const h = 5 + Math.random() * 6;
    return {
      x, y: terrainHeight(x, z) - 0.05, z,
      yaw: Math.random() * Math.PI, sx: h * 0.85, sy: h, sz: h * 0.85,
      darken: -(Math.random() * 0.18),
    };
  });

  const bushGrid = scatter(CARD_BUSHES, createBushCardTexture(), 5, (x, z) => {
    const h = 1.3 + Math.random() * 1.4;
    return {
      x, y: terrainHeight(x, z) - 0.05, z,
      yaw: Math.random() * Math.PI, sx: h * 2.1, sy: h, sz: h * 2.1,
      darken: -(Math.random() * 0.15),
    };
  });

  return { treeGrid, bushGrid };
}

// ── Verge shrubs — hedgerow clumps lining every road ─────────────────────────
// One instanced mesh of squashed spheres walked along the whole network, set
// back off the tarmac at loose, jittered spacing. Makes the roadsides read as
// grown-in countryside rather than tarmac laid across an empty field.
const VERGE_SPACING = 13;
const VERGE_MAX = 700;

function createVergeShrubs(group) {
  const geo = new THREE.SphereGeometry(1, 6, 5);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  const grid = createBucketGrid();

  let placed = 0;
  for (const road of getRoadNetwork().roads) {
    const pts = road.points;
    let carry = VERGE_SPACING * 0.5;
    for (let i = 0; i < pts.length - 1 && placed < VERGE_MAX; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 1e-4) continue;
      const dx = (bx - ax) / segLen;
      const dz = (bz - az) / segLen;
      let t = carry;
      while (t < segLen && placed < VERGE_MAX) {
        for (const side of [1, -1]) {
          if (Math.random() < 0.45) continue; // loose, natural gaps
          const off = road.width / 2 + 3.5 + Math.random() * 6;
          const x = ax + dx * t + -dz * side * off;
          const z = az + dz * t + dx * side * off;
          if (distanceToNetwork(x, z) < 2) continue;         // clear of crossings
          if (riverDistance(x, z) < riverHalfWidth(x) + 6) continue;
          if (quayWeight(x, z) > 0.25) continue;             // no hedgerow clumps on the quay
          const s = 0.7 + Math.random() * 1.6;
          grid.add(x, z, {
            x, y: terrainHeight(x, z) + s * 0.55, z,
            sx: s * (0.9 + Math.random() * 0.5), sy: s * 0.75, sz: s,
            yaw: Math.random() * Math.PI,
            color: new THREE.Color(0x3f7a2e).offsetHSL(
              (Math.random() - 0.5) * 0.04, (Math.random() - 0.5) * 0.15, (Math.random() - 0.5) * 0.1).getHex(),
          });
          placed++;
          if (placed >= VERGE_MAX) break;
        }
        t += VERGE_SPACING * (0.7 + Math.random() * 0.7);
      }
      carry = t - segLen;
    }
  }

  grid.build(group, (items) => {
    const shrubs = new THREE.InstancedMesh(geo, mat, items.length);
    shrubs.castShadow = true;
    shrubs.receiveShadow = true;
    items.forEach((it, i) => {
      composeAt(shrubs, i, it.x, it.y, it.z, it.yaw, it.sx, it.sy, it.sz);
      shrubs.setColorAt(i, _color.setHex(it.color));
    });
    shrubs.instanceColor.needsUpdate = true;
    return shrubs;
  });

  return grid;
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

function createDistantHills(group) {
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
  let placed = 0;
  let guard = 0;
  while (placed < HILL_COUNT && guard < HILL_COUNT * 20) {
    guard++;
    // Even sweep around the ring (by placed slot, so rejections don't leave
    // gaps) with a little jitter, so the ridge overlaps into one continuous
    // silhouette rather than a dotted necklace.
    const ang = (placed / HILL_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.06;
    const r = HILL_INNER + Math.random() * 300;
    const x = Math.cos(ang) * r;
    const z = Math.sin(ang) * r;

    const w = 320 + Math.random() * 420;        // wide, so neighbours overlap
    const h = 95 + Math.random() * 150;         // low — fringe the horizon, don't tower into the dark upper sky
    const d = 260 + Math.random() * 360;

    // A hill's footprint is an ellipse; approximate with its larger half-extent.
    const reach = Math.max(w, d) / 2;
    if (distanceToNetwork(x, z) < reach + 40) continue;

    // Sink the dome so only its upper hillside shows above the ground contour.
    composeAt(hills, placed, x, terrainHeight(x, z) - h * 0.40, z, Math.random() * Math.PI, w, h, d);
    // Deep wooded greens, kept dark + a touch desaturated so the fog haze can't
    // wash them lighter than the sky behind. Slight variation for depth.
    hills.setColorAt(placed, _color.setHex(0x3f5029).offsetHSL(
      (Math.random() - 0.5) * 0.04, -(Math.random() * 0.14), -(Math.random() * 0.05)));
    placed++;
  }
  hills.count = placed;
  hills.instanceMatrix.needsUpdate = true;
  if (hills.instanceColor) hills.instanceColor.needsUpdate = true;
  group.add(hills);
}
