#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm = require('node:vm');
const geometries = []; // Tracks allocations so the test can verify original rigid-card disposal.
class Attribute{
  constructor(array,size){this.array=array;this.itemSize=size;this.count=array.length/size;}
  getX(i){return this.array[i*this.itemSize];}
  getY(i){return this.array[i*this.itemSize+1];}
}
class PlaneGeometry{
  constructor(width,height,nx=1,ny=1){
    this.parameters={width,height,widthSegments:nx,heightSegments:ny};this.userData={};
    geometries.push(this);
    const uv=[];for(let row=0;row<=ny;row++)for(let col=0;col<=nx;col++)uv.push(col/nx,1-row/ny);
    this.attributes={uv:new Attribute(new Float32Array(uv),2)};
  }
  getAttribute(key){return this.attributes[key];}
  setAttribute(key,value){this.attributes[key]=value;}
  clone(){const p=this.parameters;return new PlaneGeometry(p.width,p.height,p.widthSegments,p.heightSegments);}
  computeBoundingBox(){}
  computeBoundingSphere(){}
  dispose(){this.disposed=true;}
}
class Vector{
  constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
  clone(){return new Vector(this.x,this.y,this.z);}
  copy(other){Object.assign(this,{x:other.x,y:other.y,z:other.z});return this;}
  set(x,y,z){Object.assign(this,{x,y,z});return this;}
}
class Quaternion {
  constructor(x=0,y=0,z=0,w=1){Object.assign(this,{x,y,z,w});}
  clone(){return new Quaternion(this.x,this.y,this.z,this.w);}
  copy(q){Object.assign(this,{x:q.x,y:q.y,z:q.z,w:q.w});return this;}
  multiply(q){const a=this.clone();return this.copy(new Quaternion(a.w*q.x+a.x*q.w+a.y*q.z-a.z*q.y,a.w*q.y-a.x*q.z+a.y*q.w+a.z*q.x,a.w*q.z+a.x*q.y-a.y*q.x+a.z*q.w,a.w*q.w-a.x*q.x-a.y*q.y-a.z*q.z));}
}
function rotationFor(q){return {x:0,y:0,z:0,order:'XYZ',
  set(x,y,z,order='XYZ'){Object.assign(this,{x,y,z,order});const c1=Math.cos(x/2),c2=Math.cos(y/2),c3=Math.cos(z/2),s1=Math.sin(x/2),s2=Math.sin(y/2),s3=Math.sin(z/2);q.copy(new Quaternion(s1*c2*c3+c1*s2*s3,c1*s2*c3-s1*c2*s3,c1*c2*s3+s1*s2*c3,c1*c2*c3-s1*s2*s3));return this;},
  clone(){return {x:this.x,y:this.y,z:this.z,order:this.order};},
  copy(e){return this.set(e.x,e.y,e.z,e.order);}
};}
class Object3D{
  constructor(){this.position=new Vector();this.quaternion=new Quaternion();this.rotation=rotationFor(this.quaternion);this.scale=new Vector(1,1,1);this.userData={};this.children=[];this.visible=true;this.renderOrder=0;}
  add(child){this.children.push(child);child.parent=this;}
  remove(child){this.children=this.children.filter(other=>other!==child);child.parent=null;}
}
class Mesh extends Object3D{constructor(geometry,material){super();this.geometry=geometry;this.material=material;this.isMesh=true;}}
class SkinnedMesh extends Mesh{constructor(geometry,material){super(geometry,material);this.isSkinnedMesh=true;}bind(skeleton){this.skeleton=skeleton;}}
class Bone extends Object3D{}
class Skeleton{constructor(bones){this.bones=bones;}dispose(){this.disposed=true;}}
class Material{constructor(options){Object.assign(this,options);}dispose(){this.disposed=true;}}
class Texture {
  // Only UV transforms and resource lifetime are needed by the production builder.
  repeat = new Vector(1, 1);
  offset = new Vector();
  dispose() { this.disposed = true; }
}
class TextureLoader {
  load() { return new Texture(); }
}
const THREE={Group:Object3D,Mesh,SkinnedMesh,Bone,Skeleton,PlaneGeometry,
  Uint16BufferAttribute:Attribute,Float32BufferAttribute:Attribute,MeshBasicMaterial:Material,Texture,TextureLoader,DoubleSide:2};
