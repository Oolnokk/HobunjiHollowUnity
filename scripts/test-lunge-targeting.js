#!/usr/bin/env node
'use strict';
const assert = require('assert');
globalThis.window = globalThis;
const T = require('../docs/js/targetables.js');
globalThis.Targetables = T;
const LT = require('../docs/js/lunge-targeting.js');

const probes = [];
globalThis.Combat = { meleeHit: (attacker, target, opts) => { probes.push({ id: target.id, opts }); return !!target.hit; } };
const player = { lungeDirX: 0, lungeDirY: -1, lungeAimPitch: 0.2, x: 0, y: 0 };
let hostiles = [], area = 'mapA';
LT.init({ player, getHostiles: () => hostiles, getCurrentArea: () => area });
const cone = { rangePx: 80, halfConeRad: 0.6 };
const reset = () => { probes.length = 0; };

// no cone, nothing to hit
assert.equal(LT.hasTargetInCone(null), false);
assert.equal(LT.hasTargetInCone(cone), false);

// hostiles behave exactly as the original game.js function did
hostiles = [{ id: 'dead', health: 0, areaId: 'mapA' }, { id: 'away', health: 5, areaId: 'mapB' }, { id: 'hidden', health: 5, areaId: 'mapA', _denHidden: true }, { id: 'live', health: 5, areaId: 'mapA', hit: true }];
reset();
assert.equal(LT.hasTargetInCone(cone), true);
assert.deepEqual(probes.map(p => p.id), ['live'], 'dead, other-area and hidden hostiles are skipped without a probe');
assert.deepEqual(probes[0].opts, { rangePx: 80, halfConeRad: 0.6, yaw: Math.atan2(-1, 0), pitch: 0.2, debug: false }, 'movement probes preserve geometry without writing debug colliders');

// with no hostile hit, only 'lungeStop' targetables count
hostiles = [{ id: 'live', health: 5, areaId: 'mapA', hit: false }];
T.clear();
T.register({ id: 'plain', scope: 'mapA', caps: [T.CAPS.BURDEN], hit: true });
reset();
assert.equal(LT.hasTargetInCone(cone), false, 'a burden without lungeStop does not stop a lunge: existing gameplay unchanged');
assert.deepEqual(probes.map(p => p.id), ['live'], 'and is never probed');
const rope = T.register({ id: 'rope-bomb', scope: 'mapA', caps: [T.CAPS.BURDEN, T.CAPS.LUNGE_STOP] });
rope.toActor().hit = true;
reset();
assert.equal(LT.hasTargetInCone(cone), true, 'opting in makes it stop the lunge like an enemy');
assert.deepEqual(probes.map(p => p.id), ['live', 'rope-bomb']);
assert.equal(probes[1].opts.debug, false, 'targetable probes do not spam debug colliders');
assert.equal(probes[1].opts.yaw, probes[0].opts.yaw);
area = 'mapB'; hostiles = [];
reset();
assert.equal(LT.hasTargetInCone(cone), false, 'a lunge-stop target in another map does not count');

// Lunge contact also commits the shared object AOE, once per lunge, not once per frame.
const impacts = [];
globalThis.Shattercasks = { sweepMelee: opts => impacts.push(opts) };
globalThis.CratePiles = { hasLungeTarget: () => true };
area = 'mapA'; hostiles = []; T.clear();
player.lunging = true;
player.lungeOriginMs = 1001;
assert.equal(LT.hasTargetInCone(cone), true, 'a crate inside the melee cone stops the lunge');
assert.equal(impacts.length, 1, 'crate contact invokes the existing destructible melee pass');
assert.equal(impacts[0].actor, player);
assert.equal(impacts[0].lungeContact, true);
assert.equal(impacts[0].targetBurden, null);
LT.hasTargetInCone(cone);
assert.equal(impacts.length, 1, 'repeated movement probes do not shatter a second crate');
player.lungeOriginMs = 1002;
LT.hasTargetInCone(cone);
assert.equal(impacts.length, 2, 'a new lunge may hit another crate');
globalThis.CratePiles.hasLungeTarget = () => false;
const suspended = { id: 'suspended' };
const hangingEntry = T.register({ id: 'hanging', scope: 'mapA', owner: suspended, caps: [T.CAPS.LUNGE_STOP] });
hangingEntry.toActor().hit = true;
player.lungeOriginMs = 1003;
assert.equal(LT.hasTargetInCone(cone), true);
assert.equal(impacts.length, 3);
assert.equal(impacts[2].targetBurden, suspended, 'the precise hanging-burden target reaches the impact handler');
player.lunging = false;
player.lungeOriginMs = 1004;
LT.hasTargetInCone(cone);
assert.equal(impacts.length, 3, 'non-lunge targeting probes never cause object damage');
T.clear();
player.lunging = true;
hostiles = [{ id:'foe', health:5, areaId:'mapA', hit:true }];
player.lungeOriginMs = 1005;
assert.equal(LT.hasTargetInCone(cone), true);
assert.equal(impacts.length, 4, 'the same AOE can hit props when the lunge stops on an enemy');
hostiles = [];
player.lungeOriginMs = 1006;
assert.equal(LT.hasTargetInCone(cone), false);
assert.equal(impacts.length, 4, 'empty cones cannot generate object impacts');

