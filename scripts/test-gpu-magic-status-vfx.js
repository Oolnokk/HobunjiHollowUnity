'use strict';
// Compile the actual shipped Three.js r187 node material and test the same batch
// used by the game and particle editor. No browser/GPU device is needed for WGSL generation.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const context={console,navigator:{},self:{}};context.window=context;vm.createContext(context);
function load(path){vm.runInContext(fs.readFileSync(path,'utf8'),context,{filename:path});}
load('docs/vendor/three/three.webgpu.global.min.js');
load('docs/config/gpu-aura-layout.js');
load('docs/js/ice-stalagmite-coverage.js');
load('docs/js/gpu-magic-status-vfx.js');
const T=context.THREE,G=context.GpuMagicStatusVfx;
// Use the real eye store and anatomy resolver for both authored and inherited portraits.
load('docs/config/portrait-eye-points.js');
load('docs/js/particle-anatomy.js');
const eyes=context.HobunjiPortraitEyePoints;
for(const gender of ['male','female']){
 for(const [child,parent] of [['nuhongan','tletingan'],['longoran','tletingan'],['mammakhbuur','mashtzarr'],['harlyao','engh-sho'],['porakaneki','kenkari']])assert.equal(JSON.stringify(eyes.get(child,gender)),JSON.stringify(eyes.get(parent,gender)));
 assert.ok(eyes.get("Rakako'an",gender).right);
 assert.equal(eyes.get("Rakako'an",gender).left,undefined);
}
context.PNGPlaneAvatar={resolveSkinnedPixelWorldPosition(_avatar,p,out){return out.set(p.x,p.y,0);}};
const eyeActor=new T.Group(),eyeCanvas={width:1000,height:500};
eyeActor.userData={speciesId:'rakakoan',gender:'female',sourceCanvas:eyeCanvas,neckRig:{headCentroidPx:{x:100,y:100},headBoundsPx:{left:50,right:150,top:50,bottom:150}}};
const eyeAnatomy=context.ParticleAnatomy.create(eyeActor),eyePosition=new T.Vector3();
assert.equal(eyeAnatomy.hasAnchor('leftEye'),false);
assert.equal(eyeAnatomy.resolve('leftEye',eyePosition),null);
assert.ok(eyeAnatomy.resolve('rightEye',eyePosition));
assert.equal(eyePosition.x,.49548972128682617*1000);
assert.equal(eyePosition.y,.48440664230335234*500);
assert.ok(eyes.set('rakakoan','female',{left:{u:.9,v:.9},right:{u:.4,v:.5}}));
assert.equal(eyeAnatomy.resolve('leftEye',eyePosition),null);
assert.ok(eyeAnatomy.resolve('eyes',eyePosition));
assert.equal(eyePosition.x,400);
eyes.clear('rakakoan','female');
assert.ok(eyeAnatomy.resolve('rightEye',eyePosition));
assert.equal(eyePosition.x,.49548972128682617*1000);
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
 const batch=G.createBatch(scene,2);const mesh=scene.children[0];
 assert.ok(mesh.isInstancedMesh&&mesh.material.depthTest&&!mesh.material.depthWrite);
 batch.begin(camera,1);batch.add('currentStamina',anatomy);batch.end();
 assert.equal(mesh.count,2);assert.equal(batch.debugSnapshot().uploadBytes,184+(nodeMaterials?2*88:0));
 const colorVersion=mesh.geometry.getAttribute('magicTint').version,styleVersion=mesh.geometry.getAttribute('magicStyle').version;
 batch.begin(camera,2);batch.add('currentStamina',anatomy);batch.add('guardianHealth',anatomy);batch.end();
 assert.equal(batch.debugSnapshot().dropped,1);assert.equal(batch.debugSnapshot().uploadBytes,128+(nodeMaterials?2*88:0));
 assert.equal(mesh.geometry.getAttribute('magicTint').version,colorVersion);
 assert.equal(mesh.geometry.getAttribute('magicStyle').version,styleVersion);
 const pos=new T.Matrix4();mesh.getMatrixAt(0,pos);assert.ok(pos.elements[12]<0&&pos.elements[14]>0);
 if(nodeMaterials){
   assert.ok(mesh.material.isNodeMaterial);
   const canvas={width:64,height:64,style:{},addEventListener(){},removeEventListener(){},getContext(){return null;}};
   const renderer=new T.WebGPURenderer({canvas});renderer._bindings={getSharedBindGroup:group=>group};renderer.hasFeature=()=>false;
   for(const c of [camera,ortho]){
     const builder=new T.WGSLNodeBuilder(mesh,renderer);builder.camera=c;builder.scene=scene;builder.build();
     assert.match(builder.vertexShader,/@vertex/);assert.match(builder.vertexShader,/magicTint/);assert.match(builder.vertexShader,/magicStyle/);assert.match(builder.fragmentShader,/@fragment/);
   }
 }else assert.ok(mesh.material.isShaderMaterial);
 batch.begin(camera,3);batch.add('guardianHealth',{resolve(){return null;}});batch.end();assert.equal(mesh.visible,false);
 batch.dispose();batch.dispose();assert.equal(scene.children.length,0);
}
// Exercise the three new planar batches, exact direction and canonical mini-fire cap.
const source={type:'fire',size:.19,rate:38,lifetime:.72,radius:.13,speed:.7,spread:.3,gravity:-.05,colorA:'#ffd45a',colorB:'#ff3d12'};
let fires=0,retired=0;
context.AuthoredFurniture={peek:()=>({particleEmitters:[source]}),createEmitterVisual(anchor,emitter,max){assert.equal(max,8);assert.equal(emitter.colorA,source.colorA);assert.ok(emitter.size<source.size&&emitter.rate<source.rate);fires++;return {update(){},dispose(){retired++;}};}};
context.HobunjiRenderer={nodeMaterials:true};
const planar=G.createBatch(scene,32);planar.begin(camera,1);
planar.add('windblownStamina',anatomy,0,{x:1,y:0});
planar.add('moralizedStamina',anatomy);planar.add('pactHealth',anatomy);
for(let i=0;i<6;i++)planar.add('furiousStamina',anatomy);
for(let i=0;i<4;i++)planar.add(i%2?'kindlingHealth':'burningHealth',anatomy);
planar.end();const stats=planar.debugSnapshot();
assert.equal(stats.warpAnchors,2);assert.equal(stats.pebbleAnchors,12);assert.equal(stats.canonicalFireAnchors,8);assert.equal(fires,8);
const main=scene.children.find(x=>x.name==='gpu_magic_status_batch'),warp=scene.children.find(x=>x.name==='gpu_magic_warp_batch'),rocks=scene.children.find(x=>x.name==='gpu_magic_pebbles_batch');
assert.ok(warp&&rocks&&rocks.geometry.getAttribute('pebbleIndex').count>0);
assert.equal(stats.pebblesPerAura,36);assert.equal(stats.pebbles,432);
assert.equal(Math.max(...rocks.geometry.getAttribute('pebbleIndex').array),35);
assert.equal(rocks.geometry.getAttribute('uv').count,rocks.geometry.getAttribute('position').count);
const a=new T.Matrix4(),b=new T.Matrix4();main.getMatrixAt(0,a);
const renderer=new T.WebGPURenderer({canvas:{width:64,height:64,style:{},addEventListener(){},removeEventListener(){},getContext(){return null;}}});renderer._bindings={getSharedBindGroup:g=>g};renderer.hasFeature=()=>false;
for(const object of [main,warp,rocks]){const builder=new T.WGSLNodeBuilder(object,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.fragmentShader,/@fragment/);}
planar.begin(camera,2);planar.add('windblownStamina',anatomy,0,{x:-1,y:0});planar.end();main.getMatrixAt(0,b);assert.ok(a.elements[0]*b.elements[0]<0,'reversing imposed wind reverses streak direction');assert.equal(planar.debugSnapshot().canonicalFireAnchors,0);assert.equal(retired,8);
planar.dispose();assert.equal(scene.children.length,0);
delete context.AuthoredFurniture;
// Pure refraction contributes no tinted instances, but counts against the
// same admission cap and is lifted above the anatomical head.
context.HobunjiRenderer={nodeMaterials:true};
const halo=G.createBatch(scene,1);halo.begin(camera,1);halo.add('dementedStamina',anatomy);halo.add('guardianHealth',anatomy);halo.end();
const h=halo.debugSnapshot();assert.equal(h.anchors,1);assert.equal(h.lightAnchors,1);assert.equal(h.pureHalos,1);assert.equal(h.warpAnchors,0);assert.equal(h.dropped,1);
const haloMesh=scene.children.find(o=>o.name==='gpu_magic_status_batch'),haloMatrix=new T.Matrix4();haloMesh.getMatrixAt(0,haloMatrix);
assert.ok(haloMatrix.elements[13]>.7,'pure halo sits above the head');
assert.equal(scene.children.find(o=>o.name==='gpu_magic_status_batch').visible,true);
const hb=new T.WGSLNodeBuilder(haloMesh,renderer);hb.camera=camera;hb.scene=scene;hb.build();assert.match(hb.fragmentShader,/@fragment/);
const haloKey=G.layoutKey('dementedStamina','head');context.HobunjiGpuAuraLayout.set(haloKey,{scale:[2,1,1],offset:[.1,.2,0]});halo.begin(camera,2);halo.add('dementedStamina',anatomy);halo.end();haloMesh.getMatrixAt(0,haloMatrix);assert.ok(Math.abs(haloMatrix.elements[12]-.1)<.01);assert.ok(haloMatrix.elements[13]>.9);assert.ok(haloMatrix.elements[0]>2);context.HobunjiGpuAuraLayout.reset(haloKey);
halo.dispose();assert.equal(scene.children.length,0);
context.HobunjiRenderer={nodeMaterials:false};
const noWarp=G.createBatch(scene,1);noWarp.begin(camera,1);noWarp.add('dementedStamina',anatomy);noWarp.end();assert.equal(noWarp.debugSnapshot().anchors,1);noWarp.dispose();
// Live GLB geometry, not a replacement sphere: preserve pose, mirror, ownership and cleanup.
const limbRoot=new T.Group(),limbGeo=new T.BoxGeometry(.18,.25,.13),sourceMesh=new T.Mesh(limbGeo,new T.MeshBasicMaterial());limbRoot.add(sourceMesh);scene.add(limbRoot);
limbRoot.position.set(.3,.4,0);limbRoot.rotation.z=.4;limbRoot.scale.x=-1;
const limbAnatomy={...anatomy,surfaceNode:id=>id==='leftHand'?limbRoot:null};
context.HobunjiRenderer={nodeMaterials:true};
const limbBatch=G.createBatch(scene,8);limbBatch.begin(camera,1);limbBatch.add('frostbittenStamina',limbAnatomy,0,null,0,null,'hands');limbBatch.end();
assert.equal(limbBatch.debugSnapshot().limbAnchors,1);assert.equal(limbBatch.debugSnapshot().limbDraws,1);assert.equal(limbBatch.debugSnapshot().limbWarpDraws,1);
const surface=scene.children.find(o=>o.name==='gpu_magic_limb_light_tsl'),surfaceWarp=scene.children.find(o=>o.name==='gpu_magic_limb_refraction_tsl');
assert.equal(surface.geometry,limbGeo);assert.equal(surfaceWarp.geometry,limbGeo);assert.ok(surface.matrix.determinant()<0);assert.ok(surface.matrix.elements[12]>.2);
for(const object of [surface,surfaceWarp]){const builder=new T.WGSLNodeBuilder(object,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.fragmentShader,/@fragment/);}
limbRoot.position.x=.8;limbBatch.begin(camera,2);limbBatch.add('frostbittenStamina',limbAnatomy,0,null,0,null,'hands');limbBatch.end();assert.ok(surface.matrix.elements[12]>.7);
limbBatch.begin(camera,2.5);limbBatch.add('furiousStamina',limbAnatomy);limbBatch.end();
const shapedRocks=scene.children.find(o=>o.name==='gpu_magic_pebbles_batch'),rockFrame=new T.Matrix4();shapedRocks.getMatrixAt(0,rockFrame);assert.ok(rockFrame.determinant()>0);assert.ok(Math.abs(rockFrame.elements[12]-.8)<.01);assert.ok(rockFrame.elements[0]<.54&&Math.abs(rockFrame.elements[0])>.1);assert.equal(limbBatch.debugSnapshot().pebbles,72);
limbBatch.begin(camera,2.8);limbBatch.add('frostbittenStamina',limbAnatomy,0,{x:1,y:0},1,null,'hands');limbBatch.add('furiousStamina',limbAnatomy,0,{x:1,y:0},2);limbBatch.add('mirroredHealth',limbAnatomy,0,{x:1,y:0},0);limbBatch.end();
assert.equal(limbBatch.debugSnapshot().limbAnchors,1);assert.equal(limbBatch.debugSnapshot().limbDraws,1);assert.equal(limbBatch.debugSnapshot().stackedLimbs,1);
const blend=surface.material.uniforms;assert.equal(blend.plumes.value.y,1);assert.equal(blend.trails.value.z,1);assert.equal(blend.blobs.value.x,1);assert.equal(blend.stack.value.y,1);assert.equal(blend.stack.value.z,1);assert.equal(blend.stack.value.w,1);assert.equal(surfaceWarp.material.uniforms.trails.value.z,1);assert.notEqual(blend.motion0.value.y,blend.motion1.value.y);assert.notEqual(blend.motion1.value.y,blend.motion2.value.y);
limbBatch.begin(camera,2.85);limbBatch.add('windblownStamina',{...limbAnatomy,surfaceNode:id=>id==='leftFoot'?limbRoot:null},0,{x:0,y:1},0);limbBatch.add('furiousStamina',limbAnatomy,0,{x:1,y:0},1);limbBatch.end();assert.equal(limbBatch.debugSnapshot().limbAnchors,1,'wind lines do not claim a limb surface');assert.equal(limbBatch.debugSnapshot().limbWarpDraws,0);
limbBatch.begin(camera,2.9);limbBatch.add('mirroredHealth',limbAnatomy);limbBatch.end();assert.equal(surface.material.uniforms.plumes.value.y,0);assert.equal(surface.material.uniforms.trails.value.z,0);
const layout=context.HobunjiGpuAuraLayout,key=G.layoutKey('frostbittenStamina','leftHand');
assert.equal(key,G.layoutKey('furiousStamina','leftHand'));
assert.ok(layout.set(key,{scale:[1.5,2,1],offset:[.12,.20,0]}));
limbBatch.begin(camera,2.95);limbBatch.add('furiousStamina',limbAnatomy);limbBatch.add('frostbittenStamina',limbAnatomy,0,null,0,null,'hands');limbBatch.end();
assert.ok(Math.abs(surface.matrix.elements[12]-.92)<.01);assert.ok(Math.abs(surface.matrix.elements[13]-.60)<.01);assert.ok(Math.abs(surface.matrix.elements[0])>1.5);
assert.equal(surfaceWarp.matrix.elements[12],surface.matrix.elements[12]);shapedRocks.getMatrixAt(0,rockFrame);assert.ok(Math.abs(rockFrame.elements[12]-.92)<.01);
layout.reset(key);
limbRoot.visible=false;limbBatch.begin(camera,3);limbBatch.add('frostbittenStamina',limbAnatomy,0,null,0,null,'hands');limbBatch.end();assert.equal(limbBatch.debugSnapshot().limbAnchors,0);assert.equal(surface.visible,false);
limbBatch.dispose();assert.equal(sourceMesh.geometry,limbGeo);scene.remove(limbRoot);limbGeo.dispose();sourceMesh.material.dispose();assert.equal(scene.children.length,0);
// Detached bubbles/drops inherit the parent surface material per instance.
const daughterRoot=new T.Group(),daughterSource=new T.Mesh(new T.BoxGeometry(.18,.25,.32),new T.MeshBasicMaterial());daughterRoot.add(daughterSource);scene.add(daughterRoot);
const daughterAnatomy={resolve(id,out){return id==='leftHand'?out.set(-.3,0,0):null;},surfaceNode:id=>id==='leftHand'?daughterRoot:null};
for(const nodeMaterials of [false,true]){
 context.HobunjiRenderer={nodeMaterials};
 const daughters=G.createBatch(scene,16),clock=3,cycle=.5,travel=(cycle-.25)/.73;
 const cases=[['frostbittenStamina',0,2],['furiousStamina',1,3],['mirroredHealth',2,2],['unshackledStamina',3,3],['hypedStamina',4,2]];
 daughters.begin(camera,clock);
 for(const [id,family,variant] of cases){
   const phase=(cycle-clock*(family>=3?.55:1)*.22-G.familySeeds[family]*.159)/.159;
   daughters.add(id,daughterAnatomy,phase,null,variant,id==='hypedStamina'?'#33dd99':null,'hands');
 }
 daughters.end();assert.equal(daughters.debugSnapshot().daughterVolumes,5);
 const expectedTint=new T.Color(),matrix=new T.Matrix4();
 for(const variant of [2,3]){
   const selected=cases.filter(c=>c[2]===variant),o=scene.children.find(x=>x.name===(variant===2?'gpu_magic_bubble_volumes':'gpu_magic_droplet_volumes'));
   assert.ok(o?.visible&&o.isInstancedMesh);assert.equal(o.count,selected.length);
   assert.equal(o.material.name,nodeMaterials?'gpu_magic_daughter_aura_tsl':'gpu_magic_daughter_aura_glsl');
   const tintAttr=o.geometry.getAttribute('daughterTint'),style=o.geometry.getAttribute('daughterStyle');
   for(let i=0;i<selected.length;i++){
     const [id]=selected[i],profile=G.profiles[id];o.getMatrixAt(i,matrix);
     const oldScale=profile.size*(.12+.12*Math.min(1,travel*3))*2;
     assert.ok(Math.abs(matrix.elements[0]/oldScale-.15)<1e-5,'daughter diameter is exactly 15% of old diameter');
     assert.equal(style.getX(i),profile.shape);assert.ok(Math.abs(style.getY(i)-profile.speed)<1e-5);
     expectedTint.set(id==='hypedStamina'?'#33dd99':profile.tint);
     assert.ok(Math.abs(tintAttr.getX(i)-expectedTint.r)<1e-5&&Math.abs(tintAttr.getY(i)-expectedTint.g)<1e-5&&Math.abs(tintAttr.getZ(i)-expectedTint.b)<1e-5);
   }
   if(nodeMaterials){const builder=new T.WGSLNodeBuilder(o,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.fragmentShader,/vDaughterTint/);assert.match(builder.fragmentShader,/vDaughterStyle/);}
   else{assert.match(o.material.vertexShader,/instanceMatrix/);assert.match(o.material.fragmentShader,/vDaughterTint/);assert.match(o.material.fragmentShader,/spiritInk/);}
 }
 daughters.begin(camera,4);daughters.end();assert.equal(daughters.debugSnapshot().daughterVolumes,0);
 daughters.dispose();
}
scene.remove(daughterRoot);daughterSource.geometry.dispose();daughterSource.material.dispose();assert.equal(scene.children.length,0);
// Eye volume centers must remain at the authored world anchor, including
// with a transformed scene or orbiting camera. No generic camera offset.
const eyeScene=new T.Scene();eyeScene.position.set(1,-.3,.2);eyeScene.rotation.y=.45;eyeScene.scale.setScalar(1.2);
const eyeCam=new T.PerspectiveCamera(50,1,.1,100),expectedEye=new T.Vector3(.12,.88,.04),eyeWorld=new T.Vector3(),eyeSize=new T.Vector3();
const oneEye={resolve(id,out){return id==='rightEye'?out.copy(expectedEye):null;}};
for(const nodeMaterials of [false,true]){
 context.HobunjiRenderer={nodeMaterials};const b=G.createBatch(eyeScene,8);
 for(const angle of [0,Math.PI/2,Math.PI]){
   eyeCam.position.set(Math.sin(angle)*5,1,Math.cos(angle)*5);eyeCam.lookAt(0,0,0);
   b.begin(eyeCam,1);b.add('entrancedHealth',oneEye);b.end();eyeScene.updateMatrixWorld(true);
   const eye=eyeScene.children.find(o=>o.visible&&o.name.startsWith('gpu_magic_limb_light'));
   assert.ok(eye);assert.equal(b.debugSnapshot().limbAnchors,1);eye.getWorldPosition(eyeWorld);eye.getWorldScale(eyeSize);
   assert.ok(eyeWorld.distanceTo(expectedEye)<1e-7,'eye sphere center is camera independent and equals the authored world anchor');
   for(const axis of ['x','y','z'])assert.ok(Math.abs(eyeSize[axis]-.13*.3*1.38)<1e-7,'eye volume uses the new spherical 30% scale');
   assert.equal(eye.material.uniforms.warpStrength.value,.3);
 }
 // Explicitly authored layout offsets remain available, but are never implicit.
 const eyeKey=G.layoutKey('entrancedHealth','rightEye');layout.set(eyeKey,{scale:[1,1,1],offset:[.015,-.02,.01]});
 b.begin(eyeCam,2);b.add('entrancedHealth',oneEye);b.end();eyeScene.updateMatrixWorld(true);
 const eye=eyeScene.children.find(o=>o.visible&&o.name.startsWith('gpu_magic_limb_light'));eye.getWorldPosition(eyeWorld);
 assert.ok(eyeWorld.distanceTo(expectedEye.clone().add(new T.Vector3(.015,-.02,.01)))<1e-7);layout.reset(eyeKey);
 b.dispose();assert.equal(eyeScene.children.length,0);
}
// Static casing geometry and direction are independent of live movement.
const casingRoot=new T.Group();casingRoot.add(new T.Mesh(new T.BoxGeometry(.2,.2,.3),new T.MeshBasicMaterial()));scene.add(casingRoot);
const casingAnatomy={...anatomy,surfaceNode:()=>casingRoot};
context.HobunjiRenderer={nodeMaterials:false};
const casingBatch=G.createBatch(scene,8);
casingBatch.begin(camera,4);casingBatch.add('temperedFooting',casingAnatomy,0,{x:1,y:0});casingBatch.end();
assert.equal(casingBatch.debugSnapshot().casings,2);assert.equal(casingBatch.debugSnapshot().pebbleAnchors,0);
const stone=scene.children.find(o=>o.visible&&o.material?.vertexColors&&o.geometry?.userData?.crystalShell);assert.ok(stone);const stoneMatrix=stone.matrix.clone(),stoneGeometry=stone.geometry;assert.ok(stoneGeometry.userData.crystalShell.spikes>0);assert.equal(stoneGeometry.userData.crystalShell.direction.join(','),'0,0,-1');assert.equal(stoneGeometry.getAttribute('position').count/3,stoneGeometry.userData.crystalShell.sourceTriangles+14*stoneGeometry.userData.crystalShell.spikes);
casingBatch.begin(camera,5);casingBatch.add('temperedFooting',casingAnatomy,0,{x:-1,y:0});casingBatch.end();assert.ok(stoneMatrix.equals(stone.matrix));assert.equal(stone.geometry,stoneGeometry);
assert.equal(layout.crystalRadius('temperedFooting'),.9);
assert.ok(layout.setCrystalRadius('temperedFooting',.35));assert.equal(layout.crystalRadius('frostbittenStamina'),.9);
assert.equal(layout.table()[layout.crystalKey('temperedFooting')].baseRadius,.35);
casingBatch.begin(camera,5.1);casingBatch.add('temperedFooting',casingAnatomy);casingBatch.end();
assert.notEqual(stone.geometry,stoneGeometry);assert.equal(stone.geometry.userData.crystalShell.baseRadius,.35);
assert.equal(stone.geometry.userData.crystalShell.spikes,stoneGeometry.userData.crystalShell.spikes);
assert.equal(stone.geometry.getAttribute('position').count,stoneGeometry.getAttribute('position').count);
const narrow=stone.geometry;
casingBatch.begin(camera,5.2);casingBatch.add('temperedFooting',casingAnatomy);casingBatch.end();assert.equal(stone.geometry,narrow);
layout.reset(layout.crystalKey('temperedFooting'));
casingBatch.begin(camera,5.3);casingBatch.add('temperedFooting',casingAnatomy);casingBatch.end();assert.equal(stone.geometry,stoneGeometry);
assert.equal(layout.setCrystalRadius('temperedFooting',NaN),false);
assert.equal(layout.setCrystalRadius('windblownStamina',.3),false);

