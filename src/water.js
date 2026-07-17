import * as THREE from 'three';
import { createWaterNormalTexture, createSkyEnvMap } from './textures.js';
import {
  RIVER_CENTERLINE,
  RIVER_HALF_WIDTH,
  WATER_Y,
  GROUND_BASE,
  BRIDGE_X,
  BRIDGE_Z,
  BRIDGE_SPAN,
  BRIDGE_HALF_X,
  bridgeDeckHeight,
  terrainHeight,
  terrainDisplacement,
} from './terrain.js';

/**
 * The river + the bridge that crosses it, plus quayside roads along the banks.
 *
 * The river is a wide, deep, flat ribbon following the meandering centreline in
 * terrain.js (which carves the valley it sits in). The bridge is a flat, gently
 * arched deck lifted high along the x=0 corridor — its top matches
 * terrainHeight(0, z) there, so the baked road tarmac lands on it — and it
 * towers over the low water on tall piers. Quayside embankment roads hug each
 * bank down at valley-floor level and pass beneath the bridge deck.
 */

// Perpendicular offset of a centreline polyline by `d` (left normal positive).
function offsetLine(line, d) {
  const out = [];
  for (let i = 0; i < line.length; i++) {
    const [x, z] = line[i];
    const prev = line[i - 1] || line[i];
    const next = line[i + 1] || line[i];
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    out.push([x + (-tz) * d, z + tx * d]);
  }
  return out;
}

