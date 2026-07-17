import * as THREE from 'three';
import { getRoadNetwork } from './roads.js';

/**
 * Car-locked (heading-up) minimap overlay.
 *
 * The car stays pinned to the centre pointing UP; the world (the same baked
 * road network as the 3D scene) scrolls and rotates underneath it as you
 * drive. Sky-links are marked at their fixed anchors, and a guide line + live
 * distance readout point at the nearest one — clamped to the edge when it's
 * off-view — so a driver can always find the "in the sky" links.
 *
 * World → map: X → right, Z → down, then the whole thing is translated so the
 * car is at the centre and rotated so the car's heading points up.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const SIZE = 190;          // px, square
const PAD = 12;            // px margin inside the frame
const VIEW_RADIUS = 260;   // world units visible from centre to edge

const C = SIZE / 2;
const MAX_R = SIZE / 2 - PAD;        // visible radius in px
const SCALE = MAX_R / VIEW_RADIUS;   // world units → px

const hex = (n) => '#' + (n >>> 0).toString(16).padStart(6, '0').slice(-6);

function el(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/**
 * @param {Array<{mesh: THREE.Object3D, label: string, color: number}>} linkObjects
 * @returns {{ update(car: THREE.Object3D): void, dispose(): void }}
 */
export function createMinimap(linkObjects) {
  const net = getRoadNetwork();

  // ── Container ──────────────────────────────────────────────────────────────
  const container = document.createElement('div');
  container.id = 'minimap';
  Object.assign(container.style, {
    position: 'fixed',
    top: '18px',
    right: '18px',
    width: SIZE + 'px',
    padding: '8px',
    background: 'rgba(15, 10, 25, 0.55)',
    border: '1px solid rgba(255,255,255,0.14)',
    borderRadius: '10px',
    backdropFilter: 'blur(4px)',
    boxShadow: '0 4px 20px rgba(0,0,0,0.4)',
    fontFamily: "'Segoe UI', system-ui, sans-serif",
    userSelect: 'none',
    pointerEvents: 'none',
    zIndex: '10',
  });

  const svg = el('svg', { width: SIZE, height: SIZE, viewBox: `0 0 ${SIZE} ${SIZE}` });
  svg.style.display = 'block';
  container.appendChild(svg);

  // Backdrop + a clip so the scrolling world can't spill past the frame.
  const clipId = 'mm-clip';
  const defs = el('defs');
  const clip = el('clipPath', { id: clipId });
  clip.appendChild(el('rect', { x: 0, y: 0, width: SIZE, height: SIZE, rx: 6 }));
  defs.appendChild(clip);
  svg.appendChild(defs);
  svg.appendChild(el('rect', { x: 0, y: 0, width: SIZE, height: SIZE, rx: 6, fill: 'rgba(20,26,38,0.5)' }));

  // Everything that moves with the world lives inside this clipped layer.
  const clipped = el('g', { 'clip-path': `url(#${clipId})` });
  svg.appendChild(clipped);

  // Roads: drawn ONCE in world coordinates; the group transform does the work.
  const worldGroup = el('g');
  clipped.appendChild(worldGroup);
  for (const road of net.roads) {
    const pts = road.points.map(([x, z]) => `${x},${z}`).join(' ');
    worldGroup.appendChild(el('polyline', {
      points: pts,
      fill: 'none',
      stroke: 'rgba(200,208,224,0.85)',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      // Constant on-screen width (unaffected by the group's scale transform),
      // sized to reflect the real road width.
      'vector-effect': 'non-scaling-stroke',
      style: `stroke-width:${Math.max(2, road.width * SCALE).toFixed(1)}px`,
    }));
  }

  // Link markers + labels: kept upright (not rotated), repositioned per frame.
  const markers = linkObjects.map((link) => {
    const c = hex(link.color ?? 0xffffff);
    const dot = el('circle', { r: 4, fill: c, stroke: 'rgba(0,0,0,0.6)', 'stroke-width': 1 });
    const label = el('text', {
      fill: c, 'font-size': 8, 'text-anchor': 'middle',
      style: 'paint-order:stroke;stroke:rgba(0,0,0,0.7);stroke-width:2px',
    });
    label.textContent = link.label;
    clipped.appendChild(dot);
    clipped.appendChild(label);
    return { link, dot, label };
  });

  // ── Overlay (fixed, not clipped): guide line, car, compass ──────────────────
  const guide = el('line', {
    stroke: '#ffffff', 'stroke-width': 2, 'stroke-linecap': 'round', opacity: 0.85,
  });
  svg.appendChild(guide);

  // North needle — rotates so it always points to true (world -Z) north.
  const north = el('g');
  north.appendChild(el('line', { x1: C, y1: C, x2: C, y2: PAD + 2, stroke: 'rgba(255,90,90,0.8)', 'stroke-width': 1.5 }));
  const nLabel = el('text', { x: C, y: PAD, fill: 'rgba(255,120,120,0.9)', 'font-size': 9, 'text-anchor': 'middle' });
  nLabel.textContent = 'N';
  north.appendChild(nLabel);
  svg.appendChild(north);

  // Car — pinned at centre, always pointing up.
  const car = el('polygon', {
    points: `${C},${C - 7} ${C + 5},${C + 6} ${C},${C + 3} ${C - 5},${C + 6}`,
    fill: '#ffffff', stroke: 'rgba(0,0,0,0.8)', 'stroke-width': 1,
  });
  svg.appendChild(car);

  // ── Readout ──────────────────────────────────────────────────────────────────
  const readout = document.createElement('div');
  Object.assign(readout.style, {
    marginTop: '6px', fontSize: '11px', color: 'rgba(255,255,255,0.75)',
    textAlign: 'center', letterSpacing: '0.3px',
  });
  readout.textContent = 'Nearest link…';
  container.appendChild(readout);

  document.body.appendChild(container);

  // ── Per-frame update ─────────────────────────────────────────────────────────
  const forward = new THREE.Vector3();

  function update(carObj) {
    const cx = carObj.position.x;
    const cz = carObj.position.z;

    // Angle that turns the car's heading (world) into "up" on the map.
    forward.set(0, 0, -1).applyQuaternion(carObj.quaternion);
    const a = -Math.atan2(forward.x, -forward.z); // radians
    const aDeg = (a * 180) / Math.PI;
    const ca = Math.cos(a);
    const sa = Math.sin(a);

    // World point → view pixel (matches the SVG group transform below).
    const toView = (wx, wz) => {
      const dx = (wx - cx) * SCALE;
      const dz = (wz - cz) * SCALE;
      return [C + dx * ca - dz * sa, C + dx * sa + dz * ca];
    };

    // Scroll + rotate the road bed under the car (applied right-to-left).
    worldGroup.setAttribute(
      'transform',
      `translate(${C},${C}) rotate(${aDeg.toFixed(2)}) scale(${SCALE.toFixed(4)}) translate(${(-cx).toFixed(2)},${(-cz).toFixed(2)})`,
    );

    // North needle.
    north.setAttribute('transform', `rotate(${aDeg.toFixed(2)}, ${C}, ${C})`);

    // Link markers (upright), hidden when they scroll out of the frame.
    for (const m of markers) {
      const [vx, vy] = toView(m.link.mesh.position.x, m.link.mesh.position.z);
      const visible = Math.hypot(vx - C, vy - C) < MAX_R - 2;
      const disp = visible ? '' : 'none';
      m.dot.setAttribute('cx', vx.toFixed(1));
      m.dot.setAttribute('cy', vy.toFixed(1));
      m.dot.style.display = disp;
      m.label.setAttribute('x', vx.toFixed(1));
      m.label.setAttribute('y', (vy - 6).toFixed(1));
      m.label.style.display = disp;
    }

    // Guide to the nearest link (edge-clamped so direction always shows).
    let best = null;
    let bestD = Infinity;
    for (const link of linkObjects) {
      const dx = link.mesh.position.x - cx;
      const dz = link.mesh.position.z - cz;
      const d = Math.hypot(dx, dz);
      if (d < bestD) { bestD = d; best = link; }
    }
    if (best) {
      let [vx, vy] = toView(best.mesh.position.x, best.mesh.position.z);
      const r = Math.hypot(vx - C, vy - C);
      const limit = MAX_R - 6;
      if (r > limit) {
        vx = C + ((vx - C) / r) * limit;
        vy = C + ((vy - C) / r) * limit;
      }
      guide.setAttribute('x1', C);
      guide.setAttribute('y1', C);
      guide.setAttribute('x2', vx.toFixed(1));
      guide.setAttribute('y2', vy.toFixed(1));
      guide.setAttribute('stroke', hex(best.color ?? 0xffffff));
      readout.textContent = `▸ ${best.label}  ·  ${Math.round(bestD)} m`;
    }
  }

  function dispose() {
    container.remove();
  }

  return { update, dispose };
}
