import { getRoadNetwork } from './roads.js';
import {
  RIVER_CENTERLINE,
  riverHalfWidth,
  BRIDGES,
  START_X,
  START_Z,
} from './terrain.js';

/**
 * Full-screen north-up map of the whole world.
 *
 * Same baked network as the 3D scene and the minimap (src/roads.data.json), but
 * drawn to scale over the entire bounds with every road labelled by its number
 * (see assignRoadRefs() in scripts/bake-roads.mjs), a 200m coordinate grid, the
 * river, the bridges, the sky-links and the spawn point. Click anywhere to pick
 * a coordinate off it; scroll to zoom, drag to pan.
 *
 * Projection is direct: world X → svg x, world Z → svg y, so screen-up is
 * world -Z (north) and no flipping is needed anywhere. The viewBox IS world
 * space; `view` below is the visible world rectangle, and its aspect ratio is
 * kept equal to the element's so `meet` never letterboxes — that keeps
 * screen ↔ world a single uniform scale (worldPerPx) rather than a matrix.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

const PAD = 140;             // world units of margin around the network bounds
const GRID = 200;            // coordinate grid spacing (world units)
const GRID_LABEL_EVERY = 2;  // label every Nth intersection
const MIN_VIEW_W = 80;       // tightest zoom (world units across)

const CLASS_COLOR = {
  arterial: '#ffb454',
  street: '#7fc7ff',
  lane: '#c9d1e0',
  ridge: '#a8dd94',
  quay: '#83d0bd',
};
const colorOf = (cls) => CLASS_COLOR[cls] || CLASS_COLOR.lane;

function el(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/** Positions to drop a road-number label at: every ~SPACING along the road. */
function labelPointsFor(points, spacing = 380) {
  const out = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  // Short roads still get exactly one label, at their midpoint.
  const step = total < spacing ? total / 2 : spacing;
  const first = total < spacing ? total / 2 : spacing / 2;

  let target = first;
  let walked = 0;
  for (let i = 1; i < points.length && target <= total; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const segLen = Math.hypot(bx - ax, bz - az);
    if (segLen < 1e-6) continue;
    while (target <= walked + segLen && target <= total) {
      const t = (target - walked) / segLen;
      out.push([ax + (bx - ax) * t, az + (bz - az) * t]);
      target += step;
    }
    walked += segLen;
  }
  return out;
}

const CSS = `
#fullmap {
  position: fixed; inset: 0; z-index: 50; display: none;
  background: rgba(8, 6, 14, 0.92);
  backdrop-filter: blur(6px);
  font-family: 'Segoe UI', system-ui, sans-serif;
  color: rgba(255,255,255,0.85);
  user-select: none;
}
#fullmap.open { display: flex; flex-direction: column; }
#fullmap .fm-bar {
  flex: 0 0 auto; display: flex; align-items: center; gap: 14px;
  padding: 10px 16px; border-bottom: 1px solid rgba(255,255,255,0.1);
}
#fullmap .fm-title { font-size: 13px; letter-spacing: 1.4px; text-transform: uppercase; opacity: 0.7; }
#fullmap .fm-pick {
  font-size: 12px; font-variant-numeric: tabular-nums;
  padding: 4px 9px; border-radius: 6px;
  background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.12);
}
#fullmap .fm-legend { display: flex; gap: 12px; margin-left: auto; font-size: 11px; opacity: 0.75; }
#fullmap .fm-legend i { display: inline-block; width: 14px; height: 3px; border-radius: 2px; margin-right: 5px; vertical-align: 2px; }
#fullmap button {
  padding: 5px 11px; cursor: pointer;
  font-family: inherit; font-size: 11px; letter-spacing: 0.6px;
  color: rgba(255,255,255,0.85);
  background: rgba(255,255,255,0.09);
  border: 1px solid rgba(255,255,255,0.16); border-radius: 6px;
}
#fullmap button:hover { background: rgba(255,255,255,0.18); }
#fullmap .fm-canvas { flex: 1 1 auto; min-height: 0; position: relative; cursor: crosshair; }
#fullmap .fm-canvas.panning { cursor: grabbing; }
#fullmap svg { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
#fullmap .fm-foot {
  flex: 0 0 auto; padding: 7px 16px; font-size: 11px; opacity: 0.45;
  border-top: 1px solid rgba(255,255,255,0.08);
}
`;

