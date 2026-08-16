import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { applyCloudShadow } from './cloudshadow.js';

/**
 * Build a simple placeholder car from box geometries.
 * Shown instantly while the real GTO model downloads (see upgradeCarModel).
 */
export function createCar() {
  const group = new THREE.Group();

  const bodyColor = 0xcc2233; // Mitsubishi GTO red
  const glassColor = 0x88ccff;
  const darkColor = 0x222222;

  // Main body
  const bodyGeo = new THREE.BoxGeometry(1.8, 0.5, 4.2);
  const bodyMat = new THREE.MeshStandardMaterial({
    color: bodyColor,
    roughness: 0.3,
    metalness: 0.7,
  });
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.y = 0.45;
  body.castShadow = true;
  group.add(body);

  // Cabin (roof / glass area)
  const cabinGeo = new THREE.BoxGeometry(1.5, 0.35, 2.0);
  const cabinMat = new THREE.MeshStandardMaterial({
    color: glassColor,
    roughness: 0.1,
    metalness: 0.1,
    transparent: true,
    opacity: 0.6,
  });
  const cabin = new THREE.Mesh(cabinGeo, cabinMat);
  cabin.position.set(0, 0.9, -0.2);
  cabin.castShadow = true;
  group.add(cabin);

  // Spoiler / rear
  const spoilerMat = new THREE.MeshStandardMaterial({
    color: darkColor,
    roughness: 0.8,
    metalness: 0.2,
  });
  const spoilerGeo = new THREE.BoxGeometry(1.6, 0.08, 0.15);
  const spoiler = new THREE.Mesh(spoilerGeo, spoilerMat);
  spoiler.position.set(0, 0.75, -2.1);
  group.add(spoiler);

  // Hood scoop
  const scoopGeo = new THREE.BoxGeometry(0.4, 0.1, 0.5);
  const scoop = new THREE.Mesh(scoopGeo, bodyMat);
  scoop.position.set(0, 0.8, 1.0);
  group.add(scoop);

  // Wheels
  const wheelMat = new THREE.MeshStandardMaterial({
    color: 0x111111,
    roughness: 0.9,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0x888888,
    roughness: 0.4,
    metalness: 0.6,
  });

  const wheelPositions = [
    [-0.9, 0.2, 1.3],
    [0.9, 0.2, 1.3],
    [-0.9, 0.2, -1.3],
    [0.9, 0.2, -1.3],
  ];

  const wheels = [];
  for (const pos of wheelPositions) {
    const wheelGroup = new THREE.Group();
    wheelGroup.rotation.order = 'YXZ'; // steer (y) first, then spin (x)

    const wheelGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.2, 12);
    const wheel = new THREE.Mesh(wheelGeo, wheelMat);
    wheel.rotation.x = Math.PI / 2;
    wheelGroup.add(wheel);

    const rimGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.21, 8);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.rotation.x = Math.PI / 2;
    wheelGroup.add(rim);

    wheelGroup.position.set(pos[0], pos[1], pos[2]);
    group.add(wheelGroup);
    wheels.push(wheelGroup);
  }

  // Headlights
  const lightMat = new THREE.MeshStandardMaterial({
    color: 0xffffcc,
    emissive: 0xffffcc,
    emissiveIntensity: 0.3,
  });
  const lightGeo = new THREE.SphereGeometry(0.12, 8, 8);
  const headlightL = new THREE.Mesh(lightGeo, lightMat);
  headlightL.position.set(-0.5, 0.4, 2.15);
  group.add(headlightL);
  const headlightR = new THREE.Mesh(lightGeo, lightMat);
  headlightR.position.set(0.5, 0.4, 2.15);
  group.add(headlightR);

  // Taillights
  const tailMat = new THREE.MeshStandardMaterial({
    color: 0xff2200,
    emissive: 0xff2200,
    emissiveIntensity: 0.2,
  });
  const tailGeo = new THREE.BoxGeometry(0.15, 0.1, 0.05);
  const taillightL = new THREE.Mesh(tailGeo, tailMat);
  taillightL.position.set(-0.6, 0.4, -2.12);
  group.add(taillightL);
  const taillightR = new THREE.Mesh(tailGeo, tailMat);
  taillightR.position.set(0.6, 0.4, -2.12);
  group.add(taillightR);

  // Store wheels reference for animation. Forward is -Z, so front wheels
  // are the pair with negative z.
  group.userData.wheels = wheels;
  group.userData.frontWheels = wheels.filter((w) => w.position.z < 0);
  group.userData.rearWheels = wheels.filter((w) => w.position.z >= 0);

  return group;
}

