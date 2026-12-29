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
console.log('wilderness road tests passed');
