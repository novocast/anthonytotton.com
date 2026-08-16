#!/usr/bin/env node
/**
 * render-roads.mjs — top-down debug render of src/roads.data.json to SVG
 * (task 22 Part A, item 3).
 *
 * Authoring a road network by editing control points in src/roads.source.js
 * and then driving the result to see if it worked is unworkably slow — a lap
 * of the escarpment descent alone takes a minute, and a bad junction only
 * shows up as the car snagging on a kerb 800m from where the edit was made.
 * This script closes that loop in under a second: bake, render, look at the
 * picture, edit, repeat. src/fullmap.js is the *runtime* equivalent of this
 * same idea (same JSON, same "north up, direct XZ projection" convention) but
 * it needs the app running in a browser and can't be diffed between commits;
 * this is its offline counterpart.
 *
 * SVG, not PNG: the repo's only dependency is three and its only devDependency
 * is vite — no image/canvas library is available or may be added, and SVG
 * needs none. It also happens to be the better format for this job: text
 * stays crisp at any zoom, and the output is diffable in git.
 *
 * Zero dependencies, on purpose, same as bake-roads.mjs and check-gradient.mjs
 * — this is plain-node build tooling, not app code.
 */
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { START_X, START_Z } from '../src/heightfield.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DATA_IN = resolve(ROOT, 'src/roads.data.json');
const SOURCE_IN = resolve(ROOT, 'src/roads.source.js');
const OUT = resolve(ROOT, 'design/roads-debug.svg');

if (!existsSync(DATA_IN)) {
  console.error('[render-roads] src/roads.data.json does not exist — run `node scripts/bake-roads.mjs` first.');
  process.exit(1);
}
// Staleness check, not a re-bake: this script only reads the JSON (per task
// 22 Part A, it must not touch src/), so it can't fix a stale bake itself —
// it can only warn that the picture may not match roads.source.js any more.
if (statSync(DATA_IN).mtimeMs < statSync(SOURCE_IN).mtimeMs) {
  console.warn('[render-roads] WARNING: src/roads.data.json is older than src/roads.source.js — run `node scripts/bake-roads.mjs` first.');
}

const data = JSON.parse(readFileSync(DATA_IN, 'utf8'));

// ── Colour ───────────────────────────────────────────────────────────────────
// `type` is the finer treatment (country_road, town_avenue, quay_road, ...),
// `class` the broad tier (arterial/street/lane/ridge/quay) — see the styleFor()
// comment in src/roads.js for why resolution order is type-then-class. The
// class palette here matches src/fullmap.js's CLASS_COLOR exactly, so a
// road's colour means the same thing in this tool and in the runtime map;
// the type palette adds a colour per treatment so e.g. a town_avenue reads
// differently from the town_road either side of it, without inventing a
// scheme unrelated to the class one it falls back to.
const CLASS_COLOR = {
  arterial: '#ffb454',
  street: '#7fc7ff',
  lane: '#c9d1e0',
  ridge: '#a8dd94',
  quay: '#83d0bd',
};
const TYPE_COLOR = {
  country_road: '#c9d1e0',
  town_road: '#7fc7ff',
  town_avenue: '#3a9bdc',
  town_dual_carriageway: '#2f7fc7',
  quay_road: '#83d0bd',
  bridge_road: '#ffb454',
  ridge_road: '#a8dd94',
  roundabout: '#ffd27f',
  industrial_road: '#d9a5ff',
};
const FALLBACK_COLOR = '#e0587a'; // an unrecognised class/type is a bug worth seeing
function colorFor(road) {
  return TYPE_COLOR[road.type] || CLASS_COLOR[road.class] || FALLBACK_COLOR;
}

// ── Layout ───────────────────────────────────────────────────────────────────
// The viewBox IS world space (metres), the same trick src/fullmap.js uses —
// so stroke-width can be set directly to a road's own metre width and read as
// "proportional to width at map scale" with no separate scale factor to keep
// in sync, and world-space aspect ratio falls out for free. North (-z) is up
// with no flip needed either, for the same reason fullmap.js gives: world Z
// maps directly onto svg y, and the most-negative z (furthest north) in the
// bounds is the smallest value, i.e. already the top of the viewBox.
const MARGIN = 100; // world metres of margin around the network bounds
const { minX, minZ, maxX, maxZ } = data.bounds;
const viewX = minX - MARGIN;
const viewZ = minZ - MARGIN;
const viewW = (maxX - minX) + 2 * MARGIN;
const viewH = (maxZ - minZ) + 2 * MARGIN;

