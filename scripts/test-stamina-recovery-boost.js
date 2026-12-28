#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Verifies the global 25% Stamina-recovery increase without altering non-Stamina recovery.
const fs = require('node:fs'); // Reads the production ResourceSystem so the test exercises the shipped implementation.
const vm = require('node:vm'); // Executes the browser module in a small deterministic fixture.

const resourceSource = fs.readFileSync('docs/js/combat/resource-system.js', 'utf8'); // Production Stamina/exhaustion/affliction recovery authority under test.
let nowMs = 10000; // Used by ResourceSystem's quiet/rested timing checks.
class TestCustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
  }
}

const windowStub = {
  SCRATCHBONES_CONFIG: {
    game: {
      combat: {
        resourceSystem: {
          quietSeconds: 3,
          staminaRegenPerSec: 14,
          healthRegenPerSec: 1.2,
          afflictionRecoveryPerSec: 3.6,
          bleedTickPerSec: 5,
          burnTickPerSec: 18,
          poisonTickPerSec: 1.8,
          exhaustionRegenPerSec: 24,
          pukeChancePerSec: 0,
          footingMax: 100,
          footingRegenPerSec: 6,
        },
      },
    },
  },
  dispatchEvent() {},
}; // Minimal browser window used by the production module.

const context = {
  console,
  Math,
  Date,
  Number,
  Object,
  Set,
  Map,
  performance: { now: () => nowMs },
  CustomEvent: TestCustomEvent,
  window: windowStub,
}; // VM globals required by ResourceSystem.

vm.runInNewContext(resourceSource, context, { filename: 'resource-system.js' });
const ResourceSystem = windowStub.ResourceSystem; // Production API used for every numeric assertion below.
assert(ResourceSystem, 'ResourceSystem registers its browser API');

function makeEntity(overrides = {}) {
  const entity = {
    health: 100,
    maxHealth: 100,
    stamina: 0,
    maxStamina: 100,
    footing: 100,
    maxFooting: 100,
    lastAttackAttemptAt: nowMs,
    lastAttackReceivedAt: nowMs,
    ...overrides,
  }; // Neutral entity fixture; attack timestamps default to non-rested recovery.
  ResourceSystem.initEntity(entity);
  return entity;
}

