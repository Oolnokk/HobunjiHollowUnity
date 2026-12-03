#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
class Box3 {
  setFromObject(mesh){this.min=mesh.bounds.min;this.max=mesh.bounds.max;return this;}
  isEmpty(){return false;}
}
const window={THREE:{Box3,Vector3:class{}},NearbyVolumeCollision:{invalidate(){invalidations++;}}};
let invalidations=0; // Counts rebuild requests on object state changes, not frame queries.
const context=vm.createContext({window,console});
const run=file=>vm.runInContext(read(file),context,{filename:file});
async function main(){
run('docs/js/world-collision.js');
const C=window.WorldCollision;
const area='map_camp_test';
const mkBox=(x0,x1,y0,y1,z0,z1)=>({visible:true,bounds:{min:{x:x0,y:y0,z:z0},max:{x:x1,y:y1,z:z1}}});
const scene={}; // Scene ownership is required by real crate registration.
const lower=mkBox(0,1,0,.34,0,1),upper=mkBox(.3,.8,.34,.7,.3,.8),side=mkBox(1,1.5,0,.33,0,.5);
const group={parent:scene,isObject3D:true,position:{x:.5,y:0,z:.5},userData:{meshById:new Map([['lower',lower],['upper',upper],['side',side]]),
  partById:new Map([['lower',{kind:'box'}],['upper',{kind:'box'}],['side',{kind:'box'}]])}};
window.AuthoredFurniture={setRuntimeValues(g,{crateCount:n}){g.userData.meshById.get('upper').visible=n>=3;g.userData.meshById.get('side').visible=n>=2;g.userData.meshById.get('lower').visible=n>=1;}};
// Drive the public pickup path, including failure before the stack changes.
window.GridTileAccessors={getCurrentArea:()=>area};
window.AuthoredFurniture.load=async()=>({});
window.AuthoredFurniture.buildGroup=()=>({position:{set(){}}});
let pickupAllowed=false; // Occupied hands must not consume a crate.
window.Shattercasks={registerBurden:options=>options,pickUp:()=>pickupAllowed,discardBurden:()=>true};
run('docs/js/crate-piles.js');
const P=window.CratePiles;
const pile=P.registerPile({mapId:area,id:'test',group,scene,lootable:true,count:3});
assert.equal(C.debugSnapshot(area).records.length,3);
assert(C.blocksBox(area,.5,.5));
assert(C.blocksBox(area,.5,.5,.03,.6),'upper crate physical height');
assert(C.blocksBox(area,1.2,.2),'side crate physical footprint');
assert.equal(C.supportAt(area,.5,.5,2).y,.7);
const start={x:-1,y:.6,z:.5},end={x:2,y:.6,z:.5};
assert.equal(C.segmentHit(area,start,end).object,group,'sight hit retains interactable owner');
assert.equal(C.segmentHit('other',start,end),null);
assert.equal(C.segmentHit(area,{...start,y:1},{...end,y:1}),null);
assert.equal(await P.takeCrate(pile),false);
assert.equal(C.debugSnapshot(area).records.length,3,'failed pickup preserves all collision');
pickupAllowed=true;
assert(await P.takeCrate(pile));
assert.equal(C.debugSnapshot(area).records.length,2);
assert.equal(C.segmentHit(area,start,end),null,'removed upper crate no longer intercepts a ray');
assert(!C.blocksBox(area,.5,.5,.03,.6),'removed upper crate cannot block an airborne character');
assert(await P.takeCrate(pile));
assert(!C.blocksBox(area,1.2,.2),'side crate removed');
assert(await P.takeCrate(pile));
assert.equal(C.debugSnapshot(area).records.length,0);
assert(!C.blocksBox(area,.5,.5),'empty pile is pass-through');
assert.equal(C.segmentHit(area,{...start,y:.2},{...end,y:.2}),null);
assert(group.userData.worldCollisionManagedCover,'empty pile never falls back to cached three-crate cover');
assert(invalidations>=4,'each count change invalidates legacy cached cover');
P.unregisterPile(area,'test');
P.registerPile({mapId:area,id:'fresh',group,scene,lootable:true,count:3});
P.releaseZone(area);
assert.equal(C.debugSnapshot(area).records.length,0,'zone release removes every surviving crate part');
// Actual foliage runtime registration: use the author-marked invisible seat proxy, not leaves.
run('docs/js/foliage-furniture-runtime.js');
const F=window.FoliageFurnitureRuntime;
const proxyMesh=mkBox(4,5,0,.4,5,5.6);proxyMesh.visible=false;
const seat={parent:scene,userData:{},children:[{userData:{meshById:new Map([['seat',proxyMesh]])}}]};
const record={id:'bench',furnitureKey:'benchlog',col:4,row:5,footprintW:2,footprintD:1,centerX:5,centerZ:5.5};
const data={parts:[{id:'seat',foliageSeatProxy:true}],seatAnchors:[{}],footprint:{w:2,d:1}};
F.registerExternalInstance(area,record,data,seat);
assert(C.blocksBox(area,4.5,5.3));
assert(!C.blocksBox(area,4.5,5.3,.03,.8));
assert(!F.blocksPoint(area,4.5,5.3,.8),'old fallback no longer blocks above the actual log');
assert(!F.blocksPoint(area,5.5,5.3),'unused seating footprint is clear');
assert.equal(C.supportAt(area,4.5,5.3,1).y,.4);
assert(F.unregisterExternalInstance(area,'bench'));
assert(!C.blocksBox(area,4.5,5.3),'camp teardown disposes the seat proxy');
// Exercise the real buried treasure state function with a minimal trench fixture.
run('docs/js/wild-treasure.js');
const mesh={userData:{},position:{x:2.5,y:-.4,z:3.5}};
const placement={col:2,row:3,_mesh:mesh};
const tile={type:'grass'};
const deps={_zoneTreasurePersist:new Map([[area,{placements:[placement]}]]),_zoneScenes:new Map([[area,{grid:[[],[],[],[null,null,tile]]}]]),
  _zoneTreasureObjects:new Map(),TileType:{TRENCH:'trench'},calendar:{day:1}};
window.WildTreasure.init(deps);
const sync=window.WildTreasure.syncZoneInteractivity;
sync(area);assert(!C.blocksBox(area,2.5,3.5),'buried chest does not block ground');
tile.type='trench';sync(area);assert(C.blocksBox(area,2.5,3.5));assert.equal(C.debugSnapshot(area).records.length,1);
sync(area);assert.equal(C.debugSnapshot(area).records.length,1,'refresh does not duplicate a chest');
tile.type='grass';sync(area);assert(!C.blocksBox(area,2.5,3.5),'reburial clears physical collision');
tile.type='trench';sync(area);placement.found=true;sync(area);assert(!C.blocksBox(area,2.5,3.5),'claim clears physical collision');
// Surface treasure uses the same real API as buried treasure.
const surface={position:{x:8.5,y:1,z:9.5},userData:{}};
const dispose=window.WildTreasure.registerChestCollision(area,'bandit-chest:fixture',surface);
assert.equal(typeof dispose,'function');
assert(C.blocksBox(area,8.5,9.5,.03,1.3));
assert(!C.blocksBox(area,8.5,9.5,.03,1.6));
assert.equal(C.supportAt(area,8.5,9.5,2).y,1.48);
assert.equal(C.segmentHit(area,{x:8,y:1.2,z:9.5},{x:9,y:1.2,z:9.5}).object,surface);
const replacement=window.WildTreasure.registerChestCollision(area,'bandit-chest:fixture',surface);
assert.equal(dispose(),false,'stale chest disposer cannot remove a newer declaration');
assert(replacement());
assert(!C.blocksBox(area,8.5,9.5));
assert(read('docs/js/cave-site-system.js').includes('setCaveChestCollision(String(mapId),chest,visible)'));
assert(read('docs/js/bandit-camps.js').includes('entry.disposeCollision?.()'));
assert(read('docs/js/porakaneki-camps-runtime.js').includes('prior.disposeCollision?.()'));
assert(read('docs/js/town-zone-buildings.js').includes("registerPlacement('town',f,group,def)"));
assert(read('docs/js/town-zone-buildings.js').includes('registerPlacement(mapId,f,group,def)'));
assert(read('docs/js/nearby-volume-collision.js').includes('worldCollisionManagedCover'));
console.log('world-collision assets ok');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