// 1994+ Mitsubishi GTO/3000GT Mariana Blue Pearl (T78)
const MARIANA_BLUE = 0x1c3f9e;

/**
 * Small procedural environment map matching the dusk scene, so the paint
 * clearcoat, glass and chrome have something to reflect.
 */
function buildEnvMap(renderer) {
  const envScene = new THREE.Scene();

  // Golden hour gradient sky dome: deep purple overhead, warm gold horizon.
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0.0, '#0d0828');
  grad.addColorStop(0.35, '#2a1040');
  grad.addColorStop(0.5, '#7a2848');
  grad.addColorStop(0.55, '#c85030');
  grad.addColorStop(0.65, '#e88840');
  grad.addColorStop(0.8, '#f0a850');
  grad.addColorStop(1.0, '#2a2010');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 4, 64);
  const skyTex = new THREE.CanvasTexture(canvas);
  skyTex.colorSpace = THREE.SRGBColorSpace;

  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(50, 16, 16),
    new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide })
  );
  envScene.add(dome);

  // A warm golden-hour sun for specular highlights.
  const sun = new THREE.Mesh(
    new THREE.SphereGeometry(5, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xff8833 })
  );
  sun.material.color.multiplyScalar(10);
  sun.position.set(20, 12, -15);
  envScene.add(sun);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envMap = pmrem.fromScene(envScene, 0.04).texture;
  pmrem.dispose();
  return envMap;
}

/**
 * Material overrides for the GLB, keyed by material name from the source model.
 * The GLB ships no textures — everything is coloured here.
 */
