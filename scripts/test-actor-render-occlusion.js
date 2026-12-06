#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict'); // Verify production actor visibility and asynchronous query behavior.
const fs = require('node:fs'); // Load the exact shipped module rather than copying its algorithm.
const code = fs.readFileSync('docs/js/actor-render-occlusion.js','utf8'); // Renderer-only NPC/hostile/corpse culling source.
const queriesCode = fs.readFileSync('docs/js/occlusion-queries.js','utf8'); // Shared WebGL2/WebGPU query adapter the culler loads before it.
const deathCode = fs.readFileSync('docs/js/creature-death.js','utf8'); // Exercise the real corpse-registry accessor.
const html = require('./classic-script-group-index.js').expandClassicScriptGroups(); // Browser bootstrap must load both culling modules.
const game = fs.readFileSync('docs/game.js','utf8'); // Production world passes must use the actor query for both render modes.
assert(html.includes('js/npc-view-frustum-cull.js?v='),'existing NPC frustum culler is actually loaded');
assert(html.includes('js/actor-render-occlusion.js?v='),'actor GPU occlusion module is actually loaded');
assert(game.includes('window.WorldRenderPipeline.renderFrame(now)'),'gameLoop renders through the world render pipeline');
{ // Execute the shipped pipeline (js/world-render-pipeline.js) in both render modes.
  const { createWorldRenderPipelineHarness } = require('./lib/world-render-pipeline-harness.js');
  for (const outlines of [true, false]) {
    const h = createWorldRenderPipelineHarness().init();
    h.settings.outlines = outlines;
    const events = h.frame();
    const begin = events.findIndex(e => e.id === 'beginFrame');
    assert(begin >= 0 && begin < events.findIndex(e => e.kind === 'render'), `actor culling begins before the first pass (outlines ${outlines})`);
    assert.equal(events.filter(e => e.id === 'probeAfterBase').length, 1, `the depth query runs once (outlines ${outlines})`);
    h.throwOn = () => true;
    assert.throws(() => h.frame());
    assert(h.log.some(e => e.id === 'endFrame'), `actors are restored even when a pass throws (outlines ${outlines})`);
  }
}


class Vector3 {
  constructor(x=0,y=0,z=0){this.set(x,y,z);}
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  copy(v){return this.set(v.x,v.y,v.z);}
  clone(){return new Vector3(this.x,this.y,this.z);}
  distanceToSquared(v){const x=this.x-v.x,y=this.y-v.y,z=this.z-v.z;return x*x+y*y+z*z;}
} // World tile positions used by the existing character roots and camera.
class Quaternion {
  constructor(x=0,y=0,z=0,w=1){Object.assign(this,{x,y,z,w});}
  clone(){return new Quaternion(this.x,this.y,this.z,this.w);}
  copy(q){Object.assign(this,q);return this;}
  dot(q){return this.x*q.x+this.y*q.y+this.z*q.z+this.w*q.w;}
} // The occlusion culler uses only camera-pose dot products.
class Matrix4 {constructor(){this.elements=Array(16).fill(0);} multiplyMatrices(){return this;}} // Mutable projection matrices reproduce mobile viewport and zoom updates.
class Frustum {setFromProjectionMatrix(){return this;} intersectsSphere(s){return s.center.x - s.radius < 14;}} // Tangent limbs count as visible at the view edge.
class Sphere {constructor(center,radius){this.center=center;this.radius=radius;}}
class Scene {
  constructor(){this.isScene=true;this.children=[];}
  add(m){this.children.push(m);m.parent=this;}
  remove(m){const i=this.children.indexOf(m);if(i>=0)this.children.splice(i,1);m.parent=null;}
} // Distinct main scene and lightweight query scene.
class Mesh {
  constructor(geometry,material){
    this.isObject3D=true;this.geometry=geometry;this.material=material;
    this.position=new Vector3();this.scale=new Vector3(1,1,1);
    this.visible=true;this.frustumCulled=true;this.parent=null;
  }
} // Shared single material/geometry bounding cuboids.
const THREE={
  Sphere,Vector3,Frustum,Matrix4,Quaternion,Scene,Mesh,
  BoxGeometry:class{},MeshBasicMaterial:class{constructor(options){Object.assign(this,options);}},
  DoubleSide:2
}; // Production module runs unchanged with deterministic GPU-free primitives.
const win={THREE};
new Function('window',queriesCode)(win);
new Function('window',code)(win);
const api=win.ActorRenderOcclusion; // The actual API loaded by gameplay.
assert(api,'actor culling module installed');

