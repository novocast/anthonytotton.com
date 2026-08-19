import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  createWaterNormalTexture,
  createSunGlitterTexture,
  createWarehouseArchTexture,
  createViaductArchTexture,
} from './textures.js';
import { SUN_POSITION } from './skybox.js';
import { getSkyEnvMap } from './skyenv.js';
import {
  RIVER_CENTERLINE,
  riverHalfWidth,
  waterSurfaceY,
  WATER_Y,
  QUAY_Y,
  BRIDGES,
  bridgeDeckHeight,
  bridgeSurfaceHeight,
  bridgePoint,
  terrainHeight,
  groundHeight,
  quayWeight,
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
// `d` may be a number or a function of the station (x, z) — the river's channel
// edge, quay line and warehouse row are all measured out from a half-width that
// now varies along the river, so a constant offset would drift off the water.
function offsetLine(line, d) {
  const dAt = typeof d === 'function' ? d : () => d;
  const out = [];
  for (let i = 0; i < line.length; i++) {
    const [x, z] = line[i];
    const prev = line[i - 1] || line[i];
    const next = line[i + 1] || line[i];
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const dd = dAt(x, z);
    out.push([x + (-tz) * dd, z + tx * dd]);
  }
  return out;
}

// Generic flat ribbon following a centreline, each vertex at height fn(x, z).
//
// `halfWidth` may be a number (constant width, the original behaviour) or a
// function of the centreline station's x — the river tapers from a 28m to a 105m
// half-width now, so a single number no longer describes it.
//
// `heightFn` is called as (x, z, cx, cz): the vertex's own position plus the
// CENTRELINE station it was swept from. The river needs that fourth argument:
// its surface falls west-to-east (waterSurfaceY), and evaluating that at each
// edge vertex's own x would give the left and right edge different heights and
// visibly cant the water across a 210m-wide channel. Passing the station lets
// buildRiver hold both edges of a station at one height. Callers that don't care
// (the quays, which follow the ground) simply ignore it.
function ribbon(centreline, halfWidth, heightFn, uvScale = 40) {
  const hwAt = typeof halfWidth === 'function' ? halfWidth : () => halfWidth;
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
    const hw = hwAt(x, z);
    const lx = x + nx * hw, lz = z + nz * hw;
    const rx = x - nx * hw, rz = z - nz * hw;
    positions.push(lx, heightFn(lx, lz, x, z), lz); uvs.push(0, v);
    positions.push(rx, heightFn(rx, rz, x, z), rz); uvs.push(1, v);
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
// stay at the water's edge and duck beneath the deck. Task 12: groundHeight()
// now includes the quay terrace itself, so calling it here (rather than the old
// raw GROUND_BASE + terrainDisplacement) is what lands the quay roads ON the
// terrace instead of 1.5m below it.
function bankHeight(x, z) {
  return groundHeight(x, z);
}

// ── River ribbon: a wide flat strip following the centreline at WATER_Y ──────
function buildRiver(group, renderer) {
  // Width tapers along the river, and the surface FALLS along it (-8 in the
  // headwater to -24 at the estuary — see waterSurfaceY). Both edge vertices of
  // a station take that station's own surface height (the 3rd/4th ribbon()
  // args), so the water stays dead level across the channel and only tilts
  // along it: ~1.6% through the west taper, 0.86% through the east, which is
  // under a degree and reads as flat while making the river visibly run downhill.
  const geo = ribbon(
    RIVER_CENTERLINE,
    (x) => riverHalfWidth(x),
    (vx, vz, cx) => waterSurfaceY(cx),
    60,
  );

  const normalMap = createWaterNormalTexture();
  normalMap.repeat.set(8, 60);
  const envMap = getSkyEnvMap(renderer);

  // Sunset grade: a dark slate body so steep views read as deep, cool water,
  // while the low-roughness metallic surface catches the burning-orange horizon
  // of the sunset env map at grazing angles (the view down the river from the
  // bridge). The old teal base is gone.
  const mat = new THREE.MeshStandardMaterial({
    color: 0x34313c,
    roughness: 0.62,
    metalness: 0.08,
    envMap,
    envMapIntensity: 0.22,
    normalMap,
    normalScale: new THREE.Vector2(1.3, 1.3),
    transparent: true,
    opacity: 0.9,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  group.add(mesh);
  return normalMap;
}

// ── Sun glitter: the low sun's reflection smeared down the river ─────────────
// A long, narrow additive plane laid flat on the water at the main bridge,
// aligned along the sun's horizontal azimuth. From the bridge the sun sits
// low to the NNE and its azimuth rakes across the first ~40m of the channel,
// so a finite glitter patch reads as its reflection. Pure geometry + one
// texture — no shader work, no per-frame cost.
function buildSunGlitter(group) {
  const main = BRIDGES[0];
  // Horizontal unit vector toward the sun (world XZ).
  const ax = SUN_POSITION.x, az = SUN_POSITION.z;
  const al = Math.hypot(ax, az) || 1;
  const ux = ax / al, uz = az / al;

  // Task 12: the water is now 15m lower and the river 18m wider, so the old
  // 64m-long patch offset 26m out no longer reliably sits over open water
  // (visible from the much higher deck) — lengthened and pushed further out.
  const LENGTH = 110, WIDTH = 15;
  // Push the patch out from the bridge along the azimuth so it sits over open
  // water rather than under the deck.
  const cx = main.x + ux * 40;
  const cz = main.z + uz * 40;

  const geo = new THREE.PlaneGeometry(WIDTH, LENGTH);
  geo.rotateX(-Math.PI / 2);                       // lay it flat: length → world -Z
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    map: createSunGlitterTexture(),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    opacity: 0.3,
    fog: false,
  }));
  mesh.rotation.y = Math.atan2(-ux, -uz);          // swing length onto the azimuth
  mesh.position.set(cx, WATER_Y + 0.08, cz);       // just above the surface
  mesh.renderOrder = 1;                            // draw over the water ribbon
  group.add(mesh);
}

// ── Quayside embankment roads along both banks, ducking under the bridge ──────
// TODO (task 12 Part D.4): these are flat grey strips, built directly here as a
// stopgap. Task 8 defines a `quay` road class and task 22 authors the real
// layout in design/roads.svg — once that lands, delete this function and let
// src/roads.js build these as proper roads instead, which gets them tarmac
// texture, kerbs and lamps for free instead of a flat grey strip.
function buildQuays(group) {
  // 8m of quay in front of the road for the wall, coping and railings. Tracks
  // the tapering channel edge rather than a fixed 70m, so the strips stay at the
  // water's edge instead of drifting into it in the west and onto the bank east.
  const off = (x) => riverHalfWidth(x) + 10;
  const north = offsetLine(RIVER_CENTERLINE, off);
  const south = offsetLine(RIVER_CENTERLINE, (x) => -off(x));
  const mat = new THREE.MeshStandardMaterial({ color: 0x40403f, roughness: 0.9, metalness: 0.0 });
  for (const line of [north, south]) {
    // halfWidth 6 = 12m wide — a real quayside road, not a footpath.
    const geo = ribbon(line, 6, (x, z) => bankHeight(x, z) + 0.06, 16);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
}

// ── Quay retaining wall (task 12 Part C, Option 1) ────────────────────────────
// A real vertical masonry face, not just a steep smoothstep in the height
// field — this is what makes the terrace read as a built quayside rather than
// a grassy bank. Built as an explicit ribbon-style strip rather than through
// the generic ribbon() helper above: ribbon() sweeps its "width" sideways in
// the horizontal plane (for a flat road/river surface), but here the sweep is
// vertical — a top vertex on the terrace and a bottom vertex below the water —
// following a single offset line in XZ. Only emitted where quayWeight() says
// the terrace actually exists, so the wall starts and stops with it instead of
// running the length of the whole river.
function buildQuayWalls(group) {
  // DoubleSide: the face is seen both from the quay above (looking down/out)
  // and from water level (looking up), and it's a single-sided strip, not a
  // closed solid, so backface culling would make it vanish from one side.
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x6e675c, roughness: 0.95, side: THREE.DoubleSide });
  const copeMat = new THREE.MeshStandardMaterial({ color: 0x7d7669, roughness: 0.85 });

  for (const side of [1, -1]) {
    const line = offsetLine(RIVER_CENTERLINE, (x) => side * (riverHalfWidth(x) + 1));

    // The wall face itself: top vertex at the terrace, bottom vertex 2m below
    // the water surface so no gap shows at any wave/camera angle.
    {
      const positions = [];
      const uvs = [];
      const indices = [];
      let cumLen = 0;
      let prevIdx = -1;
      let idx = 0;
      for (let i = 0; i < line.length; i++) {
        const [x, z] = line[i];
        if (i > 0) cumLen += Math.hypot(x - line[i - 1][0], z - line[i - 1][1]);
        if (quayWeight(x, z) <= 0.05) { prevIdx = -1; continue; } // no quay here — gap
        // Bottom vertex 2m below the LOCAL water surface. Inside the quay's own
        // x -350..350 range waterSurfaceY only departs from WATER_Y by ~0.3m at
        // the outermost fade, but keying off it means the wall face can never be
        // left short of the water if the quay range or the taper is widened.
        positions.push(x, QUAY_Y, z, x, waterSurfaceY(x) - 2, z);
        uvs.push(0, cumLen / 6, 1, cumLen / 6);
        const i0 = idx; idx += 2;
        if (prevIdx >= 0) indices.push(prevIdx, i0, prevIdx + 1, prevIdx + 1, i0, i0 + 1);
        prevIdx = i0;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const wall = new THREE.Mesh(geo, wallMat);
      wall.receiveShadow = true;
      wall.castShadow = true;
      group.add(wall);
    }

    // Coping course: a thin box strip standing proud along the top of the wall.
    // The single detail that most makes stonework read as stonework.
    {
      const copeHalf = 0.6;   // half-width either side of the wall line
      const copeRise = 0.4;   // how far it stands proud of the terrace
      const positions = [];
      const indices = [];
      let prevIdx = -1;
      let idx = 0;
      for (let i = 0; i < line.length; i++) {
        const [x, z] = line[i];
        if (quayWeight(x, z) <= 0.05) { prevIdx = -1; continue; }
        const prev = line[i - 1] || line[i];
        const next = line[i + 1] || line[i];
        let tx = next[0] - prev[0], tz = next[1] - prev[1];
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl; tz /= tl;
        const nx = -tz, nz = tx;
        const lx = x + nx * copeHalf, lz = z + nz * copeHalf;
        const rx = x - nx * copeHalf, rz = z - nz * copeHalf;
        const topY = QUAY_Y + copeRise, botY = QUAY_Y;
        positions.push(lx, topY, lz, rx, topY, rz, lx, botY, lz, rx, botY, rz);
        const i0 = idx; idx += 4;
        if (prevIdx >= 0) {
          const b = prevIdx, c = i0;
          indices.push(b, c, b + 1, b + 1, c, c + 1);              // top
          indices.push(b, b + 2, c, c, b + 2, c + 2);               // land-side face
          indices.push(b + 1, c + 1, b + 3, b + 3, c + 1, c + 3);   // river-side face
        }
        prevIdx = i0;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const cope = new THREE.Mesh(geo, copeMat);
      cope.castShadow = true;
      cope.receiveShadow = true;
      group.add(cope);
    }
  }
}

// ── Warehouse arches — quayside frontage along the land side ─────────────────
// A row of instanced boxes with an arched brick-recess facade (see
// createWarehouseArchTexture), set against the bank where the flat terrace
// eases into the natural-bank blend zone — this is what fills the gap between
// the quay road and the rising ground behind it, so the quay reads as a built
// waterfront instead of a road that just stops at a hedge. One InstancedMesh
// for the whole row, both banks.
const WAREHOUSE_COUNT = 20;   // 15–25 per the task spec

function buildWarehouseArches(group) {
  const { map, bumpMap } = createWarehouseArchTexture();
  const mat = new THREE.MeshStandardMaterial({
    map, bumpMap, bumpScale: 0.35,
    color: 0xd8b8a8, roughness: 0.85, metalness: 0.05,
  });
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, WAREHOUSE_COUNT);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  // Terrace's outer edge, where it meets the blend. Follows the tapering channel
  // edge like the quay line does — though in practice the warehouses only ever
  // land where quayWeight > 0.15, i.e. inside the town stretch where the taper is
  // pinned at 60 and this returns the original 88.
  const rowOffset = (x) => riverHalfWidth(x) + 28;
  const spacing = 26;                      // along-bank gap between warehouses
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const color = new THREE.Color();

  let placed = 0;
  for (const side of [1, -1]) {
    const line = offsetLine(RIVER_CENTERLINE, (x) => side * rowOffset(x));
    let cumLen = 0;
    let nextAt = spacing * 0.5;
    for (let i = 1; i < line.length && placed < WAREHOUSE_COUNT; i++) {
      const [ax, az] = line[i - 1];
      const [bx, bz] = line[i];
      const segLen = Math.hypot(bx - ax, bz - az);
      while (nextAt < cumLen + segLen && placed < WAREHOUSE_COUNT) {
        const t = (nextAt - cumLen) / segLen;
        const x = ax + (bx - ax) * t;
        const z = az + (bz - az) * t;
        // Only where the quayside actually reaches this far out (the blend
        // zone, not deep countryside past the town's built-up stretch).
        if (quayWeight(x, z) > 0.15) {
          const w = 9 + Math.random() * 5;
          const d = 6 + Math.random() * 1.5;
          const h = 6 + Math.random() * 3;
          const y = QUAY_Y + h / 2 - 0.3; // base sunk slightly into the terrace
          q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(bx - ax, bz - az) + Math.PI / 2);
          m4.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(w, h, d));
          mesh.setMatrixAt(placed, m4);
          mesh.setColorAt(placed, color.setHSL(0.06, 0.28, 0.4 + Math.random() * 0.12));
          placed++;
        }
        nextAt += spacing;
      }
      cumLen += segLen;
    }
  }
  mesh.count = placed;
  group.add(mesh);
}

