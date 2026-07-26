// Distance rings for world scenery. Every layer states which ring it belongs to
// so the near frame can be dense while the far field stays cheap. See
// documentation/tasks/15-scenery-batching-and-lod.md.
export const LOD = {
  NEAR: 90,    // real 3D geometry + grass tufts + close detail
  MID: 420,    // crossed alpha cards
  FAR: 1400,   // buildings, hedgerow/wall ribbons + ground tint only
};
