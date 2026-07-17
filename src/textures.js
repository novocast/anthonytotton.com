import * as THREE from 'three';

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
    ctx.fillRect(125, y, 6, 54);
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
 * Tileable fractal value-noise texture — baked once and sampled by the sky
 * dome shader to shape a static, detailed cloud deck. Wraps seamlessly.
 */
export function createCloudNoiseTexture() {
  const SIZE = 256;
  const OCTAVES = [
    { cells: 4, amp: 0.5 },
    { cells: 8, amp: 0.25 },
    { cells: 16, amp: 0.14 },
    { cells: 32, amp: 0.08 },
    { cells: 64, amp: 0.03 },
  ];

  // One random lattice per octave; indices wrap so the result tiles.
  const lattices = OCTAVES.map(({ cells }) => {
    const l = new Float32Array(cells * cells);
    for (let i = 0; i < l.length; i++) l[i] = Math.random();
    return l;
  });

  const fade = (t) => t * t * (3 - 2 * t);
  const data = new Uint8Array(SIZE * SIZE * 4);

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let v = 0;
      let ampSum = 0;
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
        v += ((a + (b - a) * tx) + ((c + (d - c) * tx) - (a + (b - a) * tx)) * ty) * amp;
        ampSum += amp;
      }
      const byte = Math.max(0, Math.min(255, (v / ampSum) * 255)) | 0;
      const i = (y * SIZE + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = byte;
      data[i + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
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
export function createBuildingTexture(litWindows = false) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Base facade colour
  const baseR = 60 + Math.random() * 40 | 0;
  const baseG = 65 + Math.random() * 40 | 0;
  const baseB = 75 + Math.random() * 40 | 0;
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
  const cols = 4 + Math.floor(Math.random() * 3);
  const rows = 10 + Math.floor(Math.random() * 8);
  const cellW = 256 / cols;
  const cellH = 512 / rows;
  const winW = cellW * 0.5;
  const winH = cellH * 0.5;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * cellW + (cellW - winW) / 2;
      const y = r * cellH + (cellH - winH) / 2;

      if (litWindows && Math.random() > 0.35) {
        // Warm-lit window (golden hour glow)
        const bright = 180 + Math.random() * 75 | 0;
        ctx.fillStyle = `rgb(${bright}, ${bright * 0.65 | 0}, ${bright * 0.25 | 0})`;
      } else {
        // Dark window with slight reflection
        const dark = 15 + Math.random() * 40 | 0;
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

/**
 * Soft, wispy cloud sprite (white puff, transparent edges) for the sky layer.
 */
export function createCloudTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Build a lumpy cloud from several overlapping soft radial blobs.
  const blobs = 14;
  for (let i = 0; i < blobs; i++) {
    const cx = size * (0.25 + Math.random() * 0.5);
    const cy = size * (0.4 + Math.random() * 0.35);
    const r = size * (0.10 + Math.random() * 0.18);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, 'rgba(255,255,255,0.55)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.28)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * A cheap sky CubeTexture matching the daytime dome (blue zenith → warm haze),
 * used as an environment map so the river reflects a believable sky.
 */
export function createSkyEnvMap() {
  const S = 128;
  const faceCanvas = (paint) => {
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    paint(c.getContext('2d'));
    return c;
  };

  // Side faces: vertical gradient, blue up top to warm cream at the horizon.
  const side = () => faceCanvas((ctx) => {
    const g = ctx.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, '#3f79c4');
    g.addColorStop(0.5, '#8fb8e6');
    g.addColorStop(0.82, '#d8e2e0');
    g.addColorStop(1, '#f3e2c4');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
  });
  const top = () => faceCanvas((ctx) => { ctx.fillStyle = '#2f6fc4'; ctx.fillRect(0, 0, S, S); });
  const bottom = () => faceCanvas((ctx) => { ctx.fillStyle = '#8a97a0'; ctx.fillRect(0, 0, S, S); });

  const tex = new THREE.CubeTexture([side(), side(), top(), bottom(), side(), side()]);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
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
