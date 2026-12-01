'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const rules=require('../docs/js/wilderness-placement-rules.js');
const types={GRASS:'grass',WEEDS:'weeds',TRENCH:'trench',PATH:'path',RIVER:'river',STREAM:'stream',WATERFALL:'waterfall',ROCK:'rock',RAMP:'ramp',SHRUB:'shrub'}; // Shared terrain vocabulary used by all three excavation systems.
for(const type of ['grass','weeds']){
  assert.equal(rules.canPlaceBuried({type},types),true);
}
for(const type of ['path','river','stream','waterfall','rock','ramp','shrub','unknown']){
  assert.equal(rules.canPlaceBuried({type},types),false,type);
  assert.equal(rules.canPlaceBuried({type},types,true),false,type);
}
for(const flag of ['water','incline','skipFloor','mapBoundary']){
  assert.equal(rules.canPlaceBuried({type:'grass',[flag]:true},types),false,flag);
  assert.equal(rules.canPlaceBuried({type:'trench',[flag]:true},types,true),false,flag);
}
assert.equal(rules.canPlaceBuried(null,types),false);
assert.equal(rules.canPlaceBuried({}, {GRASS:'grass'}),false,'missing enum values cannot grant access');
assert.equal(rules.canPlaceBuried({type:'trench'},types),false);
assert.equal(rules.canPlaceBuried({type:'trench'},types,true),true);
assert.equal(rules.canKeepBuried({type:'trench',water:.5},types),true,'rain cannot relocate a dug entrance');
assert.equal(rules.canKeepBuried({type:'trench',skipFloor:true},types),false);
assert.equal(rules.canPlaceBuried({type:'grass',crop:'needlegrain'},types),false);
assert.equal(rules.canKeepBuried({type:'tilled'}, {...types,TILLED:'tilled'}),true);
assert.equal(rules.canKeepBuried({type:'raised',crop:'needlegrain'}, {...types,RAISED:'raised'}),false);
assert.equal(rules.inside(8,8,20,20,8),true);
assert.equal(rules.inside(12,8,20,20,8),false);
assert.equal(rules.inside(8.5,8,20,20,8),false);
assert.equal(rules.clearOf(0,0,[{col:3,row:4}],5),true,'exact margin is legal');
assert.equal(rules.clearOf(0,0,[{col:3,row:4}],6),false);
const zone={grid:[[{type:'path'},{type:'grass'},{type:'trench'}],[{type:'weeds',water:1},{type:'stream'}]]}; // Sparse row lengths must not invent extra coordinates.
assert.deepEqual(rules.blockedBuriedTiles(zone,types),[{col:0,row:0},{col:2,row:0},{col:0,row:1},{col:1,row:1}]);
assert.deepEqual(rules.blockedBuriedTiles(zone,types,true),[{col:0,row:0},{col:0,row:1},{col:1,row:1}]);
// Different placement families share an owner without inheriting each other's exceptions.
for(const flag of ['water','path','ramp','invisiblePath','cliffSkirt','borderEscarpment','distantBoundaryLandscape','plateauRing','designReserve','occupiedBy']){
  assert.equal(rules.sourceTileAllowed({[flag]:true}),false,flag);
}
assert.equal(rules.sourceTileAllowed({}),true);
assert.equal(rules.sourceTileAllowed({path:true},{allowPath:true}),true);
assert.equal(rules.sourceTileAllowed({ramp:true},{allowRamp:true}),true);
assert.equal(rules.sourceTileAllowed({cliffSkirt:true,waterfall:true}),true);
assert.equal(rules.sourceTileAllowed({borderEscarpment:true,navRamp:true}),true);
assert.equal(rules.sourceTileAllowed({occupiedBy:'tent'},{allowOccupied:true}),true);
assert.equal(rules.sourceAreaFree((x,y)=>x===2&&y===1?{path:true}:{},0,0,3,2),false);
assert.equal(rules.sourceAreaFree((x,y)=>x<3&&y<3?{}:null,2,2,2,2),false);
assert.deepEqual(rules.footprintBBox({tiles:{'-2,4':{},'2,6':{},invalid:{}}}),{minC:-2,minR:4,w:5,h:3});
assert.equal(rules.footprintBBox({tiles:{invalid:{}}}),null);
assert.equal(rules.rectsOverlap({x:0,y:0,w:2,h:2},{x:2,y:0,w:2,h:2}),false);
assert.equal(rules.rectsOverlap({x:0,y:0,w:2,h:2},{x:2,y:0,w:2,h:2},1),true);
assert.equal(rules.copseTerrainAllowed({path:true}),false);
assert.equal(rules.copseTerrainAllowed({}),true);
assert.equal(rules.temporaryTerrainAllowed({waterfall:true}),false);
assert.equal(rules.temporaryTerrainAllowed({mapBoundary:true}),false);
const clearable=new Set(['rock']);
assert.equal(rules.temporaryOccupantAllowed({type:'rock'},clearable),true);
assert.equal(rules.temporaryOccupantAllowed({type:'rock',localeMeta:true},clearable),false);
assert.equal(rules.temporaryOccupantAllowed({type:'den'},clearable),false);
assert.equal(rules.temporaryOccupantAllowed(null,clearable),false);
assert.equal(rules.denCliffFootprintAllowed({cliffSkirt:true}),true,'den template may embed in a cliff');
assert.equal(rules.denCliffApproachAllowed({cliffSkirt:true}),false,'den entrance must remain open');
assert.equal(rules.denCliffApproachAllowed({plateauRing:true}),false);
assert.equal(rules.runtimeDenTerrainAllowed({type:'grass',generatedObjectId:'tree'}),false);
assert.equal(rules.runtimeDenTerrainAllowed({type:'grass'}),true);
assert.equal(rules.denConnectivityAllowed(null),false);
assert.equal(rules.denConnectivityAllowed({type:'rock'}),false);
assert.equal(rules.canCoverExportedTerrain('grass',{type:'path'}),false);
assert.equal(rules.canCoverExportedTerrain('grass',{type:'river'}),false);
assert.equal(rules.canCoverExportedTerrain('stream',{type:'river'}),true);
assert.equal(rules.canCoverExportedTerrain('grass',{type:'ramp'}),false);
assert.equal(rules.canCoverExportedTerrain('grass',{type:'grass'}),true);
assert.equal(rules.groundEnemyAllowed({water:0}),true);
assert.equal(rules.groundEnemyAllowed({water:0.1}),false);
assert.equal(rules.tribePointAllowed({},2,2,[{col:2.5,row:2}],0.75),false);
assert.equal(rules.tribePointAllowed({path:true},2,2,[],0.75),true);
assert.equal(rules.tentEscapeTerrainAllowed({height:1,occupiedBy:'own'},{},1,'own'),true);
assert.equal(rules.tentEscapeTerrainAllowed({height:1,occupiedBy:'other'},{},1,'own'),false);
assert.equal(rules.tentEscapeTerrainAllowed({height:2},{},1,'own'),false);
assert.equal(rules.tentEscapeTerrainAllowed({height:1},{_banditTentCollisionId:'tent'},1,'own'),false);
assert.equal(rules.flatFootprint(1,1,{tileAt:(c,r)=>({elevTier:c===2?1:0}),eligible:()=>true}),false);
assert.equal(rules.flatFootprint(1,1,{tileAt:()=>({elevTier:1}),eligible:()=>true}),true);
// Keep scatter ordering, exclusions and RNG use deterministic across consumers.
const scatterGrid=Array.from({length:8},()=>Array.from({length:8},()=>({type:'grass'})));
scatterGrid[1][1].water=1;scatterGrid[1][2].incline=true;
scatterGrid[1][3].type='ramp';scatterGrid[1][4].type='rock';scatterGrid[1][5].type='path';
const scatterZone={grid:scatterGrid,cols:8,rows:8};
const scatterLayout={buildings:[{gridX:2,gridZ:2,footprintW:2,footprintD:2}],dens:[{x:5,y:3,w:2,h:2}],decor:[{col:1,row:5}],furniture:[{col:2,row:5}],wildernessFoliageFurniture:[{col:3,row:5,footprintW:2,footprintD:1}]};
const scatterReserved=[{col:6,row:6}];
function seeded(){let n=123;return()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296;};}
const candidates=rules.findFlatEmptyTiles(scatterZone,scatterLayout,999,seeded(),scatterReserved,types,t=>t==='rock');
const candidateKeys=new Set(candidates.map(p=>p.col+','+p.row));
assert.equal(candidateKeys.size,candidates.length);
for(const key of ['1,1','2,1','3,1','4,1','2,2','3,2','2,3','3,3','5,3','6,3','5,4','6,4','1,5','2,5','3,5','4,5','6,6'])assert(!candidateKeys.has(key),key);
assert(candidateKeys.has('5,1'),'general scatter retains existing path eligibility; buried consumers supply stricter exclusions');
assert.deepEqual(rules.findFlatEmptyTiles(scatterZone,scatterLayout,3,seeded(),scatterReserved,types,t=>t==='rock'),candidates.slice(0,3));
assert.deepEqual(rules.findFlatEmptyTiles(null,null,3,seeded(),[],types,()=>false),[]);
const index=require('./classic-script-group-index.js').expandClassicScriptGroups(); // Verify the actual game loader runs the shared owner before both callers.
for(const consumer of ['wild-treasure','ruin-sites','wilderness-map-generator','den-cliff-placement','locale-terrain-placement','temporary-locales','wildlife-spawn','bandit-camps','wilderness-encounter-runtime','rootledoot-encounter']){
  const consumerAt=index.indexOf('src="js/'+consumer+'.js?');
  const rulesAt=index.indexOf('src="js/wilderness-placement-rules.js?');
  assert(consumerAt>=0,consumer+' is loaded');
  assert(rulesAt>=0&&rulesAt<consumerAt,consumer+' loads after placement rules');
  assert(fs.readFileSync('docs/js/'+consumer+'.js','utf8').includes('WildernessPlacementRules'),consumer+' uses the shared rules');
}
assert.equal((index.match(/src="js\/wilderness-placement-rules\.js\?/g)||[]).length,1,'load one placement owner');
assert(fs.readFileSync('docs/game.js','utf8').includes('window.WildernessPlacementRules.findFlatEmptyTiles'));
console.log('PASS shared wilderness placement rules: terrain, buildings, vegetation, camps, dens, enemies, deterministic scatter and browser load order.');
