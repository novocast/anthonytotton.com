import * as THREE from 'three';
import {
  HORIZON_WARM,
  HORIZON_COOL,
  MID_WARM,
  MID_COOL,
  TOP_COLOR,
  SUN_DIR_XZ,
} from './skybox.js';

/**
 * Generate a procedural grass/asphalt ground texture using canvas.
 */
export function createGroundTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');

  // Base colour — warm asphalt grey
  ctx.fillStyle = '#3a3a3a';
  ctx.fillRect(0, 0, 1024, 1024);

  // Add a subtle grid pattern (road-like)
  ctx.strokeStyle = 'rgba(255,255,255,0.03)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 1024; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 1024);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(1024, i);
    ctx.stroke();
  }

  // Add some noise speckles
  for (let i = 0; i < 8000; i++) {
    const x = Math.random() * 1024;
    const y = Math.random() * 1024;
    const brightness = 40 + Math.random() * 30;
    ctx.fillStyle = `rgb(${brightness},${brightness},${brightness})`;
    ctx.fillRect(x, y, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }

  // Add some random dashed lane markings
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 8; i++) {
    const x = 64 + i * 128 + Math.random() * 32;
    const y = Math.random() * 1024;
    ctx.setLineDash([20, 30]);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 1024);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(20, 20);
  texture.anisotropy = 4;
  return texture;
}

/**
 * Generate a simple gradient skybox (6 faces) — GOLDEN HOUR.
 * Warm oranges, pinks, and purples for a beautiful sunset sky.
 */
export function createSkyboxTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Golden hour gradient: deep purple → magenta → orange → gold
  const gradient = ctx.createLinearGradient(0, 0, 0, 512);
  gradient.addColorStop(0, '#0d0828');
  gradient.addColorStop(0.2, '#2a1040');
  gradient.addColorStop(0.4, '#6a1a4a');
  gradient.addColorStop(0.6, '#c84830');
  gradient.addColorStop(0.78, '#e88840');
  gradient.addColorStop(0.9, '#f0a850');
  gradient.addColorStop(1, '#f0b860');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle stars in the darkest part (top 30%)
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  for (let i = 0; i < 120; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 160;
    const r = 0.5 + Math.random() * 1.2;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  return texture;
}

/**
 * Generate the 6 skybox textures — golden hour edition.
 * Returns an array [right, left, up, down, front, back].
 */
