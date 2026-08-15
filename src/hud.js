import { nearestRoad, ROAD_LIFT } from './roads.js';
import { GROUND_BASE } from './terrain.js';

/**
 * Coordinate readout overlay (bottom-left).
 *
 * A "where am I" panel for talking about places in the world: live world X/Z,
 * surface elevation, compass bearing, speed, and the index+number of the road you're
 * on (or nearest to — see nearestRoad() in roads.js, refs assigned at bake time
 * by scripts/bake-roads.mjs). The COPY button puts the whole lot on the
 * clipboard as one line, which is the point of the thing: a location you can
 * paste into a message.
 *
 * It also owns the button that opens the full-screen map (src/fullmap.js);
 * that's just where the affordance sits, the map itself is independent.
 *
 * Keys: M toggles the map, C collapses/expands this panel. Both avoid the
 * driving keys (WASD/arrows) and H (headlights) — see controls.js.
 */

// The car group's origin sits GROUND_BASE (-0.5) under the model's wheels, and
// tarmac rides ROAD_LIFT above the contour — undo both to recover the height of
// the surface the car is actually resting on. Mirrors the placement in main.js.
const surfaceYOf = (car) => car.position.y + GROUND_BASE - ROAD_LIFT;

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
                 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

/**
 * Compass bearing of the car's heading, in degrees clockwise from north.
 * controls.js drives `heading` such that forward = (-sin h, 0, -cos h), so
 * h = 0 faces -Z (north) and h = -PI/2 faces +X (east, bearing 090).
 */
