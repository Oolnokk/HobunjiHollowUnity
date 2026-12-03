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
// Profile parity: the same enumerator feeds both camp views and scatter.
const footprints=require('../docs/js/wilderness-object-footprints.js');
const authored={buildings:[{gridX:1,gridZ:2,footprintW:2,footprintD:3}],
  dens:[{x:3,y:4,w:2,h:1}],caveAnchors:[{x:5,y:4,w:1,h:2}],
  decor:[{col:2,row:6}],furniture:[{col:3,row:6}],transitions:[{col:4,row:6}],
  rootTotems:[{x:5,y:6,w:2,h:1}],localeInstances:[{footprint:{x:7,y:7,w:2,h:3},objects:[{x:10,y:9}]}],
  wildernessFoliageFurniture:[{col:4,row:1,footprintW:2,footprintD:1}]};
const reservations=profile=>{const result=[];rules.visitAuthoredReservations(authored,(...rect)=>result.push(rect),profile,footprints);return result;};
assert.deepEqual(reservations('scatter'),[[1,2,2,3],[3,4,2,1],[2,6,1,1],[3,6,1,1],[4,1,2,1]]);
assert.deepEqual(reservations('banditCamp'),[[1,2,2,3],[3,4,2,1],[2,6,1,1],[3,6,1,1],[4,6,1,1],[5,6,2,1],[7,7,2,3],[10,9,1,1]]);
assert.deepEqual(reservations('tribalCamp'),[[1,2,2,3],[5,4,1,2],[2,6,1,1],[3,6,1,1],[4,6,1,1],[5,6,2,1],[7,7,2,3],[10,9,1,1]]);
// A fractional footprint previously wrote non-integer typed-array indices in
// scatter. Both searches now exclude all the same intersected cells.
const fractionalLayout={};
const fractionalProvider={visitPlacementReservations(_zone,mark){mark(2.5,3.5,1,1);mark(-.5,1,1.6,1);mark(99,99,2,2);mark(NaN,2,1,1);}};
const mask=rules.reservedPointMask(scatterZone,[],fractionalProvider);
const fractionCandidates=new Set(rules.findFlatEmptyTiles(scatterZone,fractionalLayout,999,seeded(),[],types,()=>false,fractionalProvider).map(p=>p.col+','+p.row));
for(const [c,r] of [[2,3],[3,3],[2,4],[3,4],[1,1]]){
  assert.equal(mask[r*8+c],1);
  assert(!fractionCandidates.has(c+','+r),'both search types reserve fractional overlap');
}
assert.equal(mask[4*8+4],0,'half-open boundary does not claim an unrelated cell');
assert(fractionCandidates.has('4,4'));
// Compare both rasterizers against an independent geometric overlap oracle.
const rects=[[0,0,1,1],[-.5,2,1.5,1],[2.25,2.75,.25,.25],[3.5,3.5,1,1],[7.5,7.5,2,2],[9,1,1,1],[4,4,0,1],[3,3,-1,1],[NaN,1,1,1]];
for(const [x,y,w,h] of rects){
  const fixture={cols:8,rows:8};
  const provider={visitPlacementReservations(_zone,mark){mark(x,y,w,h);}};
  const actual=rules.reservedPointMask(fixture,[],provider);
  const tiles=Array.from({length:8},()=>Array.from({length:8},()=>({occupiedBy:null})));
  const objects=[];
  const campFixture={cols:8,rows:8,buildings:[{gridX:x,gridZ:y,footprintW:w,footprintD:h}]};
  // Building anchors default absent/NaN coordinates to zero; the mask
  // provider above directly verifies malformed-coordinate rejection.
  if(Number.isFinite(x)&&Number.isFinite(y))rules.stampCampAuthoredReservations(campFixture,tiles,objects,'banditCamp',footprints,'fixture_');
  for(let r=0;r<8;r++)for(let c=0;c<8;c++){
    const expected=Number.isFinite(x)&&Number.isFinite(y)&&w>0&&h>0&&c<x+w&&c+1>x&&r<y+h&&r+1>y;
    assert.equal(actual[r*8+c],Number(expected),'mask geometric overlap');
    assert.equal(!!tiles[r][c].occupiedBy,expected,'camp geometric overlap');
  }
}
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
