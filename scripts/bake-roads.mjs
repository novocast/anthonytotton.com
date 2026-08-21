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
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT = resolve(ROOT, 'src/roads.data.json');

/**
 * Spacing the authored control points are densified to (see bake()'s densify).
 *
 * 3m, and the difference from a finer or coarser choice matters both ways:
 *   - Finer than needed is expensive. Every road point is tested by
 *     distanceToNetwork(), which every scenery scatter function calls. At 1.5m
 *     the network came out at 20 052 points; task 22's risk note puts the
 *     threshold where the road spatial grid stops being optional at ~15 000.
 *     3m gives ~10 400 — a little above the 8 661 the SVG sampling happened to
 *     produce, and comfortably clear of that ceiling.
 *   - Coarser than the terrain is wrong. Road vertices sample the height field,
 *     and the terrain mesh is on 4m quads (task 11), so 3m still resolves every
 *     feature the ground itself has.
 */
const DENSIFY_SPACING = 3;

/** Global multiplier applied to every road width (wider, more generous roads). */
const ROAD_WIDTH_SCALE = 1.5;

/** Valid road classes — see documentation/tasks/08-road-classes.md. */
const ROAD_CLASSES = new Set(['arterial', 'street', 'lane', 'ridge', 'quay']);

/**
 * Ref (road number) prefix per class, in the spirit of real road numbering —
 * A-roads are the trunk routes, B-roads the town streets, C-roads the country
 * lanes. See assignRoadRefs() for how the numbers themselves are chosen.
 */
const REF_PREFIX = { arterial: 'A', street: 'B', lane: 'C', ridge: 'R', quay: 'Q' };

/** Endpoints closer than this to another road are snapped onto it. */
const WELD_TOLERANCE = 12;
/** Endpoints further than this from anything are reported as dangling. */
const DANGLE_WARN = 25;

// The river geometry and the bridge corridors are IMPORTED from
// src/heightfield.js, not copied. They used to be duplicated here on the
// grounds that "the bake script imports no app code" — but heightfield.js is
// deliberately a pure-maths module with no three.js and no DOM (see its own doc
// comment), and scripts/check-gradient.mjs has imported it directly all along.
//
// The duplication was a live hazard rather than a theoretical one: the task 15
// note recorded that this copy HAD already drifted out of sync once (a stale
// 7-point/42m-half-width version that predated task 12's widening), and it was
// only harmless then because the numbers fed a warning rather than a decision.
// They now decide deck-vs-ground classification, and the river has grown a
// tapering width that would be far worse to maintain in two places. Importing
// makes drift structurally impossible.
import {
  RIVER_CENTERLINE, riverHalfWidth, riverDistance, BRIDGES,
} from '../src/heightfield.js';
import { ROAD_SOURCE, LINK_SOURCE } from '../src/roads.source.js';

// The corridor test below needs only the geometry fields, not deckY/style.
// Derived from BRIDGES rather than restated, so a new crossing (or a moved one)
// is picked up automatically. _sin/_cos are already precomputed on each BRIDGES
// entry at module load in heightfield.js, for exactly the reason this script
// wanted them: isCrossing() runs the along/across projection for every point of
// every road, so trig has no business inside that loop.
const BRIDGE_CORRIDORS = BRIDGES;


// MUST stay in sync with the distant-hill ring in src/environment.js
// (createDistantHills: HILL_INNER = networkOuterRadius() + HILL_W_MAX / 2 + 80).
const HILL_RING_MAX_EXTENT = 740 / 2 + 80; // HILL_W_MAX / 2 + 80

// MUST stay in sync with SCATTER_PAD in src/environment.js.
const SCATTER_PAD = 260;

// ── Small geometry helpers ───────────────────────────────────────────────────
/** Distance between two [x, z] points. */
function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}
/** Round to millimetres — keeps the baked JSON from carrying float noise. */
function round3(v) {
  return Math.round(v * 1000) / 1000;
}

// ── SVG parsing machinery removed ────────────────────────────────────────────
// The affine-transform stack, attribute/CSS-stroke-width helpers, the De
// Casteljau path sampler and the MIN_SPACING decimator all existed only to turn
// design/roads.svg into world-space polylines. src/roads.source.js already IS
// world-space polylines, so ~250 lines of import machinery went with the SVG.

// ── Weld pass — snap near-miss road endpoints onto the road they meant to join ─

