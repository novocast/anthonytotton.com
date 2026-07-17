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
  RIVER_HALF_WIDTH,
} from './terrain.js';

// ── Constants ──────────────────────────────────────────────────────────────
const GROUND_Y = GROUND_BASE;   // terrain base height (shared)
const MAP_HALF = 900;           // scatter scenery within this half-extent
// The town sits to the north of the start point; bias scenery/hills that way.
const TOWN_CZ = -480;

// Keep scenery off the tarmac AND out of the river (with a little bank margin).
function clearOfWorld(x, z, roadClear) {
  if (distanceToNetwork(x, z) < roadClear) return false;
  if (riverDistance(x, z) < RIVER_HALF_WIDTH + 6) return false;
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
  createCountrysideTrees(env);
  createCardFoliage(env);
  createDistantHills(env);
  createStartWall(env);
  createVergeShrubs(env);
  const grass = createGrassRing(env);

  scene.add(env);
  return {
    group: env,
    update(carPosition) {
      grass.update(carPosition);
    },
  };
}

// ── Base terrain (grass field + darker town slab) ───────────────────────────
// Both are subdivided planes displaced by the shared height field, so the whole
// world rolls smoothly. Their vertices land on a common 4m grid (centred on the
// origin) so, where they overlap, the two surfaces stay parallel — a small lift
// + polygon offset on the slab then keeps them from z-fighting.
function displacedGround(size, segs, material, yBase, centre = [0, 0]) {
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);           // into the XZ plane, +Y up
  geo.translate(centre[0], 0, centre[1]);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, terrainDisplacement(pos.getX(i), pos.getZ(i)));
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.y = yBase;
  mesh.receiveShadow = true;
  return mesh;
}

function createTerrain(group) {
  // Large countryside field (grass) — covers the whole map. 4m grid.
  const grassTex = createGrassTexture();
  const fieldMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    color: 0x7a9a5a,
    roughness: 0.95,
    metalness: 0.0,
  });
  group.add(displacedGround(2400, 280, fieldMat, GROUND_Y));

  // Darker town slab under the town road grid, so the streets read as a
  // built-up area rather than roads floating on grass. Same 4m grid, lifted a
  // touch and polygon-offset so it never fights the field beneath it.
  const cityMat = new THREE.MeshStandardMaterial({
    color: 0x555555,
    roughness: 0.9,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  group.add(displacedGround(720, 180, cityMat, GROUND_Y + 0.04, [0, -510]));
}

// ── Countryside trees & bushes ───────────────────────────────────────────────
// All instanced: every trunk is one InstancedMesh, each canopy layer another,
// bushes a fourth — a handful of draw calls for the whole countryside instead
// of one per mesh. Per-instance colour keeps the natural variation.
const TREE_COUNT = 420;
const BUSH_COUNT = 380;

const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _color = new THREE.Color();

function composeAt(mesh, i, x, y, z, yaw, sx, sy, sz) {
  _quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  _mat4.compose(new THREE.Vector3(x, y, z), _quat, new THREE.Vector3(sx, sy, sz));
  mesh.setMatrixAt(i, _mat4);
}

function createCountrysideTrees(group) {
  // Unit geometries, scaled per instance.
  const trunkGeo = new THREE.CylinderGeometry(0.12, 0.22, 1, 6);
  trunkGeo.translate(0, 0.5, 0); // base at origin so y-scale = height
  const canopyGeo = new THREE.SphereGeometry(1, 7, 7);

  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a3a2a, roughness: 0.9 });
  const canopyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });

  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, TREE_COUNT);
  const canopyA = new THREE.InstancedMesh(canopyGeo, canopyMat, TREE_COUNT);
  const canopyB = new THREE.InstancedMesh(canopyGeo, canopyMat.clone(), TREE_COUNT);
  trunks.castShadow = true;
  canopyA.castShadow = true;
  canopyA.receiveShadow = true;
  canopyB.castShadow = true;

  let placed = 0;
  let guard = 0;
  while (placed < TREE_COUNT && guard < 8000) {
    guard++;
    const x = (Math.random() - 0.5) * 2 * MAP_HALF;
    const z = (Math.random() - 0.5) * 2 * MAP_HALF;
    if (!clearOfWorld(x, z, 5)) continue;

    const ground = terrainHeight(x, z);
    const trunkH = 1.8 + Math.random() * 2.5;
    const cs = 1.5 + Math.random() * 2.2;
    const cy = ground + trunkH + cs * 0.3;

    composeAt(trunks, placed, x, ground, z, 0, 1.4, trunkH, 1.4);

    composeAt(canopyA, placed, x, cy, z, Math.random() * Math.PI, cs, cs * 0.9, cs);
    canopyA.setColorAt(placed, _color.setHex(0x3a7a2a + Math.floor(Math.random() * 0x004400)));

    composeAt(
      canopyB, placed,
      x + (Math.random() - 0.5) * cs * 0.7,
      cy + cs * 0.25,
      z + (Math.random() - 0.5) * cs * 0.7,
      Math.random() * Math.PI,
      cs * 0.6, cs * 0.55, cs * 0.6,
    );
    canopyB.setColorAt(placed, _color.setHex(0x4a8a3a + Math.floor(Math.random() * 0x003300)));

    placed++;
  }
  trunks.count = canopyA.count = canopyB.count = placed;
  group.add(trunks, canopyA, canopyB);

  // Bushes — one more instanced mesh.
  const bushGeo = new THREE.SphereGeometry(1, 6, 6);
  const bushMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  const bushes = new THREE.InstancedMesh(bushGeo, bushMat, BUSH_COUNT);
  bushes.castShadow = true;
  bushes.receiveShadow = true;

  let b = 0;
  guard = 0;
  while (b < BUSH_COUNT && guard < 5000) {
    guard++;
    const x = (Math.random() - 0.5) * 2 * MAP_HALF;
    const z = (Math.random() - 0.5) * 2 * MAP_HALF;
    if (!clearOfWorld(x, z, 3.5)) continue;
    const size = 0.5 + Math.random() * 1.0;
    composeAt(bushes, b, x, terrainHeight(x, z) + size * 0.6, z, Math.random() * Math.PI, size, size * 0.85, size);
    bushes.setColorAt(b, _color.setHex(0x3a7a2a + Math.floor(Math.random() * 0x003300)));
    b++;
  }
  bushes.count = b;
  group.add(bushes);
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
      if (riverDistance(x, z) < RIVER_HALF_WIDTH + 4) continue;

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
// road. Instanced stone blocks follow the baked start lane (the road whose
// first point is furthest south) for its first stretch off the ridge.
const WALL_LENGTH = 170;   // metres of wall from the start
const WALL_SPACING = 2.25; // block pitch