const storage={getItem:()=>null,setItem(){}};
const releasedOwners = []; // Tracks disposal forwarded to the generated-texture cache.
const windowStub = {
  localStorage: storage,
  CreatureTextureCache: { releaseOwner: owner => releasedOwners.push(owner) },
};
const context = vm.createContext({ window: windowStub, localStorage: storage, console }); // Load both shipped avatar builders and the compositor together.
for (const filename of ['rig-transform-layers.js', 'png-plane-avatar.js']) {
  vm.runInContext(fs.readFileSync('docs/js/' + filename, 'utf8'), context, { filename });
}
const avatarApi = windowStub.PNGPlaneAvatar; // Public owner of avatar construction, density and shared source textures.
const meshBudget = avatarApi.meshBudget; // Drives live density changes for both cards.
const headRig={enabled:true,pivot:{x:.35,y:.5},meshResolution:48,minDeg:-30,maxDeg:30,restDeg:0,
  weightMap:{width:128,height:75,data:Array.from({length:128*75},(_,i)=>
    i%128<40&&Math.floor(i/128)<40?255:0)}}; // This paint only controls pitch; the neck-forward region controls yaw.
const animal=avatarApi.buildAnimalPlaneAvatarModel(THREE,'animal.png',
  {name:'gar-wolf',modelWidth:2.1,modelHeight:.95,headRig});
const rigidCards = geometries.slice(0, 2); // Capture the two original cards before spawning a second owner.
const herdMate = avatarApi.buildAnimalPlaneAvatarModel(THREE, 'animal.png'); // Shares source art without taking a head-rig slot.
const sharedMap = herdMate.frontPlane.material.map; // The source texture must outlive either individual avatar.
assert.equal(animal.frontPlane.material.map, sharedMap);
assert.equal(avatarApi.animalSourceTextureSnapshot().avatars, 2);
assert(animal.frontPlane.isSkinnedMesh&&animal.backPlane.isSkinnedMesh,'both faces upgraded to skinned live cards');
assert.equal(animal.headRig.yawMode, 'paper-fold', 'yaw mode is visible to the mobile diagnostics');
for (const face of [animal.frontPlane, animal.backPlane]) {
  assert.equal(face.skeleton.bones.length, 4, 'each card has separate pitch, yaw and combined transforms');
  assert.equal(face.geometry.userData.hobunjiAnimalYawFold, true, 'material response can preserve independent yaw weights');
  assert.equal(face.geometry.userData.hobunjiAnimalYawMask, 'neck-forward-card', 'head yaw is a single neck-forward paper flap');
  const weights = face.geometry.getAttribute('skinWeight').array;
  const width = face.geometry.userData.segmentsX + 1;
  const faceCol = face === animal.frontPlane ? 0 : width - 1;
  const bodyCol = face === animal.frontPlane ? width - 1 : 0;
  const faceFold = weights[faceCol * 4 + 2] + weights[faceCol * 4 + 3];
  const bodyFold = weights[bodyCol * 4 + 2] + weights[bodyCol * 4 + 3];
  const legOffset = (face.geometry.userData.segmentsY * width + faceCol) * 4;
  const legFold = weights[legOffset + 2] + weights[legOffset + 3];
  assert(Math.abs(faceFold - 1) < 1e-5, 'authored head pixels fold rigidly at the neck');
  assert(Math.abs(bodyFold) < 1e-5, 'unpainted torso pixels remain independent of yaw');
  assert(Math.abs(legFold - 1) < 1e-5, 'unpainted pixels ahead of the neck turn with the paper flap');
  for (let i = 0; i < weights.length; i += 4) {
    const yaw = weights[i + 2] + weights[i + 3];
    const head = weights[i + 1] + weights[i + 3];
    const sourceU=face===animal.frontPlane?face.geometry.getAttribute('uv').getX(i/4):1-face.geometry.getAttribute('uv').getX(i/4); // Shared forward axis on either face.
    assert(Math.abs(yaw-Math.round(yaw))<1e-6,'each neck-forward vertex turns rigidly');
    assert(Math.abs(yaw-+(sourceU<headRig.pivot.x))<1e-6,'yaw follows the neck, not painted Influence');
    if(sourceU>.8&&head<.001)assert(yaw<1e-6,'unpainted rear torso stays still');
  }
  for (let i = 0; i < weights.length; i += 4) {
    assert(Math.abs(weights[i] + weights[i + 1] + weights[i + 2] + weights[i + 3] - 1) < 1e-5,
      'four-way skin weights remain normalized');
  }
}
assert.equal(animal.frontPlane.geometry.userData.segmentsX,12);
assert.equal(animal.backPlane.geometry.userData.segmentsY,7);
assert.equal(meshBudget.portraitDensityDebug().animalFaces,2,'both head skins are registered');
const headBone=animal.headRig.frontHeadBone, material=animal.frontPlane.material, oldGeometry=animal.frontPlane.geometry;
animal.setHeadRotation(18);
const oldAngle=headBone.rotation.z;
animal.updateHeadYaw(18, 1);
assert.equal(animal.headRig.frontYawBone.rotation.y, animal.headRig.backYawBone.rotation.y,
  'both side-view cards yaw with the same handedness');
