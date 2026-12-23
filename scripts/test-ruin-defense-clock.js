#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const read=p=>fs.readFileSync(p,'utf8');
const game=read('docs/game.js');
assert.match(game,/function updateHostiles\(dt\)\s*\{\s*if \(_areaScopeDepth === 0\) window\.RuinEncounters\?\.tick\?\.\(dt\)/,'the real hostile simulation supplies the encounter step');
assert(!read('docs/js/ruin-encounters.js').includes("RuntimeFrameScheduler.register('ruin-encounters'"),'there must not be a second raw-frame clock');
class Vec {
  constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
  clone(){return new Vec(this.x,this.y,this.z);}
  copy(v){Object.assign(this,v);return this;}
  add(v){this.x+=v.x;this.y+=v.y;this.z+=v.z;return this;}
  multiply(v){this.x*=v.x;this.y*=v.y;this.z*=v.z;return this;}
}
class Quat {clone(){return new Quat();}copy(){return this;}multiply(){return this;}setFromEuler(){return this;}}
class Color {lerp(){return this;}}
const THREE={Vector3:Vec,Quaternion:Quat,Euler:class {},Color,MathUtils:{lerp:(a,b,t)=>a+(b-a)*t}};
let wallTime=0;
const frames=[]; // Deliberately independent of the encounter's simulation clock.
const window={};
const slideStarts=[],slideStops=[],activeSlides=new Set(); // The real audio adapter is idempotent per pedestal across encounter start and stop.
window.RuinInteractionAudio={
  startPedestalSlide(object){if(!object||activeSlides.has(object))return false;activeSlides.add(object);slideStarts.push(object);return true;},
  stopPedestalSlide(object){if(!activeSlides.has(object))return false;activeSlides.delete(object);slideStops.push(object);return true;},
};
const context={window,THREE,performance:{now:()=>wallTime},requestAnimationFrame:fn=>frames.push(fn)};
vm.createContext(context);
for(const path of ['docs/js/furniture-puzzle-properties.js','docs/js/furniture-puzzle-runtime.js','docs/js/ruin-encounters.js'])vm.runInContext(read(path),context);
const map='defense-test',P=window.FurniturePuzzleRuntime,RE=window.RuinEncounters;
const node={userData:{},position:new Vec(),quaternion:new Quat(),scale:new Vec(1,1,1)};
let held=null;
window.AuthoredFurniture={createSurfaceAnchor:()=>({})};
window.Shattercasks={
  heldBurdenInfo:()=>held,
  placeHeldBurdenOnSurface(anchor){const payload={...held,group:{parent:anchor,position:new Vec(5,0,5)}};held=null;return payload;},
  retrievePlacedBurden(payload){held=payload;payload.group.parent=null;return true;}
};
window.Combat={deps:{TILE:64,hostileObjects:new Set()}};
window.GridTileAccessors={getCurrentArea:()=>map};
const puzzle={role:'activator',behavior:'burdenPlate',requiredBurdenKind:'keyStatue',channel:'press',completionChannel:'done',motion:{durationSeconds:60,on:{position:{y:-1}}}};
assert(P.registerNode(map,{id:'plinth',puzzle,encounterDrivenPress:true},node));
const enc=RE.create({mapId:map,roomId:'room',objective:{plinthId:'plinth'}});
const insert=()=>{held={kind:'keyStatue',displayName:'Key Statue'};assert(P.interactBurdenPlate(map,'plinth').ok);};
const run=(ticks)=>{for(let i=0;i<ticks;i++)RE.tick(.1);};
insert();
assert.equal(slideStarts.length,1,'placing the key statue starts its one long stone slide');
RE.tick(.1); // Arms the encounter.
run(300);
assert(Math.abs(node.userData.puzzleProgress-.5)<1e-9);
assert(!node.userData.burdenPlateComplete);
assert.equal(slideStarts.length,1,'300 simulation ticks do not create 300 overlapping audio voices');
assert.equal(slideStops.length,0,'the slide stays audible while the statue is depressing the plinth');
wallTime=120000; // Simulate a long tab suspension without advancing the simulation.
for(const fn of frames.splice(0))fn(wallTime);
assert(!node.userData.burdenPlateComplete,'wall time alone cannot finish a defense');
RE.tick(30);
assert(enc.clock<30.2,'hitch time is bounded by the same encounter simulation step');
window.RuinRoomSystem={isRoomActive:()=>false};
RE.tick(.1);
assert.equal(node.userData.puzzleProgress,0);
assert.equal(slideStops.length,1,'leaving the challenge room stops the otherwise endless grinding');
assert.equal(enc.state,'waiting');
delete window.RuinRoomSystem;
RE.tick(.1);run(599);
assert(!node.userData.burdenPlateComplete,'re-entry requires the full new defense');
run(2);
assert(node.userData.burdenPlateComplete,'the authored completion flag is emitted only when simulation reaches 60 seconds');
assert.equal(slideStarts.length,2,'re-entry starts exactly one new grind for the fresh encounter attempt');
assert.equal(slideStops.length,2,'success stops the second slide exactly once, even after waiting through a suspended tab');
assert.equal(enc.state,'success');
assert.equal(P.burdenPlateButtons(map,'plinth')[0].allowed,false,'the seated statue offers no retrieve action');
assert.equal(P.interactBurdenPlate(map,'plinth').ok,false,'pressing again cannot lift the statue back off');
assert(node.userData.burdenPlatePayload,'statue stays on the plinth');
P.cancelBurdenPlate(map,'plinth');
insert(); // A quick re-seat during reversal must not reuse the previous progress.
assert.equal(slideStarts.length,3,'reseating starts one new loop rather than reusing a completed handle');
assert.equal(node.userData.puzzleProgress,0);
P.cancelBurdenPlate(map,'plinth');
assert.equal(slideStops.length,3,'retrieval and explicit cancel stop the active re-seated handle once');
assert.equal(P.advanceEncounterPress(map,'plinth',60),false,'canceled payload cannot complete later');
const ordinary={userData:{},position:new Vec(),quaternion:new Quat(),scale:new Vec(1,1,1)};
assert(P.registerNode(map,{id:'ordinary',puzzle:{...puzzle,motion:{durationSeconds:1}}},ordinary));
held={kind:'keyStatue',displayName:'Key Statue'};
assert(P.interactBurdenPlate(map,'ordinary').ok);
wallTime+=1500;
for(const fn of frames.splice(0))fn(wallTime);
assert(ordinary.userData.burdenPlateComplete,'ordinary plinths still use the authored animation');
assert.equal(slideStarts.length,4,'ordinary key-statue plinths get the same continuous recording');
assert.equal(slideStops.length,4,'ordinary authored animation ends its loop exactly when it completes');
P.unregisterNode(map,'ordinary');
P.clearMap(map);
assert.equal(slideStops.length,4,'teardown never replays or double-stops an already finished loop');
console.log('ruin defense simulation clock: ok');
