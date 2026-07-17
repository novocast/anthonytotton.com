#!/usr/bin/env node
/**
 * bake-roads.mjs — turn design/roads.svg into src/roads.data.json.
 *
 * This is a build-time DESIGN TOOL. It reads the hand/editor-authored SVG,
 * samples every road path into world-space polylines (carrying stroke-width as
 * the road width), and records every <circle data-link="..."> as a sky-link
 * anchor. The app never parses SVG at runtime — it just imports the JSON.
 *
 * Zero dependencies on purpose, so it runs anywhere `node` does. It parses the
 * subset of SVG that vector editors emit for line work: <path> (M/L/H/V/C/S/Q/T/
 * Z + a rough A), <polyline>, <line>, <circle>, and translate/scale/rotate/
 * matrix transforms on any ancestor group.
 *
 * See design/roads.svg for the coordinate conventions.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SRC = resolve(ROOT, 'design/roads.svg');
const OUT = resolve(ROOT, 'src/roads.data.json');

/** Keep sampled points at least this far apart (world units) to trim fat. */
const MIN_SPACING = 1.5;

/** Global multiplier applied to every road width (wider, more generous roads). */
const ROAD_WIDTH_SCALE = 1.5;

// ── 2×3 affine matrices: [a, b, c, d, e, f] maps (x,y)→(ax+cy+e, bx+dy+f) ────
const IDENTITY = [1, 0, 0, 1, 0, 0];

function matMul(m1, m2) {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** Average linear scale of a matrix — used to scale stroke-width. */
function matScale(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  return Math.sqrt(Math.abs(det)) || 1;
}

function parseTransform(str) {
  if (!str) return IDENTITY;
  let m = IDENTITY;
  const re = /(\w+)\s*\(([^)]*)\)/g;
  let match;
  while ((match = re.exec(str))) {
    const fn = match[1];
    const n = match[2].split(/[\s,]+/).map(Number).filter((v) => !Number.isNaN(v));
    let t = IDENTITY;
    if (fn === 'translate') t = [1, 0, 0, 1, n[0] || 0, n[1] || 0];
    else if (fn === 'scale') t = [n[0] || 1, 0, 0, n.length > 1 ? n[1] : n[0] || 1, 0, 0];
    else if (fn === 'matrix') t = [n[0], n[1], n[2], n[3], n[4], n[5]];
    else if (fn === 'rotate') {
      const rad = ((n[0] || 0) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = [cos, sin, -sin, cos, 0, 0];
      if (n.length >= 3) {
        t = matMul([1, 0, 0, 1, n[1], n[2]], matMul(rot, [1, 0, 0, 1, -n[1], -n[2]]));
      } else t = rot;
    } else if (fn === 'skewX') t = [1, 0, Math.tan(((n[0] || 0) * Math.PI) / 180), 1, 0, 0];
    else if (fn === 'skewY') t = [1, Math.tan(((n[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
    m = matMul(m, t);
  }
  return m;
}

// ── Attribute helpers ───────────────────────────────────────────────────────
function parseAttrs(attrStr) {
  const attrs = {};
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr))) attrs[m[1]] = m[3] !== undefined ? m[3] : m[4];
  return attrs;
}

function styleValue(style, prop) {
  if (!style) return undefined;
  const m = style.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));
  return m ? m[1].trim() : undefined;
}

function strokeWidthOf(attrs) {
  const raw = styleValue(attrs.style, 'stroke-width') ?? attrs['stroke-width'];
  const w = parseFloat(raw);
  return Number.isFinite(w) ? w : 1;
}

// ── Path data sampling (De Casteljau for beziers) ────────────────────────────
function bezier(p0, p1, p2, p3, t) {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return [
    w0 * p0[0] + w1 * p1[0] + w2 * p2[0] + w3 * p3[0],
    w0 * p0[1] + w1 * p1[1] + w2 * p2[1] + w3 * p3[1],
  ];
}
function quad(p0, p1, p2, t) {
  const u = 1 - t;
  return [
    u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
    u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
  ];
}
function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}
function stepsFor(chordLen) {
  return Math.min(60, Math.max(6, Math.ceil(chordLen / 2)));
}

