import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { VignetteShader } from 'three/addons/shaders/VignetteShader.js';
import { createCar, upgradeCarModel } from './car.js';
import { createSky, SUN_POSITION, HORIZON_FOG_COLOR } from './skybox.js';
import { createEnvironment } from './environment.js';
import { createWater } from './water.js';
import { createBirds } from './birds.js';
import { buildRoads, nearestRoadCorridor, ROAD_LIFT } from './roads.js';
import { DrivingControls, TOP_SPEED_MPS } from './controls.js';
import { createFlyCam } from './flycam.js';
import { loadFont } from './text3d.js';
import { createDomainText, linkObjects } from './links.js';
import { createMinimap } from './minimap.js';
import { createHud } from './hud.js';
import { createCluster } from './cluster.js';
import { createFullMap } from './fullmap.js';
import { createTireEffects } from './effects.js';
import { createRoadCorridors } from './boundaries.js';
import { setCloudShadowTexture, updateCloudShadows } from './cloudshadow.js';
import {
  GROUND_BASE,
  bridgeSurfaceHeight,
  bridgeWeight,
  onBridgeRoadway,
  waterSurfaceY,
  START_X,
  START_Z,
} from './terrain.js';
import { getGroundHeight, getTerrainHeight, loadTerrainCache } from './terrain-surface.js';
import { loadSurfaceCache } from './surface-tiles.js';

// Task 12: groundHeight() now plunges to a riverbed 4m under the water surface
// (see the gorge-floor comment where this is used, in animate()). Clamp it so
// the car treats the water as a floor rather than visibly sinking below it.
//
// The clamp must be waterSurfaceY(x), NOT the WATER_Y constant: the river now
// falls west-to-east (-8 in the headwater, -18.5 across the town, -24 at the
// estuary). A fixed -19.5 floor would have held the car 4.5m ABOVE the eastern
// water surface — driving on air — and 11.5m BELOW the western one.
function clampedGroundHeight(x, z) {
  return Math.max(getGroundHeight(x, z), waterSurfaceY(x) - 1);
}

// --- Four-point wheel contact & suspension (task 29) ---
//
// Replaces the old single-centre-point height/normal sample: a car this size
// (4.6m x 1.84m) needs the ground under each wheel, not just under its middle,
// or it floats and sinks over anything but a flat plane.

// Wheel contact offsets in car-local space (metres), forward is -Z. Fallback
// for the placeholder box car; the real GTO's measured offsets are read from
// car.userData.wheelOffsets once upgradeCarModel() has sorted and recorded
// them (see car.js).
const WHEEL_OFFSETS = [
  { name: 'FL', x: -0.78, z: -1.30 },
  { name: 'FR', x:  0.78, z: -1.30 },
  { name: 'RL', x: -0.78, z:  1.28 },
  { name: 'RR', x:  0.78, z:  1.28 },
];

// Reused scratch objects — this runs every frame, so nothing here allocates.
const _wheelWorld = WHEEL_OFFSETS.map(() => new THREE.Vector3());
const _contactY = new Float32Array(4);
const _UP = new THREE.Vector3(0, 1, 0);
const _FWD_AXIS = new THREE.Vector3(0, 0, 1);   // car looks down -Z
const _LAT_AXIS = new THREE.Vector3(1, 0, 0);
const _q = new THREE.Quaternion();

function wheelOffsetsFor(car) {
  return car.userData.wheelOffsets ?? WHEEL_OFFSETS;
}

/**
 * Sample the drivable surface under each wheel and fit a plane to the four
 * contact points, in the car's own local frame. Returns the body centre
 * height and the two local-frame slopes.
 *
 * Wheel XZ is computed from HEADING ONLY: pitch and roll shift a contact
 * patch horizontally by a couple of centimetres, far below the terrain's
 * feature scale, so ignoring them removes the circular dependency (body
 * attitude depends on wheel height, wheel position depends on body attitude)
 * for free — no iteration, no previous-frame state.
 */
