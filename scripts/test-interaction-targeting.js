'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const window = {};
const source = fs.readFileSync('docs/js/interaction-targeting.js','utf8');
class Vec {
  constructor(x=0,y=0,z=0){this.set(x,y,z);}
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  clone(){return new Vec(this.x,this.y,this.z);}
  addScaledVector(v,t){return this.set(this.x+v.x*t,this.y+v.y*t,this.z+v.z*t);}
  lerp(v,t){return this.set(this.x+(v.x-this.x)*t,this.y+(v.y-this.y)*t,this.z+(v.z-this.z)*t);}
}
class Raycaster {
  constructor(origin=new Vec(),direction=new Vec()){this.ray={origin,direction};}
}
const THREE={Vector3:Vec,Raycaster};
new Function('window','THREE',source)(window,THREE);
const targeting=window.InteractionTargeting;
const matrix=()=>({elements:Array.from({length:16},(_,i)=>i%5===0?1:0)});
const camera={matrixWorld:matrix(),projectionMatrixInverse:matrix(),updateMatrixWorld(){}};
const ndc={x:0,y:0}; let unprojects=0;
const caster={ray:{origin:new Vec(),direction:new Vec()},setFromCamera(coords,cam){
  unprojects++;this.ray.origin.set(cam.matrixWorld.elements[12],0,0);
  this.ray.direction.set(coords.x,coords.y,1);
}};
const first=targeting.sampleCameraRay(camera,ndc,caster);
assert.equal(targeting.sampleCameraRay(camera,ndc,caster),first,'identical camera and cursor reuse immutable ray');
assert.equal(unprojects,1);
caster.ray.direction.set(5,5,5);
assert.equal(first.direction.z,1,'other raycaster users cannot mutate the interaction sample');
assert.equal(Object.isFrozen(first.direction),true);
ndc.x=.2; const second=targeting.sampleCameraRay(camera,ndc,caster);
assert.notEqual(second,first,'cursor changes invalidate even within the same frame');
camera.matrixWorld.elements[12]=2;
assert.equal(targeting.sampleCameraRay(camera,ndc,caster).origin.x,2,'camera movement invalidates');
camera.projectionMatrixInverse.elements[0]=2;
targeting.sampleCameraRay(camera,ndc,caster);
assert.equal(unprojects,4,'projection changes also invalidate');
assert.equal(targeting.sampleCameraRay(camera,{x:NaN,y:0},caster),null,'invalid coordinates fail closed');
assert.equal(targeting.raycasterFor({origin:new Vec(),direction:new Vec()}),null,'degenerate ray fails closed');
const meshCaster=targeting.raycasterFor({origin:new Vec(),direction:new Vec(0,0,4)},24);
assert.equal(meshCaster.ray.direction.z,1,'shared mesh rays normalize once');
assert.equal(targeting.raycasterFor({origin:new Vec(1,0,0),direction:new Vec(0,0,2)},12,meshCaster),meshCaster,'mesh raycaster is reused');
assert.equal(meshCaster.far,12);
const far={id:'far'},near={id:'near'},transparent={id:'transparent'};
const meshResult=targeting.nearestMeshHit([far,transparent,near],c=>[{distance:c===near?2:c===transparent?1:5,point:new Vec(),opaque:c!==transparent}],hit=>hit.opaque);
assert.equal(meshResult.candidate,near,'nearest actual eligible hit wins, transparent pixels do not');
const visibilityOrder=[];
const visibleMesh=targeting.nearestMeshHit([far,near,transparent],c=>[{distance:c===near?2:c===transparent?1:5,point:new Vec()}],
  (_hit,c)=>c!==transparent,(_hit,c)=>{visibilityOrder.push(c.id);return c!==near;});
assert.equal(visibleMesh.candidate,far,'a blocked near mesh does not hide a different visible mesh');
assert.deepEqual(visibilityOrder,['near','far'],'expensive mesh visibility checks are nearest-first');
const ranged=fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
const slice=(name,next)=>ranged.slice(ranged.indexOf('  function '+name+'('),ranged.indexOf('  function '+next+'('));
const raw={origin:new Vec(),direction:new Vec(0,0,1)};
const boxBackend=new Function('interactionAimRay','AIM_EPSILON',
  slice('segmentHitboxInterval','actorDebugHitbox')+slice('focusBoxCandidates','focusedHostile')+'return focusBoxCandidates;')(()=>raw,1e-6);
const candidate=(id,z)=>({id,box:{min:new Vec(-.5,-.5,z),max:new Vec(.5,.5,z+.5)}});
const blocked=candidate('blocked',2),visible=candidate('visible',4),distant=candidate('distant',7);
let tested=[];let activeRay=raw;let hostile=null;
targeting.configureGeometry({getRay:()=>activeRay,focusBoxes:boxBackend,focusedHostile:()=>hostile,sightClear:(hit,owner)=>{tested.push(owner.id);return owner!==blocked;}});
const resolved=targeting.focusCandidates([distant,visible,blocked],24,{sightOwner:c=>c});
assert.equal(resolved.candidate,visible,'occluded nearest box yields to the next valid target');
assert.deepEqual(tested,['blocked','visible'],'sight checks run nearest-first, not on every candidate');
assert.equal(targeting.focusCandidates([distant,visible],24).candidate,visible,'unfiltered queries preserve nearest order');
hostile={distanceWorld:1};assert.equal(targeting.hostilePrecedes(resolved),true);
hostile={distanceWorld:8};assert.equal(targeting.hostilePrecedes(resolved),false);
activeRay=null;assert.equal(targeting.getRay(),null,'modal-disabled interaction ray is not replaced with a projectile ray');
const stats=targeting.snapshot();
assert.equal(stats.cameraSamples,4);assert.equal(stats.cameraCacheHits,1);assert.equal(stats.sightQueries,2);
assert.equal(stats.geometryReady,true);
console.log('Shared interaction target authority: camera cache, mesh ordering, visibility, and hostile precedence passed.');
