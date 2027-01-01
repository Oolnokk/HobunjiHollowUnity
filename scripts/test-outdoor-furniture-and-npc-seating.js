#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');

const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Guards shared outdoor management and NPC seat integration.
const legSource = fs.readFileSync('docs/js/procedural-leg-animation.js', 'utf8'); // Guards the NPC avatar-sink measurement and seated anatomy math.
const dewVatSource = fs.readFileSync('docs/js/dew-vats.js', 'utf8'); // Guards assignment migration when a processor moves.
const farmEditorSource = fs.readFileSync('docs/js/farm-editor.js', 'utf8'); // Guards farm-layout save/load round-tripping of processor rotation.
const npcPathfindingSource = fs.readFileSync('docs/js/npc-pathfinding.js', 'utf8'); // Guards NPC pathing to an occupied seat tile.
const inn = JSON.parse(fs.readFileSync('docs/config/maps/map_i_inn.json', 'utf8'));
const generalStore = JSON.parse(fs.readFileSync('docs/config/maps/map_i_general_store.json', 'utf8'));
const kunjiF1 = JSON.parse(fs.readFileSync('docs/config/maps/map_i_kunjis_potions_F1.json', 'utf8'));
const kunjiF2 = JSON.parse(fs.readFileSync('docs/config/maps/map_i_kunjis_potions_F2.json', 'utf8'));
const temple = JSON.parse(fs.readFileSync('docs/config/maps/map_i_temple.json', 'utf8'));
const stationById = (map, id) => map.npcStations.find(station => station.id === id);

assert.match(gameSource,
  /function moveProcessingFurniture[\s\S]{0,900}worldObjects\.delete[\s\S]{0,500}worldObjects\.set[\s\S]{0,300}retargetAssignments[\s\S]{0,200}saveFarmLayout\(\)/,
  'processors can move without rebuilding or losing their active object state');
assert.match(gameSource,
  /function rotateProcessingFurniture[\s\S]{0,500}obj\.mesh\.rotation\.y[\s\S]{0,200}saveFarmLayout\(\)/,
  'processor rotation is applied and persisted');
assert.match(gameSource,
  /function removeProcessingFurniture[\s\S]{0,400}obj\.getJob\?\.\(\)[\s\S]{0,700}returned to inventory/,
  'idle processors can be removed while active aging jobs are protected');
assert.match(dewVatSource,
  /function retargetAssignments[\s\S]{0,500}rec\.assignedVatId = newVatId[\s\S]{0,300}saveWorldLivestock/,
  'moving or removing a squeezing vat updates persistent livestock assignments');