let nextQuery=0, currentQuery=null, drawCalls=0, forcedFailure=false; // Fake WebGL2 query submission/result lifecycle.
const gl={
  ANY_SAMPLES_PASSED_CONSERVATIVE:0x8D6A, QUERY_RESULT_AVAILABLE:1, QUERY_RESULT:2,
  createQuery(){return {id:++nextQuery,passed:false};},
  beginQuery(_target,query){if(currentQuery)throw Error('overlapping queries');currentQuery=query;},
  endQuery(){if(!currentQuery)throw Error('no active query');currentQuery=null;},
  getQueryParameter(query,param){return param===1?true:query.passed;},
  deleteQuery(){},
}; // Query results are asynchronous in browsers; immediate availability here tests the state machine.
const renderer={
  capabilities:{isWebGL2:true}, autoClear:true, shadowMap:{autoUpdate:true},
  getContext(){return gl;},
  render(scene,camera){
    drawCalls++;
    assert(scene.children.length<=8,'query scene never retains more meshes than the per-frame probe budget');
    assert.equal(this.autoClear,false,'query pass never clears the real scene depth');
    for(const mesh of scene.children)if(mesh.visible){
      assert(mesh.scale.x>=11 && mesh.scale.y>=11 && mesh.scale.z>=11,
        'depth proxy must enclose at least the complete 5.5-tile whole-rig sphere');
      mesh.onBeforeRender?.(this,scene,camera,mesh.geometry,mesh.material);
      if(forcedFailure)throw Error('simulated renderer exception'); // Tests a throw while WebGL2 query is still active.
      mesh.onAfterRender?.(this,scene,camera,mesh.geometry,mesh.material);
    }
  },
}; // One renderer.render for the whole query batch; 8 objects maximum per pass.
const rootScene=new Scene();
let visualScene=rootScene; // The active world can be rebuilt without changing its area name.
const makeRoot=(x,id)=>{const root={isObject3D:true,visible:true,position:new Vector3(x,0,0),parent:rootScene,id};return root;};
const nearRoot=makeRoot(1,'near');
const covered=makeRoot(10,'covered');
const offscreen=makeRoot(25,'offscreen');
const idleBandit=makeRoot(11,'bandit');
const chaseBandit=makeRoot(12,'chase');
const walkers=[
  {root:nearRoot,area:'town'},
  {root:covered,area:'town'},
  {root:offscreen,area:'town'}
]; // Nearby, camera-frustum-included but geometrically blocked, and behind-camera walker.
const hostiles=[
  {avatarRef:{group:idleBandit},areaId:'town',health:100,isBandit:true,state:'idle'},
  {avatarRef:{group:chaseBandit},areaId:'town',health:100,isBandit:true,state:'chase'},
]; // Calm hostile may be safely queried; aggressive threat must remain visibly responsive.
const camera={
  position:new Vector3(),quaternion:new Quaternion(),matrixWorldInverse:new Matrix4(),
  projectionMatrix:new Matrix4(),layers:{mask:1,enable(n){this.mask|=1<<n;}},
  updateMatrixWorld(){}
};
const context=()=>({renderer,scene:visualScene,camera,walkers,hostiles,area:'town',playerPosition:{x:0,z:0}});
const frame=()=>{
  api.beginFrame(context());
  const before=api.snapshot();
  assert.equal(nearRoot.visible,true,'near interaction partner remains drawable');
  assert.equal(offscreen.visible,false,'whole offscreen actor is hidden during ALL render passes');
  assert.equal(chaseBandit.visible,true,'combat threats never disappear from GPU occlusion');
  api.probeAfterBase();
  api.endFrame();
  for(const root of [nearRoot,covered,offscreen,idleBandit,chaseBandit])
    assert.equal(root.visible,true,'render-only hide restores root before AI resumes');
  assert.equal(renderer.autoClear,true,'renderer clears restore');
  assert.equal(renderer.shadowMap.autoUpdate,true,'shadow configuration restores');
  assert.equal(camera.layers.mask,1,'camera layers restore');
  return before;
};
let first=frame();
assert.equal(first.frustumHidden,1,'only the offscreen walker is frustum-hidden');
assert.equal(first.probes,0,'probe-after-base runs separately');
assert.equal(drawCalls,1,'one proxy scene submission for multiple eligible actors');
for(let i=0;i<8;i++)frame();
assert(api.snapshot().results>=4,'async query results are polled without forcing GPU synchronization');
api.beginFrame(context());
assert.equal(covered.visible,false,'two negative conservative queries eventually hide a fully covered NPC');
assert.equal(idleBandit.visible,false,'hostile humanoids share the same occlusion system');
assert.equal(nearRoot.visible,true,'the nearby NPC never gets query-culled');
api.endFrame();

