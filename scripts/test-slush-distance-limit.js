'use strict';
// Far Cloud Forest slush chunks are hidden for one world render and restored after; other zones, snow and owner-hidden chunks are untouched.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/slush-distance-limit.js', 'utf8');
const clock = { now: 0 };
const window = {};
vm.runInNewContext(source, { window, performance: { now: () => clock.now } });
const api = window.SlushDistanceLimit;

const chunk = (x0, z0) => ({ isMesh: true, visible: true, geometry: {
  boundingBox: { min: { x: x0, y: 0, z: z0 }, max: { x: x0 + 16, y: 1, z: z0 + 16 } },
  attributes: { position: { count: 300 } } } });
const near = chunk(0, 0), mid = chunk(64, 0), far = chunk(96, 96), ownerHidden = chunk(200, 0);
ownerHidden.visible = false;
const scene = { isScene: true, children: [] };
const root = { name: 'hobunji_environment_surface_micro_plateau_slush', visible: true, parent: scene,
  userData: { environmentSurfaceMode: 'slush' }, children: [near, mid, far, ownerHidden] };
scene.children.push(root);
const camera = { matrixWorld: { elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, 8,20,8,1] } };
const player = { x: 8, z: 8 };
const CF = 'map_southern_cloud_forest';

let release = api.suspendForRender(scene, camera, player, CF);
assert.equal(typeof release, 'function', 'a far chunk produces a restore');
assert.equal(near.visible, true, 'the player chunk stays drawn');
assert.equal(mid.visible, true, 'a chunk 56 tiles away stays inside the 64-tile default');
assert.equal(far.visible, false, 'a chunk beyond the limit is hidden for the render');
assert.equal(api.snapshot().hidden, 1);
assert.equal(api.snapshot().hiddenTriangles, 100);
release();
assert.equal(far.visible, true, 'restore brings the chunk back');
assert.equal(ownerHidden.visible, false, 'an owner-hidden chunk is never unhidden');

// Hysteresis: a hidden chunk returns only once it is inside limit minus 4 tiles.
api.setDistanceTiles(60);
release = api.suspendForRender(scene, camera, player, CF); // mid is 56 tiles away: drawn.
assert.equal(mid.visible, true); release?.();
api.setDistanceTiles(54);
release = api.suspendForRender(scene, camera, player, CF);
assert.equal(mid.visible, false, '56 > 54: hidden'); release?.();
api.setDistanceTiles(58);
release = api.suspendForRender(scene, camera, player, CF);
assert.equal(mid.visible, false, 'hysteresis keeps it hidden at 56 > 58 - 4'); release?.();
api.setDistanceTiles(61);
release = api.suspendForRender(scene, camera, player, CF);
assert.equal(mid.visible, true, '56 <= 61 - 4: shown again'); release?.();
assert.equal(api.setDistanceTiles(28), api.MIN_DISTANCE_TILES, 'clamped to the slider minimum');
api.setDistanceTiles(api.DEFAULT_DISTANCE_TILES);

// The camera near a chunk keeps it drawn (cutscene / free camera views).
const farCamera = { matrixWorld: { elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, 104,20,104,1] } };
release = api.suspendForRender(scene, farCamera, player, CF);
assert.equal(far.visible, true, 'a chunk near the camera is drawn'); release?.();

assert.equal(api.suspendForRender(scene, camera, player, 'map_northern_marsh'), null, 'other zones are untouched');
assert.equal(far.visible, true);
assert.equal(api.suspendForRender(scene, camera, player, CF, false), null, 'clear view does not cull slush');
assert.equal(far.visible, true);
root.userData.environmentSurfaceMode = 'snow';
clock.now += 1000;
assert.equal(api.suspendForRender(scene, camera, player, CF), null, 'snow is never limited');
root.userData.environmentSurfaceMode = 'slush';
api.setEnabled(false);
assert.equal(api.suspendForRender(scene, camera, player, CF), null, 'disabled: nothing hidden');
api.setEnabled(true);

// Wiring: the loader includes the module, the pipeline registers the scope, and Settings has the toggle + slider.
const loader = fs.readFileSync('docs/js/bootstrap/classic-groups/render.js', 'utf8');
assert(loader.includes('js/slush-distance-limit.js?v='), 'render group loads the module');
const pipeline = fs.readFileSync('docs/js/world-render-pipeline.js', 'utf8');
assert(/id: 'slush-distance-limit'[\s\S]{0,200}SlushDistanceLimit\?\.suspendForRender/.test(pipeline), 'render scope registered');
const settings = fs.readFileSync('docs/js/render-optimization-settings.js', 'utf8');
assert(/id: 'slushDistanceLimit'[\s\S]{0,900}slider:/.test(settings), 'settings toggle with slider');
console.log('slush distance limit: ok');


