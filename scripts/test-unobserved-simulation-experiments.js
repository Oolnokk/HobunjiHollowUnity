'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,'../docs/js/dev-testing-switchbox.js'),'utf8');
const game = fs.readFileSync(path.join(__dirname,'../docs/game.js'),'utf8');

// A deterministic view boundary at world X=0. This exercises the actual gate,
// including its conservative sphere, without needing a browser or WebGPU.
function boot(stored = {}, dev = true) {
  let players = 1, reloads = 0;
  const storage = new Map([['hobunji_dev_switchbox_v1',JSON.stringify(stored)],['hobunjiDevMode',dev?'1':'0']]);
  class Vector3 { set(x,y,z) { Object.assign(this,{x,y,z}); return this; } }
  class Sphere { constructor(center,radius) { Object.assign(this,{center,radius}); } }
  class Matrix4 { multiplyMatrices(a,b) { this.side=a.side; return this; } }
  class Frustum {
    setFromProjectionMatrix(m) { this.side=m.side; return this; }
    intersectsSphere(s) { return this.side*s.center.x+s.radius>=0; }
  }
  const w={localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    ActorRegistry:{playerCount:()=>players},THREE:{Vector3,Sphere,Matrix4,Frustum}};
  const doc={readyState:'loading',body:null,addEventListener(){}};
  new Function('window','document','location',source)(w,doc,{reload(){reloads++;}});
  return {api:w.DevTestingSwitchbox,setPlayers:n=>{players=n;},reloads:()=>reloads};
}
const camera={projectionMatrix:{side:1},matrixWorldInverse:{},updateMatrixWorld(){}};
const player={x:0,y:0};
const actor=(x,other={})=>({areaId:'forest',x:x*32,y:0,halfHeight:1,...other});
const walker=(x,area='forest')=>({area,root:{position:{x,y:0,z:0}}});
const begin=(api,kind='hostile',cam=camera)=>api.beginVisibilityExperiment(kind,cam,player,'forest',32,()=>1);
let b=boot();
assert.equal(begin(b.api),null,'default path does no diagnostic work');
assert.equal(b.api.flags.freezeRadiusTiles,12);
assert.equal(b.api.applyFlags({...b.api.flags,freezeRadiusTiles:18}),true);
assert.equal(b.reloads(),1);
assert.equal(b.api.applyFlags({...b.api.flags,freezeRadiusTiles:18}),false);
assert.equal(boot({freezeRadiusTiles:-9}).api.flags.freezeRadiusTiles,0);
assert.equal(boot({freezeRadiusTiles:300}).api.flags.freezeRadiusTiles,256);
assert.equal(boot({freezeRadiusTiles:'invalid'}).api.flags.freezeRadiusTiles,12);
b=boot({freezeOffscreenHostiles:true,freezeRadiusTiles:12});
let gate=begin(b.api);
assert.equal(gate(actor(-20)),true);
assert.equal(gate(actor(-12)),false,'exact radius is protected');
assert.equal(gate(actor(20)),false,'far but visible');
assert.equal(gate(actor(-20,{avatarRef:{group:{position:{x:20,y:1,z:0}}}})),false,'lagging visible rig');
assert.equal(gate(actor(-20,{isCompanion:true})),false);
assert.equal(gate(actor(-20,{areaId:'elsewhere'})),false);
assert.equal(gate(actor(-20,{def:{isFlyingSpecies:true}})),false,'unknown airborne height');
camera.projectionMatrix.side=-1;
gate=begin(b.api);
assert.equal(gate(actor(-20)),false,'wake on camera reversal');
assert.equal(gate(actor(20)),true);
camera.projectionMatrix.side=1;
assert.equal(begin(b.api,'hostile',null)(actor(-20)),false,'unknown view fails open');
b.setPlayers(2);
assert.equal(begin(b.api),null,'co-op disabled');
assert.equal(begin(boot({freezeOffscreenHostiles:true},false).api),null,'dev mode required');
b=boot({freezeOffscreenCombat:true,freezeRadiusTiles:10});
gate=begin(b.api);
assert.equal(gate(actor(-20,{state:'idle'})),false);
assert.equal(gate(actor(-20,{state:'chase'})),true);
assert.equal(gate(actor(-20,{targetCreature:{}})),true);
assert.equal(gate(actor(20,{state:'chase'})),false);
b=boot({freezeOffscreenCombat:true,freezeOffscreenHostiles:true});
assert.equal(begin(b.api)(actor(-20,{state:'idle'})),true,'broader switch wins');
b=boot({freezeDistantHostiles:true,freezeRadiusTiles:10});
assert.equal(begin(b.api,'hostile',null)(actor(20)),true,'distance-only deliberately ignores view');
b=boot({freezeOffscreenNpcs:true,freezeOffAreaNpcs:true,freezeRadiusTiles:12});
gate=begin(b.api,'npc');
assert.equal(gate(walker(-20)),true);
assert.equal(gate(walker(20)),false);
assert.equal(gate(walker(0,'other')),true);
assert.equal(gate({...walker(-20),_familyBabyFollowing:true}),false);
assert.equal(b.api.visibilitySnapshot().lastNpcSkipped,2);
assert.equal(b.api.visibilitySnapshot().offAreaNpcSkipped,1);
assert.match(game,/if \(skipUnobservedHostile\?\.\(c\)\) \{\s*c\._farWildlifeAiAccumS = 0;/);
assert.match(game,/if \(skipUnobservedWalker\?\.\(w\)\) \{[\s\S]*?w\._offAreaLogicalLease = null;[\s\S]*?continue;[\s\S]*?OffAreaNpcTick\.logicalStep\(w\)/);
console.log('Unobserved simulation experiments passed');
