const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const bench=require('../docs/config/furniture-authored/bench.json');
const stone=require('../docs/config/furniture-authored/ruinStoneBench.json');
const index=require('../docs/config/furniture-authored/index.json');
const a=bench.parts[0].transform,b=stone.parts.find(p=>p.id==='seat').transform;
assert.equal(b.sx,a.sx);assert.equal(b.sz,a.sz);assert.equal(b.y+b.sy/2,a.y+a.sy/2);
assert.equal(stone.seatAnchors.length,2);
assert.deepEqual(stone.seatAnchors.map(s=>s.position),bench.seatAnchors.map(s=>s.position));
assert(stone.parts.every(p=>p.materialRole==='stone'));
assert(index.furniture.some(p=>p.key==='ruinStoneBench'));
const window={};vm.runInNewContext(fs.readFileSync('docs/js/ruin-stone-benches.js','utf8'),{window});
const choose=window.RuinStoneBenches.choose,room={x:0,z:0,w:7,d:6,y:4},dims={w:b.sx,d:b.sz,h:b.y+b.sy/2};
const clear={box:()=>true};
assert.equal(choose(room,clear,()=>4,()=>false,dims).y,4);
assert.equal(choose(room,{box:()=>false},()=>4,()=>false,dims),null);
assert.equal(choose(room,clear,()=>NaN,()=>false,dims),null);
assert.equal(choose(room,clear,()=>4,()=>true,dims),null);
assert.equal(choose(room,clear,(x)=>x,()=>false,dims),null);
assert.equal(choose({...room,w:3},clear,()=>4,()=>false,dims),null);
console.log('Ruin stone bench dimensions and safe placement passed');

const projected=window.RuinStoneBenches.projectRooms({cellSize:.5,rooms:[{id:'room_1',col:2,row:3,w:7,h:6}],doorways:[{from:'room_1',axis:'x',boundary:2,center:5,widthCells:3}]},{x:40,z:70},1);
assert.equal(projected[0].x,42);assert.equal(projected[0].z,73);
assert.equal(projected[0].doors[0].x,42);assert.equal(projected[0].doors[0].z,75);
assert.equal(projected[0].doors[0].width,3);
const doors=[{axis:'z',x:1.55,z:0,width:2},{axis:'z',x:5.45,z:6,width:2},{axis:'z',x:5.45,z:0,width:2},{axis:'z',x:1.55,z:6,width:2}];
assert.equal(choose(room,clear,()=>4,()=>false,dims,doors),null);
assert.equal(choose(room,clear,()=>4,()=>false,dims,[],{x:1.55,z:.9}).x,5.45);
assert.equal(choose(room,clear,()=>4,(x,z)=>x>1.0&&x<1.5&&z>1.0&&z<1.5,dims).x,5.45);
assert(fs.readFileSync('docs/game.js','utf8').includes('const seatSurfaceY = ruinSeatSupport?.y ?? ruinGroundY ?? activeSurfaceYAtWorld'));

/* Actual mount, input, and teardown, using isolated test doubles for scene systems. */
let floor=4,occupied=false,canSit=true,cleared=0,disposed=0;
const registered=new Map(),colliders=new Map(),controls=[],calls=[],player={x:0,y:0};
const scene={add(g){g.parent=this;},remove(g){g.parent=null;}};
const fixture={THREE:{},DevSpawner:{init(){}},
  AuthoredFurniture:{peek:()=>stone,buildGroup:()=>({userData:{},position:{set(x,y,z){Object.assign(this,{x,y,z});}},rotation:{},traverse(fn){fn({geometry:{dispose(){disposed++;}},material:{dispose(){disposed++;}}});}})},
  DynamicSurfaces:{sampleSupport:(_x,_z,o)=>({y:o.minY+.16}),blockerAt:()=>null},
  FurnitureTableSystem:{registerPlacement(_a,r,g,d){registered.set(r.id,{r,g,d});},unregisterPlacement(_a,id){registered.delete(id);},isSeatTaken:()=>occupied},
  DevRandomRuinTileOccupancy:{addSolidBox(id,box,_e,tag){colliders.set(id,{box,tag});return box;},clearSolids(tag){cleared++;for(const [id,c] of colliders)if(c.tag===tag)colliders.delete(id);},solidAt:()=>null},
  RuinPlacementClearance:{reservations:()=>({box:()=>true,addBox(){}})},DevRandomRuin:{getPlayerGroundSupportY:()=>floor}};
vm.runInNewContext(fs.readFileSync('docs/js/ruin-stone-benches.js','utf8'),{window:fixture});
fixture.DevSpawner.init({player,TILE:32,canSitInRuin:()=>canSit,beginSitInteraction(...args){calls.push(args);return {ok:true};}});
const options={scene,parent:scene,rooms:[{...room,id:'room-test'}],scope:'ruin-native-v50-story-1',tag:'ruin-bench-test',
  addControl:c=>controls.push(c),removeControl:c=>controls.splice(controls.indexOf(c),1)};
const owner=fixture.RuinStoneBenches.mount(options);
assert.equal(registered.size,1);assert.equal(colliders.size,1);assert.equal(controls.length,2);
const record=owner.snapshot()[0];
player.x=record.x*32;player.y=(record.z+.8)*32;
assert(controls.every(c=>c.available()));
controls[1].onPress();
assert.equal(calls.length,1);
assert.deepEqual(calls[0],['ruinStoneBench',record.x-1,record.z-.5,2,1,record.yaw*180/Math.PI,1,record.id]); // Match the actual eight-argument beginSitInteraction contract, including yaw and named seat identity.
floor=0;assert(controls.every(c=>!c.available()));assert.equal(controls[0].seatDebug().reason,'different-floor');controls[0].onPress();assert.equal(calls.length,1);
floor=4;player.y=(record.z-.8)*32;assert(controls.every(c=>!c.available()));assert.equal(controls[0].seatDebug().reason,'outside-front-approach');controls[0].onPress();assert.equal(calls.length,1);
player.y=(record.z+.8)*32;occupied=true;assert(controls.every(c=>!c.available()));assert.equal(controls[0].seatDebug().reason,'occupied');controls[0].onPress();assert.equal(calls.length,1);
occupied=false;canSit=false;assert(controls.every(c=>!c.available()));assert.equal(controls[0].seatDebug().reason,'player-state');controls[0].onPress();assert.equal(calls.length,1);
fixture.RuinStoneBenches.clearScene(scene);
assert.equal(registered.size,0);assert.equal(colliders.size,0);assert.equal(controls.length,0);assert.equal(disposed,2);
const successor=fixture.RuinStoneBenches.mount(options);
owner.dispose();assert.equal(cleared,1);assert.equal(colliders.size,1);
successor.dispose();assert.equal(cleared,2);assert.equal(registered.size,0);
console.log('Ruin seat mount, input, floor filtering and idempotent lifecycle passed');
