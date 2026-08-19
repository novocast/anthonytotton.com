import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { applyCloudShadow } from './cloudshadow.js';
import { getSkyEnvMap } from './skyenv.js';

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

  let wheels = [];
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

  // Sort into a known order: FL, FR, RL, RR. Task 29's per-wheel suspension
  // indexes wheels[i] against a matching FL/FR/RL/RR offsets array, so the
  // order here must agree with that convention even for this placeholder.
  // Bucket by front/rear on the SIGN of z first, then order each pair by x —
  // sorting by raw z difference alone (with x only as a tiebreak) breaks the
  // moment a model's left/right wheels aren't bit-exact on z (see car.js's
  // upgradeCarModel, where this bit).
  wheels = [
    ...wheels.filter((wh) => wh.position.z < 0).sort((a, b) => a.position.x - b.position.x),
    ...wheels.filter((wh) => wh.position.z >= 0).sort((a, b) => a.position.x - b.position.x),
  ];

  // Store wheels reference for animation. Forward is -Z, so front wheels
  // are the pair with negative z.
  group.userData.wheels = wheels;
  group.userData.frontWheels = wheels.filter((w) => w.position.z < 0);
  group.userData.rearWheels = wheels.filter((w) => w.position.z >= 0);

  return group;
}

// 1994+ Mitsubishi GTO/3000GT Mariana Blue Pearl (T78).
//
// Lightened/more-saturated from the real paint code's 0x1c3f9e (task 31 Part C):
// at metalness 0.85 the paint is almost all reflection, and under this scene's
// warm sunset env map the original albedo read as pale silver-lavender rather
// than blue. Raising lightness/saturation here (not envMapIntensity, which
// would also brighten the sunset highlight past a tight hot spot) got it back
// to unmistakably blue without giving up the reflectivity.
const MARIANA_BLUE = 0x134be5;

/**
 * Material overrides for the GLB, keyed by material name from the source model.
 * The GLB ships no textures — everything is coloured here.
 */
