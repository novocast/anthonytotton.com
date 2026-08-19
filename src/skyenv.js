import * as THREE from 'three';
import { SUN_POSITION, TOP_COLOR, MID_WARM, HORIZON_WARM } from './skybox.js';

/**
 * The one and only environment map.
 *
 * Previously there were THREE separate hardcoded skies — the dome shader's
 * uniforms (skybox.js), createSkyEnvMap() for the water/city glass
 * (textures.js), and buildEnvMap() in car.js — and they disagreed. The car
 * reflected a zenith three times darker than the real sky, and its env sun sat
 * ~30° away from the actual sun, so the paint's brightest highlight did not
 * line up with the light or the shadows (task 28).
 *
 * This module builds one PMREM-filtered map from the SAME constants the
 * visible sky uses, with the sun placed from SUN_POSITION. Everything
 * reflective in the project consumes it: the car's paint/glass/chrome, the
 * river, the city's glass towers, and (later) the road.
 *
 * Call once, after the renderer exists. Cache the result — PMREM generation is
 * not free and the map never changes.
 */

// Angular diameter of the env sun, in degrees. The real sun is 0.53 degrees, but a
// source that small is smaller than the PMREM blur kernel and would be lost. ~3
// degrees is the smallest that survives prefiltering while still reading as a tight
// highlight rather than a smear.
const SUN_ANGULAR_DEG = 3.0;
const SUN_DISTANCE = 40;
const DOME_RADIUS = 60;

// Brightness multiplier on the sun sphere. Shrinking the sun from the old 21 degrees
// (car.js's buildEnvMap) to 3 degrees cuts its solid angle by (21/3)^2 = 49x, so the
// multiplier goes up by roughly the same factor to keep total energy comparable (the
// old value there was 10).
const SUN_BRIGHTNESS = 500;

let _cached = null;

export function getSkyEnvMap(renderer) {
  if (_cached) return _cached;
  if (import.meta.env.DEV) console.count('[skyenv] PMREM generated');

  const envScene = new THREE.Scene();

  // ── Sky dome ──────────────────────────────────────────────────────────────
  // Vertical gradient built from the dome shader's own colours, so the reflection
  // matches the backdrop. Sampled from the WARM horizon: the default view direction
  // is within ~26 degrees of the sun's azimuth, so the reflection a viewer checks
  // against is the warm side.
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  // Stops mirror the dome shader's smoothstep bands (see skybox.js's skyDome):
  // horizon band up to ~0.45 of the hemisphere on the warm side, then mid, then top.
  grad.addColorStop(0.00, `#${TOP_COLOR.getHexString()}`);
  grad.addColorStop(0.30, `#${MID_WARM.getHexString()}`);
  grad.addColorStop(0.48, `#${HORIZON_WARM.getHexString()}`);
  grad.addColorStop(0.50, `#${HORIZON_WARM.getHexString()}`);
  // Below the horizon: ground, not sky. See the ground hemisphere below — this band
  // only shows through where the ground mesh does not cover.
  grad.addColorStop(0.52, '#4a4238');
  grad.addColorStop(1.00, '#2b2823');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 4, 128);
  const skyTex = new THREE.CanvasTexture(canvas);
  skyTex.colorSpace = THREE.SRGBColorSpace;

  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(DOME_RADIUS, 24, 24),
    new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide }),
  );
  envScene.add(dome);

  // ── Ground plane ──────────────────────────────────────────────────────────
  // A large disc below the horizon in road/grass tones, so the car's lower body
  // reflects the ground and there is a real HORIZON LINE in the reflection. That
  // line running along a car's flank is one of the strongest "this is outdoors"
  // cues there is, and the old dome-only env map had none.
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(DOME_RADIUS * 0.98, 32),
    new THREE.MeshBasicMaterial({ color: 0x51483c, side: THREE.DoubleSide }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.01;
  envScene.add(ground);

  // ── Sun ───────────────────────────────────────────────────────────────────
  // Position DERIVED from SUN_POSITION so the paint's brightest highlight agrees
  // with the directional light and the cast shadows.
  const sunDir = SUN_POSITION.clone().normalize();
  const radius = SUN_DISTANCE * Math.tan((SUN_ANGULAR_DEG * Math.PI / 180) / 2);
  const sunMat = new THREE.MeshBasicMaterial({ color: 0xffd9a8 });
  sunMat.color.multiplyScalar(SUN_BRIGHTNESS);
  const sun = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 12), sunMat);
  sun.position.copy(sunDir).multiplyScalar(SUN_DISTANCE);
  envScene.add(sun);

  const pmrem = new THREE.PMREMGenerator(renderer);
  _cached = pmrem.fromScene(envScene, 0.03).texture;
  pmrem.dispose();
  return _cached;
}
