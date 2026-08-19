import * as THREE from 'three';
import roadData from './roads.data.json';
import {
  createRoadTexture,
  createRoadBumpTexture,
  createBuildingTexture,
  createGlassFacadeTexture,
  createGlassRoughnessTexture,
  createLitWindowTexture,
  createRoomAtlasTexture,
} from './textures.js';
import { SUN_POSITION } from './skybox.js';
import { getSkyEnvMap } from './skyenv.js';
import { applyCloudShadow } from './cloudshadow.js';
import {
  terrainHeight,
  groundHeight,
  riverDistance,
  riverHalfWidth,
  quayWeight,
  onCrossingCorridor,
  bridgeSurfaceHeight,
  BRIDGES,
} from './terrain.js';
import { composeAt, composeAtLookAt } from './instancing.js';
import { createBucketGrid } from './buckets.js';
import { LOD } from './lod.js';
import { getGroundHeight } from './terrain-surface.js';
import { createRoadGrid } from './roadgrid.js';

const _color = new THREE.Color();

/**
 * Road network — built from src/roads.data.json, which is baked from
 * design/roads.svg by scripts/bake-roads.mjs. This module is the single
 * consumer of the road geometry for the 3D world; minimap.js reads the same
 * JSON for the 2D map. Edit the SVG + re-bake, never edit the JSON by hand.
 */

// Small lift so the tarmac sits just above the terrain surface it follows,
// rather than z-fighting with it. Exported so the car (main.js) can ride on
// TOP of the tarmac instead of sinking into it by this amount.
export const ROAD_LIFT = 0.06;
const TILE = 16; // world units of road covered by one texture repeat (length)

// ── Deck vs. ground: which height function a road (and its furniture) rides ──
// Task 15 fix. Every road vertex used to be dropped onto terrainHeight(x, z)
// unconditionally — terrainHeight is bridgeSurfaceHeight, which blends UP onto
// a bridge's flat deck for anything inside that bridge's (deliberately
// generous) crossing-corridor box. That's correct for a road that actually
// carries traffic over the river, but wrong for one that merely runs near the
// river within the box (a quayside street, a lane skirting the bank): it got
// dragged up to deck height too, forcing a climb where the road should
// instead stay at grade and pass UNDER the deck — exactly the play-test bug
// ("forcing the road to climb steeply ... rather than drive underneath its
// deck").
//
// scripts/bake-roads.mjs now decides this once per road, at bake time, from
// the road's own geometry (does it actually go bank-to-bank through a bridge
// corridor near the water — see isCrossing() there), spread across same-class
// "spine" components so a crossing authored as several SVG pieces rides the
// deck as one continuous whole, with an explicit data-deck="true"/"false"
// override available in the SVG and `quay`-class roads always defaulting to
// ground. Doing the decision at bake time (rather than here, per-vertex) keeps
// this file simple — it only ever has to pick between two known-good height
// functions per road, and the choice is inspectable straight out of
// roads.data.json — and it's already how road.class/road.width are decided.
//
// Outside any bridge's corridor, terrainHeight(x, z) and groundHeight(x, z)
// are exactly the same number (bridgeWeight() is 0 there), so this choice is
// only ever visible where it needs to be.
// The bake now records WHICH corridors a road carries (road.deckBridges), not
// just that it carries one, because a per-road boolean was ambiguous for a road
// long enough to do both things at once: road 1 crosses the far-west river and
// also skirts the main bridge's corridor by the town quay, where "ride the deck
// layer" meant a 12m step up out of the quay — a 548% gradient. Restricting the
// blend to the road's own crossings fixes that without giving up the per-road,
// bake-time decision this comment block describes.
//
// deckBridges === null means "ride every corridor" (a data-deck="true" override
// the geometry couldn't attribute), which is exactly the old behaviour.
function heightFnFor(road) {
  if (!road.deck) return getGroundHeight;
  const which = road.deckBridges;
  if (!which || !which.length) return terrainHeight;
  const subset = which.map((i) => BRIDGES[i]);
  return (x, z) => bridgeSurfaceHeight(x, z, subset);
}

export function roadHeightAt(road) {
  return heightFnFor(road);
}

// Current town anchor in the world-space road source. Keep this near the short
// built-up street at the foot of the southern approach, not in the retired SVG.
const CITY_CX = 0;
const CITY_CZ = -480;

function positionHash(x, z, salt = 0) {
  let value = Math.imul(Math.round(x), 374761393);
  value = Math.imul(value ^ Math.round(z), 668265263);
  value = Math.imul(value ^ salt, 2246822519);
  value ^= value >>> 13;
  return (value >>> 0) / 4294967296;
}

function buildingRadius(building) {
  return Math.hypot(building.w, building.d) * 0.5;
}

function overlapsBuilding(x, z, w, d, buildings, clearance = 2) {
  const radius = Math.hypot(w, d) * 0.5;
  return buildings.some((building) => (
    Math.hypot(x - building.x, z - building.z) < radius + buildingRadius(building) + clearance
  ));
}

// Flatten every road into segments once, for cheap distance queries. `road` is
// carried along so a hit can be named (nearestRoad below) as well as measured.
const SEGMENTS = [];
let PLACED_BUILDINGS = [];
let DEFINED_CITY_BUILDINGS = null;
roadData.roads.forEach((road, index) => {
  for (let i = 0; i < road.points.length - 1; i++) {
    const [ax, az] = road.points[i];
    const [bx, bz] = road.points[i + 1];
    SEGMENTS.push({ ax, az, bx, bz, w: road.width, road, index });
  }
});
const ROAD_GRID = createRoadGrid(SEGMENTS);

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

