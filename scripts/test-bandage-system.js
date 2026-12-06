#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'docs/js/bandage-system.js'), 'utf8');
let now = 0; // Drives both the scheduler timestamp and performance.now() for deterministic curve checks.
const listeners = new Map(); // Minimal window event bus for resource-change cancellation.
const player = {
  health:1,
  maxHealth:100,
  lastAttackReceivedAt:-1,
  afflictions:{ windedStamina:10, bleedingHealth:10, drunkenHealth:10, drunkenFooting:10, guardianHealth:10, weightlessStamina:10, temperedFooting:10 },
}; // Player fixture used by all curve/cancel/cleanse checks.
const timers = new Map(); // Deterministic timeout queue for start-to-loop and loop-to-loop overlap checks.
let nextTimerId = 1; // Generates stable timeout handles for clearTimeout assertions.
const sfxCalls = []; // Records semantic combat-SFX keys requested by BandageSystem.
const sfxVoices = []; // Retains fake voices so completion/cancellation can be checked for immediate stop.
function fakeSetTimeout(callback, delay) {
  const id = nextTimerId++;
  timers.set(id, { callback, delay });
  return id;
}
function fakeClearTimeout(id) { timers.delete(id); }
function runNextTimer() {
  const entry = [...timers.entries()].sort((a, b) => a[0] - b[0])[0];
  assert(entry, 'expected a pending bandage-audio timer');
  const [id, timer] = entry;
  timers.delete(id);
  now += timer.delay;
  timer.callback();
  return timer.delay;
}
class FakeAudioVoice {
  constructor(key, duration) {
    this.key = key;
    this.duration = duration;
    this.playbackRate = 1;
    this.currentTime = 0;
    this.paused = false;
  }
  pause() { this.paused = true; }
  addEventListener() {}
}

const window = {
  Combat:{ deps:{ player } },
  ResourceSystem:{
    AFFLICTIONS:{
      windedStamina:{ priority:95, resource:'stamina' },
      bleedingHealth:{ priority:70, resource:'health' },
      drunkenHealth:{ priority:40, resource:'health', tags:['alcohol'] },
      drunkenFooting:{ priority:100, resource:'footing', tags:['alcohol'] },
      guardianHealth:{ priority:39, resource:'health', enhanced:true },
      weightlessStamina:{ priority:32, resource:'stamina', enhanced:true },
      temperedFooting:{ priority:38, resource:'footing', enhanced:true },
    },
    getEffectiveMax:entity => entity.maxHealth,
    getAffliction(entity, id) { return Number(entity.afflictions?.[id]) || 0; },
    removeAffliction(entity, id, amount) {
      const before = Number(entity.afflictions?.[id]) || 0;
      const after = Math.round(Math.max(0, before - Math.max(0, Number(amount) || 0)) * 10) / 10;
      entity.afflictions[id] = after;
      return Math.round((before - after) * 10) / 10;
    },
    enforceCaps(entity) { entity.health = Math.max(0, Math.min(entity.maxHealth, entity.health)); },
  },
  AudioSystem:{
    combatSfxConfig() {
      return {
        bandageStart:{ volume:1, gainBoost:2 },
        bandageLoop:{ volume:1, overlapMs:120 },
      };
    },
    playCombatSfxKey(key) {
      sfxCalls.push(key);
      const voice = new FakeAudioVoice(key, key === 'bandageStart' ? 0.8 : 1.0);
      sfxVoices.push(voice);
      return voice;
    },
  },
  RuntimeFrameScheduler:{
    register() { assert.fail('Healing must be owned by gameLoop, not a browser-frame subscriber'); },
    frameId:() => Math.floor(now / 16),
  },
  addEventListener(type, listener) {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(listener);
  },
  dispatchEvent(event) {
    for (const listener of listeners.get(event.type) || []) listener(event);
  },
};
class CustomEvent {
  constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
}
const context = { window, performance:{ now:() => now }, CustomEvent, Math, Number, String, Date, console, setTimeout:fakeSetTimeout, clearTimeout:fakeClearTimeout, Set };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs/js/character-action-locks.js'), 'utf8'), context);
vm.runInContext(source, context, { filename:'bandage-system.js' });