/** Parse an SVG path `d` string into one or more polylines (subpaths). */
function samplePath(d) {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [];
  let i = 0;
  const nextNum = () => parseFloat(tokens[i++]);
  const subpaths = [];
  let pts = [];
  let cur = [0, 0];
  let start = [0, 0];
  let prevCtrl = null; // for S/T smoothing
  let cmd = '';

  const push = (p) => {
    pts.push(p);
    cur = p;
  };

  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) {
      cmd = tokens[i++];
    }
    const rel = cmd === cmd.toLowerCase();
    const base = rel ? cur : [0, 0];
    const C = cmd.toUpperCase();

    if (C === 'M') {
      const p = [base[0] + nextNum(), base[1] + nextNum()];
      if (pts.length) subpaths.push(pts);
      pts = [];
      push(p);
      start = p;
      prevCtrl = null;
      cmd = rel ? 'l' : 'L'; // subsequent implicit coords are line-tos
    } else if (C === 'L') {
      push([base[0] + nextNum(), base[1] + nextNum()]);
      prevCtrl = null;
    } else if (C === 'H') {
      push([base[0] + nextNum(), cur[1]]);
      prevCtrl = null;
    } else if (C === 'V') {
      push([cur[0], base[1] + nextNum()]);
      prevCtrl = null;
    } else if (C === 'C' || C === 'S') {
      let c1;
      if (C === 'C') {
        c1 = [base[0] + nextNum(), base[1] + nextNum()];
      } else {
        c1 = prevCtrl ? [2 * cur[0] - prevCtrl[0], 2 * cur[1] - prevCtrl[1]] : cur;
      }
      const c2 = [base[0] + nextNum(), base[1] + nextNum()];
      const end = [base[0] + nextNum(), base[1] + nextNum()];
      const n = stepsFor(dist(cur, c1) + dist(c1, c2) + dist(c2, end));
      const p0 = cur;
      for (let s = 1; s <= n; s++) push(bezier(p0, c1, c2, end, s / n));
      prevCtrl = c2;
    } else if (C === 'Q' || C === 'T') {
      let c1;
      if (C === 'Q') {
        c1 = [base[0] + nextNum(), base[1] + nextNum()];
      } else {
        c1 = prevCtrl ? [2 * cur[0] - prevCtrl[0], 2 * cur[1] - prevCtrl[1]] : cur;
      }
      const end = [base[0] + nextNum(), base[1] + nextNum()];
      const n = stepsFor(dist(cur, c1) + dist(c1, end));
      const p0 = cur;
      for (let s = 1; s <= n; s++) push(quad(p0, c1, end, s / n));
      prevCtrl = c1;
    } else if (C === 'A') {
      // Rough approximation: read the 7 arc params, sample a circular-ish arc
      // between endpoints. Good enough for gentle road curves; prefer beziers.
      const rx = Math.abs(nextNum());
      const ry = Math.abs(nextNum());
      nextNum(); // x-axis-rotation (ignored in this approximation)
      nextNum(); // large-arc-flag
      const sweep = nextNum();
      const end = [base[0] + nextNum(), base[1] + nextNum()];
      const p0 = cur;
      const chord = dist(p0, end);
      const n = stepsFor(chord + (rx + ry));
      const mid = [(p0[0] + end[0]) / 2, (p0[1] + end[1]) / 2];
      const bulge = (Math.max(rx, ry) - chord / 2) * (sweep ? 1 : -1);
      const nx = -(end[1] - p0[1]) / (chord || 1);
      const ny = (end[0] - p0[0]) / (chord || 1);
      const ctrl = [mid[0] + nx * bulge, mid[1] + ny * bulge];
      for (let s = 1; s <= n; s++) push(quad(p0, ctrl, end, s / n));
      prevCtrl = null;
    } else if (C === 'Z') {
      push([start[0], start[1]]);
      prevCtrl = null;
    } else {
      i++; // unknown token; skip defensively
    }
  }
  if (pts.length) subpaths.push(pts);
  return subpaths;
}

