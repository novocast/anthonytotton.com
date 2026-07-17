import * as THREE from 'three';
import { createCar, upgradeCarModel } from './car.js';
import { createSky, SUN_POSITION } from './skybox.js';
import { createEnvironment } from './environment.js';
import { createWater } from './water.js';
import { buildRoads, ROAD_LIFT } from './roads.js';
import { DrivingControls } from './controls.js';
import { loadFont } from './text3d.js';
import { createLinks, createDomainText, animateLinks, linkObjects } from './links.js';
import { createMinimap } from './minimap.js';
import { createTireEffects } from './effects.js';
import {
  terrainHeight,
  GROUND_BASE,
  groundHeight,
  bridgeSurfaceHeight,
  bridgeWeight,
  normalFromHeight,
  BRIDGE_X,
  BRIDGE_HALF_X,
} from './terrain.js';

// --- Scene setup ---
const scene = new THREE.Scene();
// Warm sunset haze — tuned to the sky's horizon glow. The far plane is pushed
// way out so the city (now ~800m off, seen from the start ridge) stays visible,
// dissolving into golden atmosphere instead of being cut off.
scene.fog = new THREE.Fog(0xe8a877, 140, 1300);

const camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.1, 4000);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.body.appendChild(renderer.domElement);

// --- Golden-hour sunset ---
// Warm, low-key ambient; the drama comes from the low sun and the sky dome.
const ambientLight = new THREE.AmbientLight(0x9a7f8f, 0.4);
scene.add(ambientLight);

// Warm sunset-sky bounce above, dusky earth bounce below
const hemiLight = new THREE.HemisphereLight(0xd9915f, 0x4a4438, 0.55);
scene.add(hemiLight);

// Main sun — low over the horizon, deep gold, aligned with the sky's glow.
const sunLight = new THREE.DirectionalLight(0xffa55e, 2.4);
sunLight.position.copy(SUN_POSITION);
sunLight.castShadow = true;
sunLight.shadow.mapSize.width = 2048;
sunLight.shadow.mapSize.height = 2048;
sunLight.shadow.camera.near = 0.5;
sunLight.shadow.camera.far = 2200;
sunLight.shadow.camera.left = -180;
sunLight.shadow.camera.right = 180;
sunLight.shadow.camera.top = 180;
sunLight.shadow.camera.bottom = -180;
sunLight.shadow.bias = -0.0004;
scene.add(sunLight);
// Follow the car so the shadow frustum covers wherever we're driving.
scene.add(sunLight.target);

// Cool dusk-blue fill from the opposite side, so shadows read slate not black
const fillLight = new THREE.DirectionalLight(0x5a6a9a, 0.35);
fillLight.position.set(-160, 80, 200);
scene.add(fillLight);

// --- Sky, Environment, Water ---
const sky = createSky(scene);
const environment = createEnvironment(scene);
const water = createWater(scene);
buildRoads(scene); // road network baked from design/roads.svg

// --- Car ---
// Start on the escarpment descent (see design/roads.svg + terrain.js), pulled
// over on the grass verge LEFT of the lane — the road runs down the right of
// frame toward the city, exactly like the inspo shot.
const START_X = 20.7; // lane centreline is ~27.7 here; parked ~7m to its west
const START_Z = 448;
const car = createCar();
car.userData.heading = -0.04; // parked parallel to the lane's opening straight
car.userData.lean = 0;
car.userData.speed = 0;
// Sit on the tarmac at the start point (model bottom is 0.5 below the group).
car.position.set(START_X, terrainHeight(START_X, START_Z) - GROUND_BASE + ROAD_LIFT, START_Z);
scene.add(car);

// Open on the inspo composition: camera low, tight off the rear-right quarter.
camera.position.copy(car.position).add(new THREE.Vector3(3.0, 1.3, 5.2));

// Swap in the real GTO model once it's downloaded; the box placeholder
// keeps the game playable in the meantime.
upgradeCarModel(car, renderer).catch((err) => {
  console.error('Failed to load GTO model, keeping placeholder:', err);
});

// Tire smoke + skid marks under hard braking
const tireEffects = createTireEffects(scene);

// --- Controls ---
const controls = new DrivingControls();

// --- Raycaster for click detection ---
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();
/** @type {THREE.Object3D[]} */
const raycasterTargets = [];

// --- Load font and create 3D text ---
let domainTextObj = null;
let minimap = null;
let ready = false;

// Regular face for the small link words, heavy face for the giant sky title.
Promise.all([
  loadFont(),
  loadFont('/fonts/droid_sans_bold.typeface.json'),
]).then(([font, titleFont]) => {
  domainTextObj = createDomainText(titleFont, scene);
  createLinks(font, scene, raycasterTargets);
  minimap = createMinimap(linkObjects);
  ready = true;
}).catch((err) => {
  console.error('Failed to load font:', err);
});