// Independent legacy and predicted instances: compare every render decision and restore.
{
  const create = predictive => {
    const w = {};
    vm.runInNewContext(source,{window:w,performance:{now:()=>0}});
    const s={isScene:true,children:[]};
    const r={name:'hobunji_environment_surface_micro_plateau_slush',visible:true,parent:s,
      userData:{environmentSurfaceMode:'slush'},children:[]};
    s.children.push(r);
    let revision=1;
    const add=(x,z)=>{const m=chunk(x,z);m.userData={environmentSurfaceMicroPlateau:true};r.children.push(m);return m;};
    for(let z=0;z<8;z++)for(let x=0;x<8;x++)add(x*16,z*16);
    w.EnvironmentSurfaceMicroPlateau={slushXZRevision:candidate=>candidate===r?revision:null};
    w.SlushDistanceLimit.setPredictiveEnabled(predictive);
    return {api:w.SlushDistanceLimit,s,r,mutate(){r.children.splice(5,1);add(45,45);revision++;}};
  };
  const a=create(false),b=create(true);
  const step=(px,pz,cx,cz)=>{
    const p={x:px,z:pz};
    const c={matrixWorld:{elements:[1,0,0,0,0,1,0,0,0,0,1,0,cx,20,cz,1]}};
    const ra=a.api.suspendForRender(a.s,c,p,CF),rb=b.api.suspendForRender(b.s,c,p,CF);
    assert.deepEqual(a.r.children.map(m=>m.visible),b.r.children.map(m=>m.visible),'exact decision parity');
    assert.equal(a.api.snapshot().hidden,b.api.snapshot().hidden);
    assert.equal(a.api.snapshot().hiddenTriangles,b.api.snapshot().hiddenTriangles);
    ra?.();rb?.();
    assert.deepEqual(a.r.children.map(m=>m.visible),b.r.children.map(m=>m.visible),'restore parity');
  };
  for(let i=0;i<300;i++){
    const px=i<40?8+i*.02:i<100?8+(i-40)*.6:i<160?120-(i-100)*1.5:((i*37)%113);
    const pz=i<160?8:((i*13)%119);
    step(px,pz,px+(i%7)*.1,pz+1);
    if(i===35)a.r.children[63].visible=b.r.children[63].visible=false;
    if(i===38)a.r.children[63].visible=b.r.children[63].visible=true;
    if(i===100){a.mutate();b.mutate();}
    if(i===120){a.api.setDistanceTiles(52);b.api.setDistanceTiles(52);}
  }
  assert(b.api.snapshot().predictiveReuses>0,'stable movement avoids decision scans');
  assert(b.api.snapshot().predictiveChecksAvoided>0);
  assert.equal(a.api.snapshot().predictiveReuses,0);
  // An independent camera crossing and exact thresholds.
  step(8,8,8,8);step(8,8,110,110);step(8,8,8,8);step(12,8,12,8);
  const p={x:8,z:8};
  const stale=b.api.suspendForRender(b.s,camera,p,CF);
  const live=b.api.suspendForRender(b.s,camera,p,CF);
  stale?.();
  assert(b.r.children.some(m=>!m.visible),'stale restore must not release the live scope');
  live?.();
  assert(b.r.children.every(m=>m.visible));
}


// Leaving the forest drops the proof even if the same scene later returns.
// Exceptions after earlier visibility writes must roll back immediately.
{
  const w={};
  vm.runInNewContext(source,{window:w,performance:{now:()=>0}});
  const a=w.SlushDistanceLimit;
  const s={isScene:true,children:[]};
  const r={name:'hobunji_environment_surface_micro_plateau_slush',visible:true,parent:s,
    userData:{environmentSurfaceMode:'slush'},children:[chunk(96,96),chunk(128,128)]};
  r.children.forEach(m=>m.userData={environmentSurfaceMicroPlateau:true});
  s.children.push(r);
  w.EnvironmentSurfaceMicroPlateau={slushXZRevision:()=>1};
  a.setPredictiveEnabled(true);
  a.suspendForRender(s,camera,player,CF)?.();
  a.suspendForRender(s,camera,player,CF)?.();
  const before=a.snapshot();
  assert(before.predictiveReuses>0);
  a.suspendForRender(s,camera,player,'farm');
  a.suspendForRender(s,camera,player,CF)?.();
  assert.equal(a.snapshot().predictiveScans,before.predictiveScans+1);
  const beforeClear=a.snapshot().predictiveScans;
  assert.equal(a.suspendForRender(s,camera,player,CF,false),null,'clear view invalidates the proof');
  a.suspendForRender(s,camera,player,CF)?.();
  assert.equal(a.snapshot().predictiveScans,beforeClear+1);
  // A getter failure while reusing a proven hidden list, after one prior write.
  Object.defineProperty(r.children[1].geometry,'attributes',{get(){throw Error('fixture failure');},configurable:true});
  assert.throws(()=>a.suspendForRender(s,camera,player,CF),/fixture failure/);
  assert(r.children.every(m=>m.visible),'failed scope restores previous writes');
  assert.equal(a.snapshot().scopeFailures,1);
  Object.defineProperty(r.children[1].geometry,'attributes',{value:{position:{count:300}},configurable:true});
  a.suspendForRender(s,camera,player,CF)?.();
  assert(r.children.every(m=>m.visible));
}
