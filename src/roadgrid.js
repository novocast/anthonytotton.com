/**
 * Uniform spatial index for road segments. Segment bounding boxes are padded
 * before insertion so a point query only needs its own cell.
 */
export const ROAD_GRID_CELL = 60;

export function createRoadGrid(segments, cellSize = ROAD_GRID_CELL, padding = 12) {
  const cells = new Map();
  const key = (x, z) => `${x},${z}`;

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    const minX = Math.min(segment.ax, segment.bx) - padding;
    const maxX = Math.max(segment.ax, segment.bx) + padding;
    const minZ = Math.min(segment.az, segment.bz) - padding;
    const maxZ = Math.max(segment.az, segment.bz) + padding;
    const x0 = Math.floor(minX / cellSize);
    const x1 = Math.floor(maxX / cellSize);
    const z0 = Math.floor(minZ / cellSize);
    const z1 = Math.floor(maxZ / cellSize);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const cellKey = key(cx, cz);
        let cell = cells.get(cellKey);
        if (!cell) {
          cell = [];
          cells.set(cellKey, cell);
        }
        cell.push(index);
      }
    }
  }

  return {
    cellSize,
    candidates(x, z) {
      return cells.get(key(Math.floor(x / cellSize), Math.floor(z / cellSize))) ?? [];
    },
    cellCount: cells.size,
  };
}
