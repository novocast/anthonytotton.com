import * as THREE from 'three';

/**
 * Spatial bucketing for static world scenery.
 *
 * Three.js frustum-culls per mesh, so a single map-wide InstancedMesh is always
 * submitted in full regardless of how much of it is actually in view. Bucketing
 * splits scenery into fixed grid cells, each rendered as its own small set of
 * InstancedMeshes, so distance (and, once cell-sized, frustum) culling can
 * reject whole cells that are behind the camera or beyond a per-layer LOD ring
 * (see src/lod.js) instead of submitting everything every frame.
 *
 * Usage: a builder registers items with `add(x, z, item)`, then calls
 * `build(parent, factory)` once. `factory(items, cell)` returns the Object3D
 * (usually an InstancedMesh or a small Group of them) for that cell, or a
 * falsy value to skip it. The returned handle's `update(carPosition, {min,
 * max})` toggles cell visibility by distance from the car.
 *
 * Cells with too few items to justify their own InstancedMesh (see the
 * `minItems` floor) are merged into one "sparse" cell that always renders —
 * an InstancedMesh of 2 or 3 instances is pure overhead, and there are few
 * enough of them overall that always drawing them costs nothing.
 */
export const CELL_SIZE = 200;

export function createBucketGrid(cellSize = CELL_SIZE) {
  const cells = new Map();          // "cx,cz" -> { cx, cz, items: [] }
  const key = (cx, cz) => `${cx},${cz}`;
  let built = [];

  return {
    add(x, z, item) {
      const cx = Math.floor(x / cellSize);
      const cz = Math.floor(z / cellSize);
      const k = key(cx, cz);
      let c = cells.get(k);
      if (!c) { c = { cx, cz, items: [] }; cells.set(k, c); }
      c.items.push(item);
    },

    /** Build one Object3D per non-empty cell via the supplied factory. */
    build(parent, factory, { minItems = 8 } = {}) {
      const sparse = { items: [], sparse: true };
      const groups = [];
      for (const c of cells.values()) {
        if (c.items.length < minItems) sparse.items.push(...c.items);
        else groups.push(c);
      }
      if (sparse.items.length) groups.push(sparse);

      built = [];
      for (const c of groups) {
        const obj = factory(c.items, c);
        if (!obj) continue;
        c.group = obj;
        c.centre = c.sparse ? null : new THREE.Vector2(
          (c.cx + 0.5) * cellSize,
          (c.cz + 0.5) * cellSize,
        );
        parent.add(obj);
        built.push(c);
      }
    },

    /**
     * Hide cells outside [min, max] metres of the car. Frustum culling then
     * handles the rest per-mesh, which is now meaningful because meshes are
     * cell-sized rather than covering the whole map. The sparse merge-cell (if
     * any) always renders — it's cheap and its items may be scattered anywhere.
     */
    update(pos, { min = 0, max = Infinity } = {}) {
      const outer2 = (max + cellSize) ** 2;
      const inner2 = Math.max(0, min - cellSize) ** 2;
      for (const c of built) {
        if (c.centre === null) { c.group.visible = true; continue; }
        const dx = c.centre.x - pos.x;
        const dz = c.centre.y - pos.z;
        const d2 = dx * dx + dz * dz;
        c.group.visible = d2 < outer2 && d2 >= inner2;
      }
    },
  };
}