// --- Click handler (opens links in new tabs) ---
const canvas = renderer.domElement;
canvas.addEventListener('click', (event) => {
  if (!ready) return;

  const rect = canvas.getBoundingClientRect();
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(mouse, camera);
  const intersects = raycaster.intersectObjects(raycasterTargets);

  if (intersects.length > 0) {
    const hit = intersects[0].object;
    for (const linkObj of linkObjects) {
      if (linkObj.mesh === hit) {
        window.open(linkObj.url, '_blank');
        break;
      }
    }
  }
});

// --- Mouse orbit camera ---

// Orbit angles (radians)
let orbitYaw = 0;
let orbitPitch = 0;
let targetOrbitYaw = 0;
let targetOrbitPitch = 0;

// Camera distance (zoom) — dynamically adjusts with speed
let currentDynamicDistance = 4.6;
let camDistance = 4.6;
const CAM_DISTANCE_MIN = 3;
const CAM_DISTANCE_MAX = 30;
const camHeight = 1.05; // low, ground-hugging chase angle

// Cinematic resting pose (matches the inspo shot): at rest the camera sits off
// the car's rear-right quarter and frames the road ahead, putting the car in
// the left of the shot. Both offsets ease to 0 as speed builds, returning to a
// dead-behind chase cam for actual driving.
const CAM_SIDE = 2.6;      // lateral camera offset at rest
const CAM_LOOK_SIDE = 1.7; // how far the look target shifts toward the road

// Mouse tracking
let lastMouseMoveTime = 0;
const MOUSE_IDLE_MS = 800; // ms before mouse is considered "idle"

// Click-drag to orbit camera
let isDragging = false;

renderer.domElement.style.cursor = 'grab';

renderer.domElement.addEventListener('mousedown', (event) => {
  isDragging = true;
  renderer.domElement.style.cursor = 'grabbing';
});

window.addEventListener('mouseup', () => {
  if (isDragging) {
    isDragging = false;
    renderer.domElement.style.cursor = 'grab';
    // Refresh idle timer so orbit doesn't snap back immediately
    lastMouseMoveTime = performance.now();
  }
});

renderer.domElement.addEventListener('mouseleave', () => {
  if (isDragging) {
    isDragging = false;
    renderer.domElement.style.cursor = 'grab';
    lastMouseMoveTime = performance.now();
  }
});

// Mouse wheel zoom
renderer.domElement.addEventListener('wheel', (event) => {
  event.preventDefault();
  camDistance = Math.max(CAM_DISTANCE_MIN, Math.min(CAM_DISTANCE_MAX, camDistance + event.deltaY * 0.01));
}, { passive: false });

renderer.domElement.addEventListener('mousemove', (event) => {
  if (!isDragging) return;
  // Accumulate yaw from horizontal mouse movement
  targetOrbitYaw += event.movementX * 0.005;
  // Inverted vertical: mouse up → pitch up, mouse down → pitch down
  targetOrbitPitch = Math.max(-0.8, Math.min(1.4, targetOrbitPitch + event.movementY * 0.005));
  lastMouseMoveTime = performance.now();
});

// --- Game loop ---
const clock = new THREE.Clock();
let elapsed = 0;

