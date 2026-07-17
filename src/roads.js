import * as THREE from 'three';
import roadData from './roads.data.json';
import { createRoadTexture, createRoadBumpTexture, createBuildingTexture } from './textures.js';
import { terrainHeight, riverDistance, RIVER_HALF_WIDTH } from './terrain.js';

/**
 * Road network — built from src/roads.data.json, which is baked from
 * design/roads.svg by scripts/bake-roads.mjs. This module is the single
 * consumer of the road geometry for the 3D world; minimap.js reads the same
 * JSON for the 2D map. Edit the SVG + re-bake, never edit the JSON by hand.
 */

// Small lift so the tarmac sits just above the terrain surface it follows,
// rather than z-fighting with it. The road bed now rides the contour: every
// vertex is dropped onto terrainHeight(x, z). Exported so the car (main.js)
// can ride on TOP of the tarmac instead of sinking into it by this amount.
export const ROAD_LIFT = 0.06;
const TILE = 16; // world units of road covered by one texture repeat (length)

// City centre (world) — town buildings taper in height with distance from here.
// Kept in sync with the ring-road centre in design/roads.svg.
const CITY_CX = 0;
const CITY_CZ = -480;

// Flatten every road into segments once, for cheap distance queries.
const SEGMENTS = [];
for (const road of roadData.roads) {
  for (let i = 0; i < road.points.length - 1; i++) {
    const [ax, az] = road.points[i];
    const [bx, bz] = road.points[i + 1];
    SEGMENTS.push({ ax, az, bx, bz, w: road.width });
  }
}

/** Sky-link anchors keyed by label, e.g. { 'Projects': {x, z} }. */
export function getLinkAnchors() {
  const map = {};
  for (const l of roadData.links) map[l.label] = { x: l.x, z: l.z };
  return map;
}

/** Raw baked network (bounds, roads, links) — used by the minimap. */
export function getRoadNetwork() {
  return roadData;
}

/**
 * Shortest distance from a world point to any road centreline. Used to scatter
 * scenery (trees, buildings) without dropping it on the tarmac.
 */
export function distanceToNetwork(x, z) {
  let best = Infinity;
  for (const s of SEGMENTS) {
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const lenSq = dx * dx + dz * dz || 1e-6;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const px = s.ax + t * dx;
    const pz = s.az + t * dz;
    const d = Math.hypot(x - px, z - pz) - s.w / 2;
    if (d < best) best = d;
  }
  return best;
}

// Insert intermediate points so long straight segments get enough cross-sections
// to follow the terrain (a baked <line> is only 2 points — a flat ramp otherwise).
function densify(points, maxStep = 3) {
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i];
    const [bx, bz] = points[i + 1];
    const segLen = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(segLen / maxStep));
    for (let s = 0; s < n; s++) {
      const t = s / n;
      out.push([ax + (bx - ax) * t, az + (bz - az) * t]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

// ── Ribbon mesh: a flat strip of the given width following a centreline ──────
function buildRoadRibbon(centreline, width, texture, bumpTexture) {
  const points = densify(centreline);
  const half = width / 2;
  const positions = [];
  const uvs = [];
  const indices = [];
  let cumLen = 0;

  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i];

    // Tangent from neighbouring points (averaged at interior vertices).
    const prev = points[i - 1] || points[i];
    const next = points[i + 1] || points[i];
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;

    // Left normal (perpendicular, pointing +90°).
    const nx = -tz;
    const nz = tx;

    if (i > 0) {
      cumLen += Math.hypot(x - points[i - 1][0], z - points[i - 1][1]);
    }
    const v = cumLen / TILE;

    // Left then right vertex of this cross-section, each dropped onto the
    // terrain so the ribbon follows the contour (and banks with side slopes).
    const lx = x + nx * half;
    const lz = z + nz * half;
    const rx = x - nx * half;
    const rz = z - nz * half;
    positions.push(lx, terrainHeight(lx, lz) + ROAD_LIFT, lz);
    uvs.push(0, v);
    positions.push(rx, terrainHeight(rx, rz) + ROAD_LIFT, rz);
    uvs.push(1, v);

    if (i > 0) {
      const b = (i - 1) * 2; // base index of previous cross-section
      // Wound so the face normal points +Y (up), toward the sun.
      indices.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    bumpMap: bumpTexture,
    bumpScale: 0.9, // aggregate relief the low sun can rake across
    roughness: 0.85,
    metalness: 0.0,
    polygonOffset: true, // keep overlapping roads from z-fighting at crossings
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

// Only roads at least this wide are treated as built-up "town" streets: they get
// pavements + set-back buildings. (Baked widths are already ×1.5, so this maps
// to the old ~9m threshold.) Narrower lanes stay as open country/quiet roads.
const BUILT_UP_WIDTH = 13;
const PAVEMENT_W = 3.2;   // width of the sidewalk each side
const CURB_H = 0.16;      // how far the pavement sits above the tarmac

const pavementMat = new THREE.MeshStandardMaterial({
  color: 0x9a9a9a,
  roughness: 0.95,
  metalness: 0.0,
  polygonOffset: true,
  polygonOffsetFactor: -1,
  polygonOffsetUnits: -1,
});

// ── Flanking ribbon: a strip offset sideways from a centreline (pavements) ───
// Like buildRoadRibbon, but the whole strip is pushed `offset` metres along the
// left normal and lifted `lift` above the contour, with a flat given material.
function buildFlankRibbon(centreline, offset, width, lift, material) {
  const points = densify(centreline);
  const half = width / 2;
  const positions = [];
  const indices = [];

  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i];
    const prev = points[i - 1] || points[i];
    const next = points[i + 1] || points[i];
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const nx = -tz; // left normal
    const nz = tx;

    const cx = x + nx * offset;
    const cz = z + nz * offset;
    const lx = cx + nx * half;
    const lz = cz + nz * half;
    const rx = cx - nx * half;
    const rz = cz - nz * half;
    positions.push(lx, terrainHeight(lx, lz) + lift, lz);
    positions.push(rx, terrainHeight(rx, rz) + lift, rz);

    if (i > 0) {
      const b = (i - 1) * 2;
      indices.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  return mesh;
}

// Build a raised pavement down each side of a built-up street.
function addPavements(group, road) {
  const offset = road.width / 2 + PAVEMENT_W / 2;
  for (const side of [1, -1]) {
    group.add(buildFlankRibbon(road.points, side * offset, PAVEMENT_W, CURB_H, pavementMat));
  }
}

// ── One street light (pole + arm + emissive bulb) ────────────────────────────
const poleMat = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.5, metalness: 0.4 });
const armMat = new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.4, metalness: 0.5 });
const bulbMat = new THREE.MeshStandardMaterial({ color: 0xffcc77, emissive: 0xffaa44, emissiveIntensity: 0.6 });