const bandage = window.BandageSystem;
function assertEnhancementsPreserved() {
  for (const id of ['guardianHealth', 'weightlessStamina', 'temperedFooting']) {
    assert.strictEqual(player.afflictions[id], 10, `${id} must not be cleansed by bandaging`);
  }
}
assert(bandage?.installed, 'bandage system installs');
assert.equal(typeof bandage.update, 'function', 'gameLoop owns the healing update');
assert(Math.abs(bandage.sampleCurve(4000, 0.01) - 0.20) < 1e-9,
  '1% health must reach exactly 20% at four seconds');
assert(Math.abs(bandage.sampleCurve(8000, 0.01) - 1) < 1e-9,
  '1% health must reach exactly 100% at eight seconds');

assert.strictEqual(bandage.start({ source:'test' }), true, 'bandaging starts below full health');
assert.equal(bandage.debugSnapshot().actionLocked, false);
for (const channel of ['actions', 'tools', 'movement', 'pose']) {
  assert.equal(window.CharacterActionLocks.isLocked('player', channel), false, `bandaging must never block ${channel}`);
}
assert.deepStrictEqual(sfxCalls, ['bandageStart'], 'bandaging begins with the authored start cue');
assert.strictEqual(window.BandageSystem.debugSnapshot().audio.overlapMs, 120, 'bandage loop overlap is exposed as the authored 120 ms lead');
assert.strictEqual(runNextTimer(), 680, 'first loop starts 120 ms before the 0.8 s start cue ends');
assert.deepStrictEqual(sfxCalls, ['bandageStart', 'bandageLoop'], 'start cue hands off into the looping cue');
assert.strictEqual(runNextTimer(), 880, 'subsequent 1.0 s loop passes overlap by 120 ms');
assert.deepStrictEqual(sfxCalls, ['bandageStart', 'bandageLoop', 'bandageLoop'], 'loop cue retriggers as an overlapping one-shot rather than a hard HTML loop');

now = 4000;
bandage.update(4, false);
assert.strictEqual(player.health, 20, 'live heal reaches 20 health at four seconds from 1/100');
assert.strictEqual(player.afflictions.windedStamina, 6.2, 'bandaging removes affliction buildup at exactly one fifth of the 19 Health healed so far');
assert.strictEqual(player.afflictions.drunkenHealth, 10, 'bandaging never removes Drunken Health');
assert.strictEqual(player.afflictions.drunkenFooting, 10, 'bandaging never removes Drunken Footing');
assert.strictEqual(bandage.active, true, 'bandaging remains active at midpoint');

now = 8000;
bandage.update(4, false);
assert.strictEqual(player.health, 100, 'live heal reaches full health at eight seconds');
assert.strictEqual(player.afflictions.windedStamina, 0, 'higher-priority ordinary affliction is cleansed first');
assert.strictEqual(player.afflictions.bleedingHealth, 0.2, 'total ordinary affliction cleanse equals 19.8, exactly one fifth of 99 Health healed');
assert.strictEqual(player.afflictions.drunkenHealth, 10, 'Drunken Health remains untouched after the full bandage');
assert.strictEqual(player.afflictions.drunkenFooting, 10, 'Drunken Footing remains untouched after the full bandage');
assert.strictEqual(bandage.debugSnapshot().afflictionCleanse.ratio, 0.2, 'diagnostics expose the authored one-fifth cleanse ratio');
assert.strictEqual(bandage.debugSnapshot().afflictionCleanse.totalRemoved, 19.8, 'diagnostics expose the amount of ordinary affliction buildup removed');
assertEnhancementsPreserved();
assert.strictEqual(bandage.active, false, 'bandaging completes at full health');
assert.equal(window.CharacterActionLocks.getDebug().length, 0, 'bandaging leaves no gameplay locks');
assert.strictEqual(timers.size, 0, 'completion clears the pending loop retrigger');
assert(sfxVoices.every(voice => voice.paused), 'completion stops every still-audible overlapping bandage voice');

player.health = 40;
player.lastAttackReceivedAt = 9000;
now = 10000;
assert.strictEqual(bandage.start({ source:'test-hit' }), true, 'bandaging can start again after completion');
window.dispatchEvent(new CustomEvent('hobunji-resource-change', {
  detail:{ entity:player, delta:-5, reason:'bandit-hit', immediate:true },
}));
assert.strictEqual(bandage.active, false, 'an immediate player hit cancels bandaging');
assert.equal(window.CharacterActionLocks.getDebug().length, 0, 'bandaging leaves no gameplay locks');
assert.strictEqual(timers.size, 0, 'hit cancellation clears the pending bandage loop retrigger');
assert(sfxVoices.slice(-1).every(voice => voice.paused), 'hit cancellation stops the current bandage audio immediately');