camera.position.set(1,0,0); // Significant motion immediately invalidates the previous hidden results.
api.beginFrame(context());
assert.equal(covered.visible,true,'camera motion wakes an occluded NPC on the next render');
api.endFrame();

// A dialogue camera mounted under another transform must invalidate occlusion
// even when its LOCAL position/quaternion remain unchanged.
api.reset();
camera.position.set(0,0,0);
const cameraWorld = new Vector3(0,0,0);
camera.getWorldPosition = out => out.copy(cameraWorld);
camera.getWorldQuaternion = out => out.copy(camera.quaternion);
for(let n=0;n<9;n++)frame();
api.beginFrame(context());
assert.equal(covered.visible,false,'stable world-camera occlusion can hide a covered NPC');
api.endFrame();
cameraWorld.set(2,0,0);
api.beginFrame(context());
assert.equal(covered.visible,true,'parented camera movement instantly invalidates stale hidden-state');
api.endFrame();

// The original culler reset its movement anchor EVERY frame. Repeated tiny
// steps/rotations therefore accumulated into a large view change without
// invalidating a previously hidden NPC. Keep the comparison anchored.
function rehideCovered(){
  api.reset();
  cameraWorld.set(0,0,0);
  camera.quaternion = new Quaternion();
  covered.position.set(10,0,0);
  camera.projectionMatrix.elements[0] = 1;
  for(let i=0;i<9;i++)frame();
  api.beginFrame(context());
  assert.equal(covered.visible,false,'fixture establishes a conservatively hidden actor');
  api.endFrame();
}
rehideCovered();
for(const x of [.25,.5]){
  cameraWorld.set(x,0,0); api.beginFrame(context());
  assert.equal(covered.visible,false,'small cumulative camera steps retain recently confirmed occlusion');
  api.endFrame();
}
cameraWorld.set(.75,0,0); api.beginFrame(context());
assert.equal(covered.visible,true,'total camera displacement wakes NPC despite small individual steps');
api.endFrame();

rehideCovered();
for(const degrees of [3,6]){
  camera.quaternion=new Quaternion(0,Math.sin(degrees*Math.PI/360),0,Math.cos(degrees*Math.PI/360));
  api.beginFrame(context());
  assert.equal(covered.visible,false,'subthreshold view turns can retain confirmed cover');
  api.endFrame();
}
camera.quaternion=new Quaternion(0,Math.sin(12*Math.PI/360),0,Math.cos(12*Math.PI/360));
api.beginFrame(context());
assert.equal(covered.visible,true,'small incremental view turns must eventually invalidate occlusion');
api.endFrame();

rehideCovered();
for(const x of [10.16,10.32]){
  covered.position.set(x,0,0);
  api.beginFrame(context());
  assert.equal(covered.visible,false,'minor actor displacement keeps old conservative query result');
  api.endFrame();
}
covered.position.set(10.48,0,0);
api.beginFrame(context());
assert.equal(covered.visible,true,'accumulated slow NPC steps invalidate old hidden state');
api.endFrame();

rehideCovered();
camera.projectionMatrix.elements[0]=1.08;
api.beginFrame(context());
assert.equal(covered.visible,true,'mobile resize, zoom or FOV change wakes previously hidden NPC');
api.endFrame();

