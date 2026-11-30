'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const [jump,air,ds,interactions]=["docs/js/player-jump.js","docs/js/player-air-motion-config.js","docs/js/dynamic-surfaces.js","docs/js/dev-random-ruin-interactions.js"].map(read);

const AREA='map_i_dev_random_ruin', T=55;
function fixture(start, z=3){
 const grid=Array.from({length:9},()=>Array.from({length:10},()=>({type:'floor',surfaceY:0})));
 const player={x:start*T,y:z*T,health:100,climbing:false},input={x:0,y:0};
 // Two native-size stones moved to the same half-tile lattice endpoint, .18 clear between faces.
 const boxes=[{id:'short',x:2.75,z:3,w:.82,d:.82,h:.82},{id:'tall',x:3.75,z:3,w:.82,d:.82,h:1.64},{id:'shelf',x:3.25,z:1.95,w:2.15,d:1.05,h:2.2}];
 const hit=(x,z,half,y)=>boxes.some(b=>x+half>b.x-b.w/2&&x-half<b.x+b.w/2&&z+half>b.z-b.d/2&&z-half<b.z+b.d/2&&y<b.h-.04);
 const W={GridTileAccessors:{getCurrentArea:()=>AREA},DevRandomRuin:{getPlayerGroundSupportY:()=>0},
   AreaFootprintBlockers:{blocksBox:(_a,x,z,half,y)=>hit(x,z,half,y)},FallSystem:{land(){}},MapBoundaryGuard:{isBoundaryTile:()=>false}};
 new Function('self',air)(W);
 new Function('window',ds)(W);
 for(const b of boxes)W.DynamicSurfaces.registerSurface({id:b.id,topY:b.h,
   bounds:()=>({minX:b.x-b.w/2,maxX:b.x+b.w/2,minZ:b.z-b.d/2,maxZ:b.z+b.d/2}),noClimb:true,
   ...(b.id!=='shelf'?{jumpStepBoost:1.22}:{})});
 W.DynamicSurfaces.registerBlocker({id:'push-stones',bounds:{minX:0,maxX:9,minZ:0,maxZ:9},
   blocksAt:(x,z,a,rec,rad,opts)=>hit(x,z,rad,opts.worldY)});
 new Function('window',jump)(W);
 W.PlayerJump.init({player,TILE:T,getCurrentArea:()=>AREA,getActiveGrid:()=>grid,getMovementInput:()=>input,
   isSolid:t=>t==='rock',_isZoneArea:()=>false,tileSurfaceYInArea:t=>t.surfaceY,worldSurfaceY:()=>0,
   getBaseMoveSpeedTiles:()=>238/55,getMountRideState:()=>'none',canStartFreeJump:()=>true,
   canPlayerOccupy:()=>true,canPlayerOccupyAtHeight:()=>true,furnitureBlocksMovementAt:()=>false});
 function steer(x,z){const dx=x-player.x/T,dz=z-player.y/T,l=Math.hypot(dx,dz);input.x=l>.05?dx/l:0;input.y=l>.05?dz/l:0;return l;}
 function go(x,z){
   assert(W.PlayerJump.start(),'physical jump starts');
   for(let i=0;i<70;i++){steer(x,z);W.PlayerJump.tick(1/60);if(player._freeJump?.phase==='supported'||!player._freeJump)break;}
   input.x=input.y=0;
   return player.physicalFeetY;
 }
 function center(x,z){
   for(let i=0;i<30;i++){if(steer(x,z)<.06)break;W.PlayerJump.tick(1/60);}
   input.x=input.y=0;
 }
 return {W,player,go,center,boxes};
}
for(const start of [1.65,1.8,2,2.12,2.16]){
 const f=fixture(start);
 assert.equal(f.go(2.75,3),.82,'floor to standard stone at '+start);
 f.center(2.75,3);
 assert.equal(f.go(3.75,3),1.64,'standard to double-height stone at '+start);
 f.center(3.75,3);
 assert.equal(f.go(3.75,1.95),2.2,'double-height stone to nest shelf at '+start);
 assert.equal(f.W.PlayerJump.debug.grabs,0,'no wall grab or scripted mantle');
}
{
 const f=fixture(4.8);
 assert.equal(f.W.DynamicSurfaces.jumpStepBoostAt(4.8,3,0),1,'a tall stone alone never grants ground-to-top jump clearance');
 assert.equal(f.go(3.75,3),0,'cannot skip the short stone');
 assert.equal(f.W.DynamicSurfaces.jumpStepBoostAt(8,8,0),1,'no jump boost elsewhere');
 f.boxes[0].x=7;
 assert.equal(f.W.DynamicSurfaces.jumpStepBoostAt(6,3,0),1.22,'moving stone keeps the jump allowance with its live bounds');
 f.W.DynamicSurfaces.remove('short');
 assert.equal(f.W.DynamicSurfaces.jumpStepBoostAt(6,3,0),1,'removal clears the allowance');
}
assert(interactions.includes('support.record?.noClimb')&&interactions.includes('landSupport.record?.noClimb'),
  'ruin mantle rejects jump-only entry and landing surfaces');
console.log('Skeeri platforming: 15 real solver landings, tall skip rejection, live bounds and no-climb contract PASS');