function addStreetLight(group, x, z, dirTowardRoadX, dirTowardRoadZ, withLight) {
  const base = terrainHeight(x, z); // foot of the pole sits on the contour

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, 5, 6), poleMat);
  pole.position.set(x, 2.5 + base, z);
  pole.castShadow = true;
  group.add(pole);

  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 8), bulbMat);
  const bx = x + dirTowardRoadX * 0.5;
  const bz = z + dirTowardRoadZ * 0.5;
  bulb.position.set(bx, 4.6 + base, bz);
  group.add(bulb);

  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.04, 0.04), armMat);
  arm.position.set((x + bx) / 2, 4.8 + base, (z + bz) / 2);
  arm.lookAt(bx, 4.8 + base, bz);
  group.add(arm);

  if (withLight) {
    const pl = new THREE.PointLight(0xff8833, 0.25, 12);
    pl.position.set(bx, 4.6 + base, bz);
    group.add(pl);
  }
}

// ── Roadside buildings ───────────────────────────────────────────────────────
const buildingColors = [
  0x4a6a8a, 0x5a7a9a, 0x3a5a7a, 0x6a8aaa, 0x5a6a7a,
  0x4a5a6a, 0x7a5a4a, 0x8a6a5a, 0x6a5a5a, 0x5a5a6a,
];

/**
 * Walk a road's segments placing objects along both sides at a fixed spacing.
 * @param cb (x, z, normalX, normalZ, side, alongDist) => void
 */
function walkRoadSides(road, spacing, cb) {
  const pts = road.points;
  let carry = spacing * 0.5;
  let along = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const segLen = Math.hypot(bx - ax, bz - az);
    if (segLen < 1e-4) continue;
    const dx = (bx - ax) / segLen;
    const dz = (bz - az) / segLen;
    const nx = -dz; // left normal
    const nz = dx;
    let d = carry;
    while (d < segLen) {
      const x = ax + dx * d;
      const z = az + dz * d;
      cb(x, z, nx, nz, along + d);
      d += spacing;
    }
    carry = d - segLen;
    along += segLen;
  }
}

function addBuildingsAlong(group, road, texes) {
  // Set buildings back beyond the pavement, with a little frontage gap.
  const edge = road.width / 2 + PAVEMENT_W + 2;
  walkRoadSides(road, 13, (x, z, nx, nz, along) => {
    for (const side of [1, -1]) {
      // Jitter offset a little so the frontages aren't a perfect wall.
      const off = edge + ((along * 0.7 + side) % 6);
      const bx = x + nx * side * off;
      const bz = z + nz * side * off;

      // Don't drop a building on top of another road (e.g. near crossings)...
      if (distanceToNetwork(bx, bz) < 2.5) continue;
      // ...nor out over the river or on the bridge (no more houses on the deck!).
      if (riverDistance(bx, bz) < RIVER_HALF_WIDTH + 10) continue;

      const distFromCentre = Math.hypot(bx - CITY_CX, bz - CITY_CZ) / 300;
      const h = 3 + (1 - Math.min(distFromCentre, 1) * 0.6) * (7 + ((along * 13) % 11));
      const w = 3 + ((along * 5) % 4);
      const d = 3 + ((along * 3) % 4);

      const useTex = ((along * 7) | 0) % 3 !== 0;
      const mat = new THREE.MeshStandardMaterial({
        color: useTex ? 0x8899aa : buildingColors[(along | 0) % buildingColors.length],
        map: useTex ? texes[(along | 0) % texes.length] : null,
        roughness: 0.55,
        metalness: 0.3,
      });
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      // Base on the contour, sunk slightly so gentle slopes don't leave a gap.
      b.position.set(bx, terrainHeight(bx, bz) + h / 2 - 0.25, bz);
      // Face the building toward the road.
      b.rotation.y = Math.atan2(-nx * side, -nz * side);
      b.castShadow = true;
      b.receiveShadow = true;
      group.add(b);
    }
  });
}