/**
 * @returns {{ open(): void, close(): void, toggle(): void, isOpen(): boolean,
 *             update(car: THREE.Object3D): void, dispose(): void }}
 */
export function createFullMap() {
  const net = getRoadNetwork();

  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'fullmap';
  root.innerHTML = `
    <div class="fm-bar">
      <span class="fm-title">World map</span>
      <span class="fm-pick" data-f="pick">click the map to pick a coordinate</span>
      <button type="button" data-a="copy">COPY</button>
      <span class="fm-legend">
        <span><i style="background:${CLASS_COLOR.arterial}"></i>A · arterial</span>
        <span><i style="background:${CLASS_COLOR.street}"></i>B · street</span>
        <span><i style="background:${CLASS_COLOR.lane}"></i>C · lane</span>
      </span>
      <button type="button" data-a="fit">FIT</button>
      <button type="button" data-a="close">CLOSE &nbsp;ESC</button>
    </div>
    <div class="fm-canvas"></div>
    <div class="fm-foot">scroll to zoom &middot; drag to pan &middot; click to pick a coordinate &middot; M or ESC to close</div>
  `;
  document.body.appendChild(root);

  const canvas = root.querySelector('.fm-canvas');
  const pickOut = root.querySelector('[data-f="pick"]');
  const copyBtn = root.querySelector('[data-a="copy"]');

  const svg = el('svg', { preserveAspectRatio: 'xMidYMid meet' });
  canvas.appendChild(svg);

  // ── Static world geometry, drawn once in world coordinates ─────────────────
  const b = net.bounds;
  const world = {
    minX: b.minX - PAD, maxX: b.maxX + PAD,
    minZ: b.minZ - PAD, maxZ: b.maxZ + PAD,
  };

  // Grid (behind everything).
  const gridG = el('g', { stroke: 'rgba(255,255,255,0.08)', fill: 'none' });
  svg.appendChild(gridG);
  const gridLabelG = el('g', {
    fill: 'rgba(255,255,255,0.3)', 'text-anchor': 'middle',
    style: 'font-family:ui-monospace,monospace',
  });
  svg.appendChild(gridLabelG);

  const g0x = Math.ceil(world.minX / GRID) * GRID;
  const g0z = Math.ceil(world.minZ / GRID) * GRID;
  for (let x = g0x; x <= world.maxX; x += GRID) {
    gridG.appendChild(el('line', {
      x1: x, y1: world.minZ, x2: x, y2: world.maxZ,
      stroke: x === 0 ? 'rgba(255,255,255,0.2)' : undefined,
    }));
  }
  for (let z = g0z; z <= world.maxZ; z += GRID) {
    gridG.appendChild(el('line', {
      x1: world.minX, y1: z, x2: world.maxX, y2: z,
      stroke: z === 0 ? 'rgba(255,255,255,0.2)' : undefined,
    }));
  }
  for (let x = g0x; x <= world.maxX; x += GRID * GRID_LABEL_EVERY) {
    for (let z = g0z; z <= world.maxZ; z += GRID * GRID_LABEL_EVERY) {
      const t = el('text', { x, y: z - 4 });
      t.textContent = `${x},${z}`;
      gridLabelG.appendChild(t);
    }
  }

  // River — a filled polygon between the two channel edges rather than one fat
  // stroke, because the channel now TAPERS (28m half-width in the west to 105m
  // in the east, see riverHalfWidth) and a stroke can only be one width. Walk
  // the centreline out to the left edge, then back along the right, and close.
  const waterG = el('g');
  svg.appendChild(waterG);
  {
    const left = [], right = [];
    for (let i = 0; i < RIVER_CENTERLINE.length; i++) {
      const [x, z] = RIVER_CENTERLINE[i];
      const prev = RIVER_CENTERLINE[i - 1] || RIVER_CENTERLINE[i];
      const next = RIVER_CENTERLINE[i + 1] || RIVER_CENTERLINE[i];
      let tx = next[0] - prev[0], tz = next[1] - prev[1];
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl; tz /= tl;
      // Half-width at the CENTRELINE station, so both edges of a given station
      // are symmetric about it (see the note in heightfield.js on why the
      // taper takes the query x).
      const hw = riverHalfWidth(x);
      left.push(`${x - tz * hw},${z + tx * hw}`);
      right.push(`${x + tz * hw},${z - tx * hw}`);
    }
    waterG.appendChild(el('polygon', {
      points: left.concat(right.reverse()).join(' '),
      fill: 'rgba(70, 118, 168, 0.55)',
      stroke: 'none',
    }));
  }

  // Roads, at their real widths (world units) so zooming shows true scale.
  const roadG = el('g', { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  svg.appendChild(roadG);
  for (const road of net.roads) {
    roadG.appendChild(el('polyline', {
      points: road.points.map(([x, z]) => `${x},${z}`).join(' '),
      stroke: colorOf(road.class),
      'stroke-width': road.width,
      opacity: 0.9,
    }));
  }

  // Road numbers — repeated along each road, kept upright and pixel-sized.
  const refG = el('g', {
    'text-anchor': 'middle', 'dominant-baseline': 'central',
    style: 'font-weight:700;paint-order:stroke;stroke:rgba(6,5,12,0.9);stroke-width:0.28em;stroke-linejoin:round',
  });
  svg.appendChild(refG);
  // Labelled "<index>·<ref>", e.g. "6·B1", because the two numberings are
  // different and both get used. `ref` (A1/B2/C14) is the in-world road number
  // the HUD shows and is assigned by class and spine length; the index is the
  // road's position in ROAD_SOURCE / roads.data.json, which is what the bake
  // report, the gradient checker and the validation output all name. Showing
  // only the ref meant a report saying "road 6 has a 49% gradient" couldn't be
  // located on the map. Note several roads share a ref — C1 is three separate
  // roads (1, 8 and 13) welded into one spine — so the index is the only
  // unambiguous identifier of the two.
  for (let i = 0; i < net.roads.length; i++) {
    const road = net.roads[i];
    for (const [x, z] of labelPointsFor(road.points)) {
      const t = el('text', { x, y: z, fill: colorOf(road.class) });
      t.textContent = road.ref ? `${road.id ?? i}·${road.ref}` : `${road.id ?? i}`;
      refG.appendChild(t);
    }
  }

  // Landmarks: bridges, sky-links, spawn. All pixel-sized, so they live in a
  // group whose contents are rescaled on every view change (see applyView).
  const markG = el('g');
  svg.appendChild(markG);

  /** @type {Array<{node: SVGGElement, x: number, z: number}>} */
  const pinned = [];
  const addPin = (x, z, build) => {
    const g = el('g');
    build(g);
    markG.appendChild(g);
    pinned.push({ node: g, x, z });
  };

  for (const br of BRIDGES) {
    addPin(br.x, br.z, (g) => {
      g.appendChild(el('rect', {
        x: -br.halfX, y: -3, width: br.halfX * 2, height: 6,
        fill: 'rgba(255,255,255,0.5)',
      }));
      const t = el('text', {
        x: br.halfX + 6, y: 0, fill: 'rgba(255,255,255,0.6)', 'font-size': 11,
        'dominant-baseline': 'central',
      });
      t.textContent = 'bridge';
      g.appendChild(t);
    });
  }

  for (const link of net.links) {
    addPin(link.x, link.z, (g) => {
      g.appendChild(el('circle', { r: 5, fill: '#ffe066', stroke: 'rgba(0,0,0,0.7)', 'stroke-width': 1.5 }));
      const t = el('text', {
        x: 0, y: -10, fill: '#ffe066', 'font-size': 12, 'text-anchor': 'middle',
        style: 'paint-order:stroke;stroke:rgba(6,5,12,0.9);stroke-width:3px',
      });
      t.textContent = link.label;
      g.appendChild(t);
    });
  }

  addPin(START_X, START_Z, (g) => {
    g.appendChild(el('circle', { r: 4, fill: 'none', stroke: 'rgba(255,255,255,0.7)', 'stroke-width': 1.5 }));
    const t = el('text', {
      x: 8, y: 0, fill: 'rgba(255,255,255,0.6)', 'font-size': 11, 'dominant-baseline': 'central',
    });
    t.textContent = 'start';
    g.appendChild(t);
  });

  // Picked coordinate + the car, both pixel-sized.
  const pickG = el('g', { style: 'display:none' });
  pickG.appendChild(el('circle', { r: 6, fill: 'none', stroke: '#ff5d73', 'stroke-width': 2 }));
  pickG.appendChild(el('line', { x1: -11, y1: 0, x2: 11, y2: 0, stroke: '#ff5d73', 'stroke-width': 1 }));
  pickG.appendChild(el('line', { x1: 0, y1: -11, x2: 0, y2: 11, stroke: '#ff5d73', 'stroke-width': 1 }));
  svg.appendChild(pickG);

  const carG = el('g');
  carG.appendChild(el('polygon', {
    points: '0,-9 6,8 0,4 -6,8',
    fill: '#ffffff', stroke: 'rgba(0,0,0,0.8)', 'stroke-width': 1.2,
  }));
  svg.appendChild(carG);

  // ── View (the visible world rectangle) ────────────────────────────────────
  const view = { x: world.minX, y: world.minZ, w: 1, h: 1 };
  let worldPerPx = 1;
  let carState = { x: START_X, z: START_Z, heading: 0 };
  let picked = null;

  function fit() {
    const r = canvas.getBoundingClientRect();
    const aspect = (r.width || 1) / (r.height || 1);
    const bw = world.maxX - world.minX;
    const bh = world.maxZ - world.minZ;
    let w = bw;
    let h = w / aspect;
    if (h < bh) { h = bh; w = h * aspect; }
    view.w = w;
    view.h = h;
    view.x = (world.minX + world.maxX) / 2 - w / 2;
    view.y = (world.minZ + world.maxZ) / 2 - h / 2;
    applyView();
  }

  function applyView() {
    const r = canvas.getBoundingClientRect();
    // Keep the viewBox aspect locked to the element's, so world→screen stays a
    // single uniform scale and screenToWorld is plain arithmetic.
    if (r.width && r.height) view.h = view.w * (r.height / r.width);
    worldPerPx = view.w / (r.width || 1);

    svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
    gridG.setAttribute('stroke-width', worldPerPx);
    gridLabelG.setAttribute('font-size', 9 * worldPerPx);
    // Grid labels are pure clutter once they'd overlap; hide them when zoomed
    // out far enough that 400m is under ~90px on screen.
    gridLabelG.style.display = GRID * GRID_LABEL_EVERY / worldPerPx > 90 ? '' : 'none';
    refG.setAttribute('font-size', 12 * worldPerPx);

    for (const p of pinned) {
      p.node.setAttribute('transform', `translate(${p.x},${p.z}) scale(${worldPerPx})`);
    }
    updateCarMarker();
    updatePickMarker();
  }

  function updateCarMarker() {
    // Screen-up is world -Z (north) and the triangle points up, so a car
    // heading h (forward = -sin h, -cos h) needs an SVG rotation of -h.
    const deg = (-(carState.heading ?? 0) * 180) / Math.PI;
    carG.setAttribute(
      'transform',
      `translate(${carState.x},${carState.z}) rotate(${deg.toFixed(1)}) scale(${worldPerPx})`,
    );
  }

  function updatePickMarker() {
    if (!picked) { pickG.style.display = 'none'; return; }
    pickG.style.display = '';
    pickG.setAttribute('transform', `translate(${picked.x},${picked.z}) scale(${worldPerPx})`);
  }

  const screenToWorld = (clientX, clientY) => {
    const r = canvas.getBoundingClientRect();
    return {
      x: view.x + (clientX - r.left) * worldPerPx,
      z: view.y + (clientY - r.top) * worldPerPx,
    };
  };

  // ── Interaction ───────────────────────────────────────────────────────────
  let drag = null;

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const before = screenToWorld(e.clientX, e.clientY);
    const bw = world.maxX - world.minX;
    const k = Math.exp(e.deltaY * 0.0015);
    view.w = Math.max(MIN_VIEW_W, Math.min(bw * 3, view.w * k));
    applyView(); // refreshes worldPerPx for the recentre below
    const r = canvas.getBoundingClientRect();
    view.x = before.x - (e.clientX - r.left) * worldPerPx;
    view.y = before.z - (e.clientY - r.top) * worldPerPx;
    applyView();
  }, { passive: false });

  canvas.addEventListener('pointerdown', (e) => {
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) > 3) {
      drag.moved = true;
      canvas.classList.add('panning');
    }
    if (!drag.moved) return;
    view.x = drag.ox - dx * worldPerPx;
    view.y = drag.oy - dy * worldPerPx;
    applyView();
  });

  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const wasDrag = drag.moved;
    drag = null;
    canvas.classList.remove('panning');
    if (wasDrag) return;
    // A click, not a pan → pick the coordinate under the cursor.
    picked = screenToWorld(e.clientX, e.clientY);
    updatePickMarker();
    showPick();
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  function showPick() {
    pickOut.textContent = `(${picked.x.toFixed(1)}, ${picked.z.toFixed(1)})`;
  }

  copyBtn.addEventListener('click', async () => {
    const text = picked
      ? `(${picked.x.toFixed(1)}, ${picked.z.toFixed(1)})`
      : `(${carState.x.toFixed(1)}, ${carState.z.toFixed(1)})`;
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = 'COPIED';
    } catch {
      console.log('[fullmap]', text);
      copyBtn.textContent = 'SEE CONSOLE';
    }
    setTimeout(() => { copyBtn.textContent = 'COPY'; }, 1200);
  });

  root.querySelector('[data-a="fit"]').addEventListener('click', fit);
  root.querySelector('[data-a="close"]').addEventListener('click', close);

  // ── Open / close ──────────────────────────────────────────────────────────
  let open_ = false;
  let fitted = false;

  function open() {
    if (open_) return;
    open_ = true;
    root.classList.add('open');
    // The canvas has no size until it's displayed, so the first fit has to wait
    // until now — and every later open just re-syncs the aspect ratio.
    if (!fitted) { fit(); fitted = true; } else applyView();
  }

  function close() {
    open_ = false;
    root.classList.remove('open');
  }

  function toggle() {
    if (open_) close(); else open();
  }

  const onKey = (e) => {
    if (e.repeat || e.target instanceof HTMLInputElement) return;
    if (e.code === 'KeyM') { e.preventDefault(); toggle(); }
    else if (e.code === 'Escape' && open_) close();
  };
  window.addEventListener('keydown', onKey);

  const onResize = () => { if (open_) applyView(); };
  window.addEventListener('resize', onResize);

  /** Move the car marker. Cheap, but only worth calling while the map is open. */
  function update(car) {
    carState = { x: car.position.x, z: car.position.z, heading: car.userData.heading ?? 0 };
    updateCarMarker();
  }

  function dispose() {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    root.remove();
    style.remove();
  }

  return { open, close, toggle, isOpen: () => open_, update, dispose };
}
