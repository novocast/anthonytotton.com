/**
 * Pure-maths height field — no three.js import, on purpose.
 *
 * Extracted from terrain.js (task 14 Part A note, following task 11 Part B's
 * suggestion) so build-time tools (scripts/check-gradient.mjs) and anything
 * else that just wants numbers can `import` this module directly under plain
 * `node`, without dragging in three.js or a DOM/WebGL context. terrain.js
 * re-exports everything here and adds the THREE.Vector3-returning normal
 * helpers on top, for the app itself.
 *
 * The world is not flat: a smooth, rolling contour lifts and dips the ground,
 * a river channel is carved into it, and a flat bridge deck is lifted across
 * that channel along the crossing corridor. Roads, scenery, water and the car
 * all sample the SAME functions here, so the tarmac hugs the hills, the river
 * sits in a real valley, and the car rides up onto the bridge and back down.
 *
 * The rolling part is built from sums of sines (analytically smooth, C-∞); the
 * river and bridge are smooth blends layered on top, so there are no creases.
 */

// Base plane the displacement rides on. Everything that used to sit at this
// flat height now sits at terrainHeight(x, z) instead.
export const GROUND_BASE = -0.5;

// ── River ────────────────────────────────────────────────────────────────────
// A gently meandering centreline (world XZ) the water follows. Distance to this
// polyline carves the channel and positions the water ribbon (see water.js).
// Subdivided (task 12) from the original 7-point polyline into ~65m-spaced
// points via a Catmull-Rom spline through the same anchors, so the much wider
// bank (RIVER_BANK below) doesn't show polygonal kinks at the old corners —
// the shape is unchanged, just smoothly resampled.
// The river now runs the FULL width of the world rather than being a 1040m
// lozenge that stopped mid-field at x=+/-520 (which read as a closed blue
// capsule from any elevated viewpoint). Both ends are carried out to x=+/-1350:
// past MAP_HALF (1150), so the rounded cap riverDistance() puts on each end of
// the polyline is never in view, but comfortably inside the terrain plane's
// +/-1700 so the channel is still carved into real geometry. Measured: the east
// cap's carve reaches x=1649 and the west's x=-1445, both inside 1700.
//
// The middle section (x -520..520) is the ORIGINAL polyline, unchanged to the
// metre. Everything tuned against it — the Tyne Bridge model's placement, the
// quayside terrace, the sun glitter, BRIDGES[0] and BRIDGES[1] — therefore
// needs no adjustment. See riverHalfWidth() below for the matching promise
// about the width/depth taper being pinned flat across the town.
export const RIVER_CENTERLINE = [
  // ── Far-west headwater (new) ──────────────────────────────────────────────
  // Drifts gently NORTH going west, which is deliberate and load-bearing: the
  // escarpment's foot (RIDGE_FOOT_Z + edgeBend) rises to z=-112 at x=-1220, so
  // a river continuing the old south-westward trend would climb straight into
  // the scarp face. Measured ridge lift along this line peaks at 0.7m — i.e.
  // the channel stays on the valley floor the whole way. Do not push these z
  // values south without re-checking that.
  [-1350, -118],
  [-1285, -108],
  [-1220, -99],
  [-1160, -88],
  [-1104, -78],
  [-1038.8, -67.4],   // BRIDGES[2] — the far-west crossing carries road 1 here
  [-975, -63],
  [-910, -62],
  [-845, -60],
  [-780, -50],
  [-715, -33],
  [-650, -20],
  [-585, -18],
  // ── Town section (original, unchanged) ────────────────────────────────────
  [-520, -30],
  [-455, -51],
  [-390, -72],
  [-324, -92],
  [-259, -110],
  [-194, -125],
  [-129, -129],
  [-64, -125],
  [0, -120],
  [66, -113],
  [132, -107],
  [197, -113],
  [262, -128],
  [327, -149],
  [392, -175],
  [458, -205],
  [520, -235],
  // ── East estuary (new) ────────────────────────────────────────────────────
  // Continues the town section's existing north-eastward trend at dz/dx =
  // -0.15, with a +/-12m sine meander on top so it isn't a ruled line. The
  // drift rate was chosen by measurement, not taste: at -0.30 the nearest road
  // closes to 68m and caps the half-width at ~65, and at -0.45 road 7 ends up
  // 3m from the water. At -0.15 the corridor stays 84-182m clear, which is what
  // affords the 105m half-width below.
  [585, -240.6],
  [650, -246.6],
  [715, -253.7],
  [780, -262.1],
  [845, -272.1],
  [910, -283.6],
  [975, -296.4],
  [1040, -310.0],
  [1105, -324.1],
  [1170, -337.9],
  [1235, -351.2],
  [1300, -363.2],
  [1350, -371.5],
];

// ── River taper ──────────────────────────────────────────────────────────────
// The river is no longer uniform. It narrows to an upland stream in the west and
// broadens toward an estuary in the east, and the width, the carve depth, the
// bank run and the water surface itself all taper together. Three hard
// constraints shaped these numbers:
//
// 1. The town section MUST be untouched. The Tyne Bridge GLB's arch is tuned to
//    a 120m channel and the quayside terrace is tuned to a -18.5 water surface,
//    so every taper below is PINNED FLAT to its original value across
//    x -260..+260 (TAPER_MID, matching QUAY_X_MIN/QUAY_X_MAX) and only moves
//    outside it. A single smooth 28->105 taper would have put 140m of water
//    under a 120m arch. Verified: halfWidth/carve/waterY at x=0 are exactly
//    60 / 22 / -18.5, as before.
// 2. The east width is capped by the road network, not by taste. Road 6 and
//    road 8 run parallel to the river 84-119m out; 105 is what fits beside them
//    with the -0.15 east drift. Do not raise it without re-measuring.
// 3. A shallower west channel FORCES a falling water surface. The bed sits at
//    GROUND_BASE - carveDepth, so a 10.5m west carve puts it at -11.0 — 7.5m
//    ABOVE the old flat WATER_Y of -18.5, which would have left the narrow west
//    as dry land under a floating water plane. Hence waterSurfaceY() below: the
//    river falls west->east the way a real one does, 1.6% through the west
//    taper and 0.86% through the east. Water DEPTH still grows monotonically
//    downstream (3.0m west, 4.0m town, 7.0m east), so the surface never
//    approaches the bed.
const TAPER_MID = 260;    // half-width of the pinned town section
const TAPER_W = -900;     // fully at the western value west of here
const TAPER_E = 900;      // fully at the eastern value east of here

