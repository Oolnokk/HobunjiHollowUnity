'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', name), 'utf8');
const window = {};
const context = vm.createContext({ window });
vm.runInContext(read('farm-buildings.js'), context);
vm.runInContext(read('grid-tile-accessors.js'), context);
const worldObjects = new Map(); // Same tile registry used by production and incubator lifecycle methods.
const barns = [{ col: 1, row: 1, w: 2, h: 3, stage: 'foundation' }];
window.FarmBuildings.init({ TileType: {}, worldObjects });
window.GridTileAccessors.init({ getFarmBuildings: () => barns });
const blocked = window.GridTileAccessors.isFarmBuildingCollisionTile;
assert.equal(blocked(1, 1), true);
assert.equal(blocked(2, 3), true);
assert.equal(blocked(3, 3), false);
for (const type of ['farm_production', 'barn_addition']) {
  const object = { type }; // All occupied tiles share the same live object.
  worldObjects.set('-2,4', object);
  worldObjects.set('-1,4', object);
  assert.equal(blocked(-2, 4), true, type + ' west expansion');
  assert.equal(blocked(-1, 4), true, type + ' full footprint');
  assert.equal(blocked(0, 4), false, type + ' adjacent tile');
  worldObjects.delete('-2,4');
  worldObjects.delete('-1,4');
  worldObjects.set('4,4', object); // Model the synchronous unregister/register during relocation.
  worldObjects.set('4,5', object);
  assert.equal(blocked(-2, 4), false);
  assert.equal(blocked(4, 4), true);
  assert.equal(blocked(4, 5), true);
  worldObjects.clear();
  assert.equal(blocked(4, 4), false);
}
for (const type of ['house_entrance_approach', 'animal', 'transition']) {
  worldObjects.set('5,5', { type });
  assert.equal(blocked(5, 5), false, type + ' remains walkable');
}
worldObjects.set('5,5', { blocksMovement: true });
assert.equal(blocked(5, 5), true, 'honor explicit blockers such as the shipping box');
worldObjects.set('5,5', { blocksMovement: false });
assert.equal(blocked(5, 5), false);
assert.match(read('farm-production.js'), /type: 'farm_production'/);
assert.match(read('barn-incubator.js'), /type: 'barn_addition'/);
console.log('Farm building collision regression passed.');
