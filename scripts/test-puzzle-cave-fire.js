#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'../docs/js/persistent-ground-fire.js'),'utf8'); // Exercises the production fire lifetime and area-scoped damage logic.
let area='map_i_puzzle_cave_1'; // Mutable area verifies transition cleanup and prevents damage on cached maps.
let burnCount=0; // Counts ResourceSystem's actual status application calls for a creature inside the flame patch.
const target={x:5*64,y:7*64,health:90};
const window={THREE:null,ResourceSystem:{addAffliction(actor,id,amount){
  assert.equal(actor,target);
  assert.equal(id,'burningHealth');
  assert.equal(amount,5);
  burnCount++;
}}};
vm.runInNewContext(source,{window,Math,Number,Set,Map,console},{filename:'persistent-ground-fire.js'});
const fire=window.PersistentGroundFire; // Shared API used by Flame Shattercasks, Fire Flasks, and both stone sconces.
fire.init({TILE:64,getCurrentArea:()=>area,getActiveScene:()=>null,
  getSplashEntities:(mapId,x,y,radius)=>mapId===area&&Math.hypot(x-target.x,y-target.y)<=radius?[target]:[]});
assert.equal(fire.ignite({area,x:5,z:7,y:0,seconds:2,radius:1.1,source:'fireFlask'}),true);
assert.equal(fire.intersects(area,5,7),true);
assert.equal(fire.intersects('another_cave',5,7),false,'area isolation prevents cross-map sconce ignition');
assert.equal(fire.intersects(area,8,7),false,'sconces outside the patch radius do not ignite');
fire.update(.36);
assert.equal(burnCount,1,'ordinary world Burning Health is applied in periodic intervals');
fire.update(.36);
assert.equal(burnCount,2,'the fire continues to burn after the projectile has disappeared');
fire.update(3);
assert.equal(fire.debugSnapshot().count,0,'a delayed mobile frame expires the patch in real elapsed seconds');
assert.equal(burnCount,2,'an expired fire patch never applies fresh damage');

assert.equal(fire.ignite({area:'unloaded_map',x:5,z:7}),false,'an old-area projectile cannot ignite the current map');
assert.equal(fire.ignite({area,x:5,z:7,seconds:12,source:'flameShattercask'}),true);
const saved=fire.debugSnapshot().count;
assert.equal(saved,1);
area='map_i_other_cave';
fire.update(.05);
assert.equal(fire.debugSnapshot().count,0,'world transitions clear their previous area fire patches');
assert.equal(fire.intersects('map_i_puzzle_cave_1',5,7),false);

area='map_i_puzzle_cave_1';
for(let i=0;i<32;i++)assert.equal(fire.ignite({area,x:i*5,z:7,seconds:12}),true);
assert(fire.debugSnapshot().count<=14,'mobile fire zones obey a strict object cap');
fire.clear();
assert.equal(fire.debugSnapshot().count,0,'the explicit cleanup path removes all cached patches');
// Tile-specific water and exact square footprint regressions.
assert(fire.ignite({area,x:5.5,z:7.5,y:0,square3x3:true,source:'adventuringTorch'}));
assert.equal(fire.debugSnapshot().tileCount,9);
assert(fire.isBurningTile({area,x:4,z:6,y:0}));
assert(!fire.isBurningTile({area,x:3,z:6,y:0}));
assert(!fire.extinguishTile({area,x:4,z:6,y:3}));
assert(fire.extinguishTile({area,x:4,z:6,y:0}));
assert.equal(fire.debugSnapshot().tileCount,8);
assert(!fire.isBurningTile({area,x:4,z:6,y:0}));
assert(fire.isBurningTile({area,x:5,z:6,y:0}));
assert(fire.ignite({area,x:5.5,z:7.5,y:3,square3x3:true}));
assert.equal(fire.debugSnapshot().tileCount,17);
assert(fire.intersects(area,4.9,6.9,0,3),'exact tile lookup finds the upper floor');
assert(!fire.intersects(area,4.9,6.9,0,0),'exact tile lookup does not revive an extinguished lower floor');
assert(fire.intersects(area,4.9,6.9),'unspecified floor can find either story');
assert(fire.intersects(area,3.9,6.5,.11,3),'nonzero range still measures the tile edge');
assert(!fire.intersects(area,3.9,6.5,.09,3),'range smaller than edge distance does not intersect');
assert(fire.extinguishTile({area,x:5,z:7,y:3}));
assert(fire.isBurningTile({area,x:5,z:7,y:0}));
fire.clear();

// Compare the optimized exact and local queries to the former full-cell scan.
for(const floor of [0,3]){
  assert(fire.ignite({area,x:-2.5,z:-1.5,y:floor,radius:3.5}));
}
assert(fire.extinguishTile({area,x:-3,z:-2,y:0}));
const cells=fire.debugSnapshot().zones.flatMap(zone=>zone.tiles);
assert(cells.length>18,'large patches exercise the bounded-neighbor path');
function referenceIntersects(x,z,radius,floorY){
  return cells.some(cell=>{
    if(Number.isFinite(floorY)&&Math.abs(cell.y-floorY)>.45)return false;
    if(!radius)return Math.floor(x)===cell.x&&Math.floor(z)===cell.z;
    const dx=Math.max(0,cell.x-x,x-cell.x-1),dz=Math.max(0,cell.z-z,z-cell.z-1);
    return dx*dx+dz*dz<=radius*radius;
  });
}
for(let x=-7;x<=2;x+=.25)for(let z=-6;z<=3;z+=.25)
  for(const radius of [0,.16,.38,.5,.5001,2])for(const floorY of [null,0,.45,.451,3]){
    assert.equal(fire.intersects(area,x,z,radius,floorY),referenceIntersects(x,z,radius,floorY),
      'intersection parity '+[x,z,radius,floorY].join(','));
  }