casingBatch.begin(camera,6);casingBatch.add('frostbittenStamina',casingAnatomy);casingBatch.end();assert.equal(casingBatch.debugSnapshot().casings,2);assert.equal(casingBatch.debugSnapshot().limbWarpDraws,0);
casingBatch.begin(camera,7);casingBatch.add('leadboundStamina',casingAnatomy,0,null,undefined,null,null,.5);casingBatch.end();assert.equal(casingBatch.debugSnapshot().casings,2);assert.equal(scene.children.find(o=>o.visible&&o.material?.name==='gpu_magic_lead_wrap_glsl').material.uniforms.progress.value,.5);
casingBatch.dispose();scene.remove(casingRoot);assert.equal(scene.children.length,0);
// Portrait silhouettes use real Three skinning and the real portrait
// tracker, not a rectangular billboard or per-opaque-pixel object.
const oldPortraitApi=context.PNGPlaneAvatar;
load('docs/js/png-plane-avatar.js');
const avatarApi=context.PNGPlaneAvatar;avatarApi.setPortraitsFlipped(false);
const portraitAvatar=new T.Group(),portraitGeo=new T.PlaneGeometry(1,1).toNonIndexed();
portraitGeo.userData={segmentsX:1,segmentsY:1,portraitGridRows:[0,1],portraitGridU0:0,portraitGridU1:1};
const pp=portraitGeo.getAttribute('position'),skinIndices=[],skinWeights=[];
for(let i=0;i<pp.count;i++){skinIndices.push(pp.getY(i)>0?1:0,0,0,0);skinWeights.push(1,0,0,0);}
portraitGeo.setAttribute('skinIndex',new T.Uint16BufferAttribute(skinIndices,4));portraitGeo.setAttribute('skinWeight',new T.Float32BufferAttribute(skinWeights,4));
const portraitMat=new T.MeshBasicMaterial(),portraitMesh=new T.SkinnedMesh(portraitGeo,portraitMat),bodyBone=new T.Bone(),headBone=new T.Bone();
bodyBone.add(headBone);portraitMesh.add(bodyBone);portraitAvatar.add(portraitMesh);scene.add(portraitAvatar);portraitAvatar.updateMatrixWorld(true);portraitMesh.bind(new T.Skeleton([bodyBone,headBone]));
let alphaReads=0;const alpha=new Uint8ClampedArray(36*36*4);
// Asymmetric opaque rectangle with a transparent internal hole.
for(let y=3;y<31;y++)for(let x=4;x<22;x++)if(!(x>=10&&x<16&&y>=10&&y<16))alpha[(y*36+x)*4+3]=255;
const portraitCanvas={width:36,height:36,getContext(){return {getImageData(){alphaReads++;return {data:alpha};}}}};
portraitAvatar.userData={sourceCanvas:portraitCanvas,portraitModelWidth:1,portraitModelHeight:1,neckRig:{available:true,skinnedPlane:portraitMesh}};
const shell=context.ParticleAnatomy.createPortraitAuraShell(T,portraitAvatar);
assert.ok(shell);assert.ok(shell.update());assert.equal(shell.stats().cells,18*28-36);assert.equal(alphaReads,1);
const sg=shell.mesh.geometry,positions=sg.attributes.position,base=positions.array.slice(),initialVersion=positions.version;
assert.ok(shell.update());assert.equal(positions.version,initialVersion);
const centroid=new T.Vector3();shell.center(centroid);assert.ok(centroid.x<0);
const edges=new Map(),si=sg.index;for(let i=0;i<si.count;i+=3)for(let j=0;j<3;j++){const a=si.getX(i+j),b=si.getX(i+(j+1)%3),key=[a,b].sort((a,b)=>a-b).join(':');edges.set(key,(edges.get(key)||0)+1);}
assert.ok([...edges.values()].every(n=>n===2),'shell is watertight, including around transparent holes');
avatarApi.setPortraitsFlipped(true);assert.ok(shell.update());shell.center(centroid);assert.ok(centroid.x>0);
avatarApi.setPortraitsFlipped(false);assert.ok(shell.update());assert.ok(base.every((v,i)=>Math.abs(v-positions.array[i])<1e-6));
headBone.rotation.z=.3;assert.ok(shell.update());assert.ok(base.some((v,i)=>Math.abs(v-positions.array[i])>1e-4));assert.equal(alphaReads,1);
shell.dispose();
const portraitAnatomy={avatar:portraitAvatar,resolve(){return null;}};
for(const nodeMaterials of [false,true]){
 context.HobunjiRenderer={nodeMaterials};const batch=G.createBatch(scene,12);
 batch.begin(camera,2);batch.add('frostbittenStamina',portraitAnatomy,0,null,0,null,'portrait');batch.add('hypedStamina',portraitAnatomy,0,null,4,'#ffdd99','portrait');batch.end();
 const stats=batch.debugSnapshot();assert.equal(stats.portraitVolumes,1);assert.equal(stats.portraitCells,18*28-36);assert.equal(stats.limbAnchors,1);assert.equal(stats.stackedLimbs,1);assert.equal(stats.limbDraws,1);
 const surface=scene.children.find(o=>o.visible&&o.geometry?.userData?.portraitAura&&o.name.startsWith('gpu_magic_limb_light'));assert.ok(surface);
 assert.equal(surface.material.uniforms.deformStrength.value,.24);
 if(nodeMaterials){const builder=new T.WGSLNodeBuilder(surface,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.vertexShader,/@vertex/);assert.match(builder.fragmentShader,/@fragment/);}
 else assert.match(surface.material.vertexShader,/deformStrength/);
 const reads=alphaReads,version=surface.geometry.attributes.position.version;
 batch.begin(camera,3);batch.add('hypedStamina',portraitAnatomy,0,null,4,null,'portrait');batch.end();
 assert.equal(alphaReads,reads);assert.equal(surface.geometry.attributes.position.version,version);
 batch.begin(camera,4);batch.end();assert.equal(batch.debugSnapshot().portraitVolumes,0);assert.equal(surface.visible,false);
 batch.dispose();assert.equal(scene.children.length,1);
}
scene.remove(portraitAvatar);portraitGeo.dispose();portraitMat.dispose();portraitMesh.skeleton.dispose();avatarApi.setPortraitsFlipped(true);context.PNGPlaneAvatar=oldPortraitApi;
assert.equal(scene.children.length,0);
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
S.changed(player,'falseBearing',1);advance(16);assert.equal(S.debugSnapshot().gpuMagic.anchors,4);
S.changed(player,'hypedStamina',0);advance(16);assert.equal(S.debugSnapshot().gpuMagic.anchors,2);
root.visible=false;advance(125);assert.equal(S.debugSnapshot().gpuMagic.anchors,0);
root.visible=true;advance(125);assert.equal(S.debugSnapshot().gpuMagic.anchors,2);
S.changed(player,'falseBearing',0);assert.equal(enabled,false);assert.equal(S.debugSnapshot().gpuMagic,null);
assert.equal(scene.children.length,1); // No leaked batch; only original actor root remains.
console.log('GPU magic: full enhanced catalogue, real WGSL/GLSL material construction, instance bounds, stable uploads, missing anchors, visibility and status cleanup passed.');
