/**
 * In-world terrain sculpt/smooth editor (task 37).
 *
 * Dev-only. Tree-shaken out of the production bundle because main.js only
 * ever reaches this module through a dynamic `import()` behind
 * `import.meta.env.DEV` — the same pattern debug-teleport.js uses.
 *
 * Design note on input: entering the editor takes over the camera via the
 * existing free-fly cam (src/flycam.js), which drives via Pointer Lock —
 * there is no free 2D cursor while it's active, mouse movement rotates the
 * view instead. So the brush "cursor" is not a screen-space pointer; it's a
 * crosshair fixed at the centre of the screen, and the brush hit-point is
 * wherever the camera is currently looking. That also means the tool
 * palette below is read-only telemetry, not clickable widgets — there's no
 * cursor to click it with. Every control is keyboard/wheel:
 *
 *   F2            enter/exit editor mode
 *   1 / 2 / 3 / 4 select terrain tool: Raise-Lower / Flatten / Smooth / Ramp
 *   5             select the surface paint brush (task 39)
 *   [ / ]         paint tool only: cycle the brush material
 *   LMB (hold)    apply the tool (Raise-Lower: raises; paint: brushes the
 *                 selected material)
 *   RMB (hold)    Raise-Lower: lowers instead of raising. Paint: brushes
 *                 `grass` instead — a quick "erase to default" gesture.
 *   wheel         brush radius (shared by every tool)
 *   shift+wheel   terrain tools: strength. Paint: flow (how fast repeated
 *                 passes reach full coverage).
 *   alt+wheel     paint tool only: hardness (this stroke's own edge falloff,
 *                 separate from the material's edgeHardness in the palette)
 *   Ctrl+S        save dirty tiles to disk (terrain and paint)
 *   Ctrl+Z        undo last stroke (of whichever tool is currently active)
 *   Ctrl+Shift+Z  redo
 *   P             toggle surface paint debug overlay (task 38 Part F)
 *   Z or Escape   exit (via the shared fly-cam pointer-lock toggle)
 */
import * as THREE from 'three';
import {
  getTerrainBounds,
  getTerrainHeight,
  getTerrainTileByIndex,
  getTerrainLevelInfo,
  dequantizeHeight,
  quantizeHeight,
} from './terrain-surface.js';
import {
  getSurfaceBounds,
  getSurfaceTileSize,
  getSurfaceTexels,
  getSurfaceCounts,
  getSurfaceTileByIndex,
  materialiseSurfaceTile,
  applySurfaceTexel,
  restoreSurfaceTexel,
} from './surface-tiles.js';
import { SURFACE_MATERIALS, BRUSHABLE_MATERIAL_INDICES, DEFAULT_MATERIAL_INDEX } from './surface-palette.js';

// ⚠️ Unverified — tuned by feel while writing this, not by using the tool in
// the browser. Task 37 Part B calls this out explicitly: screenshot before
// and after a stroke at these defaults and adjust before treating them as
// final, the same way documentation/tasks placeholder numbers usually need to.
// Radius range widened down to 2 m (from task 37's 5 m) so the paint brush's
// "a 2 m gravel path is a real thing to want" (Part A) is reachable — the
// two tools share one radius control/ring rather than each carrying its own.
const MIN_RADIUS = 2;
const MAX_RADIUS = 120;
const DEFAULT_RADIUS = 25;
const MIN_STRENGTH = 0.5;
const MAX_STRENGTH = 15;
const DEFAULT_STRENGTH = 4;
// ⚠️ Unverified — every paint-tool number below is a guess, same as task 37's
// own numbers above. Tune by painting and screenshotting, not by reading this.
const MIN_HARDNESS = 0;
const MAX_HARDNESS = 1;
const DEFAULT_HARDNESS = 0.5;
const MIN_FLOW = 0.2;
const MAX_FLOW = 6;
const DEFAULT_FLOW = 2.5;
const UNDO_LIMIT = 50;
const RING_SEGMENTS = 48;

const TOOL_LABEL = { 'raise-lower': 'Raise / Lower', flatten: 'Flatten', smooth: 'Smooth', ramp: 'Ramp', paint: 'Paint' };
const EMPTY_TILE_SET = new Set();

function smoothstepFalloff(dist, radius) {
  const t = Math.max(0, Math.min(1, 1 - dist / radius));
  return t * t * (3 - 2 * t);
}

