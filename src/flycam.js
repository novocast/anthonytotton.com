/**
 * Free-fly inspection camera ("noclip").
 *
 * Driving to every corner of the map to check how it looks is slow and
 * limited to a fixed chase-cam angle. Pressing Z detaches the camera
 * entirely: mouse-look (via Pointer Lock) + WASD fly you anywhere with no
 * collision or bounds, Shift boosts speed. The car freezes while flying
 * (main.js simply skips its update calls) and resumes exactly where it was
 * left the moment you toggle back.
 *
 * Follows the same self-contained module pattern as hud.js/fullmap.js: owns
 * its own listeners and state, exposes a small API, instantiated once from
 * main.js. _applyCamera() mirrors debug-teleport.js's override hook so both
 * can share the same slot in animate() right before composer.render().
 */
import * as THREE from 'three';

const FLY_SPEED = 15;      // m/s, base fly speed
const FLY_BOOST = 4;       // Shift multiplier (~60 m/s boosted)
const MOUSE_SENSITIVITY = 0.0025; // radians per pixel of pointer movement
const PITCH_LIMIT = Math.PI / 2 - 0.01; // avoid gimbal flip at the poles

export function createFlyCam({ camera, domElement }) {
  let active = false;
  const pos = new THREE.Vector3();
  let yaw = 0;
  let pitch = 0;

  const keys = { forward: false, back: false, left: false, right: false, boost: false };

  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const quat = new THREE.Quaternion();

  // --- Optional minimal on-screen indicator, fully self-contained ---
  const badge = document.createElement('div');
  badge.textContent = 'FLY CAM — Z to exit';
  badge.style.cssText = [
    'position:fixed', 'top:12px', 'left:50%', 'transform:translateX(-50%)',
    'padding:4px 12px', 'font:12px/1.4 system-ui,sans-serif', 'letter-spacing:0.05em',
    'color:#dff', 'background:rgba(10,20,25,0.6)', 'border:1px solid rgba(150,255,255,0.4)',
    'border-radius:4px', 'pointer-events:none', 'z-index:1000', 'display:none',
  ].join(';');
  document.body.appendChild(badge);

  function setActive(v) {
    active = v;
    badge.style.display = active ? 'block' : 'none';
  }

  function onKeyDown(e) {
    if (e.repeat || e.target instanceof HTMLInputElement) return;
    // Modifier guard: without it, Ctrl+Z/Ctrl+Shift+Z (the terrain editor's
    // undo/redo, task 37) also matches e.code === 'KeyZ' and silently drops
    // pointer lock out from under the editor mid-undo.
    if (e.code === 'KeyZ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!active) {
        domElement.requestPointerLock();
      } else {
        document.exitPointerLock();
      }
      return;
    }
    if (!active) return;
    switch (e.code) {
      case 'KeyW': keys.forward = true; break;
      case 'KeyS': keys.back = true; break;
      case 'KeyA': keys.left = true; break;
      case 'KeyD': keys.right = true; break;
      case 'ShiftLeft': case 'ShiftRight': keys.boost = true; break;
    }
  }

  function onKeyUp(e) {
    switch (e.code) {
      case 'KeyW': keys.forward = false; break;
      case 'KeyS': keys.back = false; break;
      case 'KeyA': keys.left = false; break;
      case 'KeyD': keys.right = false; break;
      case 'ShiftLeft': case 'ShiftRight': keys.boost = false; break;
    }
  }

  function onPointerLockChange() {
    if (document.pointerLockElement === domElement) {
      // Seed position/orientation from wherever the chase cam left the view,
      // so there's no visual snap on entry.
      pos.copy(camera.position);
      euler.setFromQuaternion(camera.quaternion, 'YXZ');
      yaw = euler.y;
      pitch = euler.x;
      setActive(true);
    } else {
      // Fires both when we call exitPointerLock() ourselves and when the
      // browser forces it (Escape, alt-tab) — either way, drop back to the
      // chase cam and clear held keys so nothing sticks.
      keys.forward = keys.back = keys.left = keys.right = keys.boost = false;
      setActive(false);
    }
  }

  function onMouseMove(e) {
    if (document.pointerLockElement !== domElement) return;
    yaw -= e.movementX * MOUSE_SENSITIVITY;
    pitch -= e.movementY * MOUSE_SENSITIVITY;
    pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch));
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  document.addEventListener('pointerlockchange', onPointerLockChange);
  document.addEventListener('mousemove', onMouseMove);

  function isActive() { return active; }

  function update(dt) {
    if (!active) return;
    dt = Math.min(dt, 0.1);

    quat.setFromEuler(euler.set(pitch, yaw, 0, 'YXZ'));
    forward.set(0, 0, -1).applyQuaternion(quat);
    right.set(1, 0, 0).applyQuaternion(quat);

    const speed = keys.boost ? FLY_SPEED * FLY_BOOST : FLY_SPEED;
    const moveF = (keys.forward ? 1 : 0) - (keys.back ? 1 : 0);
    const moveR = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    if (moveF) pos.addScaledVector(forward, moveF * speed * dt);
    if (moveR) pos.addScaledVector(right, moveR * speed * dt);
  }

  /** Called from animate() right before render, alongside debugTp._applyCamera. */
  function _applyCamera(cam) {
    if (!active) return false;
    cam.position.copy(pos);
    cam.quaternion.setFromEuler(euler.set(pitch, yaw, 0, 'YXZ'));
    return true;
  }

  function getPosition() { return pos; }

  function dispose() {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    document.removeEventListener('pointerlockchange', onPointerLockChange);
    document.removeEventListener('mousemove', onMouseMove);
    badge.remove();
  }

  return { isActive, update, _applyCamera, getPosition, dispose };
}