function sampleWheelContacts(car, heightFn) {
  const offsets = wheelOffsetsFor(car);
  const heading = car.userData.heading ?? 0;
  const s = Math.sin(heading);
  const c = Math.cos(heading);

  for (let i = 0; i < 4; i++) {
    const o = offsets[i];
    // Rotate the local offset by heading about Y — THREE's standard Y-axis
    // rotation (x' = x*c + z*s, z' = -x*s + z*c), the same one headingQuat
    // applies to rightVec/localOffset elsewhere in this file. Verified
    // against fwd = (-sin(h), 0, -cos(h)): a purely-forward local offset
    // (0, -1) rotates to (-sin h, -cos h), matching fwd exactly.
    const wx = car.position.x + o.x * c + o.z * s;
    const wz = car.position.z - o.x * s + o.z * c;
    _wheelWorld[i].set(wx, 0, wz);
    _contactY[i] = heightFn(wx, wz);
  }

  // Plane fit. With four points at the corners of a rectangle, the
  // least-squares plane has a closed form: the centre is the mean, and the
  // two gradients are the mean differences across each axis. Much cheaper
  // and more stable than a general SVD fit, and exact for a rectangle.
  const meanY = (_contactY[0] + _contactY[1] + _contactY[2] + _contactY[3]) * 0.25;

  const halfTrack = offsets[1].x;                             // FR's x
  const halfBase = (offsets[2].z - offsets[0].z) * 0.5;        // RL.z - FL.z

  // Height gradient across the track (right minus left) and along the
  // wheelbase (rear minus front), in metres per metre — exactly the roll and
  // pitch needed, in the car's own local frame, no basis conversion.
  const dRight = ((_contactY[1] + _contactY[3]) - (_contactY[0] + _contactY[2])) * 0.5
                 / (2 * halfTrack);
  const dRear = ((_contactY[2] + _contactY[3]) - (_contactY[0] + _contactY[1])) * 0.5
                / (2 * halfBase);

  return { meanY, dRight, dRear };
}

// Suspension travel limits (metres). A GTO has roughly 90mm of usable travel
// each way before it looks wrong; keep the visual well inside that.
const TRAVEL_UP = 0.075;
const TRAVEL_DOWN = 0.065;

/**
 * Offset each wheel pivot vertically by the difference between its own
 * contact height and the fitted body plane, so wheels stay planted over
 * bumps instead of following a rigid body. Call after sampleWheelContacts()
 * so _contactY still holds this frame's per-wheel heights.
 */
function updateWheelTravel(car, sm) {
  const wheels = car.userData.wheels;
  if (!wheels || wheels.length !== 4) return;
  const offsets = wheelOffsetsFor(car);

  // Record rest positions on the first call (or after a model swap resets
  // wheelRestY — see upgradeCarModel).
  if (!car.userData.wheelRestY) {
    car.userData.wheelRestY = wheels.map((w) => w.position.y);
  }
  const restY = car.userData.wheelRestY;

  for (let i = 0; i < 4; i++) {
    const o = offsets[i];
    // Where the fitted plane sits under this wheel, vs where the ground
    // actually is.
    const planeY = sm.y + sm.right * o.x + sm.rear * o.z;
    const delta = _contactY[i] - planeY;
    const travel = Math.max(-TRAVEL_DOWN, Math.min(TRAVEL_UP, delta));
    wheels[i].position.y = restY[i] + travel;
  }
}

const CONTAIN_SOFT = 26;
const CONTAIN_HARD = 150;
const CONTAIN_RAMP = 1.1;
const CONTAIN_MAX_DIST = 14;