export function getPlacedBuildings() {
  return PLACED_BUILDINGS;
}

/**
 * Shortest distance from a world point to any road centreline. Used to scatter
 * scenery (trees, buildings) without dropping it on the tarmac.
 */
export function distanceToNetwork(x, z) {
  let best = Infinity;
  for (const index of ROAD_GRID.candidates(x, z)) {
    const s = SEGMENTS[index];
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

/**
 * The road nearest a world point, for naming a location out loud: which
 * numbered road am I on (or nearest to)?
 *
 * `dist` is to the tarmac EDGE, matching distanceToNetwork — so <= 0 means the
 * point is on the carriageway. Refs are assigned at bake time; see
 * assignRoadRefs() in scripts/bake-roads.mjs.
 *
 * @returns {{ ref: string, name: string|undefined, class: string, index: number,
 *             dist: number, onRoad: boolean } | null}
 */
export function nearestRoad(x, z) {
  let best = null;
  let bestD = Infinity;
  const candidates = ROAD_GRID.candidates(x, z);
  const indices = candidates.length ? candidates : SEGMENTS.map((_, index) => index);
  for (const index of indices) {
    const s = SEGMENTS[index];
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const lenSq = dx * dx + dz * dz || 1e-6;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(x - (s.ax + t * dx), z - (s.az + t * dz)) - s.w / 2;
    if (d < bestD) { bestD = d; best = s; }
  }
  if (!best) return null;
  return {
    id: best.road.id,
    ref: best.road.ref ?? `#${best.index}`,
    name: best.road.name,
    class: best.road.class,
    index: best.index,
    dist: bestD,
    onRoad: bestD <= 0,
  };
}

/** Nearest road segment with the signed lateral offset from its centreline. */
export function nearestRoadCorridor(x, z) {
  let best = null;
  let bestCentre = Infinity;
  const candidates = ROAD_GRID.candidates(x, z);
  const indices = candidates.length ? candidates : SEGMENTS.map((_, index) => index);
  for (const index of indices) {
    const s = SEGMENTS[index];
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const lenSq = dx * dx + dz * dz || 1e-6;
    let t = ((x - s.ax) * dx + (z - s.az) * dz) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const px = s.ax + t * dx;
    const pz = s.az + t * dz;
    const centre = Math.hypot(x - px, z - pz);
    if (centre < bestCentre) {
      bestCentre = centre;
      best = {
        road: s.road,
        style: styleFor(s.road),
        lateral: ((x - px) * -dz + (z - pz) * dx) / Math.sqrt(lenSq),
        centreDistance: centre,
        normalX: -dz / Math.sqrt(lenSq),
        normalZ: dx / Math.sqrt(lenSq),
      };
    }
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
function buildRoadRibbon(centreline, width, texture, bumpTexture, heightFn) {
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
    // heightFn is terrainHeight for a genuine bridge crossing, groundHeight
    // for everything else — see heightFnFor() above.
    const lx = x + nx * half;
    const lz = z + nz * half;
    const rx = x - nx * half;
    const rz = z - nz * half;
    positions.push(lx, heightFn(lx, lz) + ROAD_LIFT, lz);
    uvs.push(0, v);
    positions.push(rx, heightFn(rx, rz) + ROAD_LIFT, rz);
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

  // The road is a large bright surface; leaving it unshadowed would make it
  // float above a darkened field it crosses. buildRoadRibbon creates a new
  // material per road (task 32 hasn't landed to share one), so this runs
  // ~22 times producing 22 programs sharing one customProgramCacheKey — the
  // task 26 spec calls that acceptable.
  applyCloudShadow(mat);

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

// Per-class road properties. Everything that used to branch on road.width
// branches on road.class instead — see documentation/tasks/08-road-classes.md.
export const ROAD_STYLE = {
  arterial: { pavement: false, shoulder: true, lamps: false, frontages: false, boundary: 'armco', offset: 5.5, collide: 'hard' },
  street: { pavement: true, shoulder: false, lamps: true, frontages: true, boundary: 'railing', offset: 4, collide: 'soft' },
  lane: { pavement: false, shoulder: true, lamps: false, frontages: false, boundary: 'hedge', offset: 4.2, collide: 'soft' },
  ridge: { pavement: false, shoulder: true, lamps: false, frontages: false, boundary: 'wall', offset: 3.6, collide: 'soft' },
  quay: { pavement: true, shoulder: false, lamps: true, frontages: true, boundary: 'quayrail', offset: 4.5, collide: 'hard' },
  country_road: { pavement: false, shoulder: true, laybys: true, lamps: false, frontages: false, boundary: 'hedge', offset: 4.2, collide: 'soft' },
  town_road: { pavement: true, shoulder: false, lamps: true, frontages: true, boundary: 'railing', offset: 4, collide: 'soft' },
  town_dual_carriageway: { pavement: true, shoulder: false, lamps: true, frontages: false, boundary: 'armco', offset: 6, collide: 'hard' },
  town_avenue: { pavement: true, pavementWidth: 3.6, median: true, lampSpacing: 30, shoulder: false, lamps: true, frontages: true, boundary: 'railing', offset: 5, collide: 'soft' },
  quay_road: { pavement: true, shoulder: false, lamps: true, frontages: true, boundary: 'quayrail', offset: 4.5, collide: 'hard' },
  bridge_road: { pavement: false, shoulder: false, lamps: true, frontages: false, boundary: 'armco', offset: 5.5, collide: 'hard' },
  ridge_road: { pavement: false, shoulder: true, lamps: false, frontages: false, boundary: 'wall', offset: 3.6, collide: 'soft' },
  industrial_road: { pavement: true, shoulder: false, lamps: true, frontages: false, boundary: 'armco', offset: 5, collide: 'hard' },
  roundabout: { pavement: true, shoulder: false, lamps: true, frontages: false, boundary: 'railing', offset: 7, collide: 'hard' },
};

// Roads baked before data-class existed have no class — treat as lane.
export function styleFor(road) {
  return ROAD_STYLE[road.type] || ROAD_STYLE[road.class] || ROAD_STYLE.lane;
}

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
applyCloudShadow(pavementMat);

const avenueMedianMat = new THREE.MeshStandardMaterial({
  color: 0x647052,
  roughness: 1.0,
  metalness: 0.0,
});

// ── Flanking ribbon: a strip offset sideways from a centreline (pavements) ───
// Like buildRoadRibbon, but the whole strip is pushed `offset` metres along the
// left normal and lifted `lift` above the contour, with a flat given material.
function buildFlankRibbon(centreline, offset, width, lift, material, heightFn) {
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
    positions.push(lx, heightFn(lx, lz) + lift, lz);
    positions.push(rx, heightFn(rx, rz) + lift, rz);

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
function addPavements(group, road, heightFn) {
  const width = styleFor(road).pavementWidth ?? PAVEMENT_W;
  const offset = road.width / 2 + width / 2;
  for (const side of [1, -1]) {
    group.add(buildFlankRibbon(road.points, side * offset, width, CURB_H, pavementMat, heightFn));
  }
}

function addAvenueMedian(group, road, heightFn) {
  group.add(buildFlankRibbon(road.points, 0, 2.4, CURB_H + 0.04, avenueMedianMat, heightFn));
}

// Gravel/dirt shoulder for country lanes: a narrow strip just above the grass
// (below the tarmac) so the road edge grades tarmac → gravel → verge instead of
// a razor line into grass.
const SHOULDER_W = 2.0;
const shoulderMat = new THREE.MeshStandardMaterial({
  color: 0x6a5f52,
  roughness: 1.0,
  metalness: 0.0,
});
applyCloudShadow(shoulderMat);

const laybyMat = new THREE.MeshStandardMaterial({
  color: 0x454247,
  roughness: 0.95,
  metalness: 0.0,
  polygonOffset: true,
  polygonOffsetFactor: -1,
  polygonOffsetUnits: -1,
});

function addShoulders(group, road, heightFn) {
  const offset = road.width / 2 + SHOULDER_W / 2;
  for (const side of [1, -1]) {
    group.add(buildFlankRibbon(road.points, side * offset, SHOULDER_W, 0.01, shoulderMat, heightFn));
  }
}

function addLaybys(group, road, heightFn) {
  walkRoadSides(road, 112, (x, z, nx, nz, along) => {
    if (along < 28 || along > roadLength(road) - 28) return;
    const seed = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
    const selectedSide = seed - Math.floor(seed) < 0.5 ? 1 : -1;
    if (riverDistance(x, z) < riverHalfWidth(x) + 12 || onCrossingCorridor(x, z)) return;
    const tangent = [nz, -nx];
    const length = 18;
    const start = [x - tangent[0] * length / 2, z - tangent[1] * length / 2];
    const end = [x + tangent[0] * length / 2, z + tangent[1] * length / 2];
    const offset = selectedSide * (road.width / 2 + 1.45);
    group.add(buildFlankRibbon([start, end], offset, 2.8, 0.015, laybyMat, heightFn));
  });
}

function roadLength(road) {
  let length = 0;
  for (let i = 1; i < road.points.length; i++) {
    length += Math.hypot(road.points[i][0] - road.points[i - 1][0], road.points[i][1] - road.points[i - 1][1]);
  }
  return length;
}

const islandMat = new THREE.MeshStandardMaterial({ color: 0x71805a, roughness: 1.0 });
const curbMat = new THREE.MeshStandardMaterial({ color: 0xa7a49a, roughness: 0.9 });

function addRoundaboutIsland(group, road, heightFn) {
  const points = road.points.slice(0, -1);
  const centre = points.reduce((sum, point) => [sum[0] + point[0], sum[1] + point[1]], [0, 0]);
  centre[0] /= points.length;
  centre[1] /= points.length;
  const radius = Math.max(...points.map(([x, z]) => Math.hypot(x - centre[0], z - centre[1]))) - road.width / 2 - 1.5;
  const base = heightFn(centre[0], centre[1]) + ROAD_LIFT;
  const island = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 0.28, 32), islandMat);
  island.position.set(centre[0], base + 0.14, centre[1]);
  island.receiveShadow = true;
  group.add(island);
  const curb = new THREE.Mesh(new THREE.TorusGeometry(radius + 0.15, 0.18, 6, 32), curbMat);
  curb.rotation.x = Math.PI / 2;
  curb.position.set(centre[0], base + 0.32, centre[1]);
  curb.receiveShadow = true;
  group.add(curb);
}

// ── Street lights (pole + arm + emissive bulb), instanced ────────────────────
// Every lamp's pole/bulb/arm is one instance in a town-wide InstancedMesh per
// part (3 draw calls total instead of up to ~291 individual meshes). Task 15:
// this replaces the old per-lamp Mesh-per-part approach and its per-frame
// visibility cull — 3 draw calls is cheap enough to just always draw, so
// there is nothing left to toggle.
const poleMat = new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.5, metalness: 0.4 });
const armMat = new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.4, metalness: 0.5 });
const bulbMat = new THREE.MeshStandardMaterial({ color: 0xffcc77, emissive: 0xffaa44, emissiveIntensity: 0.6 });

