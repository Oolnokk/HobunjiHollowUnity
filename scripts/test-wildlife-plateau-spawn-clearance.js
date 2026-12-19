const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'docs/js/wildlife-spawn.js'), 'utf8');
const game = fs.readFileSync(path.join(root, 'docs/game.js'), 'utf8');
const mesaSource = fs.readFileSync(path.join(root, 'docs/js/zone-plateau-mesa.js'), 'utf8');
const tile = 32, zone = 'fixture';
const grid = Array.from({length: 9}, () => Array.from({length: 9}, () => ({})));
grid[2][2].incline = true;
const point = (col, row) => ({x:(col+.5)*tile,y:(row+.5)*tile});
const allowed = new Set(['80,112','144,176','208,208']);
const calls = [];
const actor = (col,row,extra={}) => ({...point(col,row),areaId:zone,health:10,denKey:'den',state:'idle',creatureKey:'gar-wolf',...extra});
const cliff = actor(2,2,{state:'patrolling'}), shell = actor(4,4,{state:'at-station-grazing'}), summit = actor(6,6);
const perched = actor(2,2,{onBranch:{}}), hidden = actor(2,2,{_denHidden:true});
const flyer = actor(2,2,{def:{isFlyingSpecies:true}}), otherZone = actor(2,2,{areaId:'other'});
const busy = actor(2,2,{state:'chase',attackBusy:true}), climbing = actor(2,2,{_cliffRouteTravel:{}});
const actors = new Set([cliff,shell,summit,perched,hidden,flyer,otherZone,busy,climbing]);
const window = {
  GridTileAccessors:{getActiveGrid:()=>grid,getActiveCols:()=>9,getActiveRows:()=>9,getActiveMinCol:()=>0,isTownBuildingCollisionTile:()=>false},
  Combat:{animalAttacks:{isBusy:c=>!!c.attackBusy}},
};
vm.runInNewContext(mesaSource,{window});
const mesa = window.ZonePlateauMesa;
// The real indexed barycentric sampler consumes numeric render geometry, not fake height lookups.
// One raised square intrudes into a low logical tile; the other is a legitimate summit.
const square = (x,z,y)=>[x,y,z,x+1,y,z,x+1,y,z+1,x,y,z,x+1,y,z+1,x,y,z+1];
const positions = new Float32Array([...square(4,4,3),...square(6,6,3)]);
const sample = mesa.makeTerrainHeightSampler([{userData:{hobunjiGroundSurface:true},geometry:{getAttribute:()=>({array:positions})}}]);
window.ZonePlateauMesa = {...mesa,hasTerrain:()=>true,surfaceYAt:(_,x,z)=>sample(x,z),footprintTop:(_,x,z,r)=>sample.footprintTop(x,z,r)};
const groundY = (x,z)=>Math.floor(x)===6&&Math.floor(z)===6?3:0;
// Execute the actual game's occupancy function with the real mesa sampler.
const groundStart = game.indexOf('function canOccupyCreatureGround(');
const groundEnd = game.indexOf('function knockbackAirborneCanOccupyAt(',groundStart);
const occupy = vm.runInNewContext(game.slice(groundStart,groundEnd)+';canOccupyCreatureGround',{
  window,TILE:tile,currentArea:zone,KNOCKBACK_LEDGE_HEIGHT_EPSILON:.08,activeSurfaceYAtWorld:groundY,
  canOccupyAt:(x,y)=>allowed.has(x+','+y)
});
vm.runInNewContext(source,{window,performance:{now:()=>1234}});
const wildlife = window.WildlifeSpawn;
wildlife.init({
  TILE:tile,hostileObjects:actors,getCurrentArea:()=>zone,
  worldSurfaceY:(x,y)=>groundY(x/tile,y/tile),
  canSpawnHerdAt:(x,y,radius)=>{calls.push([x,y,radius]);return occupy(x,y,radius);}
});
function equalPoint(value,x,y){assert.ok(value);assert.equal(value.x,x);assert.equal(value.y,y);}
allowed.add('144,144'); // Tile collision accepts this location but visible plateau geometry rejects it.
allowed.add('80,80'); // Even a permissive tile predicate cannot accept an incline center.
assert.equal(occupy(144,144,tile*.45),false);
assert.equal(occupy(208,208,tile*.45),true);
equalPoint(wildlife.resolveGroundSpawnPosition(80,80),80,112);
equalPoint(wildlife.resolveGroundSpawnPosition(144,144),144,176);
assert.equal(calls[0][2],tile*.45,'full ordinary animal collision footprint');
equalPoint(wildlife.resolveGroundSpawnPosition(208,208),208,208);
assert.equal(wildlife.resolveGroundSpawnPosition(NaN,80),null);
assert.equal(wildlife.resolveGroundSpawnPosition(1000,1000),null);
assert.equal(wildlife.__test.recoverEmbeddedGroundWildlife(zone),2);
equalPoint(cliff,80,112);
equalPoint(shell,144,176);
equalPoint(summit,208,208);
for (const unchanged of [perched,hidden,flyer,otherZone,busy,climbing]) equalPoint(unchanged,80,80);
assert.equal(cliff._wildlifeVisualLodJustWoke,true);
assert.equal(cliff._collisionRepositionDebug.mode,'wildlife-plateau-recovery');
assert.equal(wildlife.__test.recoverEmbeddedGroundWildlife(zone),0,'recovery is idempotent');
// Native creature movement must reject the same embedded shell, but not a legal summit.
const moveStart = game.indexOf('function creatureCanEnterTile(');
const moveEnd = game.indexOf('function isWaterSurfaceAt(',moveStart);
const canEnter = vm.runInNewContext(game.slice(moveStart,moveEnd)+';creatureCanEnterTile',{
  window,TILE:tile,currentArea:zone,_isZoneArea:()=>true,_isBuildingArea:()=>false,TileType:{RAMP:'ramp'},
  tileSurfaceYInArea:()=>0
});
assert.equal(canEnter({},144,144,NaN,NaN,cliff),false);
assert.equal(canEnter({},208,208,NaN,NaN,summit),true);
assert.equal(canEnter({},80,112,NaN,NaN,cliff),true);
assert.equal(canEnter({},144,144,NaN,NaN,climbing),true,'scripted climb owns its placement');
assert.equal(canEnter({isFlyingSpecies:true},144,144,NaN,NaN,flyer),true);
allowed.clear();
const blocked=actor(2,2);actors.add(blocked);
assert.equal(wildlife.__test.recoverEmbeddedGroundWildlife(zone),0);
equalPoint(blocked,80,80);
assert.match(source,/herdSpawnPosition\(x, y\) \|\| herdSpawnPosition\(denEntranceX, denEntranceY\)/);
assert.match(source,/makeCreatureEntity\('drenkirra', position\.x, position\.y, opts\)/);
assert.match(source,/makeCreatureEntity\(offer\.species,position\.x,position\.y,/);
assert.match(source,/makeCreatureEntity\(creatureKey, position\.x, position\.y,/);
assert.match(source,/recoverEmbeddedGroundWildlife\(currentArea\)/);
assert.match(source,/if \(!blizzardShelter\) \{[\s\S]*?ensureCurrentZoneDenPacks\([^)]*\);\s*ensureCurrentZoneRoamingHerds\([^)]*\);\s*ensureCurrentZoneNestTrees\(\);/);
assert.match(game,/resolveGroundSpawnPosition\?\.\(c\.x, c\.y\)/);
assert.match(game,/canOccupyCreatureGround\(sleepX, sleepY, TILE \* 0\.45\)/);
console.log('wildlife plateau spawn and recovery checks passed');