// Pixel size is just for a sane default when the SVG is opened directly —
// the viewBox above is what actually determines what's drawn and where.
// wPerPx converts a "how many px should this be" design intent (dot radii,
// font sizes, stroke widths for non-road elements) into world units so it
// reads at a consistent size regardless of the network's physical extent.
const PX_LONG_EDGE = 1600;
const pxScale = PX_LONG_EDGE / Math.max(viewW, viewH);
const wPerPx = 1 / pxScale;
const svgW = Math.round(viewW * pxScale);
const svgH = Math.round(viewH * pxScale);

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const parts = [];
parts.push(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewX} ${viewZ} ${viewW} ${viewH}" ` +
    `width="${svgW}" height="${svgH}" font-family="monospace">`,
);
parts.push(`<rect x="${viewX}" y="${viewZ}" width="${viewW}" height="${viewH}" fill="#12141c" />`);

// ── Coordinate grid ──────────────────────────────────────────────────────────
// This is an authoring tool: being able to read a coordinate off it directly
// is the whole point of building it instead of eyeballing roads.source.js
// against the runtime map. Lines every 250m (matching the anti-pattern
// threshold in task 22 Part B — "any straight longer than ~250m" — so a
// glance at the grid spacing itself is a reminder of the target), origin
// marked distinctly, axis labelled every line.
const GRID = 250;
const gridFont = 11 * wPerPx;
const firstGX = Math.ceil(viewX / GRID) * GRID;
const firstGZ = Math.ceil(viewZ / GRID) * GRID;
parts.push('<g stroke="#2a2e3d" stroke-width="' + wPerPx * 1 + '">');
for (let x = firstGX; x <= viewX + viewW; x += GRID) {
  parts.push(`<line x1="${x}" y1="${viewZ}" x2="${x}" y2="${viewZ + viewH}" />`);
}
for (let z = firstGZ; z <= viewZ + viewH; z += GRID) {
  parts.push(`<line x1="${viewX}" y1="${z}" x2="${viewX + viewW}" y2="${z}" />`);
}
parts.push('</g>');
parts.push(`<g fill="#565b70" font-size="${gridFont}">`);
for (let x = firstGX; x <= viewX + viewW; x += GRID) {
  parts.push(`<text x="${x + 2 * wPerPx}" y="${viewZ + gridFont + 2 * wPerPx}">${x}</text>`);
}
for (let z = firstGZ; z <= viewZ + viewH; z += GRID) {
  parts.push(`<text x="${viewX + 2 * wPerPx}" y="${z - 2 * wPerPx}">${z}</text>`);
}
parts.push('</g>');
// Origin: a small crosshair, distinct from the grid dots below.
if (viewX <= 0 && 0 <= viewX + viewW && viewZ <= 0 && 0 <= viewZ + viewH) {
  const r = 6 * wPerPx;
  parts.push(
    `<g stroke="#8890a8" stroke-width="${1.5 * wPerPx}">` +
      `<line x1="${-r}" y1="0" x2="${r}" y2="0" />` +
      `<line x1="0" y1="${-r}" x2="0" y2="${r}" />` +
      '</g>' +
      `<text x="${r + 3 * wPerPx}" y="${-r}" fill="#8890a8" font-size="${gridFont}">(0, 0)</text>`,
  );
}

// ── Roads ────────────────────────────────────────────────────────────────────
for (const road of data.roads) {
  const d = road.points.map(([x, z], i) => `${i === 0 ? 'M' : 'L'}${x} ${z}`).join(' ');
  parts.push(
    `<path d="${d}" fill="none" stroke="${colorFor(road)}" stroke-width="${road.width}" ` +
      'stroke-linecap="round" stroke-linejoin="round" opacity="0.85" />',
  );
}

// ── One label per road ref, not per segment ─────────────────────────────────
// A single physical road (e.g. C1) is baked as several array entries laid end
// to end — bake-roads.mjs's assignRoadRefs() groups them by ref for exactly
// this reason. Labelling every entry would print "C1" seven times along one
// road; instead label once, at the midpoint of that ref's single longest
// segment (a reasonable stand-in for "near its midpoint" without needing to
// reconstruct the segments' drawn order, which the data doesn't record).
function polylineLength(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return len;
}
function midpointOf(points) {
  const total = polylineLength(points);
  const target = total / 2;
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const segLen = Math.hypot(bx - ax, bz - az);
    if (walked + segLen >= target) {
      const t = segLen < 1e-6 ? 0 : (target - walked) / segLen;
      return [ax + (bx - ax) * t, az + (bz - az) * t];
    }
    walked += segLen;
  }
  return points[points.length - 1];
}

const byRef = new Map();
data.roads.forEach((road, i) => {
  const ref = road.ref || `#${i}`;
  let entry = byRef.get(ref);
  if (!entry) byRef.set(ref, (entry = { longest: road, longestLen: -1 }));
  const len = polylineLength(road.points);
  if (len > entry.longestLen) { entry.longest = road; entry.longestLen = len; }
});

