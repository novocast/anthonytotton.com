// Task 41 — terrain conforms to roads.
//
// Builds a corridor blend function from src/roads.data.json: for any (x, z),
// how strongly a road "owns" that ground, and what height the road's own
// (smoothed) longitudinal profile implies there. bake-terrain.mjs blends this
// over the analytic/quay-blended terrain, the same way heightfield.js already
// blends the quay terrace and a bridge deck over natural ground.
//
// Deliberately NOT modelling camber (lateral tilt) — see the task doc's scope
// note. The corridor profile is flat across its full width; only the quay's
// own retaining-wall blend flip below is preserved for terrain outside a road.
import { createRoadGrid } from '../src/roadgrid.js';

// Extra flat width beyond the tarmac itself, matching what roads.js actually
// draws next to the carriageway (PAVEMENT_W / SHOULDER_W in src/roads.js) so
// pavements and gravel shoulders land on already-flat terrain too, not just
// the tarmac strip.
const PAVEMENT_W = 3.2;
const SHOULDER_W = 2.0;
const MARGIN = 0.5; // a little slack so the flat top doesn't clip exactly at the ribbon edge

// How far beyond that flat width the terrain eases back to natural ground.
// Chosen to be wider than a single hedgerow gap (boundaries.js scatters 5m
// gaps every 64-140m) so the transition reads as a graded verge, not a seam,
// but narrower than the quay's 45m bank blend (QUAY_BLEND in heightfield.js) —
// a road shoulder is a much smaller feature than a river terrace.
const FALLOFF = 8;

// Longitudinal smoothing window (metres). Removes single/double-sample
// quantisation noise in the source terrain (adjacent samples ~2.7m apart
// wobbling by tens of centimetres) without flattening real hillside grade —
// measured: at 8m, country lane C1's smoothed profile still carries the same
// ~30%+ climb as the raw samples (this is a genuinely steep hillside lane,
// which conforming terrain to the road does not and should not paper over;
// see the task doc). Larger windows (24m+) start eating real grade shape
// without buying materially flatter results, so 8m was picked over them.
const SMOOTH_WINDOW_M = 8;

function styleFlankWidth(style) {
  if (style?.pavement) return PAVEMENT_W;
  if (style?.shoulder) return SHOULDER_W;
  return 0;
}

function movingAverage(arr, windowSamples) {
  const half = Math.floor(windowSamples / 2);
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(arr.length - 1, i + half); j++) { sum += arr[j]; n++; }
    out[i] = sum / n;
  }
  return out;
}

function smoothstep(a, b, x) {
  if (a === b) return x < a ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Build a corridor query function from roads.data.json + the road-style
 * table (ROAD_STYLE from src/roads.js, passed in rather than imported, since
 * this module has no browser/three.js dependency and shouldn't gain one).
 *
 * `naturalHeightAt(x, z)` is the pre-corridor ground height (analytic +
 * quay blend) — used both to build each road's smoothed profile and as the
 * fallback outside every corridor's falloff.
 */
export function buildRoadCorridors(roadData, roadStyles, naturalHeightAt) {
  const segments = [];
  let maxHalfExtent = 0;

  for (const road of roadData.roads) {
    const style = roadStyles[road.type] || roadStyles[road.class] || roadStyles.lane;
    const halfWidth = road.width / 2 + styleFlankWidth(style) + MARGIN;
    maxHalfExtent = Math.max(maxHalfExtent, halfWidth + FALLOFF);

    const pts = road.points;
    if (pts.length < 2) continue;

    const natural = pts.map(([x, z]) => naturalHeightAt(x, z));
    const dist = [0];
    for (let i = 1; i < pts.length; i++) {
      dist.push(dist[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    }
    const spacing = dist[dist.length - 1] / Math.max(1, pts.length - 1) || 1;
    const windowSamples = Math.max(3, Math.round(SMOOTH_WINDOW_M / spacing));
    const smoothed = movingAverage(natural, windowSamples);

    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      segments.push({ ax, az, bx, bz, hA: smoothed[i], hB: smoothed[i + 1], halfWidth, roadId: road.id });
    }
  }

  const grid = createRoadGrid(segments, 60, Math.ceil(maxHalfExtent));

  /** Corridor weight (0..1) and implied profile height at (x, z), or null off any corridor. */
  function sample(x, z) {
    const candidates = grid.candidates(x, z);
    let bestWeight = 0;
    let bestLateral = Infinity;
    let bestHeight = 0;
    for (const index of candidates) {
      const s = segments[index];
      const dx = s.bx - s.ax;
      const dz = s.bz - s.az;
      const lenSq = dx * dx + dz * dz || 1e-6;
      let t = ((x - s.ax) * dx + (z - s.az) * dz) / lenSq;
      t = Math.max(0, Math.min(1, t));
      const px = s.ax + t * dx;
      const pz = s.az + t * dz;
      const lateral = Math.hypot(x - px, z - pz);
      const edge = s.halfWidth + FALLOFF;
      if (lateral >= edge) continue;
      const weight = lateral <= s.halfWidth ? 1 : 1 - smoothstep(s.halfWidth, edge, lateral);
      // Two corridors both plateau at weight 1 across their whole flat width,
      // so "furthest along in file order wins ties" (the naive `>` comparison)
      // picked whichever road happened to be listed first in roads.data.json
      // — observed in practice on the quay road / bridge-4 approach, which run
      // close enough in the town that both flat corridors overlap for several
      // metres, producing a hard, arbitrary snap between the two roads'
      // profile heights instead of a seam that at least tracks whichever road
      // you are actually standing closer to. Break ties (and near-ties) by
      // lateral distance instead, so the nearer centreline always wins.
      if (weight > bestWeight || (weight === bestWeight && lateral < bestLateral)) {
        bestWeight = weight;
        bestLateral = lateral;
        bestHeight = s.hA + (s.hB - s.hA) * t;
      }
    }
    return bestWeight > 0 ? { weight: bestWeight, height: bestHeight } : null;
  }

  return { sample, segmentCount: segments.length };
}
