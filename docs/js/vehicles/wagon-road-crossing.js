// Where a road leaves the map (window.WagonRoadCrossing): which travel spot a moving wagon has reached, and where it
// comes out on the other side. js/vehicles/wagon-prototype.js does the moving; this is only geometry, so it runs in
// Node tests. Positions are world tiles, angles radians (atan2(z, x)).
(function (root) {
  'use strict';
  const REACH = 3;        // Tiles from the draft animal to the travel spot.
  const ROAD_NEAR = 3;    // A spot connects a road when one is paved this close to it.
  const TOWARD = 0.7;     // cos 45°: driving at the spot, not past it.
  const ON_SPOT = 1.2;

  const centre = exit => ({ x: exit.col + 0.5, z: exit.row + 0.5 });

  function hasRoad(at, onRoad) {
    for (let dz = -ROAD_NEAR; dz <= ROAD_NEAR; dz++) {
      for (let dx = -ROAD_NEAR; dx <= ROAD_NEAR; dx++) if (onRoad(at.x + dx, at.z + dz)) return true;
    }
    return false;
  }

  // The road's end the wagon has reached, or null. `animal` leads; `hinge` is the front of the wagon.
  function reached({ animal, hinge, heading, moving }, exits, onRoad) {
    if (!moving || !(onRoad(animal.x, animal.z) || onRoad(hinge.x, hinge.z))) return null;
    let best = null, range = REACH;
    for (const exit of exits) {
      const at = centre(exit), dx = at.x - animal.x, dz = at.z - animal.z, distance = Math.hypot(dx, dz);
      if (distance > range) continue;
      if (distance > ON_SPOT && (dx * Math.cos(heading) + dz * Math.sin(heading)) / distance < TOWARD) continue;
      if (!hasRoad(at, onRoad)) continue;
      best = exit; range = distance;
    }
    return best;
  }

  // Which way leads into the map from an arrival point: away from the spot that leads back, else toward the middle.
  function inward(arrival, exits, cols, rows) {
    let back = null, range = 6;
    for (const exit of exits) {
      const at = centre(exit), d = Math.hypot(at.x - arrival.x, at.z - arrival.z);
      if (d < range && d > 0.75) { back = at; range = d; }
    }
    if (back) return Math.atan2(arrival.z - back.z, arrival.x - back.x);
    return Math.atan2(rows / 2 - arrival.z, cols / 2 - arrival.x);
  }

  // A pose for the hitch near the arrival, preferring the road and a heading into the map. `fits(x, z, heading)`.
  function arrivalPose(arrival, heading, { fits, onRoad, lead }) {
    let best = null;
    const dx = Math.cos(heading), dz = Math.sin(heading);
    for (let along = 0; along <= 14; along += 0.5) {
      for (const across of [0, 0.5, -0.5, 1, -1, 2, -2]) {
        for (const turn of [0, 1, -1, 2, -2, 4, -4]) {
          const facing = heading + turn * Math.PI / 8;
          const x = arrival.x + dx * along - dz * across, z = arrival.z + dz * along + dx * across;
          const road = k => (onRoad(x + Math.cos(facing) * k, z + Math.sin(facing) * k) ? 1 : 0);
          const score = 3 * road(0) + 3 * road(lead) + 2 * road(lead + 3) - 0.5 * along - Math.abs(across) - 0.8 * Math.abs(turn);
          if (best && score <= best.score) continue;
          if (fits(x, z, facing)) best = { x, z, heading: facing, score };
        }
      }
    }
    return best;
  }

  root.WagonRoadCrossing = { reached, inward, arrivalPose };
})(typeof window !== 'undefined' ? window : globalThis);