export function createSkyboxFaces() {
  const size = 512;
  const faces = [];

  for (let face = 0; face < 6; face++) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    // Golden hour gradient: deep purple-black at zenith, gold at horizon
    const gradient = ctx.createLinearGradient(0, 0, 0, size);
    gradient.addColorStop(0, '#0d0828');
    gradient.addColorStop(0.15, '#1a0d38');
    gradient.addColorStop(0.3, '#3a1850');
    gradient.addColorStop(0.45, '#7a2848');
    gradient.addColorStop(0.6, '#c85030');
    gradient.addColorStop(0.75, '#e88840');
    gradient.addColorStop(0.88, '#f0a850');
    gradient.addColorStop(1, '#f0b860');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);

    // Tiny stars in upper region
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    for (let i = 0; i < 80; i++) {
      const x = Math.random() * size;
      const y = Math.random() * (size * 0.25);
      const r = 0.4 + Math.random() * 1.0;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Golden-hour clouds — warm, lit from below
    for (let i = 0; i < 8; i++) {
      const cx = Math.random() * size;
      const cy = size * (0.6 + Math.random() * 0.3);
      const rx = 30 + Math.random() * 90;
      const ry = 8 + Math.random() * 20;
      const alpha = 0.04 + Math.random() * 0.08;
      ctx.fillStyle = `rgba(240, 180, 100, ${alpha})`;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      // Brighter bottom-lit glow
      const glowAlpha = 0.02 + Math.random() * 0.04;
      ctx.fillStyle = `rgba(255, 200, 120, ${glowAlpha})`;
      ctx.beginPath();
      ctx.ellipse(cx + 5, cy - ry * 0.3, rx * 0.7, ry * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    faces.push(new THREE.CanvasTexture(canvas));
  }

  return faces;
}

/**
 * Generate a golden-hour sun flare sprite texture — larger, warmer, softer.
 */
export function createSunTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  const gradient = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  gradient.addColorStop(0, 'rgba(255,220,180,1)');
  gradient.addColorStop(0.08, 'rgba(255,200,140,0.9)');
  gradient.addColorStop(0.25, 'rgba(255,160,80,0.5)');
  gradient.addColorStop(0.5, 'rgba(255,120,40,0.2)');
  gradient.addColorStop(0.7, 'rgba(255,80,20,0.08)');
  gradient.addColorStop(1, 'rgba(255,60,10,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 256, 256);

  // Soft lens-flare ring
  const ringGrad = ctx.createRadialGradient(128, 128, 50, 128, 128, 120);
  ringGrad.addColorStop(0, 'rgba(255,200,150,0)');
  ringGrad.addColorStop(0.5, 'rgba(255,180,100,0.08)');
  ringGrad.addColorStop(0.7, 'rgba(255,160,80,0.12)');
  ringGrad.addColorStop(0.85, 'rgba(255,140,60,0.05)');
  ringGrad.addColorStop(1, 'rgba(255,120,40,0)');
  ctx.fillStyle = ringGrad;
  ctx.fillRect(0, 0, 256, 256);

  return new THREE.CanvasTexture(canvas);
}

/**
 * Generate a road texture with lane markings (asphalt + centre dashes + edge lines).
 * Texture maps: U = road width, V = road length (repeats).
 */
export function createRoadTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 2048;
  const ctx = canvas.getContext('2d');

  // Asphalt base
  ctx.fillStyle = '#39373b';
  ctx.fillRect(0, 0, 512, 2048);

  // Low-frequency mottling: big soft patches of repair-work and sun-bleach so
  // long stretches don't read as one flat tone.
  for (let i = 0; i < 40; i++) {
    const light = Math.random() > 0.5;
    ctx.fillStyle = light
      ? `rgba(90,88,92,${0.05 + Math.random() * 0.1})`
      : `rgba(20,20,24,${0.05 + Math.random() * 0.1})`;
    ctx.beginPath();
    ctx.ellipse(
      Math.random() * 512, Math.random() * 2048,
      40 + Math.random() * 140, 80 + Math.random() * 300,
      0, 0, Math.PI * 2,
    );
    ctx.fill();
  }

  // Wheel-track polish: two subtly darker bands where tyres run in each lane.
  for (const u of [0.18, 0.40, 0.60, 0.82]) {
    const grad = ctx.createLinearGradient(u * 512 - 30, 0, u * 512 + 30, 0);
    grad.addColorStop(0, 'rgba(15,15,18,0)');
    grad.addColorStop(0.5, 'rgba(15,15,18,0.22)');
    grad.addColorStop(1, 'rgba(15,15,18,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(u * 512 - 30, 0, 60, 2048);
  }

  // Coarse aggregate: dense speckle, slightly warm-grey so the low sun catches it.
  for (let i = 0; i < 30000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 2048;
    const b = 40 + Math.random() * 55;
    const warm = Math.random() * 10 | 0;
    ctx.fillStyle = `rgb(${b + warm},${b + (warm >> 1)},${b})`;
    ctx.fillRect(x, y, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }

  // A few thin meandering cracks
  ctx.strokeStyle = 'rgba(12,12,14,0.5)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 7; i++) {
    let x = Math.random() * 512;
    let y = Math.random() * 2048;
    ctx.beginPath();
    ctx.moveTo(x, y);
    const steps = 5 + Math.random() * 8;
    for (let s = 0; s < steps; s++) {
      x += (Math.random() - 0.5) * 60;
      y += 20 + Math.random() * 50;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Edge lines — worn: broken into segments of varying alpha.
  for (const ex of [32, 480]) {
    for (let y = 0; y < 2048; y += 64) {
      ctx.fillStyle = `rgba(235,232,225,${0.35 + Math.random() * 0.35})`;
      ctx.fillRect(ex - 4, y, 8, 64);
    }
  }

  // Centre dashed line, similarly weathered
  for (let y = 0; y < 2048; y += 120) {
    ctx.fillStyle = `rgba(250,238,205,${0.4 + Math.random() * 0.25})`;
    ctx.fillRect(253, y, 6, 54);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1, 20);
  texture.anisotropy = 8;
  return texture;
}

/**
 * Grayscale relief map matching the road's aggregate scale — used as a bumpMap
 * so the low sunset sun rakes across the tarmac's texture. Kept separate from
 * the colour map so the paint lines stay flat (paint fills the surface).
 */
export function createRoadBumpTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 256, 1024);

  // Aggregate relief: bright = raised stones, dark = pits.
  for (let i = 0; i < 16000; i++) {
    const b = 128 + (Math.random() - 0.5) * 130 | 0;
    ctx.fillStyle = `rgb(${b},${b},${b})`;
    ctx.fillRect(Math.random() * 256, Math.random() * 1024, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }

  // Crack grooves cut visibly deeper.
  ctx.strokeStyle = 'rgba(30,30,30,0.8)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 5; i++) {
    let x = Math.random() * 256;
    let y = Math.random() * 1024;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let s = 0; s < 8; s++) {
      x += (Math.random() - 0.5) * 40;
      y += 15 + Math.random() * 35;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

/** Alpha-cut foliage strip for continuous field hedges. */
export function createHedgeTexture(autumn = false) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < 180; i++) {
    const x = Math.random() * canvas.width;
    const y = 18 + Math.random() * 88;
    const radius = 4 + Math.random() * 9;
    const green = autumn ? 62 + Math.random() * 34 : 72 + Math.random() * 48;
    ctx.fillStyle = `rgba(${green * 0.45 | 0},${green | 0},${autumn ? 28 : 32},0.85)`;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.repeat.set(1, 1);
  texture.anisotropy = 4;
  return texture;
}

/** Alpha mask for the repeating vertical bars of a town railing. */
export function createRailingTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  for (let x = 4; x < canvas.width; x += 12) ctx.fillRect(x, 0, 3, canvas.height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.repeat.set(1, 1);
  texture.anisotropy = 4;
  return texture;
}

/** Repeating colour and relief maps for the shallow corrugations on armco rails. */
export function createArmcoTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#858d8f';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let x = 0; x < canvas.width; x += 16) {
    ctx.fillStyle = x % 32 ? '#70797b' : '#a1a8a9';
    ctx.fillRect(x, 0, 7, canvas.height);
  }
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = canvas.width;
  bumpCanvas.height = canvas.height;
  const bumpCtx = bumpCanvas.getContext('2d');
  bumpCtx.fillStyle = '#888';
  bumpCtx.fillRect(0, 0, bumpCanvas.width, bumpCanvas.height);
  for (let x = 0; x < bumpCanvas.width; x += 16) {
    bumpCtx.fillStyle = x % 32 ? '#707070' : '#b0b0b0';
    bumpCtx.fillRect(x, 0, 7, bumpCanvas.height);
  }
  const map = new THREE.CanvasTexture(canvas);
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  map.wrapS = bumpMap.wrapS = THREE.RepeatWrapping;
  map.wrapT = bumpMap.wrapT = THREE.ClampToEdgeWrapping;
  map.repeat.set(1, 1);
  bumpMap.repeat.copy(map.repeat);
  map.anisotropy = bumpMap.anisotropy = 4;
  return { map, bumpMap };
}