// Returns { d, x, z, roadIndex, segIndex, t } for the closest point on any road
// other than `skipIndex`.
function nearestOnOtherRoads(roads, skipIndex, x, z) {
  let best = { d: Infinity };
  roads.forEach((r, ri) => {
    if (ri === skipIndex) return;
    for (let i = 0; i < r.points.length - 1; i++) {
      const [ax, az] = r.points[i];
      const [bx, bz] = r.points[i + 1];
      const dx = bx - ax, dz = bz - az;
      const lenSq = dx * dx + dz * dz || 1e-6;
      let t = ((x - ax) * dx + (z - az) * dz) / lenSq;
      t = Math.max(0, Math.min(1, t));
      const px = ax + t * dx, pz = az + t * dz;
      const d = Math.hypot(x - px, z - pz);
      if (d < best.d) best = { d, x: px, z: pz, roadIndex: ri, segIndex: i, t };
    }
  });
  return best;
}

function weldEndpoints(roads) {
  const junctionMap = new Map();
  const welds = [];

  const addJunction = (x, z, roadA, roadB) => {
    const key = `${Math.round(x)},${Math.round(z)}`;
    let j = junctionMap.get(key);
    if (!j) {
      j = { x, z, roads: [] };
      junctionMap.set(key, j);
    }
    for (const ri of [roadA, roadB]) if (!j.roads.includes(ri)) j.roads.push(ri);
  };

  roads.forEach((r, ri) => {
    for (const endIndex of [0, r.points.length - 1]) {
      const [x, z] = r.points[endIndex];
      const hit = nearestOnOtherRoads(roads, ri, x, z);
      if (hit.d < 0.5) {
        // Already joined — still record the junction.
        addJunction(hit.x, hit.z, ri, hit.roadIndex);
        continue;
      }
      if (hit.d <= WELD_TOLERANCE) {
        const neighbourIndex = endIndex === 0 ? 1 : r.points.length - 2;
        const neighbour = r.points[neighbourIndex];
        if (neighbour && Math.hypot(hit.x - neighbour[0], hit.z - neighbour[1]) < 1) {
          // Snapping would create a backwards kink — drop the original endpoint.
          r.points.splice(endIndex, 1);
          continue;
        }
        // Snap the endpoint exactly onto the target road's centreline.
        r.points[endIndex] = [round3(hit.x), round3(hit.z)];
        welds.push({ road: ri, from: [x, z], to: [hit.x, hit.z], moved: hit.d });
        addJunction(hit.x, hit.z, ri, hit.roadIndex);
      }
    }
  });

  // Task 40: junctionMap's insertion order is deterministic (roads are walked
  // in a fixed order, each road's endpoints in a fixed order), so the index
  // here is already a stable id across bakes — this just writes it down.
  const junctions = [...junctionMap.values()].map((j, index) => ({
    id: `junction-${index}`,
    x: round3(j.x),
    z: round3(j.z),
    roads: j.roads,
  }));
  return { junctions, welds };
}

// ── Deck vs. ground classification (task 15) ─────────────────────────────────
// terrainHeight()/bridgeSurfaceHeight() in heightfield.js is deck-inclusive: it
// blends UP onto a bridge's flat deck for anything inside that bridge's
// corridor box, which is deliberately generous (halfX + 6 in x, flatZ + rampZ
// in z — e.g. 20m × 242m either way at the main bridge) so the tarmac that
// really does cross the river gets a smooth ramp onto the deck. The bug this
// fixes: every road vertex used to be dropped onto that single deck-inclusive
// function regardless of whether the road actually crosses anything, so any
// street or lane that merely runs near the river within the box — a quayside
// road hugging one bank, say — got yanked up to deck height too, forcing a
// climb where the road should instead duck under the deck at ground level.
//
// The fix is per-road, decided from the road's own geometry: does it actually
// go from one bank to the other, inside the corridor, near the water? If so
// it is a real crossing and rides the deck-inclusive surface; if not it stays
// on groundHeight() (see terrain.js/heightfield.js) and passes underneath.

/** Signed lateral offset of (x, z) from the nearest river-centreline segment:
 *  sign flips across the centreline, so two points with opposite sign are on
 *  opposite banks. (Distance alone — riverDistance() — can't tell banks apart:
 *  a road that never leaves one bank can still read as "close to the river".) */
function riverSide(x, z) {
  let best = { d: Infinity, side: 0 };
  for (let i = 0; i < RIVER_CENTERLINE.length - 1; i++) {
    const [ax, az] = RIVER_CENTERLINE[i];
    const [bx, bz] = RIVER_CENTERLINE[i + 1];
    const dx = bx - ax, dz = bz - az;
    const lenSq = dx * dx + dz * dz || 1e-6;
    let t = ((x - ax) * dx + (z - az) * dz) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx, pz = az + t * dz;
    const d = Math.hypot(x - px, z - pz);
    if (d < best.d) best = { d, side: Math.sign(dx * (z - az) - dz * (x - ax)) };
  }
  return best;
}