assert.match(farmEditorSource,
  /function furnitureRecords[\s\S]{0,600}records\.push\(\{ key: obj\.furnitureKey, col: obj\.col, row: obj\.row, rotYDeg: obj\.rotYDeg \|\| 0/,
  'processor rotation is serialized into farm saves');
assert.match(farmEditorSource,
  /savedProcessing\.forEach\(\(saved, index\) => \{[\s\S]{0,380}const \{ key, col, row, job, rotYDeg \} = saved \|\| \{\};[\s\S]{0,480}makeProcessingFurniture\(col, row, key, job, rotYDeg \|\| 0\)/,
  'processor rotation is restored from farm saves');

const stools = inn.furniture.filter(item => item.itemKey === 'stoolFurniture'); // All eight downstairs inn seats surround the two tables.
assert.equal(stools.length, 8, 'the inn still contains all eight stools');
const expectedRotations = new Map([
  ['fmqj09loev97n', 270], ['fmqj09mimuxmp', 90], ['fmqj09n8jvodq', 0], ['fmqj09nuf46cg', 180],
  ['fmqj09r8s0x0a', 180], ['fmqj09s9gcu2r', 270], ['fmqj09t02hklm', 90], ['fmqj09tmmlrts', 0],
]);
for (const stool of stools) {
  const effectiveRotY = ((Number(stool.gridRot || 0) + Number(stool.rotY || 0)) % 360 + 360) % 360; // Grid quarter-turns are authoritative; rotY is only the residual fine rotation after migration.
  assert.equal(effectiveRotY, expectedRotations.get(stool.id), `${stool.id} is turned toward its table after grid rotation`);
}

const authoredSeatBindings = [
  [generalStore, 'station_p2x4t', 'stoolFurniture', 0],
  [kunjiF1, 'station_0qpky', 'stoolFurniture', 0],
  [kunjiF1, 'station_kaboku_dayoff', 'benchFurniture', 0],
  [kunjiF1, 'station_kinami_dayoff', 'benchFurniture', 1],
  [kunjiF2, 'station_jayis', 'chairSimpleFurniture', 0],
  [kunjiF2, 'station_njyek', 'chairSimpleFurniture', 0],
  [temple, 'station_temple_pew_6', 'benchLongFurniture', 1],
  [temple, 'station_temple_pew_7', 'benchLongFurniture', 0],
  [temple, 'station_temple_pew_8', 'benchLongFurniture', 1],
  [temple, 'station_temple_pew_9', 'benchLongFurniture', 0],
  [temple, 'station_temple_pew_10', 'benchLongFurniture', 1],
  [temple, 'station_temple_pew_11', 'benchLongFurniture', 0],
];
for (const [map, id, furnitureKey, seatIndex] of authoredSeatBindings) {
  const station = stationById(map, id);
  assert(station, `${id} still exists`);
  assert.equal(station.pose, 'sit', `${id} remains a sit station`);
  assert.equal(station.furnitureKey, furnitureKey, `${id} identifies its actual seat furniture`);
  assert.equal(station.seatIndex, seatIndex, `${id} identifies the intended seat anchor`);
  if (station.furnitureId) {
    const piece=map.furniture.find(f=>f.id===station.furnitureId);
    assert.equal(piece?.itemKey,furnitureKey,`${id} binds to real furniture, even when its original schedule tile differs`);
    assert.equal(station.sourceFurnitureId,station.furnitureId,'layout moves the named chair and its station together');
  }
}
for (const id of ['station_temple_counsel_teacup', 'station_temple_counsel_ring_1', 'station_temple_counsel_ring_2', 'station_temple_counsel_ring_3', 'station_temple_counsel_ring_4', 'station_temple_counsel_ring_5', 'station_temple_counsel_ring_6']) {
  const station = stationById(temple, id);
  assert(station, `${id} still exists`);
  assert.equal(station.pose, 'sit', `${id} remains a floor-sit pose`);
  assert.equal(station.furnitureKey, undefined, `${id} is not incorrectly snapped onto furniture`);
}

assert.match(gameSource,
  /pose: 'sit', furnitureKey, seatIndex: 0/,
  'chair-propagated stations retain the source furniture needed to resolve an authored seat');
// Execute the live seat-owner function so the ground-seat path cannot mask a lost chair fallback.
const vm = require('node:vm');
const seatStart = gameSource.indexOf('      const npcFloorSeatTransforms =');
const seatEnd = gameSource.indexOf('      function npcSeatNavigationTarget', seatStart);
assert.ok(seatStart >= 0 && seatEnd > seatStart, 'the NPC seat owner can be isolated');
const chair = { x: 4.5, z: 7.5, y: 0.5 };
const seatCalls = [];
const seatContext = {
  window: { FurnitureTableSystem: { seatTransform: () => null } },
  DECORATIVE_FURNITURE_DEFS: { testChair: { sit: true, fw: 2, fd: 1 } },
  resolveSeatWorldTransform(...args) { seatCalls.push(args); return chair; },
};
const resolveNpcSeat = vm.runInNewContext(gameSource.slice(seatStart, seatEnd) + '\nnpcSeatTransformForTarget;', seatContext);
const target = { pose: 'sit', furnitureKey: 'testChair', area: 'i_inn', c: 4, r: 7, rotY: 90, seatIndex: 1 };
assert.equal(resolveNpcSeat(target), chair, 'unloaded chairs still use the shared player seat-anchor resolver');
assert.deepEqual(seatCalls, [['testChair', 4, 7, 2, 1, 90, 1]], 'the shared resolver receives the authored NPC seat');
seatContext.window.FurnitureTableSystem.requiresLiveSeat = () => true;
assert.equal(resolveNpcSeat(target), null, 'a loaded map does not use stale coordinates for missing chairs');
seatContext.window.FurnitureTableSystem.seatTransform = () => chair;
assert.equal(resolveNpcSeat(target), chair, 'live chair transforms take priority over the fallback');
assert.equal(seatCalls.length, 1);
assert.match(gameSource,
  /this\.legs\.update\(dt, this\._moveSpeedTiles, !isVisibleArea, seatedPose, \{ allowSpeedRun: this\._npcRunning \}\)/,
  'NPC legs receive the same seated-pose data as player legs');
assert.match(npcPathfindingSource,
  /allowOccupiedTarget[\s\S]{0,500}c === targetC && r === targetR/,
  'NPC pathing allows the occupied chair only as its final destination');
assert.match(gameSource,
  /root\.position\.x = seatTransform\.x[\s\S]{0,1100}seatTransform\.y - scaledPosteriorY[\s\S]{0,550}seatTransform\.facingRad/,
  'seated NPC bodies align, lower, and face using the authored seat transform');
assert.match(gameSource,
  /root\.rotation\.y = this\.rot;[\s\S]{0,240}this\.legs\?\.group[\s\S]{0,120}rawRot - root\.rotation\.y/,
  'NPC portrait planes use deadzone facing while procedural feet retain exact logical facing');
assert.match(legSource, /get standingPosteriorY\(\) \{ return posteriorY; \}/,
  'NPC chair sinking reads the LIVE standing posterior height after independent leg-length edits');
assert.match(legSource,
  /const standingPosteriorY = chain\.hip\.position\.y;[\s\S]{0,700}const fullLegLength = Math\.max\(0\.001, standingPosteriorY - contactY\);/,
  'seated bone lengths stay tied to the character posterior-to-foot anatomy instead of chair height');
assert.match(legSource,
  /planePoint: new THREE\.Vector3\(posteriorX, posteriorY, 0\)/,
  'the seated surface plane is solved in the post-sink avatar-local posterior frame');
assert.doesNotMatch(legSource,
  /const posteriorY = \(Number\.isFinite\(seatY\)[\s\S]{0,250}const fullLegLength/,
  'floor-relative seat height never replaces the character posterior when calculating bone length');

console.log('outdoor furniture management and NPC seating tests passed');