const labelFont = 15 * wPerPx;
parts.push(`<g font-size="${labelFont}" font-weight="bold" text-anchor="middle">`);
for (const [ref, entry] of byRef) {
  const [x, z] = midpointOf(entry.longest.points);
  const color = colorFor(entry.longest);
  // A dark halo behind the text (stroke on a duplicate, then fill) so the
  // label stays legible over whatever road colour or grid line sits behind it
  // — plain fill alone disappears against the lighter road colours.
  parts.push(
    `<text x="${x}" y="${z}" fill="none" stroke="#12141c" stroke-width="${3 * wPerPx}">${esc(ref)}</text>` +
      `<text x="${x}" y="${z}" fill="${color}">${esc(ref)}</text>`,
  );
}
parts.push('</g>');

// ── Junctions ────────────────────────────────────────────────────────────────
const junctionR = 4 * wPerPx;
parts.push(`<g fill="#ff5f7a" fill-opacity="0.75">`);
for (const j of data.junctions) {
  parts.push(`<circle cx="${j.x}" cy="${j.z}" r="${junctionR}" />`);
}
parts.push('</g>');

// ── Sky-link anchors ─────────────────────────────────────────────────────────
// These aren't roads or junctions — they're the site's navigation markers
// (src/roads.source.js's LINK_SOURCE) — so they get their own shape (a
// diamond) and a text label with the link's own name, not a ref.
const linkR = 9 * wPerPx;
const linkFont = 13 * wPerPx;
parts.push(`<g fill="#ffe58a" stroke="#8a6d1a" stroke-width="${1.5 * wPerPx}">`);
for (const link of data.links) {
  const { x, z } = link;
  parts.push(
    `<path d="M${x} ${z - linkR} L${x + linkR} ${z} L${x} ${z + linkR} L${x - linkR} ${z} Z" />`,
  );
}
parts.push('</g>');
parts.push(`<g font-size="${linkFont}" fill="#ffe58a" text-anchor="middle">`);
for (const link of data.links) {
  parts.push(`<text x="${link.x}" y="${link.z - linkR - 3 * wPerPx}">${esc(link.label)}</text>`);
}
parts.push('</g>');

// ── Car spawn ────────────────────────────────────────────────────────────────
const spawnR = 10 * wPerPx;
parts.push(
  `<g stroke="#ff3b7a" stroke-width="${2 * wPerPx}" fill="none">` +
    `<circle cx="${START_X}" cy="${START_Z}" r="${spawnR}" />` +
    `<line x1="${START_X - spawnR * 1.6}" y1="${START_Z}" x2="${START_X + spawnR * 1.6}" y2="${START_Z}" />` +
    `<line x1="${START_X}" y1="${START_Z - spawnR * 1.6}" x2="${START_X}" y2="${START_Z + spawnR * 1.6}" />` +
    '</g>' +
    `<text x="${START_X + spawnR + 3 * wPerPx}" y="${START_Z}" fill="#ff3b7a" ` +
    `font-size="${linkFont}" font-weight="bold">spawn</text>`,
);

// ── Legend ───────────────────────────────────────────────────────────────────
// Data-driven: lists only the class/type values actually present in this bake,
// so it never drifts out of sync with the palette above or claims a treatment
// exists that the network doesn't currently use.
const seen = new Map(); // key -> color, insertion order
for (const road of data.roads) {
  const key = road.type && TYPE_COLOR[road.type] ? road.type : road.class;
  if (!seen.has(key)) seen.set(key, colorFor(road));
}
seen.set('junction', '#ff5f7a');
seen.set('sky-link anchor', '#ffe58a');
seen.set('car spawn', '#ff3b7a');

const legendFont = 13 * wPerPx;
const legendPad = 10 * wPerPx;
const legendLineH = 20 * wPerPx;
const legendSwatch = 22 * wPerPx;
const legendX = viewX + viewW - 190 * wPerPx - legendPad;
const legendY = viewZ + legendPad;
const legendW = 190 * wPerPx;
const legendH = legendPad * 2 + legendLineH * seen.size;
parts.push(
  `<rect x="${legendX}" y="${legendY}" width="${legendW}" height="${legendH}" ` +
    'fill="#12141c" fill-opacity="0.9" stroke="#3a3f52" stroke-width="' + wPerPx + '" />',
);
let li = 0;
for (const [key, color] of seen) {
  const rowY = legendY + legendPad + li * legendLineH;
  parts.push(
    `<rect x="${legendX + legendPad}" y="${rowY + legendLineH / 2 - legendSwatch / 4}" ` +
      `width="${legendSwatch}" height="${legendSwatch / 2}" fill="${color}" />` +
      `<text x="${legendX + legendPad + legendSwatch + 6 * wPerPx}" y="${rowY + legendLineH / 2 + legendFont / 3}" ` +
      `fill="#c8ccd8" font-size="${legendFont}">${esc(key)}</text>`,
  );
  li += 1;
}

parts.push('</svg>');

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, parts.join('\n') + '\n');

console.log(
  `[render-roads] ${data.roads.length} roads (${byRef.size} refs), ${data.junctions.length} junctions, ` +
    `${data.links.length} links -> design/roads-debug.svg (${viewW.toFixed(0)}x${viewH.toFixed(0)}m view)`,
);