/** Taper a quantity from `vW` (far west) through `vMid` (pinned across the town)
 *  to `vE` (far east). Flat inside +/-TAPER_MID, smoothstepped outside it, so
 *  every tapered quantity shares one shape and they stay in proportion. */
function riverTaper(x, vW, vMid, vE) {
  if (x <= -TAPER_MID) return vW + (vMid - vW) * smoothstep(TAPER_W, -TAPER_MID, x);
  if (x >= TAPER_MID) return vMid + (vE - vMid) * smoothstep(TAPER_MID, TAPER_E, x);
  return vMid;
}

// NOTE ON THE ARGUMENT: every function below takes the QUERY point's world x,
// not the x of its projection onto the centreline. That is a deliberate
// approximation and it is what keeps these pure, allocation-free and callable
// from the ~20 sites that previously just read a constant — riverDistance() is
// called ~1.45M times in the terrain bake and must not start returning objects.
// The error is bounded and small: the centreline's bearing is at most ~13° off
// the x-axis, so a point out at the water's edge differs from its projection by
// ~24m of x, and the width gradient peaks at 0.105 m/m — a ~2.5m width error,
// which on a 15.7% bank is 0.4m of height on a channel 3-7m deep. Invisible.
// Crucially, EVERY consumer uses this same convention, so the carve, the road
// exclusion margins and the scenery bounds all agree with each other exactly.
// The one place it would show — the water ribbon, whose left and right edge
// vertices would get different surface heights and cant the water across a
// 210m-wide channel — is handled in water.js by evaluating at the centreline
// station for both edges. See buildRiver() there.

/** Water-surface half-width (metres) at world x: 28 west, 60 town, 105 east. */
export function riverHalfWidth(x) { return riverTaper(x, 28, 60, 105); }

/** How deep the channel cuts below GROUND_BASE at world x. The town's 22 is the
 *  original CHANNEL_DEPTH. */
export function channelDepth(x) { return riverTaper(x, 10.5, 22, 30.5); }

/** Flat-across, falling-along water surface Y at world x. -18.5 across the town
 *  is the original WATER_Y. */
export function waterSurfaceY(x) { return riverTaper(x, -8, -18.5, -24); }

/** Average slope of the bank, tapered along the river. 0.157 through the town
 *  and eastward is the original figure (the uniform 22/140 this was derived
 *  from); the WEST is deliberately gentler.
 *
 *  Two reasons the west needed its own value rather than inheriting 0.157:
 *
 *  1. It reads better. A narrow upland stream with a short, steep bank looks
 *     like a slot cut in a field; a long shallow one looks like a valley the
 *     stream is running down. Holding the slope constant gave the 28m-wide
 *     headwater a 67m bank — as steep as the estuary's, over a third the run.
 *  2. This is an AVERAGE and the carve is a smoothstep, whose gradient peaks at
 *     1.5x its mean. So a "15.7%" bank actually hits ~23.6% at its steepest
 *     point, which on its own FAILS the 20% road ceiling for any road crossing
 *     it square-on — and road 1 crosses the west bank very nearly square-on to
 *     reach BRIDGES[2]. 0.085 puts the west peak at ~12.8%, comfortably clear.
 *
 *  Town and east are untouched, so this changes nothing that was already tuned. */
function bankSlopeAt(x) { return riverTaper(x, 0.085, 0.157, 0.157); }

/** How far out from the channel edge the bank climbs back to grade, at world x.
 *  Derived from the depth and the slope above rather than tapered independently,
 *  so depth and bank run can never drift apart. West 124m, town 140m (the
 *  original), east 194m. */
export function riverBankRun(x) { return channelDepth(x) / bankSlopeAt(x); }

/** Widest the river ever gets — for conservative, position-independent bounds
 *  (e.g. a broadphase reject before the real per-x test). Not a substitute for
 *  riverHalfWidth(x) in any exclusion test that matters. */
export const RIVER_HALF_WIDTH_MAX = 105;

// Town-section water surface. Retained as a constant because the only things
// that still key off a single number — QUAY_Y, the quay retaining wall, the sun
// glitter — all live inside the pinned x -260..260 stretch where
// waterSurfaceY(x) === this value by construction. Anything spanning the whole
// river must call waterSurfaceY(x) instead.
export const WATER_Y = GROUND_BASE - 18.0;

