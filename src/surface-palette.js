/**
 * Task 38 Part C — the surface paint palette. One shared definition, imported
 * by the renderer (environment.js, surface-tiles.js), the bake script
 * (scripts/bake-surface.mjs), and eventually the brush editor (task 39).
 *
 * Index 0 is what an unpainted tile — a manifest entry with no id/blend
 * files (task 38 Part B) — means: grass.
 *
 * Seeded from src/parcels.js's LAND_USE (pasture..woodland, same keys and
 * colours) plus grass, dirt, gravel, and — reserved, unused until task 42 —
 * tarmac and pavement. `scatter` is a hook for task 39's brushes and the
 * eventual grass replacement; left null/populated here so the format doesn't
 * reshape later.
 *
 * `edgeHardness` (0 = feathers wide, 1 = thresholds razor-sharp) is a
 * per-material property so tarmac/gravel can read crisp while grass/meadow
 * blend soft, off the same blend-weight data (task 38 Part A).
 *
 * Colours below are the naturalistic tones (task 39 Part D) — task 38 shipped
 * this file with maximally-distinct debug swatches instead, to make paint
 * identity trivially eyeball-able independent of tone while the CPU-vertex
 * paint path was being verified against the real field boundaries. That
 * verification is done (task 38's definition of done #5), so this reverts to
 * the real values, tuned for `grass`, `meadow`, `cereal`, `ploughed`, `mown`,
 * `rough`, `dirt` and `gravel` — the materials task 39 Part D makes work end
 * to end. `pasture`/`rape`/`woodland` keep sensible natural tones too (they
 * still drive the initial parcel bake) but are not yet in the brush's
 * selectable list — see BRUSHABLE_MATERIAL_KEYS below.
 */
export const SURFACE_MATERIALS = [
  { key: 'grass', name: 'Grass', colour: 0x6f8f4a, roughness: 0.92, edgeHardness: 0.15, albedo: null, scatter: null },
  { key: 'pasture', name: 'Pasture', colour: 0x6f8f4a, roughness: 0.9, edgeHardness: 0.15, albedo: null, scatter: null },
  { key: 'meadow', name: 'Meadow', colour: 0x7d9850, roughness: 0.85, edgeHardness: 0.15, albedo: null, scatter: 'longgrass' },
  { key: 'cereal', name: 'Cereal', colour: 0xc0aa63, roughness: 0.8, edgeHardness: 0.3, albedo: null, scatter: 'wheat' },
  { key: 'mown', name: 'Mown', colour: 0xbdae76, roughness: 0.75, edgeHardness: 0.25, albedo: null, scatter: 'bales' },
  { key: 'ploughed', name: 'Ploughed', colour: 0x7a6247, roughness: 0.95, edgeHardness: 0.2, albedo: null, scatter: 'furrow' },
  { key: 'rape', name: 'Rape', colour: 0xd4c24a, roughness: 0.8, edgeHardness: 0.2, albedo: null, scatter: 'rape' },
  { key: 'rough', name: 'Rough', colour: 0x5e7442, roughness: 0.95, edgeHardness: 0.1, albedo: null, scatter: null },
  { key: 'woodland', name: 'Woodland', colour: 0x3d5a2c, roughness: 0.95, edgeHardness: 0.1, albedo: null, scatter: 'trees' },
  { key: 'dirt', name: 'Dirt', colour: 0x6b6862, roughness: 0.9, edgeHardness: 0.5, albedo: null, scatter: null },
  { key: 'gravel', name: 'Gravel', colour: 0x8a8378, roughness: 0.95, edgeHardness: 0.85, albedo: null, scatter: null },
  // Reserved for task 42 (roads become paint) — kept here now so the palette
  // index space and shader array size never have to change shape later.
  { key: 'tarmac', name: 'Tarmac', colour: 0x3a3a3d, roughness: 0.7, edgeHardness: 0.95, albedo: null, scatter: null },
  { key: 'pavement', name: 'Pavement', colour: 0x9a958c, roughness: 0.85, edgeHardness: 0.9, albedo: null, scatter: null },
];

// Task 39 Part D's starting set — the materials the brush can actually paint.
// `pasture`/`rape`/`woodland` still exist for the parcel bake and are
// reserved for later the same way `tarmac`/`pavement` are; painting them by
// hand before they have their own tuned brush behaviour isn't in scope here.
export const BRUSHABLE_MATERIAL_KEYS = [
  'grass', 'meadow', 'cereal', 'ploughed', 'mown', 'rough', 'dirt', 'gravel',
];

export const DEFAULT_MATERIAL_INDEX = 0; // 'grass'
export const SURFACE_MATERIAL_COUNT = SURFACE_MATERIALS.length;

const keyToIndex = new Map(SURFACE_MATERIALS.map((material, index) => [material.key, index]));

export function materialIndexForKey(key) {
  const index = keyToIndex.get(key);
  if (index === undefined) throw new Error(`Unknown surface material key: "${key}"`);
  return index;
}

export function materialAtIndex(index) {
  const material = SURFACE_MATERIALS[index];
  if (!material) throw new Error(`Unknown surface material index: ${index}`);
  return material;
}

export const BRUSHABLE_MATERIAL_INDICES = BRUSHABLE_MATERIAL_KEYS.map(materialIndexForKey);
