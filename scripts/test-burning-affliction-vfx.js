#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Verifies Burning Health presentation uses the authored furniture emitter without changing affliction damage.
const fs = require('node:fs'); // Reads the shipped Burning Health VFX module.
const vm = require('node:vm'); // Executes the browser module against a minimal scheduler/furniture fixture.

const source = fs.readFileSync('docs/js/combat/burning-affliction-vfx.js', 'utf8'); // Exact runtime source under test.
let schedulerRecord = null; // Captures the one shared frame-scheduler subscriber installed by the module.
let schedulerEnabled = false; // Tracks whether live flames correctly wake/sleep their scheduler owner.
let createdEmitter = null; // Captures the authored campfire emitter cloned onto the afflicted avatar.
let updates = 0; // Counts presentation-only particle ticks.
let disposals = 0; // Counts flame disposal after extinguish/despawn.
const kindling = new WeakMap(); // Living Flame's self-inflicted fire buildup, independent of ordinary Burning.
const burning = new WeakMap(); // Test-owned affliction values returned through the real public API shape.

const campfireData = {
  particleEmitters: [
    {
      id: 'campfire_fire', name: 'Campfire Flames', type: 'fire', enabled: true,
      attachedPartId: 'campfire_ash',
      position: { x: 0, y: 0.17, z: 0 },
      radius: 0.13, size: 0.19, rate: 38, lifetime: 0.72,
      speed: 0.7, spread: 0.3, gravity: -0.05,
      colorA: '#ffd45a', colorB: '#ff3d12',
    },
    { id: 'campfire_smoke', type: 'smoke', enabled: true },
  ],
};

const windowStub = {
  RuntimeFrameScheduler: {
    register(id, callback, options) {
      schedulerRecord = { id, callback, options };
      return schedulerRecord;
    },
    setEnabled(id, enabled) {
      assert.equal(id, 'burning-affliction-vfx');
      schedulerEnabled = !!enabled;
    },
  },
  AuthoredFurniture: {
    peek(key) {
      assert.equal(key, 'campfire');
      return campfireData;
    },
    load: async key => {
      assert.equal(key, 'campfire');
      return campfireData;
    },
    createEmitterVisual(group, emitter, maxParticles) {
      createdEmitter = { group, emitter, maxParticles };
      const points = { renderOrder: 0, material: { depthTest: true } }; // Captures draw ordering and unchanged world occlusion.
      createdEmitter.points = points;
      return {
        points,
        update(dt, active) {
          assert(dt > 0 && dt <= 0.05, 'particle update receives a capped positive scheduler delta');
          assert.equal(active, true);
          updates++;
        },
        dispose() { disposals++; },
      };
    },
  },
  ResourceSystem: {
    getAffliction(entity, id) {
      assert(['burningHealth', 'kindlingHealth'].includes(id));
      return (id === 'kindlingHealth' ? kindling : burning).get(entity) || 0;
    },
  },
  Combat: { deps: {} },
};
const context = {
  console,
  Math,
  Date,
  Number,
  Object,
  Set,
  WeakMap,
  Promise,
  JSON,
  performance: { now: () => 1000 },
  window: windowStub,
};
vm.createContext(context);
vm.runInContext(source, context, { filename: 'burning-affliction-vfx.js' });

const api = windowStub.BurningAfflictionVfx;
assert(api?.installed, 'Burning Health VFX module registers its public API');
assert.equal(schedulerRecord?.id, 'burning-affliction-vfx', 'module owns one stable shared scheduler subscriber');
assert.equal(schedulerRecord?.options?.phase, 'pre-render', 'particles update after simulation but before the current frame renders');
assert.equal(schedulerRecord?.options?.enabled, false, 'scheduler stays asleep until a Burning Health entity exists');

