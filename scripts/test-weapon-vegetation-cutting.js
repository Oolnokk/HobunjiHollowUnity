#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');

const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Used to guard the shared cone clear and targeted tree removal paths.
assert.match(gameSource, /function clearVegetationInAttackCone\(/, 'game exposes one shared weapon-cone vegetation clear');
assert.match(gameSource, /!tile \|\| tile\.crop \|\| \(tile\.type !== TileType\.WEEDS && tile\.type !== TileType\.SHRUB\)/,
  'weapon cones only consider unplanted weed and shrub tiles');
assert.match(gameSource, /tile\.type === TileType\.SHRUB && isChoppableTreeTile\(col, row\)/,
  'weapon cones protect true wilderness trees');
assert.match(gameSource, /inCone\(fromX, fromY, facingAngle, tileX, tileY, rangePx, halfConeRad\)/,
  'vegetation uses the attack range and angle instead of reticle-adjacent tiles');
assert.match(gameSource, /const zoneVisualsUpdated = removeZoneVegetationVisual\(currentArea, col, row\)/,
  'tree felling removes its indexed visual directly');
assert.match(gameSource, /!result\.zoneVisualsUpdated && \(tool === 'shovel'/,
  'successful targeted removal skips the full-zone ground rebuild');
assert.match(gameSource, /tile\.rockKind === 'diggableRockOre'/,
  'mineable wilderness rocks are built as individually removable groups');
assert.match(gameSource, /const zoneVisualsUpdated = currentArea === 'farm'[\s\S]{0,160}removeZoneMineableRockVisual\(currentArea, col, row\)/,
  'wilderness rock breaking removes one indexed mound directly');

// Execute the actual production clearing functions with a tiny grid; the hive must never become mulch or be dug out.
const start = gameSource.indexOf('      function isProtectedHiveStump(');
const end = gameSource.indexOf('      function canUseAction(', start);
const coneStart = gameSource.indexOf('      function clearVegetationInAttackCone(');
const coneEnd = gameSource.indexOf('      function actionFxProfile(', coneStart);
const macheteStart = gameSource.indexOf('      function clearVegetationAt(');
const tileType = { SHRUB:'shrub', WEEDS:'weeds', GRASS:'grass', ROCK:'rock' };
const hive = {type:'shrub', floraKind:'beehive'}, bush = {type:'shrub', floraKind:'bush'};
const grid = [[hive,bush]], inventory = {};
const windowStub = {GridTileAccessors:{getActiveGrid:()=>grid,getActiveCols:()=>2,getActiveRows:()=>1,getActiveMinCol:()=>0},FormatUtils:{clamp:(x,min,max)=>Math.min(max,Math.max(min,x))},InventoryStacks:{MAX_TOTAL:99},ZoneRegrowth:{updateClearedZoneVegetationVisual:()=>true}};
const exec = new Function('window','TileType','TILE','currentArea','inventory','isChoppableTreeTile','inCone','_isZoneArea','scheduleLootMemberSave','debugLog','getMacheteTargets',gameSource.slice(start,end)+gameSource.slice(macheteStart,coneEnd)+';return {isDigRemovableVegetation,blocksDiggingUnder,clearVegetationAt,clearVegetationInAttackCone};');
const api = exec(windowStub,tileType,40,'map_test',inventory,()=>false,()=>true,()=>true,()=>{},()=>{},()=>[{col:0,row:0},{col:1,row:0}]);
assert.equal(api.isDigRemovableVegetation(hive,0,0),false);
assert.equal(api.blocksDiggingUnder(hive),true);
assert.equal(api.clearVegetationInAttackCone(20,20,0,100,Math.PI),1);
assert.equal(hive.type,'shrub'); assert.equal(bush.type,'grass'); assert.equal(inventory.mulch,1);
bush.type='shrub'; assert.equal(api.clearVegetationAt(0,0,'slash').cleared,1);
assert.equal(hive.type,'shrub'); assert.equal(inventory.mulch,2);
windowStub.HoneyfuzzleColors = {isExcludedZone: area => area === 'map_western_slope'};
const western = exec(windowStub,tileType,40,'map_western_slope',inventory,()=>false,()=>true,()=>true,()=>{},()=>{},()=>[{col:0,row:0}]);
assert.equal(western.isDigRemovableVegetation(hive,0,0),true,'non-hive dead bush markers on the Western Slope retain ordinary vegetation behavior');
assert.equal(western.clearVegetationInAttackCone(20,20,0,100,Math.PI),1);
assert.equal(hive.type,'grass');

// path is used to verify every player combat ability calls the shared vegetation clear.
for (const path of [
  'docs/js/combat/combat-combo.js',
  'docs/js/combat/combat-quickattacks.js',
  'docs/js/combat/combat-charged-breaker.js',
  'docs/js/combat/combat-counter-shield.js',
  'docs/js/combat/combat-flurry.js',
]) {
  assert.match(fs.readFileSync(path, 'utf8'), /clearVegetationInAttackCone/,
    `${path} clears vegetation during its real strike callback`);
}

console.log('weapon vegetation cutting tests passed');
