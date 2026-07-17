import * as THREE from 'three';
import { createGroundTexture } from './textures.js';

export function createGround() {
  const texture = createGroundTexture();
  const geometry = new THREE.PlaneGeometry(400, 400);
  const material = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.9,
    metalness: 0.0,
    color: 0x888888,
  });
  const ground = new THREE.Mesh(geometry, material);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.5;
  ground.receiveShadow = true;
  return ground;
}