fire.clear();

// Both ignition orders must share damage without extending ordinary plasm cleansing.
const overlapTile={area,x:5.5,z:7.5,y:0,radius:.3};
const ordinary={...overlapTile,seconds:.6,source:'adventuringTorch'};
const magical={...overlapTile,seconds:1.4,source:'lich-magic'};
target.physicalFeetY=0;
for(const pair of [[ordinary,magical],[magical,ordinary]]){
  const start=burnCount;
  for(const ignition of pair)assert(fire.ignite(ignition));
  assert.equal(fire.debugSnapshot().tileCount,1,'overlapping fire owns one cell');
  assert.equal(fire.plasmFireSources(area,null,null,64,0).length,1,'ordinary flame still cleanses plasm');
  fire.update(.36);
  assert.equal(burnCount,start+1,'one damage tick for overlapping ordinary and magical fire');
  fire.update(.36);
  assert.equal(burnCount,start+2,'magical fire keeps dealing damage after ordinary expiry');
  assert.equal(fire.plasmFireSources(area,null,null,64,0).length,0,'cleansing stops at ordinary expiry');
  assert(!fire.extinguishTile({...overlapTile,y:3}),'water on a different story must not extinguish the cell');
  assert(fire.extinguishTile(overlapTile),'water can extinguish the remaining tile fire');
}

// Visual regression: the same authored campfire particle definition must drive a broad
// flame-shattercask patch, not the old cone meshes and translucent cylinder.
class Group {
  constructor(){this.children=[];this.parent=null;this.visible=true;this.position={set(x,y,z){this.x=x;this.y=y;this.z=z;}};}
  add(child){child.parent=this;this.children.push(child);}
  remove(child){this.children=this.children.filter(item=>item!==child);child.parent=null;}
}
let particles=0,disposals=0; // GPU emitter stub verifies lifecycle under area transitions on a low-memory device.
const scene={add(group){group.parent=this;},remove(group){group.parent=null;}};
class Box3{
  constructor(){
    const vec=()=>({set(x,y,z){Object.assign(this,{x,y,z});}}); // Captures the actual production contact bounds.
    this.min=vec();this.max=vec();
  }
}
window.THREE={Group,Box3};
window.AuthoredFurniture={
  peek:key=>key==='campfire'?{particleEmitters:[{type:'fire',enabled:true,id:'campfire_fire',
    position:{x:0,y:.17,z:0},radius:.13,size:.19,rate:38,lifetime:.72,speed:.7,spread:.3,
    colorA:'#ffd45a',colorB:'#ff3d12',attachedPartId:'campfire_ash'}]}:null,
  createEmitterVisual(anchor,emitter){
    assert.equal(emitter.colorA,'#ffd45a','flames preserve the existing campfire color authoring');
    assert.equal(emitter.attachedPartId,undefined,'independent flame instances do not reference nonexistent ash parts');
    particles++;
    return {update(){},dispose(){disposals++;}};
  },
};
fire.init({TILE:64,getCurrentArea:()=>area,getActiveScene:()=>scene,getSplashEntities:()=>[]});
assert.equal(fire.ignite({area,x:5,z:7,radius:2.3,source:'flameShattercask'}),true);
Promise.resolve().then(()=>{
  assert.equal(particles,fire.debugSnapshot().tileCount,'each live tile owns one authored campfire emitter');
  const tileCount=particles;
  const checkTile=(anchor,box)=>anchor.parent?.parent===scene&&box.min.x===5&&box.min.z===7&&box.min.y===.03&&box.max.y===.8;
  assert(fire.touchesIgnitionSource(area,checkTile),'Shattercask ground fire has fixed flame bounds independent of particle meshes');
  assert(!fire.touchesIgnitionSource('other_area',()=>true),'ground ignition cannot cross areas');
  assert(!fire.touchesIgnitionSource(area,()=>false),'a rejected melee contact never lights the torch');
  assert(fire.extinguishTile({area,x:5,z:7,y:0}),'water extinguishes the selected burning tile');
  assert(!fire.touchesIgnitionSource(area,checkTile),'a doused tile immediately ceases to be an ignition source');
  assert(fire.touchesIgnitionSource(area,()=>true),'other still-burning tiles remain sources');
  fire.update(.016);
  assert.equal(fire.debugSnapshot().campfireTemplateReady,true,'mobile diagnostics identify the ready authored flame source');
  fire.clear();
  assert.equal(disposals,tileCount,'every fire tile particle renderer is disposed when the area is retired');
  assert(!fire.touchesIgnitionSource(area,()=>true),'retired fire cannot light a torch');
  console.log('PASS Puzzle Cave persistent ground fire: damage, sconce proximity, area ownership, campfire particles, real-time expiry, and mobile cap');
});