function buildStreetLampInstances(group, lamps) {
  const n = lamps.length;
  if (!n) return;

  const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.08, 0.14, 5, 6), poleMat, n);
  const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.18, 8, 8), bulbMat, n);
  const arms = new THREE.InstancedMesh(new THREE.BoxGeometry(0.7, 0.04, 0.04), armMat, n);
  poles.castShadow = true;

  lamps.forEach((l, i) => {
    composeAt(poles, i, l.x, 2.5 + l.base, l.z, 0, 1, 1, 1);
    composeAt(bulbs, i, l.bx, 4.6 + l.base, l.bz, 0, 1, 1, 1);
    const midX = (l.x + l.bx) / 2;
    const midZ = (l.z + l.bz) / 2;
    composeAtLookAt(arms, i, midX, 4.8 + l.base, midZ, l.bx, 4.8 + l.base, l.bz, 1, 1, 1);
  });

  group.add(poles, bulbs, arms);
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

// Task 15: buildings and skyline towers used to be one `new THREE.Mesh` (and
// one fresh `MeshStandardMaterial`, and for towers one cloned+re-repeated
// texture) PER OBJECT — ~570 buildings + 26 towers = ~600 draw calls, ~600
// materials, ~600 geometries for what is, at any given moment, a handful of
// boxes the camera can actually see. Both are now collect-then-batch: walk the
// network gathering plain descriptors (unchanged placement/rejection logic),
// bucket them spatially (src/buckets.js), then build one unit-box
// InstancedMesh per (cell, texture/colour) bucket — a handful of draw calls
// registered per town cell, only the nearby ones ever submitted.
//
// A unit box scaled to w*h*d per instance means per-instance UV `repeat` isn't
// possible (that's how the old skyline got its cloned/re-repeated textures) —
// so texture tiling is now fixed per material rather than tuned per building.
// Building/tower sizes vary only a few metres, so the resulting texel-density
// stretch is mild; accept it (per the task's "Option 1") rather than bucketing
// by size band or patching in per-instance UV offsets.
function collectBuildingsAlong(road, roadIndex, heightFn, out) {
  // Set buildings back beyond the pavement, with a little frontage gap.
  const style = styleFor(road);
  const pavementWidth = style.pavementWidth ?? PAVEMENT_W;
  const edge = road.width / 2 + pavementWidth + 2;
  walkRoadSides(road, style.frontageSpacing ?? 6, (x, z, nx, nz, along) => {
    for (const side of [1, -1]) {
      const seed = positionHash(x, z, roadIndex * 17 + side * 31);
      // Leave occasional breaks for entrances, trees, and small civic gaps.
      if (seed < 0.04) continue;

      // Position-derived variation avoids a visible frontage period when the
      // road source is edited or a segment is split.
      const off = edge + 1 + positionHash(x, z, roadIndex * 23 + side * 47) * 4;
      const bx = x + nx * side * off;
      const bz = z + nz * side * off;

      // Don't drop a building on top of another road (e.g. near crossings)...
      const width = 6 + Math.floor(positionHash(bx, bz, 3) * 3) * 2;
      const depth = 7 + Math.floor(positionHash(bx, bz, 5) * 3) * 2.5;
      if (distanceToNetwork(bx, bz) < Math.max(3.5, Math.max(width, depth) * 0.5 + 2)) continue;
      // ...nor out over the river or on the bridge (no more houses on the deck!).
      if (riverDistance(bx, bz) < riverHalfWidth(bx) + 10) continue;
      // Task 12: RIVER_HALF_WIDTH grew from 42 to 60, so this +10 margin alone
      // now lands right on the new quay road/terrace instead of past the bank.
      // quayWeight() clears the terrace + wall-front zone itself; the plain
      // riverDistance margin above still applies outside the quay's built-up
      // x-range, so the countryside stretch of river isn't over-excluded.
      if (quayWeight(bx, bz) > 0.05) continue;
      // Task 13: the viaduct approaches extend well past the river/quay margins
      // above (to flatZ + rampZ at each bridge), so on their own those checks
      // still let buildings land on the viaduct deck — this supersedes them for
      // that purpose without replacing them (they still guard the water itself).
      if (onCrossingCorridor(bx, bz)) continue;

      const distFromCentre = Math.hypot(bx - CITY_CX, bz - CITY_CZ) / 300;
      const edgeBand = distFromCentre < 0.55 ? 1.7 : distFromCentre < 1 ? 1.1 : 0.7;
      const h = 10 + edgeBand * (2 + positionHash(bx, bz, 7) * 6);
      // Row modules are intentionally allowed to meet at their party walls;
      // the broad circular test is otherwise too conservative for terraces.
      if (overlapsBuilding(bx, bz, width, depth, out, -5)) continue;

      const useTex = positionHash(bx, bz, 11) > 0.2;
      const profileRoll = positionHash(bx, bz, 13);
      out.push({
        x: bx, y: heightFn(bx, bz) + h / 2 - 0.25, z: bz, w: width, h, d: depth,
        // Face the building toward the road.
        yaw: Math.atan2(-nx * side, -nz * side),
        texIndex: useTex ? Math.floor(positionHash(bx, bz, 17) * 6) : -1,
        colorHex: useTex ? 0x8899aa : buildingColors[Math.floor(positionHash(bx, bz, 19) * buildingColors.length)],
        profile: h < 25 && profileRoll > 0.78 ? 'plant' : 'flat',
        type: style === ROAD_STYLE.quay || style === ROAD_STYLE.quay_road || road.class === 'quay' ? 'retail' : 'terrace',
        tower: false,
      });
    }
  });
}

