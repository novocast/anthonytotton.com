import * as THREE from 'three';
import roadData from './roads.data.json';
import { createRoadTexture, createRoadBumpTexture, createBuildingTexture } from './textures.js';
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
  if (!road.deck) return groundHeight;
  const which = road.deckBridges;
  if (!which || !which.length) return terrainHeight;
  const subset = which.map((i) => BRIDGES[i]);
  return (x, z) => bridgeSurfaceHeight(x, z, subset);
}

// City centre (world) — town buildings taper in height with distance from here.
// Kept in sync with the ring-road centre in design/roads.svg.
const CITY_CX = 0;
const CITY_CZ = -480;

// Flatten every road into segments once, for cheap distance queries. `road` is
// carried along so a hit can be named (nearestRoad below) as well as measured.
const SEGMENTS = [];
roadData.roads.forEach((road, index) => {
  for (let i = 0; i < road.points.length - 1; i++) {
    const [ax, az] = road.points[i];
    const [bx, bz] = road.points[i + 1];
    SEGMENTS.push({ ax, az, bx, bz, w: road.width, road, index });
  }
});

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
  for (const s of SEGMENTS) {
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
    ref: best.road.ref ?? `#${best.index}`,
    name: best.road.name,
    class: best.road.class,
    index: best.index,
    dist: bestD,
    onRoad: bestD <= 0,
  };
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

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

// Per-class road properties. Everything that used to branch on road.width
// branches on road.class instead — see documentation/tasks/08-road-classes.md.
const ROAD_STYLE = {
  arterial: { pavement: false, shoulder: true, lamps: false, frontages: false },
  street: { pavement: true, shoulder: false, lamps: true, frontages: true },
  lane: { pavement: false, shoulder: true, lamps: false, frontages: false },
  ridge: { pavement: false, shoulder: true, lamps: false, frontages: false },
  quay: { pavement: true, shoulder: false, lamps: true, frontages: true },
};

// Roads baked before data-class existed have no class — treat as lane.
function styleFor(road) {
  return ROAD_STYLE[road.class] || ROAD_STYLE.lane;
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
  const offset = road.width / 2 + PAVEMENT_W / 2;
  for (const side of [1, -1]) {
    group.add(buildFlankRibbon(road.points, side * offset, PAVEMENT_W, CURB_H, pavementMat, heightFn));
  }
}

// Gravel/dirt shoulder for country lanes: a narrow strip just above the grass
// (below the tarmac) so the road edge grades tarmac → gravel → verge instead of
// a razor line into grass.
const SHOULDER_W = 1.2;
const shoulderMat = new THREE.MeshStandardMaterial({
  color: 0x6a5f52,
  roughness: 1.0,
  metalness: 0.0,
});

function addShoulders(group, road, heightFn) {
  const offset = road.width / 2 + SHOULDER_W / 2;
  for (const side of [1, -1]) {
    group.add(buildFlankRibbon(road.points, side * offset, SHOULDER_W, 0.01, shoulderMat, heightFn));
  }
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
function collectBuildingsAlong(road, heightFn, out) {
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
      const h = 3 + (1 - Math.min(distFromCentre, 1) * 0.6) * (7 + ((along * 13) % 11));
      const w = 3 + ((along * 5) % 4);
      const d = 3 + ((along * 3) % 4);

      const useTex = ((along * 7) | 0) % 3 !== 0;
      out.push({
        x: bx, y: heightFn(bx, bz) + h / 2 - 0.25, z: bz, w, h, d,
        // Face the building toward the road.
        yaw: Math.atan2(-nx * side, -nz * side),
        texIndex: useTex ? ((along | 0) % 6) : -1,
        colorHex: useTex ? 0x8899aa : buildingColors[(along | 0) % buildingColors.length],
        tower: false,
      });
    }
  });
}

