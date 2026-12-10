'use strict';
// Exercise the production impact resolver and finite terrain sweep without initializing the entire ranged renderer.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
const start=source.indexOf('  function liquidImpactSurfaceY('),end=source.indexOf('  function terrainImpactForStep(',start);
assert(start>=0&&end>start);
let supportY=3,shaftT=.35,floorT=.5,terrain=null,seenSourceTile=null; // Captures the explicit liquid trace option.
const deps={TILE:64,getCurrentArea:()=> 'ruin',worldSurfaceY:()=>0};
const context=vm.createContext({deps,THREE:{MathUtils:{lerp:(a,b,t)=>a+(b-a)*t}},window:{DynamicSurfaces:{sampleSupport:(x,z,opts)=>Number.isFinite(supportY)&&supportY>=opts.minY&&supportY<=opts.maxY?{y:supportY}:null}},
 shaftCoverT:()=>shaftT,dynamicSupportHitT:()=>floorT,steppedTerrainImpact:(_a,_b,_r,sourceTile)=>{seenSourceTile=sourceTile;return terrain;}});
vm.runInContext(source.slice(start,end)+'\nglobalThis.api={traceLiquidSegment,liquidImpactSurfaceY};',context);
const a=context.api;
const p=(x,y,z)=>({x,y,z});
let impact=a.traceLiquidSegment(p(.5,3.05,.5),p(.5,2.95,.5));
assert.equal(impact.kind,'floor','Voxel top contacts before a center-plane crossing must still wet the upper floor');
assert.equal(impact.y,3);
shaftT=.15;floorT=null;
impact=a.traceLiquidSegment(p(.5,4,.5),p(1.5,3.9,.5));
assert.equal(impact.kind,'solid-tile','A wall above a support cannot be mistaken for a wettable floor');
shaftT=null;floorT=.5;
impact=a.traceLiquidSegment(p(.5,2.95,.5),p(.5,3.05,.5));
assert.equal(impact.kind,'solid-tile','A ceiling struck from below must not wet the upstairs surface');
assert.equal(a.liquidImpactSurfaceY('solid-tile',p(.5,3.2,.5),.2,3.4,3.0,'ruin'),3,'Finite burning torch radius gets the same top-of-floor treatment');
assert.equal(a.liquidImpactSurfaceY('solid-tile',p(.5,3.2,.5),.2,3.2,3.2,'ruin'),null,'A horizontal torch wall hit does not ignite tiles');
assert.equal(a.liquidImpactSurfaceY('ground',p(.5,.08,.5),.015,1,0,'ruin'),0);
const sourceTile={x:4,z:5};a.traceLiquidSegment(p(.5,1,.5),p(.5,0,.5),sourceTile);assert.equal(seenSourceTile,sourceTile);
a.traceLiquidSegment(p(.5,1,.5),p(.5,0,.5));assert.equal(seenSourceTile,null,'ordinary liquid traces have no marker exception');
// Exercise the real terrain sweep, native occupancy adapter and finite tile cover together.
// The authored basin's surface is ~0.138 above its grounded root; it is not a tall rock.
const game=fs.readFileSync('docs/game.js','utf8');
function extract(src,from,to){const i=src.indexOf('function '+from+'('),j=src.indexOf('function '+to+'(',i);assert(i>=0&&j>i);return src.slice(i,j);}
const TileType={ROCK:'rock',GRASS:'grass'};
const grid=[[{type:'rock',rockKind:'rootTotem'},{type:'rock',rockKind:'rootTotem'},{type:'rock',rockKind:'ordinary'}]];
let realWall=false,realDoor=false,gridQueries=0; // Independent collision providers must remain authoritative.
const world={
 GridTileAccessors:{getActiveCols:()=>3,getActiveRows:()=>1,getActiveMinCol:()=>0,getActiveGrid:()=>grid,isTownBuildingCollisionTile:()=>false},
 WorldCollision:{blocksBox:()=>realWall,gridGroundSegmentHit:()=>{gridQueries++;return null;}},
 InteriorDoorTiles:{blocksBox:()=>realDoor},
};
const tileStart=game.indexOf('function tileSpeedAt('),tileEnd=game.indexOf('// ═══',tileStart);
assert(tileStart>=0&&tileEnd>tileStart);
vm.runInNewContext(fs.readFileSync('docs/js/projectile-tile-cover.js','utf8'),{window:world});
world.ProjectileTileCover.init({TileType,NORMAL_TOP:0,PLATEAU_UNIT:1,ROCK_H:.75,getCurrentArea:()=> 'forest',isCavernBuildingArea:()=>false});
const occupancy=new Function('window','TileType','TILE','currentArea','isSolid','_isZoneArea',
 extract(game,'canOccupyAt','canPlayerOccupyAtHeight')+game.slice(tileStart,tileEnd)+'return canOccupyAt;'
)(world,TileType,64,'forest',type=>type==='rock',()=>true);
const sweepDeps={TILE:64,getCurrentArea:()=> 'forest',projectileGridGround:true,worldSurfaceY:()=>0,liquidSourceGroundY:()=>.42,canOccupyAt:occupancy};
const sweep=new Function('window','deps','THREE',extract(source,'steppedTerrainImpact','liquidImpactSurfaceY')+'return steppedTerrainImpact;')(world,sweepDeps,{MathUtils:{lerp:(a,b,t)=>a+(b-a)*t}});
const basinTile={x:0,z:0};
assert.equal(sweep(p(.5,1,.5),p(.5,.558,.5),.015).kind,'solid-tile','legacy marker blocks the actual shallow basin');
const ordinaryQueries=gridQueries;
assert.equal(sweep(p(.5,1,.5),p(.5,.558,.5),.015,basinTile),null,'target marker clears the authored basin above the real hill');
assert.equal(gridQueries,ordinaryQueries,'targeted refill does not use tile-constant ground shortcut');
assert.equal(sweep(p(.5,1,.5),p(.5,.30,.5),.015,basinTile).kind,'ground','exact raised terrain still stops the trace');
assert.equal(sweep(p(1.5,1,.5),p(1.5,.558,.5),.015,basinTile).kind,'solid-tile','another root marker remains solid');
assert.equal(sweep(p(2.5,1,.5),p(2.5,.558,.5),.015,{x:2,z:0}).kind,'solid-tile','ordinary rock cannot opt in');
assert.equal(occupancy(32,32,.5,null,'body',null,basinTile),false,'body movement cannot opt in');
realWall=true;assert.equal(sweep(p(.5,1,.5),p(.5,.558,.5),.015,basinTile).kind,'solid-tile');realWall=false;
realDoor=true;assert.equal(sweep(p(.5,1,.5),p(.5,.558,.5),.015,basinTile).kind,'door');realDoor=false;
console.log('PASS jug and torch finite voxel-floor impact classification');
