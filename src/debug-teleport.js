/**
 * Dev-only teleport + free-camera console API.
 *
 * Driving from the spawn to the far side of the map to look at one bridge pier
 * is hopeless, so this exposes a tiny console API for jumping the car to named
 * landmarks and for detaching the camera to frame a thing side-on. Installed
 * ONLY under `import.meta.env.DEV` from main.js, so it never ships.
 *
 *   tp('bridge-deck')          jump to a landmark (see tp.list())
 *   tp(120, -60, 1.57)         jump to x, z with an optional heading (radians)
 *   tp.where()                 print where the car is now, and what's under it
 *   tp.cam(x, y, z, tx,ty,tz)  detach the camera: sit at (x,y,z) looking at the
 *                              target (defaults to the car) — for side-on shots
 *   tp.cam('bridge-side')      a named camera setup (see tp.camList())
 *   tp.chase()                 give the camera back to the chase rig
 *
 * Headings are the same convention as car.userData.heading: 0 faces -Z (north
 * toward the city), +PI/2 faces -X (west), -PI/2 faces +X (east), PI faces +Z.
 */
import * as THREE from 'three';
import {
  START_X,
  START_Z,
  BRIDGES,
  riverHalfWidth,
  groundHeight,
  terrainHeight,
  riverDistance,
  quayWeight,
  bridgeWeight,
  onCrossingCorridor,
} from './terrain.js';

const B0 = BRIDGES[0];
const B1 = BRIDGES[1];

// Landmarks worth inspecting, as [x, z, heading, note]. Kept in world coords
// derived from the same constants the world is built from, so they follow the
// height field if those change rather than going stale.
const PLACES = {
  'start':          [START_X, START_Z, -0.61, 'car spawn, on the plateau'],
  'start-north':    [START_X, START_Z - 45, 0, 'just past the brow crest, looking north'],
  'brow':           [20, 660, 0, 'the brow crest itself'],
  'plateau-south':  [START_X, START_Z + 120, 0, 'behind the spawn — is there road back here?'],
  'scarp-top':      [120, 620, 0, 'upper scarp face'],
  'scarp-mid':      [400, 480, 0, 'mid scarp, on the traverse'],
  'scarp-foot':     [40, 140, 0, 'where the descent meets the valley'],

  'bridge-deck':    [B0.x, B0.z, 0, 'on the main bridge deck, mid-span'],
  'bridge-ramp-s':  [B0.x, B0.z + B0.flatZ + B0.rampZ / 2, 0, 'south approach viaduct'],
  'bridge-ramp-n':  [B0.x, B0.z - (B0.flatZ + B0.rampZ / 2), 0, 'north approach viaduct'],
  'quay-under':     [B0.x + 70, B0.z + 66, -1.57, 'quayside beneath the bridge deck'],
  'quay-south':     [180, B0.z + 70, -1.57, 'south bank quayside, east of the bridge'],
  'quay-north':     [180, B0.z - 78, -1.57, 'north bank quayside'],
  'quay-west':      [-200, B0.z + 66, -1.57, 'south bank quayside, west of the bridge'],
  'river-mid':      [0, B0.z, 0, 'in the channel itself (expect the water clamp)'],

  'west-bridge':    [B1.x, B1.z, 0, 'the plain west crossing'],
  'town':           [0, -480, 0, 'town centre'],
  'town-north':     [0, -640, 0, 'north side of town'],
};

// Named camera setups for side-on/elevation shots, as
// [camX, camY, camZ, targetX, targetY, targetZ, note].
const CAMS = {
  'bridge-side':  [420, 40, B0.z, 0, 6, B0.z, 'main crossing side-on from the east'],
  'bridge-far':   [700, 90, B0.z + 120, 0, 10, B0.z, 'whole crossing incl. both viaducts'],
  'quay-side':    [140, -6, B0.z + 40, 0, -12, B0.z + 66, 'quay wall + terrace, low and side-on'],
  'gorge-side':   [500, 10, B0.z + 260, 0, -14, B0.z + 40, 'gorge cross-section looking west'],
  'scarp-side':   [1500, 260, 420, 200, 90, 460, 'the whole escarpment face from the east'],
  'start-look':   [START_X + 6, 0, START_Z + 12, 0, 0, -480, 'from the spawn toward the city'],
  'town-air':      [0, 320, -180, 0, 0, -520, 'town from the air'],
  'parcel-preview': [0, 2200, 0, 0, 0, 0, 'top-down field parcel land-use view'],
};