// ── Bridge ───────────────────────────────────────────────────────────────────
// The main road spine crosses the river on x=0 at roughly z=-120. The deck is a
// flat (gently arched) surface lifted over the channel along that corridor, held
// well ABOVE the low water so the crossing reads as a proper high bridge.
// Every river crossing carried on a lifted deck. Each is an axis-aligned N-S
// corridor: the road runs across the water near x=`x`, and a flat (gently
// arched) deck is held above the channel, ramping back to grade at its ends.
// Add an entry per bridge drawn in design/roads.svg that crosses the water,
// matching its centre to where the road meets the river.
// Each bridge is an ORIENTED corridor, not necessarily axis-aligned N-S: `angle`
// (radians) is the bearing of the crossing, measured the same way heading 0
// means "runs along +/-z" (the old, only, axis) and positive angle rotates the
// corridor's long axis toward +x as z decreases. `angle: 0` (or the field
// omitted) reproduces the original N-S-only behaviour exactly — see
// bridgeWeightOne()'s along/across projection below, which collapses to the
// original |z-b.z|/|x-b.x| test when sin=0/cos=1. Every bridge crossing
// something oblique (the west crossing below) sets this instead of forcing an
// axis-aligned box to swallow the whole sideways drift, which is what made the
// west corridor a 143m-wide slab before this refactor.
export const BRIDGES = [
  // Main bridge — the town spine crossing at the origin corridor. Carries the
  // detailed Tyne Bridge model (see water.js). The flat span is stretched to
  // match the model's cropped deck (world z ≈ -242..+2, towers on each bank) so
  // the roadway the car rides lines up under the visible deck; the ramps ease
  // the ~4-unit lift back to the banks. Crosses square-on to the N-S corridor,
  // so angle stays 0 (omitted) — this entry, and everything it feeds, MUST be
  // bit-for-bit unchanged by the oriented-corridor refactor (see the
  // mainbridge-baseline verification script).
  // `style` (task 13) tells water.js's buildViaducts() which approach
  // treatment to build: 'arch' gets the full masonry (piers + spandrel arches
  // + parapets) to match the Tyne Bridge's own arched aesthetic; 'plain' skips
  // the spandrel arches (deck slab + piers + parapet only) — the ford crossing
  // was never described as a grand structure.
  // rampZ raised 120 -> 200 when the city platform landed. flatZ is UNCHANGED at
  // 122 — that is what the Tyne Bridge GLB's cropped deck is tuned against, so the
  // model still lines up exactly; only the ramps either side got longer.
  //
  // Why: the platform lifts ground to +8.0, but only past the gorge carve's outer
  // edge (rd 320, i.e. z=-440 here), while a 120m ramp only reached rd 242
  // (z=-362). Between the two, neither the platform nor the deck had any
  // influence and the natural gorge bank showed through — a measured 7.9m HOLLOW
  // in the approach at z=-330, which the road then had to dip into and climb back
  // out of. Lengthening the ramp closes the gap: measured lowest approach surface
  // goes -0.3 -> 3.4 against a platform at 8.0, and the arterial's own gradient
  // drops from 12.0%/12.3% (roads 4/5) to 5.1%/8.4%.
  //
  // COST, recorded so it isn't a surprise: onCrossingCorridor() excludes scenery
  // over flatZ + rampZ, so this widens the no-scenery corridor through the city
  // from 484m to 644m of z. If the bridge approach ends up looking bald once task
  // 20's city massing lands, that is why — the fix would be to narrow the
  // exclusion rather than shorten the ramp.
  { x: 0, z: -120, halfX: 14, flatZ: 122, rampZ: 200, deckY: GROUND_BASE + 8.5, style: 'arch' },
  // West crossing — carries lane C10 (bake index 23), which meets the river at
  // its own oblique angle, not square-on to the main spine. Centre (x, z) and
  // `angle` are all measured directly off C10's baked points (see
  // scratchpad/derive-angle.mjs, run against src/roads.data.json road 23): a
  // least-squares line through the 38 points that actually sit in the channel
  // (z between -126 and -20) gives dx/dz = 0.4471 -> angle = atan(0.4471) =
  // 0.4204 rad = 24.09°, and that same line crosses the river centreline
  // itself at (-391.8, -72.6) — matching (x, z) below to the metre.
  //
  // Before the oriented-corridor refactor this had to be modelled as an
  // axis-aligned N-S box, and because C10 crosses at ~24° off that axis, over
  // the RIVER_BANK carve's 140m run the road drifts ~65-90m sideways out of an
  // x-centred corridor before the ground underneath has climbed back near
  // deck height — forcing halfX up to 70 (a 143m-wide deck for a 7.5m lane)
  // just so the fixed 6m x-fade never triggered early. With the corridor
  // itself rotated onto the road's own bearing, `across` (the corridor's own
  // cross-axis distance, see bridgeWeightOne) tracks the actual lane width
  // instead of the sideways drift, so halfX drops to a real lane-sized 12 (7.5m
  // carriageway + parapets + margin -> 2*(12+1.5) = 27m deck, see water.js's
  // deckHalf).
  //
  // flatZ (along-axis half-span) covers the water measured ALONG the road, not
  // straight across it: the channel is ~120m wide (2*RIVER_HALF_WIDTH) but at
  // 24° off square the road covers 120/cos(24.09°) ~= 131m of its own length
  // crossing it, so flatZ ~= 66 (half of that, matching how BRIDGES[0]'s own
  // flatZ relates to its square-on 120m channel). rampZ is set long enough
  // that the ramp's average grade (deckY-to-natural-grade rise over rampZ
  // along-axis metres) stays comfortably under the 14% road-fail ceiling given
  // RIVER_BANK=140m of natural climb — measured against C10's own points
  // (scratchpad tuning) at rampZ=170: peak measured grade on C10 is ~6-7%.
  // deckY is dropped close to grade (GROUND_BASE+2.0, ~3.5m above WATER_Y for
  // clearance) for a plain ford crossing, not a tall bridge — see BRIDGES[0]
  // for the main crossing's own taller +8.5 by comparison.
  {
    x: -392, z: -73, angle: 0.4204,
    halfX: 12, flatZ: 66, rampZ: 170,
    deckY: GROUND_BASE + 2.0, style: 'plain',
  },
  // Far-west crossing — carries road 1 (the long perimeter lane, C1) over the
  // narrow headwater. Added with the river extension: road 1 previously ran
  // north-south out at x ~= -1040 across ground the river now occupies, so
  // without a deck here it would drive into the channel. Measured off the baked
  // road rather than guessed:
  //   * centre (-1038.8, -67.4) is a point ON road 1 (1.1m from its nearest
  //     baked vertex) that also lies on the extended centreline, so the road
  //     needs no re-authoring to meet it.
  //   * angle -0.130 is a least-squares fit through the 75 baked road-1 points
  //     within 80m of the centre, i.e. the same method BRIDGES[1] documents.
  //     NOTE the sign: an earlier pass here read the bearing off only +/-4
  //     vertices and got +0.126, which is 14.5° out. Over the corridor's
  //     along-reach that mis-aims it by ~31m, so the road left the corridor
  //     sideways mid-crossing, picked up a partial deck weight from the `across`
  //     taper and produced a 115% step. Re-fit before ever changing this.
  //   * flatZ 40 covers the channel measured ALONG the road: riverHalfWidth is
  //     28 out here, so the water is 56m wide, and at 7.4° off square the road
  //     covers 56/cos(7.4°) ~= 56.5m of its own length — 28 of half-span plus
  //     margin for the parapets, the waterline and the bank's inner lip.
  //   * deckY GROUND_BASE + 1.0 leaves 4.1m of clearance over the -8.0 water
  //     surface out here (the river falls west->east) — a modest single-span
  //     country bridge, not a second Tyne.
  //
  // KNOWN COMPROMISE — halfX 24 is too wide for a 7.5m lane (a 48m deck), and it
  // is deliberately wide for a reason worth recording rather than "fixing" by
  // trimming it. Road 1 is CURVED here: this is the apex of the perimeter loop's
  // west bend, and it drifts ~25m across over the ~100m of along-reach the ramp
  // needs. Sweeping halfX from 12 to 24 walks the measured worst gradient
  // 47% -> 50% -> 48% -> 44% -> 39% -> 33.7%: anything under 24 leaves the
  // `across` taper cutting in while the road is still deep in the corridor,
  // which ADDS a cliff of its own.
  //
  // 33.7% is the floor because that is what the GROUND does here regardless of
  // any bridge — measured 33.6% with the deck removed entirely. The west river
  // now runs along the escarpment's foot (the scarp foot is z=-97 at this x, and
  // the channel sits at z=-67, i.e. 30m inside the band), so road 1's southern
  // approach climbs the river's south bank and the scarp face AT THE SAME TIME
  // and the two slopes add: over z -20..+19 the ground rises 12.5m in 40m.
  // The bridge is not the problem and cannot fix it. The real fix is to
  // re-author road 1's approach to follow the contour instead of cutting across
  // it (task 22 Part C's first design principle); narrow halfX back to ~12 once
  // that lands.
  {
    x: -1038.8, z: -67.4, angle: -0.130,
    halfX: 24, flatZ: 40, rampZ: 60,
    deckY: GROUND_BASE + 1.0, style: 'plain',
  },
];