// The paint brush's own edge falloff (Part A's "hardness"), distinct from
// smoothstepFalloff above (which the terrain tools use) and from a
// material's `edgeHardness` in the palette (how sharply that material ever
// meets another, applied by the bake/brush write, not here). hardness=0
// behaves like smoothstepFalloff; hardness=1 sharpens the interior toward a
// near-flat plateau with a steep drop at the very edge.
//
// `t` is 1 at the brush centre, 0 at its own edge — so the shaping exponent
// has to go BELOW 1 as hardness rises (a fractional power pulls mid-range
// values up toward 1, holding the plateau) rather than above it. Raising t to
// a power >1 does the opposite: it pulls the whole curve down toward 0,
// which shrinks the effective painted radius instead of hardening its edge —
// that was a real bug here (reported: "hardness full" painted a visibly
// smaller circle than the brush ring), not just an untuned number.
function paintFalloff(dist, radius, hardness) {
  const t = Math.max(0, Math.min(1, 1 - dist / radius));
  if (t <= 0) return 0;
  const shaped = Math.pow(t, 1 / (1 + hardness * 6));
  return shaped * shaped * (3 - 2 * shaped);
}

// Maps one axis of a global sample index to every (tileIndex, localIndex)
// pair that holds that exact grid point — 1 in a tile's interior, 2 on a
// shared edge, matching up on both sides of the tile boundary is exactly
// what npm run check-terrain's seam check demands.
function axisSpans(g, count, span) {
  let t = Math.floor(g / span);
  let local = g - t * span;
  if (t >= count) { t = count - 1; local = span; }
  if (t < 0) { t = 0; local = 0; }
  const spans = [[t, local]];
  if (local === 0 && t > 0) spans.push([t - 1, span]);
  if (local === span && t < count - 1) spans.push([t + 1, 0]);
  return spans;
}

function tileEntries(gi, gj, geom) {
  const entries = [];
  for (const [tx, col] of axisSpans(gi, geom.countX, geom.span)) {
    for (const [tz, row] of axisSpans(gj, geom.countZ, geom.span)) {
      entries.push({ tx, tz, col, row });
    }
  }
  return entries;
}

function levelGeom(lod) {
  const info = getTerrainLevelInfo(lod);
  if (!info) return null;
  const bounds = getTerrainBounds();
  const span = info.samples - 1;
  return { ...info, bounds, span, step: info.tileSize / span };
}

function readRaw(lod, gi, gj, geom) {
  const [{ tx, tz, col, row }] = tileEntries(gi, gj, geom);
  const tile = getTerrainTileByIndex(tx, tz, lod);
  return tile ? tile.values[row * tile.samples + col] : null;
}

