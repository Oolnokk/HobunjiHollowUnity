// Compare the optimized sampler with independent GPU-equivalent skinning using the shipped Three.js.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = { console, navigator: {}, performance, WeakRef };
context.window = context; context.self = context;
vm.createContext(context);
for (const file of ['docs/vendor/three/three.global.min.js', 'docs/js/shoulder-pet-attachment-runtime.js']) {
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
}
const T = context.THREE;
const root = new T.Group(), portrait = new T.Group(), parent = new T.Bone(), left = new T.Bone(), right = new T.Bone(); // Two contributing bones sharing a deep hierarchy.
root.add(portrait); portrait.add(parent); parent.add(left, right);
const geo = new T.BufferGeometry(); // A single authored grid cell; both triangles have mixed bone weights.
const coords = [0,0, 1,0, 0,1, 1,0, 1,1, 0,1];
geo.setAttribute('position', new T.Float32BufferAttribute(coords.flatMap((v,i) => i%2 ? [] : [v,coords[i+1],0]),3));
geo.setAttribute('uv',new T.Float32BufferAttribute(coords.map((v,i)=>i%2?1-v:v),2));
geo.setAttribute('skinIndex',new T.Uint16BufferAttribute(Array.from({length:6},()=>[0,1,0,0]).flat(),4));
geo.setAttribute('skinWeight',new T.Float32BufferAttribute(Array.from({length:6},()=>[.25,.75,0,0]).flat(),4));
Object.assign(geo.userData,{portraitGridRows:[0,1],segmentsX:1,segmentsY:1});
const mesh = new T.SkinnedMesh(geo); // Same skin attributes and inverse binds as the runtime.
portrait.add(mesh);
root.updateMatrixWorld(true);
mesh.bind(new T.Skeleton([left,right]));
portrait.userData.neckRig={skinnedPlane:mesh}; portrait.userData.sourceCanvas={width:100,height:100};
context.PNGPlaneAvatar={resolveSkinnedPortraitRoot:()=>portrait,getPortraitsFlipped:()=>false};

const original = T.Object3D.prototype.updateWorldMatrix; // Count exact world-update operations without replacing the algorithm.
const counts = new Map();
T.Object3D.prototype.updateWorldMatrix = function(...args){counts.set(this,(counts.get(this)||0)+1);return original.apply(this,args);};
const sample=context.ShoulderPetAttachmentRuntime.createPerchSampler(T);
const output=new T.Vector3(), pixel={x:25,y:25};
function reference() {
  // Barycentric weighted world-space result, evaluated separately per bone.
  const result=new T.Vector3();
  for (const [i,weight] of [[0,.25],[1,.75]]) {
    const bone=mesh.skeleton.bones[i];
    bone.updateWorldMatrix(true,false);
    result.addScaledVector(new T.Vector3(.25,.25,0).applyMatrix4(mesh.bindMatrix).applyMatrix4(mesh.skeleton.boneInverses[i]).applyMatrix4(bone.matrixWorld),weight);
  }
  if(mesh.bindMode==='detached'){mesh.updateWorldMatrix(true,false);result.applyMatrix4(mesh.bindMatrixInverse).applyMatrix4(mesh.matrixWorld);}
  return result;
}
function compare(label,shared=true){
  const expected=reference(); counts.clear();
  assert(sample(root,pixel,output),label);
  assert(output.distanceTo(expected)<1e-9,label+' retains exact current skin position');
  if(shared)for(const node of [root,portrait,parent])assert.equal(counts.get(node),1,label+' refreshes shared ancestors exactly once');
}
compare('rest');
root.position.set(2,-1,4); parent.rotation.z=.23; left.position.set(1,2,3); right.rotation.y=-.4;
compare('live animation');
root.scale.set(-1,2,.7); right.position.z=5; compare('reflected non-uniform scale');
parent.remove(right); portrait.add(right); right.position.x=4; compare('reparented bone');
right.matrixAutoUpdate=false; right.matrix.makeTranslation(8,2,1); compare('manual local matrix');
right.updateWorldMatrix=function(...args){return T.Object3D.prototype.updateWorldMatrix.apply(this,args);};
compare('custom matrix updater',false);
assert.equal(counts.get(root),2,'custom update falls back to the original recursive walk');
delete right.updateWorldMatrix;
mesh.bindMode='detached';mesh.position.set(10,5,1);compare('detached skin',false);

// A hand-placed XYZ socket (no portrait pixel) sits on its authored point at rest and then rides the skin.
{
  const owner=new T.Group(), art=new T.Group(), boneA=new T.Bone();
  owner.add(art); art.add(boneA);
  const plane=geo.clone(); Object.assign(plane.userData,geo.userData);
  plane.setAttribute('position',new T.Float32BufferAttribute(coords.flatMap((v,i)=>i%2?[]:[v-.5,.5-coords[i+1],0]),3)); // Centered 1x1 portrait.
  plane.setAttribute('skinIndex',new T.Uint16BufferAttribute(Array.from({length:6},()=>[0,0,0,0]).flat(),4));
  plane.setAttribute('skinWeight',new T.Float32BufferAttribute(Array.from({length:6},()=>[1,0,0,0]).flat(),4));
  const skin=new T.SkinnedMesh(plane); art.add(skin); skin.position.z=.02;
  owner.position.set(3,1,-2); owner.rotation.y=.7; owner.updateMatrixWorld(true);
  skin.bind(new T.Skeleton([boneA]));
  art.userData.neckRig={skinnedPlane:skin}; art.userData.sourceCanvas={width:100,height:100};
  context.PNGPlaneAvatar={resolveSkinnedPortraitRoot:()=>art,getPortraitsFlipped:()=>true}; // Literal XYZ must ignore the mirror.
  const literal=context.ShoulderPetAttachmentRuntime.createPerchSampler(T), out=new T.Vector3();
  for(const local of [{x:.2,y:.1,z:.05},{x:.9,y:.8,z:-.01}]){ // Second socket lies outside the portrait grid.
    const authored=owner.localToWorld(new T.Vector3(local.x,local.y,local.z));
    assert(literal(owner,null,out,local),'literal socket resolves against the skin');
    assert(out.distanceTo(authored)<1e-6,'literal socket keeps its authored point at rest');
    boneA.position.y+=.25; owner.updateMatrixWorld(true);
    literal(owner,null,out,local);
    assert(Math.abs(out.y-authored.y-.25)<1e-6,'literal socket follows the deforming skin');
    boneA.position.y-=.25; owner.updateMatrixWorld(true);
  }
}
console.log('shoulder skin sampler: live pose parity, shared ancestors, manual matrices and compatibility fallback passed');