// ── Downtown skyline ─────────────────────────────────────────────────────────
// A cluster of proper towers around the city centre so the skyline reads as a
// real silhouette from the start ridge ~900m away (they sit deep in the sunset
// haze, which is exactly the effect). Collected into the same building batch
// (see collectBuildingsAlong's comment above) rather than its own draw calls.
function collectSkyline(out, texCount) {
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
    if (riverDistance(x, z) < riverHalfWidth(x) + 12) continue;
    if (quayWeight(x, z) > 0.05) continue; // keep the skyline off the quay terrace too
    if (onCrossingCorridor(x, z)) continue; // ...and off the viaducts (task 13)

    // Tallest at the core, tapering outward — classic downtown massing.
    const core = 1 - Math.min(r / 220, 1);
    const h = 22 + Math.random() * 28 + core * 45;
    const w = 14 + Math.random() * 16;
    const d = 12 + Math.random() * 14;

    out.push({
      // Skyline towers are never on a deck — onCrossingCorridor() above
      // already excludes the whole corridor — so this is groundHeight in
      // spirit even though outside a corridor it's numerically identical to
      // terrainHeight.
      x, y: groundHeight(x, z) + h / 2 - 0.5, z, w, h, d,
      yaw: Math.random() * Math.PI,
      texIndex: placed % texCount,
      colorHex: 0x7a8698,
      tower: true,
    });
    placed++;
  }
}

// Build the batched InstancedMeshes for one bucket cell's buildings/towers,
// grouped by (texture, tower-ness) since those two things determine the
// material. Materials are cached across cells so equal buckets share one
// material/shader instead of recompiling per cell.
function buildBuildingLayer(group, grid, texes) {
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const matCache = new Map();
  // Keyed by texIndex alone (not tower-ness too, as an earlier pass had it):
  // roughness 0.55 vs 0.6 between a tower and a building is not a visible
  // difference, and halving the material count roughly halves how many
  // per-cell InstancedMeshes the buildings/towers in a town cell need.
  function matFor(texIndex) {
    let mat = matCache.get(texIndex);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color: 0xffffff, // per-instance colour carries the tone
        map: texIndex >= 0 ? texes[texIndex] : null,
        roughness: 0.55,
        metalness: 0.3,
      });
      matCache.set(texIndex, mat);
    }
    return mat;
  }

  grid.build(group, (items) => {
    const byTex = new Map();
    for (const b of items) {
      if (!byTex.has(b.texIndex)) byTex.set(b.texIndex, []);
      byTex.get(b.texIndex).push(b);
    }
    const cellGroup = new THREE.Group();
    for (const [texIndex, list] of byTex) {
      const mesh = new THREE.InstancedMesh(unitBox, matFor(texIndex), list.length);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      list.forEach((b, i) => {
        composeAt(mesh, i, b.x, b.y, b.z, b.yaw, b.w, b.h, b.d);
        mesh.setColorAt(i, _color.setHex(b.colorHex));
      });
      mesh.instanceColor.needsUpdate = true;
      cellGroup.add(mesh);
    }
    return cellGroup;
  });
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
    if (style.shoulder) addShoulders(group, road, heightFn);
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
    walkRoadSides(road, 38, (x, z, nx, nz) => {
      const side = lightToggle % 2 === 0 ? 1 : -1;
      // Sit the pole out on the pavement.
      const off = road.width / 2 + PAVEMENT_W + 0.6;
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
  for (let i = 0; i < 6; i++) texes.push(createBuildingTexture(i < 3));
  const buildingItems = [];
  for (const road of roadData.roads) {
    if (styleFor(road).frontages) collectBuildingsAlong(road, heightFnFor(road), buildingItems);
  }
  collectSkyline(buildingItems, texes.length);
  const buildingGrid = createBucketGrid();
  for (const b of buildingItems) buildingGrid.add(b.x, b.z, b);
  buildBuildingLayer(group, buildingGrid, texes);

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