function applyCorridorContainment(car, dt) {
  const hit = nearestRoadCorridor(car.position.x, car.position.z);
  if (!hit || hit.centreDistance > CONTAIN_MAX_DIST) return;
  const boundary = hit.road.width / 2 + hit.style.offset;
  const penetration = hit.centreDistance - boundary;
  if (penetration <= 0) return;

  const direction = Math.sign(hit.lateral) || 1;
  const strength = (hit.style.collide === 'hard' ? CONTAIN_HARD : CONTAIN_SOFT)
    * Math.min(1, penetration / CONTAIN_RAMP);
  const amount = strength * dt * dt;
  car.position.x -= hit.normalX * direction * amount;
  car.position.z -= hit.normalZ * direction * amount;

  if (hit.style.collide === 'hard') {
    const outwardX = hit.normalX * direction;
    const outwardZ = hit.normalZ * direction;
    // Damps the car's real velocity vector directly (rather than
    // reconstructing one from scalar speed+heading each call, which lost
    // precision whenever heading and velHeading disagreed by ~±90°) so
    // controls.js's next physics tick picks up the damped momentum as-is.
    const veh = car.userData.vehicle;
    if (veh) {
      const outwardSpeed = veh.vx * outwardX + veh.vz * outwardZ;
      if (outwardSpeed > 0) {
        veh.vx -= outwardX * outwardSpeed * 0.75;
        veh.vz -= outwardZ * outwardSpeed * 0.75;
        // Re-derive the compat fields immediately for same-frame consumers
        // (camera, HUD) — controls.js will derive them again next tick anyway.
        const heading = car.userData.heading ?? 0;
        const fwdX = -Math.sin(heading), fwdZ = -Math.cos(heading);
        const forwardSpeed = veh.vx * fwdX + veh.vz * fwdZ;
        car.userData.speed = Math.sign(forwardSpeed) * Math.hypot(veh.vx, veh.vz);
        car.userData.velHeading = Math.atan2(-veh.vx, -veh.vz);
        if ((car.userData.scrapeCooldown ?? 0) <= 0) {
          tireEffects.scrape(car.position);
          car.userData.scrapeCooldown = 0.18;
        }
      }
    }
  }
  car.userData.scrapeCooldown = Math.max(0, (car.userData.scrapeCooldown ?? 0) - dt);
}

// --- Scene setup ---
const scene = new THREE.Scene();
// Exponential-squared fog: physically much closer to real aerial perspective
// than a linear near/far ramp. It compresses distant contrast asymptotically —
// so a skyline 2km out reads as hazy-but-present rather than being erased by a
// hard far plane. Draw distance is now bounded by LOD, not by fog. Colour
// shared with the sky dome's horizon band so distant terrain fades to the
// same colour as the sky behind it.
scene.fog = new THREE.FogExp2(HORIZON_FOG_COLOR, 0.00055);

// near raised from 0.1: nothing is ever within ~2m of the camera (CAM_DISTANCE_MIN
// is 3), and 0.1/4000 is a 40,000:1 depth range that starves the GTAO pass of depth
// precision. 0.5/4000 is 8,000:1 and behaves far better.
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.5, 4000);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.body.appendChild(renderer.domElement);

// --- Post-processing: bloom for the sun/tail lights, subtle vignette ---
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

// Ground-truth ambient occlusion.
//
// The sun's shadow map is 17.6cm per texel (360m frustum / 2048), so the car
// occupies ~26x10 texels and cannot resolve a tyre contact patch or a wheel arch.
// AO supplies that short-range darkening independently of shadow resolution, and
// does the same for kerbs, building bases, hedgerow feet and the gorge walls.
//
// Placed BEFORE bloom so bright creases are darkened before bloom reads them.
const gtaoPass = new GTAOPass(scene, camera, window.innerWidth, window.innerHeight);
gtaoPass.output = GTAOPass.OUTPUT.Default;
// World-space AO: screenSpaceRadius false + radius in metres means a wheel arch
// occludes the same amount whether the camera is 3m or 30m away. radius tuned
// against the car first (see task 27) — 0.30m grounds the tyre contact ring and
// wheel arches without the broader world turning muddy.
gtaoPass.updateGtaoMaterial({
  radius: 0.30,
  distanceExponent: 1.0,
  thickness: 1.0,
  scale: 1.0,
  samples: 16,
  distanceFallOff: 1.0,
  screenSpaceRadius: false,
});
// Poisson-denoise pass over the AO buffer; normalPhi/depthPhi keep the blur from
// bleeding across edges. normalPhi kept low-ish so alpha-tested foliage (near-random
// normals) denoises smoothly instead of reading as noise.
gtaoPass.updatePdMaterial({
  lumaPhi: 10,
  depthPhi: 2,
  normalPhi: 3,
  radius: 4,
  radiusExponent: 1,
  rings: 2,
  samples: 16,
});
gtaoPass.blendIntensity = 0.85;
composer.addPass(gtaoPass);