// Fill the interiors between built-up roads with aligned Georgian blocks.
// These are deliberately broad footprints with only narrow seams between them;
// at distance they read as continuous city fabric rather than isolated boxes.
function collectCityBlocks(out) {
  const urbanRoads = roadData.roads.filter((road) => styleFor(road).frontages);
  const points = urbanRoads.flatMap((road) => road.points);
  const bounds = points.reduce((result, [x, z]) => ({
    minX: Math.min(result.minX, x),
    minZ: Math.min(result.minZ, z),
    maxX: Math.max(result.maxX, x),
    maxZ: Math.max(result.maxZ, z),
  }), { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity });
  let added = 0;
  for (let z = bounds.minZ - 18; z <= bounds.maxZ + 18 && added < 460; z += 26) {
    const row = Math.round((z - bounds.minZ) / 26);
    for (let x = bounds.minX - 18 + (row % 2) * 13; x <= bounds.maxX + 18 && added < 460; x += 26) {
      const road = nearestRoadCorridor(x, z);
      if (!road || road.centreDistance < 16 || road.centreDistance > 115) continue;
      if (!urbanRoads.includes(road.road)) continue;
      if (riverDistance(x, z) < riverHalfWidth(x) + 14) continue;
      if (quayWeight(x, z) > 0.05 || onCrossingCorridor(x, z)) continue;

      const width = 20 + Math.floor(positionHash(x, z, 61) * 3) * 4;
      const depth = 15 + Math.floor(positionHash(x, z, 67) * 3) * 3;
      if (distanceToNetwork(x, z) < Math.max(width, depth) * 0.5 + 3) continue;
      // Broad blocks should form continuous fronts rather than isolated lots.
      if (overlapsBuilding(x, z, width, depth, out, -7)) continue;

      const towerRoll = positionHash(x, z, 71);
      const isTower = towerRoll > 0.78 && Math.hypot(x - CITY_CX, z - CITY_CZ) < 700;
      const h = isTower ? 42 + positionHash(x, z, 73) * 28 : 13 + positionHash(x, z, 73) * 7;
      const profile = isTower ? (towerRoll > 0.96 ? 'mast' : 'stepped') : 'flat';
      const crownHeight = isTower ? (profile === 'mast' ? 12 : 4) : 0;
      const yaw = Math.atan2(-road.normalX, -road.normalZ);
      const useTex = positionHash(x, z, 79) > 0.12;
      out.push({
        x,
        y: groundHeight(x, z) + h / 2 - 0.25,
        z,
        w: width,
        h,
        d: depth,
        yaw,
        texIndex: useTex ? Math.floor(positionHash(x, z, 83) * 6) : -1,
        colorHex: useTex ? 0x8899aa : buildingColors[Math.floor(positionHash(x, z, 89) * buildingColors.length)],
        profile,
        crownHeight,
        type: isTower ? 'office' : 'terrace',
        tower: isTower,
      });
      added++;
    }
  }
}