/** Procedural pale blockwork and matching relief for dry-stone walls. */
export function createDryStoneTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#aaa69a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = 'rgba(45,42,36,0.55)';
  ctx.lineWidth = 4;
  for (let y = 10; y < canvas.height; y += 28) {
    const offset = (y / 28 | 0) % 2 ? -28 : 0;
    for (let x = offset; x < canvas.width; x += 56 + Math.random() * 20) {
      ctx.strokeRect(x, y, 48 + Math.random() * 18, 20 + Math.random() * 8);
    }
  }
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = canvas.width;
  bumpCanvas.height = canvas.height;
  const bumpCtx = bumpCanvas.getContext('2d');
  bumpCtx.fillStyle = '#888';
  bumpCtx.fillRect(0, 0, bumpCanvas.width, bumpCanvas.height);
  bumpCtx.drawImage(canvas, 0, 0);
  const map = new THREE.CanvasTexture(canvas);
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  map.wrapS = bumpMap.wrapS = THREE.RepeatWrapping;
  map.wrapT = bumpMap.wrapT = THREE.RepeatWrapping;
  map.repeat.set(0.12, 0.12);
  bumpMap.repeat.copy(map.repeat);
  return { map, bumpMap };
}

/**
 * Green grass / field texture for the countryside.
 */
export function createGrassTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Base green
  ctx.fillStyle = '#5a8a3a';
  ctx.fillRect(0, 0, 512, 512);

  // Grass blade noise
  for (let i = 0; i < 18000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const shade = 60 + Math.random() * 80 | 0;
    const r = 40 + Math.random() * 30 | 0;
    ctx.fillStyle = `rgb(${r}, ${shade}, ${30 + Math.random() * 30 | 0})`;
    ctx.fillRect(x, y, 1, 1 + Math.random() * 4);
  }

  // Lighter patches
  for (let i = 0; i < 25; i++) {
    const cx = Math.random() * 512;
    const cy = Math.random() * 512;
    const alpha = 0.04 + Math.random() * 0.1;
    ctx.fillStyle = `rgba(100, 180, 60, ${alpha})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 15 + Math.random() * 45, 12 + Math.random() * 35, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Darker spots
  for (let i = 0; i < 15; i++) {
    const cx = Math.random() * 512;
    const cy = Math.random() * 512;
    ctx.fillStyle = `rgba(30, 60, 20, ${0.03 + Math.random() * 0.06})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 10 + Math.random() * 30, 8 + Math.random() * 25, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(30, 30);
  texture.anisotropy = 4;
  return texture;
}

/**
 * Cloud noise atlas — FOUR noise fields packed into one RGBA texture.
 *
 * A texture fetch is the expensive part of the sky shader, so each fetch returns
 * four independent noise fields rather than one value duplicated across three
 * channels. The sky shader (src/skybox.js) and the cloud shadow term
 * (src/cloudshadow.js) both depend on this exact channel layout:
 *
 *   R = fBm      smooth blobs        — low scud deck
 *   G = billow   puffy cauliflower   — mid altocumulus deck (hero layer)
 *   B = ridged   streaky filaments   — high cirrus deck, and warp.x
 *   A = detail   high octaves only   — edge erosion, and warp.y
 *
 * DO NOT change this layout without updating both consumers.
 *
 * Tiles seamlessly: every octave's lattice index wraps at `cells`.
 */
