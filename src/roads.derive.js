/**
 * Derived road geometry — roads whose shape is a CONSEQUENCE of the landscape
 * rather than a drawing.
 *
 * This is the main thing authoring roads in code buys over authoring them in
 * SVG. A road that is supposed to follow the river can be computed from
 * RIVER_CENTERLINE and the height field, so it stays correct when the river
 * moves; traced by hand beside it, it silently rots. Road 6 is the worked
 * example: hand-traced, it wandered between 2m and 44m of the channel edge,
 * which put it in the water at (-202, -184) and gave it a 49% gradient.
 *
 * Imports heightfield.js only. Nothing here imports roads.source.js, so there is
 * no cycle: heightfield -> roads.derive -> roads.source -> bake.
 */
import {
  RIVER_CENTERLINE,
  riverHalfWidth,
  riverBankRun,
  waterSurfaceY,
  groundHeight,
} from './heightfield.js';

/**
 * How far out from the river centreline the bank stands `above` metres over the
 * local water surface, at centreline station (cx, cz) along normal (nx, nz).
 *
 * Bisection rather than algebra on purpose. The bank's profile is a smoothstep
 * carve, but groundHeight() also folds in the rolling contour, the escarpment
 * and the quayside terrace blend — inverting all of that analytically would be a
 * second implementation of the height field that could drift from the real one.
 * The bank climbs monotonically outward by construction (that property is the
 * whole point of task 12's flat-bottomed channel), so bisection is exact enough
 * and always converges. 48 iterations over a <320m bracket lands well inside a
 * micrometre; the cost is irrelevant at build time.
 */
function offsetForHeightAboveWater(cx, cz, nx, nz, above) {
  const target = waterSurfaceY(cx) + above;
  const hw = riverHalfWidth(cx);
  let lo = hw;                                  // at the water's edge: below target
  let hi = hw + riverBankRun(cx) * 1.6;         // past the bank top: above target
  for (let k = 0; k < 48; k++) {
    const mid = (lo + hi) / 2;
    if (groundHeight(cx + nx * mid, cz + nz * mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Unit left-hand normal of the centreline at station `i`. */
function normalAt(i) {
  const prev = RIVER_CENTERLINE[i - 1] ?? RIVER_CENTERLINE[i];
  const next = RIVER_CENTERLINE[i + 1] ?? RIVER_CENTERLINE[i];
  let tx = next[0] - prev[0];
  let tz = next[1] - prev[1];
  const tl = Math.hypot(tx, tz) || 1;
  return [-tz / tl, tx / tl];
}

/**
 * A road following one bank of the river at a constant height above the water.
 *
 * Constant height above the water is what makes this work, and it is worth being
 * explicit about why it beats the obvious alternative of a constant offset from
 * the channel edge. The bank's width and steepness both taper along the river
 * (67m in the headwater to 194m at the estuary), so a fixed offset sits at a
 * different height on the bank at every station — it climbs and drops as the
 * valley changes shape. Solving for height instead makes the road a CONTOUR of
 * the valley, which is the first design principle in task 22 Part C: "a road
 * that changes direction to stay at one height looks and drives far better than
 * one that climbs and drops". Measured max gradient of the result: 1.3%.
 *
 * @param {object}   o
 * @param {'north'|'south'} o.bank        Which side of the river.
 * @param {number}   o.fromX             First centreline station x to include.
 * @param {number}   o.toX               Last centreline station x to include.
 * @param {number}   o.aboveWater        Metres above the local water surface.
 * @param {number[][]} [o.startAt]       Optional control point prepended, to tie
 *                                       the road onto whatever it joins.
 * @param {number[][]} [o.endAt]         Optional control point appended, ditto.
 * @returns {number[][]} control points, world (x, z)
 */
export function riverBankRoad({ bank, fromX, toX, aboveWater, startAt, endAt }) {
  const side = bank === 'north' ? -1 : 1;
  const pts = [];
  for (let i = 0; i < RIVER_CENTERLINE.length; i++) {
    const [cx, cz] = RIVER_CENTERLINE[i];
    if (cx < fromX || cx > toX) continue;
    const [lx, lz] = normalAt(i);
    // normalAt returns the LEFT normal (-tz, tx). The river runs broadly west to
    // east, so its left normal points +z, i.e. SOUTH in this world (the city sits
    // at z = -480). North is therefore the negated left normal — hence side = -1
    // for 'north'.
    const nx = lx * side;
    const nz = lz * side;
    const off = offsetForHeightAboveWater(cx, cz, nx, nz, aboveWater);
    pts.push([
      Math.round((cx + nx * off) * 10) / 10,
      Math.round((cz + nz * off) * 10) / 10,
    ]);
  }
  if (startAt) pts.unshift(startAt);
  if (endAt) pts.push(endAt);
  return pts;
}

/** Intersection point of segments a-b and c-d, or null if they don't cross. */
function segmentCross(a, b, c, d) {
  const rx = b[0] - a[0], rz = b[1] - a[1];
  const sx = d[0] - c[0], sz = d[1] - c[1];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return null;            // parallel
  const t = ((c[0] - a[0]) * sz - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * rz - (c[1] - a[1]) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [Math.round((a[0] + t * rx) * 10) / 10, Math.round((a[1] + t * rz) * 10) / 10];
}

/**
 * Cut a road back to where it first crosses `other`, measured inward from one
 * end, and drop the stub beyond.
 *
 * This exists because moving a road strands whatever used to terminate on it.
 * When B1 was re-derived onto its contour it moved 50-60m up the bank, and the
 * three spurs that came down to meet it (C3, C1 and C14) were left overshooting
 * past it toward the water — dangling ends, pointing at ground that used to have
 * a road on it. They all genuinely cross the new B1; they just carry on too far.
 *
 * Doing this as a computation rather than by editing coordinates means the
 * junctions survive the NEXT change to the river too. If the channel is widened
 * again, or aboveWater retuned, B1 moves and these spurs re-trim themselves to
 * still meet it. Hand-picked junction coordinates would silently go stale.
 *
 * Returns the road unchanged if it doesn't cross `other` at all — the bake's
 * dangling-endpoint check is the right place for that to be reported, not here.
 *
 * @param {number[][]} points
 * @param {number[][]} other
 * @param {'start'|'end'} from  Which end to trim inward from.
 */
export function trimAtCrossing(points, other, from) {
  const n = points.length;
  const order = from === 'start'
    ? Array.from({ length: n - 1 }, (_, i) => i)          // forward from the head
    : Array.from({ length: n - 1 }, (_, i) => n - 2 - i); // backward from the tail
  for (const i of order) {
    for (let j = 0; j < other.length - 1; j++) {
      const hit = segmentCross(points[i], points[i + 1], other[j], other[j + 1]);
      if (!hit) continue;
      return from === 'start'
        ? [hit, ...points.slice(i + 1)]
        : [...points.slice(0, i + 1), hit];
    }
  }
  return points;
}