// ── Downtown skyline ─────────────────────────────────────────────────────────
// Fixed skyline roles make the distant silhouette stable and inspectable. The
// small search around each preferred point absorbs road edits without putting a
// tower on a newly moved street.
function collectSkyline(out, texCount) {
  const layout = [
    { x: 48, z: -600, w: 24, d: 20, h: 112, profile: 'stepped' },
    { x: -92, z: -575, w: 20, d: 18, h: 76, profile: 'hipped' },
    { x: 126, z: -570, w: 22, d: 18, h: 70, profile: 'mast' },
    { x: -18, z: -660, w: 18, d: 16, h: 56, profile: 'stepped' },
    { x: 152, z: -470, w: 18, d: 16, h: 48, profile: 'spire' },
    { x: -142, z: -455, w: 16, d: 14, h: 42, profile: 'flat' },
    { x: 226, z: -530, w: 19, d: 17, h: 64, profile: 'stepped' },
    { x: -208, z: -520, w: 18, d: 16, h: 58, profile: 'mast' },
    { x: 276, z: -405, w: 17, d: 15, h: 52, profile: 'hipped' },
    { x: -252, z: -395, w: 16, d: 15, h: 46, profile: 'flat' },
  ];

  for (const [index, role] of layout.entries()) {
    let placed = null;
    for (let ring = 0; ring < 8 && !placed; ring++) {
      for (let sample = 0; sample < 8; sample++) {
        const angle = (sample / 8) * Math.PI * 2 + index * 0.37;
        const distance = ring * 10 + positionHash(role.x, role.z, index * 29) * 5;
        const x = role.x + Math.cos(angle) * distance;
        const z = role.z + Math.sin(angle) * distance;
        if (distanceToNetwork(x, z) < Math.max(5, Math.max(role.w, role.d) * 0.5 + 3)) continue;
        if (riverDistance(x, z) < riverHalfWidth(x) + 12) continue;
        if (quayWeight(x, z) > 0.05 || onCrossingCorridor(x, z)) continue;
        if (overlapsBuilding(x, z, role.w, role.d, out, 6)) continue;
        placed = { x, z };
        break;
      }
    }
    if (!placed) continue;

    out.push({
      x: placed.x,
      y: groundHeight(placed.x, placed.z) + role.h / 2 - 0.5,
      z: placed.z,
      w: role.w,
      h: role.h,
      d: role.d,
      yaw: positionHash(placed.x, placed.z, 41) * Math.PI,
      texIndex: index % texCount,
      colorHex: 0x7a8698,
      profile: role.profile,
      crownHeight: role.profile === 'spire' ? 18 : role.profile === 'mast' ? 14 : role.profile === 'hipped' ? 8 : role.profile === 'stepped' ? 4 : 0,
      type: index === 4 ? 'civic' : 'glass',
      tower: true,
    });
  }
}

