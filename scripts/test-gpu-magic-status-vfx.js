'use strict';
// Compile the actual shipped Three.js r187 node material and test the same batch
// used by the game and particle editor. No browser/GPU device is needed for WGSL generation.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const context={console,navigator:{},self:{}};context.window=context;vm.createContext(context);
function load(path){vm.runInContext(fs.readFileSync(path,'utf8'),context,{filename:path});}
load('docs/vendor/three/three.webgpu.global.min.js');
load('docs/js/gpu-magic-status-vfx.js');
const T=context.THREE,G=context.GpuMagicStatusVfx;
// Authored eye UVs are independent of renderer/backend and follow live skinned source pixels.
load('docs/js/particle-anatomy.js');
const eyePoints=context.HobunjiPortraitEyePoints;
for(const gender of ['male','female']){
  for(const species of ['nuhongan','longoran'])assert.equal(eyePoints.get(species,gender),eyePoints.get('tletingan',gender));
  assert.equal(eyePoints.get('mammakhbuur',gender),eyePoints.get('mashtzarr',gender));
  assert.ok(eyePoints.get('rakakoan',gender).right);
  assert.equal(eyePoints.get("Rakako'an",gender).left,undefined);
}
context.SCRATCHBONES_CONFIG={game:{appearanceEditor:{species:{derived:{parentSpecies:'rakakoan'},loop:{parentSpecies:'loop'}}}}};
assert.equal(eyePoints.get('derived','male').left,undefined);
assert.equal(eyePoints.get('loop','male'),null);
context.PNGPlaneAvatar={resolveSkinnedPixelWorldPosition(_avatar,p,out){return out.set(p.x,p.y,0);}};
const eyeRoot=new T.Group();
eyeRoot.userData={speciesId:'rakakoan',gender:'female',sourceCanvas:{width:1000,height:500},neckRig:{headCentroidPx:{x:100,y:100},headBoundsPx:{left:50,right:150,top:50,bottom:150}}};
const eyeAnatomy=context.ParticleAnatomy.create(eyeRoot);
const eyePosition=new T.Vector3();
assert.equal(eyeAnatomy.hasAnchor('leftEye'),false);
assert.equal(eyeAnatomy.resolve('leftEye',eyePosition),null);
assert.ok(eyeAnatomy.resolve('rightEye',eyePosition));
assert.equal(eyePosition.x,.49548972128682617*1000);
assert.equal(eyePosition.y,.48440664230335234*500);
const rightEye=eyePosition.clone();
assert.ok(eyeAnatomy.resolve('eyes',eyePosition));
assert.ok(eyePosition.equals(rightEye));
assert.equal(G.profiles.entrancedHealth.anchors.join(','),'leftEye,rightEye');
const scene=new T.Scene(),camera=new T.PerspectiveCamera(50,1,.1,100);camera.position.z=5;
const ortho=new T.OrthographicCamera(-2,2,2,-2,.1,100);ortho.position.z=5;
const anatomy={resolve(id,out){return out.set(id.startsWith('left')?-.3:id.startsWith('right')?.3:0,id.endsWith('Foot')?-.5:id==='head'||id==='eyes'?.7:0,0);}};
const registry=JSON.parse(fs.readFileSync('docs/config/particle-effects/affliction-library.json','utf8')).entries;
for(const e of registry.filter(e=>e.category==='enhanced'))assert.ok(G.has(e.id),e.id+' needs a GPU cue');
for(const id of G.ids){assert.ok(registry.some(e=>e.id===id),id+' must correspond to real status');assert.ok(G.profiles[id].anchors.length>0);}
assert.ok(!G.has('bleedingHealth')&&!G.has('woundedStamina')&&!G.has('blackStamina'));
for(const nodeMaterials of [false,true]){
 context.HobunjiRenderer={nodeMaterials};
 const batch=G.createBatch(scene,4);const mesh=scene.children[0];
 assert.ok(mesh.isInstancedMesh&&mesh.material.depthTest&&!mesh.material.depthWrite);
 batch.begin(camera,1);batch.add('frostbittenStamina',anatomy);batch.end();
 assert.equal(mesh.count,4);assert.equal(batch.debugSnapshot().uploadBytes,368);
 const colorVersion=mesh.geometry.getAttribute('magicTint').version,styleVersion=mesh.geometry.getAttribute('magicStyle').version;
 batch.begin(camera,2);batch.add('frostbittenStamina',anatomy);batch.add('guardianHealth',anatomy);batch.end();
 assert.equal(batch.debugSnapshot().dropped,1);assert.equal(batch.debugSnapshot().uploadBytes,256);
 assert.equal(mesh.geometry.getAttribute('magicTint').version,colorVersion);
 assert.equal(mesh.geometry.getAttribute('magicStyle').version,styleVersion);
 const pos=new T.Matrix4();mesh.getMatrixAt(0,pos);assert.ok(pos.elements[12]<0&&pos.elements[14]>0);
 if(nodeMaterials){
   assert.ok(mesh.material.isNodeMaterial);
   const canvas={width:64,height:64,style:{},addEventListener(){},removeEventListener(){},getContext(){return null;}};
   const renderer=new T.WebGPURenderer({canvas});renderer._bindings={getSharedBindGroup:group=>group};
   for(const c of [camera,ortho]){
     const builder=new T.WGSLNodeBuilder(mesh,renderer);builder.camera=c;builder.scene=scene;builder.build();
     assert.match(builder.vertexShader,/@vertex/);assert.match(builder.vertexShader,/magicTint/);assert.match(builder.vertexShader,/magicStyle/);assert.match(builder.fragmentShader,/@fragment/);
   }
 }else assert.ok(mesh.material.isShaderMaterial);
 batch.begin(camera,3);batch.add('guardianHealth',{resolve(){return null;}});batch.end();assert.equal(mesh.visible,false);
 batch.dispose();batch.dispose();assert.equal(scene.children.length,0);
}
// Real status owner with real mesh and a synthetic rig/clock. Existing legacy
// recipe tests separately cover blood/puffs and their reserved budgets.
let tick,enabled=false,clock=0;
const root=new T.Group(),player={health:100,afflictions:{hypedStamina:10},root};scene.add(root);
context.HobunjiRenderer={nodeMaterials:false};
context.RuntimeFrameScheduler={register(_id,fn){tick=fn;},setEnabled(_id,v){enabled=v;}};
context.Combat={deps:{player,getPlayerMesh:()=>root}};
context.WorldRenderPipeline={getActiveScene:()=>scene,camera};
context.ParticleAnatomy={create:()=>anatomy};
context.performance={now:()=>clock};
load('docs/js/status-vfx.js');
const S=context.StatusVfx;const advance=ms=>{clock+=ms;tick({deltaMs:ms});};
S.initialize(player);assert.equal(enabled,true);advance(125);
assert.equal(S.debugSnapshot().gpuMagic.anchors,2);
S.changed(player,'falseBearing',1);advance(16);assert.equal(S.debugSnapshot().gpuMagic.anchors,3);
S.changed(player,'hypedStamina',0);advance(16);assert.equal(S.debugSnapshot().gpuMagic.anchors,1);
root.visible=false;advance(125);assert.equal(S.debugSnapshot().gpuMagic.anchors,0);
root.visible=true;advance(125);assert.equal(S.debugSnapshot().gpuMagic.anchors,1);
S.changed(player,'falseBearing',0);assert.equal(enabled,false);assert.equal(S.debugSnapshot().gpuMagic,null);
assert.equal(scene.children.length,1); // No leaked batch; only original actor root remains.
console.log('GPU magic: full enhanced catalogue, real WGSL/GLSL material construction, instance bounds, stable uploads, missing anchors, visibility and status cleanup passed.');