function buildMaterialOverrides() {
  // metalness 0.85: pearl paint is mica flake in a binder, so reflections take the
  // paint's colour. The previous 0.38 sat in the range where the surface both tints
  // its reflections AND keeps a diffuse term, which desaturates and dulls the blue —
  // the classic uncanny-valley metalness value.
  //
  // clearcoatRoughness 0.03: a clear coat is the smoothest surface on the car. The
  // previous 0.25 blurred the sun's reflection into a smear.
  //
  // Chosen over the Model B (dielectric + clearcoat) alternative per the task 31
  // Part C A/B test — see that file for the recorded comparison.
  const paint = new THREE.MeshPhysicalMaterial({
    color: MARIANA_BLUE,
    metalness: 0.85,
    roughness: 0.42,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
  });
  // Car glass. transmission rather than opacity, so Fresnel does the work: nearly
  // clear head-on, near-mirror at a grazing angle — which is what makes a windscreen
  // read, and very visible in the reference render. The GLB has a modelled interior,
  // so there is something worth seeing through.
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xaec4dc,
    metalness: 0.0,
    roughness: 0.02,
    transmission: 0.92,
    thickness: 0.006,        // metres — car glass is ~5-6mm
    ior: 1.52,               // soda-lime glass
    transparent: true,
    opacity: 1.0,            // transmission handles see-through; opacity stays 1
  });
  const blackGloss = new THREE.MeshStandardMaterial({ color: 0x0d0d0d, roughness: 0.32, metalness: 0.2 });
  const blackMatte = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.9 });
  const aluminum = new THREE.MeshStandardMaterial({ color: 0x9a9da3, roughness: 0.4, metalness: 0.9 });
  const tire = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.95 });
  // Tyre sidewall is noticeably glossier than the tread — its own material so the
  // wheels read as rubber rather than as black plastic.
  const tireSidewall = new THREE.MeshStandardMaterial({ color: 0x0d0d0d, roughness: 0.62 });
  const wheelMetal = new THREE.MeshStandardMaterial({ color: 0xb8bcc4, roughness: 0.22, metalness: 0.95 });
  const caliperLetters = new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.5, metalness: 0.4 });

  // Task 26: judgment call — ClearLens is transparent cover glass with no
  // emissive term (unlike RedLens/ReverseLens/HeadlightBulb below, and
  // OrangeLight), so it dims with the rest of the body rather than staying
  // lit. Non-emissive metal/rubber/trim materials get patched too; the
  // emissive lens/bulb materials are skipped so a tail light or headlight
  // bulb never dims just because a cloud passed over.
  const clearLens = new THREE.MeshPhysicalMaterial({
    color: 0xdde8ff, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.5,
  });
  const headlightReflector = new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.12, metalness: 1.0 });
  const brakeHub = new THREE.MeshStandardMaterial({ color: 0x555555, roughness: 0.6, metalness: 0.7 });
  const brakeRotorSteel = new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.45, metalness: 0.9 });
  const brakeCaliperPaint = new THREE.MeshStandardMaterial({ color: 0x7a1015, roughness: 0.35, metalness: 0.4 });

  // The car is 4.6m long and its meshes are not instanced, so a single cloud
  // shadow value across the whole vehicle (via modelMatrix * transformed) is
  // correct, not a limitation — see task 26's note on the car specifically.
  [paint, glass, clearLens, blackGloss, blackMatte, aluminum, tire, tireSidewall, wheelMetal,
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
    TireRubberSidewallPolish: tireSidewall,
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

  // Reflections on the shiny bits (paint, glass, chrome, lenses). One shared
  // map (task 28) — the same env everything reflective in the scene uses, so
  // the car's paint agrees with the sky it's parked under rather than
  // reflecting its own disagreeing sunset.
  if (renderer) {
    const envMap = getSkyEnvMap(renderer);
    // Per-material intensity: paint and glass are both nearly-all-reflection
    // surfaces (task 31), so their brightness is set here rather than by albedo.
    // Glass sits above paint because a grazing reflection off glass is brighter
    // than off paint. HeadlightReflector and ClearLens are raised so the pods'
    // glass/chrome catch the sunset now that the beams default off (task 30).
    // TireRubberSidewallPolish sits well below the rest — 0.62 roughness rubber
    // shouldn't glow, just avoid reading flat.
    const intensities = {
      Body: 1.25,
      Glass: 1.6,
      ClearLens: 1.5,
      HeadlightReflector: 1.4,
      TireRubberSidewallPolish: 0.3,
    };
    for (const name of [
      'Body', 'Glass', 'ClearLens', 'RedLens', 'ReverseLens',
      'WheelAluminumBarrel', 'WheelAluminumPolished', 'AluminumBrushed',
      'AluminumBrushed.001', 'HeadlightReflector', 'BlackTrim',
      'TireRubberSidewallPolish',
    ]) {
      overrides[name].envMap = envMap;
      overrides[name].envMapIntensity = intensities[name] ?? 0.08;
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
  let wheels = [];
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

  // Headlight beams.
  //
  // decay: 2.0 is the physically correct inverse-square falloff. The previous 1.0 is
  // non-physical and produced a flat, evenly-lit cone with a hard terminating edge —
  // the "torch" look. penumbra raised to 0.85 so the cone edge is soft rather than a
  // crisp ellipse on the tarmac.
  //
  // Intensity has to rise a lot to compensate: at decay 1 the old value of 150 gave
  // roughly 150/d at distance d (10 lux at 15m); at decay 2 the same illuminance needs
  // 150 * 15 = 2250. Start at 2200 and tune.
  const BEAM_INTENSITY = 2200;

  const spots = pods.map((pod) => {
    const spot = new THREE.SpotLight(0xfff2d0, 0, 70, 0.42, 0.85, 2.0);
    //                                distance ^^  angle ^^^^  ^^^^ penumbra, decay
    spot.position.set(pod.position.x, pod.position.y + 0.1, pod.position.z);
    spot.target.position.set(pod.position.x, -0.9, pod.position.z - 22);
    carModel.add(spot);
    carModel.add(spot.target);
    return spot;
  });
  // Do not enable castShadow on these spotlights: two extra shadow maps for a light
  // that is off by default is a poor trade, and the beam is a pool of light on
  // tarmac, not a shadow caster.

  // Light state driven each frame from the controls (see DrivingControls.update).
  const bulbMat = overrides.HeadlightBulb;
  const redMat = overrides.RedLens;
  const reverseMat = overrides.ReverseLens;
  const rotorMat = overrides.BrakeRotorSteel;
  const POD_OPEN = 0.55; // radians

  // Three INDEPENDENT states.
  //
  // podsUp defaults true: the pop-up pods are a signature GTO feature and the raised
  // pods give the nose a better line, so they belong in the opening shot.
  //
  // beamsOn defaults FALSE: the sun sits at 7.6 degrees elevation and only ~26
  // degrees off the direction of travel, so a 150-candela cone into it reads as a
  // torch in daylight. With the beams off, the env-mapped reflector and clear lens
  // catch the sunset as reflections instead, which looks better and reads as glass.
  //
  // sidelightsOn defaults true: glowing tail lights are the reference render's
  // signature, and they cost nothing.
  const state = {
    podsUp: true,
    beamsOn: false,
    sidelightsOn: true,
    podAngle: POD_OPEN, // start raised; no animation on load
    braking: false,
    reversing: false,
    rotorHeat: 0,
  };
  for (const pod of pods) pod.rotation.x = POD_OPEN;

  car.userData.fx = {
    togglePods() { state.podsUp = !state.podsUp; },
    toggleBeams() { state.beamsOn = !state.beamsOn; },
    toggleSidelights() { state.sidelightsOn = !state.sidelightsOn; },
    // Back-compat: the old single toggle drove pods and beams together.
    // Now maps to beams only, since the pods are up by default.
    toggleHeadlights() { state.beamsOn = !state.beamsOn; },
    setBraking(braking) {
      state.braking = braking;
    },
    setReversing(reversing) {
      state.reversing = reversing;
    },
    update(dt) {
      const target = state.podsUp ? POD_OPEN : 0;
      state.podAngle += (target - state.podAngle) * Math.min(1, dt * 5);
      for (const pod of pods) pod.rotation.x = state.podAngle;

      // Beams need the pods actually raised — a beam through a closed pod would
      // shine through bodywork.
      const beamLive = state.beamsOn && state.podAngle > POD_OPEN * 0.6;
      for (const spot of spots) spot.intensity = beamLive ? BEAM_INTENSITY : 0;

      // Bulb emissive: hot when lit, otherwise LOW so the lens reads as reflective
      // glass rather than as a switched-off lamp with a grey blob in it.
      bulbMat.emissiveIntensity = beamLive ? 3.0 : 0.15;

      // Tail lights: brightest under braking, warm glow on sidelights, near-dark off.
      redMat.emissiveIntensity = state.braking ? 2.5
        : state.sidelightsOn ? 1.2
        : 0.15;

      // Reverse lamps: white when actually rolling backwards.
      reverseMat.emissiveIntensity = state.reversing ? 2.0 : 0.03;

      // Rotor glow under sustained heavy braking. Accumulates and decays, so a stab
      // of the brakes does nothing but a long descent on the escarpment (task 14)
      // heats them up. Asymmetric rates: heats slowly, cools faster.
      const heatTarget = state.braking ? 1 : 0;
      state.rotorHeat += (heatTarget - state.rotorHeat) * Math.min(1, dt * (state.braking ? 0.35 : 0.8));
      rotorMat.emissive.setHex(0xff3300);
      rotorMat.emissiveIntensity = state.rotorHeat * 1.6;
    },
  };

  // Sort into a known order: FL, FR, RL, RR. Forward is -Z, so front is z<0;
  // left is x<0. Also EXPORT the measured offsets (task 29) so the suspension
  // code uses the model's real track and wheelbase rather than hardcoded
  // guesses. After sorting: [0]=FL, [1]=FR, [2]=RL, [3]=RR.
  //
  // Bucket by front/rear on the SIGN of z first, then order each pair by x.
  // Sorting by raw z difference (with x only as a tiebreak) looked right on
  // paper but broke in practice: the model's left/right wheels are not
  // bit-exact on z (real mesh asymmetry, ~1mm), so that tiny leftover
  // difference wins over x and silently swaps RL/RR. Caught by comparing
  // wheelOffsets against the model in-browser — see task 29 Part E.
  wheels = [
    ...wheels.filter((wh) => wh.position.z < 0).sort((a, b) => a.position.x - b.position.x),
    ...wheels.filter((wh) => wh.position.z >= 0).sort((a, b) => a.position.x - b.position.x),
  ];
  const wheelOffsets = wheels.map((wheelPivot) => ({ x: wheelPivot.position.x, z: wheelPivot.position.z }));

  // Swap: drop the placeholder boxes, keep the same car group (and its physics state).
  for (const child of [...car.children]) {
    car.remove(child);
  }
  car.add(carModel);
  car.userData.wheels = wheels;
  // Nose faces -Z in carModel space, so front wheels are the negative-z pair.
  car.userData.frontWheels = wheels.filter((w) => w.position.z < 0);
  car.userData.rearWheels = wheels.filter((w) => w.position.z >= 0);
  car.userData.wheelOffsets = wheelOffsets;
  // The placeholder's wheel array/offsets no longer apply — clear the
  // suspension smoothing state and recorded rest heights so task 29's
  // per-wheel contact code re-initialises against the real model instead of
  // easing in from stale placeholder numbers (which would visibly jolt).
  car.userData.susp = null;
  car.userData.wheelRestY = null;
}
