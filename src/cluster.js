/**
 * Analogue instrument cluster overlay (bottom-right).
 *
 * A rev counter + fuel gauge + speedometer laid out like a real dial cluster
 * (see cluster.webp for the reference this copies: two big sweep dials with
 * a small fuel gauge tucked in the gap between them), plus a digital
 * speed+gear readout dropped into that same gap so the analogue needles are
 * backed up by a number a casual driver can read at a glance. Click the
 * cluster to flip the speedometer between km/h and mph.
 *
 * RPM and gear are real simulation state now (see controls.js's torque-curve/
 * gear-ratio physics model) — this file just reads `car.userData.rpm` and
 * `car.userData.transmission` directly, plus displays the Auto/Manual mode
 * and flashes the gear digit on a shift. The fuel gauge is still cosmetic:
 * it drains on a simple distance-based model, not read back by physics —
 * in the same spirit as the tire smoke in tireEffects.js.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

// ── Layout (SVG user units; scaled to on-screen size via width/height) ──────
const VB_W = 420;
const VB_H = 190;
const CLUSTER_WIDTH_PX = 480; // on-screen width; height follows the viewBox aspect
const TACH_C = { x: 90, y: 122 };
const SPEEDO_C = { x: 330, y: 122 };
const DIAL_R = 75;
const FUEL_C = { x: 210, y: 54 };
const FUEL_R = 27;
const DIGI = { x: 210, y: 128, w: 92, h: 58 }; // digital readout box, centred

// Needle sweep: 0 at bottom-left, max at bottom-right, through the top.
const SWEEP_START = -125; // deg, clockwise from 12 o'clock
const SWEEP_END = 125;

const TACH_SCALE = { min: 0, max: 9, redFrom: 7, majorStep: 1, minorStep: 0.5, label: 'x1000/min' };
// Two speedometer scales to flip between on click. Both sized so the car's
// real top speed (44.4 m/s = 160 km/h = 99 mph) sits just into the red zone.
const KMH_SCALE = { min: 0, max: 180, redFrom: 150, majorStep: 20, minorStep: 10, label: 'km/h' };
const MPH_SCALE = { min: 0, max: 110, redFrom: 90, majorStep: 10, minorStep: 5, label: 'mph' };
const KMH_PER_MPH = 1.60934;

const SHIFT_FLASH_MS = 220;
const SHIFT_FLASH_COLOR = '#7CFC9A';
const GEAR_IDLE_COLOR = 'rgba(255,255,255,0.75)';
const MODE_COLOR = 'rgba(255,255,255,0.4)';

function el(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/** Point on a dial at `angleDeg` (0 = 12 o'clock, clockwise-positive). */
function polar(cx, cy, r, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return [cx + r * Math.sin(rad), cy - r * Math.cos(rad)];
}

/** Maps a gauge value to its needle angle across the shared sweep. */
function angleFor(value, min, max) {
  const t = Math.min(Math.max((value - min) / (max - min), 0), 1);
  return SWEEP_START + t * (SWEEP_END - SWEEP_START);
}

