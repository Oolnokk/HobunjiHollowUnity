'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', name), 'utf8');
const window = {};
const saved = new Map(); // In-memory world-scoped incubator persistence.
const localStorage = { getItem: key => saved.get(key) || null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
const context = vm.createContext({ window, localStorage, queueMicrotask: () => {}, setInterval: () => 1, clearInterval: () => {} });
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

 // Exercise real production and incubator owners, not only synthetic tile entries.
const grid = Array.from({ length: 30 }, () => Array.from({ length: 30 }, () => ({ type: 'grass' }))); // Shared legal terrain for placement and rotation.
const fixture = {
  TileType: { GRASS: 'grass' }, COLS: 30, ROWS: 30, worldObjects,
  getGrid: () => grid, getFarmBuildings: () => barns, getHousePieceRects: () => [],
  getBarnTiers: () => ({ medium: { slots: 8 } }), getPlayerData: () => ({ worldId: 'test' }),
  hasFarmPermission: () => true, markTileDirty() {}, recomputeWater() {},
  saveFarmLayout() {}, saveMemberWorldData() {}, debugLog() {}, showToast() {},
  calendar: { day: 1 }, ITEM_DEFS: {}, inventory: {}, cropData: {}, scene: null,
};
worldObjects.clear();
window.FarmBuildings.init(fixture);
window.FarmWorldSettings = { read: () => ({ world: {} }) };
window.AuthoredFurniture = { load: () => new Promise(() => {}) }; // Assets intentionally never resolve: collision must precede rendering.
window.FARM_SPECIALIZATIONS_CONFIG = undefined;
const readConfig = name => fs.readFileSync(path.join(__dirname, '..', 'docs', 'config', name), 'utf8');
vm.runInContext(readConfig('farm-specializations.js'), context);
vm.runInContext(read('farm-production.js'), context);
const production = window.FarmProduction;
production.init(fixture);
const catalog = window.FARM_SPECIALIZATIONS_CONFIG.buildings;
for (const [key, def] of Object.entries(catalog)) {
  production.load([{ id: 'prod', key, col: 10, row: 10 }]);
  for (let r = 10; r < 10 + def.h; r++) for (let c = 10; c < 10 + def.w; c++) {
    assert.equal(blocked(c, r), true, key + ' restored footprint before asset load');
  }
  assert.equal(blocked(10 + def.w, 10), false);
  assert.equal(production.move('prod', 18, 18).ok, true);
  assert.equal(blocked(10, 10), false);
  assert.equal(blocked(18, 18), true);
  assert.equal(production.rotate('prod').ok, true);
  const entry = production.entries()[0], size = production.footprint(entry);
  assert.equal(size.w, def.h);
  assert.equal(size.h, def.w);
  for (let r = entry.row; r < entry.row + size.h; r++) for (let c = entry.col; c < entry.col + size.w; c++) {
    assert.equal(blocked(c, r), true, key + ' rotated footprint');
  }
  production.clear();
  assert.equal(blocked(entry.col, entry.row), false);
  assert.equal(worldObjects.size, 0);
}
const barn = { id: 'barn', kind: 'barn', tier: 'medium', stage: 'built', col: 10, row: 10, w: 4, h: 5 }; // Existing barn dimensions support all attachment tiers.
barns.splice(0, barns.length, barn);
vm.runInContext(readConfig('animal-growth-config.js'), context);
vm.runInContext(readConfig('barn-incubator-config.js'), context);
vm.runInContext(read('barn-incubator.js'), context);
window.BarnIncubator.install();
window.FarmBuildings.init(fixture);
const incubator = window.BarnIncubator;
for (const tier of Object.keys(window.BARN_INCUBATOR_CONFIG.tiers)) {
  const result = incubator.ensureStarterIncubator(barn.id, tier);
  assert.equal(result.ok, true, tier + ' starter placement');
  const original = { ...result.addition }; // Capture old geometry before move mutates the live record.
  const checkRect = (addition, expected) => {
    for (let r = barn.row + addition.localRow; r < barn.row + addition.localRow + addition.h; r++) {
      for (let c = barn.col + addition.localCol; c < barn.col + addition.localCol + addition.w; c++) assert.equal(blocked(c, r), expected, tier + ' addition tile');
    }
  };
  checkRect(original, true);
  const destination = incubator.candidatePlacementsForBarn(barn, tier).find(p => p.side !== original.side);
  assert.ok(destination);
  assert.equal(incubator.moveIncubator(original.id, destination).ok, true);
  checkRect(original, false);
  checkRect(destination, true);
  incubator.rebuildExteriorAll();
  checkRect(destination, true);
  assert.equal(incubator.removeIncubator(original.id, false).ok, true);
  checkRect(destination, false);
  assert.equal(worldObjects.size, 0);
}
console.log('Real production and incubator lifecycle collision regressions passed.');

// Rejected layout, rejected member, and rejected incubator writes must leave
// exactly the original terrain, collision registration and durable positions.
Object.assign(fixture.TileType,{ROCK:'rock',SHRUB:'shrub',WEEDS:'weeds'});
const millKey = 'windmillSmall';
assert(catalog[millKey]);
production.load([{id:'rollback-mill',key:millKey,col:2,row:2,water:2}]);
let savedLayout, rejectLayout = false, rejectMember = false;
fixture.saveFarmLayout = () => { if(rejectLayout)return false; savedLayout=JSON.stringify(production.serialize());return true; };
fixture.saveMemberWorldData = () => !rejectMember;
fixture.saveFarmLayout();
const beforeMill = savedLayout;
grid[9][2].type='weeds';
rejectLayout=true;
assert.equal(production.move('rollback-mill',2,9).ok,false);
assert.equal(JSON.stringify(production.serialize()),beforeMill);
assert.equal(grid[9][2].type,'weeds');
assert.equal(worldObjects.get('2,2').id,'rollback-mill'); assert.equal(worldObjects.has('2,9'),false);
rejectLayout=false;rejectMember=true;
assert.equal(production.move('rollback-mill',2,9).ok,false);
assert.equal(savedLayout,beforeMill,'member failure compensates committed layout');
assert.equal(grid[9][2].type,'weeds');
rejectMember=false;production.clear();

// Exercise the actual barn and incubator owners together, including rotations.
window.FarmBuildings.spawnEntry(barn);
const attached = incubator.ensureStarterIncubator(barn.id,'small');
assert(attached.ok);
const geometry = () => JSON.stringify({barn:[barn.col,barn.row,barn.w,barn.h,barn.rot||0],addition:incubator.rotationParts([barn.id]),side:attached.addition.side});
const beforeBarn=geometry();
fixture.saveFarmLayout=()=>{if(rejectLayout)return false;savedLayout=geometry();return true;};
fixture.saveFarmLayout();
rejectLayout=true;
assert.equal(window.FarmBuildings.moveGroup([barn.id],4,0).ok,false);
assert.equal(geometry(),beforeBarn);
assert.equal(window.FarmBuildings.rotateGroup(barn.id).ok,false);
assert.equal(geometry(),beforeBarn);
rejectLayout=false;rejectMember=true;
assert.equal(window.FarmBuildings.rotateGroup(barn.id).ok,false);
assert.equal(geometry(),beforeBarn);
assert.equal(savedLayout,beforeBarn);
rejectMember=false;
window.WorldMetaStore={saveIncubators:()=>false};
assert.equal(window.FarmBuildings.rotateGroup(barn.id).ok,false,'canonical attachment write rejection rolls back the whole rotation');
assert.equal(geometry(),beforeBarn);
assert.equal(savedLayout,beforeBarn);
delete window.WorldMetaStore;
assert.equal(window.FarmBuildings.rotateGroup(barn.id).ok,true);
assert.notEqual(geometry(),beforeBarn);
console.log('Production and compound barn relocation rollback regressions passed.');