function animate() {
  requestAnimationFrame(animate);

  const dt = clock.getDelta();
  elapsed += dt;

  controls.update(car, dt);

  // --- Terrain follow: drop the car onto the contour and bank it with the slope ---
  {
    const gx = car.position.x;
    const gz = car.position.z;

    // Two-layer height resolution so the car can drive OVER the bridge on the
    // deck and UNDER it on the quayside. There are two candidate surfaces here:
    // the ground (terrain/valley/quays) and the bridge deck (only inside the
    // crossing corridor). We remember which layer the car is on and stick to it,
    // switching only where the two surfaces are nearly flush — the ramp lip. A
    // car on the quay sees the deck far overhead and never switches, so it keeps
    // to the water; a car on the approach meets the deck at grade and rides up.
    const gY = groundHeight(gx, gz);
    const w = bridgeWeight(gx, gz);
    const deckY = w > 0 ? bridgeSurfaceHeight(gx, gz) : null;
    let onDeck = car.userData.onDeck ?? false;

    if (onDeck) {
      if (deckY === null) onDeck = false;            // left the corridor → ground
    } else if (
      deckY !== null &&
      Math.abs(deckY - gY) < 0.35 &&                 // deck is flush with the ground here
      Math.abs(gx - BRIDGE_X) < BRIDGE_HALF_X        // ...and we're on the deck's roadway,
    ) {                                              //    not creeping in from its side edge
      onDeck = true;                                  // mount the deck at the ramp lip
    }
    car.userData.onDeck = onDeck;

    const heightFn = onDeck ? bridgeSurfaceHeight : groundHeight;
    const surfaceY = onDeck ? deckY : gY;

    // Model bottom sits 0.5 below the car group (that's -GROUND_BASE), and the
    // tarmac rides ROAD_LIFT above the contour — add both so the rubber rests on
    // top of the road rather than sinking into it.
    car.position.y = surfaceY - GROUND_BASE + ROAD_LIFT;

    const heading = car.userData.heading ?? 0;
    const normal = normalFromHeight(heightFn, gx, gz);

    // Flat heading direction, projected onto the terrain plane.
    const fwd = new THREE.Vector3(-Math.sin(heading), 0, -Math.cos(heading));
    fwd.addScaledVector(normal, -fwd.dot(normal)).normalize();

    const zAxis = fwd.clone().negate();   // object looks down -Z
    const xAxis = new THREE.Vector3().crossVectors(normal, zAxis).normalize();
    const basis = new THREE.Matrix4().makeBasis(xAxis, normal, zAxis);
    car.quaternion.setFromRotationMatrix(basis);

    // Roll in the turn lean about the car's local forward axis, and pitch in
    // the accel squat / brake dive about its local lateral axis.
    const lean = car.userData.lean ?? 0;
    if (lean) {
      car.quaternion.multiply(
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), lean)
      );
    }
    const pitch = car.userData.pitch ?? 0;
    if (pitch) {
      car.quaternion.multiply(
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch)
      );
    }
  }

  tireEffects.update(dt, car);
  water.update(dt);
  sky.update(dt, camera);
  environment.update(car.position); // keep the near-field grass ring with us

  // Keep the sun (and its shadow frustum) travelling with the car so shadows
  // are cast wherever we drive across the big map — direction stays fixed.
  sunLight.position.copy(car.position).add(SUN_POSITION);
  sunLight.target.position.copy(car.position);

  // Speed-based camera pull-in: faster = closer
  const absSpeed = Math.abs(car.userData.speed ?? 0);
  const maxSpeed = 25;
  const pullInAmount = 4.5; // how many units closer at full speed
  const targetDist = camDistance - (absSpeed / maxSpeed) * pullInAmount;
  currentDynamicDistance += (targetDist - currentDynamicDistance) * Math.min(1, 4 * dt);

  if (ready) {
    animateLinks(elapsed, dt);
    if (minimap) minimap.update(car);
    // The giant sky title is a fixed landmark now — no animation.
  }

  // --- Camera orbit logic ---

  // If driving and mouse has been idle → drift orbit back to behind-car
  if (controls.isDriving()) {
    const msSinceMouseMove = performance.now() - lastMouseMoveTime;
    if (msSinceMouseMove > MOUSE_IDLE_MS) {
      // Drift target angles toward 0 (behind the car)
      const driftSpeed = 1.5 * dt;
      targetOrbitYaw += (0 - targetOrbitYaw) * Math.min(1, driftSpeed * 3);
      targetOrbitPitch += (0 - targetOrbitPitch) * Math.min(1, driftSpeed * 3);
    }
  }

  // Smoothly chase target orbit angles
  const orbitLerp = Math.min(1, 5 * dt);
  orbitYaw += (targetOrbitYaw - orbitYaw) * orbitLerp;
  orbitPitch += (targetOrbitPitch - orbitPitch) * orbitLerp;

  // Blend of the cinematic side pose: full at rest, gone by ~8 m/s.
  const sideBlend = 1 - Math.min(absSpeed / 8, 1);

  // Compute camera world position
  // Start with offset in car-local space (+Z is behind the car, +X off to the side)
  const localOffset = new THREE.Vector3(CAM_SIDE * sideBlend, camHeight, currentDynamicDistance);

  // Apply orbit pitch (tilt up/down) relative to car
  const pitchQuat = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 0, 1),
    new THREE.Vector3(0, Math.sin(orbitPitch), Math.cos(orbitPitch)).normalize()
  );
  localOffset.applyQuaternion(pitchQuat);

  // Transform to world space using the car's HEADING only (not its full,
  // terrain-tilted orientation) so the chase cam stays level over hills.
  const headingQuat = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0), car.userData.heading ?? 0
  );
  const worldOffset = localOffset.clone().applyQuaternion(headingQuat);

  // Apply orbit yaw (orbit around world Y axis)
  const yawQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), orbitYaw);
  worldOffset.applyQuaternion(yawQuat);

  const targetCamPos = car.position.clone().add(worldOffset);

  // Never let the camera dip below the ground it's flying over. (Ground, not the
  // deck-inclusive height, so the chase cam can follow the car under the bridge.)
  const minCamY = groundHeight(targetCamPos.x, targetCamPos.z) + 0.8;
  if (targetCamPos.y < minCamY) targetCamPos.y = minCamY;

  // Smoothly move camera toward target
  camera.position.lerp(targetCamPos, Math.min(1, 4 * dt));

  // Look slightly above the roof; at rest the target shifts sideways toward
  // the road so the car sits off-centre in frame, like the inspo shot.
  const rightVec = new THREE.Vector3(1, 0, 0).applyQuaternion(headingQuat);
  const lookSide = CAM_LOOK_SIDE * sideBlend;
  camera.lookAt(
    car.position.x + rightVec.x * lookSide,
    car.position.y + 0.95,
    car.position.z + rightVec.z * lookSide,
  );

  renderer.render(scene, camera);
}

animate();

// --- Resize ---
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