// World height of the deck crown at a point `along` a bridge's own corridor
// axis (across=0, i.e. the centreline) — used throughout buildBridge/
// buildViaducts instead of terrainHeight(b.x, z) so every structure follows
// the corridor's own bearing rather than assuming it runs along world Z.
function crownHeight(b, along) {
  const [x, z] = bridgePoint(b, along, 0);
  return terrainHeight(x, z);
}

// ── Bridge structure (deck slab + railings + tall piers) ─────────────────────
// Built once per crossing in terrain.js BRIDGES. Each structure follows the
// bridge's own corridor axis (bridgePoint maps along/across -> world x/z, see
// heightfield.js) rather than assuming a N-S span — at angle=0 (BRIDGES[0])
// along/across ARE world z/x, so this is visually identical to the old
// axis-aligned version for the main bridge. The deck crown is read straight
// off terrainHeight so the stonework always tucks just under the baked tarmac.
function buildBridge(group, b) {
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x8a8378, roughness: 0.85, metalness: 0.05 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0x3a3a40, roughness: 0.5, metalness: 0.6 });
  const pierMat = new THREE.MeshStandardMaterial({ color: 0x6f6a60, roughness: 0.9, metalness: 0.05 });

  const span = b.flatZ + b.rampZ;
  const along0 = -span;
  const along1 = span;
  const step = 4;
  const deckHalf = b.halfX + 1.5;

  // Deck slab: a thick ribbon under the road following the deck crown.
  {
    const positions = [];
    const indices = [];
    let row = 0;
    for (let along = along0; along <= along1 + 0.001; along += step) {
      const top = crownHeight(b, along) - 0.18; // just under the tarmac
      const yb = top - 1.3;                       // slab underside
      const [lx, lz] = bridgePoint(b, along, -deckHalf);
      const [rx, rz] = bridgePoint(b, along, deckHalf);
      positions.push(lx, top, lz);
      positions.push(rx, top, rz);
      positions.push(lx, yb, lz);
      positions.push(rx, yb, rz);
      if (row > 0) {
        const base = (row - 1) * 4;
        const c = row * 4;
        indices.push(base, c, base + 1, base + 1, c, c + 1);              // top
        indices.push(base, base + 2, c, c, base + 2, c + 2);              // left
        indices.push(base + 1, c + 1, base + 3, base + 3, c + 1, c + 3);  // right
        indices.push(base + 2, base + 3, c + 2, c + 2, base + 3, c + 3);  // bottom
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
    const acrossR = side * (deckHalf - 0.4);
    for (let along = along0; along < along1; along += step) {
      const alongC = along + step / 2;
      const y = crownHeight(b, alongC) + 0.95;
      const [rx, rz] = bridgePoint(b, alongC, acrossR);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, step + 0.2), railMat);
      rail.position.set(rx, y, rz);
      // Local Z (the box's long axis, length step+0.2) maps to world
      // (sin theta, cos theta) under rotation.y = theta (three.js's Ry) — set
      // theta = b.angle so the rail segment's length lies along the
      // corridor's own along-axis direction (sin a, cos a) instead of world Z.
      rail.rotation.y = b.angle || 0;
      rail.castShadow = true;
      group.add(rail);
    }
    for (let along = along0; along <= along1 + 0.001; along += 6) {
      const [px, pz] = bridgePoint(b, along, acrossR);
      const post = new THREE.Mesh(postGeo, railMat);
      post.position.set(px, crownHeight(b, along) + 0.4, pz);
      post.castShadow = true;
      group.add(post);
    }
  }

  // Tall support piers dropping from the deck to the riverbed, in the water.
  // Task 12: with WATER_Y now 15m lower, these piers are ~22m tall — the old
  // 3-piers-of-1.5m-radius reading as spindly sticks. Fewer, fatter piers
  // (2 of 3.2/4.0 instead of 3 of 1.5/1.9) look right at that height.
  const footY = WATER_Y - 3.5;
  const pierGeo = new THREE.CylinderGeometry(3.2, 4.0, 1, 10);
  for (const along of [-30, 30]) {
    const [cx, cz] = bridgePoint(b, along, 0);
    const deckBottom = bridgeDeckHeight(cx, cz, b) - 1.4;
    const h = deckBottom - footY;
    for (const side of [-1, 1]) {
      const [px, pz] = bridgePoint(b, along, side * (deckHalf - 3.0));
      const pier = new THREE.Mesh(pierGeo, pierMat);
      pier.scale.y = h;
      pier.position.set(px, footY + h / 2, pz);
      pier.castShadow = true;
      pier.receiveShadow = true;
      group.add(pier);
    }
  }
}