const entity = { id: 'burn-test' }; // Afflicted actor fixture used by syncEntity.
const group = { userData: {}, parent: {} }; // Minimal THREE-like avatar root accepted by the authored emitter factory.
burning.set(entity, 30);
assert.equal(api.syncEntity(entity, group), true, 'positive Burning Health attaches a flame immediately when the campfire emitter is cached');
assert.equal(schedulerEnabled, true, 'first active flame wakes the shared scheduler');
assert.equal(createdEmitter.group, group, 'fire emitter is parented to the afflicted avatar root');
assert.equal(createdEmitter.emitter.id, 'burning_health_fire', 'runtime clone gets a dedicated diagnostic emitter id');
assert.equal(createdEmitter.emitter.type, 'fire', 'the selected authored furniture emitter is the fire emitter');
assert.equal(createdEmitter.emitter.attachedPartId, undefined, 'campfire-only ash attachment is removed for character roots');
assert.equal(createdEmitter.emitter.rate, 38, 'authored campfire flame tuning is reused instead of duplicated');
assert.equal(createdEmitter.maxParticles, 40, 'Burning presentation retains the lightweight authored emitter cap');
assert.equal(createdEmitter.points.renderOrder, 3, 'flames render after character PNG planes at order 2');
assert.equal(createdEmitter.points.material.depthTest, true, 'world occlusion stays enabled');

assert.equal(updates, 1, 'attachment immediately seeds visible particles');
schedulerRecord.callback({ timestamp: 1016, deltaMs: 16 });
assert.equal(updates, 2, 'active Burning Health advances the authored particle visual once per scheduler frame');

burning.set(entity, 0);
schedulerRecord.callback({ timestamp: 1032, deltaMs: 16 });
assert.equal(disposals, 1, 'flame is disposed as soon as Burning Health reaches zero');
assert.equal(schedulerEnabled, false, 'scheduler sleeps after the last flame is extinguished');
assert.equal(api.debugSnapshot().activeEntities, 0, 'mobile debug snapshot reports no lingering Burning VFX');

burning.set(entity, 12);
api.syncEntity(entity, group);
assert.equal(api.debugSnapshot().activeEntities, 1, 'reapplying Burning Health can attach a fresh flame');
api.disposeEntity(entity);
assert.equal(disposals, 2, 'explicit entity despawn cleanup disposes its flame');
assert.equal(api.debugSnapshot().activeEntities, 0, 'despawn cleanup leaves no active VFX records');

// Living Flame applies Kindling before it ever ignites into ordinary Burning.
burning.set(entity, 0);
kindling.set(entity, 6);
assert.equal(api.syncEntity(entity, group), true, 'Kindling alone gives the player visible fire');
assert.equal(api.debugSnapshot().entities[0].kindling, 6, 'mobile diagnostics expose Kindling');
const beforeSync = updates; // Confirms repeated mesh sync does not restart the particle population.
api.syncEntity(entity, group);
assert.equal(updates, beforeSync, 'ordinary mesh sync retains the existing emitter');
kindling.set(entity, 0);
burning.set(entity, 6);
schedulerRecord.callback({ timestamp: 1048, deltaMs: 16 });
assert.equal(disposals, 2, 'Kindling converting into Burning does not flicker or recreate fire');
const replacementGroup = { userData: {}, parent: {} }; // Replacement avatar root used after a rebuild.
api.syncEntity(entity, replacementGroup);
assert.equal(disposals, 3, 'rebuilding an avatar disposes only the old emitter');
assert.equal(group.userData.hobunjiBurningHealthVfx, false);
assert.equal(replacementGroup.userData.hobunjiBurningHealthVfx, true);
replacementGroup.parent = null;
schedulerRecord.callback({ timestamp: 1100, deltaMs: 16 });
schedulerRecord.callback({ timestamp: 2400, deltaMs: 16 });
assert.equal(api.debugSnapshot().activeEntities, 0, 'detached avatar flames are cleaned up');
assert.equal(schedulerEnabled, false);