function bearingOf(heading) {
  const deg = (-(heading ?? 0) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

const PANEL_CSS = `
#hud {
  position: fixed; left: 18px; bottom: 18px; z-index: 10;
  min-width: 208px; padding: 9px 11px 8px;
  background: rgba(15, 10, 25, 0.55);
  border: 1px solid rgba(255,255,255,0.14);
  border-radius: 10px;
  backdrop-filter: blur(4px);
  box-shadow: 0 4px 20px rgba(0,0,0,0.4);
  font-family: 'Segoe UI', system-ui, sans-serif;
  color: rgba(255,255,255,0.86);
  user-select: none;
}
#hud .hud-grid {
  display: grid; grid-template-columns: auto 1fr auto 1fr; gap: 2px 6px;
  font-size: 12px; line-height: 1.45;
}
#hud .k { color: rgba(255,255,255,0.42); font-size: 10px; letter-spacing: 0.6px; }
#hud .v { font-variant-numeric: tabular-nums; font-feature-settings: 'tnum'; text-align: right; }
#hud .hud-road {
  margin-top: 7px; padding-top: 6px;
  border-top: 1px solid rgba(255,255,255,0.12);
  display: flex; align-items: baseline; gap: 7px;
}
#hud .ref {
  font-size: 13px; font-weight: 700; letter-spacing: 0.5px;
  padding: 1px 6px; border-radius: 4px;
  background: rgba(255,255,255,0.13); color: #fff;
}
#hud .ref.off { background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.55); }
#hud .road-note { font-size: 11px; color: rgba(255,255,255,0.55); }
#hud .hud-btns { margin-top: 8px; display: flex; gap: 6px; }
#hud button {
  flex: 1; padding: 5px 8px; cursor: pointer;
  font-family: inherit; font-size: 11px; letter-spacing: 0.5px;
  color: rgba(255,255,255,0.85);
  background: rgba(255,255,255,0.09);
  border: 1px solid rgba(255,255,255,0.16);
  border-radius: 6px;
}
#hud button:hover { background: rgba(255,255,255,0.17); }
#hud button kbd {
  font: inherit; opacity: 0.45; margin-left: 4px;
}
#hud.collapsed .hud-grid, #hud.collapsed .hud-road, #hud.collapsed .hud-btns { display: none; }
#hud .hud-hint { font-size: 10px; color: rgba(255,255,255,0.4); display: none; }
#hud.collapsed .hud-hint { display: block; }
`;

/**
 * @param {{ onToggleMap?: () => void }} [opts]
 * @returns {{ update(car: THREE.Object3D): void, dispose(): void }}
 */
export function createHud({ onToggleMap } = {}) {
  const style = document.createElement('style');
  style.textContent = PANEL_CSS;
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.id = 'hud';
  panel.innerHTML = `
    <div class="hud-grid">
      <span class="k">X</span><span class="v" data-f="x">0.0</span>
      <span class="k">Z</span><span class="v" data-f="z">0.0</span>
      <span class="k">ELEV</span><span class="v" data-f="y">0.0</span>
      <span class="k">HDG</span><span class="v" data-f="hdg">000&deg;</span>
      <span class="k">SPD</span><span class="v" data-f="spd">0</span>
      <span class="k">SURF</span><span class="v" data-f="surf">ground</span>
    </div>
    <div class="hud-road">
      <span class="ref" data-f="ref">&mdash;</span>
      <span class="road-note" data-f="note"></span>
    </div>
    <div class="hud-btns">
      <button type="button" data-a="map">MAP<kbd>M</kbd></button>
      <button type="button" data-a="copy">COPY</button>
    </div>
    <div class="hud-hint">C &middot; show coordinates</div>
  `;
  document.body.appendChild(panel);

  const f = {};
  for (const node of panel.querySelectorAll('[data-f]')) f[node.dataset.f] = node;
  const copyBtn = panel.querySelector('[data-a="copy"]');

  // Last rendered values, so a 60fps loop only touches the DOM when a number
  // actually changes.
  const shown = {};
  const set = (key, text) => {
    if (shown[key] === text) return;
    shown[key] = text;
    f[key].textContent = text;
  };

  let summary = '';    // the one-line location, kept fresh for COPY
  let collapsed = false;

  function update(car) {
    const x = car.position.x;
    const z = car.position.z;
    const road = nearestRoad(x, z);
    const bearing = bearingOf(car.userData.heading);
    const kmh = Math.abs(car.userData.speed ?? 0) * 3.6;
    const onDeck = !!car.userData.onDeck;

    set('x', x.toFixed(1));
    set('z', z.toFixed(1));
    set('y', surfaceYOf(car).toFixed(1));
    set('hdg', `${Math.round(bearing).toString().padStart(3, '0')}° ${COMPASS[Math.round(bearing / 22.5) % 16]}`);
    set('spd', `${Math.round(kmh)} km/h`);
    set('surf', onDeck ? 'deck' : 'ground');

    if (road) {
      // "<index>·<ref>", matching the full-screen map's labels. The index is the
      // road's position in roads.data.json, which is how the bake report, the
      // validation output and scripts/check-gradient.mjs all refer to it — and
      // unlike the ref it is unique (C1 is three welded roads). Showing both
      // means a position in the world can be tied straight back to a line in a
      // build report without cross-referencing anything.
      set('ref', `${road.id ?? road.index}·${road.ref}`);
      f.ref.classList.toggle('off', !road.onRoad);
      set('note', road.onRoad
        ? (road.name ? `${road.name} · ${road.type ?? road.class}` : (road.type ?? road.class))
        : `off-road · ${Math.round(road.dist)} m away`);
    } else {
      set('ref', '—');
      set('note', '');
    }

    summary =
      `(${x.toFixed(1)}, ${z.toFixed(1)})` +
      (road ? `  ${road.onRoad ? 'on' : 'near'} ${road.id ?? road.index}·${road.ref}${road.name ? ` (${road.name})` : ''}` : '') +
      `  elev ${surfaceYOf(car).toFixed(1)}m  hdg ${Math.round(bearing)}°`;
  }

  async function copy() {
    const original = 'COPY';
    try {
      await navigator.clipboard.writeText(summary);
      copyBtn.textContent = 'COPIED';
    } catch {
      // Insecure context / denied permission — show it so it can be selected
      // by hand rather than silently doing nothing.
      console.log('[hud]', summary);
      copyBtn.textContent = 'SEE CONSOLE';
    }
    setTimeout(() => { copyBtn.textContent = original; }, 1200);
  }

  function setCollapsed(v) {
    collapsed = v;
    panel.classList.toggle('collapsed', collapsed);
  }

  panel.querySelector('[data-a="map"]').addEventListener('click', () => onToggleMap?.());
  copyBtn.addEventListener('click', copy);
  panel.addEventListener('click', (e) => {
    // Clicking the collapsed pill expands it again.
    if (collapsed && !e.target.closest('button')) setCollapsed(false);
  });

  const onKey = (e) => {
    if (e.repeat || e.target instanceof HTMLInputElement) return;
    if (e.code === 'KeyC') setCollapsed(!collapsed);
  };
  window.addEventListener('keydown', onKey);

  function dispose() {
    window.removeEventListener('keydown', onKey);
    panel.remove();
    style.remove();
  }

  return { update, dispose };
}
