#!/usr/bin/env node
'use strict';
// Flasks fly on the thrown-weapon model and report the first thing they strike.
const assert = require('node:assert/strict');
const loadThrownFlight = require('./load-thrown-flight.js');

const window = {};
const world = { wallX: null, cover: false };
let coverStruck = 0;
window.NearbyVolumeCollision = { segmentHit: (a, b) => world.cover && a.x < 2 && b.x >= 2 ? { t: (2 - a.x) / (b.x - a.x), onImpact: () => coverStruck++ } : null };
const R = loadThrownFlight(window, { canOccupyAt: x => world.wallX == null || x / 64 < world.wallX });

const origin = { x: 0, y: 1, z: 0 }, level = { x: 1, y: 0, z: 0 };
const fly = () => R.predictThrownFlight({ origin, direction: level });

const open = fly();
assert.equal(open.kind, 'ground', 'a level throw drops to the floor like a thrown weapon');
assert(open.point.x > 3 && open.point.x < 6, 'payloads fall far sooner than thrown weapons, which hold true for 6 tiles');
assert.equal(open.point.y, 0, 'a ground contact reports the floor itself');

world.wallX = 3;
const wall = fly();
assert.equal(wall.kind, 'solid-tile');
assert(Math.abs(wall.point.x - 3) < 0.15 && wall.point.y > 0.5, 'the contact point is on the wall, at flight height');

world.cover = true;
assert.equal(fly().kind, 'cover');
assert.equal(coverStruck, 0, 'prediction has no side effects');
const flight = R.createThrownFlight({ origin, direction: level });
let contact = null;
for (let i = 0; i < 120 && !contact; i++) contact = R.stepThrownFlight(flight, 1 / 30);
assert(Math.abs(contact.point.x - 2) < 0.01);
assert.equal(coverStruck, 1, 'the live flight lets struck cover react once');

world.cover = false; world.wallX = null;
const up = R.predictThrownFlight({ origin, direction: { x: 0, y: 1, z: 0 } });
assert.equal(up.kind, 'ground', 'a straight-up lob comes back down');
assert(R.predictThrownFlight({ origin, direction: R.thrownAimDirection(origin, { x: 1, y: 0.2, z: 0 }) }).point.x < 1.2, 'a close ground aim lands on the aim point');
for (const x of [4, 7]) {
  const lob = R.predictThrownFlight({ origin, direction: R.thrownLobDirection(origin, { x, y: 0.5, z: 0 }) });
  assert(Math.abs(lob.point.x - x) < 1, 'NPC lobs compensate for the drop: ' + x + ' landed at ' + lob.point.x);
}
console.log('Thrown flask flight: drop, wall, cover and lob contacts passed.');