/**
 * True if `road` is a genuine crossing of bridge corridor `b` — i.e. inside
 * b's deck-weight box (the same box bridgeWeightOne() in heightfield.js uses)
 * the road has vertices on BOTH banks (riverSide flips sign) AND at least one
 * of those vertices is actually within the river channel itself (riverDistance
 * < riverHalfWidth(x)). Both conditions matter: a road that clips through the
 * box on one bank and back (same sign throughout) is just passing near the
 * water, not crossing it; and a road that reaches the box's far x-edge inside
 * the corridor without ever nearing the water isn't crossing anything either,
 * it's coincidentally routed through the same generous box. Only a road that
 * actually goes bank-to-bank, at the water, counts.
 */
/** True where (x, z) is inside bridge `b`'s deck-weight box — the same box
 *  bridgeWeightOne() in src/heightfield.js tapers over, so "inside the corridor"
 *  means the same thing here as it does to the height field. */
function inBridgeCorridor(b, x, z) {
  const dx0 = x - b.x, dz0 = z - b.z;
  const along = dx0 * b._sin + dz0 * b._cos;
  const across = dx0 * b._cos - dz0 * b._sin;
  return Math.abs(across) < b.halfX + 6 && Math.abs(along) < b.flatZ + b.rampZ;
}

function isCrossing(road, b) {
  let hasPos = false, hasNeg = false, everInChannel = false;
  for (const [x, z] of road.points) {
    // Same along/across rotation as bridgeWeightOne() in src/heightfield.js —
    // b._sin/_cos are precomputed once above, not per point. At angle=0
    // (b._sin=0, b._cos=1) along===z-b.z and across===x-b.x, i.e. exactly the
    // old axis-aligned test — this MUST keep classifying the main bridge's
    // roads (BRIDGE_CORRIDORS[0], angle omitted) identically.
    const dx0 = x - b.x, dz0 = z - b.z;
    const along = dx0 * b._sin + dz0 * b._cos;
    const across = dx0 * b._cos - dz0 * b._sin;
    if (Math.abs(across) >= b.halfX + 6) continue;
    if (Math.abs(along) >= b.flatZ + b.rampZ) continue;
    const { d, side } = riverSide(x, z);
    if (side > 0) hasPos = true;
    else if (side < 0) hasNeg = true;
    if (d < riverHalfWidth(x)) everInChannel = true;
  }
  return hasPos && hasNeg && everInChannel;
}

// Two endpoints this close (world units) count as literally the same point —
// tight, because by this point weldEndpoints() has already done the fuzzy
// (WELD_TOLERANCE=12m) snapping; a spine link only needs to catch the exact
// coincident coordinates two pieces of the SAME drawn line share, or the
// hard-zero distance a weld snap already produced.
const SPINE_JOIN_TOLERANCE = 1.5;

/**
 * A single physical crossing is often authored as several separate SVG
 * elements laid end to end (this bake's main arterial spine is 3: a <line>
 * for the deck itself, and two <path>s for the ramps north and south of it —
 * see design/roads.svg). isCrossing() above only ever finds the piece that
 * itself has vertices on both riverbanks — for that 3-piece spine, only the
 * short middle piece straddles the centreline; the two longer ramp pieces
 * run entirely on one side of it, so tested alone they'd look exactly like a
 * quayside lane that never crosses anything.
 *
 * That would be a real bug, not just an odd classification: those ramp
 * pieces sit deep inside the SAME bridge's flat-deck z-range (see the
 * BRIDGES comment in heightfield.js — the "flat" span is much longer than
 * the visible arch, easing to grade only past flatZ), so at the exact point
 * where e.g. road 4 picks up from road 3, bridgeSurfaceHeight() is already
 * flush with the deck while groundHeight() is metres (here, gorge-depth)
 * below it — sampling road 4 on the ground layer would tear a cliff into the
 * carriageway exactly at that shared point.
 *
 * The fix: group roads into "spine" components — chains of the SAME class
 * joined end to end at a shared coordinate — and if ANY member of a spine is
 * a genuine crossing, the WHOLE spine rides the deck layer. This is always
 * safe to do even for the stretches of a spine that end up well outside any
 * corridor (e.g. the far end of road 5, way south of the ramp): outside a
 * corridor bridgeWeight() is exactly 0, so bridgeSurfaceHeight() collapses to
 * exactly groundHeight() there anyway — marking that stretch "deck" changes
 * nothing about the number it samples.
 *
 * Restricting the join to same-class pairs is what keeps this from over-
 * propagating: a street or lane merely touching the arterial where it feeds
 * traffic onto the approach (e.g. road 0 ends exactly on the arterial's own
 * point (0,-90), which — correctly — sits deep in deck territory) must NOT
 * inherit deck status just because its endpoint happens to coincide; that
 * street is a separate carriageway crossing UNDER the bridge in the 2D plan,
 * at a different elevation in 3D, not a continuation of the same road.
 */
