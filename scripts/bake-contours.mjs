#!/usr/bin/env node
/**
 * bake-contours.mjs — draw the terrain's topography into design/roads.svg as a
 * reference layer, so roads can be authored in Illustrator with the altitude in
 * mind instead of guessed at and then discovered to be a 38% cliff.
 *
 * Reads the SAME height field the world is built from (src/heightfield.js, which
 * is deliberately three.js-free) and marching-squares its iso-lines, then writes
 * them into the SVG as a `<g id="contours" data-ignore="1">` layer:
 *
 *   - minor contours every CONTOUR_MINOR metres, hairline
 *   - index contours every CONTOUR_MAJOR metres, heavier, with height labels
 *   - the waterline (WATER_Y) as its own distinct blue line
 *
 * The layer carries `data-ignore` so scripts/bake-roads.mjs skips it — WITHOUT
 * that the contour polylines would be baked as tarmac. bake-roads also skips any
 * group whose id starts with "contour", as a belt-and-braces guard in case
 * Illustrator drops the data attribute on a round-trip.
 *
 * Idempotent: re-running replaces the existing contour layer rather than
 * stacking a second copy. Run it again after any change to the height field:
 *
 *     npm run contours
 *
 * The layer is inserted as the FIRST child of the <svg> so it sits at the bottom
 * of Illustrator's layer stack, under the roads. Lock/hide it in Illustrator as
 * you like — that only adds attributes this script overwrites next run.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  terrainHeight, WATER_Y, riverHalfWidth, RIVER_CENTERLINE, quayInner, QUAY_WIDTH,
} from '../src/heightfield.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SVG_PATH = resolve(ROOT, 'design/roads.svg');

// ── Tuning ───────────────────────────────────────────────────────────────────
const CONTOUR_MINOR = 10;   // metres between hairline contours
const CONTOUR_MAJOR = 50;   // metres between labelled index contours
const GRID_STEP = 8;        // world-metre sampling step for marching squares
const SIMPLIFY_TOL = 1.6;   // Douglas-Peucker tolerance, world metres
const MIN_RING_PTS = 4;     // drop contour fragments shorter than this

/** Pull the world-origin marker out of the SVG so contours land on the same
 *  coordinate frame the roads are baked in (bake-roads recenters on this). */
function findOrigin(svg) {
  const m = svg.match(/<circle[^>]*data-origin[^>]*>/);
  if (!m) throw new Error('no <circle data-origin> marker in the SVG — cannot align contours');
  const cx = parseFloat(m[0].match(/\scx="([-\d.]+)"/)?.[1] ?? 'NaN');
  const cy = parseFloat(m[0].match(/\scy="([-\d.]+)"/)?.[1] ?? 'NaN');
  if (Number.isNaN(cx) || Number.isNaN(cy)) throw new Error('data-origin marker has no usable cx/cy');
  return { cx, cy };
}

function findViewBox(svg) {
  const m = svg.match(/viewBox="([-\d.\s]+)"/);
  if (!m) throw new Error('no viewBox on the <svg> element');
  const [x, y, w, h] = m[1].trim().split(/\s+/).map(Number);
  return { x, y, w, h };
}

