import * as THREE from 'three';
import { createCloudTexture, createSunTexture, createCloudNoiseTexture } from './textures.js';

/**
 * Sky: a big gradient dome + a warm sun glow + a drifting cloud layer.
 *
 * We've moved the time of day EARLIER — from deep golden-hour dusk to a bright
 * late-afternoon. The dome is a shader sphere (cheap, crease-free) grading from
 * a clear blue zenith down through a soft haze to a warm horizon, with a sun
 * glow baked toward SUN_POSITION. Soft billboard clouds drift slowly across.
 */

// Shared sun placement — the directional light in main.js points from here too,
// so the sky glow and the cast shadows agree. Sunset: the sun hangs low over
// the horizon, off to the right of the city as seen from the start ridge.
export const SUN_POSITION = new THREE.Vector3(430, 130, -880);

// The dome's horizon band colour, shared with scene fog (main.js) so distant
// terrain fades into the same colour as the sky behind it instead of a duller
// wash seaming the skyline.
export const HORIZON_FOG_COLOR = new THREE.Color(0xff9a4a);

function skyDome() {
  const uniforms = {
    topColor:    { value: new THREE.Color(0x27314e) }, // dusky slate zenith
    midColor:    { value: new THREE.Color(0x6b5a6e) }, // warm mauve mid sky
    horizonColor:{ value: HORIZON_FOG_COLOR.clone() }, // burning orange horizon
    sunDir:      { value: SUN_POSITION.clone().normalize() },
    sunColor:    { value: new THREE.Color(0xffc890) },
    cloudTex:    { value: createCloudNoiseTexture() },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      varying vec3 vDir;
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      uniform vec3 sunDir;
      uniform vec3 sunColor;
      uniform sampler2D cloudTex;
      void main() {
        vec3 dir = normalize(vDir);
        float h = clamp(dir.y, 0.0, 1.0);
        // Two-stage vertical gradient: horizon -> mid -> top.
        vec3 col = mix(horizonColor, midColor, smoothstep(0.0, 0.28, h));
        col = mix(col, topColor, smoothstep(0.28, 0.9, h));

        float d = max(dot(dir, normalize(sunDir)), 0.0);

        // ── Static cloud deck ─────────────────────────────────────────────
        // Two lookups into a small baked tileable-noise texture, projected on
        // a high plane so the deck compresses toward the horizon like a real
        // sky. Detail costs nothing per frame beyond these samples.
        float cover = 0.0;
        if (dir.y > 0.015) {
          vec2 p = dir.xz / (dir.y + 0.18);
          float n = texture2D(cloudTex, p * 0.05  + vec2(0.13, 0.37)).r * 0.65
                  + texture2D(cloudTex, p * 0.17 + vec2(0.71, 0.23)).r * 0.35;
          // Heavier, more broken deck overhead; opens up near the horizon so
          // the sunset itself stays clear and burning.
          float thresh = mix(0.66, 0.50, smoothstep(0.05, 0.45, dir.y));
          cover = smoothstep(thresh, thresh + 0.20, n);
          float body = smoothstep(thresh, thresh + 0.34, n); // 1 = deep inside
          // Bright ragged edges around dark slate bellies...
          vec3 cloudCol = mix(vec3(0.46, 0.33, 0.34), vec3(0.19, 0.15, 0.21), body);
          // ...set on fire toward the sun.
          cloudCol += sunColor * pow(d, 3.0) * (1.0 - body) * 0.6;
          cover *= smoothstep(0.015, 0.08, dir.y); // dissolve right at horizon
          col = mix(col, cloudCol, cover * 0.92);
        }

        // Warm glow around the sun, dimmed where cloud covers it.
        col += sunColor * pow(d, 8.0) * 0.40 * (1.0 - cover * 0.6);    // halo
        // Lift the whole sky near the horizon on the sun's side.
        col += sunColor * pow(d, 3.0) * 0.18 * (1.0 - h);

        // This shader writes straight to gl_FragColor and never runs through
        // the renderer's tonemapping (that only applies to materials whose
        // fragment shader includes <tonemapping_fragment>), so left alone the
        // halo/horizon terms above push huge swaths of raw color past 1.0 and
        // bloom picks up the whole sky. Compress the base sky first, then add
        // the sun disc on top so only that tight highlight can spike hot
        // enough to bloom.
        col = col / (col + vec3(1.0));
        col += sunColor * pow(d, 260.0) * 1.2 * (1.0 - cover);         // core

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const geo = new THREE.SphereGeometry(2400, 32, 20);
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  return mesh;
}

function cloudLayer(scene) {
  const tex = createCloudTexture();
  // The dome's baked deck now carries the drama; sprites just add drift/parallax.
  const clouds = [];
  const COUNT = 20;
  const SPREAD = 1700;     // horizontal half-extent clouds roam over
  const BASE_Z = -420;     // biased toward the town
  // Sunset palette: mostly brooding slate, some warm-lit, a few burning bright.
  const TINTS = [0x554a58, 0x6b5560, 0x6b5560, 0x8a6258, 0xc58a63, 0xf0a068];
  const sunDir = SUN_POSITION.clone().normalize();
  for (let i = 0; i < COUNT; i++) {
    const x = (Math.random() - 0.5) * 2 * SPREAD;
    const y = 220 + Math.random() * 260;
    const z = BASE_Z + (Math.random() - 0.5) * 2 * SPREAD;
    // Clouds near the sun catch fire; the rest stay dark and heavy.
    const toward = new THREE.Vector3(x, y, z).normalize().dot(sunDir);
    const tintPool = toward > 0.55 ? TINTS.slice(3) : TINTS.slice(0, 4);
    const mat = new THREE.SpriteMaterial({
      map: tex,
      color: tintPool[Math.floor(Math.random() * tintPool.length)],
      transparent: true,
      opacity: 0.78 + Math.random() * 0.22,
      depthWrite: false,
      fog: false,
    });
    const s = new THREE.Sprite(mat);
    const scale = 240 + Math.random() * 340;
    s.scale.set(scale, scale * (0.42 + Math.random() * 0.18), 1);
    s.position.set(x, y, z);
    s.renderOrder = -1;
    scene.add(s);
    clouds.push({ sprite: s, speed: 4 + Math.random() * 6, spread: SPREAD });
  }
  return clouds;
}

/**
 * Build the whole sky (dome + sun flare + clouds) and add it to the scene.
 * @returns {{ update(dt: number, camera: THREE.Camera): void }}
 */
export function createSky(scene) {
  const dome = skyDome();
  scene.add(dome);

  // Sun flare sprite sitting in the sky toward SUN_POSITION.
  const sunTex = createSunTexture();
  const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: sunTex,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
    fog: false,
  }));
  sunSprite.scale.set(320, 320, 1);
  sunSprite.position.copy(SUN_POSITION.clone().normalize().multiplyScalar(2000));
  scene.add(sunSprite);

  const clouds = cloudLayer(scene);

  return {
    update(dt, camera) {
      // Keep the dome + sun centred on the camera so they never clip.
      if (camera) {
        dome.position.copy(camera.position);
        sunSprite.position.copy(camera.position).add(
          SUN_POSITION.clone().normalize().multiplyScalar(2000),
        );
      }
      // Drift clouds, wrapping them back to the far side when they sail off.
      for (const c of clouds) {
        c.sprite.position.x += c.speed * dt;
        if (c.sprite.position.x > c.spread) c.sprite.position.x -= 2 * c.spread;
      }
    },
  };
}

// Back-compat shims (main.js now uses createSky instead).
export function createSkybox(scene) { return createSky(scene); }
export function createSun() { /* folded into createSky */ }