function spineComponentsOf(roads) {
  const n = roads.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) x = parent[x]; return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
  const sameSpot = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= SPINE_JOIN_TOLERANCE;

  for (let i = 0; i < n; i++) {
    const endsI = [roads[i].points[0], roads[i].points[roads[i].points.length - 1]];
    for (let j = i + 1; j < n; j++) {
      if (roads[i].class !== roads[j].class) continue;
      const endsJ = [roads[j].points[0], roads[j].points[roads[j].points.length - 1]];
      if (endsI.some((a) => endsJ.some((b) => sameSpot(a, b)))) union(i, j);
    }
  }
  return roads.map((_, i) => find(i));
}

/**
 * Resolve every road's final `deck` flag in place, in this priority order:
 *  1. an explicit data-deck override, if the SVG author set one;
 *  2. false (ground), always, for the `quay` class — a quayside road is BY
 *     DEFINITION the road that runs along the bank and ducks under the deck,
 *     so it should never need the geometric test to tell it that;
 *  3. the geometric crossing test above, spread across same-class spine
 *     components (spineComponentsOf) so a crossing split into several SVG
 *     elements rides the deck as one continuous piece — see the comment on
 *     spineComponentsOf for why that matters and why it's always safe.
 * Run once, after weldEndpoints() has settled every road's final points.
 */
function classifyRoadDecks(roads) {
  // WHICH corridors each road crosses, not merely whether it crosses one. A
  // per-road boolean was ambiguous for any road long enough to both carry a
  // crossing and pass near a different bridge: road 1 crosses the far-west
  // river at x=-1039 and also skirts the main bridge's corridor by the town
  // quay, where riding "the deck layer" meant a 12m step up out of the quay
  // (548% gradient). Recording the indices lets src/roads.js blend only the
  // bridges a road actually carries — see bridgeSurfaceHeight's `bridges` arg.
  const crossedBy = roads.map(
    (r) => BRIDGE_CORRIDORS.map((b, bi) => (isCrossing(r, b) ? bi : -1)).filter((bi) => bi >= 0),
  );
  const geometryDeck = crossedBy.map((list) => list.length > 0);
  const componentOf = spineComponentsOf(roads);
  const spineHasCrossing = new Map();
  // Union the crossed-corridor sets across each spine, for the same reason the
  // boolean was spread: a crossing authored as several SVG pieces must ride its
  // deck as one continuous whole.
  const spineBridges = new Map();
  crossedBy.forEach((list, i) => {
    if (!list.length) return;
    spineHasCrossing.set(componentOf[i], true);
    const set = spineBridges.get(componentOf[i]) || new Set();
    for (const bi of list) set.add(bi);
    spineBridges.set(componentOf[i], set);
  });

  const report = [];
  roads.forEach((r, i) => {
    const spineDeck = !!spineHasCrossing.get(componentOf[i]);
    let deck = r.class === 'quay' ? false : spineDeck;
    let reason = r.class === 'quay'
      ? 'quay class defaults to ground'
      : !spineDeck
        ? 'no corridor crossed'
        : geometryDeck[i]
          ? 'crosses a bridge corridor'
          : 'welded to a same-class road that crosses a bridge corridor';
    if (r.deckOverride !== undefined) {
      deck = r.deckOverride;
      reason = `data-deck override (was ${spineDeck ? 'deck' : 'ground'})`;
    }
    delete r.deckOverride;
    r.deck = deck;
    // The corridors this road may ride. Empty when it rides the ground.
    //
    // When the road's spine contains a real geometric crossing, that names the
    // corridors. When an explicit `deck: true` override does NOT (B2, the
    // bridge's southern approach, is `street` while the crossing itself is
    // `arterial`, so it inherits nothing), fall back to the corridors the road
    // measurably ENTERS rather than to "all of them". Same answer in the common
    // case, but it keeps an override on one crossing from quietly attaching a
    // road to an unrelated bridge on the far side of the map — the failure mode
    // that produced a 548% step on C1 before deckBridges existed at all.
    let which = spineBridges.get(componentOf[i]);
    if (deck && !which) {
      which = new Set();
      BRIDGE_CORRIDORS.forEach((b, bi) => {
        if (r.points.some(([x, z]) => inBridgeCorridor(b, x, z))) which.add(bi);
      });
      if (!which.size) {
        console.warn(`[bake-roads] road ${i}: deck override is set but the road enters no bridge corridor — it will ride the ground regardless`);
      }
    }
    r.deckBridges = !deck ? [] : [...which].sort((a, b) => a - b);
    report.push({ class: r.class, deck, reason, deckBridges: r.deckBridges });
  });
  return report;
}