// Ordinary non-rested recovery: 14/s becomes 17.5/s.
{
  const entity = makeEntity();
  ResourceSystem.tick(entity, 1, { healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert.equal(entity.stamina, 17.5, 'ordinary Stamina recovery is 25% faster');
}

// Quiet/rested recovery keeps the existing x2 bonus on top of the new x1.25 baseline.
{
  const entity = makeEntity({ lastAttackAttemptAt: nowMs - 4000, lastAttackReceivedAt: nowMs - 4000 });
  ResourceSystem.tick(entity, 1, { healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert.equal(entity.stamina, 35, 'rested Stamina recovery remains x2 after the global 25% increase');
}

// Existing player recovery buffs still multiply the faster baseline rather than replacing it.
{
  const entity = makeEntity();
  windowStub.Combat = { deps: { player: entity } };
  windowStub.AlchemySystem = { getStaminaRegenMultiplier: () => 1.2 };
  ResourceSystem.tick(entity, 1, { healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert.equal(entity.stamina, 21, 'player Stamina-regen buffs compose with the global x1.25 recovery rate');
  delete windowStub.Combat;
  delete windowStub.AlchemySystem;
}

// A held-action regeneration blocker pauses ordinary Stamina without suppressing unrelated resource ticks.
{
  const entity = makeEntity({ stamina: 10, health: 90 });
  ResourceSystem.setStaminaRegenBlocked(entity, 'blink-dodge-hold', true);
  ResourceSystem.tick(entity, 1, { healthRegenPerSec: 1, footingRegenPerSec: 0 });
  assert.equal(entity.stamina, 10, 'ordinary Stamina regeneration pauses while a hold blocker is active');
  assert.equal(entity.health, 91, 'Stamina regeneration blocking does not pause Health regeneration');
  assert.equal(ResourceSystem.getStaminaRegenBlockers(entity).join(','), 'blink-dodge-hold', 'debug API reports the active blocker source');
}

// Blockers compose by source: clearing one held action cannot re-enable regen while another still owns a lock.
{
  const entity = makeEntity({ stamina: 10 });
  ResourceSystem.setStaminaRegenBlocked(entity, 'blink-dodge-hold', true);
  ResourceSystem.setStaminaRegenBlocked(entity, 'counter-shield-hold', true);
  ResourceSystem.setStaminaRegenBlocked(entity, 'blink-dodge-hold', false);
  ResourceSystem.tick(entity, 1, { healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert.equal(entity.stamina, 10, 'remaining hold blocker keeps ordinary Stamina regeneration paused');
  ResourceSystem.setStaminaRegenBlocked(entity, 'counter-shield-hold', false);
  ResourceSystem.tick(entity, 1, { healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert.equal(entity.stamina, 27.5, 'ordinary Stamina regeneration resumes after the final blocker clears');
}

// Exhausted/black-Stamina recovery: 24/s becomes 30/s.
{
  const entity = makeEntity();
  entity.exhaustion.active = true;
  entity.exhaustion.blackStamina = 0;
  ResourceSystem.tick(entity, 1, { staminaRegenPerSec: 0, healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert.equal(entity.exhaustion.blackStamina, 30, 'Exhausted black-Stamina debt recovers 25% faster');
  assert.equal(entity.stamina, 0, 'ordinary Stamina stays locked while Exhausted');
}

// Held-action blockers also pause Exhausted black-Stamina regeneration until the hold releases.
{
  const entity = makeEntity();
  entity.exhaustion.active = true;
  entity.exhaustion.blackStamina = 25;
  ResourceSystem.setStaminaRegenBlocked(entity, 'counter-shield-hold', true);
  ResourceSystem.tick(entity, 1, { staminaRegenPerSec: 0, healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert.equal(entity.exhaustion.blackStamina, 25, 'black-Stamina regeneration pauses while a hold blocker is active');
  ResourceSystem.setStaminaRegenBlocked(entity, 'counter-shield-hold', false);
  ResourceSystem.tick(entity, 1, { staminaRegenPerSec: 0, healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert.equal(entity.exhaustion.blackStamina, 55, 'black-Stamina regeneration resumes after the hold blocker clears');
}

// Stamina's x1.25 recovery boost composes with slow brittle/starved natural recovery.
{
  const entity = makeEntity({ stamina: 50 });
  ResourceSystem.addAffliction(entity, 'windedStamina', 10);
  ResourceSystem.addAffliction(entity, 'bruisedHealth', 10);
  ResourceSystem.tick(entity, 1, { staminaRegenPerSec: 0, healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert.equal(ResourceSystem.getAffliction(entity, 'windedStamina'), 6.4, 'Winded Stamina recovers at 80% of the 1.25x Stamina-affliction rate');
  assert.equal(ResourceSystem.getAffliction(entity, 'bruisedHealth'), 9.1, 'Brittle Bruised Health recovers at a quarter of the former base rate');
}

console.log('Stamina recovery x1.25 regression passed');

// Exhaustion penalties apply once to each incoming hit channel, not self-costs.
for (const [black, active, stat, incoming] of [[100,false,1,1],[100,true,1,1],[99,true,.7425,1.2575],[50,true,.375,1.625],[0,true,0,2]]) {
  const actor=makeEntity(); actor.exhaustion={active,blackStamina:black};
  assert(Math.abs(ResourceSystem.exhaustionStatMultiplier(actor)-stat)<1e-9);
  assert(Math.abs(ResourceSystem.exhaustionIncomingMultiplier(actor)-incoming)<1e-9);
  assert(Math.abs(ResourceSystem.getExhaustionSpeed(actor)-Math.max(.2,stat))<1e-9);
  const hit=ResourceSystem.applyDamage(actor,10,{fixedAfflictionBuildup:{bleedingHealth:10}});
  assert(Math.abs(hit-10*incoming)<=.051);
  assert(Math.abs(ResourceSystem.getAffliction(actor,'bleedingHealth')-10*incoming)<=.051);
  assert(Math.abs(ResourceSystem.spendFooting(actor,10,'hit')-10*incoming)<=.051);
  assert.equal(ResourceSystem.spendFooting(actor,5,'Living Gust self-Footing'),5);
}

 // Storm exposure is a single directional application per gust, not a new hit on every resource tick.
{
  const player = makeEntity({ stamina: 100, x: 64, y: 64 });
  const enemy = makeEntity({ stamina: 100, x: 64, y: 64, areaId: 'farm' });
  const remote = makeEntity({ stamina: 100, x: 64, y: 64, areaId: 'town' });
  const scene = {}; // One shared active scene; fire queries must not scale with the actor count.
  let area = 'farm', strength = 1, fireSources = [], fireReads = 0, randomCalls = 0, playerApplications = 0;
  windowStub.Combat = { deps: { player, TILE: 64, getCurrentArea: () => area, getActiveScene: () => scene, worldSurfaceY: () => 0 } };
  windowStub.TothalBlizzard = { stormIntensityFor: () => strength };
  windowStub.PersistentGroundFire = { plasmFireSources: () => { fireReads++; return fireSources; } };
  windowStub.GameRandom = { random: () => (++randomCalls % 8) / 8 };
  windowStub.Music = { restartWindblownSource: actor => { if (actor === player) playerApplications++; } };
  const id = 'windblownStamina';
  const tick = (actor, dt) => ResourceSystem.tick(actor, dt, { staminaRegenPerSec: 0, healthRegenPerSec: 0, footingRegenPerSec: 0 });
  for (let i = 0; i < 60; i++) tick(player, 1 / 60);
  assert.equal(ResourceSystem.getAffliction(player, id), 8, 'sub-tenth gust grants accumulate at the authored rate');
  assert.equal(playerApplications, 1, 'continuous buildup does not restart sound every frame');
  const direction = ResourceSystem.movementDebug(player).windYawDeg;
  tick(enemy, 1);
  assert.equal(ResourceSystem.getAffliction(enemy, id), 8, 'the same storm authority applies to enemies');
  assert.equal(fireReads, 1, 'nearby actor ticks share one physical-fire snapshot');
  tick(remote, 1);
  assert.equal(ResourceSystem.getAffliction(remote, id), 0, 'off-area actors do not inherit local weather');
  tick(player, 3);
  assert.equal(ResourceSystem.getAffliction(player, id), 32);
  assert.equal(ResourceSystem.movementDebug(player).windYawDeg, direction, 'one gust keeps its direction');
  tick(player, .5);
  assert.equal(ResourceSystem.getAffliction(player, id), 31.5, 'lull allows quarter-speed recovery');
  assert.equal(playerApplications, 1);
  tick(player, .5);
  assert.equal(playerApplications, 2, 'next gust is one fresh application');
  assert.notEqual(ResourceSystem.movementDebug(player).windYawDeg, direction);
  ResourceSystem.addAffliction(player, id, 1);
  assert.equal(playerApplications, 3, 'combat applications still restart immediately during a storm');
  const beforeFire = ResourceSystem.getAffliction(player, id);
  fireSources = [{ x: 1, z: 1, y: 0, radius: 1.5 }];
  nowMs += 151;
  tick(player, 1);
  assert(Math.abs(ResourceSystem.getAffliction(player, id) - (beforeFire - 3.375)) <= .11, 'nearby fire cancels buildup and triples passive recovery');
  assert.equal(ResourceSystem.movementDebug(player).stormWindPhaseS, null, 'fire terminates the old gust');
  const beforeIndoor = ResourceSystem.getAffliction(player, id);
  area = 'map_i_test';
  tick(player, 1);
  assert(Math.abs(ResourceSystem.getAffliction(player, id) - Math.max(0, beforeIndoor - 3.375)) <= .11, 'interior independently accelerates removal even during a storm');
  area = 'farm'; fireSources = []; nowMs += 151;
  const previousApplications = playerApplications;
  tick(player, .5);
  assert.equal(playerApplications, previousApplications + 1, 'returning outdoors starts a fresh gust');
  strength = 0;
  const beforeClear = ResourceSystem.getAffliction(player, id);
  tick(player, .5);
  assert(ResourceSystem.getAffliction(player, id) < beforeClear, 'clear weather restores ordinary recovery');
  strength = 1;
  const unregister = ResourceSystem.registerStatModifierProvider((_actor, key) => key === 'incomingAffliction' ? 1.27 : 1);
  const amounts = [];
  for (const fps of [10, 30, 60, 144]) {
    const actor = makeEntity({ stamina: 100, x: 64, y: 64 });
    windowStub.Combat.deps.player = actor;
    for (let i = 0; i < fps; i++) tick(actor, 1 / fps);
    amounts.push(ResourceSystem.getAffliction(actor, id));
  }
  assert(amounts.every(amount => amount === 10.1), 'incoming affliction modifiers are accumulated before quantization at every tick rate');
  unregister();
  // Check the original buildup rate against the reduced recovery over multiple gust/lull cycles.
  for (const fps of [10, 30, 60, 144, 240]) {
    const actor = makeEntity({ stamina: 100, x: 64, y: 64, lastAttackAttemptAt: nowMs - 4000, lastAttackReceivedAt: nowMs - 4000 });
    windowStub.Combat.deps.player = actor;
    strength = .12; // Authored onset intensity, even while quiet/rested.
    for (let i = 0; i < fps * 9; i++) tick(actor, 1 / fps);
    assert.equal(ResourceSystem.getAffliction(actor, id), 5.4, 'mild wind accumulates across two gust/lull cycles');
    strength = 1;
    for (let i = 0; i < fps * 18; i++) tick(actor, 1 / fps);
    assert(ResourceSystem.getAffliction(actor, id) >= 98.8, 'original peak buildup reaches the cap despite rested recovery');
  }
  // Natural recovery is reduced globally, not just in weather; direct cleanses remain exact.
  strength = 0;
  for (const fps of [10, 60, 144, 240]) {
    for (const rested of [false, true]) {
      const actor = makeEntity({ stamina: 100, x: 64, y: 64, ...(rested ? { lastAttackAttemptAt: nowMs - 4000, lastAttackReceivedAt: nowMs - 4000 } : {}) });
      windowStub.Combat.deps.player = actor;
      ResourceSystem.addAffliction(actor, id, 40);
      ResourceSystem.addAffliction(actor, 'leadboundStamina', 40);
      for (let i = 0; i < fps * 4; i++) tick(actor, 1 / fps);
      assert.equal(ResourceSystem.getAffliction(actor, id), rested ? 0 : 17.5, 'combat-inflicted Windblown sheds at punisher pace once clear of the storm and not walking with it');
      assert.equal(ResourceSystem.getAffliction(actor, 'leadboundStamina'), rested ? 4 : 22, 'other affliction recovery is unchanged');
      assert.equal(ResourceSystem.removeAffliction(actor, id, 10), rested ? 0 : 10, 'explicit cleanses are not slowed');
    }
  }
  strength = 1;
  windowStub.Combat.deps.player = player;
  const offFloor = makeEntity({ stamina: 100, x: 64, y: 64, physicalFeetY: 3 });
  windowStub.Combat.deps.player = offFloor;
  fireSources = [{ x: 1, z: 1, y: 0, radius: 1.5 }];
  nowMs += 151;
  tick(offFloor, 1);
  assert.equal(ResourceSystem.getAffliction(offFloor, id), 8, 'fires on other elevations cannot shelter an actor');
  fireSources = [];
  nowMs += 151;
  ResourceSystem.addAffliction(offFloor, id, 100);
  const cappedDirection = ResourceSystem.movementDebug(offFloor).windYawDeg;
  ResourceSystem.addAffliction(offFloor, id, 1);
  assert.equal(ResourceSystem.getAffliction(offFloor, id), 100, 'Windblown cap is unchanged');
  assert.notEqual(ResourceSystem.movementDebug(offFloor).windYawDeg, cappedDirection, 'a hit at cap still changes direction');
  delete windowStub.Combat; delete windowStub.TothalBlizzard; delete windowStub.PersistentGroundFire; delete windowStub.GameRandom; delete windowStub.Music;
}
console.log('Tothal storm Windblown exposure, directional gusts and warmth recovery passed');

// Actual production ticks across common game/LOD frequencies yield identical totals.
for (const hz of [10,20,30,60,120,144]) {
  const actor = makeEntity({health:50, footing:50});
  const tired = makeEntity({exhaustion:{active:true,blackStamina:10}});
  for (let i=0;i<hz;i++) {
    ResourceSystem.tick(actor,1/hz);
    ResourceSystem.tick(tired,1/hz);
  }
  assert.equal(actor.health,51.2,'Health at '+hz);
  assert.equal(actor.stamina,17.5,'Stamina at '+hz);
  assert.equal(actor.footing,56,'Footing at '+hz);
  assert.equal(tired.exhaustion.blackStamina,40,'black Stamina at '+hz);
}
