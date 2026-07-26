import * as THREE from 'three';
import { createTextMesh } from './text3d.js';

/** @type {Array<{mesh: THREE.Mesh, ring: THREE.Mesh, label: string, url: string, floatPhase: number}>} */
const linkObjects = [];

/**
 * Create the giant "anthonytotton.com" wordmark — a massive 3D entity hanging
 * in the sky ~200m down the hill from the start, Horizon-title style. It's a
 * fixed landmark: dark against the sunset on load, and you drive underneath /
 * past its position on the way into town.
 * @param {THREE.Font} font
 * @param {THREE.Scene} scene
 */
export function createDomainText(font, scene) {
  const mesh = createTextMesh(
    {
      text: 'anthonytotton.com',
      size: 14,
      height: 3,
      color: 0x2a1b12,       // dark ink, silhouetted on the sky like the inspo
      emissive: 0xff8830,    // faint sunset rim so it never goes dead black
      emissiveIntensity: 0.06,
      roughness: 0.65,
      metalness: 0.1,
    },
    font
  );
  // createTextMesh centres via mesh.position, so wrap it in a group and place
  // the group — the centring offset survives.
  const group = new THREE.Group();
  group.add(mesh);
  // The start point sits up on the escarpment at z=720 facing due north down
  // the valley, so "200m down the hill, in view from the start" is no longer
  // (4, 88, 240). This position was measured, not guessed: with the app running,
  // `tp.place(0, 0.5, 230)` (see src/debug-teleport.js) returns the world point
  // that lands dead-centre horizontally and ~50% up the frame at a 230m
  // standoff the wordmark used before — which is this. Re-derive it the same way
  // if the spawn, the chase-cam offsets or the FOV change.
  //
  // The brow that used to sit on this sightline has been moved BEHIND the spawn
  // (heightfield.js), so nothing occludes the wordmark any more and it no longer
  // needs to be flown artificially high to clear a crest.
  group.position.set(233.4, 192.5, 643.5);
  // createTextMesh builds the glyphs facing +Z. The opening shot now looks EAST
  // along the plateau lane (main.js parks the car at heading -PI/2, fwd = +X), so
  // without this the wordmark is seen edge-on as a thin sliver. Yaw it so its
  // face points back down the view axis. Matches main.js's parked heading
  // exactly (not a rounded -PI/2) so the glyphs are square-on to the camera.
  group.rotation.y = -1.4414;
  group.rotation.z = -0.045;      // slight painterly tilt, per the inspo
  scene.add(group);

  return { mesh: group };
}

export { linkObjects };