// Sprites (sun, birds, tyre smoke) and the skid-mark decal all sit on layer 1
// (set at creation — see skybox.js/birds.js/effects.js). GTAOPass's own depth/
// normal prepass ignores material alpha entirely and overrideVisibility() only
// hides Points/Lines, not Sprites/Meshes — so each one showed up as a solid
// opaque box in the AO buffer, darkening whatever was behind it. The camera
// keeps layer 1 enabled for every normal render (RenderPass, shadows) and only
// drops it for the moment GTAOPass renders its own depth/normal/AO buffers.
const AO_EXCLUDE_LAYER = 1;
camera.layers.enable(AO_EXCLUDE_LAYER);
const gtaoRenderUnpatched = gtaoPass.render.bind(gtaoPass);
gtaoPass.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
  camera.layers.disable(AO_EXCLUDE_LAYER);
  gtaoRenderUnpatched(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
  camera.layers.enable(AO_EXCLUDE_LAYER);
};

// Dev only: cycle GTAO debug outputs ('o' key) to tune AO. Remove before shipping.
if (import.meta.env.DEV) {
  const AO_MODES = [
    GTAOPass.OUTPUT.Default, GTAOPass.OUTPUT.AO,
    GTAOPass.OUTPUT.Denoise, GTAOPass.OUTPUT.Normal, GTAOPass.OUTPUT.Depth,
  ];
  let aoMode = 0;
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'o') return;
    aoMode = (aoMode + 1) % AO_MODES.length;
    gtaoPass.output = AO_MODES[aoMode];
  });
}

const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.4,  // strength
  0.35, // radius
  0.9,  // threshold — sky now tonemaps itself before the sun core is added
        // (see skybox.js), so only the sun disc, bulbs and tail lights clear this
);
composer.addPass(bloomPass);
const vignettePass = new ShaderPass(VignetteShader);
// darkness mixes toward (1 - darkness), so this must stay near 1.0 to mix
// toward black — a lower value mixes toward mid-grey and LIGHTENS anything
// in frame that's already darker than that grey (fog, shadowed ground).
vignettePass.uniforms.offset.value = 0.8;
vignettePass.uniforms.darkness.value = 1.0;
composer.addPass(vignettePass);
// OutputPass last so tone mapping + color space conversion still apply after bloom.
composer.addPass(new OutputPass());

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
// Task 12: the river gorge is now a 22m-deep, steep-sided channel with the sun
// low on the horizon — exactly the geometry that shows shadow acne (bias alone
// doesn't help on near-grazing slopes; normalBias pushes the sample point
// along the surface normal instead of along the light, which is what steep
// terrain needs). Raise further toward ~0.03-0.04 if the gorge walls still
// show striping.
sunLight.shadow.normalBias = 0.02;
scene.add(sunLight);
// Follow the car so the shadow frustum covers wherever we're driving.
scene.add(sunLight.target);

// Cool dusk-blue fill from the opposite side, so shadows read slate not black
const fillLight = new THREE.DirectionalLight(0x5a6a9a, 0.35);
fillLight.position.set(-160, 80, 200);
scene.add(fillLight);