// ── Decimate: drop points closer than MIN_SPACING, keep ends ─────────────────
function decimate(points) {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let k = 1; k < points.length - 1; k++) {
    if (dist(points[k], out[out.length - 1]) >= MIN_SPACING) out.push(points[k]);
  }
  out.push(points[points.length - 1]);
  return out;
}

// ── Walk the SVG, maintaining a transform stack across <g>/<svg>/<a> ─────────
function bake(svg) {
  const cleaned = svg
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '');

  const roads = [];
  const links = [];
  const stack = [IDENTITY];
  const containers = new Set(['svg', 'g', 'a', 'switch']);
  const tagRe = /<(\/?)([a-zA-Z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let t;

  const roundPt = ([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];

  const addPolyline = (rawPts, ctm, width) => {
    const world = rawPts.map(([x, y]) => applyMat(ctm, x, y));
    const pts = decimate(world).map(roundPt);
    const w = width * ROAD_WIDTH_SCALE;
    if (pts.length >= 2) roads.push({ width: Math.round(w * 1000) / 1000, points: pts });
  };

  while ((t = tagRe.exec(cleaned))) {
    const closing = t[1] === '/';
    const name = t[2].toLowerCase();
    const attrs = parseAttrs(t[3]);
    const selfClose = t[4] === '/';
    const ctmTop = stack[stack.length - 1];

    if (closing) {
      if (containers.has(name) && stack.length > 1) stack.pop();
      continue;
    }

    const ownCtm = matMul(ctmTop, parseTransform(attrs.transform));

    if (containers.has(name)) {
      if (!selfClose) stack.push(ownCtm);
      continue;
    }

    if (name === 'path' && attrs.d) {
      const width = strokeWidthOf(attrs) * matScale(ownCtm);
      for (const sub of samplePath(attrs.d)) addPolyline(sub, ownCtm, width);
    } else if (name === 'polyline' && attrs.points) {
      const nums = attrs.points.split(/[\s,]+/).map(Number).filter((v) => !Number.isNaN(v));
      const raw = [];
      for (let k = 0; k + 1 < nums.length; k += 2) raw.push([nums[k], nums[k + 1]]);
      addPolyline(raw, ownCtm, strokeWidthOf(attrs) * matScale(ownCtm));
    } else if (name === 'line') {
      const raw = [
        [parseFloat(attrs.x1) || 0, parseFloat(attrs.y1) || 0],
        [parseFloat(attrs.x2) || 0, parseFloat(attrs.y2) || 0],
      ];
      addPolyline(raw, ownCtm, strokeWidthOf(attrs) * matScale(ownCtm));
    } else if (name === 'circle' && attrs['data-link']) {
      const [x, z] = applyMat(ownCtm, parseFloat(attrs.cx) || 0, parseFloat(attrs.cy) || 0);
      links.push({
        label: attrs['data-link'],
        x: Math.round(x * 1000) / 1000,
        z: Math.round(z * 1000) / 1000,
      });
    }
  }

  // Overall bounds (roads + links) — handy for fitting the minimap.
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  const track = (x, z) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  };
  for (const r of roads) for (const [x, z] of r.points) track(x, z);
  for (const l of links) track(l.x, l.z);
  if (!Number.isFinite(minX)) {
    minX = maxX = minZ = maxZ = 0;
  }

  return { bounds: { minX, minZ, maxX, maxZ }, roads, links };
}

// ── Run ──────────────────────────────────────────────────────────────────────
let svg;
try {
  svg = readFileSync(SRC, 'utf8');
} catch {
  console.error(`[bake-roads] Cannot read ${SRC}. Nothing to bake.`);
  process.exit(1);
}

const data = bake(svg);
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(data, null, 2) + '\n');

const totalPts = data.roads.reduce((n, r) => n + r.points.length, 0);
console.log(
  `[bake-roads] ${data.roads.length} roads (${totalPts} pts), ` +
    `${data.links.length} link anchors -> src/roads.data.json`,
);
if (data.links.length === 0) {
  console.warn('[bake-roads] WARNING: no <circle data-link="..."> anchors found.');
}
