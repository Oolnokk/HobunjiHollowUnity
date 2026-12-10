'use strict';
// Rescans follow WildernessChunks residency changes (not a timer), reuse scratch state, and drop records outside zones.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/wilderness-distance-cull.js', 'utf8');
const clock = { now: 0 };
class Box3 {
  constructor(min = { x: 0, y: 0, z: 0 }, max = { x: 0, y: 0, z: 0 }) { this.min = { ...min }; this.max = { ...max }; }
  copy(o) { this.min = { ...o.min }; this.max = { ...o.max }; return this; }
  applyMatrix4(m) { for (const p of [this.min, this.max]) { p.x += m.elements[12]; p.z += m.elements[14]; } return this; }
  isEmpty() { return false; }
}
let version = 1;
const window = {
  THREE: { Box3, Sphere: class {}, Object3D: function () {} },
  WildernessChunks: { residencyVersion: () => version },
};
vm.runInNewContext(source, { window, performance: { now: () => clock.now } });
const api = window.WildernessDistanceCull;
const mk = (name, x, userData = {}) => ({
  name, userData, children: [], visible: true, isMesh: true, frustumCulled: true, matrixWorld: { elements: [1,0,0,0,0,1,0,0,0,0,1,0,x,0,0,1] },
  geometry: { attributes: { position: { version: 0 } }, boundingBox: new Box3({ x: -1, y: 0, z: -1 }, { x: 1, y: 1, z: 1 }), computeBoundingBox() {} },
});
const scene = { name: 'zone', userData: {}, children: [], visible: true, isScene: true };
const chunk = { name: 'c', userData: { wildernessChunk: true }, children: [], visible: true, parent: scene };
scene.children.push(chunk);
const add = (m) => { m.parent = chunk; chunk.children.push(m); return m; };
add(mk('rock', 200));
const camera = { isCamera: true, matrixWorld: { elements: new Array(16).fill(0) }, updateMatrixWorld() {} };
const run = (opts = { isZone: true }) => { const r = api.suspendForRender(scene, camera, { x: 0, z: 0 }, opts); r?.(); };

run();
assert.equal(api.snapshot().scans, 1, 'first frame scans');
for (let i = 0; i < 20; i++) { clock.now += 100; run(); }
assert.equal(api.snapshot().scans, 1, 'no timer rescans while chunk residency is unchanged (2s)');
const late = add(mk('rock_late', 210)); // a chunk streamed in
version++;
clock.now += 100; run();
assert.equal(api.snapshot().scans, 2, 'residency change triggers one rescan');
assert.equal(api.snapshot().hidden, 2, 'newly streamed mesh is culled after the rescan');
version++; clock.now += 10; run();
assert.equal(api.snapshot().scans, 2, 'rapid residency churn is throttled to the minimum interval');
clock.now += 5100; run();
assert.equal(api.snapshot().scans, 3, 'throttled change is picked up once its interval passes');
clock.now += 5100; run();
assert.equal(api.snapshot().scans, 4, 'idle safety net rescans without a residency change');
run({ isZone: false });
clock.now += 10; run();
assert.equal(api.snapshot().scans, 5, 'leaving the zone drops the retained candidate record');
assert.equal(late.visible, true, 'restored after every frame');
// Batch membership changes are independent of chunk residency: the far mesh
// must be found and culled immediately rather than five seconds later.
const scansBeforeBatch = api.snapshot().scans;
const replacement = mk('zone_prop_render_batch', 210, { hobunjiZonePropBatch: true, hobunjiZonePropKind: 'furniture' });
replacement.parent = scene; scene.children.push(replacement);
scene.userData.hobunjiZonePropBatchRevision = 1;
run();
assert.equal(api.snapshot().scans, scansBeforeBatch + 1, 'new prop batch triggers immediate candidate rescan');
assert.equal(api.snapshot().hiddenBatch, 1, 'distant replacement batch is culled on the same render');
assert.equal(replacement.visible, true, 'render-only suppression restores the original visibility');

console.log('PASS wilderness distance cull rescan: residency-driven, batch invalidation, idle safety net');