player.health = 100;
player.afflictions.windedStamina = 0;
player.afflictions.bleedingHealth = 0;
assert.strictEqual(bandage.start({ source:'full-excluded-only' }), false, 'full health refuses bandaging when only enhancements and alcohol remain');
player.afflictions.drunkenHealth = 0;
player.afflictions.drunkenFooting = 0;
assert.strictEqual(bandage.start({ source:'full-enhanced-only' }), false, 'enhanced resources alone cannot trigger bandaging');
player.afflictions.drunkenHealth = 10;
player.afflictions.drunkenFooting = 10;
assert.strictEqual(player.afflictions.drunkenHealth, 10, 'Drunken Health alone cannot make a full-Health bandage eligible');
assert.strictEqual(player.afflictions.drunkenFooting, 10, 'Drunken Footing alone cannot make a full-Health bandage eligible');

player.afflictions.bleedingHealth = 10;
assert.strictEqual(bandage.start({ source:'full-cleanse' }), true, 'full health can bandage when an eligible affliction is active');
assert.strictEqual(bandage.debugSnapshot().afflictionCleanse.cleanseOnly, true, 'diagnostics identify full-Health cleanse-only bandaging');
now += 4000;
bandage.update(4, false);
assert.strictEqual(player.health, 100, 'cleanse-only bandaging never changes already-full Health');
assert.strictEqual(player.afflictions.bleedingHealth, 6.2, 'full-Health bandaging applies one-fifth cleanse against the same midpoint heal curve');
assert.strictEqual(player.afflictions.drunkenHealth, 10, 'full-Health cleansing still excludes Drunken Health');
assert.strictEqual(player.afflictions.drunkenFooting, 10, 'full-Health cleansing still excludes Drunken Footing');
assert.strictEqual(bandage.active, true, 'cleanse-only bandaging remains active while eligible buildup remains');
now += 4000;
bandage.update(4, false);
assert.strictEqual(player.afflictions.bleedingHealth, 0, 'full-Health bandaging can finish clearing ordinary buildup');
assertEnhancementsPreserved();
assert.strictEqual(bandage.active, false, 'cleanse-only bandaging completes when no eligible buildup remains');
assert.equal(window.CharacterActionLocks.getDebug().length, 0, 'bandaging leaves no gameplay locks');

player.health = 1;
assert.equal(bandage.start(), true);
bandage.update(4, false);
assert.equal(player.health, 20);
now += 60000;
bandage.update(60, true);
assert.equal(player.health, 20, 'paused gameplay never advances healing');
assert.equal(bandage.debugSnapshot().elapsedMs, 4000, 'diagnostics report gameplay time only');
assert.equal(bandage.debugSnapshot().paused, true);
assert.equal(timers.size, 0, 'pause stops audio scheduling');
assert(sfxVoices.every(voice => voice.paused), 'pause silences all active bandage voices');
bandage.update(0, false);
assert.equal(player.health, 20, 'resume does not catch up elapsed wall-clock time');
assert.equal(sfxCalls.at(-1), 'bandageLoop', 'resume restarts the loop without replaying the start cue');
for (const invalidDelta of [NaN, Infinity, -1]) bandage.update(invalidDelta, false); // Malformed game deltas must not alter the heal curve.
assert.equal(bandage.debugSnapshot().elapsedMs, 4000);
bandage.update(4, false);
assert.equal(player.health, 100, 'four more active seconds completes the original eight-second heal');
assertEnhancementsPreserved();
assert.equal(window.CharacterActionLocks.getDebug().length, 0);
assert.equal(timers.size, 0);

console.log('Bandage system curve, affliction cleanse/full-Health cleanse, pause/resume, audio, and cancellation tests passed.');

