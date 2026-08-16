import * as THREE from 'three';
import { createBirdTexture } from './textures.js';

/**
 * A handful of dark bird silhouettes lazily circling over the valley. Nearly
 * free atmosphere — small moving life that makes the static vista read as alive.
 *
 * Each bird is a camera-facing sprite riding its own parametric orbit: a centre
 * over the valley, a radius, and its own angular speed + phase so no two share a
 * path. A slow vertical bob and a gentle radius wobble keep the loops from
 * looking like clockwork. At silhouette distance that's enough — no wing flap
 * needed.
 *
 * Centres are kept clear of the giant sky title's airspace (~(135, 150, 556)
 * in links.js); one orbit is deliberately routed to pass behind it for depth.
 */

// Per-bird orbits. Task 14 moved the start from z=448 to z=720 and the whole
// opening view now looks out over the escarpment descent (roughly x -600..500,
// z 300..600) rather than the old shallow hillside — so the flock's centres
// moved out over THAT ground, at a height (100-140m) that reads against the
// sunset from the new, higher start point. Speeds are small and mutually
// prime-ish so the flock never resynchronises into an obvious pattern.
const FLOCK = [
  { center: [-60, 110, 380], radius: 55, speed: 0.085, phase: 0.0, bob: 6, scale: 2.4 },
  { center: [120, 105, 340], radius: 38, speed: -0.11, phase: 2.1, bob: 4, scale: 1.9 },
  { center: [-160, 120, 480], radius: 70, speed: 0.06, phase: 4.0, bob: 8, scale: 2.9 },
  // This one's wide, slow loop sweeps behind the sky title (now ~(135,150,556)) for depth.
  { center: [90, 135, 540], radius: 66, speed: -0.05, phase: 1.2, bob: 5, scale: 2.2 },
];

const BIRD_COLOR = 0x1a1512; // near-black, silhouetted against the bright sky

/**
 * Create the circling birds and add them to the scene.
 * @param {THREE.Scene} scene
 * @returns {{ update: (dt: number) => void }}
 */
export function createBirds(scene) {
  const texture = createBirdTexture();

  const group = new THREE.Group();
  const birds = [];

  for (const orbit of FLOCK) {
    const material = new THREE.SpriteMaterial({
      map: texture,
      color: BIRD_COLOR,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    const sprite = new THREE.Sprite(material);
    sprite.scale.setScalar(orbit.scale);
    // Layer 1: excluded from GTAOPass's own depth/normal prepass (see main.js) —
    // otherwise each bird's alpha-blended quad reads as a solid box there.
    sprite.layers.set(1);
    group.add(sprite);
    birds.push({ sprite, orbit, angle: orbit.phase });
  }

  scene.add(group);

  return {
    update(dt) {
      for (const bird of birds) {
        const { orbit } = bird;
        bird.angle += orbit.speed * dt;

        // Breathe the radius a touch so the circle isn't mechanically perfect.
        const r = orbit.radius * (1 + 0.12 * Math.sin(bird.angle * 1.7 + orbit.phase));
        const [cx, cy, cz] = orbit.center;
        bird.sprite.position.set(
          cx + Math.cos(bird.angle) * r,
          cy + Math.sin(bird.angle * 0.9 + orbit.phase) * orbit.bob,
          cz + Math.sin(bird.angle) * r,
        );
      }
    },
  };
}
