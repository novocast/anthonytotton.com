import * as THREE from 'three';

/**
 * Shared terrain height field — thin three.js wrapper around heightfield.js.
 *
 * task 14 Part A pulled the actual maths out into src/heightfield.js (a plain
 * module with zero three.js dependency, so build-time tools like
 * scripts/check-gradient.mjs can import it under plain `node`). Everything
 * below is either a straight re-export or a THREE.Vector3-returning wrapper
 * around a heightfield.js function of the same shape — see that file for the
 * actual height-field documentation and derivations.
 */
export * from './heightfield.js';

import { normalArray, terrainHeight } from './heightfield.js';
import { getGroundHeight, getTerrainHeight, getTerrainNormal } from './terrain-surface.js';

// Browser callers use the cache-backed natural surface after startup. The
// analytic export remains the fallback used by the Node bake and validators.
export { getTerrainHeight, getGroundHeight, getTerrainNormal };
export { getGroundHeight as groundHeight };

/**
 * Upward surface normal from a height function's analytic gradient (central
 * differences). Pass groundHeight or bridgeSurfaceHeight depending on which
 * layer the car is riding, so banking matches the surface under the wheels.
 *
 * eps=1.2 samples the analytic function directly, not the mesh, so raising the
 * ground plane's segment count (task 11) does not affect it. Task 14 checked
 * this against both new short-wavelength features: the brow (radius 85m, so
 * curvature varies over tens of metres) and the escarpment's edgeBend terms
 * (wavelengths ~1100-3000m). Both are far coarser than 1.2m, so 1.2 stays fine
 * — there is no high-frequency content near the eps scale that would make the
 * gradient sample noisy/twitchy the way a raised eps would be needed to smooth
 * out. Kept at 1.2; revisit only if driving over the brow actually judders.
 */
export function normalFromHeight(heightFn, x, z, eps = 1.2) {
  const [nx, ny, nz] = normalArray(heightFn, x, z, eps);
  return new THREE.Vector3(nx, ny, nz);
}

/** Back-compat: normal of the deck-inclusive surface. */
export function terrainNormal(x, z, eps = 1.2) {
  return normalFromHeight(terrainHeight, x, z, eps);
}