function buildMaterialOverrides() {
  const paint = new THREE.MeshPhysicalMaterial({
    color: MARIANA_BLUE,
    metalness: 0.38,
    roughness: 0.48,
    clearcoat: 0.35,
    clearcoatRoughness: 0.25,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x8faccc,
    metalness: 0,
    roughness: 0.05,
    transparent: true,
    opacity: 0.35,
  });
  const blackGloss = new THREE.MeshStandardMaterial({ color: 0x0d0d0d, roughness: 0.4, metalness: 0.2 });
  const blackMatte = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.9 });
  const aluminum = new THREE.MeshStandardMaterial({ color: 0x9a9da3, roughness: 0.4, metalness: 0.9 });
  const tire = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.95 });
  const wheelMetal = new THREE.MeshStandardMaterial({ color: 0xb8bcc4, roughness: 0.22, metalness: 0.95 });
  const caliperLetters = new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.5, metalness: 0.4 });

  // Task 26: judgment call — ClearLens is transparent cover glass with no
  // emissive term (unlike RedLens/ReverseLens/HeadlightBulb below, and
  // OrangeLight), so it dims with the rest of the body rather than staying
  // lit. Non-emissive metal/rubber/trim materials get patched too; the
  // emissive lens/bulb materials are skipped so a tail light or headlight
  // bulb never dims just because a cloud passed over.
  const clearLens = new THREE.MeshPhysicalMaterial({
    color: 0xdde8ff, metalness: 0, roughness: 0.1, transparent: true, opacity: 0.5,
  });
  const headlightReflector = new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.12, metalness: 1.0 });
  const brakeHub = new THREE.MeshStandardMaterial({ color: 0x555555, roughness: 0.6, metalness: 0.7 });
  const brakeRotorSteel = new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.45, metalness: 0.9 });
  const brakeCaliperPaint = new THREE.MeshStandardMaterial({ color: 0x7a1015, roughness: 0.35, metalness: 0.4 });

  // The car is 4.6m long and its meshes are not instanced, so a single cloud
  // shadow value across the whole vehicle (via modelMatrix * transformed) is
  // correct, not a limitation — see task 26's note on the car specifically.
  [paint, glass, clearLens, blackGloss, blackMatte, aluminum, tire, wheelMetal,
    caliperLetters, headlightReflector, brakeHub, brakeRotorSteel, brakeCaliperPaint,
  ].forEach(applyCloudShadow);

  return {
    Body: paint,
    Glass: glass,
    ClearLens: clearLens,
    // Emissive — skipped, per the spec's skip-list plus this judgment call
    // (OrangeLight is emissive too, so it joins the skip-list by the same logic).
    RedLens: new THREE.MeshPhysicalMaterial({
      color: 0x8a0f14, metalness: 0, roughness: 0.15, clearcoat: 0.8,
      emissive: 0xcc0000, emissiveIntensity: 0.15,
    }),
    ReverseLens: new THREE.MeshPhysicalMaterial({
      color: 0xd8d8d8, metalness: 0, roughness: 0.2, clearcoat: 0.8,
      emissive: 0xffffff, emissiveIntensity: 0.03,
    }),
    OrangeLight: new THREE.MeshStandardMaterial({
      color: 0xff7711, emissive: 0xff5500, emissiveIntensity: 0.35, roughness: 0.3,
    }),
    HeadlightBulb: new THREE.MeshStandardMaterial({
      color: 0xffffee, emissive: 0xffffdd, emissiveIntensity: 0.5, roughness: 0.2,
    }),
    HeadlightReflector: headlightReflector,
    BlackTrim: blackGloss,
    BlackTrimMatte: blackMatte,
    BlackUnderBody: blackMatte,
    'Default_OBJ.003': blackMatte,
    AluminumBrushed: aluminum,
    'AluminumBrushed.001': aluminum,
    TireRubber: tire,
    TireRubberSidewallPolish: tire,
    WheelAluminumBarrel: wheelMetal,
    WheelAluminumPolished: wheelMetal,
    BrakeHub: brakeHub,
    BrakeRotorSteel: brakeRotorSteel,
    BrakeCaliperPaint: brakeCaliperPaint,
    BrakeCaliperLettering: caliperLetters,
  };
}

/**
 * Replace the placeholder car with the real GTO model, in place.
 * The model is Z-up with the nose facing +Y, so rotating -90° about X
 * puts it Y-up with the nose facing -Z (the game's forward direction).
 * Wheels arrive as nodes named wheel_0..wheel_3; each gets re-parented
 * to a pivot group at its centre so rotation.x spins it on its axle.
 *
 * @param {THREE.Group} car  The group returned by createCar()
 * @param {THREE.WebGLRenderer} renderer  Used to prefilter the env map
 */