// Observe actual cache eligibility, mutation invalidation, scene-local revisions and the independent full-scan deadline.
{
  for(const method of ['add','remove','clear'])window.THREE.Object3D.prototype[method]=Object.assign(()=>{},{__hobunjiStructureEpochWrapped:true});
  window.OutlineRenderPerformance={wildernessChunkTopologyNotifications:true};
  let localVersion=1;
  window.WildernessChunks.sceneResidencyVersion=()=>localVersion;
  for(let i=0;i<40;i++)add(mk('tree_branch',200+i));
  scene.userData.hobunjiZonePropBatchRevision++;
  run();
  const initial=api.snapshot();
  version++;clock.now+=300;run();
  assert.equal(api.snapshot().scans,initial.scans,'unrelated global change cannot rescan active scene');
  localVersion++;clock.now+=300;run();
  assert.equal(api.snapshot().rootReuses,initial.rootReuses+1,'unchanged sparse chunk reuses candidates');
  const fresh=add(mk('rock_fresh',230));
  api.noteSceneTopology(scene,chunk,'add',[fresh]);
  localVersion++;clock.now+=300;run();
  assert.equal(api.snapshot().rootScans,initial.rootScans+1,'attached descendant invalidates cached chunk');
  assert.equal(api.snapshot().hidden,4,'new candidate joins two rocks and the prop batch');
  fresh.userData.hobunjiNeverDistanceCull=true;
  localVersion++;clock.now+=300;run();
  assert.equal(api.snapshot().hidden,3,'revalidation excludes mutable no-cull flag without hiding uncertain geometry');
  scene.children.splice(scene.children.indexOf(chunk),1);chunk.parent=null;
  api.noteSceneTopology(scene,scene,'remove',[chunk]);
  const whileDetached=add(mk('rock_detached_add',240));
  scene.children.push(chunk);chunk.parent=scene;
  api.noteSceneTopology(scene,scene,'add',[chunk]);
  localVersion++;clock.now+=300;run();
  assert.equal(api.snapshot().hidden,4,'reattached root scans mutations made while detached');
  assert.equal(whileDetached.visible,true,'scope restored');
  const fullBefore=api.snapshot().fullScans;
  for(let i=0;i<12;i++){localVersion++;clock.now+=500;run();}
  assert.ok(api.snapshot().fullScans>fullBefore,'continuous churn cannot postpone the safety-net full scan');
}
{
  // Native ordinary geometry: shared position/version should be evaluated only once.
  class BufferGeometry {
    constructor(){this.attributes={position:{version:0}};this.boundingBox=new Box3({x:-1,y:0,z:-1},{x:1,y:1,z:1});this.computed=0;}
    computeBoundingBox(){this.computed++;}
  }
  window.THREE.BufferGeometry=BufferGeometry;
  const shared=new BufferGeometry();
  const a=add(mk('rock_shared_a',200)),b=add(mk('rock_shared_b',210));
  a.geometry=b.geometry=shared;
  api.noteSceneTopology(scene,chunk,'add',[a,b]);
  scene.userData.hobunjiZonePropBatchRevision++;run();
  assert.equal(shared.computed,1);
  shared.attributes.position.version++;run();
  assert.equal(shared.computed,2,'buffer revision refreshes shared box once, both mesh bounds update');
}

// Completed full prop bounds must not be rescanned immediately after publication.
{
  const holder={name:'zone_prop_render_batches',userData:{hobunjiZonePropBatchHolder:true},children:[],visible:true,parent:scene};
  scene.children.push(holder);
  const m=mk('zone_prop_render_batch',200,{hobunjiZonePropBatch:true,hobunjiZonePropKind:'tent'});m.parent=holder;holder.children.push(m);
  const attr=m.geometry.attributes.position;let computes=0;m.geometry.computeBoundingBox=()=>{computes++;};
  window.ZonePropRenderBatches={hasPreparedBounds:g=>g===m.geometry&&g.attributes.position===attr&&attr.version===0};
  scene.userData.hobunjiZonePropBatchRevision++;
  const before=api.snapshot().propPreparedBoxReuses;run();
  assert.equal(computes,0,'fresh certified bounds are used directly');assert.equal(api.snapshot().propPreparedBoxReuses,before+1);
  attr.version++;run();assert.equal(computes,1,'position mutation falls back to ordinary conservative bounds');
  attr.array=new Float32Array(3);run();assert.equal(computes,2,'backing-array replacement invalidates cached world bounds');
}