// A frozen camera aim must be shared by the stop probe AND the object strike.
const cameraAim = {x:0,y:.6,z:.8}; // This off-axis aim is used by the following hostile probe and AOE.
globalThis.Combat.deps = {getPlayerMeleeAimDirection:()=>cameraAim};
hostiles = [{id:'aim-target',health:5,areaId:'mapA',hit:true}];
player.lungeOriginMs = 1007;
reset();
assert.equal(LT.hasTargetInCone(cone),true);
assert.equal(probes[0].opts.direction,cameraAim,'the hostile probe gets committed camera aim');
assert.equal(impacts[4].direction,cameraAim,'the crate/burden AOE uses precisely the same aim direction');
const frozenAim={x:1,y:0,z:0}; // The native probe must prefer the active lunge over the live aim callback.
globalThis.HobunjiCombatCameraAlignment={activeLungeDirection:()=>frozenAim};
player.lungeOriginMs=1008;
reset();
assert.equal(LT.hasTargetInCone(cone),true);
assert.equal(probes[0].opts.direction,frozenAim);
assert.equal(impacts[5].direction,frozenAim);
delete globalThis.HobunjiCombatCameraAlignment;
delete globalThis.Combat.deps;

// Production's shared strike probe constructs one collider per contact query and retains roster order.
let builds=0, tested=[];
globalThis.Combat.anyMeleeTarget=(attacker,opts,candidates,eligible)=>{
  assert.equal(attacker,player);
  assert.equal(opts.rangePx,cone.rangePx);
  assert.equal(opts.debug,false);
  let built=false;
  for(const target of candidates){if(!eligible(target))continue;if(!built){builds++;built=true;}tested.push(target.id);if(target.hit)return target;}
  return null;
};
hostiles=[{id:'hidden',health:5,areaId:'mapA',_denHidden:true},{id:'miss',health:5,areaId:'mapA'},{id:'first',health:5,areaId:'mapA',hit:true},{id:'later',health:5,areaId:'mapA',hit:true}];
player.lunging=false;
assert.equal(LT.hasTargetInCone(cone),true);
assert.equal(builds,1);
assert.deepEqual(tested,['miss','first'],'preserve first-contact ordering and skip hidden actors');
tested=[];
assert.equal(LT.hasTargetInCone(cone),true);
assert.equal(builds,2,'a moving player gets fresh geometry on the next query');
assert.deepEqual(tested,['miss','first']);
hostiles=[];LT.hasTargetInCone(cone);
assert.equal(builds,2,'no collider construction with no eligible hostiles');
delete globalThis.Combat.anyMeleeTarget;
// A horizontal circle ignores vertical reticle pitch for its stop geometry.
globalThis.Combat.deps={getPlayerMeleeAimDirection:()=>cameraAim};
hostiles=[{id:'circle',health:5,areaId:'mapA',hit:true}];reset();
assert.equal(LT.hasTargetInCone({...cone,halfConeRad:Math.PI,horizontalOnly:true}),true);
assert.equal(probes[0].opts.pitch,0);assert.equal(probes[0].opts.direction,undefined);
delete globalThis.Combat.deps;

// Pursuit-only filtering retains exact hit tests, excluding victims moving beyond reach.
globalThis.Combat.comboData={knockbackWillLeaveRange:(attacker,target,range,horizon)=>target.departing===true};
hostiles=[{id:'departing',health:5,areaId:'mapA',hit:true,departing:true,knockbackT:.2}];reset();
assert.equal(LT.hasTargetInCone({...cone,comboPursuit:true}),false);
assert.equal(probes.length,0,'departing target does not prematurely stop pursuit');
assert.equal(LT.hasTargetInCone(cone),true,'unrelated attacks keep their previous behavior');
hostiles=[{id:'invulnerable',health:5,areaId:'mapA',hit:true,invulnUntil:Infinity},{id:'stationary',health:5,areaId:'mapA',hit:true}];reset();
assert.equal(LT.hasTargetInCone({...cone,comboPursuit:true}),true);
assert.deepEqual(probes.map(p=>p.id),['stationary']);
hostiles=[{id:'rolling',health:5,areaId:'mapA',hit:true,invulnUntil:Infinity}];reset();
assert.equal(LT.hasTargetInCone(cone),false,'ordinary lunge must not halt on a target in dodge invulnerability');
assert.equal(probes.length,0);
delete globalThis.Combat.comboData;
// Hook ownership excludes a captive from both ordinary and pursuit stop probes.
const captive={id:'captive',health:5,areaId:'mapA',hit:true};
const free={id:'free',health:5,areaId:'mapA',hit:true};
globalThis.BattleTactics={hasHook:()=>true,hookOwnsMovement:c=>c===captive};
hostiles=[captive,free];reset();assert.equal(LT.hasTargetInCone(cone),true);assert.deepEqual(probes.map(p=>p.id),['free']);
hostiles=[captive];reset();assert.equal(LT.hasTargetInCone({...cone,comboPursuit:true}),false);assert.equal(probes.length,0);
delete globalThis.BattleTactics;

// uninitialised use is safe
delete require.cache[require.resolve('../docs/js/lunge-targeting.js')];
const fresh = require('../docs/js/lunge-targeting.js');
assert.notEqual(fresh, LT, 'a genuinely fresh instance');
assert.equal(fresh.hasTargetInCone(cone), false, 'before init() there is nothing to test against, and it must not throw');
console.log('lunge-targeting: ok');