// ── Road numbering (refs) ────────────────────────────────────────────────────

function polylineLength(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += dist(points[i - 1], points[i]);
  return len;
}

/**
 * Give every road a short ref ("A1", "B3", "C12") so a place in the world can
 * be named rather than described — "the C4/B2 junction" instead of "that lane
 * off the street near the second bridge". The HUD and the full-screen map both
 * surface these; nothing in the 3D build depends on them.
 *
 * Two decisions worth knowing about:
 *
 *  - One number per SPINE, not per SVG element. A single physical road is often
 *    drawn as several pieces laid end to end (the main arterial here is three:
 *    deck + two ramps), and they must all read as one road. spineComponentsOf()
 *    already groups exactly that way for deck classification — same-class chains
 *    joined at a shared coordinate — so it's reused verbatim.
 *
 *  - Numbers run longest-spine-first within each class, so the trunk routes get
 *    the low numbers and adding a short new lane to the SVG appends a number at
 *    the end instead of renumbering everything after it. That keeps refs mostly
 *    stable across edits; for the ones you actually want frozen, pin them with
 *    a `ref` on the road in src/roads.source.js, and auto-numbering will route
 *    around them.
 */
function assignRoadRefs(roads) {
  const componentOf = spineComponentsOf(roads);

  const spines = new Map();
  roads.forEach((r, i) => {
    let s = spines.get(componentOf[i]);
    if (!s) {
      s = { members: [], length: 0, class: r.class, ref: undefined, name: undefined };
      spines.set(componentOf[i], s);
    }
    s.members.push(i);
    s.length += polylineLength(r.points);
    if (r.refOverride && !s.ref) s.ref = r.refOverride;
    if (r.nameOverride && !s.name) s.name = r.nameOverride;
  });

  // Pinned refs are claimed first so auto-numbering can skip them.
  const taken = new Set();
  for (const s of spines.values()) {
    if (!s.ref) continue;
    if (taken.has(s.ref)) console.warn(`[bake-roads] WARNING: duplicate data-ref "${s.ref}"`);
    taken.add(s.ref);
  }

  const nextByPrefix = new Map();
  const ordered = [...spines.values()].sort(
    (a, b) => b.length - a.length || a.members[0] - b.members[0],
  );
  const report = [];
  for (const s of ordered) {
    if (!s.ref) {
      const prefix = REF_PREFIX[s.class] || 'C';
      let n = nextByPrefix.get(prefix) ?? 1;
      while (taken.has(prefix + n)) n++;
      s.ref = prefix + n;
      taken.add(s.ref);
      nextByPrefix.set(prefix, n + 1);
    }
    for (const i of s.members) {
      roads[i].ref = s.ref;
      if (s.name) roads[i].name = s.name;
    }
    report.push({ ref: s.ref, name: s.name, class: s.class, length: s.length, roads: s.members });
  }

  for (const r of roads) {
    delete r.refOverride;
    delete r.nameOverride;
  }
  return report.sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true }));
}