// --- Sky, Environment, Water ---
const sky = createSky(scene);
setCloudShadowTexture(sky.cloudTex);
await loadTerrainCache();
await loadSurfaceCache(); // task 38: paint tiles alongside height tiles, before ground meshes are built
const environment = createEnvironment(scene);
const water = createWater(scene, renderer);
const birds = createBirds(scene); // a few silhouettes circling over the valley
const roads = buildRoads(scene, renderer); // road network baked from design/roads.svg
const perfParams = new URLSearchParams(window.location.search);
const corridorsDisabled = import.meta.env.DEV && perfParams.has('noCorridors');
if (corridorsDisabled) {
  console.info('[perf] road corridors disabled for A/B comparison');
} else {
  environment.setRoadCorridors(createRoadCorridors(scene));
}

// --- Car ---
// Start on the southern approach road (see roads.source.js + terrain.js).
// START_X/START_Z are
// exported from terrain.js (task 14 Part B) so this and environment.js's
// start-wall builder can't drift out of sync with each other.
const car = createCar();
// Face the requested 357° compass bearing; heading 0 faces -Z (north).
car.userData.heading = -6.2308259; // 357° compass bearing, facing north
car.userData.lean = 0;
car.userData.speed = 0;
// Sit on the tarmac at the start point (model bottom is 0.5 below the group).
car.position.set(START_X, getTerrainHeight(START_X, START_Z) - GROUND_BASE + ROAD_LIFT, START_Z);
scene.add(car);
if (import.meta.env.DEV) window.__debugCar = car; // temporary verification hook, remove before ship

// Open on the inspo composition: camera low, tight off the rear-right quarter.
// Offset scaled 1.3x to match the narrower 50deg FOV (was tuned for 65deg).
camera.position.copy(car.position).add(new THREE.Vector3(3.9, 1.7, 6.8));

// Swap in the real GTO model once it's downloaded; the box placeholder
// keeps the game playable in the meantime.
upgradeCarModel(car, renderer).catch((err) => {
  console.error('Failed to load GTO model, keeping placeholder:', err);
});

// Tire smoke + skid marks under hard braking
const tireEffects = createTireEffects(scene);

// Dev-only console API for jumping to landmarks and detaching the camera, so
// the world can be inspected without driving to everything. Tree-shaken out of
// the production bundle by the import.meta.env.DEV guard.
let debugTp = null;
if (import.meta.env.DEV) {
  import('./debug-teleport.js').then((m) => {
    debugTp = m.installDebugTeleport({ car, camera, environment });
  });
}

// In-world terrain sculpt/smooth tools (task 37) — F2 to enter. Dev-only and
// tree-shaken out of the production bundle by this same guard.
let terrainEditor = null;
if (import.meta.env.DEV) {
  import('./terrain-editor.js').then((m) => {
    terrainEditor = m.installTerrainEditor({ camera, renderer, scene, car, environment });
  });
}

// --- Controls ---
const controls = new DrivingControls();

// Free-fly inspection camera (Z to toggle) — see flycam.js.
const flyCam = createFlyCam({ camera, domElement: renderer.domElement });

// --- Location overlays ---
// Coordinate readout (bottom-left) plus the full-screen world map it opens.
// Neither depends on the font load, so both are up from the first frame.
const fullMap = createFullMap();
const hud = createHud({ onToggleMap: () => fullMap.toggle() });
const cluster = createCluster();

// --- Load font and create 3D text ---
let domainTextObj = null;
let minimap = null;
let ready = false;

loadFont('/fonts/droid_sans_bold.typeface.json').then((titleFont) => {
  domainTextObj = createDomainText(titleFont, scene);
  minimap = createMinimap(linkObjects);
  ready = true;
}).catch((err) => {
  console.error('Failed to load font:', err);
});

// --- Mouse orbit camera ---

// Orbit angles (radians)
let orbitYaw = 0;
let orbitPitch = 0;
let targetOrbitYaw = 0;
let targetOrbitPitch = 0;

// Camera distance (zoom) — dynamically adjusts with speed
// Scaled 1.3x over the pre-narrowing values (65 -> 50 FOV) to keep the car the
// same size on screen with the tighter lens.
let currentDynamicDistance = 6.0;
let camDistance = 6.0;
const CAM_DISTANCE_MIN = 4;
const CAM_DISTANCE_MAX = 39;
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

