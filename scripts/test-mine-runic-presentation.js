'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const run = (path,win,extra={}) => vm.runInNewContext(fs.readFileSync(path,'utf8'),{window:win,console,performance,...extra});
class Geometry {
  constructor(w,h){this.width=w;this.height=h;this.parameters={width:w,height:h};this.attributes={};}
  dispose(){this.disposed=true;}
  setAttribute(k,v){this.attributes[k]=v;return this;}
  setIndex(v){this.index=v;return this;}
}
class Attribute { constructor(array,size){this.array=array;this.itemSize=size;} }
class Color {}
const THREE={PlaneGeometry:Geometry,BufferGeometry:Geometry,Float32BufferAttribute:Attribute,Color};
const win={THREE};
run('docs/js/mine-keystone-chamber.js',win,{THREE});
const create=win.MineKeystoneChamber.imagePlaneGeometry;
const terminal=create(.76*.96,.76*.96,{imageAspect:.75,imageFit:'contain'});
assert(Math.abs(terminal.width/terminal.height-.75)<1e-9);
assert(terminal.width<=.76 && terminal.height<=.76);
const pillar=create(.62*.96,2.1*.96,{imageAspect:.75,imageFit:'tileY'});
const pos=pillar.attributes.position.array, uv=pillar.attributes.uv.array;
assert.equal(pillar.index.length,18);
for(let i=0;i<3;i++){
  const w=pos[i*12+3]-pos[i*12],h=pos[i*12+7]-pos[i*12+1];
  const fraction=uv[i*8+5]-uv[i*8+1];
  assert(Math.abs(w/(h/fraction)-.75)<1e-9);
  assert(Math.abs(pos[i*12])<=.62/2 && Math.abs(pos[i*12+7])<=2.1/2);
  if(i<2) assert(Math.abs(fraction-1)<1e-9,'two complete sheets');
  else assert(fraction>0 && fraction<1,'cropped final sheet');
}
assert(Math.abs(pos[25]+2.1*.96/2)<1e-9);
assert.equal(create(2,3,{}).width,2);
class V {
  constructor(){this.set(0,0,0);}
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  setFromMatrixColumn(){return this.set(1,0,0);}
  setY(y){this.y=y;return this;}
  normalize(){return this;}
}
const nodes=[];
const param=()=>({value:0,setValueAtTime(v){this.value=v;},setTargetAtTime(v){this.value=v;}});
class AudioCtx {
  constructor(){this.currentTime=0;this.state='running';this.destination={};}
  createGain(){return {gain:param(),connect(n){return n;},disconnect(){}};}
  createBiquadFilter(){return {frequency:param(),connect(n){return n;}};}
  createStereoPanner(){return {pan:param(),connect(n){return n;},disconnect(){}};}
  createOscillator(){const n={frequency:param(),connect(t){return t;},start(){},stop(){this.stopped=true;}};nodes.push(n);return n;}
}
let composer;
const audioThree={Vector3:V,Box3:class {}};
const audioWin={THREE:audioThree,AudioContext:AudioCtx,DevRandomRuinSimplePuzzles:{registerComposer(c){composer=c;}}};
run('docs/js/dev-random-ruin-target-hum.js',audioWin,{THREE:audioThree,setTimeout:fn=>fn()});
const mixer=audioWin.DevRandomRuinTargetHum.createSpatialHum({maxVoices:5,gainScale:.65});
const source=(x,f)=>({object:{parent:{},visible:true,getWorldPosition(v){return v.set(x,1.1,0);}},frequency:f});
const sources=[source(0,87.3),source(1,130.8),source(2,174.6),source(3,261.6),source(4,87.3)];
mixer.update(sources,{x:0,y:0,z:0},null);
assert.equal(mixer.snapshot().length,5);
assert.equal(nodes[0].frequency.value,87.3);
assert.equal(nodes[1].frequency.value,87.3*1.006);
assert.equal(nodes[2].frequency.value,174.6);
composer.clear();
assert.equal(mixer.snapshot().length,5);
mixer.update(sources,{x:100,y:0,z:0},null);
assert.equal(mixer.snapshot().length,0);
assert(nodes.every(n=>n.stopped));
mixer.update(sources,{x:0,y:0,z:0},null);
mixer.clear();
assert.equal(mixer.snapshot().length,0);
// Exercise the actual chamber scheduler with two inscribed objects, including
// a shared timestamp, scene exit and return, and deletion while active.
let frame, area='mine', scene={}, tickCalls=[], clears=0, mixed=[];
class Light { constructor(color,intensity){this.intensity=intensity;this.position=new V();this.userData={};} }
const chamberWin={
  THREE:{...THREE,PointLight:Light},
  TownMine:{floorFromMapId:a=>a==='mine'?10:null,isBoundaryFloor:n=>n===10},
  RuntimeFrameScheduler:{register(id,fn,opts){assert.equal(opts.phase,'pre-render');frame=fn;}},
  FurnitureDecalRuntime:{
    addDecals(group,data){group.userData.authoredDecalMeshes=data.decals.map(d=>({userData:{decalId:d.id},geometry:new Geometry(.62*.96,2.1*.96)}));},
    updateGlow(group,now){tickCalls.push(now);}
  },
  DevRandomRuinTargetHum:{createSpatialHum(){return {update(records){mixed=records.slice();},clear(){mixed=[];clears++;},snapshot(){return mixed;}};}}
};
run('docs/js/mine-keystone-chamber.js',chamberWin);
const K=chamberWin.MineKeystoneChamber;
K.init({getCurrentArea:()=>area,getScene:()=>scene,getPlayerWorld:()=>({x:0,y:0,z:0}),getCamera:()=>null});
const make=(key,slot)=>{
  const group={parent:scene,children:[],userData:{authoredFurnitureKey:key,authoredFurnitureData:{decals:[{id:'cipher'}]},authoredDecalMeshes:[]},
    add(o){this.children.push(o);},getObjectByName(n){return this.children.find(x=>x.name===n);}};
  assert.equal(K.decorate(group,{mineChamberPiece:true,mineChamberTier:1,mineCipherSlot:slot}).inscribed,1);
  return group;
};
const left=make('mineCipherPillar',0), right=make('mineCipherPillar',1);
assert.equal(left.userData.authoredDecalMeshes[0].geometry.index.length,18,'live decoration installs tiled geometry');
frame({timestamp:250});
assert.equal(mixed.length,2);
assert.equal(tickCalls[0],250);assert.equal(tickCalls[1],250);
assert(Math.abs(left.children[0].intensity-.45*.82)<1e-9);
assert.equal(left.children[0].intensity,right.children[0].intensity);
frame({timestamp:750});assert(Math.abs(left.children[0].intensity-.45)<1e-9);
area='outside';frame({timestamp:800});assert.equal(mixed.length,0);assert(clears>0);
area='mine';frame({timestamp:850});assert.equal(mixed.length,2);
left.parent=null;right.parent=null;frame({timestamp:900});assert.equal(mixed.length,0);
// Both pairs scale together only when a real sampled roof requires it.
let roofSamples=0;
chamberWin.CavernGenerator={roofHeightAt(_mesh,x,z){roofSamples++;return x<3?2.3:3.1;}};
const clearance={furniture:[{itemKey:'mineCipherPillarFurniture',col:1,row:2,postScale:1},{itemKey:'mineCipherPillarFurniture',col:4,row:2,postScale:1},{itemKey:'mineKeystoneTerminalFurniture',col:2,row:2,postScale:1}]};
K.fitPillarHeadroom(clearance,{positions:[0],indices:[0]},{byTile:{'1,2':.1,'4,2':0}});
assert.equal(roofSamples,18);
assert(Math.abs(clearance.furniture[0].postScale-(2.3-.1-.06)/2.57)<1e-9);
assert.equal(clearance.furniture[0].postScale,clearance.furniture[1].postScale);
assert.equal(clearance.furniture[2].postScale,1);
console.log('Mine runic geometry, live integration, fifth-chord hum, lifecycle and pillar clearance passed');
