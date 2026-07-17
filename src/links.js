import * as THREE from 'three';
import { createTextMesh, createHaloRing } from './text3d.js';
import { getLinkAnchors } from './roads.js';

/**
 * Link definitions.
 * URL will open in a new tab when the text is clicked.
 *
 * Each link floats above a fixed world anchor. The anchor comes from the
 * matching <circle data-link="..."> in design/roads.svg (baked into
 * roads.data.json), so positions are stable across reloads — which is what
 * lets the minimap point you toward them. `height` is how high it floats.
 */
const LINK_DEFS = [
  { label: 'Projects',     url: 'https://github.com/anthonytotton',  color: 0x66ccff, emissive: 0x0066cc, height: 16 },
  { label: 'Writing',      url: 'https://anthonytotton.com/writing', color: 0xffcc44, emissive: 0xcc8800, height: 22 },
  { label: 'Hire Me',      url: 'mailto:hello@anthonytotton.com',    color: 0x66ff66, emissive: 0x00aa00, height: 18 },
  { label: 'Take a Deeks', url: 'https://github.com/anthonytotton',  color: 0xff66aa, emissive: 0xaa0066, height: 24 },
];

/** Fallback scatter radius if a link has no baked anchor in the SVG. */
const RADIUS = 75;

/** @type {Array<{mesh: THREE.Mesh, ring: THREE.Mesh, label: string, url: string, floatPhase: number}>} */
const linkObjects = [];

/**
 * Create all the sky link words and scatter them around.
 * @param {THREE.Font} font
 * @param {THREE.Scene} scene
 * @param {THREE.Object3D[]} raycasterTargets
 */
export function createLinks(font, scene, raycasterTargets) {
  const count = LINK_DEFS.length;
  const anchors = getLinkAnchors();

  for (let i = 0; i < count; i++) {
    const def = LINK_DEFS[i];
    const height = def.height;

    // World anchor from the baked SVG; even fallback is deterministic so the
    // minimap always agrees with the world.
    const anchor = anchors[def.label];
    const fallbackAngle = (i / count) * Math.PI * 2;
    const x = anchor ? anchor.x : Math.cos(fallbackAngle) * RADIUS;
    const z = anchor ? anchor.z : Math.sin(fallbackAngle) * RADIUS;

    const mesh = createTextMesh(
      {
        text: def.label,
        size: 1.6,
        height: 0.4,
        color: def.color,
        emissive: def.emissive,
        emissiveIntensity: 0.3,
        roughness: 0.3,
        metalness: 0.8,
      },
      font
    );

    mesh.position.set(x, height, z);

    // Make the text face the origin so it's readable from the center
    const lookTarget = new THREE.Vector3(0, height, 0);
    const direction = new THREE.Vector3().subVectors(lookTarget, mesh.position).normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction);

    scene.add(mesh);

    // Hover ring below the text
    const ring = createHaloRing(def.color, 1.8);
    ring.position.set(x, height - 0.8, z);
    scene.add(ring);

    // Store for interaction and animation
    linkObjects.push({
      mesh,
      ring,
      label: def.label,
      url: def.url,
      color: def.color,
      floatPhase: i * 1.7,
      baseY: height,
    });

    // Add to raycaster targets
    raycasterTargets.push(mesh);
  }

  return linkObjects;
}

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
  group.position.set(4, 88, 240); // over the descent, ~200m from the start
  group.rotation.z = -0.045;      // slight painterly tilt, per the inspo
  scene.add(group);

  return { mesh: group };
}

/**
 * Animate floating motion for all link texts.
 * @param {number} time  Elapsed time in seconds
 * @param {number} dt    Delta time in seconds
 */
export function animateLinks(time, dt) {
  for (const obj of linkObjects) {
    const bob = Math.sin(time * 0.5 + obj.floatPhase) * 0.4;
    obj.mesh.position.y = obj.baseY + bob;
    obj.ring.position.y = obj.mesh.position.y - 0.8;
    obj.ring.rotation.z += dt * 0.3;

    // Pulsing emissive
    const pulse = 0.2 + Math.sin(time * 0.8 + obj.floatPhase) * 0.15;
    if (Array.isArray(obj.mesh.material)) {
      for (const mat of obj.mesh.material) {
        mat.emissiveIntensity = pulse;
      }
    } else {
      obj.mesh.material.emissiveIntensity = pulse;
    }
  }
}

export { LINK_DEFS, linkObjects };