assert.equal(animal.headRig.frontCombinedBone.rotation.y, animal.headRig.frontYawBone.rotation.y,
  'combined head transform carries the independent rigid hinge yaw');
assert.equal(animal.headRig.frontCombinedBone.rotation.z, oldAngle,
  'combined transform retains painted pitch while the head turns');
assert.equal(animal.headRig.backCombinedBone.rotation.z, -oldAngle,
  'reverse-facing pitch keeps its normal handedness');
assert.equal(headBone.rotation.y, 0, 'legacy painted pitch bone never receives yaw');
const compositor=windowStub.ActorRigCompositor;
assert(compositor.getDebug().solverPublications>=12,'head channels publish real bone transforms to compositor');
const claimedBone=animal.headRig.backCombinedBone;
const session=compositor.createAbsoluteSession('head-action');
assert(session.capture(claimedBone,['quaternion']));
const beforePitch=headBone.rotation.z, beforeYaw=animal.headRig.frontYawBone.rotation.y;
animal.setHeadRotation(27); animal.updateHeadYaw(-25,1);
assert.equal(headBone.rotation.z,beforePitch,'one claimed mirrored bone blocks entire pitch channel');
assert.equal(animal.headRig.frontYawBone.rotation.y,beforeYaw,'one claimed mirrored bone blocks entire yaw channel');
assert.equal(animal.headRig.appliedYawDeg,18,'blocked yaw does not misreport applied material state');
session.release();
animal.setHeadRotation(18); animal.updateHeadYaw(18,1);
assert.equal(headBone.rotation.z,oldAngle);
const draw=[];
assert(compositor.captureRenderTransforms([headBone],'draw-head',draw,false,['quaternion']));
headBone.rotation.set(0,0,.7);
animal.setHeadRotation(-10);
assert.equal(headBone.rotation.z,.7,'native animal solver cannot overwrite a live draw pose');
while(draw.length)draw.pop()();
animal.setHeadRotation(18);
assert.equal(headBone.rotation.z,oldAngle,'native head resumes after draw cleanup');
assert.equal(compositor.getDebug().activeRenderPoses,0);
assert.equal(meshBudget.setPortraitDensityPercent(100),true);
assert.equal(animal.frontPlane.geometry.userData.segmentsX,30);
assert.equal(animal.backPlane.geometry.userData.segmentsY,18);
assert.strictEqual(animal.headRig.frontHeadBone,headBone,'existing animated head bone retained');
assert.equal(headBone.rotation.z,oldAngle,'posed head angle remains unchanged through retessellation');
assert.equal(animal.headRig.frontCombinedBone.rotation.z, oldAngle, 'pitch part of folding yaw survives retessellation');
assert.equal(animal.headRig.frontCombinedBone.rotation.y, animal.headRig.frontYawBone.rotation.y, 'yaw survives retessellation');
assert.strictEqual(animal.frontPlane.material,material,'genotype material and map are retained');
assert(oldGeometry.disposed,'old GPU buffer freed after replacement');
meshBudget.setPortraitWireframeEnabled(true);
assert.notEqual(animal.frontPlane.material, material);
animal.frontPlane.material.map = 'new-grown-frame'; // Frame writers still target the active material during diagnostics.
assert.equal(animal.frontPlane.material.map, null, 'wireframe draws the whole geometry with no sampled sprite');
assert.equal(meshBudget.originalPortraitMaterial(animal.frontPlane).map, 'new-grown-frame');
meshBudget.setPortraitWireframeEnabled(false);
assert.equal(animal.frontPlane.material.map, 'new-grown-frame', 'turning wireframe off reveals the latest bound sprite');

animal.dispose();
animal.dispose();
assert.deepEqual(releasedOwners, [animal], 'the original cleanup runs once even if the rig is disposed twice');
assert(!sharedMap.disposed, 'the herd mate still owns the shared texture');
assert.equal(avatarApi.animalSourceTextureSnapshot().avatars, 1);
assert.equal(meshBudget.portraitDensityDebug().animalFaces,0,'both weak registrations removed');
assert(animal.frontPlane.geometry.disposed&&animal.backPlane.geometry.disposed,'current weighted GPU buffers released');
assert(rigidCards.every(geometry => geometry.disposed), 'original rigid-card source buffers are also released');
assert([animal.frontPlane, animal.backPlane].every(face => face.skeleton.disposed), 'both head skeletons are released');
herdMate.dispose();
assert(sharedMap.disposed, 'the source texture is freed with its last owner');
assert.equal(avatarApi.animalSourceTextureSnapshot().sourcePairs, 0);
console.log('OK: full authored animal head-rig lifecycle across live density changes, skeleton/material preservation, and disposal');