// ── Bridge approach viaducts (task 13) ────────────────────────────────────────
// Both banks of every crossing in BRIDGES need masonry arch viaducts carrying
// the road from grade up to deck height — task 12's longer ramps left the road
// riding on nothing for the whole ramp zone (0–8.5m of "floating tarmac" at the
// main bridge), and the cropped Tyne Bridge GLB deliberately has its own real
// approach viaducts removed (see the comment above loadBridgeModel), so the app
// has to supply them. One bay per VIADUCT_BAY metres of ramp, on both
// approaches, of every bridge — everything instanced or merged so the whole
// thing stays a handful of draw calls per bridge (see the Risks section of the
// task doc).
const VIADUCT_BAY = 14;              // metres between pier centres
const VIADUCT_MIN_CLEARANCE = 1.2;   // below this the road is effectively at grade

// Half-width (world units) of the Tyne Bridge GLB's own roadway plane. Measured
// rather than guessed, using the same zero-dep GLB parsing as bake-bridge.mjs
// against the baked public/models/tynebridge.glb: every vertex within 0.08m of
// TYNE_MODEL_ROAD_Y (28.4, see below) forms a flat deck plane spanning EXACTLY
// x ∈ [-12.51, 12.51] (346 vertices, sharp clusters right at |x| ≈ 12.5 and
// nothing beyond). Widening the y-tolerance to sample other structure at that
// height (truss/tower members passing through) drags in vertices out past
// |x| = 23, which is what the naive b.halfX + 1.5 = 15.5 formula would land
// between — close enough to LOOK right but not actually on the model's deck
// edge. Using the tight measurement here instead means the viaduct's own deck
// slab and parapets land exactly flush with the model's, per the "Adjust
// deckHalf to match the model" risk note in the task doc. Only bridges with
// `style: 'arch'` use this model, so only they need it.
const TYNE_DECK_HALF = 12.5;