// Build the batched InstancedMeshes for one bucket cell's buildings/towers,
// grouped by (texture, tower-ness) since those two things determine the
// material. Materials are cached across cells so equal buckets share one
// material/shader instead of recompiling per cell.
function buildBuildingLayer(group, grid, texes, renderer) {
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const crownGeometries = {
    stepped: unitBox,
    plant: unitBox,
    hipped: new THREE.ConeGeometry(1, 1, 4),
    spire: new THREE.ConeGeometry(1, 1, 8),
    mast: new THREE.CylinderGeometry(0.7, 0.45, 1, 6),
  };
  const matCache = new Map();
  // Keyed by texIndex alone (not tower-ness too, as an earlier pass had it):
  // roughness 0.55 vs 0.6 between a tower and a building is not a visible
  // difference, and halving the material count roughly halves how many
  // per-cell InstancedMeshes the buildings/towers in a town cell need.
  const envMap = getSkyEnvMap(renderer);
  const glassTextures = texes.map((_, index) => createGlassFacadeTexture(index));
  const glassRoughnessTextures = texes.map((_, index) => createGlassRoughnessTexture(index));
  const litTextures = texes.map((_, index) => createLitWindowTexture(index));
  const interiorMaterial = createInteriorMaterial(createRoomAtlasTexture(), envMap);
  function matFor(texIndex, type) {
    const materialKind = type === 'glass' ? 'glass' : type === 'office' || type === 'civic' || type === 'retail' ? 'lit' : 'plain';
    const key = `${materialKind}:${texIndex}`;
    let mat = matCache.get(key);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color: 0xffffff, // per-instance colour carries the tone
        map: materialKind === 'glass' ? glassTextures[texIndex] : texIndex >= 0 ? texes[texIndex] : null,
        roughness: materialKind === 'glass' ? 0.28 : materialKind === 'lit' ? 0.62 : 0.82,
        roughnessMap: materialKind === 'glass' ? glassRoughnessTextures[texIndex] : null,
        metalness: materialKind === 'glass' ? 0.52 : 0.25,
        envMap: materialKind === 'glass' ? envMap : null,
        envMapIntensity: materialKind === 'glass' ? 0.28 : 0,
        emissive: materialKind === 'lit' ? 0xffffff : 0x000000,
        emissiveMap: materialKind === 'lit' && texIndex >= 0 ? litTextures[texIndex] : null,
        emissiveIntensity: materialKind === 'lit' ? 0.72 : 0,
      });
      if (materialKind === 'glass') {
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.uSunDir = { value: SUN_POSITION.clone().normalize() };
          shader.uniforms.uFlashColor = { value: new THREE.Color(0xffd9a0) };
          const common = '#include <common>';
          const dithering = '#include <dithering_fragment>';
          console.assert(shader.fragmentShader.includes(common) && shader.fragmentShader.includes(dithering), 'Glass shader chunks changed');
          shader.fragmentShader = shader.fragmentShader
            .replace(common, `${common}\n uniform vec3 uSunDir; uniform vec3 uFlashColor;`)
            .replace(dithering, `float facing = max(dot(normalize(normal), uSunDir), 0.0); gl_FragColor.rgb += uFlashColor * pow(facing, 22.0) * 0.28;\n${dithering}`);
        };
      }
      matCache.set(key, mat);
    }
    return mat;
  }

  grid.build(group, (items) => {
    const byPart = new Map();
    for (const b of items) {
      const baseKey = `${b.texIndex}:${b.type}:base`;
      if (!byPart.has(baseKey)) byPart.set(baseKey, { texIndex: b.texIndex, kind: 'base', list: [] });
      byPart.get(baseKey).list.push(b);
      if (crownGeometries[b.profile] && b.crownHeight > 0) {
        const crownKey = `${b.texIndex}:${b.type}:${b.profile}`;
        if (!byPart.has(crownKey)) byPart.set(crownKey, { texIndex: b.texIndex, kind: b.profile, list: [] });
        byPart.get(crownKey).list.push(b);
      }
    }
    const cellGroup = new THREE.Group();
    for (const part of byPart.values()) {
      const mesh = new THREE.InstancedMesh(crownGeometries[part.kind] || unitBox, matFor(part.texIndex, part.list[0].type), part.list.length);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      part.list.forEach((b, i) => {
        if (part.kind === 'base') {
          composeAt(mesh, i, b.x, b.y, b.z, b.yaw, b.w, b.h, b.d);
        } else if (part.kind === 'stepped' || part.kind === 'plant') {
          composeAt(mesh, i, b.x, b.y + b.h / 2 + b.crownHeight / 2, b.z, b.yaw, b.w * 0.72, b.crownHeight, b.d * 0.72);
        } else if (part.kind === 'mast') {
          composeAt(mesh, i, b.x, b.y + b.h / 2 + b.crownHeight / 2, b.z, 0, b.w * 0.08, b.crownHeight, b.w * 0.08);
        } else {
          composeAt(mesh, i, b.x, b.y + b.h / 2 + b.crownHeight / 2, b.z, b.yaw, b.w * 0.55, b.crownHeight, b.d * 0.55);
        }
        mesh.setColorAt(i, _color.setHex(b.colorHex));
      });
      mesh.instanceColor.needsUpdate = true;
      cellGroup.add(mesh);
    }
    const shopfronts = items.filter((building) => building.type === 'retail');
    if (shopfronts.length) {
      const shopMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), interiorMaterial, shopfronts.length);
      const cells = new Float32Array(shopfronts.length * 2);
      shopfronts.forEach((building, index) => {
        const frontX = Math.sin(building.yaw);
        const frontZ = Math.cos(building.yaw);
        const baseY = building.y - building.h / 2;
        composeAt(shopMesh, index, building.x + frontX * (building.d / 2 + 0.04), baseY + 2.25, building.z + frontZ * (building.d / 2 + 0.04), building.yaw, building.w * 0.8, 4.5, 1);
        const cell = Math.floor(positionHash(building.x, building.z, 101) * 6);
        cells[index * 2] = cell % 3;
        cells[index * 2 + 1] = Math.floor(cell / 3);
      });
      shopMesh.geometry.setAttribute('roomCell', new THREE.InstancedBufferAttribute(cells, 2));
      shopMesh.castShadow = false;
      shopMesh.receiveShadow = true;
      cellGroup.add(shopMesh);
    }
    return cellGroup;
  });
}

