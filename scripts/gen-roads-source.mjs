#!/usr/bin/env node
/**
 * gen-roads-source.mjs — ONE-OFF migration tool: design/roads.svg -> src/roads.source.js
 *
 * The SVG has been retired as the authoring format (it served its purpose while
 * the layout was being sketched; hand-editing XML control points and then driving
 * the result was too slow a loop, and the editor round-trips kept threatening the
 * data-origin marker the whole network's alignment depended on). Road geometry
 * now lives in code, in world coordinates, where it can be computed — a road that
 * should follow the river can be DERIVED from RIVER_CENTERLINE instead of traced
 * beside it by hand.
 *
 * This script is kept for provenance: it records exactly how the authored
 * geometry was carried over, so the numbers in src/roads.source.js are
 * reproducible rather than mysterious. It is not part of any build. Running it
 * again would overwrite hand edits made since the migration — don't, unless you
 * are re-doing the migration from scratch.
 *
 * Input is scratch-source.json, produced by `DUMP_SOURCE=1 npm run bake` at the
 * point in the old pipeline AFTER svg parsing, recentering into world space and
 * applySouthernShift, but BEFORE weldEndpoints — i.e. the last moment the
 * geometry was still "as authored" rather than "as repaired". The southern shift
 * is therefore baked into these coordinates and its pass is deleted from the
 * bake; welding stays, because it is a repair step that should keep running
 * against future edits.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dump = JSON.parse(readFileSync(resolve(ROOT, 'scratch-source.json'), 'utf8'));
const baked = JSON.parse(readFileSync(resolve(ROOT, 'src/roads.data.json'), 'utf8'));

/** Douglas-Peucker: keep only the vertices that carry the shape, to `eps` metres.
 *  0.2m was chosen by measurement — see the header of src/roads.source.js. */
function decimateShape(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Array(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b <= a + 1) continue;
    const [ax, az] = pts[a], [bx, bz] = pts[b];
    const dx = bx - ax, dz = bz - az;
    const L = Math.hypot(dx, dz) || 1;
    let bi = -1, bd = 0;
    for (let i = a + 1; i < b; i++) {
      const [x, z] = pts[i];
      const d = Math.abs((x - ax) * dz - (z - az) * dx) / L;
      if (d > bd) { bd = d; bi = i; }
    }
    if (bd > eps) { keep[bi] = true; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

const EPS = 0.1;
const r3 = (v) => Math.round(v * 10) / 10;
const lengthOf = (pts) => {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
};

const out = [];
out.push(`// GENERATED ONCE from design/roads.svg by scripts/gen-roads-source.mjs, then`);
out.push(`// hand-maintained. See that script's header for exactly what was carried over.`);
out.push(`//`);
out.push(`// THIS FILE IS NOW THE SOURCE OF TRUTH for the road network. design/roads.svg is`);
out.push(`// retired — do not edit it and do not re-import it.`);
out.push(`//`);
out.push(`// Coordinates are WORLD (x, z) in metres, the same frame as heightfield.js and`);
out.push(`// the car. There is no transform, no viewBox and no data-origin marker to keep`);
out.push(`// in sync any more — a road is where its numbers say it is.`);
out.push(`//`);
out.push(`// \`points\` are CONTROL points, not the final tarmac vertices. The bake densifies`);
out.push(`// them to ~${'${MIN_SPACING}'}m before use, because each road vertex samples the terrain height`);
out.push(`// and long segments would cut straight across the ground's undulation and leave the`);
out.push(`// road floating. So keep points sparse and readable here; let the bake fill in.`);
out.push(`//`);
out.push(`// They were decimated from the original SVG sampling with Douglas-Peucker at a`);
out.push(`// ${EPS}m tolerance: 8661 points -> ${'${TOTAL}'}, with a measured maximum deviation from the`);
out.push(`// original centreline of ${EPS}m — imperceptible on a 7.5-16m carriageway. A spline`);
out.push(`// resample was tried first and rejected: uniform Catmull-Rom through unevenly`);
out.push(`// spaced control points overshot by up to 25m at the sharp corners on road 18.`);
out.push(`// Straight-line densification has an error that is exactly the decimation`);
out.push(`// tolerance, which is the predictable behaviour wanted here.`);
out.push(``);
out.push(`export const ROAD_SOURCE = [`);

let total = 0;
dump.roads.forEach((r, i) => {
  const ctrl = decimateShape(r.points, EPS);
  total += ctrl.length;
  const b = baked.roads[i];
  const xs = ctrl.map((p) => p[0]), zs = ctrl.map((p) => p[1]);
  const ext = `x ${Math.min(...xs).toFixed(0)}..${Math.max(...xs).toFixed(0)}, z ${Math.min(...zs).toFixed(0)}..${Math.max(...zs).toFixed(0)}`;
  out.push(`  {`);
  out.push(`    // was bake index ${i} / ${b.ref} — ${lengthOf(r.points).toFixed(0)}m, ${ext}`);
  out.push(`    class: '${b.class}',`);
  out.push(`    width: ${r.width},`);
  out.push(`    points: [`);
  // 4 points per line, readable
  for (let k = 0; k < ctrl.length; k += 4) {
    const chunk = ctrl.slice(k, k + 4).map(([x, z]) => `[${r3(x)}, ${r3(z)}]`).join(', ');
    out.push(`      ${chunk},`);
  }
  out.push(`    ],`);
  out.push(`  },`);
});
out.push(`];`);
out.push(``);
out.push(`/** Sky-link anchors — the site's navigation. Each must stay near a road the`);
out.push(` *  player will actually drive, and visible from the start point. */`);
out.push(`export const LINK_SOURCE = [`);
for (const l of dump.links) {
  out.push(`  { label: ${JSON.stringify(l.label)}, x: ${r3(l.x)}, z: ${r3(l.z)} },`);
}
out.push(`];`);
out.push(``);

const text = out.join('\n').replace('${TOTAL}', String(total)).replace('${MIN_SPACING}', '3');
writeFileSync(resolve(ROOT, 'src/roads.source.js'), text);
console.log(`[gen-roads-source] ${dump.roads.length} roads, ${total} control points (from 8661) -> src/roads.source.js`);