// A detached player camera may stand inside the actor's expanded GPU proxy
// even when the PLAYER is far away. Test that the proxy is never submitted
// from inside itself, where own/deeper depth could cause a false negative.
api.reset(); cameraWorld.set(10,0,0); covered.position.set(10,0,0);
const queryCountBeforeNear=nextQuery;
for(let i=0;i<4;i++)frame();
assert.equal(nextQuery,queryCountBeforeNear,'free camera inside proxy cannot submit a self-occluding actor query');
api.beginFrame(context());
assert.equal(covered.visible,true,'in-proxy free camera always renders this NPC');
api.endFrame();
cameraWorld.set(0,0,0);

// Cliff edges and raised walkable mini-plateaus use the same 3D depth test as
// any other opaque terrain. These fixture probes verify elevated and below-
// ledge ACTORS participate, not real-GPU depth or exact plateau triangles.
api.reset();
const elevated=makeRoot(11,'upper_plateau'); elevated.position.y=8;
const lower=makeRoot(12,'below_ledge'); lower.position.y=-8;
walkers.push({root:elevated,area:'town'},{root:lower,area:'town'});
for(let i=0;i<9;i++)frame();
api.beginFrame(context());
assert.equal(elevated.visible,false,'fully covered upper-plateau NPC follows the 3D depth query');
assert.equal(lower.visible,false,'fully covered below-ledge NPC follows the same 3D depth query');
api.endFrame();
walkers.pop();walkers.pop();
assert.equal(elevated.visible,true,'elevated NPC root is restored after the world render');
assert.equal(lower.visible,true,'below-ledge NPC root is restored after the world render');
api.reset();

// Rebuilding the same town/plateau scene changes static occluder geometry.
// Invalidate the old hidden decision even if camera, area string and NPC
// position remain identical.
rehideCovered();
const freshScene=new Scene();
const owned=[nearRoot,covered,offscreen,idleBandit,chaseBandit];
for(const root of owned)root.parent=freshScene;
visualScene=freshScene;
api.beginFrame(context());
assert.equal(covered.visible,true,'new scene containing changed cliff/plateau geometry wakes hidden actor');
api.endFrame();
visualScene=rootScene;
for(const root of owned)root.parent=rootScene;
api.reset();

const previouslyHidden={isObject3D:true,visible:false,parent:rootScene,position:new Vector3(3,0,0)};
walkers.push({root:previouslyHidden,area:'town'});
api.beginFrame(context()); api.endFrame();
assert.equal(previouslyHidden.visible,false,'gameplay-owned invisibility is never overwritten');

const status=api.snapshot(); // Mobile Performance diagnostics can surface this without devtools.
assert(status.tracked>=4 && status.enabled && status.gpuAvailable,'tracked/available counts exported');
api.setGpuEnabled(false);
const noGpu=frame();
assert.equal(api.snapshot().gpuAvailable,false,'WebGL1/disabled GPU never hides covered in-frustum rigs');
assert.equal(covered.visible,true,'GPU-disabled fallback renders all in-frustum actors');
assert.equal(noGpu.frustumHidden,1,'GPU-disabled fallback retains robust camera-frustum culling');

// Renderer-only corpse culling uses the live CreatureDeath registry, not the hostile list.
const ownedCorpses = new Set(); // Test corpses read by the real death-module accessor.
const deathWindow = {}; // Isolates the death owner from the existing Three.js fixture.
new Function('window',deathCode)(deathWindow);
assert.equal(deathWindow.CreatureDeath.getCorpseObjects(),null,'uninitialized death registry is optional');
deathWindow.CreatureDeath.init({corpseObjects:ownedCorpses});
assert.equal(deathWindow.CreatureDeath.getCorpseObjects(),ownedCorpses,'same canonical registry instance');
win.CreatureDeath=deathWindow.CreatureDeath;
const corpseRootNear=makeRoot(1,'loot_near'); // Keeps nearby interaction partners visible.
const corpseRootCovered=makeRoot(11,'loot_covered'); // Exercises a covered in-frustum body.
const corpseRootOffscreen=makeRoot(25,'loot_offscreen'); // Exercises offscreen full-rig suppression.
const corpseMarker=makeRoot(25,'retired_marker'); // Retired presentation must not be whole-actor culled.
const dyingRoot=makeRoot(25,'dying_animation'); // Animated death is exempt.
const otherAreaRoot=makeRoot(25,'other_area'); // Bodies outside the map are exempt.
const hiddenCorpseRoot=makeRoot(25,'gameplay_hidden'); // Gameplay invisibility remains authoritative.
hiddenCorpseRoot.visible=false;
const detachedCorpseRoot=makeRoot(25,'not_in_scene'); // No guessing nested rig transforms.
detachedCorpseRoot.parent=null;
const body=(root,flags={})=>({areaId:'town',state:'corpse',health:0,avatarRef:{group:root},...flags}); // Corpse fixture factory.
const nearBody=body(corpseRootNear); // Near-body loot-visibility case.
const coveredBody=body(corpseRootCovered); // GPU occlusion and marker-switch case.
for(const c of [nearBody,coveredBody,body(corpseRootOffscreen),
  body(corpseMarker,{avatarRef:{group:corpseMarker,isCorpseMarker:true},_banditCorpseRetired:true}),
  body(dyingRoot,{state:'dying'}),body(otherAreaRoot,{areaId:'dungeon'}),
  body(hiddenCorpseRoot),body(detachedCorpseRoot)])ownedCorpses.add(c);