// ── Marching squares ─────────────────────────────────────────────────────────
// Emits unordered segments for one iso-level, then stitches them into polylines.
function isoSegments(H, cols, rows, level) {
  const segs = [];
  const at = (c, r) => H[r * cols + c];
  // Interpolate the crossing point along an edge between two corner samples.
  const lerp = (a, b) => (level - a) / (b - a);

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const tl = at(c, r), tr = at(c + 1, r), br = at(c + 1, r + 1), bl = at(c, r + 1);
      let idx = 0;
      if (tl > level) idx |= 8;
      if (tr > level) idx |= 4;
      if (br > level) idx |= 2;
      if (bl > level) idx |= 1;
      if (idx === 0 || idx === 15) continue;

      // Edge midpoints in cell-local [0,1] coords.
      const top = [c + lerp(tl, tr), r];
      const right = [c + 1, r + lerp(tr, br)];
      const bottom = [c + lerp(bl, br), r + 1];
      const left = [c, r + lerp(tl, bl)];

      // Saddle cases (5, 10) get split into two segments; ambiguity resolved by
      // the cell's average, which is the standard, artefact-free choice.
      const avg = (tl + tr + br + bl) / 4;
      switch (idx) {
        case 1: case 14: segs.push([left, bottom]); break;
        case 2: case 13: segs.push([bottom, right]); break;
        case 3: case 12: segs.push([left, right]); break;
        case 4: case 11: segs.push([top, right]); break;
        case 6: case 9:  segs.push([top, bottom]); break;
        case 7: case 8:  segs.push([left, top]); break;
        case 5:
          if (avg > level) { segs.push([left, top]); segs.push([bottom, right]); }
          else { segs.push([left, bottom]); segs.push([top, right]); }
          break;
        case 10:
          if (avg > level) { segs.push([top, right]); segs.push([left, bottom]); }
          else { segs.push([left, top]); segs.push([bottom, right]); }
          break;
      }
    }
  }
  return segs;
}

/** Stitch unordered segments into polylines by matching shared endpoints. */
function stitch(segs) {
  const key = ([x, y]) => `${Math.round(x * 64)},${Math.round(y * 64)}`;
  const ends = new Map(); // endpoint key -> list of segment indices
  segs.forEach((s, i) => {
    for (const p of s) {
      const k = key(p);
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push(i);
    }
  });
  const used = new Uint8Array(segs.length);
  const lines = [];

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const line = [segs[i][0], segs[i][1]];
    // Extend from both ends until nothing matches.
    for (const dir of [1, 0]) {
      for (;;) {
        const tip = dir ? line[line.length - 1] : line[0];
        const cand = (ends.get(key(tip)) ?? []).find((j) => !used[j]);
        if (cand === undefined) break;
        used[cand] = 1;
        const [a, b] = segs[cand];
        const next = key(a) === key(tip) ? b : a;
        if (dir) line.push(next); else line.unshift(next);
      }
    }
    if (line.length >= MIN_RING_PTS) lines.push(line);
  }
  return lines;
}

