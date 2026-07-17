import * as THREE from 'three';

/**
 * Shared terrain height field.
 *
 * The world is not flat: a smooth, rolling contour lifts and dips the ground,
 * a river channel is carved into it, and a flat bridge deck is lifted across
 * that channel along the crossing corridor. Roads, scenery, water and the car
 * all sample the SAME functions here, so the tarmac hugs the hills, the river
 * sits in a real valley, and the car rides up onto the bridge and back down.
 *
 * The rolling part is built from sums of sines (analytically smooth, C-∞); the
 * river and bridge are smooth blends layered on top, so there are no creases.
 */

// Base plane the displacement rides on. Everything that used to sit at this
// flat height now sits at terrainHeight(x, z) instead.
export const GROUND_BASE = -0.5;

// ── River ────────────────────────────────────────────────────────────────────
// A gently meandering centreline (world XZ) the water follows. Distance to this
// polyline carves the channel and positions the water ribbon (see water.js).
export const RIVER_CENTERLINE = [
  [-520, -30],
  [-330, -90],
  [-170, -128],
  [0, -120],
  [160, -108],
  [330, -150],
  [520, -235],
];

export const RIVER_HALF_WIDTH = 42;   // water surface half-width (metres) — wide
const RIVER_BANK = 82;                 // how far out the carved valley reaches
const CHANNEL_DEPTH = 7.5;             // how deep the channel cuts below base
export const WATER_Y = GROUND_BASE - 3.2; // flat water surface — sits low

// ── Bridge ───────────────────────────────────────────────────────────────────
// The main road spine crosses the river on x=0 at roughly z=-120. The deck is a
// flat (gently arched) surface lifted over the channel along that corridor, held
// well ABOVE the low water so the crossing reads as a proper high bridge.
export const BRIDGE_X = 0;
export const BRIDGE_Z = -120;
export const BRIDGE_HALF_X = 14;  // corridor half-width that reads as flat deck
export const BRIDGE_FLAT_Z = 50;  // half-length held fully flat (covers the water)
export const BRIDGE_RAMP_Z = 26;  // extra length over which the deck ramps to grade
export const BRIDGE_DECK_Y = GROUND_BASE + 3.4; // deck crown — ~6.6m over the water
// Total half-extent of deck influence (flat + ramp), exported for water.js.
export const BRIDGE_SPAN = BRIDGE_FLAT_Z + BRIDGE_RAMP_Z;

// ── Start escarpment ─────────────────────────────────────────────────────────
// The car now starts up on a ridge well south of town (z ≈ +330), overlooking
// the city across the river — the whole southern highland is lifted, easing
// smoothly down to the old valley floor before the start district begins.
// Exported so scenery (walls, grass) can know where the overlook is.
// The ramp is stretched so the start point (z ≈ 448) sits ON the descent —
// the ground under the opening shot tilts downhill toward the city, from a
// proper hilltop (~50m over the valley at the start).
export const RIDGE_HEIGHT = 56;
export const RIDGE_FOOT_Z = 20;   // fully back at valley level by here
export const RIDGE_TOP_Z = 580;   // fully up on the plateau from here south