// ── Build the network from src/roads.source.js ───────────────────────────────
// This used to walk design/roads.svg, maintaining a transform stack across
// <g>/<svg>/<a>, resolving CSS stroke-widths, and undoing whatever global shift
// the editor applied on export by way of a data-origin calibration marker. All
// of that is gone: the geometry is authored directly in world coordinates now
// (see src/roads.source.js), so there is no transform to apply, no viewBox to
// interpret, and no origin marker whose accidental deletion could silently shift
// the entire network off the terrain.
//
// applySouthernShift() is gone with it, for the same reason. It existed to push
// the southern half of the network 30m south (with tapered anchors, so welded
// neighbours weren't torn apart) because the SVG had been drawn before the
// quayside existed and C1 sat in the river. That correction is now baked into the
// authored coordinates — the roads are simply drawn where they belong.
//
// weldEndpoints() and the validation passes below DO still run. They are repair
// and reporting, not import: they catch the near-misses and dangling ends that
// hand-editing coordinates will keep producing.
function bake() {
  const links = LINK_SOURCE.map((l) => ({ label: l.label, x: l.x, z: l.z }));

  // Control points -> tarmac vertices. Each road vertex samples the terrain
  // height, so a long segment would chord straight across the ground's
  // undulation and leave the road floating above (or buried in) a dip. Splitting
  // every segment to at most DENSIFY_SPACING keeps the road hugging the surface.
  // Straight-line subdivision on purpose: the authored points already describe
  // the polyline, and a spline through them overshoots at sharp corners (see the
  // header of src/roads.source.js for the 25m failure that ruled it out).
  const densify = (ctrl) => {
    const out = [ctrl[0]];
    for (let i = 1; i < ctrl.length; i++) {
      const [ax, az] = ctrl[i - 1];
      const [bx, bz] = ctrl[i];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / DENSIFY_SPACING));
      for (let k = 1; k <= n; k++) {
        out.push([
          Math.round((ax + (bx - ax) * (k / n)) * 1000) / 1000,
          Math.round((az + (bz - az) * (k / n)) * 1000) / 1000,
        ]);
      }
    }
    return out;
  };

  const roads = ROAD_SOURCE.map((r, i) => {
    if (!ROAD_CLASSES.has(r.class)) {
      console.warn(`[bake-roads] road ${i}: unknown class "${r.class}" — treating as lane`);
    }
    if (!(r.points?.length >= 2)) {
      throw new Error(`[bake-roads] road ${i} has fewer than 2 control points`);
    }
    return {
      ...(r.id !== undefined ? { id: String(r.id) } : {}),
      width: r.width,
      class: ROAD_CLASSES.has(r.class) ? r.class : 'lane',
      ...(r.type !== undefined ? { type: r.type } : {}),
      // Authored overrides, carried through for the passes that need every
      // road's final welded points first, and deleted there.
      ...(r.deck !== undefined ? { deckOverride: r.deck } : {}),
      ...(r.ref !== undefined ? { refOverride: String(r.ref).toUpperCase() } : {}),
      ...(r.name !== undefined ? { nameOverride: r.name } : {}),
      points: densify(r.points),
    };
  });

  const { junctions, welds } = weldEndpoints(roads);
  const deckReport = classifyRoadDecks(roads);
  const refReport = assignRoadRefs(roads);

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

  return { bounds: { minX, minZ, maxX, maxZ }, roads, links, junctions, welds, deckReport, refReport };
}

// ── Validation report ────────────────────────────────────────────────────────

function distToSegment(x, z, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const lenSq = dx * dx + dz * dz || 1e-6;
  let t = ((x - ax) * dx + (z - az) * dz) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(x - (ax + t * dx), z - (az + t * dz));
}

// riverDistance is imported from src/heightfield.js (see the import at the top)
// — it was a second copy of the same loop over the same polyline.

function checkDanglingEndpoints(roads) {
  const out = [];
  roads.forEach((r, ri) => {
    for (const endIndex of [0, r.points.length - 1]) {
      const [x, z] = r.points[endIndex];
      const hit = nearestOnOtherRoads(roads, ri, x, z);
      if (hit.d > DANGLE_WARN) {
        out.push({ road: ri, point: [x, z], dist: hit.d, nearestRoad: hit.roadIndex });
      }
    }
  });
  return out;
}

function checkClosedLoops(roads) {
  const out = [];
  roads.forEach((r, ri) => {
    if (r.name === 'South Town Roundabout') return;
    const p0 = r.points[0];
    const p1 = r.points[r.points.length - 1];
    if (Math.hypot(p0[0] - p1[0], p0[1] - p1[1]) > 2) return;
    let length = 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < r.points.length; i++) {
      const [x, z] = r.points[i];
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      if (i > 0) length += dist(r.points[i - 1], r.points[i]);
    }
    const centre = [(minX + maxX) / 2, (minZ + maxZ) / 2];
    const leftover = Math.hypot(centre[0] - 0, centre[1] - -480) < 50;
    out.push({ road: ri, length, centre, extent: [maxX - minX, maxZ - minZ], leftover });
  });
  return out;
}