api.beginFrame(context());
let corpseSnapshot=api.snapshot(); // Mobile debug counters distinguish corpse visibility savings.
assert.equal(corpseSnapshot.corpseCandidates,3,'only active scene-owned full visible settled bodies qualify');
assert.equal(corpseSnapshot.corpseFrustumHidden,1,'offscreen corpse skips all world render passes');
assert.equal(corpseRootNear.visible,true,'nearby body remains drawable for looting');
assert.equal(corpseRootCovered.visible,true,'WebGL-disabled in-frustum body is visible');
assert.equal(corpseRootOffscreen.visible,false,'distant offscreen body is hidden during render');
for(const root of [corpseMarker,dyingRoot,otherAreaRoot,detachedCorpseRoot])
  assert.equal(root.visible,true,'unmanaged corpse presentation stays untouched');
assert.equal(hiddenCorpseRoot.visible,false,'gameplay-hidden rig remains hidden');
api.endFrame();
assert.equal(corpseRootOffscreen.visible,true,'corpse rig is restored before simulation');
assert.equal(hiddenCorpseRoot.visible,false,'restore does not override pre-existing invisibility');
api.setGpuEnabled(true);
for(let i=0;i<9;i++){api.beginFrame(context());api.probeAfterBase();api.endFrame();}
api.beginFrame(context());
corpseSnapshot=api.snapshot();
assert.equal(corpseRootCovered.visible,false,'GPU depth query hides covered full-rig corpse');
assert(corpseSnapshot.corpseOccludedHidden>=1,'diagnostics count covered corpse rigs');
assert.equal(corpseRootNear.visible,true,'nearby lootable body never becomes GPU-hidden');
api.endFrame();
coveredBody._banditCorpseRetired=true;coveredBody.avatarRef.isCorpseMarker=true;
api.beginFrame(context());
assert.equal(corpseRootCovered.visible,true,'retired corpse marker is excluded');
assert.equal(api.snapshot().corpseCandidates,2,'retired body no longer consumes query work');
api.endFrame();
coveredBody._banditCorpseRetired=false;coveredBody.avatarRef.isCorpseMarker=false;
nearBody.health=10;
api.beginFrame(context());
assert.equal(api.snapshot().corpseCandidates,2,'reviving actor is no longer treated as corpse');
assert.equal(corpseRootNear.visible,true,'revived body appears before combat rendering resumes');
api.endFrame();nearBody.health=0;
win.CreatureDeath=null; // Optional death-module integration fails open.
api.beginFrame(context());
assert.equal(api.snapshot().corpseCandidates,0,'missing registry cannot hide any corpses');
api.endFrame();win.CreatureDeath=deathWindow.CreatureDeath;