function createInteriorMaterial(atlas, envMap) {
  return new THREE.ShaderMaterial({
    uniforms: { roomAtlas: { value: atlas }, envMap: { value: envMap } },
    vertexShader: /* glsl */`
      attribute vec2 roomCell;
      varying vec2 vUv;
      varying vec2 vRoomCell;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vWorldTangent;
      void main() {
        vUv = uv;
        vRoomCell = roomCell;
        mat4 instanceWorld = modelMatrix * instanceMatrix;
        vec4 world = instanceWorld * vec4(position, 1.0);
        vWorldPos = world.xyz;
        vWorldNormal = normalize(mat3(instanceWorld) * vec3(0.0, 0.0, 1.0));
        vWorldTangent = normalize(mat3(instanceWorld) * vec3(1.0, 0.0, 0.0));
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */`
      uniform sampler2D roomAtlas;
      uniform samplerCube envMap;
      varying vec2 vUv;
      varying vec2 vRoomCell;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vWorldTangent;
      void main() {
        vec3 normal = normalize(vWorldNormal);
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        vec3 bitangent = normalize(cross(normal, vWorldTangent));
        vec3 dir = normalize(vec3(dot(viewDir, vWorldTangent), dot(viewDir, bitangent), dot(viewDir, normal)));
        dir.z = max(dir.z, 0.08);
        float depth = 0.8;
        float tBack = depth / dir.z;
        float tx = (dir.x > 0.0 ? (1.0 - vUv.x) : -vUv.x) / (abs(dir.x) > 0.001 ? dir.x : 0.001);
        float ty = (dir.y > 0.0 ? (1.0 - vUv.y) : -vUv.y) / (abs(dir.y) > 0.001 ? dir.y : 0.001);
        float t = min(tBack, min(abs(tx), abs(ty)));
        vec3 hit = vec3(vUv, 0.0) + dir * t;
        vec2 faceUv = t == tBack ? hit.xy : t == abs(tx) ? vec2(hit.z / depth, hit.y) : vec2(hit.x, hit.z / depth);
        faceUv = clamp(faceUv, 0.02, 0.98);
        vec2 atlasUv = (vRoomCell + faceUv) / vec2(3.0, 2.0);
        vec3 interior = texture2D(roomAtlas, atlasUv).rgb * 1.6;
        vec3 reflected = textureCube(envMap, reflect(-viewDir, normal)).rgb;
        float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 4.0);
        gl_FragColor = vec4(mix(interior, reflected, 0.04 + fresnel * 0.12), 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
}

// ── Public entry point ────────────────────────────────────────────────────────
/**
 * Build the whole road network (tarmac + street lights + roadside buildings)
 * and add it to the scene.
 * @param {THREE.WebGLRenderer} renderer  Used to prefilter the shared env map
 *   (see skyenv.js) for the city's glass towers.
 */
export function buildRoads(scene, renderer) {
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
    // Deck for a genuine bridge crossing, ground for everything else — see
    // heightFnFor(). Every road that shares a layer still sits level with
    // every other road (and the car) on that same layer at crossings/
    // junctions; a road on the OTHER layer is meant to differ in height here
    // (that's the fix), not stagger by accident, so ROAD_LIFT alone plus the
    // material's polygonOffset is still enough to prevent z-fighting within
    // a layer.
    const heightFn = heightFnFor(road);
    const ribbon = buildRoadRibbon(road.points, road.width, tex, bump, heightFn);
    group.add(ribbon);

    // Built-up streets get a raised pavement; country lanes get a gravel shoulder.
    const style = styleFor(road);
    if (style.pavement) addPavements(group, road, heightFn);
    if (style.median) addAvenueMedian(group, road, heightFn);
    if (style.shoulder) addShoulders(group, road, heightFn);
    if (style.laybys) addLaybys(group, road, heightFn);
    if (road.type === 'roundabout') addRoundaboutIsland(group, road, heightFn);
  });

  // Street lights are a CITY thing — only the built-up streets get lamps, never
  // the country lanes. Real point lights stay capped + fixed: WebGL forward
  // rendering compiles every material against the light count, so a changing
  // number of lights would trigger constant shader recompiles.
  const lampPositions = [];
  const MAX_POINT_LIGHTS = 6;
  let pointLights = 0;
  let lightToggle = 0;
  for (const road of roadData.roads) {
    if (!styleFor(road).lamps) continue; // no lamps on country lanes
    const heightFn = heightFnFor(road); // lamp foot rides the same layer as its road
    walkRoadSides(road, styleFor(road).lampSpacing ?? 38, (x, z, nx, nz) => {
      const side = lightToggle % 2 === 0 ? 1 : -1;
      // Sit the pole out on the pavement.
      const pavementWidth = styleFor(road).pavementWidth ?? PAVEMENT_W;
      const off = road.width / 2 + pavementWidth + 0.6;
      const px = x + nx * side * off;
      const pz = z + nz * side * off;
      // No lamp posts out over the river or on the bridge deck. Re-checked for
      // task 12 (RIVER_HALF_WIDTH 42→60): this margin only ever bites where the
      // SVG network itself runs near the water (the bridge approaches), not
      // along the new quay roads (those are built separately in water.js), so
      // it doesn't need to grow in step with the quay geometry.
      if (riverDistance(px, pz) < riverHalfWidth(px) + 6) { lightToggle++; return; }
      // Task 13: same reasoning as the buildings check above — the viaducts now
      // run well past this river margin, so also exclude the full corridor.
      if (onCrossingCorridor(px, pz)) { lightToggle++; return; }
      // Only the first few, and only near the start, get a real light.
      const withLight = pointLights < MAX_POINT_LIGHTS && Math.hypot(px, pz) < 120;
      if (withLight) pointLights++;
      const base = heightFn(px, pz);
      // toward road = opposite of the outward normal
      const bx = px + (-nx * side) * 0.5;
      const bz = pz + (-nz * side) * 0.5;
      lampPositions.push({ x: px, z: pz, base, bx, bz });
      if (withLight) {
        // Point light lives on the main group, not a per-lamp object: toggling
        // a light's visibility changes the scene light count and forces shader
        // recompiles (jank), so the capped handful stays put.
        const pl = new THREE.PointLight(0xff8833, 0.25, 12);
        pl.position.set(bx, 4.6 + base, bz);
        group.add(pl);
      }
      lightToggle++;
    });
  }
  buildStreetLampInstances(group, lampPositions);

  // Roadside buildings + skyline towers, batched (see collectBuildingsAlong's
  // comment) and bucketed spatially so only nearby town cells are drawn.
  const texes = [];
  for (let i = 0; i < 6; i++) texes.push(createBuildingTexture(i < 3, i));
  // Define the city layout once. Rendering can rebuild its bucket meshes or
  // mount the road group again without regenerating or changing a building.
  if (!DEFINED_CITY_BUILDINGS) {
    const definedBuildings = [];
    for (const [roadIndex, road] of roadData.roads.entries()) {
      if (styleFor(road).frontages) collectBuildingsAlong(road, roadIndex, heightFnFor(road), definedBuildings);
    }
    collectCityBlocks(definedBuildings);
    collectSkyline(definedBuildings, texes.length);
    DEFINED_CITY_BUILDINGS = Object.freeze(definedBuildings.map((building) => Object.freeze(building)));
  }
  const buildingItems = DEFINED_CITY_BUILDINGS.slice();
  PLACED_BUILDINGS = buildingItems;
  const buildingGrid = createBucketGrid();
  for (const b of buildingItems) buildingGrid.add(b.x, b.z, b);
  buildBuildingLayer(group, buildingGrid, texes, renderer);

  scene.add(group);

  return {
    group,
    update(pos) {
      // The town is a landmark — keep it visible out to the FAR ring rather
      // than the closer MID ring the rest of the scenery uses.
      buildingGrid.update(pos, { max: LOD.FAR });
    },
  };
}