export function createCloudNoiseTexture() {
  const SIZE = 512;                     // was 256 — the mid deck needs the detail
  const OCTAVES = [
    { cells: 4,  amp: 0.50 },
    { cells: 8,  amp: 0.25 },
    { cells: 16, amp: 0.14 },
    { cells: 32, amp: 0.08 },
    { cells: 64, amp: 0.03 },
  ];
  // Which octaves feed the A (detail) channel — the high-frequency ones only.
  const DETAIL_FROM = 2;

  // One random lattice per octave; indices wrap so the result tiles.
  const lattices = OCTAVES.map(({ cells }) => {
    const l = new Float32Array(cells * cells);
    for (let i = 0; i < l.length; i++) l[i] = Math.random();
    return l;
  });

  const fade = (t) => t * t * (3 - 2 * t);
  const data = new Uint8Array(SIZE * SIZE * 4);

  // Amplitude sums, so each field normalises to roughly 0..1.
  let ampAll = 0;
  let ampDetail = 0;
  OCTAVES.forEach((o, k) => {
    ampAll += o.amp;
    if (k >= DETAIL_FROM) ampDetail += o.amp;
  });

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let fbm = 0;
      let billow = 0;
      let ridged = 0;
      let detail = 0;

      for (let o = 0; o < OCTAVES.length; o++) {
        const { cells, amp } = OCTAVES[o];
        const lat = lattices[o];
        const fx = (x / SIZE) * cells;
        const fy = (y / SIZE) * cells;
        const x0 = Math.floor(fx) % cells;
        const y0 = Math.floor(fy) % cells;
        const x1 = (x0 + 1) % cells;
        const y1 = (y0 + 1) % cells;
        const tx = fade(fx - Math.floor(fx));
        const ty = fade(fy - Math.floor(fy));
        const a = lat[y0 * cells + x0];
        const b = lat[y0 * cells + x1];
        const c = lat[y1 * cells + x0];
        const d = lat[y1 * cells + x1];
        const top = a + (b - a) * tx;
        const bot = c + (d - c) * tx;
        const n = top + (bot - top) * ty;          // this octave, 0..1

        const signed = Math.abs(2 * n - 1);        // 0 at n=0.5, 1 at the extremes
        const r = 1 - signed;                      // inverse of signed, pre-square

        fbm    += n * amp;
        billow += signed * amp;
        ridged += r * r * amp;                      // squared: standard Musgrave
                                                      // ridged-multifractal form —
                                                      // breaks exact linear
                                                      // complementarity with billow
                                                      // and sharpens the filaments
        if (o >= DETAIL_FROM) detail += n * amp;
      }

      const enc = (v, sum) => Math.max(0, Math.min(255, (v / sum) * 255)) | 0;
      const i = (y * SIZE + x) * 4;
      data[i]     = enc(fbm,    ampAll);
      data[i + 1] = enc(billow, ampAll);
      data[i + 2] = enc(ridged, ampAll);
      data[i + 3] = enc(detail, ampDetail);
    }
  }

  const texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  // Mipmaps: the sky projects this texture through dir.xz/(dir.y + k), which
  // magnifies enormously near the horizon. Without mipmaps that shimmers as the
  // camera moves. The projection is also strongly anisotropic, so mipmaps alone
  // over-blur — the shader additionally fades the high-frequency contribution by
  // altitude (see task 25). Both mechanisms are needed.
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  // Raw noise data, NOT colour — must stay linear or the fields get gamma-warped.
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Flat tree silhouette card — trunk + blobby canopy on transparent background.
 * Used on crossed instanced quads for cheap mid-distance tree cover.
 */
export function createTreeCardTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  // Trunk
  ctx.fillStyle = '#3f2c1e';
  ctx.fillRect(58, 78, 12, 50);

  // Canopy: overlapping soft blobs in mixed greens, darker at the base.
  for (let i = 0; i < 22; i++) {
    const t = i / 22;
    const cx = 64 + (Math.random() - 0.5) * 62 * (1 - t * 0.5);
    const cy = 62 - t * 34 + (Math.random() - 0.5) * 16;
    const r = 14 + Math.random() * 16 * (1 - t * 0.4);
    const g = 70 + Math.random() * 55 + t * 25 | 0;
    ctx.fillStyle = `rgba(${g * 0.5 | 0},${g},${25 + Math.random() * 20 | 0},0.9)`;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return new THREE.CanvasTexture(canvas);
}

/**
 * Flat bush silhouette card — a wide, low mound of foliage blobs.
 */
export function createBushCardTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');

  for (let i = 0; i < 18; i++) {
    const cx = 12 + Math.random() * 104;
    const cy = 44 + Math.random() * 16;
    const r = 10 + Math.random() * 14;
    const g = 75 + Math.random() * 55 | 0;
    ctx.fillStyle = `rgba(${g * 0.45 | 0},${g},${22 + Math.random() * 20 | 0},0.92)`;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return new THREE.CanvasTexture(canvas);
}

