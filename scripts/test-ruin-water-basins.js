'use strict';
const assert=require('node:assert/strict'),B=require('../docs/js/ruin-water-basins.js');
assert(B.enabled({theme:'hronal'}));assert(!B.enabled({theme:'kanthic'}));assert(!B.enabled({theme:'hronal',hachutu:true}));
const bounds={minX:0,maxX:8,minZ:0,maxZ:8},seed=731,id='room-1';
const opts={bounds,seed,id,force:true,supportY:()=>3};
const corners=B.cornerCandidates(bounds,seed,id);assert.equal(corners.length,12);
assert.deepEqual(B.selectRoomPoint(opts),{...corners[0],y:3});
const blocked=new Set(corners.slice(0,4).map(p=>p.x+','+p.z));
assert.deepEqual(B.selectRoomPoint({...opts,clear:(x,z)=>!blocked.has(x+','+z)}),{...corners[4],y:3},'occupied corners move to a wall tile');
assert.equal(B.selectRoomPoint({...opts,clear:()=>false}),null,'never overwrite reserved furniture');
assert.equal(B.selectRoomPoint({...opts,supportY:()=>null}),null,'never spawn over a pit');
assert(!B.supportedFootprint(.5,.5,0,(x,z)=>x<.4?null:0),'center support alone cannot place a bowl over a ledge');
assert(!B.supportedFootprint(.5,.5,0,(x,z)=>x<.4?1:0),'uneven support cannot hold a bowl flat');
assert.deepEqual(B.selectRoomPoint({...opts,supportY:(x,z)=>x===corners[0].x&&z===corners[0].z?null:7}),{...corners[1],y:7});
let count=0;for(let i=0;i<100;i++)if(B.selectRoomPoint({...opts,id:'room'+i,force:false}))count++;
assert(count>40&&count<90,'seeded room density');
const site={x:10,z:20,floorY:4,normal:{x:0,z:1},tangent:{x:1,z:0}};
assert.deepEqual(B.oppositeDoorPoint(site,3.2,1,()=>true),{x:7.6,z:21.35,y:4});
assert.deepEqual(B.oppositeDoorPoint(site,3.2,-1,()=>true),{x:12.4,z:21.35,y:4});
assert.equal(B.oppositeDoorPoint(site,3.2,1,()=>false),null);
assert(B.oppositeDoorPoint(site,3.2,1,(x,z)=>x<10&&z>21.5).x<10,'fallback stays on opposite flank');
// Hidden chests and wafer-thin pressure plates reserve their real world-space footprint.
function mesh(name,min,max,parent=null){return {name,parent,isMesh:true,matrixWorld:{},visible:false,geometry:{boundingBox:{clone:()=>({min,max,applyMatrix4(){return this;}})}}};}
const floor=mesh('ruin-floor',{x:0,y:-.1,z:0},{x:8,y:0,z:8},{name:'chest-puzzle'});
const chest=mesh('closed_chest',{x:1,y:0,z:1},{x:2,y:.6,z:2});
const plate=mesh('pressure_plate',{x:4,y:0,z:4},{x:5,y:.02,z:5});
const upstairs=mesh('sarcophagus',{x:6,y:4,z:6},{x:7,y:5,z:7});
const wall=mesh('wall',{x:-.06,y:0,z:0},{x:.06,y:3,z:8});
const free=B.reservations({traverse(fn){for(const o of [floor,chest,plate,upstairs,wall])fn(o);}},{Box3:function(){}});
assert(!free(1.5,1.5,0),'hidden chest keeps its corner');
assert(!free(4.5,4.5,0),'non-solid puzzle plate keeps its tile');
assert(free(3,3,0),'supporting floor is not a reserved prop');
assert(free(.5,.5,0),'ordinary wall thickness does not reject all corner centers');
assert(free(6.5,6.5,0),'upstairs furniture does not reserve downstairs');
assert(!free(6.5,6.5,4));
// Empty swept lanes are intentional reservations, not just current mesh footprints.
const lane={minX:10.43,maxX:13.07,minZ:11.675,maxZ:19.02,minY:0,maxY:2.2};
const ownerNode={userData:{ruinPlacementReservations:[lane]}};
const course=B.reservations({traverse(fn){fn(ownerNode);}},{Box3:function(){}});
assert(!course(11.5,18.5,0),'a late fixture cannot spawn at the home end of the push lane');
assert(!course(11.5,15.5,0),'even an empty part of the swept course must stay clear');
assert(course(14,15.5,0),'unreserved neighboring space is available');
assert(course(11.5,15.5,4),'identical X/Z on another floor is available');
assert(!course.box({minX:13,maxX:14,minZ:15,maxZ:16,minY:0,maxY:1}),'volume edge overlaps are checked, not just centers');
assert(course.addBox({minX:20,maxX:21,minZ:20,maxZ:21,minY:0,maxY:1}),'later fixtures can extend the same snapshot');
assert(!course(20.5,20.5,0));
// The live owner must tag rounded stone only; the flat rim/water cannot acquire solid-depth ink.
class Node {
  constructor(){this.children=[];this.position={set(){}};this.rotation={};this.userData={};this.layers={mask:1,enable(bit){this.mask|=1<<bit;}};}
  add(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}}
  remove(node){this.children=this.children.filter(child=>child!==node);node.parent=null;}
}
class Mesh extends Node {constructor(geometry,material){super();this.geometry=geometry;this.material=material;}}
class Geo {dispose(){}}
class Mat {constructor(options){Object.assign(this,options);}dispose(){}}
const T={Group:Node,Mesh,CylinderGeometry:Geo,RingGeometry:Geo,CircleGeometry:Geo,MeshBasicMaterial:Mat,DoubleSide:2};
const owner=B.createOwner(T),parent=new Node(),basin=owner.add(parent,{x:4,y:0,z:4},'outline');
assert(basin,'live fixture exists');
for(const part of basin.children)assert.equal(part.layers.mask,part.name==='water_basin_base'||part.name==='water_basin_wall'?3:1,part.name+' outline policy');
assert.equal(basin.children.find(part=>part.name==='water_basin_water').userData.adventuringLiquidSource,'water');
owner.dispose();assert.equal(parent.children.length,0);
console.log('PASS Hronal water basin corner priority, occupancy, floor, mirrored door placement and outline policy');