// Dev-only draw-call/triangle readout (task 15's Part D budget check). Logs
// once a second rather than every frame so it's readable while driving.
// Tree-shaken out of the production bundle by the import.meta.env.DEV guard.
// autoReset defaults to true, which zeroes renderer.info at the START of every
// renderer.render() call — and the composer makes several of those per frame
// (render pass, bloom's internal passes, vignette, output), so reading it
// after composer.render() would otherwise only ever show the LAST pass's
// single fullscreen-quad draw. Disable autoReset and reset it ourselves once
// per frame instead, so the count accumulates across the whole frame.
if (import.meta.env.DEV) renderer.info.autoReset = false;
let lastStatsLog = 0;
let perfRun = null;

function percentile(values, fraction) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))];
}

function finishPerfRun(reason = 'complete') {
  if (!perfRun) return;
  const run = perfRun;
  perfRun = null;
  const duration = (performance.now() - run.startedAt) / 1000;
  const result = {
    reason,
    seconds: Math.round(duration * 100) / 100,
    frames: run.frameMs.length,
    fps: Math.round(run.frameMs.length / duration * 10) / 10,
    frameMs: {
      p50: Math.round(percentile(run.frameMs, 0.50) * 100) / 100,
      p95: Math.round(percentile(run.frameMs, 0.95) * 100) / 100,
      p99: Math.round(percentile(run.frameMs, 0.99) * 100) / 100,
      max: Math.round(Math.max(...run.frameMs, 0) * 100) / 100,
    },
    renderMs: {
      p50: Math.round(percentile(run.renderMs, 0.50) * 100) / 100,
      p95: Math.round(percentile(run.renderMs, 0.95) * 100) / 100,
      max: Math.round(Math.max(...run.renderMs, 0) * 100) / 100,
    },
    drawCalls: {
      p50: Math.round(percentile(run.calls, 0.50)),
      p95: Math.round(percentile(run.calls, 0.95)),
      max: Math.max(...run.calls, 0),
    },
    triangles: {
      p50: Math.round(percentile(run.triangles, 0.50)),
      p95: Math.round(percentile(run.triangles, 0.95)),
      max: Math.max(...run.triangles, 0),
    },
  };
  console.log('[perf] result', result);
  return result;
}

if (import.meta.env.DEV) {
  window.perf = {
    start(seconds = 10) {
      perfRun = {
        startedAt: performance.now(),
        endAt: performance.now() + seconds * 1000,
        frameMs: [],
        renderMs: [],
        calls: [],
        triangles: [],
      };
      console.log(`[perf] recording ${seconds}s; drive the same route, then wait for the result`);
    },
    stop() {
      return finishPerfRun('manual');
    },
  };
}

function logRendererStats() {
  if (elapsed - lastStatsLog < 1) return;
  lastStatsLog = elapsed;
  const { calls, triangles } = renderer.info.render;
  console.log(`draw calls: ${calls}  triangles: ${triangles}`);
}

