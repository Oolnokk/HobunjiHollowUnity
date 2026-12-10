#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const src = fs.readFileSync('docs/js/world-portrait-deformation.js','utf8');
let hook, now = 1000, samples = 0;
class Vec {
  constructor(x=0,y=0,z=0){ this.set(x,y,z); }
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  copy(v){return this.set(v.x,v.y,v.z);}
  add(v){return this.set(this.x+v.x,this.y+v.y,this.z+v.z);}
  applyQuaternion(){return this;}
}
class Sphere {copy(s){this.onScreen=s.onScreen;return this;}applyMatrix4(){return this;}}
class Frustum {setFromProjectionMatrix(){return this;}intersectsSphere(s){return s.onScreen;}}
class Matrix {multiplyMatrices(){return this;}}
const scene = {visible:true};
function actor(kind,x,onScreen=true,stamina=100,panic=0) {
  const root={parent:scene,visible:true,position:new Vec(x,0,0)};
  const entity={health:100,stamina,maxStamina:100,panic};
  const make=()=>({parent:root,isMesh:true,visible:true,position:new Vec(),scale:new Vec(1,1,1),quaternion:{},geometry:{boundingBox:{min:{y:-.5}},boundingSphere:{onScreen}},matrixWorld:{},updateMatrixWorld(){},updateWorldMatrix(){}});
  const front=make(),back=make();
  entity.avatarRef={group:root,frontPlane:front,backPlane:back};
  return {kind,root,entity,front,back};
}
const a=actor('player',0), b=actor('enemy',1,true,0,100), c=actor('creature',2,false), d=actor('farmAnimal',6), e=actor('companion',2), corpse=actor('corpse',1);
const dead=actor('companion',1);dead.entity.health=0;
const actors=[a,b,c,d,e,corpse,dead];
for(const [face,name,key] of [[b.front,'custom_front_plane','frontPlane'],[b.back,'custom_tail','backPlane']]) {
  face.name=name;face.material={map:{}};
  const pivot={parent:b.root,children:[face],traverse(fn){fn(this);fn(face);}};
  face.parent=pivot;b.entity.avatarRef[key]=pivot;
}
const window={
  THREE:{Vector3:Vec,Sphere,Frustum,Matrix4:Matrix},
  ResourceSystem:{getEffectiveMax(){samples++;return 100;},getAffliction(e,id){return id==='panickedStamina'?e.panic:0;}},
  RenderHooks:{register(spec){hook=spec;}},
  CharacterVisuals:{forEachCharacter(_area,visit){for(const a of actors)visit(a.kind,a.root,a.entity);}},
  ActorRigCompositor:{captureRenderTransforms(nodes,_owner,undo,placement,properties){assert.equal(placement,false);assert.deepEqual(properties,['position','scale']);for(const n of nodes){const p={...n.position},s={...n.scale};undo.push(()=>{n.position.copy(p);n.scale.copy(s);});}return true;}},
};
vm.runInNewContext(src,{window,performance:{now:()=>now},Math:Object.create(Math)});
const api=window.WorldPortraitDeformation;
api.init({getCurrentArea:()=> 'farm',getPlayerTile:()=>({x:0,y:0})});
assert.equal(api.rateFor(a.entity),.25);
assert.equal(api.rateFor({...a.entity,stamina:0}),1);
assert.equal(api.rateFor(b.entity),2.5);
assert.equal(api.rateFor({}),.25);
const camera={projectionMatrix:{},matrixWorldInverse:{},updateMatrixWorld(){}};
function draw(id) {
 const ctx={scene,camera,worldScene:true,frame:{id,camera}};
 const applied=hook.before(ctx);
 assert.equal(applied,true);
 assert.equal(api.snapshot().animated,3);
 assert.equal(api.snapshot().offscreen,1);
 assert.equal(api.snapshot().distant,1);
 for(const v of [a,b,e]) {
  assert.equal(v.front.scale.x,v.back.scale.x);
  assert.equal(v.front.scale.y,v.back.scale.y);
  assert(Math.abs(v.front.position.y-.5*(v.front.scale.y-1))<1e-12,'bottom is fixed');
 }
 for(const v of [c,d,corpse,dead])assert.equal(v.front.scale.x,1);
 hook.after(ctx,applied);
 for(const v of actors){assert.equal(v.front.scale.x,1);assert.equal(v.back.scale.y,1);assert.equal(v.front.position.y,0);}
}
draw(1);now+=16;draw(2);assert.equal(api.snapshot().resourceSamples,0,'no every-frame resource reads');
draw(2);assert.equal(api.snapshot().resourceSamples,0,'repeated render pass does not resample');
now+=110;draw(3);assert.equal(api.snapshot().resourceSamples,3);
const composer={getExpression:()=> 'frown',getInterpolatedPoints:()=>[[99,99]],getOverlayOnlyPoints:()=>null,getAnimData:()=>({gridCols:4})};
const facade=api.worldTextureComposer(composer);
assert.equal(facade.getExpression(),'frown');assert.equal(facade.getInterpolatedPoints('x','y',0,0,'p'),null);
assert.deepEqual(composer.getInterpolatedPoints(),[[99,99]],'dialogue composer unchanged');
composer.getOverlayOnlyPoints=()=>[[1,2]];assert.deepEqual(facade.getInterpolatedPoints('x','y',0,0,'p'),[[1,2]]);
api.setEnabled(false);assert.equal(hook.before({scene,camera,worldScene:true,frame:{id:4,camera}}),false);
console.log('Shared world portrait breathing: resource rates, paired planes, distance/view gates, fixed lower edge, restoration and expression separation passed.');