export async function upgradeCarModel(car, renderer) {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.loadAsync('/models/gto.glb');

  const overrides = buildMaterialOverrides();

  // Reflections on the shiny bits (paint, glass, chrome, lenses).
  if (renderer) {
    const envMap = buildEnvMap(renderer);
    for (const name of [
      'Body', 'Glass', 'ClearLens', 'RedLens', 'ReverseLens',
      'WheelAluminumBarrel', 'WheelAluminumPolished', 'AluminumBrushed',
      'AluminumBrushed.001', 'HeadlightReflector', 'BlackTrim',
    ]) {
      overrides[name].envMap = envMap;
      overrides[name].envMapIntensity = name === 'Body' ? 0.12 : 0.08;
    }
  }

  gltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    const mat = overrides[obj.material?.name];
    if (mat) obj.material = mat;
    obj.castShadow = true;
  });

  // Wrap in a Y-up group. Tires sit at z = -0.15 in model space and the
  // ground plane is at world y = -0.5, so drop by 0.35 to put rubber on road.
  const modelRoot = new THREE.Group();
  modelRoot.rotation.x = -Math.PI / 2;
  modelRoot.position.y = 0.15 - 0.5;
  modelRoot.add(gltf.scene);

  const carModel = new THREE.Group();
  carModel.add(modelRoot);

  // Bake world matrices before measuring: Box3.setFromObject reads (but does
  // not refresh) parent matrices, so without this the first wheel's centre
  // would be computed without modelRoot's rotation applied.
  carModel.updateMatrixWorld(true);

  // Re-pivot the wheels so they can spin on their axles.
  // (Only rim/tire/hub/rotor are in these nodes — calipers stay on the chassis.)
  const wheels = [];
  for (let i = 0; i < 4; i++) {
    const wheelNode = gltf.scene.getObjectByName(`wheel_${i}`);
    if (!wheelNode) continue;

    const center = new THREE.Box3().setFromObject(wheelNode).getCenter(new THREE.Vector3());
    const pivot = new THREE.Group();
    pivot.rotation.order = 'YXZ'; // steer (y) first, then spin (x)
    pivot.position.copy(center);
    carModel.add(pivot);
    pivot.attach(wheelNode); // keeps the wheel's world transform
    wheels.push(pivot);
  }

  // Pop-up headlight pods: hinge along X at each pod's rear-bottom edge,
  // so positive rotation.x raises the nose of the pod.
  const pods = [];
  for (const name of ['pod_L', 'pod_R']) {
    const podNode = gltf.scene.getObjectByName(name);
    if (!podNode) continue;

    const box = new THREE.Box3().setFromObject(podNode);
    const center = box.getCenter(new THREE.Vector3());
    const pivot = new THREE.Group();
    pivot.position.set(center.x, box.min.y, box.max.z);
    carModel.add(pivot);
    pivot.attach(podNode);
    pods.push(pivot);
  }

  // Headlight beams: one spotlight per pod, following the car.
  const spots = pods.map((pod) => {
    const spot = new THREE.SpotLight(0xfff2d0, 0, 60, 0.45, 0.5, 1.0);
    spot.position.set(pod.position.x, pod.position.y + 0.1, pod.position.z);
    spot.target.position.set(pod.position.x, -0.5, pod.position.z - 18);
    carModel.add(spot);
    carModel.add(spot.target);
    return spot;
  });

  // Light state driven each frame from the controls (see DrivingControls.update).
  const bulbMat = overrides.HeadlightBulb;
  const redMat = overrides.RedLens;
  const reverseMat = overrides.ReverseLens;
  const POD_OPEN = 0.55; // radians
  const state = { headlightsOn: true, podAngle: 0, braking: false, reversing: false };
  car.userData.fx = {
    toggleHeadlights() {
      state.headlightsOn = !state.headlightsOn;
    },
    setBraking(braking) {
      state.braking = braking;
    },
    setReversing(reversing) {
      state.reversing = reversing;
    },
    update(dt) {
      const target = state.headlightsOn ? POD_OPEN : 0;
      state.podAngle += (target - state.podAngle) * Math.min(1, dt * 5);
      for (const pod of pods) pod.rotation.x = state.podAngle;

      const beamOn = state.headlightsOn && state.podAngle > POD_OPEN * 0.6;
      for (const spot of spots) spot.intensity = beamOn ? 150 : 0;
      bulbMat.emissiveIntensity = beamOn ? 3.0 : 0.2;

      // Tail lights: dim with headlights on, bright when braking.
      redMat.emissiveIntensity = state.braking ? 2.5 : state.headlightsOn ? 0.7 : 0.15;

      // Reverse lamps: white when actually rolling backwards.
      reverseMat.emissiveIntensity = state.reversing ? 2.0 : 0.03;
    },
  };

  // Swap: drop the placeholder boxes, keep the same car group (and its physics state).
  for (const child of [...car.children]) {
    car.remove(child);
  }
  car.add(carModel);
  car.userData.wheels = wheels;
  // Nose faces -Z in carModel space, so front wheels are the negative-z pair.
  car.userData.frontWheels = wheels.filter((w) => w.position.z < 0);
  car.userData.rearWheels = wheels.filter((w) => w.position.z >= 0);
}