/**
 * Alpha-cut grass tuft texture — a clump of tapering blades on a transparent
 * background. Used on crossed instanced quads for the near-field grass ring.
 */
export function createGrassBladeTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  for (let i = 0; i < 16; i++) {
    // Each blade: a skinny filled curve from the bottom, leaning outward.
    const baseX = 20 + Math.random() * 88;
    const lean = (baseX - 64) * (0.3 + Math.random() * 0.5) + (Math.random() - 0.5) * 30;
    const h = 60 + Math.random() * 62;
    const w = 3 + Math.random() * 4;

    const g = 95 + Math.random() * 70 | 0;
    const r = g * (0.45 + Math.random() * 0.25) | 0;
    const grad = ctx.createLinearGradient(0, 128, 0, 128 - h);
    grad.addColorStop(0, `rgb(${r * 0.5 | 0},${g * 0.5 | 0},18)`); // dark base
    grad.addColorStop(1, `rgb(${r},${g},${25 + Math.random() * 25 | 0})`);
    ctx.fillStyle = grad;

    ctx.beginPath();
    ctx.moveTo(baseX - w / 2, 128);
    ctx.quadraticCurveTo(baseX - w / 4 + lean / 2, 128 - h * 0.6, baseX + lean, 128 - h);
    ctx.quadraticCurveTo(baseX + w / 4 + lean / 2, 128 - h * 0.6, baseX + w / 2, 128);
    ctx.closePath();
    ctx.fill();
  }

  return new THREE.CanvasTexture(canvas);
}

/**
 * Building facade texture with a grid of windows (some lit for evening).
 * @param {boolean} litWindows  Whether to include warm-lit windows
 */