/** Douglas-Peucker, so the SVG stays editable instead of being point soup. */
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const [sx, sy] = pts[s], [ex, ey] = pts[e];
    const dx = ex - sx, dy = ey - sy;
    const len = Math.hypot(dx, dy) || 1e-9;
    let worst = -1, wi = -1;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs((pts[i][0] - sx) * dy - (pts[i][1] - sy) * dx) / len;
      if (d > worst) { worst = d; wi = i; }
    }
    if (worst > tol && wi > 0) { keep[wi] = 1; stack.push([s, wi], [wi, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ── Build ────────────────────────────────────────────────────────────────────
const svg = readFileSync(SVG_PATH, 'utf8');
const { cx: ox, cy: oy } = findOrigin(svg);
const vb = findViewBox(svg);

// Sample the height field across the whole canvas, in world coords.
const wMinX = vb.x - ox, wMinZ = vb.y - oy;
const cols = Math.floor(vb.w / GRID_STEP) + 1;
const rows = Math.floor(vb.h / GRID_STEP) + 1;
const H = new Float32Array(cols * rows);
let lo = Infinity, hi = -Infinity;
for (let r = 0; r < rows; r++) {
  const wz = wMinZ + r * GRID_STEP;
  for (let c = 0; c < cols; c++) {
    const h = terrainHeight(wMinX + c * GRID_STEP, wz);
    H[r * cols + c] = h;
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
}
console.log(`[bake-contours] sampled ${cols}x${rows} @ ${GRID_STEP}m — heights ${lo.toFixed(1)} .. ${hi.toFixed(1)}m`);

// Cell/grid coords -> SVG user units.
const toSvg = ([c, r]) => [
  +(vb.x + c * GRID_STEP).toFixed(1),
  +(vb.y + r * GRID_STEP).toFixed(1),
];

function levelPolylines(level) {
  return stitch(isoSegments(H, cols, rows, level))
    .map((l) => simplify(l, SIMPLIFY_TOL / GRID_STEP))
    .filter((l) => l.length >= 2);
}

const minor = [];
const major = [];
let labels = [];
const first = Math.ceil(lo / CONTOUR_MINOR) * CONTOUR_MINOR;
for (let lv = first; lv <= hi; lv += CONTOUR_MINOR) {
  const lines = levelPolylines(lv);
  if (!lines.length) continue;
  const isMajor = Math.abs(lv % CONTOUR_MAJOR) < 1e-6;
  for (const l of lines) {
    const pts = l.map(toSvg).map(([x, y]) => `${x},${y}`).join(' ');
    (isMajor ? major : minor).push(`      <polyline points="${pts}"/>`);
  }
  if (isMajor) {
    // Label the longest run at this level, mid-way along it.
    const longest = lines.reduce((a, b) => (b.length > a.length ? b : a));
    const [lx, ly] = toSvg(longest[Math.floor(longest.length / 2)]);
    labels.push(`      <text x="${lx}" y="${ly}">${lv}</text>`);
  }
}

// The water's edge and the quayside are the most useful reference lines of all
// when placing riverside roads, so they get their own layers.
//
// These are generated by OFFSETTING the river centreline, not by contouring.
// Contouring is the wrong tool here: the terrainHeight WATER_Y iso-line lives
// inside the ~2m quay-wall band (narrower than GRID_STEP, so marching squares
// steps straight over it and emits degenerate fragments — that bug is why the
// first authoring pass had no river to trace and a quay road ended up on the
// riverbed), and contouring the riverDistance field instead fragments on the
// creases where the nearest centreline segment changes. An offset curve of the
// centreline polyline is exact, cheap, and produces two clean editable lines.
const asPolyline = (pts) =>
  `      <polyline points="${pts.map(([x, z]) => `${+(x + ox).toFixed(1)},${+(z + oy).toFixed(1)}`).join(' ')}"/>`;

/**
 * One side of an offset curve of RIVER_CENTERLINE, `dist` metres out.
 *
 * `dist` may be a number or a function of the station's x — the channel edge and
 * the quay line both now sit at a distance that tapers along the river (see
 * riverHalfWidth in src/heightfield.js), so a constant would drift off the
 * water in the west and onto the bank in the east.
 * Each vertex is pushed along the average of its adjacent segment normals,
 * scaled by 1/cos(half the turn angle) so the offset distance is preserved
 * through bends (the standard miter offset).
 */
function offsetCentreline(dist, side) {
  const distAt = typeof dist === 'function' ? dist : () => dist;
  const C = RIVER_CENTERLINE;
  const out = [];
  for (let i = 0; i < C.length; i++) {
    const prev = C[i - 1] ?? C[i];
    const next = C[i + 1] ?? C[i];
    // Normals of the segments either side of this vertex (unit, pointing `side`).
    const nrm = ([ax, az], [bx, bz]) => {
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz) || 1;
      return [(-dz / len) * side, (dx / len) * side];
    };
    const a = i > 0 ? nrm(prev, C[i]) : nrm(C[i], next);
    const b = i < C.length - 1 ? nrm(C[i], next) : nrm(prev, C[i]);
    let mx = a[0] + b[0], mz = a[1] + b[1];
    const mlen = Math.hypot(mx, mz) || 1;
    mx /= mlen; mz /= mlen;
    // 1/cos(theta/2) via the dot of the miter direction with one segment normal.
    const cos = Math.max(0.35, mx * a[0] + mz * a[1]);
    const d = distAt(C[i][0]);
    out.push([C[i][0] + mx * (d / cos), C[i][1] + mz * (d / cos)]);
  }
  return out;
}

const bothSides = (dist) => [offsetCentreline(dist, 1), offsetCentreline(dist, -1)];

// Water's edge: riverDistance == riverHalfWidth(x). Nothing drivable goes inside.
const water = bothSides((x) => riverHalfWidth(x)).map(asPolyline);
// Centre of the flat quayside terrace — the line a quay-class road follows.
const quay = bothSides((x) => quayInner(x) + QUAY_WIDTH / 2).map(asPolyline);

const layer = `  <!-- Generated by scripts/bake-contours.mjs — do not hand-edit; re-run "npm run contours".
       data-ignore keeps bake-roads.mjs from baking these as tarmac. -->
  <g id="contours" data-ignore="1" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <g id="contours-minor" data-ignore="1" stroke="#9a8f7a" stroke-width="0.6" opacity="0.55">
${minor.join('\n')}
    </g>
    <g id="contours-major" data-ignore="1" stroke="#6f6350" stroke-width="1.4" opacity="0.8">
${major.join('\n')}
    </g>
    <!-- Water's edge. Nothing drivable belongs INSIDE this line. -->
    <g id="contours-water" data-ignore="1" stroke="#3f7fa8" stroke-width="2" opacity="0.95">
${water.join('\n')}
    </g>
    <!-- Centre of the flat quayside terrace: author quay-class roads along this. -->
    <g id="contours-quay" data-ignore="1" stroke="#c86a2a" stroke-width="1.6" opacity="0.9"
       stroke-dasharray="7 5">
${quay.join('\n')}
    </g>
    <g id="contours-labels" data-ignore="1" fill="#5e5343" stroke="none"
       font-family="Arial, sans-serif" font-size="11">
${labels.join('\n')}
    </g>
  </g>
`;

/**
 * Span of a previously-generated contour layer, or null. The closing tag has to
 * be found by DEPTH-COUNTING, not by regex: the layer contains nested <g>s, and
 * a lazy `</g>` match stops at the first inner one and shreds the file.
 */
function existingLayerSpan(s) {
  const open = s.search(/<g id="contours"[\s>]/);
  if (open < 0) return null;
  const tagRe = /<(\/?)g\b[^>]*?(\/?)>/g;
  tagRe.lastIndex = open;
  let depth = 0;
  let m;
  while ((m = tagRe.exec(s))) {
    if (m[2] === '/') continue;                    // self-closing <g/>: no depth change
    depth += m[1] === '/' ? -1 : 1;
    if (depth === 0) {
      let from = open;
      // Swallow our own generator comment above it, plus leading indent.
      const c = s.lastIndexOf('<!--', open);
      if (c >= 0 && s.slice(c, open).includes('bake-contours')) from = c;
      while (from > 0 && (s[from - 1] === ' ' || s[from - 1] === '\t')) from--;
      let to = m.index + m[0].length;
      if (s[to] === '\n') to++;
      return { from, to };
    }
  }
  throw new Error('contour layer has an unbalanced <g> — fix the SVG by hand');
}

// Replace an existing layer if present, else insert as the LAST child of <svg>,
// i.e. the TOP of Illustrator's layer stack. It has to sit on top: the `zones`
// layer is filled with opaque rects, so a contour layer underneath it is
// invisible over exactly the parts of the map you most need it for. Hairlines at
// <80% opacity read fine over the roads. Lock it in Illustrator and trace.
// Always REMOVE any previous layer and re-insert at the end, rather than
// substituting in place — otherwise a layer generated by an older version of
// this script keeps whatever (wrong) stacking position it had forever.
const span = existingLayerSpan(svg);
let base = svg;
if (span) {
  base = svg.slice(0, span.from) + svg.slice(span.to);
  console.log('[bake-contours] removed the previous contour layer');
}
const close = base.lastIndexOf('</svg>');
if (close < 0) throw new Error('no closing </svg>');
const out = base.slice(0, close) + layer + base.slice(close);
writeFileSync(SVG_PATH, out);
console.log('[bake-contours] contour layer written at the top of the stack');

console.log(
  `[bake-contours] ${minor.length} minor + ${major.length} index polylines every ` +
  `${CONTOUR_MINOR}m/${CONTOUR_MAJOR}m, ${water.length} waterline, ${labels.length} labels ` +
  `-> design/roads.svg`,
);
