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
  return {api:w.DevTestingSwitchbox,window:w,setPlayers:n=>{players=n;},reloads:()=>reloads};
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
// Render-only mode must never enable a simulation freeze.
b=boot({renderOnlyOffscreenActors:true,freezeRadiusTiles:12});
assert.equal(begin(b.api),null);
assert.equal(begin(b.api,'npc'),null);
const scene = {};
const root = (x,visible=true,parent=scene)=>({position:{x,y:1,z:0},visible,parent});
const attackMote=root(-20), trailRoot=root(-20), deathRoot=root(-20);
const weapon=root(-20), holstered=root(-20,false), flask=root(-20), npcWeapon=root(-20), afterimage=root(-20), heavy=root(-20), chargeGhost=root(-20);
const enemy=actor(-20,{avatarRef:{group:root(-20)},groundShadow:root(-20),_ringHud:root(-20),
  _banditToolHolder:weapon,_banditRangedToolHolder:holstered,_banditFlaskToolHolder:flask,
  _animalAttack:{state:{},def:{visitParticleRoots(_state,visit){visit(attackMote);}}}});
const near=actor(-5,{avatarRef:{group:root(-5)}});
const visible=actor(20,{avatarRef:{group:root(20)}});
const hidden=actor(-20,{avatarRef:{group:root(-20,false)}});
const npc={...walker(-20),root:root(-20)};
const foreign=actor(-20,{avatarRef:{group:root(-20,true,{})}});
b.api.prepareVisualExperiment(camera,player,'forest',32,()=>1);
assert.equal(b.api.isUnobservedVisualActor(enemy),true);
assert.equal(b.api.skipUnobservedVfx(enemy),true);
assert.equal(b.api.skipUnobservedVfx(near),false);
assert.equal(b.api.skipUnobservedVfx(visible),false);
assert.equal(b.api.skipUnobservedVfx(actor(-20,{isCompanion:true})),false);
assert.equal(enemy.avatarRef.group.visible,true,'simulation never changes visual visibility');
// Mock the existing detached-effect owners, not a scene-wide traversal.
b.window.Combat={visitUnobservedMeleeTrailRoots(gate,visit){if(gate(enemy))visit(trailRoot);}};
b.window.CreatureDeath={visitUnobservedSprayRoots(gate,visit){if(gate(enemy))visit(deathRoot);}};
b.window.NpcHeldEquipment={visitOwnedRenderRoots(w,visit){if(w===npc)visit(npcWeapon);}};
b.window.HobunjiDodgeFeedback={visitUnobservedAfterimageRoots(gate,visit){if(gate(enemy))visit(afterimage);}};
b.window.Combat.heavyTelegraphVisuals={visitUnobservedRoots(gate,visit){if(gate(enemy))visit(heavy);}};
b.window.Combat.counterShieldAuthoredVisuals={visitUnobservedTrailRoots(gate,visit){if(gate(enemy))visit(chargeGhost);}};
const restore=b.api.suspendVisualExperiment(scene,[enemy,near,visible,hidden,foreign],[npc]);
assert.equal(enemy.avatarRef.group.visible,false);
assert.equal(enemy.groundShadow.visible,false);
assert.equal(enemy._ringHud.visible,false);
assert.equal(npc.root.visible,false);
assert.equal(near.avatarRef.group.visible,true);
assert.equal(visible.avatarRef.group.visible,true);
assert.equal(foreign.avatarRef.group.visible,true);
assert.equal(b.api.visibilitySnapshot().lastVisualActorsHidden,2);
assert.equal(b.api.visibilitySnapshot().visualRootsHidden,13);
for (const node of [weapon,flask,npcWeapon,afterimage,heavy,chargeGhost]) assert.equal(node.visible,false);
assert.equal(holstered.visible,false);
assert.equal(attackMote.visible,false);
assert.equal(trailRoot.visible,false);
assert.equal(deathRoot.visible,false);
restore();
for (const node of [weapon,flask,npcWeapon,afterimage,heavy,chargeGhost]) assert.equal(node.visible,true);
assert.equal(holstered.visible,false);
assert.equal(attackMote.visible,true);
assert.equal(trailRoot.visible,true);
assert.equal(deathRoot.visible,true);
assert.equal(enemy.avatarRef.group.visible,true);
assert.equal(enemy.groundShadow.visible,true);
assert.equal(enemy._ringHud.visible,true);
assert.equal(npc.root.visible,true);
assert.equal(hidden.avatarRef.group.visible,false,'authored visibility preserved');
// A failed effect owner cannot leak a temporarily hidden root into simulation.
b.window.Combat.visitUnobservedMeleeTrailRoots=()=>{throw Error('fixture render error');};
let failed=false;
try { b.api.suspendVisualExperiment(scene,[enemy],[npc]); } catch (_) { failed=true; }
assert.equal(failed,true);
assert.equal(enemy.avatarRef.group.visible,true);
assert.equal(attackMote.visible,true);
assert.equal(npc.root.visible,true);
assert.equal(weapon.visible,true);
assert.equal(npcWeapon.visible,true);
delete b.window.Combat;
camera.projectionMatrix.side=-1;
b.api.prepareVisualExperiment(camera,player,'forest',32,()=>1);
assert.equal(b.api.isUnobservedVisualActor(enemy),false,'current camera wakes the actor');
assert.equal(b.api.isUnobservedVisualActor(visible),true);
camera.projectionMatrix.side=1;
b.api.prepareVisualExperiment(camera,player,'forest',32,()=>1,true);
assert.equal(b.api.isUnobservedVisualActor(enemy),false,'scripted views fail open');
b.setPlayers(2);
b.api.prepareVisualExperiment(camera,player,'forest',32,()=>1);
assert.equal(b.api.suspendVisualExperiment(scene,[enemy],[npc]),null,'co-op disabled');
console.log('Unobserved simulation experiments passed');