// Generic flat ribbon following a centreline, each vertex at height fn(x, z).
function ribbon(centreline, halfWidth, heightFn, uvScale = 40) {
  const positions = [];
  const uvs = [];
  const indices = [];
  let cumLen = 0;
  for (let i = 0; i < centreline.length; i++) {
    const [x, z] = centreline[i];
    const prev = centreline[i - 1] || centreline[i];
    const next = centreline[i + 1] || centreline[i];
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const nx = -tz, nz = tx;
    if (i > 0) cumLen += Math.hypot(x - centreline[i - 1][0], z - centreline[i - 1][1]);
    const v = cumLen / uvScale;
    const lx = x + nx * halfWidth, lz = z + nz * halfWidth;
    const rx = x - nx * halfWidth, rz = z - nz * halfWidth;
    positions.push(lx, heightFn(lx, lz), lz); uvs.push(0, v);
    positions.push(rx, heightFn(rx, rz), rz); uvs.push(1, v);
    if (i > 0) {
      const b = (i - 1) * 2;
      indices.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Ground height WITHOUT the bridge lift — used to keep the quaysides low so they
// stay at the water's edge and duck beneath the deck.
function bankHeight(x, z) {
  return GROUND_BASE + terrainDisplacement(x, z);
}

// ── River ribbon: a wide flat strip following the centreline at WATER_Y ──────
function buildRiver(group) {
  const geo = ribbon(RIVER_CENTERLINE, RIVER_HALF_WIDTH, () => WATER_Y, 60);

  const normalMap = createWaterNormalTexture();
  normalMap.repeat.set(8, 60);
  const envMap = createSkyEnvMap();

  const mat = new THREE.MeshStandardMaterial({
    color: 0x244f6d,
    roughness: 0.06,
    metalness: 0.5,
    envMap,
    envMapIntensity: 1.15,
    normalMap,
    normalScale: new THREE.Vector2(0.45, 0.45),
    transparent: true,
    opacity: 0.88,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  group.add(mesh);
  return normalMap;
}

// ── Quayside embankment roads along both banks, ducking under the bridge ──────
function buildQuays(group) {
  const off = RIVER_HALF_WIDTH + 5;         // just outside the water line
  const north = offsetLine(RIVER_CENTERLINE, off);
  const south = offsetLine(RIVER_CENTERLINE, -off);
  const mat = new THREE.MeshStandardMaterial({ color: 0x40403f, roughness: 0.9, metalness: 0.0 });
  for (const line of [north, south]) {
    const geo = ribbon(line, 3.5, (x, z) => bankHeight(x, z) + 0.06, 16);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
}

// ── Bridge structure (deck slab + railings + tall piers) ─────────────────────
function buildBridge(group) {
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x8a8378, roughness: 0.85, metalness: 0.05 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0x3a3a40, roughness: 0.5, metalness: 0.6 });
  const pierMat = new THREE.MeshStandardMaterial({ color: 0x6f6a60, roughness: 0.9, metalness: 0.05 });

  const z0 = BRIDGE_Z - BRIDGE_SPAN;
  const z1 = BRIDGE_Z + BRIDGE_SPAN;
  const step = 4;
  const deckHalf = BRIDGE_HALF_X + 1.5;

  // Deck slab: a thick ribbon under the road following the deck crown.
  {
    const positions = [];
    const indices = [];
    let row = 0;
    for (let z = z0; z <= z1 + 0.001; z += step) {
      const top = terrainHeight(BRIDGE_X, z) - 0.18; // just under the tarmac
      const yb = top - 1.3;                            // slab underside
      positions.push(BRIDGE_X - deckHalf, top, z);
      positions.push(BRIDGE_X + deckHalf, top, z);
      positions.push(BRIDGE_X - deckHalf, yb, z);
      positions.push(BRIDGE_X + deckHalf, yb, z);
      if (row > 0) {
        const b = (row - 1) * 4;
        const c = row * 4;
        indices.push(b, c, b + 1, b + 1, c, c + 1);       // top
        indices.push(b, b + 2, c, c, b + 2, c + 2);       // left
        indices.push(b + 1, c + 1, b + 3, b + 3, c + 1, c + 3); // right
        indices.push(b + 2, b + 3, c + 2, c + 2, b + 3, c + 3); // bottom
      }
      row++;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const slab = new THREE.Mesh(geo, stoneMat);
    slab.castShadow = true;
    slab.receiveShadow = true;
    group.add(slab);
  }

  // Railings: a top rail + posts down each side, following the crown.
  const postGeo = new THREE.BoxGeometry(0.3, 1.2, 0.3);
  for (const side of [-1, 1]) {
    const rx = BRIDGE_X + side * (deckHalf - 0.4);
    for (let z = z0; z < z1; z += step) {
      const zc = z + step / 2;
      const y = terrainHeight(BRIDGE_X, zc) + 0.95;
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, step + 0.2), railMat);
      rail.position.set(rx, y, zc);
      rail.castShadow = true;
      group.add(rail);
    }
    for (let z = z0; z <= z1 + 0.001; z += 6) {
      const post = new THREE.Mesh(postGeo, railMat);
      post.position.set(rx, terrainHeight(BRIDGE_X, z) + 0.4, z);
      post.castShadow = true;
      group.add(post);
    }
  }

  // Tall support piers dropping from the deck to the riverbed, in the water.
  const footY = WATER_Y - 3.5;
  const pierGeo = new THREE.CylinderGeometry(1.5, 1.9, 1, 10);
  for (const pz of [BRIDGE_Z - 26, BRIDGE_Z, BRIDGE_Z + 26]) {
    const deckBottom = bridgeDeckHeight(pz) - 1.4;
    const h = deckBottom - footY;
    for (const side of [-1, 1]) {
      const pier = new THREE.Mesh(pierGeo, pierMat);
      pier.scale.y = h;
      pier.position.set(BRIDGE_X + side * (deckHalf - 3.0), footY + h / 2, pz);
      pier.castShadow = true;
      pier.receiveShadow = true;
      group.add(pier);
    }
  }
}

/**
 * Build the river + quaysides + bridge and add them to the scene.
 * @returns {{ update(dt: number): void }}
 */
export function createWater(scene) {
  const group = new THREE.Group();
  const waterNormal = buildRiver(group);
  buildQuays(group);
  buildBridge(group);
  scene.add(group);

  let t = 0;
  return {
    update(dt) {
      t += dt;
      // Scroll + gently weave the ripple normals so the river appears to flow.
      waterNormal.offset.y = (t * 0.035) % 1;
      waterNormal.offset.x = Math.sin(t * 0.05) * 0.03;
    },
  };
}
