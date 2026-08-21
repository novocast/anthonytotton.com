// Per-class road properties. Split out of roads.js (task 41) so
// scripts/bake-terrain.mjs can read pavement/shoulder widths for the road
// corridor bake without pulling in three.js and the rest of roads.js's
// browser-only dependencies. src/roads.js re-exports this unchanged.
export const ROAD_STYLE = {
  arterial: { pavement: false, shoulder: true, lamps: false, frontages: false, boundary: 'armco', offset: 5.5, collide: 'hard' },
  street: { pavement: true, shoulder: false, lamps: true, frontages: true, boundary: 'railing', offset: 4, collide: 'soft' },
  lane: { pavement: false, shoulder: true, lamps: false, frontages: false, boundary: 'hedge', offset: 4.2, collide: 'soft' },
  ridge: { pavement: false, shoulder: true, lamps: false, frontages: false, boundary: 'wall', offset: 3.6, collide: 'soft' },
  quay: { pavement: true, shoulder: false, lamps: true, frontages: true, boundary: 'quayrail', offset: 4.5, collide: 'hard' },
  country_road: { pavement: false, shoulder: true, laybys: true, lamps: false, frontages: false, boundary: 'hedge', offset: 4.2, collide: 'soft' },
  town_road: { pavement: true, shoulder: false, lamps: true, frontages: true, boundary: 'railing', offset: 4, collide: 'soft' },
  town_dual_carriageway: { pavement: true, shoulder: false, lamps: true, frontages: false, boundary: 'armco', offset: 6, collide: 'hard' },
  town_avenue: { pavement: true, pavementWidth: 3.6, median: true, lampSpacing: 30, shoulder: false, lamps: true, frontages: true, boundary: 'railing', offset: 5, collide: 'soft' },
  quay_road: { pavement: true, shoulder: false, lamps: true, frontages: true, boundary: 'quayrail', offset: 4.5, collide: 'hard' },
  bridge_road: { pavement: false, shoulder: false, lamps: true, frontages: false, boundary: 'armco', offset: 5.5, collide: 'hard' },
  ridge_road: { pavement: false, shoulder: true, lamps: false, frontages: false, boundary: 'wall', offset: 3.6, collide: 'soft' },
  industrial_road: { pavement: true, shoulder: false, lamps: true, frontages: false, boundary: 'armco', offset: 5, collide: 'hard' },
  roundabout: { pavement: true, shoulder: false, lamps: true, frontages: false, boundary: 'railing', offset: 7, collide: 'hard' },
};

// Roads baked before data-class existed have no class — treat as lane.
export function styleFor(road) {
  return ROAD_STYLE[road.type] || ROAD_STYLE[road.class] || ROAD_STYLE.lane;
}
