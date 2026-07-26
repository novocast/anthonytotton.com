#!/usr/bin/env node
/**
 * check-gradient.mjs — sample the height field and the baked road network,
 * and report the worst slopes in each (task 14 Part A/D).
 *
 * Two checks:
 *   1. TERRAIN: walk a grid over the drivable world and report the steepest
 *      |grad h| found and where. This is the check that matters for whether
 *      the escarpment reads as a proper scarp (task 14 targets ~36% peak)
 *      without accidentally creating a local cliff anywhere else.
 *   2. ROADS: walk every baked road's polyline (src/roads.data.json) and
 *      report the steepest rise/run between consecutive points, per road.
 *      This is the number that actually matters for drivability — anything
 *      over ~14% is going to feel wrong, anything over ~20% will trap the car.
 *
 * Imports ONLY src/heightfield.js (no three.js, no DOM) so this runs under
 * plain `node` — see that file's doc comment. Written for task 14 and kept
 * around: task 22 (re-routing roads) needs the exact same check.
 *
 * Exit code is non-zero if the terrain exceeds TERRAIN_FAIL or any road
 * exceeds ROAD_FAIL, so this can gate CI/dev workflows later if desired.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  terrainHeight, groundHeight, onCrossingCorridor, quayWeight,
  bridgeSurfaceHeight, BRIDGES,
} from '../src/heightfield.js';

// Bridges, viaducts and the quayside retaining wall are DELIBERATELY
// near-vertical at their edges (a bridge deck has to drop steeply to the
// water it crosses; the quay has a proper harbour wall) — that is task 12/13
// territory, already solved there, and not what this check is for. Exclude
// those corridors from both sweeps below so a structure's intentional cliff
// doesn't drown out (or get mistaken for) an actual terrain/road problem.
function isStructure(x, z) {
  if (onCrossingCorridor(x, z, 10)) return true; // a little past the modelled edge
  // quayWeight's own inward transition is a deliberate ~2m harbour-wall face —
  // sharper than the gradient sample's EPS window, so check a small
  // neighbourhood rather than just the exact point, or the wall's edge slips
  // through between grid samples.
  const pad = 6;
  return (
    quayWeight(x, z) > 0 ||
    quayWeight(x - pad, z) > 0 || quayWeight(x + pad, z) > 0 ||
    quayWeight(x, z - pad) > 0 || quayWeight(x, z + pad) > 0
  );
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const ROADS_JSON = resolve(ROOT, 'src/roads.data.json');

// ── Thresholds ───────────────────────────────────────────────────────────────
const TERRAIN_WARN = 0.40; // 40% — "done when" ceiling for the terrain itself
const TERRAIN_FAIL = 0.45; // matches the task 14 Part A "fail loudly" note
const ROAD_WARN = 0.14;    // anything over this "is going to feel wrong to drive"
const ROAD_FAIL = 0.20;    // anything over this "will trap the car"

// ── Terrain grid sweep ───────────────────────────────────────────────────────
// Domain: the whole drivable area plus a little margin, so the sweep also
// catches anything the road network doesn't visit. Resolution matched to the
// scale of the smallest deliberate feature (the brow, ~170m across) so we
// don't alias past it, while staying fast enough to run on every bake.
const GRID = { minX: -1100, maxX: 1100, minZ: -700, maxZ: 950, step: 4 };
const EPS = 2; // central-difference step for the gradient sample, in metres

function gradientAt(x, z) {
  const hx = (terrainHeight(x + EPS, z) - terrainHeight(x - EPS, z)) / (2 * EPS);
  const hz = (terrainHeight(x, z + EPS) - terrainHeight(x, z - EPS)) / (2 * EPS);
  return Math.hypot(hx, hz);
}

function sweepTerrain() {
  let max = 0;
  let at = [0, 0];
  for (let x = GRID.minX; x <= GRID.maxX; x += GRID.step) {
    for (let z = GRID.minZ; z <= GRID.maxZ; z += GRID.step) {
      if (isStructure(x, z)) continue;
      const g = gradientAt(x, z);
      if (g > max) { max = g; at = [x, z]; }
    }
  }
  return { max, at };
}

// ── Road polyline sweep ──────────────────────────────────────────────────────
// Steepest consecutive-point rise/run per road, using the SAME terrainHeight()
// the baked tarmac itself rides on (roads.js drops every ribbon vertex onto
// terrainHeight), so this matches what the car actually drives, not just the
// raw ground under it.
function sweepRoad(road) {
  let max = 0;
  let at = road.points[0] ?? [0, 0];
  const pts = road.points;
  // Sample the surface the car will ACTUALLY drive on. Only roads the bake
  // classified as bridge crossings (`deck: true`) ride the deck-inclusive
  // terrainHeight; every other road rides the ground and passes under. Measuring
  // everything with terrainHeight — as this script originally did — silently
  // flatters any road that merely clips a bridge corridor, because the deck
  // blend hides whatever the real ground does underneath it.
  // Must mirror heightFnFor() in src/roads.js exactly, including the per-road
  // corridor subset (road.deckBridges) — otherwise this script measures a
  // different surface from the one the road is actually built on. That is not a
  // theoretical mismatch: measuring road 1 against ALL corridors reported 548%
  // at (-17, -45), where it clips the main bridge's taper band by the quay, but
  // road 1 only carries the far-west crossing and is built at grade there.
  const h = !road.deck
    ? groundHeight
    : !road.deckBridges || !road.deckBridges.length
        ? terrainHeight
        : (x, z) => bridgeSurfaceHeight(x, z, road.deckBridges.map((i) => BRIDGES[i]));
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    // NOTE: deliberately NOT skipping isStructure() here, unlike the terrain
    // sweep. A structure's own edge being vertical is fine and expected; a ROAD
    // that runs over that edge is a hole the car falls into, and skipping those
    // segments hid exactly that (a quayside street diving into the channel under
    // the bridge measured 0.0% while really being ~190%). Roads get measured
    // wherever the author put them.
    const run = Math.hypot(bx - ax, bz - az);
    if (run < 1e-3) continue;
    const rise = Math.abs(h(bx, bz) - h(ax, az));
    const grade = rise / run;
    if (grade > max) { max = grade; at = [(ax + bx) / 2, (az + bz) / 2]; }
  }
  return { max, at };
}

// ── Run ──────────────────────────────────────────────────────────────────────
let roadsData = { roads: [] };
try {
  roadsData = JSON.parse(readFileSync(ROADS_JSON, 'utf8'));
} catch {
  console.warn(`[check-gradient] Cannot read ${ROADS_JSON} — run "npm run bake" first. Skipping road check.`);
}

let hardFail = false;

console.log('[check-gradient] roads:');
roadsData.roads.forEach((road, i) => {
  const { max, at } = sweepRoad(road);
  const pct = (max * 100).toFixed(1);
  const label = `${road.class ?? 'unclassed'}${road.deck ? ', deck' : ''}`;
  let status = 'OK';
  if (max > ROAD_FAIL) { status = 'FAIL'; hardFail = true; }
  else if (max > ROAD_WARN) { status = 'WARN'; }
  console.log(
    `[check-gradient] road ${i} (${label}): max ${pct}% at (${at[0].toFixed(0)}, ${at[1].toFixed(0)})   ${status}`,
  );
});

const terrain = sweepTerrain();
const terrainPct = (terrain.max * 100).toFixed(1);
let terrainStatus = 'OK';
if (terrain.max > TERRAIN_FAIL) { terrainStatus = 'FAIL'; hardFail = true; }
else if (terrain.max > TERRAIN_WARN) { terrainStatus = 'WARN'; }
console.log(
  `[check-gradient] TERRAIN max slope ${terrainPct}% at (${terrain.at[0].toFixed(0)}, ${terrain.at[1].toFixed(0)})   ${terrainStatus}`,
);

if (hardFail) {
  console.error(`[check-gradient] FAIL: terrain exceeded ${(TERRAIN_FAIL * 100).toFixed(0)}% or a road exceeded ${(ROAD_FAIL * 100).toFixed(0)}%.`);
  process.exitCode = 1;
} else {
  console.log('[check-gradient] all checks within bounds.');
}