function checkUnjoinedCrossings(roads, junctions) {
  const CELL = 50;
  const cellOf = (x, z) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
  const buckets = new Map();

  roads.forEach((r, ri) => {
    for (let i = 0; i < r.points.length - 1; i++) {
      const [ax, az] = r.points[i];
      const [bx, bz] = r.points[i + 1];
      const minX = Math.min(ax, bx), maxX = Math.max(ax, bx);
      const minZ = Math.min(az, bz), maxZ = Math.max(az, bz);
      const c0 = [Math.floor(minX / CELL), Math.floor(minZ / CELL)];
      const c1 = [Math.floor(maxX / CELL), Math.floor(maxZ / CELL)];
      for (let cx = c0[0]; cx <= c1[0]; cx++) {
        for (let cz = c0[1]; cz <= c1[1]; cz++) {
          const key = `${cx},${cz}`;
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push({ ri, i, ax, az, bx, bz });
        }
      }
    }
  });

  const segIntersect = (a) => (b) => {
    // Standard 2D segment intersection via cross products.
    const d1x = a.bx - a.ax, d1z = a.bz - a.az;
    const d2x = b.bx - b.ax, d2z = b.bz - b.az;
    const denom = d1x * d2z - d1z * d2x;
    if (Math.abs(denom) < 1e-9) return null;
    const t = ((b.ax - a.ax) * d2z - (b.az - a.az) * d2x) / denom;
    const u = ((b.ax - a.ax) * d1z - (b.az - a.az) * d1x) / denom;
    if (t < 0 || t > 1 || u < 0 || u > 1) return null;
    return [a.ax + t * d1x, a.az + t * d1z];
  };

  const seen = new Set();
  const out = [];
  for (const segs of buckets.values()) {
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const a = segs[i], b = segs[j];
        if (a.ri === b.ri) continue;
        const pairKey = `${a.ri}.${a.i}-${b.ri}.${b.i}`;
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        const hit = segIntersect(a)(b);
        if (!hit) continue;
        const nearJunction = junctions.some((j) => Math.hypot(j.x - hit[0], j.z - hit[1]) < 10);
        if (!nearJunction) out.push({ roads: [a.ri, b.ri], point: hit });
      }
    }
  }
  return out;
}

function checkRiverCrossings(roads) {
  const out = [];
  roads.forEach((r, ri) => {
    for (const [x, z] of r.points) {
      if (riverDistance(x, z) >= riverHalfWidth(x)) continue;
      // Across-axis test (see isCrossing()'s doc comment) — was a raw
      // |x - b.x| < b.halfX check, which only ever worked because every
      // corridor used to be axis-aligned N-S; now that a corridor can be
      // oblique (the west crossing), "inside the corridor" has to mean
      // across its own rotated axis, not world x.
      const inCorridor = BRIDGE_CORRIDORS.some((b) => {
        const dx0 = x - b.x, dz0 = z - b.z;
        const across = dx0 * b._cos - dz0 * b._sin;
        return Math.abs(across) < b.halfX;
      });
      if (!inCorridor) out.push({ road: ri, point: [x, z] });
    }
  });
  return out;
}

// Outer radius of the network — mirrors networkOuterRadius() in environment.js.
function networkOuterRadius(roads) {
  let max = 0;
  for (const r of roads) {
    for (const [x, z] of r.points) max = Math.max(max, Math.hypot(x, z));
  }
  return max;
}

function checkDistantHillOverlap(roads) {
  const hillInner = networkOuterRadius(roads) + HILL_RING_MAX_EXTENT;
  const roadsHit = new Set();
  roads.forEach((r, ri) => {
    for (const [x, z] of r.points) {
      if (Math.hypot(x, z) > hillInner) { roadsHit.add(ri); break; }
    }
  });
  return { roadsHit: [...roadsHit], hillInner };
}

function checkBeyondScatterBounds(roads, bounds) {
  const scatter = {
    minX: bounds.minX - SCATTER_PAD,
    maxX: bounds.maxX + SCATTER_PAD,
    minZ: bounds.minZ - SCATTER_PAD,
    maxZ: bounds.maxZ + SCATTER_PAD,
  };
  const roadsHit = new Set();
  roads.forEach((r, ri) => {
    for (const [x, z] of r.points) {
      if (x < scatter.minX || x > scatter.maxX || z < scatter.minZ || z > scatter.maxZ) {
        roadsHit.add(ri);
        break;
      }
    }
  });
  return [...roadsHit];
}