export function createBuildingTexture(litWindows = false, seed = 0) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Base facade colour
  let state = (0x9e3779b9 ^ seed) >>> 0;
  const random = () => {
    state = Math.imul(state ^ state >>> 16, 2246822519) >>> 0;
    state = Math.imul(state ^ state >>> 13, 3266489917) >>> 0;
    return ((state ^ state >>> 16) >>> 0) / 4294967296;
  };
  const baseR = 60 + random() * 40 | 0;
  const baseG = 65 + random() * 40 | 0;
  const baseB = 75 + random() * 40 | 0;
  ctx.fillStyle = `rgb(${baseR},${baseG},${baseB})`;
  ctx.fillRect(0, 0, 256, 512);

  // Horizontal floor-line divisions
  ctx.strokeStyle = `rgba(255,255,255,0.04)`;
  ctx.lineWidth = 1;
  for (let r = 0; r < 16; r++) {
    ctx.beginPath();
    ctx.moveTo(0, r * 32);
    ctx.lineTo(256, r * 32);
    ctx.stroke();
  }

  // Window grid
  const cols = 4 + Math.floor(random() * 3);
  const rows = 10 + Math.floor(random() * 8);
  const cellW = 256 / cols;
  const cellH = 512 / rows;
  const winW = cellW * 0.5;
  const winH = cellH * 0.5;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * cellW + (cellW - winW) / 2;
      const y = r * cellH + (cellH - winH) / 2;

      if (litWindows && random() > 0.35) {
        // Warm-lit window (golden hour glow)
        const bright = 180 + random() * 75 | 0;
        ctx.fillStyle = `rgb(${bright}, ${bright * 0.65 | 0}, ${bright * 0.25 | 0})`;
      } else {
        // Dark window with slight reflection
        const dark = 15 + random() * 40 | 0;
        ctx.fillStyle = `rgb(${dark}, ${dark}, ${dark + 10})`;
      }
      ctx.fillRect(x, y, winW, winH);

      // Window frame
      ctx.strokeStyle = `rgba(255,255,255,0.08)`;
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, winW, winH);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Deterministic curtain-wall panes: sky-to-ground gradient plus mullions. */
export function createGlassFacadeTexture(seed = 0) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, '#c4d7e2');
  gradient.addColorStop(0.45, '#587487');
  gradient.addColorStop(1, '#17232f');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const cols = 6;
  const rows = 16;
  const cellW = canvas.width / cols;
  const cellH = canvas.height / rows;
  let state = (0x85ebca6b ^ seed) >>> 0;
  const random = () => {
    state = Math.imul(state ^ state >>> 16, 2246822519) >>> 0;
    return ((state ^ state >>> 13) >>> 0) / 4294967296;
  };
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      ctx.fillStyle = `rgba(210,235,242,${0.08 + (0.82 + random() * 0.24) * 0.12})`;
      ctx.fillRect(col * cellW + 2, row * cellH + 2, cellW - 4, cellH - 4);
    }
  }
  ctx.strokeStyle = 'rgba(10,25,36,0.72)';
  ctx.lineWidth = 2;
  for (let col = 1; col < cols; col++) {
    ctx.beginPath(); ctx.moveTo(col * cellW, 0); ctx.lineTo(col * cellW, canvas.height); ctx.stroke();
  }
  for (let row = 1; row < rows; row++) {
    ctx.beginPath(); ctx.moveTo(0, row * cellH); ctx.lineTo(canvas.width, row * cellH); ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/** Matching pane roughness variation for the glass facade material. */
export function createGlassRoughnessTexture(seed = 0) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#505050';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let state = (0x165667b1 ^ seed) >>> 0;
  const random = () => {
    state = Math.imul(state ^ state >>> 16, 2246822519) >>> 0;
    return ((state ^ state >>> 13) >>> 0) / 4294967296;
  };
  const cellW = 256 / 6;
  const cellH = 512 / 16;
  for (let row = 0; row < 16; row++) {
    for (let col = 0; col < 6; col++) {
      const value = 18 + random() * 55 | 0;
      ctx.fillStyle = `rgb(${value},${value},${value})`;
      ctx.fillRect(col * cellW + 2, row * cellH + 2, cellW - 4, cellH - 4);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
}

/** Emissive window cells kept separate so facade colour remains physically lit. */
export function createLitWindowTexture(seed = 0, sparsity = 0.18) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let state = (0x27d4eb2f ^ seed) >>> 0;
  const random = () => {
    state = Math.imul(state ^ state >>> 15, 2246822519) >>> 0;
    return ((state ^ state >>> 13) >>> 0) / 4294967296;
  };
  const cellW = 256 / 6;
  const cellH = 512 / 16;
  for (let row = 0; row < 16; row++) {
    for (let col = 0; col < 6; col++) {
      if (random() > sparsity) continue;
      const cool = random() > 0.82;
      const intensity = 0.55 + random() * 0.45;
      ctx.fillStyle = cool
        ? `rgba(216,228,255,${intensity})`
        : `rgba(255,210,138,${intensity})`;
      ctx.fillRect(col * cellW + 3, row * cellH + 3, cellW - 6, cellH - 6);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Small deterministic 3x2 atlas used by the instanced street-level shader. */
export function createRoomAtlasTexture() {
  const cellW = 128;
  const cellH = 128;
  const canvas = document.createElement('canvas');
  canvas.width = cellW * 3;
  canvas.height = cellH * 2;
  const ctx = canvas.getContext('2d');
  const rooms = ['#684936', '#3c5265', '#725d3c', '#293139', '#594b65', '#4e5c4b'];
  rooms.forEach((base, index) => {
    const x = (index % 3) * cellW;
    const y = Math.floor(index / 3) * cellH;
    ctx.fillStyle = base;
    ctx.fillRect(x, y, cellW, cellH);
    ctx.fillStyle = 'rgba(255,212,142,0.65)';
    ctx.fillRect(x + 12, y + 12, cellW - 24, 18);
    ctx.fillStyle = 'rgba(20,24,28,0.75)';
    for (let shelf = 0; shelf < 3; shelf++) ctx.fillRect(x + 10, y + 48 + shelf * 19, cellW - 20, 7);
    ctx.fillStyle = 'rgba(244,195,118,0.5)';
    ctx.fillRect(x + 22, y + 94, 32, 20);
    ctx.fillRect(x + 70, y + 84, 36, 30);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * A cheap sky CubeTexture matching the SUNSET dome (dark zenith -> azimuth-
 * varying mid/horizon, in step with src/skybox.js), used as an environment
 * map so the river reflects the same golden-hour sky it sits beneath. Colours
 * are imported from skybox.js rather than duplicated so the two can't drift.
 */
export function createSkyEnvMap() {
  const S = 128;
  const faceCanvas = (paint) => {
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    paint(c.getContext('2d'));
    return c;
  };
  const hex = (c) => '#' + c.getHexString();

  // Side faces: vertical gradient echoing the dome, one per horizontal
  // direction so the cube reflects the same warm-toward-the-sun / cool-away
  // asymmetry the dome shader has — otherwise the river would catch an
  // azimuthally-flat sky while the dome overhead is clearly lopsided.
  const side = (dirX, dirZ) => faceCanvas((ctx) => {
    const az = (dirX * SUN_DIR_XZ.x + dirZ * SUN_DIR_XZ.y) * 0.5 + 0.5;
    const warmth = Math.pow(Math.max(az, 0), 0.65);
    const horizon = HORIZON_COOL.clone().lerp(HORIZON_WARM, warmth);
    const mid = MID_COOL.clone().lerp(MID_WARM, warmth);
    const g = ctx.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, hex(TOP_COLOR));
    g.addColorStop(0.5, hex(mid));
    g.addColorStop(1, hex(horizon));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
  });
  const top = () => faceCanvas((ctx) => { ctx.fillStyle = hex(TOP_COLOR); ctx.fillRect(0, 0, S, S); });
  const bottom = () => faceCanvas((ctx) => { ctx.fillStyle = '#241d2a'; ctx.fillRect(0, 0, S, S); });

  // CubeTexture face order: +X, -X, +Y, -Y, +Z, -Z.
  const tex = new THREE.CubeTexture([
    side(1, 0), side(-1, 0), top(), bottom(), side(0, 1), side(0, -1),
  ]);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Soft sun-glitter streak — a long, narrow warm smear bright down its centre
 * line and fading to nothing at both ends and edges. Laid flat on the river as
 * an additive plane, it fakes the low sun's reflection scattering off the
 * ripples (see the glitter plane in water.js). No per-frame shader cost.
 */
export function createSunGlitterTexture() {
  const W = 64, H = 512;      // narrow × long: U across the streak, V along it
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);

  const img = ctx.getImageData(0, 0, W, H);
  for (let y = 0; y < H; y++) {
    // Along the streak: bright in the middle, easing out at both tips.
    const v = y / (H - 1);
    const along = Math.pow(Math.sin(v * Math.PI), 0.7);
    for (let x = 0; x < W; x++) {
      // Across the streak: a tight hot core with soft shoulders.
      const u = (x / (W - 1)) * 2 - 1;           // -1..1
      const across = Math.exp(-u * u * 7.0);
      // Broken up along its length so it reads as scattered glints, not a bar.
      const sparkle = 0.75 + 0.25 * Math.sin(v * 90.0) * Math.sin(v * 37.0);
      const a = Math.max(0, Math.min(1, along * across * sparkle));
      const i = (y * W + x) * 4;
      img.data[i] = 255;                 // warm white core
      img.data[i + 1] = 210 + 40 * across | 0;
      img.data[i + 2] = 150;
      img.data[i + 3] = (a * 255) | 0;
    }
  }
  ctx.putImageData(img, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Tiny dark bird silhouette — a gull chevron drawn as two tapering strokes on a
 * transparent background. Read against the bright sky at distance it needs no
 * detail; the shape alone sells "bird". Used on the circling sprites in birds.js.
 */
export function createBirdTexture() {
  const S = 64;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');

  ctx.strokeStyle = '#000';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Two wings meeting at the body: a shallow "M" / gull chevron. Slight droop at
  // the tips so it reads as a soaring bird rather than a sharp arrow.
  const cx = S / 2;
  const cy = S * 0.42;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(6, cy + 8);              // left wingtip
  ctx.quadraticCurveTo(S * 0.28, cy - 9, cx, cy); // up to the body
  ctx.quadraticCurveTo(S * 0.72, cy - 9, S - 6, cy + 8); // and out to the right tip
  ctx.stroke();

  // A stubby body/head so the join isn't a bare point.
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 2);
  ctx.lineTo(cx, cy + 7);
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Tileable ripple normal map for the river surface (scrolled for animation).
 */
export function createWaterNormalTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);

  // Sum a few sine waves into a smooth height field, then encode its gradient
  // as an RGB normal map. Wrapped frequencies keep it seamlessly tileable.
  const H = (x, y) => {
    const u = (x / size) * Math.PI * 2;
    const v = (y / size) * Math.PI * 2;
    return (
      Math.sin(u * 3 + Math.cos(v * 2)) * 0.5 +
      Math.sin(v * 4 - Math.cos(u * 3)) * 0.3 +
      Math.sin((u + v) * 2) * 0.2
    );
  };

  const s = 1.3; // gradient strength
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hL = H((x - 1 + size) % size, y);
      const hR = H((x + 1) % size, y);
      const hD = H(x, (y - 1 + size) % size);
      const hU = H(x, (y + 1) % size);
      let nx = (hL - hR) * s;
      let ny = (hD - hU) * s;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      const idx = (y * size + x) * 4;
      img.data[idx] = (nx * 0.5 + 0.5) * 255;
      img.data[idx + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[idx + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/**
 * Warehouse brick facade with a row of arched loading-bay recesses — used on
 * the instanced quayside warehouse row (see buildWarehouseArches in
 * water.js). The "recess" is a shading illusion: the arch shapes are painted
 * darker in the colour map, and a matching grayscale bumpMap sinks them so
 * the low sun catches a real shadow line around each one. There is no literal
 * alpha cutout — these are solid instanced boxes with nothing behind the
 * facade to see through to.
 * @returns {{ map: THREE.CanvasTexture, bumpMap: THREE.CanvasTexture }}
 */
export function createWarehouseArchTexture() {
  const W = 256, H = 320;

  // Shared arch geometry (three bays across the facade, tall & round-headed —
  // the classic quayside loading-bay silhouette).
  const arches = [0, 1, 2].map((i) => ({
    cx: W * (0.2 + i * 0.3),
    topY: H * 0.4,
    botY: H * 0.94,
    w: W * 0.2,
  }));
  const drawArchPath = (ctx, a) => {
    const r = a.w / 2;
    ctx.beginPath();
    ctx.moveTo(a.cx - r, a.botY);
    ctx.lineTo(a.cx - r, a.topY + r);
    ctx.arc(a.cx, a.topY + r, r, Math.PI, 0);
    ctx.lineTo(a.cx + r, a.botY);
    ctx.closePath();
  };

  // Colour map: warm brick base, coursing lines, darkened arch recesses.
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = W; colorCanvas.height = H;
  {
    const ctx = colorCanvas.getContext('2d');
    ctx.fillStyle = '#8a5240';
    ctx.fillRect(0, 0, W, H);
    // Brick coursing: faint horizontal lines + a light/dark speckle for texture.
    ctx.strokeStyle = 'rgba(0,0,0,0.12)';
    ctx.lineWidth = 1;
    for (let y = 8; y < H; y += 9) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    for (let i = 0; i < 3000; i++) {
      const x = Math.random() * W, y = Math.random() * H;
      const shade = Math.random() < 0.5 ? 'rgba(0,0,0,0.08)' : 'rgba(255,220,190,0.06)';
      ctx.fillStyle = shade;
      ctx.fillRect(x, y, 2 + Math.random() * 3, 1 + Math.random() * 2);
    }
    // Arch recesses: dark, slightly warm — like looking into a shadowed bay.
    for (const a of arches) {
      drawArchPath(ctx, a);
      ctx.fillStyle = '#241512';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.4)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    // A soft eaves line along the top.
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.fillRect(0, 0, W, 6);
  }

  // Bump map: flat mid-grey field, arches sunk dark so the recess actually
  // reads as depth under raking light (same idiom as createRoadBumpTexture).
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = W; bumpCanvas.height = H;
  {
    const ctx = bumpCanvas.getContext('2d');
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, W, H);
    for (const a of arches) {
      drawArchPath(ctx, a);
      ctx.fillStyle = '#202020'; // recessed
      ctx.fill();
    }
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);

  return { map, bumpMap };
}

/**
 * Viaduct spandrel-wall texture (task 13): a masonry-coloured field with a
 * semicircular arch punched fully transparent and a lighter voussoir ring
 * left standing around its edge. Used on the alpha-cut plane that fills each
 * bay of the bridge approach viaducts — one texture, reused across every bay
 * of every viaduct via InstancedMesh, so the arch look costs nothing extra
 * per bay. Unlike createWarehouseArchTexture (a painted recess, still solid),
 * here the opening is REAL alpha=0 so the arch actually reads as open air
 * between the piers when seen from a low angle.
 */
export function createViaductArchTexture() {
  const W = 256, H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Masonry field: the same warm stone as the pier/parapet material (0x7d7568),
  // with faint coursing lines and a light/dark speckle so it doesn't read as a
  // flat colour up close.
  ctx.fillStyle = '#7d7568';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(0,0,0,0.12)';
  ctx.lineWidth = 1;
  for (let y = 6; y < H; y += 10) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  for (let i = 0; i < 2200; i++) {
    const x = Math.random() * W, y = Math.random() * H;
    ctx.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.08)' : 'rgba(255,240,220,0.06)';
    ctx.fillRect(x, y, 2 + Math.random() * 3, 1 + Math.random() * 2);
  }

  // Voussoir ring: a lighter stone arch shape drawn slightly LARGER than the
  // eventual opening, filled solid. The smaller opening is punched out of it
  // afterward, leaving this as a highlighted ring framing the hole — the same
  // two-radius trick as a real arch's ring of wedge-shaped stones.
  const cx = W / 2, springY = H * 0.55;
  const rOuter = W * 0.40, rInner = W * 0.32;
  const archPath = (r) => {
    ctx.beginPath();
    ctx.moveTo(cx - r, H);
    ctx.lineTo(cx - r, springY);
    ctx.arc(cx, springY, r, Math.PI, 0);
    ctx.lineTo(cx + r, H);
    ctx.closePath();
  };
  archPath(rOuter);
  ctx.fillStyle = '#a89a86';
  ctx.fill();

  // Punch the actual opening: destination-out clears alpha to 0 wherever this
  // smaller path is filled, leaving the ring (drawn at rOuter, just now) intact
  // around it.
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  archPath(rInner);
  ctx.fill();
  ctx.restore();

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

/**
 * Zebra-stripe crosswalk texture.
 */
export function createCrosswalkTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Road-coloured base
  ctx.fillStyle = '#3a3a3a';
  ctx.fillRect(0, 0, 256, 512);

  // White stripes (perpendicular to road direction)
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  const stripeW = 18;
  const gapW = 18;
  for (let i = 0; i < 512; i += stripeW + gapW) {
    ctx.fillRect(8, i, 240, stripeW);
  }

  // Worn look
  for (let i = 0; i < 1000; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 512;
    ctx.fillStyle = `rgba(0,0,0,${0.02 + Math.random() * 0.06})`;
    ctx.fillRect(x, y, 1 + Math.random() * 3, 1 + Math.random() * 2);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