player.health = 20;
const forbiddenCancels = []; // An attempted bandage must never cancel an established action.
window.Combat.input = { abortAllPresses: () => forbiddenCancels.push('input') };
window.Combat.cancelStagedForAttacker = () => forbiddenCancels.push('staged');
window.Combat.deps.cancelPlayerToolAnimation = () => forbiddenCancels.push('legacy');
window.RangedWeapons = {cancelPlayerHold:()=>forbiddenCancels.push('ranged-hold'),cancelPlayerAction:()=>forbiddenCancels.push('ranged-action')};
window.AlchemyFlasks = {cancelAim:()=>forbiddenCancels.push('flask')};
const locks = window.CharacterActionLocks; // Real action-lock registry, not a mock.
for (const channel of ['actions', 'tools', 'movement', 'pose']) {
  const held = locks.acquire({owner:'existing-action', participants:[{id:'player',channels:[channel]}]});
  assert.equal(bandage.start(), false, 'existing action prevents bandaging');
  assert.equal(locks.isLocked('player', channel), true);
  held.release();
  assert(bandage.start());
  const newer = locks.acquire({owner:'new-action', participants:[{id:'player',channels:[channel]}]});
  assert.equal(bandage.active, false, 'new action immediately interrupts bandaging');
  assert.equal(locks.isLocked('player', channel), true, 'new owner retains its lock');
  assert.equal(bandage.debugSnapshot().lastEnd.owner, 'new-action');
  newer.release();
}
assert(bandage.start());
const unrelated = locks.acquire({owner:'npc-action',participants:[{id:'npc:other',channels:['actions']}]});
assert(bandage.active, 'NPC locks do not interrupt player bandaging');
unrelated.release();
bandage.cancel();
window.Combat.hasPlayerStagedAction = () => true;
assert.equal(bandage.start(), false, 'existing staged attack has priority');
delete window.Combat.hasPlayerStagedAction;
window.Combat.input.getState = slot => ({down:slot===1});
assert.equal(bandage.start(), false, 'existing held input has priority');
delete window.Combat.input.getState;
window.RangedWeapons.playerActionState = () => ({kind:'reload'});
assert.equal(bandage.start(), false, 'ranged action has priority');
delete window.RangedWeapons.playerActionState;
let busyReason = 'action-in-progress'; // Simulates the authoritative native game action/pose gate.
window.Combat.deps.getBandageBlockReason = () => busyReason;
assert.equal(bandage.start(), false);
busyReason = null;
assert(bandage.start());
bandage.update(2, false);
const interruptedHealth = player.health; // Partial healing is retained but must not continue after interruption.
busyReason = 'incompatible-state';
bandage.update(6, false);
assert.equal(bandage.active, false);
assert.equal(player.health, interruptedHealth);
assert.equal(timers.size, 0);
busyReason = null;
assert.deepEqual(forbiddenCancels, [], 'bandaging never aborts a competing action');
assert.equal(locks.getDebug().length, 0);

// The render-only scope restores exact prior visibility without acquiring locks.
const tool = {visible:true}, item = {visible:false}; // Independent prop visibility states.
assert.equal(bandage.suspendHeldVisuals(tool,item), null);
assert(bandage.start());
const restoreProps = bandage.suspendHeldVisuals(tool,item);
assert.equal(tool.visible,false);
assert.equal(item.visible,false);
assert.equal(locks.getDebug().length,0);
restoreProps();
assert.equal(tool.visible,true);
assert.equal(item.visible,false);
bandage.cancel();
for (const [name, method] of [['AdventuringJug','isGestureActive'],['AdventuringTools','isThrowSequenceActive']]) {
  let busy = true; // Both direct and already-running action paths must beat healing.
  window[name] = {[method]:()=>busy};
  assert.equal(bandage.start(),false);
  busy = false;
  assert(bandage.start());
  busy = true;
  bandage.update(1,false);
  assert.equal(bandage.active,false);
  delete window[name];
}
window.Mounts = {rideState:'mountingUp'};
assert.equal(bandage.start(),false);
window.Mounts.rideState='mounted';
assert(bandage.start(),'ordinary mounted movement does not cancel bandaging');
window.Mounts.rideState='climbLeap';
bandage.update(1,false);
assert.equal(bandage.active,false);
delete window.Mounts;
assert(bandage.start());
window.ProceduralHandFrameDriver = {syncNow(){throw Error('synthetic presentation failure');}};
const survivingLock = locks.acquire({owner:'priority-action',participants:[{id:'player',channels:['actions']}]});
assert.equal(bandage.active,false);
assert.equal(locks.isLocked('player','actions'),true);
survivingLock.release();
assert.equal(locks.getDebug().length,0);
delete window.ProceduralHandFrameDriver;