function animate() {
  requestAnimationFrame(animate);

  const frameStartedAt = performance.now();
  const dt = clock.getDelta();
  elapsed += dt;

  // While free-flying, the car simply doesn't get these calls — every field
  // it would touch (position, quaternion, userData.*) stays exactly as last
  // written, which is the entire freeze mechanism.
  if (!flyCam.isActive()) {
  controls.update(car, dt);
  applyCorridorContainment(car, dt);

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
    // Task 12: the gorge floor now sits 4m under the water surface (riverbed
    // -22.5 vs water -18.5). groundHeight() is continuous everywhere (there's
    // no hole to fall through), but without a clamp the car would visibly
    // drive down INTO the channel and sit on the dry riverbed under the water
    // plane — clamp it to just below the surface so it stops as if blocked by
    // the water instead of sinking to the bottom of a 22m gorge.
    const gY = clampedGroundHeight(gx, gz);
    const w = bridgeWeight(gx, gz);
    const deckY = w > 0 ? bridgeSurfaceHeight(gx, gz) : null;
    let onDeck = car.userData.onDeck ?? false;

    if (onDeck) {
      if (deckY === null) onDeck = false;            // left the corridor → ground
    } else if (
      deckY !== null &&
      Math.abs(deckY - gY) < 0.35 &&                 // deck is flush with the ground here
      onBridgeRoadway(gx, gz)                        // ...and we're on some deck's roadway,
    ) {                                              //    not creeping in from its side edge
      onDeck = true;                                  // mount the deck at the ramp lip
    }
    car.userData.onDeck = onDeck;

    // Use the same clamped function for the ground layer as before, so the
    // car's suspension rests on the flat "water floor" rather than the (much
    // steeper) unclamped riverbed underneath it.
    const heightFn = onDeck ? bridgeSurfaceHeight : clampedGroundHeight;

    // Four-point contact: sample the surface under each wheel (heading-only
    // XZ, see sampleWheelContacts) and fit a plane, instead of one sample at
    // the car's centre.
    const contacts = sampleWheelContacts(car, heightFn);

    // Height lags the contact plane a little on purpose — it reads as the
    // body's inertia/suspension give when the ground falls away (cresting a
    // rise, dropping into a dip), which feels better than an instant snap.
    // Two safeguards on that lag, both learned from testing:
    //  1. A first-order filter's steady-state lag is (rate of change)/(filter
    //     rate), and the target's rate of change is speed*slope — at 44 m/s
    //     on a 30% grade that's ~13 m/s, so even a "gentle" rate of 8 floats
    //     the body ~1.5m above the road. That reads as broken, not soft, so
    //     the float is capped at MAX_FLOAT regardless of speed/slope.
    //  2. The lag must never point the other way (body below the true
    //     ground) — climbing a rise under power did exactly that before this
    //     was added, visibly burying the car. So the result is clamped to
    //     [contacts.meanY, contacts.meanY + MAX_FLOAT]: it may hover above
    //     the road, never sink through it.
    const SUSP_RATE_Y = 8;
    const SUSP_RATE_ATT = 9;
    const MAX_FLOAT = 0.12; // metres — keep well inside the wheels' own travel range
    const kY = Math.min(1, dt * SUSP_RATE_Y);
    const kAtt = Math.min(1, dt * SUSP_RATE_ATT);

    let sm = car.userData.susp;
    if (!sm || sm.wheelOffsets !== car.userData.wheelOffsets) {
      // First frame, or the model just swapped in with different wheel
      // geometry (see upgradeCarModel) — snap straight to this frame's
      // contacts instead of easing in from stale/placeholder numbers.
      sm = { y: contacts.meanY, right: contacts.dRight, rear: contacts.dRear, wheelOffsets: car.userData.wheelOffsets };
      car.userData.susp = sm;
    }
    sm.y += (contacts.meanY - sm.y) * kY;
    sm.y = Math.min(Math.max(sm.y, contacts.meanY), contacts.meanY + MAX_FLOAT);
    sm.right += (contacts.dRight - sm.right) * kAtt;
    sm.rear  += (contacts.dRear  - sm.rear)  * kAtt;

    // Model bottom sits 0.5 below the car group (that's -GROUND_BASE), and the
    // tarmac rides ROAD_LIFT above the contour — add both so the rubber rests on
    // top of the road rather than sinking into it.
    car.position.y = sm.y - GROUND_BASE + ROAD_LIFT;

    // Yaw first, then terrain-measured roll and pitch about the car's own
    // axes, then the input-driven lean/squat on top. Order matters: the
    // terrain attitude is where the car IS, the input attitude is how the
    // body reacts.
    const heading = car.userData.heading ?? 0;
    car.quaternion.setFromAxisAngle(_UP, heading);

    // Roll and pitch about the car's own (already-yawed) axes. Signs checked
    // against ground truth, not just eyeballed: teleporting onto a real slope
    // and transforming local nose/tail/left/right points through the
    // resulting quaternion showed the naive -atan(dRight)/+atan(dRear) (as
    // given in task 29's Part C) puts the UPHILL/higher side and the nose
    // LOWER, not higher — backwards, and the cause of a sustained "wheelie"
    // regression. Both signs are flipped from that starting point.
    const terrainRoll  =  Math.atan(sm.right);
    const terrainPitch = -Math.atan(sm.rear);

    car.quaternion.multiply(_q.setFromAxisAngle(_FWD_AXIS, terrainRoll));
    car.quaternion.multiply(_q.setFromAxisAngle(_LAT_AXIS, terrainPitch));

    // Input-driven body reaction (turn lean, accel squat / brake dive),
    // layered on top of the terrain attitude, unchanged from before.
    const lean = car.userData.lean ?? 0;
    if (lean) car.quaternion.multiply(_q.setFromAxisAngle(_FWD_AXIS, lean));
    const pitchIn = car.userData.pitch ?? 0;
    if (pitchIn) car.quaternion.multiply(_q.setFromAxisAngle(_LAT_AXIS, pitchIn));

    // Visible suspension travel: move each wheel in its arch toward its own
    // contact height relative to the fitted body plane.
    updateWheelTravel(car, sm);
  }
  } // !flyCam.isActive()

  tireEffects.update(dt, car);
  water.update(dt);
  birds.update(dt);
  sky.update(dt, camera);
  updateCloudShadows(dt);
  // World detail streams around the fly camera while flying (so it loads in
  // wherever you go), and around the frozen car otherwise.
  const streamAnchor = flyCam.isActive() ? flyCam.getPosition() : car.position;
  environment.update(streamAnchor); // keep distance-culled scenery layers current
  roads.update(streamAnchor); // show only the street lamps near the car

  // Keep the sun (and its shadow frustum) travelling with the car so shadows
  // are cast wherever we drive across the big map — direction stays fixed.
  sunLight.position.copy(car.position).add(SUN_POSITION);
  sunLight.target.position.copy(car.position);

  // Speed-based camera pull-in: faster = closer
  const absSpeed = Math.abs(car.userData.speed ?? 0);
  const pullInAmount = 4.5; // how many units closer at full speed
  const targetDist = camDistance - (absSpeed / TOP_SPEED_MPS) * pullInAmount;
  currentDynamicDistance += (targetDist - currentDynamicDistance) * Math.min(1, 4 * dt);

  hud.update(car);
  cluster.update(car, dt);
  if (fullMap.isOpen()) fullMap.update(car);

  if (ready) {
    if (minimap) minimap.update(car);
    // The giant sky title is a fixed landmark now — no animation.
  }

  // --- Camera orbit logic ---
  // Skipped entirely while flying so orbitYaw/orbitPitch/camDistance stay
  // exactly as they were, for a seamless return to the chase cam.
  if (!flyCam.isActive()) {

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
  const minCamY = getGroundHeight(targetCamPos.x, targetCamPos.z) + 0.8;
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

  } // !flyCam.isActive()

  // Free-fly camera (Z to toggle) takes over from the chase rig above.
  flyCam.update(dt);
  flyCam._applyCamera(camera);

  // Dev free-camera override (tp.cam(...)) still wins over both, unchanged.
  debugTp?._applyCamera(camera);

  // Terrain editor (F2) rides the fly cam above; it only reads the resulting
  // camera transform (for the brush raycast) and never applies its own.
  terrainEditor?.update(dt);

  if (import.meta.env.DEV) renderer.info.reset();
  const renderStartedAt = performance.now();
  composer.render();
  if (perfRun) {
    const now = performance.now();
    perfRun.frameMs.push(now - frameStartedAt);
    perfRun.renderMs.push(now - renderStartedAt);
    perfRun.calls.push(renderer.info.render.calls);
    perfRun.triangles.push(renderer.info.render.triangles);
    if (now >= perfRun.endAt) finishPerfRun();
  }
  if (import.meta.env.DEV) logRendererStats();
}

animate();

// --- Resize ---
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
  gtaoPass.setSize(window.innerWidth, window.innerHeight);
});