/**
 * Masonry arch viaduct carrying the roadway from grade up to the bridge deck.
 * One bay per VIADUCT_BAY metres along the ramp zone, on both sides of the main
 * span. Built in the order the task doc recommends: (2) deck slab and
 * (4) parapets first — those alone fix "floating tarmac" and give the
 * channelled corridor — then (1) piers, then (3) spandrel arches last (only
 * for `style: 'arch'` bridges; 'plain' stops at piers + parapet). Everything is
 * either one merged BufferGeometry ribbon or one InstancedMesh per bridge, so
 * the naive ~9 bays × 2 sides × 4 pieces × 2 approaches mesh count collapses to
 * a handful of draw calls.
 */
function buildViaducts(group, b) {
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x7d7568, roughness: 0.92, metalness: 0.02 });
  const deckHalf = b.style === 'arch' ? TYNE_DECK_HALF : b.halfX + 1.5;
  const angle = b.angle || 0;

  // The two approach ranges (toward -along and toward +along from the crossing
  // centre) — `along` the corridor's own axis, not necessarily world z (see
  // bridgePoint in heightfield.js). Each starts b.flatZ + 2 out from the centre
  // rather than exactly b.flatZ — leaving a small overlap gap the model's/
  // procedural bridge's own deck covers — and runs to grade at
  // b.flatZ + b.rampZ. See the z-fighting risk note.
  const ranges = [
    { dir: -1, a0: -(b.flatZ + b.rampZ), a1: -(b.flatZ + 2) },
    { dir: 1, a0: b.flatZ + 2, a1: b.flatZ + b.rampZ },
  ];
  if (ranges[0].a0 >= ranges[0].a1) return; // rampZ too short for any of this

  const step = 4;

  // ── (2) Deck slab — the single highest-value piece: turns the floating tarmac
  // into solid viaduct immediately, before any arch exists. One merged
  // BufferGeometry across both approaches — a strip per approach, broken
  // between them (via a fresh `row` count) so the main-span gap isn't bridged
  // by a stray quad. Same recipe as buildBridge's slab above, just restricted
  // to the ramp range instead of the whole span; it already follows
  // crownHeight(b, along) - 0.18, so it tracks the ramp automatically.
  {
    const positions = [];
    const indices = [];
    let idx = 0;
    for (const { a0, a1 } of ranges) {
      let row = 0;
      for (let along = a0; along <= a1 + 0.001; along += step) {
        const top = crownHeight(b, along) - 0.18; // just under the tarmac
        const yb = top - 1.3;                       // slab underside
        const [lx, lz] = bridgePoint(b, along, -deckHalf);
        const [rx, rz] = bridgePoint(b, along, deckHalf);
        positions.push(
          lx, top, lz,
          rx, top, rz,
          lx, yb, lz,
          rx, yb, rz,
        );
        if (row > 0) {
          const base = idx - 4, c = idx;
          indices.push(base, c, base + 1, base + 1, c, c + 1);              // top
          indices.push(base, base + 2, c, c, base + 2, c + 2);              // left
          indices.push(base + 1, c + 1, base + 3, base + 3, c + 1, c + 3);  // right
          indices.push(base + 2, base + 3, c + 2, c + 2, base + 3, c + 3);  // bottom
        }
        idx += 4;
        row++;
      }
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

  // ── (4) Parapets — continuous stone wall ribbons down both edges, standing on
  // the deck slab. Masonry, not the metal railings buildBridge uses — the real
  // approaches were solid parapet walls, not a rail. One merged geometry for
  // both sides and both approaches (4 strips, broken between each), same
  // top/outer-face/inner-face triangle scheme as buildQuayWalls' coping course.
  {
    const positions = [];
    const indices = [];
    let idx = 0;
    const half = 0.2; // half-thickness of the 0.4m-thick wall
    for (const side of [-1, 1]) {
      const acrossR = side * (deckHalf - 0.3);
      for (const { a0, a1 } of ranges) {
        let row = 0;
        for (let along = a0; along <= a1 + 0.001; along += step) {
          const topY = crownHeight(b, along) + 0.9;
          const botY = crownHeight(b, along) - 0.05; // set into the slab a touch
          const [lx, lz] = bridgePoint(b, along, acrossR - half);
          const [rx, rz] = bridgePoint(b, along, acrossR + half);
          positions.push(
            lx, topY, lz,
            rx, topY, rz,
            lx, botY, lz,
            rx, botY, rz,
          );
          if (row > 0) {
            const base = idx - 4, c = idx;
            indices.push(base, c, base + 1, base + 1, c, c + 1);              // top
            indices.push(base, base + 2, c, c, base + 2, c + 2);              // outer face
            indices.push(base + 1, c + 1, base + 3, base + 3, c + 1, c + 3);  // inner face
          }
          idx += 4;
          row++;
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const parapets = new THREE.Mesh(geo, stoneMat);
    parapets.castShadow = true;
    parapets.receiveShadow = true;
    group.add(parapets);
  }

  // Collect bay centres on both approaches where there is real clearance — used
  // by piers (1) and spandrels (3) below. Below VIADUCT_MIN_CLEARANCE the road
  // is effectively at grade and needs no arch structure under it (the deck slab
  // above already covers that stretch, sitting almost straight on the ground).
  const bays = [];
  for (const { dir } of ranges) {
    for (let d = b.flatZ + VIADUCT_BAY / 2; d < b.flatZ + b.rampZ; d += VIADUCT_BAY) {
      const along = dir * d;
      const [cx, cz] = bridgePoint(b, along, 0);
      const top = bridgeSurfaceHeight(cx, cz);
      const ground = groundHeight(cx, cz);
      if (top - ground < VIADUCT_MIN_CLEARANCE) continue;
      bays.push({ along, top, ground });
    }
  }
  if (!bays.length) return;

  // ── (1) Piers — two per bay, one each side of the deck. A 4-sided cylinder
  // rotated 45° gives a cheap "battered" (tapered) pier look for one tris cost,
  // per the task doc's cheaper alternative to a scaled box. One InstancedMesh.
  {
    const pierGeo = new THREE.CylinderGeometry(1.5, 1.9, 1, 4);
    pierGeo.rotateY(Math.PI / 4);
    const piers = new THREE.InstancedMesh(pierGeo, stoneMat, bays.length * 2);
    piers.castShadow = true;
    piers.receiveShadow = true;
    const m4 = new THREE.Matrix4();
    let pi = 0;
    for (const bay of bays) {
      const deckUnderside = bay.top - 1.6;
      const base = bay.ground - 0.4;
      const h = deckUnderside - base;
      if (h <= 0.1) continue; // guarded by VIADUCT_MIN_CLEARANCE above; belt & braces
      for (const side of [-1, 1]) {
        const [x, z] = bridgePoint(b, bay.along, side * (deckHalf - 2.2));
        m4.makeScale(1, h, 1);
        m4.setPosition(x, base + h / 2, z);
        piers.setMatrixAt(pi++, m4);
      }
    }
    piers.count = pi;
    group.add(piers);
  }

  // ── (3) Spandrel walls — last, as the task doc says: most fiddly, least
  // visible. A plane per bay per side spanning the bay width, with the arch
  // opening cut into it by createViaductArchTexture's alpha channel. Only for
  // `style: 'arch'` bridges (Part D) — the plain crossing stops at the parapet.
  // One InstancedMesh, one texture (createViaductArchTexture is called once per
  // arch bridge and reused across every bay via the instances' transforms).
  if (b.style === 'arch') {
    const archMap = createViaductArchTexture();
    const spandrelMat = new THREE.MeshStandardMaterial({
      map: archMap,
      transparent: true,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      roughness: 0.9,
      metalness: 0.02,
    });
    // Pre-rotate the base plane 90° about Y so its local width axis lands on
    // the corridor's own along-axis and its face normal lands on the
    // across-axis (facing outward) — then a further rotateY(angle) swings that
    // onto the corridor's actual world bearing (angle=0 leaves it on world Z,
    // exactly as before). Per-instance transforms then only need scale + position.
    const spandrelGeo = new THREE.PlaneGeometry(1, 1);
    spandrelGeo.rotateY(Math.PI / 2 + angle);
    const spandrels = new THREE.InstancedMesh(spandrelGeo, spandrelMat, bays.length * 2);
    const m4 = new THREE.Matrix4();
    let si = 0;
    for (const bay of bays) {
      const clearance = bay.top - bay.ground;
      const wallH = 0.4 * clearance;             // deck underside down to springing
      const deckUnderside = bay.top - 1.6;
      const y = deckUnderside - wallH / 2;
      for (const side of [-1, 1]) {
        const [x, z] = bridgePoint(b, bay.along, side * (deckHalf - 0.05)); // flush with the deck edge
        m4.makeScale(VIADUCT_BAY - 1, wallH, 1);   // small gap so bays don't overlap at piers
        m4.setPosition(x, y, z);
        spandrels.setMatrixAt(si++, m4);
      }
    }
    group.add(spandrels);
  }

  // ── Part C — abutments + wing walls at the gorge lip ────────────────────────
  // Where the viaduct meets the bank there would otherwise be a hard junction
  // between masonry and hillside. A rotated box sunk into the slope, per the
  // task doc — good enough at driving speed and mostly seen in silhouette. One
  // InstancedMesh covers both approaches: 1 abutment mass + 2 splayed wing
  // walls each.
  {
    const abutGeo = new THREE.BoxGeometry(1, 1, 1);
    const abutments = new THREE.InstancedMesh(abutGeo, stoneMat, ranges.length * 3);
    abutments.castShadow = true;
    abutments.receiveShadow = true;
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const axisY = new THREE.Vector3(0, 1, 0);
    let ai = 0;
    for (const { dir, a0, a1 } of ranges) {
      const farAlong = dir < 0 ? a0 : a1; // the grade end, where the ramp meets the bank
      const [fx, fz] = bridgePoint(b, farAlong, 0);
      const ground = groundHeight(fx, fz);

      // Abutment mass: a block filling from the last pier back into the bank,
      // sunk half a metre so it reads as bedded into the slope. Rotated onto
      // the corridor's own bearing so its long (deckHalf*2+2) side still runs
      // across the road and its short (6) side still runs along it.
      const [mx, mz] = bridgePoint(b, farAlong - dir * 2, 0);
      q.setFromAxisAngle(axisY, angle);
      m4.compose(
        new THREE.Vector3(mx, ground + 1.0, mz),
        q,
        new THREE.Vector3(deckHalf * 2 + 2, 3, 6),
      );
      abutments.setMatrixAt(ai++, m4);

      // Wing walls: short retaining walls splaying outward from the abutment
      // into the bank, one each side, ~30° off the road axis.
      for (const side of [-1, 1]) {
        q.setFromAxisAngle(axisY, side * (Math.PI / 6) + angle);
        const [wx, wz] = bridgePoint(b, farAlong - dir * 4, side * (deckHalf + 1));
        m4.compose(new THREE.Vector3(wx, ground + 0.9, wz), q, new THREE.Vector3(5, 2, 0.5));
        abutments.setMatrixAt(ai++, m4);
      }
    }
    group.add(abutments);
  }
}

// ── Tyne Bridge model (replaces the procedural stone bridge at BRIDGES[0]) ─────
// A low-poly through-arch model (public/models/tynebridge.glb). The GLB is
// baked from the raw 3D-Warehouse export by scripts/bake-bridge.mjs: the long
// straight approach viaducts are cropped off and the mesh is recentred on its
// own origin, so here we only scale/lift/position it over the crossing corridor.
// Placement is tuned so the roadway plane sits on the deck crown that the car
// physics ride (bridgeDeckHeight at BRIDGES[0]); the deck height itself is
// raised in terrain.js to give the arch realistic clearance over the water.
const TYNE = {
  scale: 1.0,
  // World Y of the model's roadway once scaled — matched to the deck crown.
  rotationY: 0,
  yOffset: 0,   // fine vertical nudge on top of the roadway match
};

// Local Y of the roadway surface in the model (concrete deck primitive).
const TYNE_MODEL_ROAD_Y = 28.4;

// Task 12 Part A verification, done by arithmetic instead of a live console.log
// (see the task doc for the derivation): bridgeDeckHeight(BRIDGES[0].z) at the
// crossing's centre is deckY + 0.5 = (GROUND_BASE + 8.5) + 0.5 = 8.5, and
// TYNE_MODEL_ROAD_Y = 28.4, so model.position.y = 8.5 - 28.4 = -19.9. The
// model's world bbox should therefore measure min.y ≈ -19.9 and max.y ≈
// -19.9 + 55.3 = +35.4 — matching the "Done when" targets of min.y ≈ -20 /
// max.y ≈ +35. Flip DEBUG_LOG_BRIDGE_BBOX on to double-check that empirically
// against the loaded GLB rather than trusting the arithmetic.
const DEBUG_LOG_BRIDGE_BBOX = false;

async function loadBridgeModel(group, b) {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync('/models/tynebridge.glb');
  const model = gltf.scene;

  const s = TYNE.scale;
  // Roadway crown height the car rides at this crossing.
  const deckY = bridgeDeckHeight(b.x, b.z, b);
  model.scale.setScalar(s);
  model.rotation.y = TYNE.rotationY;
  model.position.set(b.x, deckY - TYNE_MODEL_ROAD_Y * s + TYNE.yOffset, b.z);

  model.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  group.add(model);

  if (DEBUG_LOG_BRIDGE_BBOX) {
    const box = new THREE.Box3().setFromObject(model);
    console.log('[task 12] Tyne Bridge model world bbox:', box.min, box.max);
  }
}

/**
 * Build the river + quaysides + bridge and add them to the scene.
 * @param {THREE.WebGLRenderer} renderer  Used to prefilter the shared env map
 *   (see skyenv.js) for the river's reflection.
 * @returns {{ update(dt: number): void }}
 */
export function createWater(scene, renderer) {
  const group = new THREE.Group();
  const waterNormal = buildRiver(group, renderer);
  buildSunGlitter(group);
  buildQuays(group);
  buildQuayWalls(group);
  buildWarehouseArches(group);
  // BRIDGES[0] gets the detailed Tyne Bridge model; the rest stay procedural.
  // Every bridge, model or procedural, gets the approach viaducts (task 13) —
  // the model's own approach viaducts were cropped off on purpose, and the
  // procedural buildBridge() only ever built the flat span + tall river piers,
  // never the ramp structure.
  BRIDGES.forEach((b, i) => {
    if (i === 0) loadBridgeModel(group, b);
    else buildBridge(group, b);
    buildViaducts(group, b);
  });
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
