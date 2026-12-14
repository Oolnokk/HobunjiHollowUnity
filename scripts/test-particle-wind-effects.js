'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const context={console,navigator:{},self:{}};context.window=context;vm.createContext(context);
function load(path){vm.runInContext(fs.readFileSync(path,'utf8'),context,{filename:path});}
load('docs/vendor/three/three.webgpu.global.min.js');
load('docs/js/particle-compositor.js');
load('docs/tools/particle-compositor/wind-effects.js');
const T=context.THREE,A=context.ParticleCompositor,W=context.ParticleWindEffects;
const presets=['shout-distortion-cheap','shout-distortion-medium','shout-distortion-heavy','shout-distortion-pulse','wind-lines-directional','wind-lines-gust'];
for(const id of presets){
 const p=A.preset(id),recipe=A.normalize({version:1,layers:[p]});
 assert.equal(JSON.stringify(recipe.layers[0]),JSON.stringify(p));
 assert.equal(A.capacityFor(recipe).particles,1);assert.equal(A.capacityFor(recipe).sprites,0);
}
assert.equal(A.normalizeLayer({type:'refraction',windMode:'gust',distortionStrength:999}).windMode,'cheap');
assert.equal(A.normalizeLayer({type:'refraction',distortionStrength:999}).distortionStrength,100);
assert.equal(A.normalizeLayer({type:'wind-shader',lineCount:999}).lineCount,12);
const scene=new T.Scene(),camera=new T.PerspectiveCamera(45,1,.03,40);camera.position.set(0,1,5);camera.lookAt(0,.5,0);
let target=null,width=320,height=240;const draws=[];
const renderer={capabilities:{isWebGL2:true},info:{autoReset:true,reset(){}},autoClear:true,getRenderTarget:()=>target,setRenderTarget:t=>{target=t;},getDrawingBufferSize:v=>v.set(width,height),render(s,c){draws.push({s,c,target,clear:this.autoClear});}};
const wind=W.create(T,renderer,scene);
const source=new T.Group(),dest=new T.Group();source.position.set(0,.5,0);dest.position.set(1,.5,0);scene.add(source,dest);
function make(ids){return A.create({version:1,layers:ids.map(A.preset)},{scene,camera,windEffects:wind,anchors:{source,target:dest}});}
let instance=make(['wind-lines-directional']);instance.update(.2,camera);wind.render(camera);
assert.equal(draws.length,1);assert.equal(wind.debugSnapshot().captures,0);assert.equal(instance.liveCount,1);
const line=instance.root.children[0];const before=line.quaternion.clone();camera.position.x=3;camera.lookAt(0,.5,0);wind.render(camera);
assert.ok(before.angleTo(line.quaternion)>.1,'orbit while paused reorients the wind');
instance.dispose();draws.length=0;
instance=make(['shout-distortion-cheap','shout-distortion-heavy']);instance.update(.3,camera);wind.render(camera);
assert.equal(draws.length,3,'one scene draw, one copy, one distortion scene');
assert.equal(draws[0].s,scene);assert.ok(draws[0].target.depthTexture);
assert.equal(draws[1].target,null);assert.equal(draws[2].clear,false);
assert.equal(wind.debugSnapshot().captures,1);assert.equal(wind.debugSnapshot().draws,3);assert.equal(wind.debugSnapshot().samples,4);
assert.equal(renderer.autoClear,true);assert.equal(renderer.info.autoReset,true);assert.equal(target,null);
const oldTarget=draws[0].target;width=640;wind.render(camera);assert.equal(oldTarget.width,640);
instance.dispose();draws.length=0;wind.render(camera);assert.equal(draws.length,1);assert.equal(wind.debugSnapshot().captures,0);
const unsupported=A.create({version:1,layers:[A.preset('shout-distortion-cheap')]},{scene,camera});assert.equal(unsupported.capacity,0);unsupported.dispose();
load('docs/js/gpu-magic-status-vfx.js');
const G=context.GpuMagicStatusVfx,batch=G.createBatch(scene,16,{refractionContext:wind});
const anatomy={resolve(id,out){return out.set(0,.5,0);}};
batch.begin(camera,1);batch.add('pactHealth',anatomy);batch.add('windblownStamina',anatomy,0,{x:1,y:0});batch.add('dementedStamina',anatomy);batch.end();
const extra=make(['shout-distortion-cheap']);extra.update(.2,camera);draws.length=0;wind.render(camera);
assert.equal(batch.debugSnapshot().warpAnchors,2);assert.equal(batch.debugSnapshot().pureHalos,0);assert.equal(batch.debugSnapshot().mentalMotifs.fireflies,1);assert.equal(batch.debugSnapshot().lightAnchors,5);assert.equal(wind.debugSnapshot().captures,1);assert.equal(wind.debugSnapshot().draws,3);assert.equal(draws.length,3);
batch.dispose();extra.dispose();draws.length=0;wind.render(camera);assert.equal(draws.length,1);assert.equal(wind.debugSnapshot().captures,0);
// Standalone editor uses the exact same GLB surface and shared capture path.
const limbRoot=new T.Group(),limbGeo=new T.BoxGeometry(.18,.25,.13),limbMesh=new T.Mesh(limbGeo,new T.MeshBasicMaterial());limbRoot.add(limbMesh);scene.add(limbRoot);
const shaped=G.createBatch(scene,8,{refractionContext:wind}),shapedAnatomy={...anatomy,surfaceNode:id=>id==='leftHand'?limbRoot:null};
shaped.begin(camera,1);shaped.add('frostbittenStamina',shapedAnatomy,0,null,0,null,'hands');shaped.end();draws.length=0;wind.render(camera);
assert.equal(shaped.debugSnapshot().limbAnchors,1);assert.equal(shaped.debugSnapshot().limbWarpDraws,1);assert.equal(wind.debugSnapshot().captures,1);
const glLight=scene.children.find(o=>o.name==='gpu_magic_limb_light_glsl');assert.equal(glLight.geometry,limbGeo);
assert.ok(glLight.material.fragmentShader.includes('gust=t*3.8'));
shaped.begin(camera,1.5);shaped.add('furiousStamina',shapedAnatomy);shaped.end();
const rock=scene.children.find(o=>o.name==='gpu_magic_pebbles_batch');assert.equal(shaped.debugSnapshot().pebbles,72);assert.equal(rock.material.uniforms.stoneMap.value.name,'assets/textures/carved_smooth.png');assert.ok(rock.material.fragmentShader.includes('texture2D(stoneMap,vStoneUv)'));
shaped.begin(camera,1.8);shaped.add('frostbittenStamina',shapedAnatomy,0,{x:1,y:0},2,null,'hands');shaped.add('furiousStamina',shapedAnatomy,0,{x:1,y:0},1);shaped.add('mirroredHealth',shapedAnatomy,0,null,2);shaped.end();assert.equal(shaped.debugSnapshot().stackedLimbs,1);assert.equal(glLight.material.uniforms.plumes.value.z,1);assert.equal(glLight.material.uniforms.trails.value.y,1);assert.equal(glLight.material.uniforms.blobs.value.z,1);assert.ok(glLight.material.vertexShader.includes('deform(q,motion0'));assert.notEqual(glLight.material.uniforms.motion0.value.y,glLight.material.uniforms.motion1.value.y);
shaped.begin(null,2);shaped.end();draws.length=0;wind.render(camera);assert.equal(wind.debugSnapshot().captures,0);
shaped.dispose();scene.remove(limbRoot);assert.equal(limbMesh.geometry,limbGeo);limbGeo.dispose();limbMesh.material.dispose();
wind.dispose();wind.dispose();
assert.ok(W.refractionFragment('heavy').includes('uv+shift*chromatic'));assert.ok(!W.refractionFragment('cheap').includes('uv+shift*chromatic'));
console.log('Wind presets: round-trip, budgets, actual Three objects, orbit, shared capture, resize, cleanup and preview-only gating passed.');