function printValidationReport(data, strict) {
  const dangling = checkDanglingEndpoints(data.roads);
  const loops = checkClosedLoops(data.roads);
  const crossings = checkUnjoinedCrossings(data.roads, data.junctions);
  const riverHits = checkRiverCrossings(data.roads);
  const { roadsHit: hillRoads, hillInner } = checkDistantHillOverlap(data.roads);
  const scatterRoads = checkBeyondScatterBounds(data.roads, data.bounds);

  console.log('\n[bake-roads] VALIDATION');

  const mark = (list) => (list.length ? '✗' : '✓');

  console.log(`  ${mark(dangling)} ${dangling.length} dangling endpoints (>${DANGLE_WARN}m from any other road):`);
  for (const d of dangling) {
    console.log(
      `      road ${d.road}  end (${d.point[0]}, ${d.point[1]})  ${d.dist.toFixed(1)}m from road ${d.nearestRoad}`,
    );
  }

  console.log(`  ${mark(loops)} ${loops.length} closed loop(s) (possible leftover ring road):`);
  for (const l of loops) {
    const flag = l.leftover ? '  <-- leftover ring road (city centre)' : '';
    console.log(
      `      road ${l.road}  ${l.length.toFixed(0)}m, centre (${l.centre[0].toFixed(0)}, ${l.centre[1].toFixed(0)}), ` +
        `extent ${l.extent[0].toFixed(0)}x${l.extent[1].toFixed(0)}${flag}`,
    );
  }

  console.log(`  ${mark(crossings)} ${crossings.length} unjoined crossing(s):`);
  for (const c of crossings) {
    console.log(
      `      road ${c.roads[0]} x road ${c.roads[1]}  at (${c.point[0].toFixed(1)}, ${c.point[1].toFixed(1)})`,
    );
  }

  console.log(`  ${mark(riverHits)} ${riverHits.length} river crossing(s) with no matching BRIDGES entry:`);
  for (const r of riverHits) {
    console.log(`      road ${r.road}  crosses river at (${r.point[0].toFixed(0)}, ${r.point[1].toFixed(0)})`);
  }

  console.log(`  ! ${hillRoads.length} road(s) pass within ${hillInner.toFixed(0)}m of the distant hill ring`);
  console.log(`  ! ${scatterRoads.length} road(s) extend beyond the padded scatter bounds — no scenery will be scattered there`);

  const hardFailures = dangling.length + loops.length + crossings.length + riverHits.length;
  if (strict && hardFailures > 0) process.exitCode = 1;
}

// ── Run ──────────────────────────────────────────────────────────────────────
const strict = process.argv.includes('--strict');

const { welds, deckReport, refReport, ...data } = bake();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(data, null, 2) + '\n');

const totalPts = data.roads.reduce((n, r) => n + r.points.length, 0);
console.log(
  `[bake-roads] ${data.roads.length} roads (${totalPts} pts), ` +
    `${data.links.length} link anchors -> src/roads.data.json`,
);
if (data.links.length === 0) {
  console.warn('[bake-roads] WARNING: LINK_SOURCE is empty — the site has no sky-link navigation.');
}
if (welds.length) {
  const maxMove = Math.max(...welds.map((w) => w.moved));
  console.log(`[bake-roads] welded ${welds.length} endpoints (max move ${maxMove.toFixed(1)}m)`);
}

printValidationReport(data, strict);

// Task 15: report which roads ride the deck-inclusive surface (bridgeSurface-
// Height, i.e. climb onto a crossing's deck) vs. the ground-only surface
// (groundHeight, ducking under any deck) — see classifyRoadDecks() above.
console.log('\n[bake-roads] DECK CLASSIFICATION (surface sampled by src/roads.js):');
deckReport.forEach((r, i) => {
  const which = !r.deck ? ''
    : r.deckBridges === null ? '  bridges=ALL'
      : `  bridges=[${r.deckBridges.join(',')}]`;
  console.log(`  road ${i}  ${data.roads[i].ref}  class=${r.class}  deck=${r.deck}${which}  (${r.reason})`);
});

// Road numbers, so the refs shown in the HUD / full-screen map can be looked up
// against the SVG that authored them — see assignRoadRefs().
console.log('\n[bake-roads] ROAD NUMBERS (shown in the HUD + full-screen map):');
for (const r of refReport) {
  const name = r.name ? `  "${r.name}"` : '';
  console.log(
    `  ${r.ref.padEnd(4)} ${r.class.padEnd(9)} ${r.length.toFixed(0).padStart(5)}m` +
      `  road${r.roads.length > 1 ? 's' : ''} ${r.roads.join(', ')}${name}`,
  );
}