// Precompute sin/cos of each bridge's corridor bearing ONCE at module load,
// not per call — bridgeWeightOne() runs for every terrain vertex, every road
// vertex, every scenery instance, and the car every frame, so trig has no
// business being in that hot path. `angle` defaults to 0 (N-S, the original
// behaviour) when a bridge entry omits it, e.g. BRIDGES[0] above.
for (const b of BRIDGES) {
  const a = b.angle || 0;
  b._sin = Math.sin(a);
  b._cos = Math.cos(a);
}

/** World (x, z) at a point `along` the corridor axis and `across` it, from a
 *  bridge's centre — the inverse of the along/across projection bridgeWeightOne
 *  uses. Shared with water.js so the deck slab, piers, parapets, viaduct bays,
 *  abutments and wing walls can all be built by walking the corridor's own
 *  axis instead of assuming it lines up with world Z. At angle=0 this reduces
 *  to (x: b.x + across, z: b.z + along), i.e. exactly the old x/z convention. */
export function bridgePoint(b, along, across) {
  const s = b._sin, c = b._cos;
  // Inverse of [along, across] = [dx*s + dz*c, dx*c - dz*s] for [dx, dz]:
  // dx =  along*s + across*c
  // dz =  along*c - across*s
  return [b.x + along * s + across * c, b.z + along * c - across * s];
}

// Back-compat single-bridge exports (the main bridge = BRIDGES[0]). Prefer the
// array + helpers below; these remain for code referencing the origin crossing.
export const BRIDGE_X = BRIDGES[0].x;
export const BRIDGE_Z = BRIDGES[0].z;
export const BRIDGE_HALF_X = BRIDGES[0].halfX;
export const BRIDGE_FLAT_Z = BRIDGES[0].flatZ;
export const BRIDGE_RAMP_Z = BRIDGES[0].rampZ;
export const BRIDGE_DECK_Y = BRIDGES[0].deckY;
export const BRIDGE_SPAN = BRIDGES[0].flatZ + BRIDGES[0].rampZ;

// ── Start escarpment ─────────────────────────────────────────────────────────
// The car starts up on a much taller, much steeper escarpment south of town
// (task 14) — a proper scarp face, not the old gentle ~3% hill. The road down
// it descends on switchbacks/traverses (design/roads.svg) rather than running
// straight, so the terrain can be dramatic while the road stays drivable — see
// documentation/tasks/14-start-escarpment-and-brow.md for the derivation of
// why raising RIDGE_HEIGHT alone can't fix the opening shot.
//
// The task's original "~36% peak gradient" estimate (1.5 × RIDGE_HEIGHT / band
// = 1.5 × 145 / 600) was wrong — measured peak was actually 43.1%. Two terms
// the estimate ignored: the ridge's own amplitude is modulated by
// `Math.sin(x*0.0043+0.4) * 12`, so the true peak height is up to 157, not
// 145 (1.5 × 157 / 600 = 39.3%); and the base `roll` term stacks up to another
// ~4-5% of z-gradient on top of the scarp's own slope at the worst point. Both
// still apply after the fix below — RIDGE_FOOT_Z was lowered from 100 to 30
// (band 600 -> 670) and the amplitude modulation trimmed from *12 to *8, which
// brings the measured peak down to ~38-39%, safely under the 40% ceiling. See
// the task doc's post-completion note for the full arithmetic.
// Exported so scenery (walls, grass) can know where the overlook is.
// RIDGE_TOP_Z raised from 700 to 760 (play-test fix): at RIDGE_TOP_Z=700 the
// spawn (z=720) sat ON the flat plateau, south of (in front of, looking
// north) the crest — so the crest itself, plus the BROW bump just past it,
// walled off the view down into the valley/city/sky. Widening the
// FOOT..TOP band to 730 (was 670) also lowers the peak gradient a touch,
// which only helps the 40% ceiling — but the real point is that the spawn
// now sits partway up the *climbing* face, below the actual crest, so
// looking north the ground is already on its way down before it ever went
// up. See the sightline check in the play-test notes: nothing between the
// spawn and the city at (0, -480) may exceed the city's own elevation angle.
export const RIDGE_HEIGHT = 145;
export const RIDGE_FOOT_Z = 30;    // fully back at valley level by here
export const RIDGE_TOP_Z = 760;    // fully up on the plateau from here south

