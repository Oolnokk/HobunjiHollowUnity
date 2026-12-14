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
assert.equal(G.profiles.entrancedHealth.anchors.join(','),'headParticles');
const scene=new T.Scene(),camera=new T.PerspectiveCamera(50,1,.1,100);camera.position.z=5;
const ortho=new T.OrthographicCamera(-2,2,2,-2,.1,100);ortho.position.z=5;
const anatomy={resolve(id,out){return out.set(id.startsWith('left')?-.3:id.startsWith('right')?.3:0,id.endsWith('Foot')?-.5:id==='head'||id==='eyes'?.7:0,0);}};
const registry=JSON.parse(fs.readFileSync('docs/config/particle-effects/affliction-library.json','utf8')).entries;
for(const e of registry.filter(e=>e.category==='enhanced'))assert.ok(G.has(e.id),e.id+' needs a GPU cue');
for(const id of G.ids){assert.ok(registry.some(e=>e.id===id),id+' must correspond to real status');assert.ok(G.profiles[id].anchors.length>0);}
assert.ok(!G.has('bleedingHealth')&&!G.has('woundedStamina')&&!G.has('blackStamina'));
for(const id of ['exposed','sapped','unsteady','reeling','heavy','sluggish','brittle','taxed','enfeebled','inhibited','lingering','aggravated']){assert.equal(G.isEnabled(id),false);assert.ok(!G.ids.includes(id));}
for(const id of ['leadboundStamina','frostbittenStamina','temperedFooting'])assert.equal(G.canTint(id),false);
for(const id of ['burningHealth','kindlingHealth','furiousStamina','sicced','dementedStamina'])assert.equal(G.canTint(id),true);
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
const tintedFire={...source};G.applyFireTint(tintedFire,source,'#33aaee');assert.equal(tintedFire.colorB,'#33aaee');assert.notEqual(tintedFire.colorA,source.colorA);G.applyFireTint(tintedFire,source,null);assert.equal(tintedFire.colorA,source.colorA);assert.equal(tintedFire.colorB,source.colorB);
let fires=0,retired=0;
context.AuthoredFurniture={peek:()=>({particleEmitters:[source]}),createEmitterVisual(anchor,emitter,max){assert.equal(max,8);assert.equal(emitter.colorA,source.colorA);assert.ok(emitter.size<source.size&&emitter.rate<source.rate);fires++;return {update(){},dispose(){retired++;}};}};
context.HobunjiRenderer={nodeMaterials:true};
const planar=G.createBatch(scene,32);planar.begin(camera,1);
planar.add('windblownStamina',anatomy,0,{x:1,y:0});
planar.add('moralizedStamina',anatomy);planar.add('pactHealth',anatomy);
for(let i=0;i<6;i++)planar.add('furiousStamina',anatomy);
for(let i=0;i<4;i++)planar.add(i%2?'kindlingHealth':'burningHealth',anatomy);
planar.end();const stats=planar.debugSnapshot();
assert.equal(stats.warpAnchors,5);assert.equal(stats.pebbleAnchors,12);assert.equal(stats.canonicalFireAnchors,8);assert.equal(fires,8);
const wind=scene.children.find(x=>x.name==='gpu_magic_directional_wind_batch'),main=scene.children.find(x=>x.name==='gpu_magic_status_batch'),warp=scene.children.find(x=>x.name==='gpu_magic_warp_batch'),rocks=scene.children.find(x=>x.name==='gpu_magic_pebbles_batch');
assert.equal(stats.windAnchors,1);assert.ok(wind?.visible&&wind.count===1);assert.ok(warp&&rocks&&rocks.geometry.getAttribute('pebbleIndex').count>0);
assert.equal(stats.pebblesPerAura,36);assert.equal(stats.pebbles,432);
assert.equal(Math.max(...rocks.geometry.getAttribute('pebbleIndex').array),35);
assert.equal(rocks.geometry.getAttribute('uv').count,rocks.geometry.getAttribute('position').count);
const a=new T.Matrix4(),b=new T.Matrix4();wind.getMatrixAt(0,a);assert.ok(Math.abs(new T.Vector3().setFromMatrixColumn(a,0).length()-1.5*2.3)<1e-5);
const renderer=new T.WebGPURenderer({canvas:{width:64,height:64,style:{},addEventListener(){},removeEventListener(){},getContext(){return null;}}});renderer._bindings={getSharedBindGroup:g=>g};renderer.hasFeature=()=>false;
for(const object of [main,wind,warp,rocks]){const builder=new T.WGSLNodeBuilder(object,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.fragmentShader,/@fragment/);}
planar.begin(camera,2);planar.add('windblownStamina',anatomy,0,{x:-1,y:0});planar.end();assert.equal(planar.debugSnapshot().warpAnchors,1);assert.equal(warp.geometry.attributes.magicFlow.getX(0),-1);wind.getMatrixAt(0,b);assert.ok(a.elements[0]*b.elements[0]<0,'reversing imposed wind reverses streak direction');assert.equal(planar.debugSnapshot().canonicalFireAnchors,0);assert.equal(retired,8);
planar.begin(camera,3);planar.end();assert.equal(wind.visible,false);planar.dispose();assert.equal(scene.children.length,0);
context.HobunjiRenderer={nodeMaterials:false};const classicWind=G.createBatch(scene,2);classicWind.begin(camera,1);classicWind.add('windblownStamina',anatomy,0,{x:1,y:0},undefined,'#22cc88');classicWind.end();const classic=scene.children.find(x=>x.name==='gpu_magic_directional_wind_batch');assert.ok(classic?.visible);assert.match(classic.material.fragmentShader,/i<12/);assert.equal(G.profiles.windblownStamina.frequency,12);assert.match(classic.material.fragmentShader,/clock\*vMagicStyle\.z/);assert.equal(G.profiles.windblownStamina.speed,1.7);assert.equal(classicWind.debugSnapshot().drawCalls,1);assert.equal(classicWind.debugSnapshot().warpAnchors,0);classicWind.dispose();assert.equal(scene.children.length,0);
// Trembling adds one fast directional warp to the existing shard field without wind streaks.
for(const nodeMaterials of [false,true]){
 context.HobunjiRenderer={nodeMaterials};const registered=new Set();
 const refractionContext={canRefraction:true,registerRefractionMesh(mesh){registered.add(mesh);return ()=>registered.delete(mesh);}};
 const tremble=G.createBatch(scene,2,{refractionContext});tremble.begin(camera,1);tremble.add('windblownStamina',anatomy,0,{x:-1,y:0});tremble.add('trembling',anatomy,0,null);tremble.end();
 const st=tremble.debugSnapshot(),w=scene.children.find(o=>o.name==='gpu_magic_warp_batch'),style=w.geometry.attributes.magicStyle,flow=w.geometry.attributes.magicFlow;
 assert.equal(st.warpAnchors,2);assert.equal(st.windAnchors,1);assert.equal(st.bodyFields,1);assert.equal(st.anchors,2);assert.equal(st.surroundingParticles,14);
 assert.equal(style.getX(1),6);assert.ok(Math.abs(style.getZ(1)/style.getZ(0)-8)<1e-5);assert.equal(flow.getX(0),-1);assert.equal(flow.getX(1),1);assert.equal(flow.getY(1),0);
 if(nodeMaterials){const builder=new T.WGSLNodeBuilder(w,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.fragmentShader,/@fragment/);}
 tremble.begin(camera,2);tremble.add('trembling',anatomy);tremble.end();assert.equal(tremble.debugSnapshot().windAnchors,0);assert.equal(w.count,1);
 tremble.dispose();assert.equal(registered.size,0);assert.equal(scene.children.length,0);
}
context.HobunjiRenderer={nodeMaterials:false};const trembleFallback=G.createBatch(scene,1);trembleFallback.begin(camera,1);trembleFallback.add('trembling',anatomy);trembleFallback.end();assert.equal(trembleFallback.debugSnapshot().warpAnchors,0);assert.equal(trembleFallback.debugSnapshot().bodyFields,1);trembleFallback.dispose();
delete context.AuthoredFurniture;
// Demented's firefly swarm uses a single admitted field and enchantment tint.
context.HobunjiRenderer={nodeMaterials:true};
const halo=G.createBatch(scene,1);halo.begin(camera,1);halo.add('dementedStamina',anatomy,0,null,undefined,'#32b4e5');halo.add('guardianHealth',anatomy);halo.end();
const h=halo.debugSnapshot();assert.equal(h.anchors,1);assert.equal(h.lightAnchors,1);assert.equal(h.pureHalos,0);assert.equal(h.mentalMotifs.fireflies,1);assert.equal(h.warpAnchors,0);assert.equal(h.dropped,1);
const haloMesh=scene.children.find(o=>o.name==='gpu_magic_fireflies_batch'),haloMatrix=new T.Matrix4();haloMesh.getMatrixAt(0,haloMatrix);
assert.ok(Math.abs(haloMatrix.elements[13]-.7)<1e-6,'fireflies surround the head');
const expectedFireflyTint=new T.Color('#32b4e5'),fireflyTint=haloMesh.geometry.attributes.fieldTint;
assert.ok(Math.abs(fireflyTint.getX(0)-expectedFireflyTint.r)<1e-6);assert.ok(Math.abs(fireflyTint.getY(0)-expectedFireflyTint.g)<1e-6);assert.ok(Math.abs(fireflyTint.getZ(0)-expectedFireflyTint.b)<1e-6);
const hb=new T.WGSLNodeBuilder(haloMesh,renderer);hb.camera=camera;hb.scene=scene;hb.build();assert.match(hb.fragmentShader,/@fragment/);
const oldHaloWidth=haloMatrix.elements[0],haloKey=G.layoutKey('dementedStamina','headParticles');context.HobunjiGpuAuraLayout.set(haloKey,{scale:[2,1,1],offset:[.1,.2,0]});halo.begin(camera,2);halo.add('dementedStamina',anatomy);halo.end();haloMesh.getMatrixAt(0,haloMatrix);assert.ok(Math.abs(haloMatrix.elements[12]-.1)<.01);assert.ok(Math.abs(haloMatrix.elements[13]-.9)<1e-6);assert.ok(Math.abs(haloMatrix.elements[0]/oldHaloWidth-2)<1e-6);context.HobunjiGpuAuraLayout.reset(haloKey);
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
// The actual root-space direction survives arbitrary limb rotation and
// nonuniform model/layout scaling. A world hit uses its own aim-aligned proxy.
const axesRoot=new T.Group(),axesLimb=new T.Group(),axesGeo=new T.BoxGeometry(.2,.4,.1),axesMesh=new T.Mesh(axesGeo,new T.MeshBasicMaterial());
axesRoot.rotation.y=Math.PI/2;axesLimb.rotation.z=.7;axesLimb.scale.set(1.4,.6,1.1);axesRoot.add(axesLimb);axesLimb.add(axesMesh);scene.add(axesRoot);
for(const nodeMaterials of [false,true]){
 context.HobunjiRenderer={nodeMaterials};
 const capture={canRefraction:true,registerRefractionMesh(){return ()=>{};}};
 const testBatch=G.createBatch(scene,12,{refractionContext:capture}),rig={...anatomy,root:axesRoot,surfaceNode:id=>id==='leftHand'?axesLimb:null};
 testBatch.begin(camera,1);testBatch.add('furiousStamina',rig,0,{x:-1,y:0},1);testBatch.end();
 const mesh=scene.children.find(o=>o.visible&&o.name.startsWith('gpu_magic_limb_light'));
 assert.ok(mesh);const u=mesh.material.uniforms;
 const forward=new T.Vector3(0,0,1).transformDirection(axesRoot.matrixWorld),up=new T.Vector3(0,1,0).transformDirection(axesRoot.matrixWorld);
 for(const [dir,expected] of [['trailDir',forward.clone().negate()],['riseDir',up.clone().sub(forward).normalize()],['downDir',up.clone().negate()]]){
   const actual=u[dir].value.clone().multiply(u.extent.value).transformDirection(mesh.matrix);
   assert.ok(actual.distanceTo(expected)<1e-6,dir+' root direction');
 }
 assert.equal(u.motion1.value.x,1);
 testBatch.begin(camera,2);assert.ok(testBatch.addImpact(new T.Vector3(0,.6,0),new T.Vector3(0,.6,2),new T.Vector3(1,0,0),.4));testBatch.end();
 assert.equal(testBatch.debugSnapshot().impactShouts,1);assert.equal(testBatch.debugSnapshot().limbAnchors,1);assert.equal(testBatch.debugSnapshot().lightAnchors,0);assert.equal(testBatch.debugSnapshot().limbDraws,0);assert.equal(testBatch.debugSnapshot().limbWarpDraws,1);
 assert.ok(!scene.children.some(o=>o.visible&&o.name.startsWith('gpu_magic_limb_light')));
 const hit=scene.children.find(o=>o.visible&&o.name.startsWith('gpu_magic_limb_refraction'));
 assert.equal(hit.material.uniforms.motion0.value.x,5);assert.ok(new T.Vector3(0,0,1).transformDirection(hit.matrix).distanceTo(new T.Vector3(1,0,0))<1e-6);
 assert.ok(hit.matrix.elements[14]>0&&hit.matrix.elements[14]<2);
 testBatch.begin(camera,3);testBatch.add('furiousStamina',rig,0,{x:1,y:0},1);testBatch.end();assert.equal(testBatch.debugSnapshot().impactShouts,0);assert.equal(hit.visible,false);assert.equal(testBatch.debugSnapshot().limbDraws,1);testBatch.dispose();
}
scene.remove(axesRoot);axesGeo.dispose();axesMesh.material.dispose();assert.equal(scene.children.length,0);
// Detached bubbles/drops inherit the parent surface material per instance.
const daughterRoot=new T.Group(),daughterSource=new T.Mesh(new T.BoxGeometry(.18,.25,.32),new T.MeshBasicMaterial());daughterRoot.add(daughterSource);scene.add(daughterRoot);
const daughterAnatomy={resolve(id,out){return id==='leftHand'?out.set(-.3,0,0):null;},surfaceNode:id=>id==='leftHand'?daughterRoot:null};
for(const nodeMaterials of [false,true]){
 context.HobunjiRenderer={nodeMaterials};
 const daughters=G.createBatch(scene,16),clock=3,cycle=.5,travel=(cycle-.25)/.73;
 const cases=[['frostbittenStamina',0,2],['furiousStamina',1,3],['mirroredHealth',2,2],['unshackledStamina',3,3],['hypedStamina',4,2]];
 daughters.begin(camera,clock);
 for(const [id,family,variant] of cases){
   const phase=cycle/.22-clock*(family>=3?.55:1)-G.familySeeds[family];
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
 // Keep the launch position in world space even when the parent teleports.
 const bubble=scene.children.find(x=>x.name==='gpu_magic_bubble_volumes'),beforeLaunch=new T.Matrix4(),afterLaunch=new T.Matrix4();bubble.getMatrixAt(0,beforeLaunch);
 daughterRoot.position.x+=10;
 daughters.begin(camera,clock+.01);
 for(const [id,family,variant] of cases){const phase=cycle/.22-clock*(family>=3?.55:1)-G.familySeeds[family];daughters.add(id,daughterAnatomy,phase,null,variant,id==='hypedStamina'?'#33dd99':null,'hands');}
 daughters.end();bubble.getMatrixAt(0,afterLaunch);
 assert.ok(Math.abs(afterLaunch.elements[12]-beforeLaunch.elements[12])<.001);assert.ok(afterLaunch.elements[13]>beforeLaunch.elements[13]);assert.ok(afterLaunch.elements[14]<beforeLaunch.elements[14]);
 daughterRoot.position.x-=10;
 daughters.begin(camera,4);daughters.end();assert.equal(daughters.debugSnapshot().daughterVolumes,0);
 daughters.dispose();
}
scene.remove(daughterRoot);daughterSource.geometry.dispose();daughterSource.material.dispose();assert.equal(scene.children.length,0);
// Each mental status owns a different motif, with the existing hand asset
// injected as a synthetic geometry in the headless fixture (no network loader).
const dreadFixture=new T.BoxGeometry(.6,1,.35);dreadFixture.translate(0,.5,0);
for(const nodeMaterials of [false,true]){
 context.HobunjiRenderer={nodeMaterials};const batch=G.createBatch(scene,12,{dreadGeometry:dreadFixture});
 batch.begin(camera,1);for(const id of ['entrancedHealth','panickedStamina','falseBearing','dread','dementedStamina']){assert.ok(G.isEnabled(id));batch.add(id,anatomy,0,null,undefined,'#33dd99');}
 batch.add('hypedStamina',anatomy,0,null,0,null,'eyes');batch.end();
 const stats=batch.debugSnapshot();assert.equal(stats.headFields,5);assert.equal(stats.anchors,7);assert.equal(stats.dreadHands,2);assert.equal(stats.limbAnchors,2);assert.equal(stats.surroundingParticles,28);assert.equal(stats.drawCalls,7);
 for(const kind of ['fireflies','headPlume','ribbon']){assert.equal(stats.mentalMotifs[kind],1);const object=scene.children.find(o=>o.name==='gpu_magic_'+kind+'_batch');assert.ok(object?.visible);assert.ok(object.geometry.index.count>100);const color=object.geometry.attributes.fieldTint,c=new T.Color('#33dd99');assert.ok(Math.abs(color.getY(0)-c.g)<1e-6);
 if(nodeMaterials){const builder=new T.WGSLNodeBuilder(object,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.vertexShader,/@vertex/);assert.match(builder.fragmentShader,/@fragment/);}else{assert.match(object.material.vertexShader,/motifParam/);if(kind==='fireflies')assert.match(object.material.vertexShader,/fly\(at/);if(kind==='headPlume')assert.match(object.material.vertexShader,/fieldStyle\.x\*bend/);}}
 const plume=scene.children.find(o=>o.name==='gpu_magic_headPlume_batch'),motion=plume.geometry.attributes.fieldStyle,plumeMatrix=new T.Matrix4();plume.getMatrixAt(0,plumeMatrix);assert.ok(Math.abs(plumeMatrix.elements[13]-.7)<1e-6,'Panick is centered on head');assert.equal(motion.getX(0),0);assert.equal(motion.getY(0),0);
 const paws=scene.children.filter(o=>o.visible&&o.geometry===dreadFixture&&o.name.startsWith('gpu_magic_limb_light'));assert.equal(paws.length,2);assert.ok(paws[0].matrix.elements[12]<0&&paws[1].matrix.elements[12]>0);assert.ok(paws[0].matrix.determinant()*paws[1].matrix.determinant()<0);assert.ok(Math.abs(paws[0].material.uniforms.spiritTint.value.g-new T.Color('#33dd99').g)<1e-6);
 // The aura shell retains its 1.38 inflation, but the hand itself is now
 // 75% of its prior size. Both mirrored hands point along root-forward.
 for(const paw of paws){
   const length=new T.Vector3().setFromMatrixColumn(paw.matrix,1).length();
   assert.ok(Math.abs(length-.26*.75*1.38)<1e-6,'Dread hand shrunk uniformly');
   const formerBottom=new T.Vector3(0,-1,0).transformDirection(paw.matrix);
   assert.ok(formerBottom.distanceTo(new T.Vector3(0,0,-1))<1e-6,'Former bottom faces rearward');
 }
 const rotatedRoot=new T.Group();rotatedRoot.rotation.y=Math.PI*.37;rotatedRoot.scale.setScalar(1.4);rotatedRoot.updateMatrixWorld(true);
 batch.begin(camera,1.5);batch.add('dread',{...anatomy,root:rotatedRoot});batch.end();
 const rear=new T.Vector3(0,0,-1).transformDirection(rotatedRoot.matrixWorld);
 for(const paw of paws){
   assert.ok(paw.visible);
   assert.ok(new T.Vector3(0,-1,0).transformDirection(paw.matrix).distanceTo(rear)<1e-6,'Dread follows rotated character, not camera');
   assert.ok(Math.abs(new T.Vector3().setFromMatrixColumn(paw.matrix,1).length()-.26*.75*1.4*1.38)<1e-6,'Dread retains species scale');
 }

 const field=scene.children.find(o=>o.name==='gpu_magic_surrounding_links_batch'),matrix=new T.Matrix4();field.getMatrixAt(0,matrix);assert.ok(Math.abs(matrix.elements[13]-.7)<1e-6);assert.equal(field.geometry.attributes.fieldStyle.getY(0),14);
 batch.begin(camera,2);batch.add('resoluteHealth',anatomy);batch.add('soulweightedHealth',anatomy);batch.add('sicced',anatomy);batch.end();assert.equal(scene.children.find(o=>o.name==='gpu_magic_surrounding_shards_batch').geometry.attributes.fieldStyle.getY(0),5);assert.equal(field.geometry.attributes.fieldStyle.getY(0),7);const target=scene.children.find(o=>o.visible&&o.geometry?.userData?.siccedRings===3&&o.name.startsWith('gpu_magic_limb_light'));
 assert.ok(target);assert.equal(batch.debugSnapshot().siccedTargets,1);assert.equal(batch.debugSnapshot().surroundingParticles,28);
 assert.equal(target.material.uniforms.stack.value.w,1);assert.equal(target.material.uniforms.shadowTint.value.getHexString(),'9b77df');assert.equal(target.material.uniforms.deformStrength.value,.035);
 assert.ok(target.matrix.elements[14]>0);assert.ok(Math.abs(target.matrix.elements[0]-target.matrix.elements[5])<1e-6);
 const ringPoints=target.geometry.attributes.position;for(let i=0;i<ringPoints.count;i++){const radial=Math.hypot(ringPoints.getX(i),ringPoints.getY(i));if(![.14,.30,.46].some(r=>Math.abs(radial-r)<.023))throw Error('Nonconcentric Sicced geometry');}
 if(nodeMaterials){const builder=new T.WGSLNodeBuilder(target,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.fragmentShader,/@fragment/);}else assert.match(target.material.fragmentShader,/oilMap/);
assert.equal(stats.mentalMotifs.fireflies,1);
 if(nodeMaterials){const builder=new T.WGSLNodeBuilder(field,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.vertexShader,/@vertex/);assert.match(builder.fragmentShader,/@fragment/);}else assert.match(field.material.vertexShader,/moteIndex/);
 assert.equal(batch.debugSnapshot().mentalMotifs.fireflies,0);assert.ok(!paws[0].visible||paws[0].geometry!==dreadFixture);batch.dispose();assert.equal(scene.children.length,0);
}
dreadFixture.dispose();
// Static casing geometry and direction are independent of live movement.
const casingRoot=new T.Group();casingRoot.add(new T.Mesh(new T.BoxGeometry(.2,.2,.3),new T.MeshBasicMaterial()));scene.add(casingRoot);
const casingAnatomy={...anatomy,surfaceNode:()=>casingRoot};
context.HobunjiRenderer={nodeMaterials:false};
const casingBatch=G.createBatch(scene,8);
casingBatch.begin(camera,4);casingBatch.add('temperedFooting',casingAnatomy,0,{x:1,y:0});casingBatch.end();
assert.equal(casingBatch.debugSnapshot().casings,2);assert.equal(casingBatch.debugSnapshot().pebbleAnchors,0);
const stone=scene.children.find(o=>o.visible&&o.material?.vertexColors&&o.geometry?.userData?.crystalShell);assert.ok(stone);const stoneMatrix=stone.matrix.clone(),stoneGeometry=stone.geometry;assert.ok(stoneGeometry.userData.crystalShell.spikes>0);assert.equal(stoneGeometry.userData.crystalShell.direction.join(','),'0,0,-1');assert.equal(stone.material.map.name,'carved_smooth.png');assert.equal(stoneGeometry.attributes.uv.count,stoneGeometry.attributes.position.count);assert.equal(stoneGeometry.getAttribute('position').count/3,stoneGeometry.userData.crystalShell.sourceTriangles+14*stoneGeometry.userData.crystalShell.spikes);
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
assert.ok(shell);assert.ok(shell.update());assert.ok(shell.mesh.geometry.userData.portraitAura.smoothedBoundary>0);assert.equal(shell.stats().cells,18*28-36);assert.equal(alphaReads,1);
const sg=shell.mesh.geometry,positions=sg.attributes.position,base=positions.array.slice(),initialVersion=positions.version;
assert.ok(shell.update());assert.equal(positions.version,initialVersion);
const centroid=new T.Vector3();shell.center(centroid);assert.ok(centroid.x<0);
const edges=new Map(),si=sg.index;for(let i=0;i<si.count;i+=3)for(let j=0;j<3;j++){const a=si.getX(i+j),b=si.getX(i+(j+1)%3),key=[a,b].sort((a,b)=>a-b).join(':');edges.set(key,(edges.get(key)||0)+1);}
assert.ok([...edges.values()].every(n=>n===2),'shell is watertight, including around transparent holes');
avatarApi.setPortraitsFlipped(true);assert.ok(shell.update());shell.center(centroid);assert.ok(centroid.x>0);
avatarApi.setPortraitsFlipped(false);assert.ok(shell.update());assert.ok(base.every((v,i)=>Math.abs(v-positions.array[i])<1e-6));
headBone.rotation.z=.3;assert.ok(shell.update());assert.ok(base.some((v,i)=>Math.abs(v-positions.array[i])>1e-4));assert.equal(alphaReads,1);
shell.dispose();
const portraitAnatomy={avatar:portraitAvatar,root:portraitAvatar,resolve(id,out){if(id==='head')return out.set(0,.75,0);if(id.endsWith('Foot'))return out.set(0,-.65,0);return null;}};
for(const nodeMaterials of [false,true]){
 context.HobunjiRenderer={nodeMaterials};const batch=G.createBatch(scene,12),reads=alphaReads;
 batch.begin(camera,2);batch.add('frostbittenStamina',portraitAnatomy,0,null,0,null,'portrait');batch.add('hypedStamina',portraitAnatomy,0,null,4,'#ffdd99','portrait');batch.end();
 const stats=batch.debugSnapshot();assert.equal(stats.bodyFields,2);assert.equal(stats.surroundingParticles,28);assert.equal(stats.limbAnchors,0);assert.equal(stats.drawCalls,1);assert.equal(alphaReads,reads);
 const field=scene.children.find(o=>o.name==='gpu_magic_surrounding_batch'),matrix=new T.Matrix4();field.getMatrixAt(0,matrix);
 assert.ok(matrix.elements[5]>1.4);assert.ok(matrix.elements[13]<.2);assert.equal(Math.max(...field.geometry.attributes.moteIndex.array),13);assert.ok(field.geometry.index.count>14*24);assert.ok(field.geometry.attributes.position.count<field.geometry.index.count);assert.ok(field.material.uniforms.extent);
 if(nodeMaterials){const builder=new T.WGSLNodeBuilder(field,renderer);builder.camera=camera;builder.scene=scene;builder.build();assert.match(builder.fragmentShader,/@fragment/);}else{assert.match(field.material.fragmentShader,/oilMap/);assert.match(field.material.fragmentShader,/pulseAlpha\*vFade/);}
 batch.begin(camera,3);batch.add('hypedStamina',portraitAnatomy,0,null,4,null,'portrait');batch.end();assert.equal(field.count,1);assert.equal(alphaReads,reads);
 batch.begin(camera,4);batch.end();assert.equal(batch.debugSnapshot().bodyFields,0);assert.equal(field.visible,false);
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
S.changed(player,'exposed',1);assert.equal(S.tintFor(player,'exposed'),null);S.changed(player,'falseBearing',1);S.setTint(player,'falseBearing','#33dd99');assert.equal(S.tintFor(player,'falseBearing'),'#33dd99');S.setTint(player,'falseBearing',null);assert.equal(S.tintFor(player,'falseBearing'),'#33dd99');advance(16);assert.equal(S.debugSnapshot().gpuMagic.anchors,3);
root.visible=false;advance(125);assert.equal(S.debugSnapshot().gpuMagic.anchors,0);
root.visible=true;advance(125);assert.equal(S.debugSnapshot().gpuMagic.anchors,3);
S.changed(player,'hypedStamina',0);S.changed(player,'falseBearing',0);assert.equal(S.tintFor(player,'falseBearing'),null);assert.equal(enabled,false);assert.equal(S.debugSnapshot().gpuMagic,null);
assert.equal(scene.children.length,1); // No leaked batch; only original actor root remains.
// Runtime uses current speed, not the last nonzero direction. Idle and reverse reset the trail.
player.x=0;player.y=0;S.changed(player,'panickedStamina',1);advance(125);
const plumeStyle=()=>scene.children.find(o=>o.name==='gpu_magic_headPlume_batch').geometry.attributes.fieldStyle;
assert.equal(plumeStyle().getX(0),0);player.x=.048;advance(16);assert.ok(plumeStyle().getX(0)>.99);advance(16);assert.equal(plumeStyle().getX(0),0);
player.y=-.024;advance(16);assert.ok(plumeStyle().getY(0)<-.45&&plumeStyle().getY(0)>-.55);assert.equal(plumeStyle().getX(0),0);
S.changed(player,'panickedStamina',0);assert.equal(scene.children.length,1);
const hitTargetRoot=new T.Group();hitTargetRoot.position.z=2;scene.add(hitTargetRoot);
const hitTarget={health:10,root:hitTargetRoot};
context.ParticleAnatomy={create:r=>({root:r,resolve(id,out){return id==='chest'?r.getWorldPosition(out).add(new T.Vector3(0,.6,0)):null;}})};
context.HobunjiRenderer={nodeMaterials:true};
S.livingGustHit(player,hitTarget,0);assert.equal(enabled,true);advance(50);
assert.equal(S.debugSnapshot().gustImpacts,1);assert.equal(S.debugSnapshot().gpuMagic.impactShouts,1);
assert.equal(S.debugSnapshot().magicActors,0); // The hit never adds a body status.
root.position.x=9;advance(50);
const hit=scene.children.find(o=>o.visible&&o.name==='gpu_magic_limb_refraction_tsl');assert.equal(S.debugSnapshot().gpuMagic.lightAnchors,0);assert.ok(hit&&Math.abs(hit.matrix.elements[12])<.01);
advance(400);assert.equal(S.debugSnapshot().gustImpacts,0);assert.equal(S.debugSnapshot().gpuMagic,null);assert.equal(enabled,false);
scene.remove(hitTargetRoot);assert.equal(scene.children.length,1);

console.log('GPU magic: full enhanced catalogue, real WGSL/GLSL material construction, instance bounds, stable uploads, missing anchors, visibility and status cleanup passed.');