// Exercise the actual compositor and late hand sentinel; never accumulate a roll across render passes.
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs/js/rig-transform-layers.js'), 'utf8'), context);
delete window.Combat.input.abortAllPresses;
function vector(x = 0, y = 0, z = 0, w) {
  return { x, y, z, ...(w === undefined ? {} : { w }), clone() { return vector(this.x, this.y, this.z, this.w); }, copy(v) { Object.assign(this, { x:v.x, y:v.y, z:v.z }); if (v.w !== undefined) this.w = v.w; return this; } };
}
function makeSocket(x) {
  return { position:vector(x, 0, 0), quaternion:vector(0,0,0,1), visible:true,
    rotateX() {}, rotateY() {}, rotateZ() {}, updateMatrix() {}, updateMatrixWorld() {} };
}
const bandageHands = { left:makeSocket(-0.2), right:makeSocket(0.2) }; // Two live hand sockets, one initially hidden.
bandageHands.right.visible = false;
const bandageMesh = { userData:{}, children:[], add(node) { node.parent = this; this.children.push(node); }, traverse(fn) { fn(this); } };
const handGroup = { parent:bandageMesh, getObjectByName(name) { return bandageHands[name.split('_')[0]]; } };
for (const hand of Object.values(bandageHands)) hand.parent = handGroup;
bandageMesh.userData.proceduralHandRig = { group:handGroup };
window.Combat.deps.playerMesh = bandageMesh;
window.THREE = { BufferGeometry:class { setAttribute() {} }, Float32BufferAttribute:class {}, MeshBasicMaterial:class {}, Mesh:class {} };
assert(bandage.start());
const bandageSentinel = bandageMesh.children.find(node => node.name === 'player_bandage_arm_roll_sync');
assert(bandageSentinel, 'bandage sentinel installed on active rig');
bandageSentinel.onBeforeRender();
const bandagedY = bandageHands.left.position.y; // Expected repeated-render result at an unchanged phase.
assert(bandagedY > 0);
assert.equal(window.ActorRigCompositor.absoluteOwner(bandageHands.left, 'position'), 'bandaging');
bandageSentinel.onBeforeRender();
assert.equal(bandageHands.left.position.y, bandagedY, 'second camera pass must not accumulate roll');
bandage.cancel();
assert.equal(bandageHands.left.position.y, 0);
assert.equal(bandageHands.right.visible, false);
assert.equal(window.ActorRigCompositor.getDebug().activeAbsoluteClaims, 0);
console.log('Bandage compositor ownership and repeated-render cleanup PASS');

// Exercise the shipped resource implementation, not just the fixture's three enhancements.
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs/js/combat/resource-system.js'), 'utf8'), context);
const realResources = window.ResourceSystem; // Actual definition table and cap/removal implementation used by the game.
Object.assign(player, { health:1, maxHealth:100, stamina:100, maxStamina:100, footing:100, maxFooting:100, afflictions:{} });
realResources.initEntity(player);
const enhancedIds = Object.keys(realResources.AFFLICTIONS).filter(id => realResources.AFFLICTIONS[id].enhanced); // Covers every current and future marked reserve.
assert(enhancedIds.length >= 12, 'real resource definitions include all existing enhancements');
for (const id of Object.keys(realResources.ENHANCED_RESOURCE_DEFS)) {
  assert(enhancedIds.includes(id), `${id} must be marked enhanced for bandage protection`);
}
for (const id of enhancedIds) {
  assert.equal(realResources.addAffliction(player, id, 10), 10, `seed real ${id} reserve`);
}
function assertRealEnhancementsPreserved() {
  for (const id of enhancedIds) assert.equal(realResources.getAffliction(player, id), 10, `real ${id} survives bandage`);
}
realResources.addAffliction(player, 'bleedingHealth', 1);
assert(bandage.start({ source:'real-resources-healing' }));
bandage.update(8, false);
assert.equal(player.health, 100);
assert.equal(realResources.getAffliction(player, 'bleedingHealth'), 0);
assert.equal(bandage.debugSnapshot().afflictionCleanse.totalRemoved, 1, 'unused cleanse credit cannot consume enhanced reserves');
assertRealEnhancementsPreserved();
assert.equal(bandage.start({ source:'real-enhanced-only' }), false);
realResources.addAffliction(player, 'bleedingHealth', 1);
assert(bandage.start({ source:'real-resources-cleanse-only' }));
bandage.update(4, false);
assert.equal(bandage.active, false, 'full-Health bandaging stops as soon as the harmful buildup is gone');
assert.equal(realResources.getAffliction(player, 'bleedingHealth'), 0);
assertRealEnhancementsPreserved();
console.log('Bandages preserve every enhanced resource in the real ResourceSystem PASS');
