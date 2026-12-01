'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../docs/js/dev-random-ruin-interior-map.js'),'utf8');
const code=src.slice(src.indexOf('  function resetBroodPushBlocks('),src.indexOf('  function getPushFace(')); // Execute the exact runtime recovery function with controlled collision authorities.
assert(code.includes('function resetBroodPushBlocks'));
function fixture(){
  let blocked=false,unsupported=false,voxel=false,nativeBlocked=false;
  const parent={}; // Both stones belong to the same brood group.
  const mk=(x,z,height)=>({position:{x,z},height,parent,userData:{__devRuinOccupancySource:'stone'+height},updateMatrixWorld(){}});
  const short=mk(3,3,.82),tall=mk(3,2,1.64),blocks=[short,tall];
  const pushers=blocks.map((block,i)=>({block,broodHome:{x:2+i,z:6}}));
  const player={x:3,y:1,health:100};
  const ruin={occupancy:{blocksAt:(_x,_z,_radius,o)=>nativeBlocked&&o.ignoreRuinSource==='stone1.64',pushBlockBox:b=>({min:{x:b.position.x-.41,y:0,z:b.position.z-.41},max:{x:b.position.x+.41,y:b.height,z:b.position.z+.41}})},blockPushers:pushers,supportY:0,blockBrace:{pusher:pushers[0]}};
  const deps={getCurrentArea:()=>'ruin',player,TILE:1,showToast(){}};
  const DS={sampleSupport:()=>unsupported?null:{y:0},blockerAt:(_x,_z,o)=>blocked&&o.ignoreRuinSource==='stone1.64'};
  const window={};
  const reset=new Function('ruin','deps','MAP_ID','PLAYER_RADIUS','SHAFT_BODY_HEIGHT','DS','shaftVoxelBlocksAt','window',code+'\nreturn resetBroodPushBlocks;')(ruin,deps,'ruin',.28,1.25,DS,()=>voxel,window);
  return {reset,ruin,player,blocks,poses:()=>blocks.map(b=>[b.position.x,b.position.z]),block:()=>blocked=true,unsupported:()=>unsupported=true,voxel:()=>voxel=true,native:()=>nativeBlocked=true};
}
{
  const f=fixture();
  assert.equal(f.reset(f.blocks),true,'trapped player can restore both stones');
  assert.deepEqual(f.poses(),[[2,6],[3,6]]);
  assert.deepEqual([f.player.x,f.player.y,f.player.health],[3,1,100]);
  assert.equal(f.ruin.blockBrace,null);
}
for(const obstacle of ['block','unsupported','voxel','native']){
  const f=fixture(),prior=f.poses();
  f[obstacle]();assert.equal(f.reset(f.blocks),false);
  assert.deepEqual(f.poses(),prior,'atomic rollback on '+obstacle);
}
{
  const f=fixture(),prior=f.poses();
  f.player.x=2;f.player.y=6;assert.equal(f.reset(f.blocks),false);
  assert.deepEqual(f.poses(),prior,'never reset into player');
  f.player.x=3;f.player.y=1;f.player._freeJump={phase:'air'};assert.equal(f.reset(f.blocks),false);
  delete f.player._freeJump;f.ruin.blockSlide={block:f.blocks[0]};assert.equal(f.reset(f.blocks),false);
  delete f.ruin.blockSlide;
  assert.equal(f.reset([f.blocks[0],f.blocks[0]]),false);
  f.blocks[1].parent={};assert.equal(f.reset(f.blocks),false,'cannot reset unrelated rooms together');
  assert.deepEqual(f.poses(),prior);
}
console.log('Skeeri stone recovery: successful reset, obstruction rollback, occupied home, air/slide guards PASS');