export function installDebugTeleport({ car, camera, environment }) {
  // Free-camera state. When active, animate() hands the camera over to us.
  const free = { active: false, pos: new THREE.Vector3(), target: new THREE.Vector3(), followCar: false };

  function fmt(n) { return Math.round(n * 10) / 10; }

  function describe(x, z) {
    const g = groundHeight(x, z);
    const t = terrainHeight(x, z);
    return {
      x: fmt(x), z: fmt(z),
      groundY: fmt(g),
      surfaceY: fmt(t),
      deckLift: fmt(t - g),
      riverDist: fmt(riverDistance(x, z)),
      quayWeight: Math.round(quayWeight(x, z) * 100) / 100,
      bridgeWeight: Math.round(bridgeWeight(x, z) * 100) / 100,
      inCorridor: onCrossingCorridor(x, z),
      overWater: riverDistance(x, z) < riverHalfWidth(x),
    };
  }

  function tp(a, b, heading) {
    let x, z, h = heading;
    if (typeof a === 'string') {
      const p = PLACES[a];
      if (!p) { console.warn(`[tp] unknown landmark "${a}". Try tp.list()`); return; }
      [x, z] = p;
      if (h === undefined) h = b !== undefined ? b : p[2];
    } else {
      x = a; z = b;
    }
    car.position.x = x;
    car.position.z = z;
    if (h !== undefined) car.userData.heading = h;
    car.userData.speed = 0;
    car.userData.lean = 0;
    // Let the two-layer resolver re-decide from scratch: if we land inside a
    // crossing corridor while "remembering" the deck we'd hover in mid-air.
    car.userData.onDeck = false;
    // animate() sets car.position.y from the height field next frame, but snap
    // it now so a screenshot taken immediately isn't of a falling car.
    car.position.y = terrainHeight(x, z) + 1;
    // Teleporting also invalidates the chase cam's lerp — jump it in behind.
    if (!free.active) {
      camera.position.set(x + Math.sin(car.userData.heading) * 7 + 3.5, car.position.y + 2.2,
                          z + Math.cos(car.userData.heading) * 7);
    }
    const info = describe(x, z);
    console.log(`[tp] -> ${typeof a === 'string' ? a : `(${fmt(x)}, ${fmt(z)})`}`, info);
    return info;
  }

  tp.list = () => {
    console.log('[tp] landmarks:');
    for (const [k, v] of Object.entries(PLACES)) console.log(`  ${k.padEnd(15)} (${v[0]}, ${v[1]})  ${v[3]}`);
    return Object.keys(PLACES);
  };

  tp.camList = () => {
    console.log('[tp] camera setups:');
    for (const [k, v] of Object.entries(CAMS)) console.log(`  ${k.padEnd(14)} ${v[6]}`);
    return Object.keys(CAMS);
  };

  tp.where = () => {
    const info = describe(car.position.x, car.position.z);
    console.log('[tp] car at', info, 'onDeck:', car.userData.onDeck, 'heading:', fmt(car.userData.heading ?? 0));
    return info;
  };

  tp.cam = (a, y, z, tx, ty, tz) => {
    if (typeof a === 'string') {
      const c = CAMS[a];
      if (!c) { console.warn(`[tp] unknown camera "${a}". Try tp.camList()`); return; }
      free.pos.set(c[0], c[1], c[2]);
      free.target.set(c[3], c[4], c[5]);
      // The y values in CAMS are relative to nothing in particular for the
      // ground-level ones, so lift any that would end up underground.
      const minY = groundHeight(c[0], c[2]) + 1.5;
      if (free.pos.y < minY) free.pos.y = minY;
      free.followCar = false;
    } else {
      free.pos.set(a, y, z);
      if (tx === undefined) { free.followCar = true; } else { free.target.set(tx, ty, tz); free.followCar = false; }
    }
    free.active = true;
    console.log('[tp] free camera at', free.pos.toArray().map(fmt), free.followCar ? '-> car' : '-> ' + free.target.toArray().map(fmt));
  };

  tp.chase = () => { free.active = false; console.log('[tp] camera returned to the chase rig'); };

  tp.parcels = () => {
    const visible = environment.toggleParcelPreview();
    console.log(`[tp] parcel preview ${visible ? 'on' : 'off'}; use tp.cam('parcel-preview') to frame it`);
    return visible;
  };

  /** Where does world (x,y,z) land on screen? NDC: x,y in [-1,1], 0,0 = centre. */
  tp.ndc = (x, y, z) => {
    const v = new THREE.Vector3(x, y, z).project(camera);
    const out = { ndcX: Math.round(v.x * 100) / 100, ndcY: Math.round(v.y * 100) / 100, behind: v.z > 1 };
    console.log('[tp] ndc', out);
    return out;
  };

  /**
   * Inverse of ndc(): the world point that appears at screen position
   * (ndcX, ndcY) at `dist` metres in front of the camera. Use it to place sky
   * furniture (the wordmark, link labels) by where you want it in FRAME rather
   * than by guessing world coordinates against a moving camera rig.
   */
  tp.place = (ndcX, ndcY, dist) => {
    const v = new THREE.Vector3(ndcX, ndcY, 0.5).unproject(camera);
    const dir = v.sub(camera.position).normalize();
    const p = camera.position.clone().addScaledVector(dir, dist);
    const out = [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, Math.round(p.z * 10) / 10];
    console.log(`[tp] place(${ndcX}, ${ndcY}, ${dist}m) -> world`, out);
    return out;
  };

  /** Called from animate() right before render: returns true if we own the camera. */
  tp._applyCamera = (cam) => {
    if (!free.active) return false;
    cam.position.copy(free.pos);
    cam.lookAt(free.followCar ? car.position : free.target);
    return true;
  };

  window.tp = tp;
  console.log('[tp] debug teleport ready — tp.list(), tp.camList(), tp.where()');
  return tp;
}