// Populate many independently tracked actors and rotate queries over them.
api.setGpuEnabled(true);
api.reset();cameraWorld.set(0,0,0);camera.position.set(0,0,0);
camera.quaternion=new Quaternion();visualScene=rootScene;
const crowd=Array.from({length:64},(_,i)=>({root:makeRoot(11,'crowd_'+i),area:'town'})); // All fit the frustum and are outside the near exemption.
for(let i=0;i<30;i++){
  api.beginFrame({...context(),walkers:crowd,hostiles:[]});
  api.probeAfterBase();api.endFrame();
  assert(api.snapshot().proxySlots<=8,'proxy slots are bounded across round-robin reuse');
  assert(crowd.every(w=>w.root.visible),'crowd visibility is restored');
}
assert.equal(api.snapshot().proxySlots,8,'crowd fills but cannot expand the pool');
assert(api.snapshot().tracked>=64,'query history still belongs to each actor');
api.reset();
api.setGpuEnabled(true);
forcedFailure=true;
api.beginFrame(context());
api.probeAfterBase();
api.endFrame();
forcedFailure=false;
assert(api.snapshot().gpuError,'unexpected WebGL render failure fails open permanently');
assert.equal(currentQuery,null,'exception recovery closes the active WebGL query before normal rendering resumes');
assert.equal(covered.visible,true,'query error restores every NPC visual immediately');
api.setEnabled(false);
assert.equal(api.snapshot().tracked,0,'disabled mode releases all historical actor states');
console.log('Actor occlusion: NPC+hostile frustum, delayed GPU occlusion, camera wakeup, state restoration and WebGL fail-open passed.');

 // GPU results can outlive their borrowed mesh, and draw order need not match slot order.
{
  const isolated={THREE};new Function('window',queriesCode)(isolated);new Function('window',code)(isolated);
  const owner=isolated.ActorRenderOcclusion;
  let tick=0,submitted=0;
  function delayedContext(allVisible=false){
    const pending=new Set(); // Verify every query stays owned by its creating context.
    return {pending,active:null,ANY_SAMPLES_PASSED_CONSERVATIVE:50,QUERY_RESULT_AVAILABLE:100,QUERY_RESULT:101,
      createQuery(){const q={readyAt:Infinity,passed:false};pending.add(q);return q;},
      beginQuery(_,q){assert(pending.has(q)&&!this.active);this.active=q;},
      endQuery(){assert(this.active);this.active.readyAt=tick+5;this.active=null;},
      getQueryParameter(q,key){assert(pending.has(q));if(key===100)return tick>=q.readyAt;assert(tick>=q.readyAt,'never synchronously read an unavailable query');return q.passed;},
      deleteQuery(q){assert(pending.delete(q),'only the creating context retires each query once');},
      allVisible};
  }
  let gpu=delayedContext();
  const originalGpu=gpu;
  const delayedRenderer={capabilities:{isWebGL2:true},autoClear:true,shadowMap:{autoUpdate:true},getContext:()=>gpu,
    render(scene){
      assert(scene.children.length<=8);
      for(const mesh of [...scene.children].reverse())if(mesh.visible){
        mesh.onBeforeRender();
        assert(gpu.active,'slot must bind the selected actor query before its draw');
        gpu.active.passed=gpu.allVisible||mesh.position.x>=11;
        submitted++;mesh.onAfterRender();assert.equal(gpu.active,null);
      }
    }};
  const mixed=Array.from({length:64},(_,i)=>({root:makeRoot(i%2?12:10,'delayed_'+i),area:'town'}));
  const args={...context(),renderer:delayedRenderer,scene:rootScene,walkers:mixed,hostiles:[]};
  cameraWorld.set(0,0,0);camera.quaternion=new Quaternion();
  for(tick=0;tick<140;tick++){
    owner.beginFrame(args);
    if(tick>80)for(const [i,w] of mixed.entries())assert.equal(w.root.visible,i%2===1,'delayed mixed answers must follow actor identity, not slot');
    owner.probeAfterBase();owner.endFrame();
  }
  assert(submitted>64);
  assert(originalGpu.pending.size>0,'context switch occurs with unresolved queries');
  gpu=delayedContext(true);
  owner.beginFrame(args);
  assert.equal(originalGpu.pending.size,0,'context switch retires old pending queries');
  assert(mixed.every(w=>w.root.visible),'context switch wakes actors immediately');
  owner.probeAfterBase();owner.endFrame();
  for(let i=0;i<12;i++){tick++;owner.beginFrame(args);assert(mixed.every(w=>w.root.visible));owner.probeAfterBase();owner.endFrame();}
  owner.reset();
  assert.equal(gpu.pending.size,0,'reset retires all new-context queries');
  assert.equal(owner.snapshot().queriesPending,0);
  assert.equal(owner.snapshot().proxySlots,8);
}
console.log('Delayed actor query ownership, mixed answers, reordered draws and context replacement passed.');