const enemy = { id: 'enemy' }; // Confirms a player's extinguish does not stop another burning actor.
const enemyGroup = { userData: {}, parent: {} }; // Enemy avatar fixture sharing the same scheduler.
api.syncEntity(entity, group);
burning.set(enemy, 8);
api.syncEntity(enemy, enemyGroup);
assert.equal(api.debugSnapshot().activeEntities, 2);
burning.set(entity, 0);
schedulerRecord.callback({ timestamp: 2500, deltaMs: 16 });
assert.equal(api.debugSnapshot().activeEntities, 1);
assert.equal(schedulerEnabled, true, 'enemy fire continues after player fire is extinguished');
burning.set(enemy, 0);
schedulerRecord.callback({ timestamp: 2516, deltaMs: 16 });
assert.equal(schedulerEnabled, false);

// Range gating never changes affliction state and permits visual recreation.
const combatCore = fs.readFileSync('docs/js/combat/combat-core.js','utf8');
const rangeStart = combatCore.indexOf('  const COMBAT_VFX_RANGE_TILES');
const rangeEnd = combatCore.indexOf('  function spawnMeleeTrail(',rangeStart);
assert.ok(rangeStart>=0 && rangeEnd>rangeStart);
const player={x:0,y:0}, scene={};
const deps={TILE:64,player,getCurrentArea:()=> 'forest',getActiveScene:()=>scene};
windowStub.Combat.shouldPresentCombatVfx=vm.runInNewContext('(function(deps){'+combatCore.slice(rangeStart,rangeEnd)+';return shouldPresentCombatVfx;})',{})(deps);
Object.assign(enemy,{x:24*64+1,y:0,areaId:'forest'});
burning.set(enemy,8);
assert.equal(api.syncEntity(enemy,enemyGroup),false,'far enemies never allocate a burning emitter');
assert.equal(burning.get(enemy),8);
enemy.x=24*64;
assert.equal(api.syncEntity(enemy,enemyGroup),true,'nearby enemies resume burning visuals');
enemy.x+=1;
schedulerRecord.callback({timestamp:2532,deltaMs:16});
assert.equal(api.debugSnapshot().activeEntities,0,'leaving the range releases the emitter');
assert.equal(burning.get(enemy),8,'presentation range does not clear damage state');
enemy.x=0;
assert.equal(api.syncEntity(enemy,enemyGroup),true);
assert.equal(windowStub.Combat.shouldPresentCombatVfx(enemy,{}),false,'inactive scene rejected');
enemy.areaId='other';
assert.equal(windowStub.Combat.shouldPresentCombatVfx(enemy),false,'inactive area rejected');
assert.equal(windowStub.Combat.shouldPresentCombatVfx(player),true,'player presentation never culled');
api.disposeEntity(enemy);
const perchedPet = {stableRole:'shoulderPet', x:0, y:0, areaId:'forest'}; // Stale legacy buildup must never create a particle record.
burning.set(perchedPet, 8);
assert.equal(api.syncEntity(perchedPet, enemyGroup),false);
assert.equal(api.debugSnapshot().activeEntities,0);
assert.equal(schedulerEnabled,false);

// A live anatomical canonical mini flame replaces the old center flame, but never the corpse or unavailable-rig fallback.
const localizedActor={id:'localized',health:100,x:0,y:0,areaId:'forest'};
let local=false;windowStub.StatusVfx={hasLocalizedFire:e=>e===localizedActor&&local};
burning.set(localizedActor,20);
assert.equal(api.syncEntity(localizedActor,group),true);
local=true;assert.equal(api.syncEntity(localizedActor,group),false);assert.equal(api.debugSnapshot().activeEntities,0);
local=false;assert.equal(api.syncEntity(localizedActor,group),true);
localizedActor.health=0;local=true;assert.equal(api.syncEntity(localizedActor,group),true);
api.disposeEntity(localizedActor);
console.log('Burning Health authored fire-emitter regression passed');