// Western shoulder of the highland, lowered so the scarp face and the new west
// river channel don't stack their slopes on top of each other — see the
// westFade block in terrainDisplacement() for the full derivation and the
// measurements that set these. Amplitude is scaled by RIDGE_WEST_SCALE at
// x <= RIDGE_WEST_X0, easing back to full height by RIDGE_WEST_X1.
// Measured outcomes at SCALE 0.45: road 1 33.7% -> 27.9% (and its worst point
// moves off the west crossing entirely, back to the east failure it had before
// the river was extended), road 13 31.2% -> 22.0%, road 14 20.2% -> 13.4% (now
// passing), road 9 9.9% -> 7.6%, and the terrain's own peak 40.6% -> 35.3%,
// back to (180, 472) where it sat before.
//
// X1 was chosen at -520 rather than pushed further east on purpose. Sweeping it
// -620/-520/-420/-320 walks road 13 to 23.8/22.0/20.2/18.7% — real but shallow
// returns, bought by flattening progressively more of the world. Road 13's
// residual is NOT the river/scarp stacking this fade exists to fix; it is the
// pre-existing problem of a country lane crossing the scarp band square-on,
// exactly like road 1 at (895, 471) and road 12 at (1034, 338) on the eastern
// side, which this fade cannot reach at all. That wants the roads re-authored to
// traverse the face (task 22 Part C), not more terrain removed.
export const RIDGE_WEST_SCALE = 0.45;
export const RIDGE_WEST_X0 = -1150;
export const RIDGE_WEST_X1 = -520;

// Car spawn — up on the escarpment plateau, just back from the brow so the road
// ahead crests and drops out of sight. Exported here (task 14 Part B) because
// both the car (main.js) and the roadside scenery (environment.js) need it —
// previously declared separately in each file, which is exactly the kind of
// duplication that drifts out of sync.
// On the tarmac of the plateau ridge road (road 1 in the current bake), at the
// point nearest the old off-road spawn. The re-authored network runs east-west
// across the plateau here and descends the scarp on the east side, so the car
// faces EAST along the lane (see main.js's heading) — the road then crests and
// drops out of sight ahead, and the city sits off to the left.
// Re-measured after the southern-network shift in scripts/bake-roads.mjs moved
// C1 +30m south (to lift its quayside stretch out of the river) — the old
// (16.4, 672.7) was left 29.9m off the lane, which the in-game HUD flagged as
// "C1 off-road". This is the nearest point on the shifted lane.
export const START_X = 22.8;
export const START_Z = 701.9;

