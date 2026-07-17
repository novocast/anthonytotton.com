import * as THREE from 'three';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { TextGeometry } from 'three/addons/geometries/TextGeometry.js';

const fontCache = new Map();
const fontLoader = new FontLoader();

/**
 * Load a typeface font (cached per URL). Defaults to the regular UI font;
 * pass another path for display text — e.g. the heavy title font.
 * Font files live in public/fonts/.
 */
export function loadFont(url = '/fonts/helvetiker_regular.typeface.json') {
  if (!fontCache.has(url)) {
    fontCache.set(url, new Promise((resolve, reject) => {
      fontLoader.load(url, resolve, undefined, reject);
    }));
  }
  return fontCache.get(url);
}

/**
 * Create a 3D text mesh.
 * @param {object} options
 * @param {string}  options.text       The text string
 * @param {number}  [options.size=1]   Font size
 * @param {number}  [options.height=0.3] Extrusion depth
 * @param {number}  [options.color=0xffffff]
 * @param {number}  [options.emissive=0x000000]
 * @param {number}  [options.emissiveIntensity=0]
 * @param {number}  [options.roughness=0.4]
 * @param {number}  [options.metalness=0.6]
 * @param {THREE.Font} font            Loaded font
 */
export function createTextMesh(options, font) {
  const {
    text,
    size = 1,
    height = 0.3,
    color = 0xffffff,
    emissive = 0x000000,
    emissiveIntensity = 0,
    roughness = 0.4,
    metalness = 0.6,
  } = options;

  // Bevel scales with the glyph size: on big display text it fattens every
  // stroke noticeably (poor man's extra-bold), on small link text it's subtle.
  const geometry = new TextGeometry(text, {
    font,
    size,
    height,
    curveSegments: 8,
    bevelEnabled: true,
    bevelThickness: size * 0.03,
    bevelSize: size * 0.025,
    bevelOffset: 0,
    bevelSegments: 4,
  });
  geometry.computeBoundingBox();

  const material = new THREE.MeshStandardMaterial({
    color,
    emissive,
    emissiveIntensity,
    roughness,
    metalness,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;

  // Center the geometry
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (box) {
    const cx = (box.max.x - box.min.x) / 2;
    const cy = (box.max.y - box.min.y) / 2;
    const cz = (box.max.z - box.min.z) / 2;
    mesh.position.set(-box.min.x - cx, -box.min.y - cy, -box.min.z - cz);
  }

  return mesh;
}

/**
 * Create a glowing halo ring behind a text mesh.
 */
export function createHaloRing(color = 0x4488ff, radius = 1.5) {
  const ringGeo = new THREE.RingGeometry(radius * 0.7, radius * 1.1, 48);
  const ringMat = new THREE.MeshBasicMaterial({
    color,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.15,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = -Math.PI / 2;
  return ring;
}
