'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
let clockListener; // Production subscription receives actual clock restore records.
let area='map_northern_cliffs',hour=100,cycle=1,scene;
function freshScene(){return {add(g){g.parent=this;},remove(g){g.parent=null;}};}
scene=freshScene();
// Only presentation primitives are stubbed; actual candidate selection, spawning and clock logic run.
class Group{constructor(){this.userData={};this.position={set(){}};this.scale={setScalar(){}};}add(){} traverse(){}}
class Mesh{constructor(){this.rotation={};this.material={};}}
const THREE={Group,Mesh,RingGeometry:class{},MeshBasicMaterial:class{},DoubleSide:1};
const window={THREE,FishCatalog:{buildFishingDefs:()=>({northernCliffs:[{}]})},CalendarSystem:{getAbsoluteGameHour:()=>hour,tothalCycle:()=>cycle,onClockAdvance:fn=>{clockListener=fn;return()=>{clockListener=null;};}},RuntimeFrameScheduler:{register(){}},Fishing:{init(){},beginCast(){}}};
const hook='  hookFishingAssignment();',source=fs.readFileSync('docs/js/fishing-events.js','utf8').replace(hook,'  window.__clockTest={updateFrenzyClock,frenzyAreas,frenzyState};\n'+hook);
const fixedMath=Object.create(Math);fixedMath.random=()=>.5;
vm.runInNewContext(source,{window,performance:{now:()=>1000},Math:fixedMath,console});
window.Fishing.init({getCurrentArea:()=>area,getActiveScene:()=>scene,playerMesh:{position:{x:3,z:3}},
  getActiveTileAt:(c,r)=>c===3&&r===3?{type:'river'}:{type:'grass'},getReticleTile:()=>({col:3,row:3})});
const api=window.__clockTest,debug=window.FishingFeatureDebug;
api.updateFrenzyClock(.1);
assert.equal(api.frenzyAreas.size,4,'all four authored regions get clock deadlines before visitation');
assert(debug.forceFrenzy());
const first=debug.status().frenzy,originalMarker=api.frenzyState.event.tiles[0].group;
area='town';scene=freshScene();hour=100.5;api.updateFrenzyClock(.1);
assert.equal(debug.status().frenzy,null);
assert.equal(originalMarker.parent,null,'leaving disposes the old marker, not the logical event');
area='map_northern_cliffs';scene=freshScene();hour=101;api.updateFrenzyClock(.1);
const returned=debug.status().frenzy;
assert.deepEqual(returned.tiles,first.tiles);
assert.equal(returned.remainingHours,1,'elapsed offscreen time reduces an existing frenzy');
assert.notEqual(api.frenzyState.event.tiles[0].group,originalMarker,'only new presentation is created');
area='town';hour=101.5;api.updateFrenzyClock(.1);
area='map_northern_cliffs';scene=freshScene();hour=103;api.updateFrenzyClock(.1);
assert.equal(debug.status().frenzy,null,'expired event cannot be resurrected by returning');
hour=128;api.updateFrenzyClock(.1);
assert(debug.status().frenzy,'multi-day clock skip advances cooldown');
cycle=2;hour=129;api.updateFrenzyClock(.1);
assert.equal(debug.status().frenzy,null,'new generation cannot retain stale patch coordinates');
console.log('Frenzy world clock: unvisited timers, re-entry continuity, elapsed absence and generation reset passed');

// Debug force works before the next animation tick and follows the changed clock epoch.
hour=140;assert(debug.forceFrenzy());
const preRestore=debug.status().frenzy.remainingHours;
hour+=24;clockListener({kind:'restore',from:{day:5,time01:.5},to:{day:6,time01:.5}});
api.updateFrenzyClock(.1);
assert.equal(debug.status().frenzy.remainingHours,preRestore,'forward debug clock restore does not expire a live frenzy');
hour-=48;clockListener({kind:'restore',from:{day:6,time01:.5},to:{day:4,time01:.5}});
api.updateFrenzyClock(.1);
assert.equal(debug.status().frenzy.remainingHours,preRestore,'backward restore preserves rather than re-rolls a patch');