// Note: no flyCam reference is needed here even though it owns the camera
// while the editor is open — this module drives the same Pointer Lock
// target flyCam already listens for (document.pointerLockElement ===
// domElement), so flyCam activates itself and main.js's existing per-frame
// flyCam.update()/_applyCamera() calls do all the camera work for free.
export function installTerrainEditor({ camera, renderer, scene, car, environment }) {
  const domElement = renderer.domElement;
  const geom0 = levelGeom(0);
  const geom1 = levelGeom(1);
  const cityFootprint = environment.getCityFootprint?.();

  // The town slab (environment.js) is a second mesh, much larger and coarser
  // than one LOD0/LOD1 tile, that isn't covered by rebuildTerrainTiles() —
  // see rebuildCitySlab's own comment. Rebuilding it is cheap once, but not
  // cheap enough to do every frame of a held drag, so it only happens when a
  // stroke settles (mouseup, undo, redo), and only if the stroke could have
  // touched the town footprint at all.
  function circleTouchesCity(cx, cz, r) {
    if (!cityFootprint) return false;
    return cx + r >= cityFootprint.minX && cx - r <= cityFootprint.maxX &&
      cz + r >= cityFootprint.minZ && cz - r <= cityFootprint.maxZ;
  }

  let editorActive = false;
  let tool = 'raise-lower';
  let radius = DEFAULT_RADIUS;
  let strength = DEFAULT_STRENGTH;
  let paintDebug = false; // task 38 Part F
  let paintHardness = DEFAULT_HARDNESS; // task 39 Part A
  let paintFlow = DEFAULT_FLOW;
  let paintMaterialSlot = 0; // index into BRUSHABLE_MATERIAL_INDICES

  let cursor = null; // { x, y, z } — last raymarch hit, world space
  let stroke = null; // in-progress stroke state, see beginStroke()
  const dirtyLod0 = new Set(); // "tx,tz" — touched since last save
  const dirtyLod1 = new Set();
  const dirtySurface = new Set(); // "tx,tz" surface paint tiles touched since last save
  const undoStack = [];
  const redoStack = [];
  const paintUndoStack = [];
  const paintRedoStack = [];

  // ── UI shell (read-only telemetry — see the module comment on why) ───────
  const style = document.createElement('style');
  style.textContent = `
    #terrain-editor-palette {
      position: fixed; top: 44px; right: 12px; z-index: 1000;
      display: none; width: 240px;
      font: 12px/1.5 'Consolas', monospace; color: #e8f5e8;
      background: rgba(10, 20, 12, 0.72); border: 1px solid rgba(140, 255, 140, 0.35);
      border-radius: 6px; padding: 10px 12px; pointer-events: none;
    }
    #terrain-editor-palette .hint { white-space: normal; }
    #terrain-editor-palette .row { display: flex; justify-content: space-between; }
    #terrain-editor-palette .tool { color: #baffba; font-weight: bold; }
    #terrain-editor-palette .dirty { color: #ffd166; }
    #terrain-editor-palette .clean { color: #8a9a8a; }
    #terrain-editor-palette .hint { margin-top: 6px; color: #8a9a8a; font-size: 11px; }
  `;
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.id = 'terrain-editor-palette';
  document.body.appendChild(panel);

  function paintReadout() {
    if (!paintDebug) return '';
    if (!cursor) return '<div class="row"><span>paint</span><span>—</span></div>';
    let info = null;
    try { info = environment.getSurfaceMaterialAt?.(cursor.x, cursor.z); } catch { info = null; }
    if (!info) return '<div class="row"><span>paint</span><span>no data</span></div>';
    const label = info.weight > 0.01 && info.keyA !== info.keyB
      ? `${info.keyA}/${info.keyB} ${(info.weight * 100).toFixed(0)}%`
      : info.keyA;
    return `<div class="row"><span>paint tile ${info.tx},${info.tz}</span><span class="tool">${label}</span></div>`;
  }

  function currentPaintMaterial() {
    return SURFACE_MATERIALS[BRUSHABLE_MATERIAL_INDICES[paintMaterialSlot]];
  }

  function toolParamsRow() {
    if (tool === 'paint') {
      return `
      <div class="row"><span>material</span><span class="tool">${currentPaintMaterial().name}</span></div>
      <div class="row"><span>hardness</span><span>${paintHardness.toFixed(2)}</span></div>
      <div class="row"><span>flow</span><span>${paintFlow.toFixed(1)}</span></div>`;
    }
    return `<div class="row"><span>strength</span><span>${strength.toFixed(1)}</span></div>`;
  }

  function renderPalette() {
    const dirtyCount = dirtyLod0.size + dirtyLod1.size + dirtySurface.size;
    panel.innerHTML = `
      <div class="row"><span>TERRAIN EDITOR</span><span class="tool">${TOOL_LABEL[tool]}</span></div>
      <div class="row"><span>radius</span><span>${radius.toFixed(0)} m</span></div>
      ${toolParamsRow()}
      <div class="row"><span>unsaved</span><span class="${dirtyCount ? 'dirty' : 'clean'}">${dirtyCount ? `${dirtyCount} tile${dirtyCount === 1 ? '' : 's'}` : 'saved'}</span></div>
      <div class="row"><span>paint overlay</span><span class="${paintDebug ? 'tool' : 'clean'}">${paintDebug ? 'ON' : 'off'}</span></div>
      ${paintReadout()}
      <div class="hint">1-4 terrain · 5 paint · [ ] material · LMB/RMB apply · wheel radius · shift+wheel strength/flow · alt+wheel hardness · P paint overlay · Ctrl+S save · Ctrl+Z undo · F2 exit</div>
    `;
  }
  renderPalette();

  // ── Brush cursor ring — a projected contour, not a flat disc (Part A) ────
  const ringGeo = new THREE.BufferGeometry();
  ringGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((RING_SEGMENTS + 1) * 3), 3));
  const ringMat = new THREE.LineBasicMaterial({ color: 0x7fffb0, depthTest: false, transparent: true, opacity: 0.9 });
  const ring = new THREE.LineLoop(ringGeo, ringMat);
  ring.renderOrder = 999;
  ring.visible = false;
  scene.add(ring);

  function updateRing() {
    if (!cursor) { ring.visible = false; return; }
    ring.visible = true;
    const positions = ringGeo.attributes.position.array;
    for (let i = 0; i <= RING_SEGMENTS; i++) {
      const a = (i / RING_SEGMENTS) * Math.PI * 2;
      const x = cursor.x + Math.cos(a) * radius;
      const z = cursor.z + Math.sin(a) * radius;
      let y;
      try { y = getTerrainHeight(x, z) + 0.15; } catch { y = cursor.y + 0.15; }
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
    }
    ringGeo.attributes.position.needsUpdate = true;
    ringGeo.computeBoundingSphere();
  }

  // ── Raymarch the screen-centre crosshair against the heightfield ─────────
  // No THREE.Raycaster-against-mesh here: the analytic-free committed
  // heightfield is already queryable by height, and a raymarch is immune to
  // whichever LOD tile happens to be visibility-culled this frame.
  const rayOrigin = new THREE.Vector3();
  const rayDir = new THREE.Vector3();
  function raymarchTerrain() {
    camera.getWorldPosition(rayOrigin);
    camera.getWorldDirection(rayDir);
    const bounds = getTerrainBounds();
    const step = 4; // metres; coarse pass, refined by bisection below
    const maxDist = 4000;
    let prevT = 0;
    let prevAbove = null;
    for (let t = 0; t <= maxDist; t += step) {
      const x = rayOrigin.x + rayDir.x * t;
      const z = rayOrigin.z + rayDir.z * t;
      if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) {
        if (prevAbove !== null) break; // was inside, now left — nothing ahead
        prevT = t;
        continue; // hasn't reached the map yet
      }
      const y = rayOrigin.y + rayDir.y * t;
      let groundY;
      try { groundY = getTerrainHeight(x, z); } catch { return null; }
      const above = y > groundY;
      if (prevAbove === false && above) break; // moving away from ground behind camera — shouldn't happen looking forward
      if (prevAbove === true && !above) {
        let lo = prevT;
        let hi = t;
        for (let i = 0; i < 20; i++) {
          const mid = (lo + hi) / 2;
          const mx = rayOrigin.x + rayDir.x * mid;
          const mz = rayOrigin.z + rayDir.z * mid;
          const my = rayOrigin.y + rayDir.y * mid;
          if (my > getTerrainHeight(mx, mz)) lo = mid; else hi = mid;
        }
        const hx = rayOrigin.x + rayDir.x * hi;
        const hz = rayOrigin.z + rayDir.z * hi;
        return { x: hx, y: getTerrainHeight(hx, hz), z: hz };
      }
      prevAbove = above;
      prevT = t;
    }
    return null;
  }

  // ── Sample writes: seam-consistent, with LOD1 mirroring ───────────────────
  // A LOD1 sample's world position lands exactly on a LOD0 grid point every
  // 4th LOD0 step (850m/128 spans == 4 * 425m/256 quarter-tile-pair spans),
  // and both levels share one scale/offset — so mirroring is an exact raw
  // copy, not a re-sample, and trivially satisfies check-terrain's
  // LOD0/LOD1 edge-match tolerance.
  function writeRaw(lod, gi, gj, raw, dirtySet, log) {
    const geom = lod === 0 ? geom0 : geom1;
    for (const { tx, tz, col, row } of tileEntries(gi, gj, geom)) {
      const tile = getTerrainTileByIndex(tx, tz, lod);
      if (!tile) continue;
      if (log) {
        const key = `${lod}:${gi}:${gj}`;
        if (!log.has(key)) log.set(key, tile.values[row * tile.samples + col]);
      }
      tile.values[row * tile.samples + col] = raw;
      dirtySet.add(`${tx},${tz}`);
    }
  }

  function writeSample(gi, gj, raw, log) {
    writeRaw(0, gi, gj, raw, dirtyLod0, log);
    if (gi % 4 === 0 && gj % 4 === 0) {
      writeRaw(1, gi / 4, gj / 4, raw, dirtyLod1, log);
    }
  }

  function forEachAffected(cx, cz, r, callback) {
    const { bounds, step, span, countX, countZ } = geom0;
    const giMin = Math.max(0, Math.floor((cx - r - bounds.minX) / step));
    const giMax = Math.min(countX * span, Math.ceil((cx + r - bounds.minX) / step));
    const gjMin = Math.max(0, Math.floor((cz - r - bounds.minZ) / step));
    const gjMax = Math.min(countZ * span, Math.ceil((cz + r - bounds.minZ) / step));
    for (let gj = gjMin; gj <= gjMax; gj++) {
      const z = bounds.minZ + gj * step;
      for (let gi = giMin; gi <= giMax; gi++) {
        const x = bounds.minX + gi * step;
        const dist = Math.hypot(x - cx, z - cz);
        if (dist > r) continue;
        callback(gi, gj, x, z, dist);
      }
    }
  }

  // ── Surface paint (task 39) — texel-grained walk over the brush circle ────
  // Mirrors forEachAffected above, one level deeper: paint tiles line up 1:1
  // with LOD0 terrain tiles (same 425 m size, same -1700 origin — task 38
  // Part A), but each holds a 512² texel grid of its own (0.83 m/texel)
  // rather than one height sample per vertex, so a brush stroke first finds
  // which tiles it overlaps, then which texels within each.
  function forEachAffectedTexel(cx, cz, r, callback) {
    const bounds = getSurfaceBounds();
    const tileSize = getSurfaceTileSize();
    const texels = getSurfaceTexels();
    const { countX, countZ } = getSurfaceCounts();
    const texelSize = tileSize / texels;
    const txMin = Math.max(0, Math.floor((cx - r - bounds.minX) / tileSize));
    const txMax = Math.min(countX - 1, Math.floor((cx + r - bounds.minX) / tileSize));
    const tzMin = Math.max(0, Math.floor((cz - r - bounds.minZ) / tileSize));
    const tzMax = Math.min(countZ - 1, Math.floor((cz + r - bounds.minZ) / tileSize));
    for (let tz = tzMin; tz <= tzMax; tz++) {
      for (let tx = txMin; tx <= txMax; tx++) {
        // Materialise once per touched tile, not per texel (Part B's
        // "materialised into real textures first" for a uniform tile a
        // stroke crosses into) — cheap no-op if already materialised.
        const tile = materialiseSurfaceTile(tx, tz);
        const originX = bounds.minX + tx * tileSize;
        const originZ = bounds.minZ + tz * tileSize;
        const colMin = Math.max(0, Math.floor((cx - r - originX) / texelSize));
        const colMax = Math.min(texels - 1, Math.floor((cx + r - originX) / texelSize));
        const rowMin = Math.max(0, Math.floor((cz - r - originZ) / texelSize));
        const rowMax = Math.min(texels - 1, Math.floor((cz + r - originZ) / texelSize));
        for (let row = rowMin; row <= rowMax; row++) {
          const z = originZ + (row + 0.5) * texelSize;
          for (let col = colMin; col <= colMax; col++) {
            const x = originX + (col + 0.5) * texelSize;
            const dist = Math.hypot(x - cx, z - cz);
            if (dist > r) continue;
            callback(tx, tz, tile, col, row, dist);
          }
        }
      }
    }
  }

  function applyPaintStroke(dt) {
    if (!stroke || !cursor) return;
    const touchedTiles = new Set();
    forEachAffectedTexel(cursor.x, cursor.z, radius, (tx, tz, tile, col, row, dist) => {
      const fall = paintFalloff(dist, radius, paintHardness);
      if (fall <= 0) return;
      const c = Math.min(1, paintFlow * fall * dt);
      if (c <= 0) return;
      const prev = applySurfaceTexel(tile, col, row, stroke.material, c);
      if (prev) {
        const key = `${tx},${tz},${row},${col}`;
        if (!stroke.paintLog.has(key)) stroke.paintLog.set(key, prev);
        touchedTiles.add(`${tx},${tz}`);
      }
    });
    for (const key of touchedTiles) {
      dirtySurface.add(key);
      stroke.touchedSurface.add(key);
    }
    // Paint only ever changes LOD0 tiles' vertex colour (paintTint) — LOD1
    // and the stitches keep sourcing groundTint/parcel land-use (task 38
    // Part D), so there is no coarse-mesh set to pass here.
    if (touchedTiles.size) environment.rebuildTerrainTiles(touchedTiles, EMPTY_TILE_SET);
    renderPalette();
  }

  // ── Strokes ────────────────────────────────────────────────────────────
  function beginStroke(sign) {
    if (!cursor) return;
    stroke = {
      sign,
      startX: cursor.x,
      startZ: cursor.z,
      startHeight: cursor.y,
      log: new Map(), // "lod:gi:gj" -> raw value before this stroke touched it
      touchedLod0: new Set(),
      touchedLod1: new Set(),
      touchedCity: false,
      // Paint-only fields — harmless no-ops for the terrain tools.
      material: sign > 0 ? BRUSHABLE_MATERIAL_INDICES[paintMaterialSlot] : DEFAULT_MATERIAL_INDEX,
      paintLog: new Map(), // "tx,tz,row,col" -> [idA, idB, weight, variation] before this stroke
      touchedSurface: new Set(),
    };
  }

  function applyStroke(dt) {
    if (!stroke || !cursor) return;
    if (tool === 'paint') { applyPaintStroke(dt); return; }
    const { step } = geom0;
    if (!stroke.touchedCity && circleTouchesCity(cursor.x, cursor.z, radius)) stroke.touchedCity = true;
    forEachAffected(cursor.x, cursor.z, radius, (gi, gj, x, z, dist) => {
      const raw = readRaw(0, gi, gj, geom0);
      if (raw === null) return;
      const height = dequantizeHeight(raw);
      const fall = smoothstepFalloff(dist, radius);
      let next = height;
      if (tool === 'raise-lower') {
        next = height + stroke.sign * strength * fall * dt;
      } else if (tool === 'flatten') {
        const t = Math.min(1, strength * fall * dt);
        next = height + (stroke.startHeight - height) * t;
      } else if (tool === 'smooth') {
        const n = [
          readRaw(0, gi - 1, gj, geom0), readRaw(0, gi + 1, gj, geom0),
          readRaw(0, gi, gj - 1, geom0), readRaw(0, gi, gj + 1, geom0),
        ].filter((v) => v !== null);
        if (n.length) {
          const avg = dequantizeHeight(n.reduce((a, b) => a + b, 0) / n.length);
          const t = Math.min(1, strength * fall * dt);
          next = height + (avg - height) * t;
        }
      } else if (tool === 'ramp') {
        const dx = cursor.x - stroke.startX;
        const dz = cursor.z - stroke.startZ;
        const lenSq = dx * dx + dz * dz;
        if (lenSq > step * step) {
          const u = ((x - stroke.startX) * dx + (z - stroke.startZ) * dz) / lenSq;
          const plane = stroke.startHeight + u * (cursor.y - stroke.startHeight);
          const t = Math.min(1, strength * fall * dt);
          next = height + (plane - height) * t;
        }
      }
      if (next === height) return;
      writeSample(gi, gj, quantizeHeight(next), stroke.log);
    });
    // Recompute dirty-tile membership for THIS stroke from the write log,
    // so the mesh rebuild below touches exactly what this stroke touched.
    for (const key of stroke.log.keys()) {
      const [lod, gi, gj] = key.split(':').map(Number);
      const geom = lod === 0 ? geom0 : geom1;
      for (const { tx, tz } of tileEntries(gi, gj, geom)) {
        (lod === 0 ? stroke.touchedLod0 : stroke.touchedLod1).add(`${tx},${tz}`);
      }
    }
    rebuildAndRenormal(stroke.touchedLod0, stroke.touchedLod1);
  }

  function endStroke() {
    if (!stroke) return;
    if (stroke.log.size) {
      undoStack.push(stroke.log);
      if (undoStack.length > UNDO_LIMIT) undoStack.shift();
      redoStack.length = 0;
    }
    if (stroke.paintLog.size) {
      paintUndoStack.push(stroke.paintLog);
      if (paintUndoStack.length > UNDO_LIMIT) paintUndoStack.shift();
      paintRedoStack.length = 0;
    }
    if (stroke.touchedCity) environment.rebuildCitySlab?.();
    stroke = null;
    renderPalette();
  }

  function rebuildAndRenormal(lod0Keys, lod1Keys) {
    if (lod0Keys.size || lod1Keys.size) {
      environment.rebuildTerrainTiles(lod0Keys, lod1Keys);
    }
    renderPalette();
  }

  // ── Undo / redo ────────────────────────────────────────────────────────
  function applyLog(log, useIndexZero) {
    // Entries are [rawBefore, rawAfter]; useIndexZero picks which side to
    // restore (undo restores "before", redo restores "after").
    const touchedLod0 = new Set();
    const touchedLod1 = new Set();
    for (const [key, pair] of log) {
      const [lod, gi, gj] = key.split(':').map(Number);
      const raw = useIndexZero ? pair[0] : pair[1];
      writeRaw(lod, gi, gj, raw, lod === 0 ? dirtyLod0 : dirtyLod1, null);
      const geom = lod === 0 ? geom0 : geom1;
      for (const { tx, tz } of tileEntries(gi, gj, geom)) {
        (lod === 0 ? touchedLod0 : touchedLod1).add(`${tx},${tz}`);
      }
    }
    rebuildAndRenormal(touchedLod0, touchedLod1);
    // Undo/redo are one-off user actions, not a per-frame drag, so there's no
    // need for the footprint check applyStroke() uses — just always refresh
    // the slab; it's cheap next to how rarely this runs.
    environment.rebuildCitySlab?.();
  }

  function undo() {
    if (tool === 'paint') { undoPaint(); return; }
    const log = undoStack.pop();
    if (!log) return;
    // Snapshot "after" values (current state) before restoring "before", so
    // redo can put them back. Same code path as a live stroke (Part E).
    const pairs = new Map();
    for (const [key, before] of log) {
      const [lod, gi, gj] = key.split(':').map(Number);
      pairs.set(key, [before, readRaw(lod, gi, gj, lod === 0 ? geom0 : geom1)]);
    }
    redoStack.push(pairs);
    if (redoStack.length > UNDO_LIMIT) redoStack.shift();
    applyLog(pairs, true);
  }

  function redo() {
    if (tool === 'paint') { redoPaint(); return; }
    const pairs = redoStack.pop();
    if (!pairs) return;
    undoStack.push(new Map([...pairs].map(([k, [before]]) => [k, before])));
    applyLog(pairs, false);
  }

  // Paint undo/redo (task 39 Part C) — same "snapshot after, restore before"
  // model as applyLog/undo/redo above, over (idA, idB, weight, variation)
  // tuples instead of raw height samples. Kept as its own stack: Ctrl+Z
  // undoes the last stroke of whichever tool is currently selected, rather
  // than one global chronological stack across both tool families.
  function applyPaintLog(log, useIndexZero) {
    const touchedTiles = new Set();
    for (const [key, pair] of log) {
      const [tx, tz, row, col] = key.split(',').map(Number);
      const tile = materialiseSurfaceTile(tx, tz);
      restoreSurfaceTexel(tile, col, row, useIndexZero ? pair[0] : pair[1]);
      touchedTiles.add(`${tx},${tz}`);
      dirtySurface.add(`${tx},${tz}`);
    }
    if (touchedTiles.size) environment.rebuildTerrainTiles(touchedTiles, EMPTY_TILE_SET);
    renderPalette();
  }

  function undoPaint() {
    const log = paintUndoStack.pop();
    if (!log) return;
    const pairs = new Map();
    for (const [key, before] of log) {
      const [tx, tz, row, col] = key.split(',').map(Number);
      const tile = materialiseSurfaceTile(tx, tz);
      const p = (row * tile.texels + col) * 2;
      pairs.set(key, [before, [tile.idData[p], tile.idData[p + 1], tile.blendData[p], tile.blendData[p + 1]]]);
    }
    paintRedoStack.push(pairs);
    if (paintRedoStack.length > UNDO_LIMIT) paintRedoStack.shift();
    applyPaintLog(pairs, true);
  }

  function redoPaint() {
    const pairs = paintRedoStack.pop();
    if (!pairs) return;
    paintUndoStack.push(new Map([...pairs].map(([k, [before]]) => [k, before])));
    applyPaintLog(pairs, false);
  }

  // ── Save ───────────────────────────────────────────────────────────────
  function bytesToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function tileToBase64(tile) {
    return bytesToBase64(new Uint8Array(tile.values.buffer, tile.values.byteOffset, tile.values.byteLength));
  }

  async function saveTerrainTiles() {
    const jobs = [];
    for (const key of dirtyLod0) {
      const [tx, tz] = key.split(',').map(Number);
      jobs.push({ lod: 0, tx, tz, key, set: dirtyLod0 });
    }
    for (const key of dirtyLod1) {
      const [tx, tz] = key.split(',').map(Number);
      jobs.push({ lod: 1, tx, tz, key, set: dirtyLod1 });
    }
    for (const job of jobs) {
      const tile = getTerrainTileByIndex(job.tx, job.tz, job.lod);
      if (!tile) continue;
      try {
        const response = await fetch('/__terrain/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lod: job.lod, x: job.tx, z: job.tz, samples: tile.samples, valuesBase64: tileToBase64(tile) }),
        });
        const result = await response.json();
        if (!result.ok) throw new Error(result.error);
        job.set.delete(job.key);
      } catch (error) {
        console.error(`Terrain save failed for lod ${job.lod} tile ${job.tx},${job.tz}:`, error);
      }
    }
  }

  // Task 39 Part C. Whether a dirty tile is still genuinely painted or has
  // been worked back to one uniform material — and therefore whether its
  // PNGs should exist at all — is decided server-side from the bytes it
  // receives (surface-save-plugin.mjs's scanUniform), not here: that keeps
  // one source of truth for "does this tile need files" instead of the
  // client and server each keeping their own opinion.
  async function saveSurfaceTiles() {
    for (const key of [...dirtySurface]) {
      const [tx, tz] = key.split(',').map(Number);
      const tile = getSurfaceTileByIndex(tx, tz);
      if (!tile || tile.uniform) { dirtySurface.delete(key); continue; } // nothing was ever materialised
      try {
        const response = await fetch('/__surface/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            x: tx,
            z: tz,
            texels: tile.texels,
            idBase64: bytesToBase64(tile.idData),
            blendBase64: bytesToBase64(tile.blendData),
          }),
        });
        const result = await response.json();
        if (!result.ok) throw new Error(result.error);
        dirtySurface.delete(key);
      } catch (error) {
        console.error(`Surface save failed for tile ${tx},${tz}:`, error);
      }
    }
  }

  async function save() {
    if (!dirtyLod0.size && !dirtyLod1.size && !dirtySurface.size) return;
    await saveTerrainTiles();
    await saveSurfaceTiles();
    renderPalette();
  }

  // ── Enter / exit ─────────────────────────────────────────────────────────
  function setEditorActive(v) {
    if (editorActive === v) return;
    editorActive = v;
    panel.style.display = v ? 'block' : 'none';
    ring.visible = v && Boolean(cursor);
    car.visible = !v;
    const hud = document.getElementById('hud');
    const cluster = document.getElementById('cluster');
    if (hud) hud.style.display = v ? 'none' : '';
    if (cluster) cluster.style.display = v ? 'none' : '';
    if (!v) { stroke = null; cursor = null; }
    renderPalette();
  }

  // Pointer Lock is granted/lost asynchronously (requestPointerLock() does
  // not activate synchronously, and can be denied), and it's shared with the
  // plain fly cam's own Z toggle — so entering/leaving the editor is driven
  // entirely off this event, not off the F2 keydown itself.
  let pendingActivate = false;
  function onPointerLockChange() {
    if (document.pointerLockElement === domElement) {
      if (pendingActivate) { pendingActivate = false; setEditorActive(true); }
    } else {
      pendingActivate = false;
      if (editorActive) setEditorActive(false);
    }
  }
  document.addEventListener('pointerlockchange', onPointerLockChange);

  function onKeyDown(e) {
    if (e.repeat || e.target instanceof HTMLInputElement) return;
    if (e.code === 'F2') {
      if (!editorActive) {
        if (document.pointerLockElement === domElement) setEditorActive(true);
        else { pendingActivate = true; domElement.requestPointerLock(); }
      } else if (document.pointerLockElement === domElement) {
        document.exitPointerLock(); // triggers onPointerLockChange above, which calls setEditorActive(false)
      } else {
        setEditorActive(false);
      }
      return;
    }
    if (!editorActive) return;
    if (e.ctrlKey && e.code === 'KeyS') { e.preventDefault(); save(); return; }
    if (e.ctrlKey && e.code === 'KeyZ') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    switch (e.code) {
      case 'Digit1': tool = 'raise-lower'; renderPalette(); break;
      case 'Digit2': tool = 'flatten'; renderPalette(); break;
      case 'Digit3': tool = 'smooth'; renderPalette(); break;
      case 'Digit4': tool = 'ramp'; renderPalette(); break;
      case 'Digit5': tool = 'paint'; renderPalette(); break;
      case 'BracketLeft':
        if (tool !== 'paint') break;
        paintMaterialSlot = (paintMaterialSlot - 1 + BRUSHABLE_MATERIAL_INDICES.length) % BRUSHABLE_MATERIAL_INDICES.length;
        renderPalette();
        break;
      case 'BracketRight':
        if (tool !== 'paint') break;
        paintMaterialSlot = (paintMaterialSlot + 1) % BRUSHABLE_MATERIAL_INDICES.length;
        renderPalette();
        break;
      case 'KeyP':
        paintDebug = !paintDebug;
        environment.setSurfaceDebugOverlay?.(paintDebug);
        renderPalette();
        break;
    }
  }

  function onMouseDown(e) {
    if (!editorActive || document.pointerLockElement !== domElement) return;
    if (e.button === 0) beginStroke(1);
    else if (e.button === 1) return;
    else if (e.button === 2) beginStroke(-1);
  }
  function onMouseUp(e) {
    if (e.button === 0 || e.button === 2) endStroke();
  }
  function onContextMenu(e) { if (editorActive) e.preventDefault(); }
  function onWheel(e) {
    if (!editorActive) return;
    e.preventDefault();
    const delta = Math.sign(e.deltaY);
    if (tool === 'paint' && e.altKey) {
      paintHardness = Math.max(MIN_HARDNESS, Math.min(MAX_HARDNESS, paintHardness - delta * 0.05));
    } else if (tool === 'paint' && e.shiftKey) {
      paintFlow = Math.max(MIN_FLOW, Math.min(MAX_FLOW, paintFlow - delta * 0.2));
    } else if (e.shiftKey) {
      strength = Math.max(MIN_STRENGTH, Math.min(MAX_STRENGTH, strength - delta * 0.3));
    } else {
      radius = Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, radius - delta * 3));
    }
    renderPalette();
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('wheel', onWheel, { passive: false });

  function update(dt) {
    if (!editorActive) return;
    cursor = raymarchTerrain();
    updateRing();
    if (stroke) applyStroke(Math.min(dt, 0.1));
    if (paintDebug) renderPalette(); // keeps the "under cursor" readout live as you look around
  }

  function isActive() { return editorActive; }

  function dispose() {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('mousedown', onMouseDown);
    window.removeEventListener('mouseup', onMouseUp);
    window.removeEventListener('contextmenu', onContextMenu);
    window.removeEventListener('wheel', onWheel);
    document.removeEventListener('pointerlockchange', onPointerLockChange);
    ringGeo.dispose();
    ringMat.dispose();
    scene.remove(ring);
    panel.remove();
    style.remove();
  }

  return { isActive, update, dispose };
}
