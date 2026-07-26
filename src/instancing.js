import * as THREE from 'three';

/**
 * Shared scratch objects for composing InstancedMesh transforms. Module-level
 * so every scatter/batching site reuses the same allocation instead of one per
 * call — this runs thousands of times at load and must not churn garbage.
 */
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _target = new THREE.Vector3();

/** Set instance `i`'s transform: position + yaw (about Y) + non-uniform scale. */
export function composeAt(mesh, i, x, y, z, yaw, sx, sy, sz) {
  _quat.setFromAxisAngle(_yAxis, yaw);
  _mat4.compose(_pos.set(x, y, z), _quat, _scale.set(sx, sy, sz));
  mesh.setMatrixAt(i, _mat4);
}

/**
 * Set instance `i`'s transform: position, oriented to face a target point
 * (matching Object3D.lookAt's convention for a non-camera/light object), plus
 * scale. Used for pieces like a lamp arm whose orientation is derived rather
 * than an authored yaw.
 */
export function composeAtLookAt(mesh, i, x, y, z, targetX, targetY, targetZ, sx, sy, sz) {
  _pos.set(x, y, z);
  _mat4.lookAt(_target.set(targetX, targetY, targetZ), _pos, _yAxis);
  _quat.setFromRotationMatrix(_mat4);
  _mat4.compose(_pos, _quat, _scale.set(sx, sy, sz));
  mesh.setMatrixAt(i, _mat4);
}