// smoothstep: 0 below edge0, 1 above edge1, hermite in between.
function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Shortest distance from (x, z) to the river centreline polyline. */
export function riverDistance(x, z) {
  let best = Infinity;
  for (let i = 0; i < RIVER_CENTERLINE.length - 1; i++) {
    const [ax, az] = RIVER_CENTERLINE[i];
    const [bx, bz] = RIVER_CENTERLINE[i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz || 1e-6;
    let t = ((x - ax) * dx + (z - az) * dz) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx;
    const pz = az + t * dz;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Smooth rolling displacement (metres) about the base plane, with the river
 * channel carved in. Long wavelengths keep the town drivable; the sum stays
 * gentle (typically ±3 m) away from the water.
 */
export function terrainDisplacement(x, z) {
  const roll =
    Math.sin(x * 0.0125) * Math.cos(z * 0.0105) * 2.6 +
    Math.sin(x * 0.0080 - 0.6) * 1.3 +
    Math.cos(z * 0.0090 + 0.4) * 1.3 +
    Math.sin((x + z) * 0.0160 + 1.1) * 0.6;

  // River channel: deepest on the centreline, easing back to 0 by the bank.
  const carve = CHANNEL_DEPTH * (1 - smoothstep(0, RIVER_BANK, riverDistance(x, z)));

  // Start escarpment: the southern highland the car starts on. The ramp is a
  // long hermite ease (gentle enough to drive), with a slow lateral undulation
  // so the ridge line reads as a natural hill, not an engineered embankment.
  const ridgeW = smoothstep(RIDGE_FOOT_Z, RIDGE_TOP_Z, z);
  const ridge = ridgeW * (RIDGE_HEIGHT + Math.sin(x * 0.006 + 0.8) * 2.4);

  return roll - carve + ridge;
}

/** Bridge-deck weight at (x, z): 1 on the flat deck over the water, easing to
 *  0 down the ramps and past the deck edges. Shared by terrainHeight + water.js. */
export function bridgeWeight(x, z) {
  const dz = Math.abs(z - BRIDGE_Z);
  const dx = Math.abs(x - BRIDGE_X);
  if (dz >= BRIDGE_FLAT_Z + BRIDGE_RAMP_Z || dx >= BRIDGE_HALF_X + 6) return 0;
  const wz = 1 - smoothstep(BRIDGE_FLAT_Z, BRIDGE_FLAT_Z + BRIDGE_RAMP_Z, dz);
  const wx = 1 - smoothstep(BRIDGE_HALF_X, BRIDGE_HALF_X + 6, dx);
  return wz * wx;
}

/** Flat (gently arched) bridge-deck height at z. */
export function bridgeDeckHeight(z) {
  const dz = Math.abs(z - BRIDGE_Z);
  return BRIDGE_DECK_Y + Math.cos((dz / BRIDGE_SPAN) * (Math.PI / 2)) * 0.5;
}

/**
 * Ground surface Y — terrain + carved valley, WITHOUT the bridge deck. This is
 * also the surface the quaysides and the car-under-the-bridge ride on. Always
 * valid everywhere.
 */
export function groundHeight(x, z) {
  return GROUND_BASE + terrainDisplacement(x, z);
}

/**
 * Bridge-deck surface Y — the ground blended up to the flat, arched deck inside
 * the crossing corridor. Only meaningful where bridgeWeight() > 0; at the
 * corridor edges it eases back to groundHeight() so the two layers meet flush.
 */
export function bridgeSurfaceHeight(x, z) {
  const g = groundHeight(x, z);
  const w = bridgeWeight(x, z);
  return w > 0 ? g * (1 - w) + bridgeDeckHeight(z) * w : g;
}

/**
 * Absolute world Y of the drivable surface at (x, z), deck included. This is the
 * "single value" used by everything that is NOT layer-aware: the baked road
 * tarmac (so it lands on the deck), scenery, effects. The car uses the explicit
 * two-layer selection in main.js instead, so it can pass UNDER the bridge.
 */
export function terrainHeight(x, z) {
  return bridgeSurfaceHeight(x, z);
}

/**
 * Upward surface normal from a height function's analytic gradient (central
 * differences). Pass groundHeight or bridgeSurfaceHeight depending on which
 * layer the car is riding, so banking matches the surface under the wheels.
 */
export function normalFromHeight(heightFn, x, z, eps = 1.2) {
  const hx = heightFn(x + eps, z) - heightFn(x - eps, z);
  const hz = heightFn(x, z + eps) - heightFn(x, z - eps);
  return new THREE.Vector3(-hx / (2 * eps), 1, -hz / (2 * eps)).normalize();
}

/** Back-compat: normal of the deck-inclusive surface. */
export function terrainNormal(x, z, eps = 1.2) {
  return normalFromHeight(terrainHeight, x, z, eps);
}
