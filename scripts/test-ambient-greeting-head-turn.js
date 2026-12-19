#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ambient = fs.readFileSync('docs/js/ambient-dialogue.js', 'utf8'); // Verifies player- and NPC-directed ambient greetings own only NPC neck yaw.
const composer = fs.readFileSync('docs/js/player-body-transform-composer.js', 'utf8'); // Verifies NPC greeting yaw reads the player's physical head-turn cap.
const pixelProbe = fs.readFileSync('docs/js/pixel-probe.js', 'utf8'); // Verifies mobile diagnostics expose the rendered greeting yaw.
const loader = fs.readFileSync('docs/js/combat/combat-config-loader.js', 'utf8'); // Verifies the changed composer is cache-busted.
const index = require('./classic-script-group-index.js').expandClassicScriptGroups(); // The page as the parser sees it (group manifests expanded); verifies changed ambient/probe assets are cache-busted.

assert.match(
  ambient,
  /function applyGreetingHeadTurn\(walker, targetPosition\)[\s\S]{0,2200}neckJoint\.rotation\.y = renderedYaw/,
  'ambient player greetings must steer the existing NPC neck joint instead of rotating the body',
);
assert.match(
  ambient,
  /getHeadMaxYawDeg\?\.\(\)[\s\S]{0,350}65/,
  'ambient greeting head turns must read the player head limit with the current 65 degree fallback',
);
assert.match(
  composer,
  /getHeadMaxYawDeg:\s*\(\) => PLAYER_HEAD_MAX_YAW_DEG/,
  'the player body composer must expose its authoritative physical head yaw cap',
);
assert.match(
  ambient,
  /if \(newborn\) \{[\s\S]*?return true;\s*\}[\s\S]*?if \(!rendered\) return false;\s*if \(!babyAnchor\) applyGreetingHeadTurn\(walker,target\);/,
  'newborn babbling returns before the head-turn owner, while player/NPC/toddler greetings retain head-only facing',
);
assert.match(
  ambient,
  /faceMode: 'head', \/\/ Walking and seated greetings to either the player or another NPC/,
  'every active greeting must keep head-only tracking for its full lifetime',
);
assert.match(
  ambient,
  /if \(event\.faceMode === 'head'\) \{\s*event\.ownsNeck = applyGreetingHeadTurn\(event\.faceWalker, targetPosition\);/,
  'per-frame ambient facing must refresh the neck turn without turning a walking or seated NPC body',
);
assert.doesNotMatch(
  ambient,
  /function tryGreeting\(walker, target[\s\S]{0,5000}applyFacingDeadzone/,
  'ambient greeting startup must never rotate either a walking or seated NPC body',
);
assert.match(
  ambient,
  /seated:\s*!!walker\._seatedStationKey[\s\S]{0,180}currentScheduleTarget\?\.pose/,
  'greeting facing diagnostics must identify seated walkers while using the same neck-only code path',
);
assert.match(
  ambient,
  /function greetingMayOwnNeck\(walker\) \{[\s\S]{0,600}return !state\.deps\?\.isDialogueOpen\?\.\(\) && !walker\?\._ambientLookActive[\s\S]{0,700}canWriteSolvedTransform\(walker\.neckJoint,'quaternion'\)/,
  'greeting head turns must yield the neck to dialogue staging and authored station lookAt',
);
assert.match(
  ambient,
  /function applyGreetingHeadTurn\(walker, targetPosition\) \{\s*if \(!greetingMayOwnNeck\(walker\)\) return false;/,
  'greeting head turns must not write the neck while another system owns it',
);
assert.match(
  ambient,
  /event\?\.faceMode === 'head' && event\.ownsNeck \? event\.faceWalker\?\.neckJoint : null/,
  'greeting disposal must only zero a neck the greeting still owns',
);
assert.match(
  ambient,
  /function releaseGreetingHeadTurn\(event\)[\s\S]{0,850}greetingMayOwnNeck\(event\.faceWalker\)[\s\S]{0,450}setSolvedEulerAxes\(neckJoint,undefined,0\)/,
  'ambient greeting disposal must release the neck yaw it owns',
);
assert.match(
  pixelProbe,
  /Ambient greeting facing: mode=\$\{ambientFacing\.mode[\s\S]{0,500}renderedYaw=/,
  'Pixel Probe must report head-only greeting yaw on tapped NPCs for mobile debugging',
);
assert.match(loader, /player-body-transform-composer\.js\?v=[A-Za-z0-9_-]+/, 'composer cache bust must ship');
assert.match(index, /ambient-dialogue\.js\?v=[A-Za-z0-9_-]+/, 'ambient greeting cache bust must ship');
assert.match(index, /js\/pixel-probe\.js\?v=\w+/, 'combined greeting + lich Pixel Probe cache bust must ship');

const context = {
  state: { deps: { isDialogueOpen: () => false } },
  window: {
    PerpRotation: { clampedNeckYaw() { throw new Error('Camera-facing must not redirect a greeting'); } },
    ActorRigCompositor: {
      canWriteSolvedTransform: () => true,
      setSolvedEulerAxes(neck, _pitch, yaw) { neck.rotation.y = yaw; return true; },
    },
  },
}; // Executes the actual greeting solve with a simulated conflicting camera rule.
const greeting = ambient.slice(ambient.indexOf('  function playerHeadMaxYawRad('), ambient.indexOf('  function releaseGreetingHeadTurn('));
vm.runInNewContext(greeting, context);
const walker = { rec: { id: 'greeter' }, rot: Math.PI / 4, root: { position: { x: 0, z: 0 } }, neckJoint: { rotation: {}, quaternion: {} } };
assert(context.applyGreetingHeadTurn(walker, { x: 1, z: 0 }));
assert(Math.abs(walker.neckJoint.rotation.y - Math.PI / 4) < 1e-8, 'a reachable target retains its bearing');
assert(context.applyGreetingHeadTurn(walker, { x: -1, z: 0 }));
assert(Math.abs(walker.neckJoint.rotation.y + 65 * Math.PI / 180) < 1e-8, 'an unreachable target retains the physical turn cap');
assert.equal(walker.rot, Math.PI / 4, 'greeting leaves body direction alone');

console.log('Ambient greeting head-turn checks passed.');

// Audit regression: the actual greeting implementation, with a renderer
// that can decline to display (e.g. disabled scene) and a sleeping walker.
{
  const store = new Map();
  const state = {lastDay:null,ledgerKey:null,greeted:new Set(),proximity:new Map(),active:[],
    settings:{greetingRadiusTiles:3,greetingCooldownMs:0,durationMs:2000},
    lastGreetingAt:0,deps:{getCurrentArea:()=> 'town',getWorldId:()=> 'test-world'}};
  let rendered=false, shown=0, faced=0;
  const fakeWindow={__hobunjiPlayerProfile:{characterId:'first'}};
  const ctx={state,window:fakeWindow,localStorage:{getItem:key=>store.get(key),setItem:(key,value)=>store.set(key,value)},
    show:()=>{shown++;return rendered?{}:null;},applyGreetingHeadTurn:()=>{faced++;},playerGreetingPolicy:()=>({allowed:true,mayUseActualName:true}),
    resolveTargetName:()=> 'friend',playerGreetingFavor:()=>2,friendSetFor:()=>new Set(),weekdayGreetingFor:()=>null,templateLine:()=> 'Hello!'};
  const block=ambient.slice(ambient.indexOf('  function greetPairKey('),ambient.indexOf('  function playerGreetingWaitMsForWalker('));
  vm.runInNewContext(block,ctx);
  const w={rec:{id:'audit-speaker'},area:'town',root:{position:{x:0,z:0}},_bedLieActive:true};
  const target={id:'player',x:1,z:0};
  ctx.ensureGreetingLedger(1);
  assert.equal(ctx.tryGreeting(w,target,1000,1),false);
  assert.equal(shown,0,'sleeping NPC never requests a bubble');
  w._bedLieActive=false;
  ctx.tryGreeting(w,target,2000,1);
  assert.equal(ctx.tryGreeting(w,target,2400,1),false);
  assert.equal(state.greeted.size,0,'failed render does not consume daily greeting');
  assert.equal(faced,0,'failed render does not claim the neck');
  rendered=true;
  assert.equal(ctx.tryGreeting(w,target,2800,1),true);
  assert.equal(state.greeted.size,1);
  assert.equal(faced,1);
  fakeWindow.__hobunjiPlayerProfile.characterId='second';
  assert.equal(ctx.tryGreeting(w,target,3200,1),true,'different character has a distinct greeting ledger entry');
  assert.equal(state.greeted.size,2);
}
console.log('Sleeping, failed-render and character-scoped greeting regressions passed.');
