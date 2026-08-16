import * as THREE from 'three';
import { getGroundHeight } from './terrain-surface.js';

const MAX_MARKS = 512;
const MAX_SMOKE = 28;

function createSmokeTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, 'rgba(200, 200, 210, 0.55)');
  grad.addColorStop(0.6, 'rgba(180, 180, 190, 0.25)');
  grad.addColorStop(1, 'rgba(180, 180, 190, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

/**
 * Tire smoke + skid marks under hard braking.
 * Skid marks are a single InstancedMesh (oldest marks get recycled);
 * smoke is a small pool of sprites with per-sprite fade.
 */
export function createTireEffects(scene) {
  // --- skid marks ---
  const markGeo = new THREE.PlaneGeometry(0.26, 0.7);
  markGeo.rotateX(-Math.PI / 2);
  const markMat = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
  });
  const marks = new THREE.InstancedMesh(markGeo, markMat, MAX_MARKS);
  marks.frustumCulled = false;
  // Layer 1: excluded from GTAOPass's own depth/normal prepass (see main.js) — the
  // marks are semi-transparent decals, but that pass ignores alpha entirely and
  // was reading each one as an opaque box.
  marks.layers.set(1);
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < MAX_MARKS; i++) marks.setMatrixAt(i, hidden);
  marks.instanceMatrix.needsUpdate = true;
  scene.add(marks);
  let markCursor = 0;
  let markStack = 0; // tiny y offsets so overlapping marks don't z-fight
  const dummy = new THREE.Object3D();

  // --- smoke ---
  const smokeTex = createSmokeTexture();
  const smoke = [];
  for (let i = 0; i < MAX_SMOKE; i++) {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: smokeTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    }));
    sprite.visible = false;
    // Layer 1: excluded from GTAOPass's own depth/normal prepass (see main.js) —
    // same boxy-halo problem as the skid marks above.
    sprite.layers.set(1);
    scene.add(sprite);
    smoke.push({ sprite, life: 0, maxLife: 0, vel: new THREE.Vector3() });
  }
  let smokeCursor = 0;

  function spawnSmoke(pos, carSpeed) {
    const p = smoke[smokeCursor];
    smokeCursor = (smokeCursor + 1) % MAX_SMOKE;
    p.maxLife = 0.7 + Math.random() * 0.5;
    p.life = p.maxLife;
    p.sprite.position.copy(pos);
    p.sprite.position.x += (Math.random() - 0.5) * 0.25;
    p.sprite.position.z += (Math.random() - 0.5) * 0.25;
    p.sprite.scale.setScalar(0.5 + Math.random() * 0.3);
    p.sprite.visible = true;
    p.vel.set(
      (Math.random() - 0.5) * 0.8,
      0.8 + Math.random() * 0.7,
      (Math.random() - 0.5) * 0.8 + carSpeed * 0.06
    );
  }

  let markDistance = 0; // distance accumulator between mark stamps
  const wheelPos = new THREE.Vector3();

  return {
    scrape(pos) {
      for (let i = 0; i < 5; i++) spawnSmoke(pos, 0);
    },
    update(dt, car) {
      const speed = car.userData.speed ?? 0;
      const skidding = !!car.userData.skidding;
      const wheels = car.userData.wheels ?? [];

      if (skidding && wheels.length === 4) {
        // Stamp marks every ~0.45m of travel
        markDistance += Math.abs(speed) * dt;
        if (markDistance > 0.45) {
          markDistance = 0;
          markStack = (markStack + 1) % 20;
          for (const w of wheels) {
            w.getWorldPosition(wheelPos);
            const y = getGroundHeight(wheelPos.x, wheelPos.z) + 0.02 + markStack * 0.0004;
            dummy.position.set(wheelPos.x, y, wheelPos.z);
            dummy.rotation.set(0, car.userData.heading ?? 0, 0);
            dummy.updateMatrix();
            marks.setMatrixAt(markCursor, dummy.matrix);
            markCursor = (markCursor + 1) % MAX_MARKS;
          }
          marks.instanceMatrix.needsUpdate = true;
        }

        // Smoke pours off the rear wheels (indices 1 and 3: RL, RR)
        for (const i of [1, 3]) {
          if (wheels[i] && Math.random() < dt * 30) {
            wheels[i].getWorldPosition(wheelPos);
            wheelPos.y = getGroundHeight(wheelPos.x, wheelPos.z) + 0.15;
            spawnSmoke(wheelPos, speed);
          }
        }
      } else {
        markDistance = 0.45; // stamp immediately when a new skid starts
      }

      // Animate smoke
      for (const p of smoke) {
        if (p.life <= 0) continue;
        p.life -= dt;
        if (p.life <= 0) {
          p.sprite.visible = false;
          p.sprite.material.opacity = 0;
          continue;
        }
        const t = p.life / p.maxLife; // 1 -> 0
        p.sprite.position.addScaledVector(p.vel, dt);
        p.sprite.scale.addScalar(dt * 1.8);
        p.sprite.material.opacity = 0.45 * t;
      }
    },
  };
}