// ── Downtown skyline ─────────────────────────────────────────────────────────
// A cluster of proper towers around the city centre so the skyline reads as a
// real silhouette from the start ridge ~900m away (they sit deep in the sunset
// haze, which is exactly the effect). A couple of dozen boxes — negligible cost.
function createSkyline(group, texes) {
  const TOWERS = 26;
  let placed = 0;
  let guard = 0;
  while (placed < TOWERS && guard < 400) {
    guard++;
    const ang = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * 150;
    const x = CITY_CX + Math.cos(ang) * r;
    const z = CITY_CZ + Math.sin(ang) * r * 0.8; // squash the cluster a little
    if (distanceToNetwork(x, z) < 4) continue;
    if (riverDistance(x, z) < RIVER_HALF_WIDTH + 12) continue;

    // Tallest at the core, tapering outward — classic downtown massing.
    const core = 1 - Math.min(r / 220, 1);
    const h = 22 + Math.random() * 28 + core * 45;
    const w = 14 + Math.random() * 16;
    const d = 12 + Math.random() * 14;

    const tex = texes[placed % texes.length].clone();
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(Math.max(1, Math.round(w / 8)), Math.max(2, Math.round(h / 12)));
    tex.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x7a8698,
      map: tex,
      roughness: 0.6,
      metalness: 0.3,
    });
    const tower = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    tower.position.set(x, terrainHeight(x, z) + h / 2 - 0.5, z);
    tower.rotation.y = Math.random() * Math.PI;
    group.add(tower);
    placed++;
  }
}

// ── Public entry point ────────────────────────────────────────────────────────
/**
 * Build the whole road network (tarmac + street lights + roadside buildings)
 * and add it to the scene.
 */
export function buildRoads(scene) {
  const group = new THREE.Group();

  // Shared road texture; per-mesh UVs carry the tiling so repeat stays (1,1).
  const roadTex = createRoadTexture();
  roadTex.repeat.set(1, 1);
  const roadBump = createRoadBumpTexture();
  roadBump.repeat.set(1, 1);

  roadData.roads.forEach((road) => {
    const tex = roadTex.clone();
    tex.needsUpdate = true;
    const bump = roadBump.clone();
    bump.needsUpdate = true;
    const ribbon = buildRoadRibbon(road.points, road.width, tex, bump);
    // No per-road vertical stagger: every road sits at terrainHeight + ROAD_LIFT
    // so they stay level with each other (and with the car) at crossings.
    // Overlap flicker is handled by the material's polygonOffset instead.
    group.add(ribbon);

    // Built-up streets get a raised pavement down each side.
    if (road.width >= BUILT_UP_WIDTH) addPavements(group, road);
  });

  // Street lights, spaced out (it's daytime now). We cap the number of REAL
  // point lights hard: WebGL forward rendering compiles every material against
  // the total light count, so hundreds of lights across this big map would blow
  // up shader compile time and tank the frame rate. A handful is plenty — the
  // rest are emissive bulbs only, which cost nothing extra.
  const MAX_POINT_LIGHTS = 6;
  let pointLights = 0;
  let lightToggle = 0;
  for (const road of roadData.roads) {
    walkRoadSides(road, 38, (x, z, nx, nz) => {
      const side = lightToggle % 2 === 0 ? 1 : -1;
      // Sit the pole out on the pavement for built-up streets.
      const off = road.width / 2 + (road.width >= BUILT_UP_WIDTH ? PAVEMENT_W + 0.6 : 0.8);
      const px = x + nx * side * off;
      const pz = z + nz * side * off;
      // No lamp posts out over the river or on the bridge deck.
      if (riverDistance(px, pz) < RIVER_HALF_WIDTH + 6) { lightToggle++; return; }
      // Only the first few, and only near the start, get a real light.
      const withLight = pointLights < MAX_POINT_LIGHTS && Math.hypot(px, pz) < 120;
      if (withLight) pointLights++;
      // toward road = opposite of the outward normal
      addStreetLight(group, px, pz, -nx * side, -nz * side, withLight);
      lightToggle++;
    });
  }

  // Roadside buildings on the wider (main) streets only, spaced out to keep the
  // draw-call count sane across the larger network.
  const texes = [];
  for (let i = 0; i < 6; i++) texes.push(createBuildingTexture(i < 3));
  for (const road of roadData.roads) {
    if (road.width >= BUILT_UP_WIDTH) addBuildingsAlong(group, road, texes);
  }

  // Tall downtown towers so the city cuts a proper silhouette from the ridge.
  createSkyline(group, texes);

  scene.add(group);
  return group;
}