function createStartWall(group) {
  const roads = getRoadNetwork().roads;
  let lane = roads[0];
  for (const r of roads) {
    if (r.points[0][1] > lane.points[0][1]) lane = r;
  }
  if (lane.points[0][1] < 250) return; // start lane missing — nothing to line

  const count = Math.ceil(WALL_LENGTH / WALL_SPACING);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  const wall = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, count);
  wall.castShadow = true;
  wall.receiveShadow = true;

  const offset = lane.width / 2 + 3.2; // set back off the verge, west side
  let placed = 0;
  let along = 0;
  let next = 0;
  const pts = lane.points;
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
const CARD_TREES = 500;
const CARD_BUSHES = 700;

function createCardFoliage(group) {
  const geo = grassTuftGeometry(); // same crossed-quad shape, taller textures

  const scatter = (count, texture, roadClear, place) => {
    const mat = new THREE.MeshStandardMaterial({
      map: texture,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
      roughness: 0.95,
      metalness: 0.0,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.receiveShadow = true;
    let placed = 0;
    let guard = 0;
    while (placed < count && guard < count * 12) {
      guard++;
      const x = (Math.random() - 0.5) * 2 * MAP_HALF;
      const z = (Math.random() - 0.5) * 2 * MAP_HALF;
      if (!clearOfWorld(x, z, roadClear)) continue;
      place(mesh, placed, x, z);
      placed++;
    }
    mesh.count = placed;
    group.add(mesh);
  };

  // Card trees: kept a little further off the tarmac so the flatness never
  // reads from the road; the instanced 3D trees carry the close-ups.
  scatter(CARD_TREES, createTreeCardTexture(), 9, (mesh, i, x, z) => {
    const h = 5 + Math.random() * 6;
    composeAt(mesh, i, x, terrainHeight(x, z) - 0.05, z, Math.random() * Math.PI, h * 0.85, h, h * 0.85);
    mesh.setColorAt(i, _color.setHex(0xffffff).offsetHSL(0, 0, -(Math.random() * 0.18)));
  });

  scatter(CARD_BUSHES, createBushCardTexture(), 5, (mesh, i, x, z) => {
    const h = 1.3 + Math.random() * 1.4;
    composeAt(mesh, i, x, terrainHeight(x, z) - 0.05, z, Math.random() * Math.PI, h * 2.1, h, h * 2.1);
    mesh.setColorAt(i, _color.setHex(0xffffff).offsetHSL(0, 0, -(Math.random() * 0.15)));
  });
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
  const shrubs = new THREE.InstancedMesh(geo, mat, VERGE_MAX);
  shrubs.castShadow = true;
  shrubs.receiveShadow = true;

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
          if (riverDistance(x, z) < RIVER_HALF_WIDTH + 6) continue;
          const s = 0.7 + Math.random() * 1.6;
          composeAt(shrubs, placed, x, terrainHeight(x, z) + s * 0.55, z,
            Math.random() * Math.PI, s * (0.9 + Math.random() * 0.5), s * 0.75, s);
          shrubs.setColorAt(placed, _color.setHex(0x3f7a2e).offsetHSL(
            (Math.random() - 0.5) * 0.04, (Math.random() - 0.5) * 0.15, (Math.random() - 0.5) * 0.1));
          placed++;
          if (placed >= VERGE_MAX) break;
        }
        t += VERGE_SPACING * (0.7 + Math.random() * 0.7);
      }
      carry = t - segLen;
    }
  }
  shrubs.count = placed;
  group.add(shrubs);
}

// ── Distant hills / scenery ────────────────────────────────────────────────
function createDistantHills(group) {
  // Gentle rolling hills at the edges using long, low meshes
  const hillMat = new THREE.MeshStandardMaterial({
    color: 0x6a8a4a,
    roughness: 0.95,
    metalness: 0.0,
    flatShading: true,
  });

  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2;
    const dist = 760 + Math.random() * 220;
    const hw = 90 + Math.random() * 120;
    const hh = 10 + Math.random() * 18;
    const hd = 30 + Math.random() * 45;

    const hx = Math.cos(angle) * dist;
    const hz = TOWN_CZ + Math.sin(angle) * dist; // ring the town, not the origin
    const hill = new THREE.Mesh(
      new THREE.BoxGeometry(hw, hh, hd),
      hillMat
    );
    hill.position.set(
      hx,
      terrainHeight(hx, hz) + hh / 2 - 1,
      hz
    );
    hill.rotation.y = Math.random() * Math.PI;
    hill.receiveShadow = true;
    group.add(hill);
  }
}
