#!/usr/bin/env node
'use strict';
// Every wilderness zone must get one unbroken, walkable road network joining
// the Hollow gate, the reserved chief camp and (where the zone has them) the
// southern trade exit and the far-north gate. See docs/js/wilderness-roads.js.
const assert = require('node:assert/strict');
const zones = require('./wilderness-road-harness.js');

for (const zoneId of zones.zoneIds) {
  const { merged, workspace } = zones.build(zoneId, 'road-test');
  assert.deepEqual(zones.check(merged, workspace), [], zoneId);
  // Delivery points stand on level ground right beside the road, near the named gate.
  const depot = zones.roads.DEPOTS[zoneId];
  if (depot) {
    const building = merged.buildings.find(b => b.id === depot.id), circle = merged.roads.anchors[depot.anchor];
    assert.ok(building && circle, `${zoneId} has its depot and delivery circle`);
    assert.ok(merged.tiles.get(`${circle.col},${circle.row}`).road, 'the circle is on the road');
    const gapX = Math.max(building.gridX - circle.col, circle.col - (building.gridX + building.footprintW), 0);
    const gapZ = Math.max(building.gridZ - circle.row, circle.row - (building.gridZ + building.footprintD), 0);
    assert.ok(Math.max(gapX, gapZ) <= 5, 'the depot is right beside its circle');
    assert.ok(Math.abs(circle.row - merged.roads.anchors[depot.near].row) <= 60, 'near its gate');
    const ground = [...merged.tiles.values()].filter(t => t.depotGround);
    assert.ok(ground.length && ground.every(t => !t.road && t.elevTier === building.elevTier), 'one level pad');
  }
  if (zoneId !== 'map_northern_cliffs') continue;
  const north = merged.roads.anchors.northGate;
  assert.equal(north.row, 0, 'the north gate sits on the far northern edge');
  assert.equal(workspace.northGate.col, north.col);
  assert.ok([...merged.tiles.values()].some(t => t.road && t.type === 'ramp'), 'climbing the cliffs takes ramps');
  const route = zones.roads.route(merged, 'hollow', 'northGate');
  for (const step of route) assert.ok(merged.tiles.get(`${step.col},${step.row}`).road, 'patrol routes stay on the road');
  for (let i = 1; i < route.length; i++) {
    assert.ok(Math.max(Math.abs(route[i].col - route[i - 1].col), Math.abs(route[i].row - route[i - 1].row)) === 1, 'no gaps in the route');
  }
}
// Where roads join or run side by side there is no ledge across them that would
// stop a wagon (seeds that used to have half-tier seams).
for (const [zoneId, seed] of ['map_northern_cliffs', 'map_western_slope'].flatMap(z => ['a', 'b', 'c'].map(s => [z, s]))) {
  const { merged } = zones.build(zoneId, seed);
  for (const tile of merged.tiles.values()) {
    if (!tile.road) continue;
    for (const key of [`${tile.c + 1},${tile.r}`, `${tile.c},${tile.r + 1}`]) {
      const next = merged.tiles.get(key);
      if (!next?.road) continue;
      const height = t => (t.type === 'ramp' ? t.rampElevation : t.elevTier);
      assert.ok(Math.abs(height(tile) - height(next)) <= 0.3, `${zoneId} ${seed}: ledge at ${key}`);
    }
  }
}

console.log('wilderness road tests passed');