// smoothstep: 0 below edge0, 1 above edge1, hermite in between.
function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Precomputed segment table for riverDistance (task 11 Part B load-time
// follow-up): RIVER_CENTERLINE is a module constant, so ax/az/dx/dz/invLenSq
// are the same on every call — there is no reason to recompute them per call,
// let alone per (x, z) sample. riverDistance() is called ~1.45M times during
// the terrain bake (task 12's centreline has 16 segments, up from 6), so
// hoisting this out of the hot loop and into a one-time module-load cost is a
// pure win with zero change to the numbers riverDistance returns.
const RIVER_SEGMENTS = (() => {
  const segs = [];
  for (let i = 0; i < RIVER_CENTERLINE.length - 1; i++) {
    const [ax, az] = RIVER_CENTERLINE[i];
    const [bx, bz] = RIVER_CENTERLINE[i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz || 1e-6;
    segs.push({ ax, az, dx, dz, invLenSq: 1 / lenSq });
  }
  return segs;
})();

/** Shortest distance from (x, z) to the river centreline polyline. */
export function riverDistance(x, z) {
  let best = Infinity;
  for (let i = 0; i < RIVER_SEGMENTS.length; i++) {
    const s = RIVER_SEGMENTS[i];
    let t = ((x - s.ax) * s.dx + (z - s.az) * s.dz) * s.invLenSq;
    t = Math.max(0, Math.min(1, t));
    const px = s.ax + t * s.dx;
    const pz = s.az + t * s.dz;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) best = d;
  }
  return best;
}

// Local brow: a short-wavelength convex bump, moved (play-test fix) from
// z=660 — IN FRONT of the spawn (z=720), where it acted as a second wall on
// top of the ridge crest and finished the job of hiding the city — to
// z=800, BEHIND the spawn. Task 14 Part C's original intent was for this
// bump to hide the road ahead; that is explicitly overridden now, because
// the user has decided seeing the city/sky from the spawn matters more than
// disguising the descent. Placed south of the car it now reads as the rise
// you've just crested (still visible in the mirror/over-the-shoulder), while
// the sightline north stays a clean, monotonic descent. Radius/height
// unchanged — still radially localised (a bump, not a ridge) so it doesn't
// disturb the plateau elsewhere.
//
// height: 7.5 over radius: 85 gives a peak gradient of about
// 7.5 * PI / (2 * 85) ~= 14% — noticeable, drivable, and enough to hide the
// road beyond it from a camera ~2m off the deck. 85m radius on 4m terrain
// quads (task 11) is ~21 quads across the feature — smooth; on the old 10m
// quads it would have been 8 quads and faceted badly.
// ── City platform ────────────────────────────────────────────────────────────
// The town sits on a raised terrace level with the bridge deck, instead of 10.8m
// below it.
//
// The problem this fixes: BRIDGES[0].deckY is +8.0, but the measured ground at
// the city centre (0, -480) was -2.3. The bridge landed almost eleven metres
// above the town it serves, which is backwards — and it is the only reason the
// main crossing needed a 242m approach ramp at all. The real Tyne Bridge lands at
// street level on both banks with the quayside ~25m below; that is the
// arrangement being built here.
//
// THREE PROPERTIES THIS DELIBERATELY HAS:
//
// 1. It FILLS, it never CUTS. The lift is `max(0, target - current) * weight`,
//    so ground already above the platform is untouched. That matters on the
//    south side, where the escarpment's foot is climbing through +10.6 by
//    z=+200: a plain blend toward a flat target would have SHAVED the scarp.
//    Filling also preserves the rolling contour wherever natural ground is
//    already close to the target, so the terrace isn't a dead-flat table.
// 2. It stops at the gorge. The gate is a function of riverDistance, zero until
//    the carve's own outer edge (riverHalfWidth + riverBankRun) and only
//    reaching full lift CITY_PLATFORM_RIVER_CLEAR beyond it. So the channel, the
//    banks, the quayside terrace and the quay walls/roads/warehouses that pass
//    UNDER the bridge deck are all bit-for-bit unchanged — raising ground in that
//    band would have buried them.
// 3. It is a north-bank feature. Centred on the city, its radial falloff means
//    the far side of the river gets a measured 0.17m of lift at (0, +120) —
//    nothing. The south approach is left to the escarpment, which already brings
//    that side close to deck height on its own.
//
// WHY RIVER_CLEAR IS 120 AND NOT SMALLER: the deck's ramp meets grade at z=-362,
// which is riverDistance 242. Pulling full lift in to there (RIVER_CLEAR ~= 40)
// would make the crossing junction perfectly seamless, but it would also mean
// climbing 9.8m in 40m — a 24.5% wall, right where 19-C14, 20-C19 and 24-C16
// already cross at 24-26%. At 120 the climb is 8.2% average / ~12% peak, and the
// deck keeps a modest ~6% approach rise, which reads as an approach should.
const CITY_PLATFORM_Y = GROUND_BASE + 8.5;   // 8.0 — level with BRIDGES[0].deckY
const CITY_PLATFORM_X = 0;
const CITY_PLATFORM_Z = -480;                // CITY_CZ in roads.js / environment.js
const CITY_PLATFORM_R = 350;                 // full lift within this of the centre
const CITY_PLATFORM_FADE = 300;              // eased back to natural over this
const CITY_PLATFORM_RIVER_CLEAR = 120;       // reach full lift this far past the carve

/** Weight of the city platform at (x, z), given a precomputed riverDistance. */
function cityPlatformWeight(x, z, rd) {
  const d = Math.hypot(x - CITY_PLATFORM_X, z - CITY_PLATFORM_Z);
  const radial = 1 - smoothstep(CITY_PLATFORM_R, CITY_PLATFORM_R + CITY_PLATFORM_FADE, d);
  if (radial <= 0) return 0;
  const carveOuter = riverHalfWidth(x) + riverBankRun(x);
  return radial * smoothstep(carveOuter, carveOuter + CITY_PLATFORM_RIVER_CLEAR, rd);
}

const BROW = { x: 20, z: 800, radius: 85, height: 7.5 };
function brow(x, z) {
  const d = Math.hypot(x - BROW.x, z - BROW.z) / BROW.radius;
  if (d >= 1) return 0;
  // Smooth radial falloff — cos² gives zero gradient at both centre and edge.
  const c = Math.cos(d * Math.PI / 2);
  return BROW.height * c * c;
}

/**
 * Smooth rolling displacement (metres) about the base plane, with the river
 * channel carved in. Long wavelengths keep the town drivable; the sum stays
 * gentle (typically ±3 m) away from the water.
 *
 * `rd`, if given, is a precomputed riverDistance(x, z) — pass it when the
 * caller already has that value (the terrain bake's vertex loop needs it a
 * second time for groundTint's river-margin lush colour, and computing it
 * once and sharing it is exact, not an approximation — see task 11's
 * load-time follow-up). Every other caller (the car every frame, road
 * baking, scenery scatter) omits it and gets the original single-call
 * behaviour, computed here.
 */
export function terrainDisplacement(x, z, rd = riverDistance(x, z)) {
  // The rolling contour sums to roughly ±5.8m worst-case. That is fine on open
  // ground, but the river is only 4m deep (WATER_Y -18.5 over a -22.5 bed), so
  // left unchecked the wobble lifts the bed back through the water surface:
  // measured at 6.1% of the water's area, up to 0.97m proud, which reads as
  // mudbanks breaking the water plane rather than a river. So damp roll to zero
  // under the water and ease it back in across the bank — the channel floor is
  // then dead flat at -22.5 and the water is 4m deep edge to edge. The ramp is
  // a smoothstep so the bed→bank transition stays C1 (no crease).
  const hw = riverHalfWidth(x);
  const rollFade = smoothstep(hw, hw + 60, rd);
  const roll = rollFade === 0 ? 0 : rollFade * (
    Math.sin(x * 0.0125) * Math.cos(z * 0.0105) * 2.6 +
    Math.sin(x * 0.0080 - 0.6) * 1.3 +
    Math.cos(z * 0.0090 + 0.4) * 1.3 +
    Math.sin((x + z) * 0.0160 + 1.1) * 0.6);

  // River channel: FLAT-BOTTOMED across the full water width, then the bank
  // climbs back to grade (play-test fix). The old carve eased off starting at
  // rd=0, so the bed was already rising well inside the water's half-width —
  // the ground broke the surface at rd~20 (WATER_Y=-18.5 vs the old profile),
  // burying most of the water plane in the bank, and the eased-off carve
  // combined with the quayside terrace cut below it to leave a berm — a local
  // *rise* in the ground between the water and the quay — instead of a
  // monotonically climbing bank. Holding the full CHANNEL_DEPTH out to
  // RIVER_HALF_WIDTH (river bed = GROUND_BASE - CHANNEL_DEPTH = -22.5
  // everywhere under the water) and only easing back over RIVER_BANK beyond
  // that means the water is actually water edge-to-edge, and the bank +
  // quayside terrace carved into it (below) both sit on a surface that only
  // ever rises going outward.
  // Depth and bank run are now per-x (see the taper block above), so the flat
  // channel floor is `hw` wide and the bank carries the fall over `bankRun` —
  // both scaled together, which is what holds the bank slope at 15.7% from the
  // 28m-wide headwater to the 105m-wide estuary.
  const bankRun = riverBankRun(x);
  const carve = channelDepth(x) * (1 - smoothstep(hw, hw + bankRun, rd));

  // Start escarpment: the southern highland the car starts on. The scarp face
  // is deliberately steep (measured peak ~38-39%, see the const block above) —
  // the road descends it on switchbacks/traverses rather than running straight
  // down, so the landform can be dramatic while the road stays drivable. The
  // lateral terms bend the scarp edge and cut shallow combes into the face so
  // it reads as an eroded landform, not an embankment. edgeBend is added to
  // BOTH ends of the smoothstep, which shifts the whole scarp north/south with
  // x rather than changing its steepness — that keeps the maximum gradient
  // bounded everywhere, which matters: a term that squeezed the band would
  // create local cliffs. Amplitude modulation trimmed to *8 (was *12) as part
  // of the peak-gradient fix above.
  const edgeBend =
    Math.sin(x * 0.0021 + 0.8) * 95 +      // long sweep of the scarp edge
    Math.sin(x * 0.0057 - 1.9) * 34;       // spurs and re-entrants
  const ridgeW = smoothstep(RIDGE_FOOT_Z + edgeBend, RIDGE_TOP_Z + edgeBend, z);
  // The highland is LOWER at its western end. Added with the river extension,
  // for a specific reason: out at x ~= -1040 the scarp's foot sits at z=-97 while
  // the new west channel sits at z=-67, so the channel is 30m INSIDE the scarp
  // band. Anything driving south off the far-west crossing therefore climbs out
  // of the river valley and up the scarp face at the same time, and the two
  // slopes add — a measured 12.5m of rise in 40m (33.7%) on road 1, plus the
  // same stacking behind road 13's 31.2%, road 14's 20.2% and the terrain's
  // 40.6% peak at (-848, 4).
  //
  // Because the FOOT..TOP band is a fixed 730m, the scarp's gradient is directly
  // proportional to its amplitude — so scaling the amplitude down in the west
  // scales the slope down with it, without narrowing the band (a term that
  // squeezed the band would create a local cliff, which is the same trap the
  // edgeBend comment above warns about).
  //
  // The fade is placed well west of everything the escarpment exists FOR: the
  // spawn is at x=22.8 and the opening shot looks north and east over the valley,
  // both far outside x < -700, so the hero landform and its framing are
  // untouched. Only the far-west shoulder comes down.
  const westFade = RIDGE_WEST_SCALE +
    (1 - RIDGE_WEST_SCALE) * smoothstep(RIDGE_WEST_X0, RIDGE_WEST_X1, x);
  const ridge = ridgeW * westFade * (RIDGE_HEIGHT + Math.sin(x * 0.0043 + 0.4) * 8);

  const natural = roll - carve + ridge + brow(x, z);

  // City platform, applied LAST and as a fill (see the const block above): it can
  // only ever raise the surface toward CITY_PLATFORM_Y, never lower it, so the
  // escarpment and the gorge both survive it untouched.
  const pw = cityPlatformWeight(x, z, rd);
  if (pw <= 0) return natural;
  const targetDisp = CITY_PLATFORM_Y - GROUND_BASE;
  return natural + Math.max(0, targetDisp - natural) * pw;
}

/** Deck weight of a single bridge at (x, z): 1 on its flat deck, easing to 0
 *  down the ramps and past the deck edges. Works in the bridge's own local
 *  frame (see BRIDGES' doc comment): `along` the corridor axis gates on
 *  flatZ/rampZ exactly as dz used to; `across` it gates on halfX exactly as dx
 *  used to. At angle=0 (b._sin=0, b._cos=1) along===z-b.z and across===x-b.x,
 *  so this is byte-for-byte the old axis-aligned test for BRIDGES[0]. sin/cos
 *  are read from the bridge object, precomputed once at module load (see
 *  below the BRIDGES array) — no trig in this hot path. */
function bridgeWeightOne(b, x, z) {
  const dx0 = x - b.x, dz0 = z - b.z;
  const along = dx0 * b._sin + dz0 * b._cos;
  const across = dx0 * b._cos - dz0 * b._sin;
  const adz = Math.abs(along);
  const adx = Math.abs(across);
  if (adz >= b.flatZ + b.rampZ || adx >= b.halfX + 6) return 0;
  const wz = 1 - smoothstep(b.flatZ, b.flatZ + b.rampZ, adz);
  const wx = 1 - smoothstep(b.halfX, b.halfX + 6, adx);
  return wz * wx;
}

/** Combined bridge-deck weight at (x, z): the strongest of any crossing. Bridge
 *  corridors don't overlap, so the max is exact. Shared by terrainHeight +
 *  water.js. */
export function bridgeWeight(x, z) {
  let best = 0;
  for (const b of BRIDGES) {
    const w = bridgeWeightOne(b, x, z);
    if (w > best) best = w;
  }
  return best;
}

/** Flat (gently arched) deck height for a bridge at (x, z) (defaults to the
 *  main one). Needs x as well as z now that a corridor can run oblique to the
 *  world axes — the arch camber follows the ALONG-axis distance from the
 *  bridge's centre, which for an angled corridor is a blend of both world
 *  coordinates, not z alone. At angle=0 `along` is exactly the old `dz`, so
 *  this is unchanged for BRIDGES[0] and any other square-on crossing. */
export function bridgeDeckHeight(x, z, b = BRIDGES[0]) {
  const dx0 = x - b.x, dz0 = z - b.z;
  const along = Math.abs(dx0 * b._sin + dz0 * b._cos);
  const span = b.flatZ + b.rampZ;
  return b.deckY + Math.cos((along / span) * (Math.PI / 2)) * 0.5;
}

/** True where (x, z) sits on a bridge's flat roadway corridor — the car uses
 *  this to decide whether to ride the deck layer instead of the ground. */
export function onBridgeRoadway(x, z) {
  for (const b of BRIDGES) {
    const dx0 = x - b.x, dz0 = z - b.z;
    const along = dx0 * b._sin + dz0 * b._cos;
    const across = dx0 * b._cos - dz0 * b._sin;
    if (Math.abs(across) < b.halfX && Math.abs(along) < b.flatZ + b.rampZ) return true;
  }
  return false;
}

/** True where (x, z) is inside any bridge or viaduct corridor — nothing should
 *  be scattered or built here; the structure (water.js's buildBridge/model +
 *  buildViaducts, task 13) owns this ground for the FULL flatZ + rampZ length,
 *  not just the flat deck onBridgeRoadway() covers. Margin widens the excluded
 *  band a little past the +6 the deck weight itself tapers over, so nothing
 *  clips the parapets. */
export function onCrossingCorridor(x, z, margin = 4) {
  for (const b of BRIDGES) {
    const dx0 = x - b.x, dz0 = z - b.z;
    const along = dx0 * b._sin + dz0 * b._cos;
    const across = dx0 * b._cos - dz0 * b._sin;
    if (Math.abs(across) < b.halfX + 6 + margin &&
        Math.abs(along) < b.flatZ + b.rampZ + margin) return true;
  }
  return false;
}

// ── Quayside ─────────────────────────────────────────────────────────────────
// A flat terrace a couple of metres above the water running along both banks of
// the river through the town, with a retaining wall face dropping to the water.
// This is what the Tyne Bridge's towers stand on and what makes the crossing
// read as a city river rather than a stream in a field.
//
// Modelled exactly like the bridge deck: a weight function that is 1 on the
// terrace, easing to 0 outward, blended over groundHeight().

export const QUAY_Y = WATER_Y + 2.5;        // terrace surface height (-16.0)
// Exported because scripts/bake-contours.mjs draws the terrace's centreline into
// design/roads.svg as the guide a quayside road should be authored along —
// re-deriving these numbers there would let the guide drift off the real quay.
//
// Now a function of x rather than a constant, because the river's half-width is.
// In practice it returns the original 62 everywhere it matters: the terrace only
// exists over x -350..350 (QUAY_X_MIN/MAX +/- QUAY_X_FADE) and the width taper is
// pinned flat at 60 across x -260..260, so the only x where this differs from 62
// at all are the outer 90m fade bands where the terrace is already fading to
// nothing. Kept width-aware regardless so the terrace can never detach from the
// waterline if the quay range or the taper is ever widened.
export function quayInner(x) { return riverHalfWidth(x) + 2; }
/** Town-section value (62) — for callers that genuinely want the single number. */
export const QUAY_INNER = 62;
export const QUAY_WIDTH = 26;                    // terrace depth (metres, inland)
// Widened from 30 to 45 (play-test fix, alongside the channel/RIVER_BANK
// change above). The old value was tuned for the old carve, which climbed
// from the centreline and had already cleared QUAY_Y by the time the
// terrace started — so blending the flat terrace back to "natural" ground
// was blending toward something already at or above -16, and monotonic for
// free. The new flat-bottomed channel pushes that crossover point much
// further out (the bank doesn't reach -16 until roughly rd~120), so with
// the old BLEND=30 the terrace-to-natural blend (rd 88-118) was interpolating
// toward ground still several metres BELOW the terrace, producing a shallow
// trough just outboard of the quay — the same class of bug as the original
// berm, just past the terrace instead of before it. Widening to 45 (blend
// ends ~rd 133, close to where natural ground has nearly caught back up to
// -16) shrinks that trough from ~2m to <0.6m across the built-up stretch.
// It does not fully zero it out everywhere (the bank's climb rate varies a
// little with the rolling terrain's phase), but the REQUIRED region — water
// through the flat terrace (rd 0-88) — is exactly flat/monotonic in every
// column checked; the residual is a sub-metre wobble in ordinary bank
// countryside beyond the quay wall, not a berm.
const QUAY_BLEND = 45;                      // ease back to natural bank over this

// The quayside only exists along the built-up stretch of river, not the whole
// meander — otherwise the countryside gets an urban embankment. Expressed as a
// world-x range, since the river runs broadly east-west.
const QUAY_X_MIN = -260;
const QUAY_X_MAX = 260;
const QUAY_X_FADE = 90;                     // taper out over this at each end

/** Weight of the quayside terrace at (x, z): 1 on the flat terrace, 0 away. */
export function quayWeight(x, z) {
  const rd = riverDistance(x, z);
  const inner = quayInner(x);
  // Across the bank: 0 over the water, 1 on the terrace, 0 past the blend.
  if (rd < inner - 1 || rd > inner + QUAY_WIDTH + QUAY_BLEND) return 0;
  const wIn = smoothstep(inner - 1, inner + 1, rd);
  const wOut = 1 - smoothstep(inner + QUAY_WIDTH, inner + QUAY_WIDTH + QUAY_BLEND, rd);
  // Along the river: fade the terrace out at each end of the built-up stretch.
  const wAlong =
    smoothstep(QUAY_X_MIN - QUAY_X_FADE, QUAY_X_MIN, x) *
    (1 - smoothstep(QUAY_X_MAX, QUAY_X_MAX + QUAY_X_FADE, x));
  return wIn * wOut * wAlong;
}

/**
 * Ground surface Y — terrain + carved valley, blended up to the flat quayside
 * terrace where it exists, WITHOUT the bridge deck. This is also the surface
 * the quaysides and the car-under-the-bridge ride on. Always valid everywhere.
 */
export function groundHeight(x, z) {
  const natural = GROUND_BASE + terrainDisplacement(x, z);
  const qw = quayWeight(x, z);
  return qw > 0 ? natural * (1 - qw) + QUAY_Y * qw : natural;
}

/**
 * Bridge-deck surface Y — the ground blended up to the flat, arched deck inside
 * the crossing corridor. Only meaningful where bridgeWeight() > 0; at the
 * corridor edges it eases back to groundHeight() so the two layers meet flush.
 *
 * `bridges` restricts which crossings are considered, and defaults to all of
 * them. A road passes its OWN crossings (see road.deckBridges, decided in
 * scripts/bake-roads.mjs) so that riding a deck somewhere never drags it onto an
 * unrelated bridge elsewhere. That is not hypothetical: road 1 is a 9.9km
 * perimeter lane that genuinely crosses the far-west river at x=-1039 AND passes
 * within 17m of the main bridge's centreline near the town quay, inside its
 * halfX+6 taper band. Blending all bridges gave that point a 0.5 deck weight
 * and a 12m step up out of the quay — a measured 548% gradient. Restricted to
 * its own crossing, road 1 stays at grade by the quay and still ramps onto the
 * far-west deck.
 */
export function bridgeSurfaceHeight(x, z, bridges = BRIDGES) {
  const g = groundHeight(x, z);
  let bestW = 0;
  let bestB = null;
  for (const b of bridges) {
    const w = bridgeWeightOne(b, x, z);
    if (w > bestW) { bestW = w; bestB = b; }
  }
  return bestW > 0 ? g * (1 - bestW) + bridgeDeckHeight(x, z, bestB) * bestW : g;
}

/**
 * Absolute world Y of the drivable surface at (x, z), deck included. This is the
 * "single value" used by everything that is NOT layer-aware: the baked road
 * tarmac (so it lands on the deck), scenery, effects. The car uses the explicit
 * two-layer selection in main.js instead, so it can pass UNDER the bridge.
 */
export function terrainHeight(x, z) {
  return bridgeSurfaceHeight(x, z);
}

/**
 * Upward surface normal from a height function's analytic gradient (central
 * differences), as a plain [nx, ny, nz] array (no three.js — see module doc).
 * terrain.js wraps this into a THREE.Vector3 for the app.
 *
 * eps=1.2 samples the analytic function directly, not the mesh, so raising the
 * ground plane's segment count (task 11) does not affect it.
 */
export function normalArray(heightFn, x, z, eps = 1.2) {
  const hx = heightFn(x + eps, z) - heightFn(x - eps, z);
  const hz = heightFn(x, z + eps) - heightFn(x, z - eps);
  const nx = -hx / (2 * eps);
  const ny = 1;
  const nz = -hz / (2 * eps);
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}