function arcPath(cx, cy, r, aStart, aEnd) {
  const [x1, y1] = polar(cx, cy, r, aStart);
  const [x2, y2] = polar(cx, cy, r, aEnd);
  const large = Math.abs(aEnd - aStart) > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function clearChildren(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/**
 * Builds one big sweep dial (tach or speedo): face + needle are fixed; the
 * scale (ticks, numbers, red zone, unit label) can be swapped at runtime via
 * `setScale`, which is how the speedometer flips between km/h and mph.
 */
function buildDial(svg, cx, cy) {
  const g = el('g');
  svg.appendChild(g);

  g.appendChild(el('circle', {
    cx, cy, r: DIAL_R + 6, fill: 'rgba(8,10,14,0.75)', stroke: 'rgba(255,255,255,0.12)', 'stroke-width': 1,
  }));
  g.appendChild(el('path', {
    d: arcPath(cx, cy, DIAL_R, SWEEP_START, SWEEP_END),
    fill: 'none', stroke: 'rgba(255,255,255,0.28)', 'stroke-width': 2, 'stroke-linecap': 'round',
  }));

  const scaleG = el('g');
  g.appendChild(scaleG);

  const needle = el('line', {
    x1: cx, y1: cy, x2: cx, y2: cy - DIAL_R + 12,
    stroke: '#e74c3c', 'stroke-width': 2.4, 'stroke-linecap': 'round',
  });
  g.appendChild(needle);
  g.appendChild(el('circle', { cx, cy, r: 5, fill: '#1a1a1a', stroke: 'rgba(255,255,255,0.4)', 'stroke-width': 1 }));

  let min = 0, max = 1;

  function setScale({ min: newMin, max: newMax, redFrom, majorStep, minorStep, label, fmt }) {
    min = newMin;
    max = newMax;
    clearChildren(scaleG);

    if (redFrom !== undefined) {
      scaleG.appendChild(el('path', {
        d: arcPath(cx, cy, DIAL_R, angleFor(redFrom, min, max), SWEEP_END),
        fill: 'none', stroke: '#c0392b', 'stroke-width': 3, 'stroke-linecap': 'round', opacity: 0.85,
      }));
    }

    for (let v = min; v <= max + 1e-6; v += minorStep) {
      const isMajor = Math.abs(Math.round(v / majorStep) * majorStep - v) < 1e-6;
      const a = angleFor(v, min, max);
      const [x1, y1] = polar(cx, cy, DIAL_R - (isMajor ? 10 : 6), a);
      const [x2, y2] = polar(cx, cy, DIAL_R - 1, a);
      scaleG.appendChild(el('line', {
        x1: x1.toFixed(2), y1: y1.toFixed(2), x2: x2.toFixed(2), y2: y2.toFixed(2),
        stroke: v >= (redFrom ?? Infinity) ? '#e74c3c' : 'rgba(255,255,255,0.85)',
        'stroke-width': isMajor ? 1.6 : 1,
      }));
      if (isMajor) {
        const [lx, ly] = polar(cx, cy, DIAL_R - 21, a);
        const t = el('text', {
          x: lx.toFixed(2), y: ly.toFixed(2), fill: 'rgba(255,255,255,0.82)',
          'font-size': 10, 'text-anchor': 'middle', 'dominant-baseline': 'middle',
        });
        t.textContent = fmt ? fmt(v) : String(v);
        scaleG.appendChild(t);
      }
    }

    const lbl = el('text', {
      x: cx, y: cy + DIAL_R * 0.42, fill: 'rgba(255,255,255,0.5)',
      'font-size': 9, 'text-anchor': 'middle', 'letter-spacing': '0.5px',
    });
    lbl.textContent = label;
    scaleG.appendChild(lbl);
  }

  return {
    setScale,
    setValue(v) {
      needle.setAttribute('transform', `rotate(${angleFor(v, min, max).toFixed(2)}, ${cx}, ${cy})`);
    },
  };
}

/** Small quarter-dial fuel gauge (E ... F), same needle convention as the big dials. */
function buildFuelGauge(svg) {
  const { x: cx, y: cy } = FUEL_C;
  const start = -55, end = 55;
  const g = el('g');
  svg.appendChild(g);

  g.appendChild(el('circle', {
    cx, cy, r: FUEL_R + 5, fill: 'rgba(8,10,14,0.75)', stroke: 'rgba(255,255,255,0.12)', 'stroke-width': 1,
  }));
  g.appendChild(el('path', {
    d: arcPath(cx, cy, FUEL_R, start, end),
    fill: 'none', stroke: 'rgba(255,255,255,0.28)', 'stroke-width': 2, 'stroke-linecap': 'round',
  }));
  g.appendChild(el('path', {
    d: arcPath(cx, cy, FUEL_R, start, start + (end - start) * 0.18),
    fill: 'none', stroke: '#c0392b', 'stroke-width': 2.5, 'stroke-linecap': 'round', opacity: 0.85,
  }));

  for (const [frac, label] of [[0, 'E'], [0.5, ''], [1, 'F']]) {
    const a = start + (end - start) * frac;
    const [x1, y1] = polar(cx, cy, FUEL_R - 5, a);
    const [x2, y2] = polar(cx, cy, FUEL_R - 1, a);
    g.appendChild(el('line', { x1: x1.toFixed(2), y1: y1.toFixed(2), x2: x2.toFixed(2), y2: y2.toFixed(2), stroke: 'rgba(255,255,255,0.85)', 'stroke-width': 1.4 }));
    if (label) {
      const [lx, ly] = polar(cx, cy, FUEL_R - 13, a);
      const t = el('text', { x: lx.toFixed(2), y: ly.toFixed(2), fill: 'rgba(255,255,255,0.75)', 'font-size': 8, 'text-anchor': 'middle', 'dominant-baseline': 'middle' });
      t.textContent = label;
      g.appendChild(t);
    }
  }

  const needle = el('line', {
    x1: cx, y1: cy, x2: cx, y2: cy - FUEL_R + 8,
    stroke: '#e74c3c', 'stroke-width': 2, 'stroke-linecap': 'round',
  });
  g.appendChild(needle);
  g.appendChild(el('circle', { cx, cy, r: 3.5, fill: '#1a1a1a', stroke: 'rgba(255,255,255,0.4)', 'stroke-width': 1 }));

  return {
    setLevel(frac01) {
      const a = start + (end - start) * Math.min(Math.max(frac01, 0), 1);
      needle.setAttribute('transform', `rotate(${a.toFixed(2)}, ${cx}, ${cy})`);
    },
  };
}

function buildDigitalReadout(svg) {
  const { x, y, w, h } = DIGI;
  const g = el('g');
  svg.appendChild(g);
  g.appendChild(el('rect', {
    x: x - w / 2, y: y - h / 2, width: w, height: h, rx: 6,
    fill: 'rgba(0,0,0,0.55)', stroke: 'rgba(255,255,255,0.14)', 'stroke-width': 1,
  }));

  const speedText = el('text', {
    x, y: y - 6, fill: '#7CFC9A', 'font-size': 26, 'font-weight': 700,
    'text-anchor': 'middle', 'dominant-baseline': 'middle',
    style: "font-family:'Segoe UI', system-ui, sans-serif; font-variant-numeric: tabular-nums;",
  });
  speedText.textContent = '0';
  g.appendChild(speedText);

  const unitText = el('text', {
    x, y: y + 12, fill: 'rgba(124,252,154,0.55)', 'font-size': 8.5,
    'text-anchor': 'middle', 'letter-spacing': '0.5px',
  });
  unitText.textContent = 'km/h';
  g.appendChild(unitText);

  const gearText = el('text', {
    x: x - 8, y: y + 24, fill: GEAR_IDLE_COLOR, 'font-size': 11, 'font-weight': 700,
    'text-anchor': 'middle',
  });
  gearText.textContent = 'N';
  g.appendChild(gearText);

  // Small Auto/Manual mode indicator beside the gear digit.
  const modeText = el('text', {
    x: x + 12, y: y + 24, fill: MODE_COLOR, 'font-size': 8, 'font-weight': 700,
    'text-anchor': 'middle',
  });
  modeText.textContent = 'A';
  g.appendChild(modeText);

  let disposed = false;
  let lastSeenShiftAt = 0;
  let flashTimer = null;

  return {
    set(speedValue, gear, unitLabel, mode, lastShiftAt) {
      speedText.textContent = String(Math.round(speedValue));
      unitText.textContent = unitLabel;
      gearText.textContent = gear;
      modeText.textContent = mode === 'manual' ? 'M' : 'A';

      // Flash the gear digit whenever a shift actually happened (real gear
      // changes now, driven by controls.js's transmission state machine —
      // not a display-only guess).
      if (lastShiftAt && lastShiftAt !== lastSeenShiftAt) {
        lastSeenShiftAt = lastShiftAt;
        gearText.setAttribute('fill', SHIFT_FLASH_COLOR);
        if (flashTimer) clearTimeout(flashTimer);
        flashTimer = setTimeout(() => {
          if (!disposed) gearText.setAttribute('fill', GEAR_IDLE_COLOR);
        }, SHIFT_FLASH_MS);
      }
    },
    dispose() {
      disposed = true;
      if (flashTimer) clearTimeout(flashTimer);
    },
  };
}

const IDLE_RPM = 0.9; // fallback shown before controls.js has written a real car.userData.rpm

/** Gear number/letter for the digital readout and tach-scale gear-band lookup. */
function gearLabel(gear) {
  if (gear === -1) return 'R';
  if (gear === 0) return 'N';
  return String(gear);
}

const PANEL_CSS = `
#cluster {
  position: fixed; right: 18px; bottom: 18px; z-index: 10;
  user-select: none; cursor: pointer;
}
#cluster svg { display: block; }
`;

/**
 * @returns {{ update(car: THREE.Object3D, dt: number): void, dispose(): void }}
 */
export function createCluster() {
  const style = document.createElement('style');
  style.textContent = PANEL_CSS;
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.id = 'cluster';
  document.body.appendChild(panel);

  const svg = el('svg', {
    width: CLUSTER_WIDTH_PX, height: (CLUSTER_WIDTH_PX * VB_H) / VB_W, viewBox: `0 0 ${VB_W} ${VB_H}`,
  });
  panel.appendChild(svg);

  const tach = buildDial(svg, TACH_C.x, TACH_C.y);
  tach.setScale(TACH_SCALE);
  const speedo = buildDial(svg, SPEEDO_C.x, SPEEDO_C.y);
  speedo.setScale(KMH_SCALE);
  const fuel = buildFuelGauge(svg);
  const digi = buildDigitalReadout(svg);

  // Fuel state is still cosmetic — see file header. Gear/RPM are real now,
  // read straight off car.userData each frame, no local easing/derivation.
  let distanceM = 0;
  let fuelLevel = 0.82; // starting tank level
  let mph = false; // toggled by clicking the cluster

  panel.addEventListener('click', () => {
    mph = !mph;
    speedo.setScale(mph ? MPH_SCALE : KMH_SCALE);
  });

  function update(car, dt = 1 / 60) {
    const speedMs = car.userData.speed ?? 0;
    const kmh = Math.abs(speedMs) * 3.6;
    const rpm = car.userData.rpm ?? IDLE_RPM;
    const trans = car.userData.transmission ?? { mode: 'auto', gear: 0, lastShiftAt: 0 };
    const gear = gearLabel(trans.gear);

    distanceM += Math.abs(speedMs) * dt;
    fuelLevel = Math.max(0.03, 0.82 - distanceM / 60000);

    const displaySpeed = mph ? kmh / KMH_PER_MPH : kmh;
    const scale = mph ? MPH_SCALE : KMH_SCALE;

    tach.setValue(rpm);
    speedo.setValue(Math.min(displaySpeed, scale.max));
    fuel.setLevel(fuelLevel);
    digi.set(displaySpeed, gear, scale.label, trans.mode, trans.lastShiftAt);
  }

  function dispose() {
    digi.dispose();
    panel.remove();
    style.remove();
  }

  return { update, dispose };
}
