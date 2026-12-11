const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'docs/js/wildlife-spawn.js'), 'utf8');
const game = fs.readFileSync(path.join(root, 'docs/game.js'), 'utf8');
const tile = 32, zone = 'fixture';
const grid = Array.from({length: 9}, () => Array.from({length: 9}, () => ({})));
grid[2][2].incline = true;
const point = (col, row) => ({x:(col+.5)*tile,y:(row+.5)*tile});
const allowed = new Set(['80,112','144,176','208,208']);
const calls = [];
const actor = (col,row,extra={}) => ({...point(col,row),areaId:zone,health:10,denKey:'den',state:'idle',creatureKey:'gar-wolf',...extra});
const cliff = actor(2,2), shell = actor(4,4), summit = actor(6,6);
const perched = actor(2,2,{onBranch:{}}), hidden = actor(2,2,{_denHidden:true});
const flyer = actor(2,2,{def:{isFlyingSpecies:true}}), otherZone = actor(2,2,{areaId:'other'});
const actors = new Set([cliff,shell,summit,perched,hidden,flyer,otherZone]);
const window = {
  GridTileAccessors:{getActiveGrid:()=>grid},
  ZonePlateauMesa:{surfaceYAt:(_,x,z)=>Math.floor(x)===4&&Math.floor(z)===4?3:Math.floor(x)===6&&Math.floor(z)===6?3:null},
};
vm.runInNewContext(source,{window,performance:{now:()=>1234}});
const wildlife = window.WildlifeSpawn;
wildlife.init({
  TILE:tile,hostileObjects:actors,getCurrentArea:()=>zone,
  worldSurfaceY:(x,y)=>x===208&&y===208?3:0,
  canSpawnHerdAt:(x,y,radius)=>{calls.push([x,y,radius]);return allowed.has(x+','+y);}
});
function equalPoint(value,x,y){assert.ok(value);assert.equal(value.x,x);assert.equal(value.y,y);}
equalPoint(wildlife.resolveGroundSpawnPosition(80,80),80,112);
assert.equal(calls[0][2],tile*.45,'full ordinary animal collision footprint');
equalPoint(wildlife.resolveGroundSpawnPosition(208,208),208,208);
assert.equal(wildlife.resolveGroundSpawnPosition(NaN,80),null);
assert.equal(wildlife.resolveGroundSpawnPosition(1000,1000),null);
assert.equal(wildlife.__test.recoverEmbeddedGroundWildlife(zone),2);
equalPoint(cliff,80,112);
equalPoint(shell,144,176);
equalPoint(summit,208,208);
for (const unchanged of [perched,hidden,flyer,otherZone]) equalPoint(unchanged,80,80);
assert.equal(cliff._wildlifeVisualLodJustWoke,true);
assert.equal(cliff._collisionRepositionDebug.mode,'wildlife-plateau-recovery');
assert.equal(wildlife.__test.recoverEmbeddedGroundWildlife(zone),0,'recovery is idempotent');
allowed.clear();
const blocked=actor(2,2);actors.add(blocked);
assert.equal(wildlife.__test.recoverEmbeddedGroundWildlife(zone),0);
equalPoint(blocked,80,80);
assert.match(source,/herdSpawnPosition\(x, y\) \|\| herdSpawnPosition\(denEntranceX, denEntranceY\)/);
assert.match(source,/makeCreatureEntity\('drenkirra', position\.x, position\.y, opts\)/);
assert.match(source,/makeCreatureEntity\(offer\.species,position\.x,position\.y,/);
assert.match(source,/makeCreatureEntity\(creatureKey, position\.x, position\.y,/);
assert.match(source,/recoverEmbeddedGroundWildlife\(currentArea\)/);
assert.match(game,/resolveGroundSpawnPosition\?\.\(c\.x, c\.y\)/);
assert.match(game,/canOccupyCreatureGround\(sleepX, sleepY, TILE \* 0\.45\)/);
console.log('wildlife plateau spawn and recovery checks passed');
