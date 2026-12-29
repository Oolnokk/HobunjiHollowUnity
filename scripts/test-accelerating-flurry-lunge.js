'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const config = JSON.parse(fs.readFileSync('docs/config/combat/attack-values.json', 'utf8')); // Authored base tuning.
const source = fs.readFileSync('docs/js/combat/combat-flurry.js', 'utf8'); // Execute the production ability.
const tile = 64; // Test world tile size in pixels.
const baseLunge = tile * 1.5; // Full ordinary combo step distance.
const growth = 1.1; // Each accepted movement lunge increases the next budget by 10%.
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`); // Iterative multiplication and exponentiation can round differently.
let simulatedShove = 0; // Native knockback receipt used by the pursuit cases below.
let denyLunge = false; // Simulate native aerial refusal without suppressing the attack.
let time = 0, ability, staggered = false, mastery = 0, modifier = 1, hits = 0, rejected = false; // Controlled clock, registered ability, and runtime modifiers.
const lunges = [], actions = [], contexts = [], costs = [], visuals = []; // Calls observed at real production dependency boundaries.
const player = { x: 0, y: 0, angle: 0, lunging: false }; // Native movement owns this flag.
const target = { health: 1000, areaId: 'test', x: 20, y: 0, def: { label: 'Target' } }; // Real hit for aerial follow-up.
const deps = {
  player, TILE: tile, hostileObjects: [target], getCurrentArea: () => 'test',
  currentWeaponKey: () => 'test', currentWeaponDamageType: () => 'sharp',
  weaponAbility: () => ({ damage: 10, rangePx: 128, knockbackPxS: 100 }),
  triggerWeaponHoldVisual(...args) { return this.triggerWeaponSwingVisual(...args); }, triggerWeaponSwingVisual(duration, options) { visuals.push({ duration, options }); }, showToast() {}, awardWeaponMasteryXp() {},
  beginCombatLunge(distance, duration, hop, cone) { assert.equal(player.lunging, false); if (denyLunge) return false; lunges.push({ distance, duration, hop, cone }); player.lunging = true; return true; },
  getPlayerMeleeAimPitch: () => 0.25,
  damageCreature(c, damage) { if (rejected) return false; c.health -= damage; if (simulatedShove > 0) c._knockbackCollisionImpact = { intendedPx: simulatedShove }; return true; },
};
const window = {
  Combat: {
    deps, abilities: { register(id, value) { if (id === 'acceleratingFlurry') ability = value; } },
    isStaggered: () => staggered, setMovementSpeedMul() {},
    meleeHit(attacker, target, geometry) { assert.equal(attacker, player); assert.equal(geometry.pitch, 0.25); return true; },
    beginStagedAction: action => actions.push(action),
    playerMeleeThreat: (rangePx, halfConeRad, options) => ({ rangePx, halfConeRad, ...options }),
  },
  CombatProgression: { getEffects: () => ({ afflictions: {}, stats: { lungeMul: mastery } }) },
  ResourceSystem: { spendStamina: (p, cost) => costs.push(cost), getExhaustionSpeed: () => 1 },
  CombatAttackEvents: { prepare(context) { contexts.push(context); return { modifiers: { lunge: modifier }, afflictionBonuses: {} }; } },
  PlayerLunge: { confirmEnemyHit() { hits++; } },
};
require('./support/instant-attack-commit')(window);
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-combo.js', 'utf8'), { window, performance: { now: () => time * 1000 }, console });
vm.runInNewContext(source, { window, performance: { now: () => time * 1000 }, console });
window.Combat.applyFlurryConfig(config.flurry);
vm.runInNewContext(fs.readFileSync('docs/js/combat/combo-maneuvers.js', 'utf8'), { window });
const triple = window.ComboManeuvers.get('comboTripleStrike'); // Authored sweep follow-up, using the real maneuver timing resolver.
const tripleImpact = window.ComboManeuvers.impactStep(config.combo.swingCombo[1], triple, 0);
const tripleCadence = tripleImpact.windupS + tripleImpact.strikeS;
near(config.flurry.NEXT_STRIKE_BASE_S - config.flurry.NEXT_STRIKE_DECAY_PER_STRIKE, tripleCadence);
assert.equal(config.flurry.LUNGE_TILE_MUL, config.combo.LUNGE_SCALE);
assert.equal(window.Combat.flurryData.LUNGE_TILE_MUL, 1.5);
assert.equal(config.flurry.LUNGE_DISTANCE_GROWTH, growth);
assert.equal(window.Combat.flurryData.LUNGE_DISTANCE_GROWTH, growth);
ability.onHoldStart();
assert.equal(costs.length, 0, 'hold entry alone must not pay before input ownership is settled');
ability.onHoldUpdate(); // First eligible update at the very same clock time: no extra startup delay.
assert.equal(lunges.length, 1);
assert.equal(costs.length, 1);
assert.equal(actions.length, 1);
near(window.Combat.flurryDebug.snapshot().nextStrikeDelayS, tripleCadence);
ability.onHoldUpdate();
assert.equal(costs.length, 1, 'immediate startup must not bypass the repeat guard');
time = 1;
ability.onHoldUpdate();
assert.equal(lunges.length, 1);
assert.equal(lunges[0].distance, baseLunge);
assert.equal(lunges[0].duration, config.flurry.WINDUP_S + config.flurry.STRIKE_S);
assert.equal(lunges[0].hop, 0);
assert.equal(lunges[0].cone.rangePx, contexts[0].rangePx);
assert.equal(lunges[0].cone.halfConeRad, contexts[0].halfConeRad);
assert.equal(actions[0].data.meleeThreat.lungePx, baseLunge);
// Execute the real core stage tick: no damage at the old, early windup endpoint.
const core = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8'); // Extract only the production stage clock, which has no rendering dependencies.
const stageTickSource = core.slice(core.indexOf('  function updateStagedAction(action, dt) {'), core.indexOf('\n  function update(dt) {', core.indexOf('  function updateStagedAction(action, dt) {')));
const tickStage = new Function('window', 'deps', 'fireStagedStrike', 'finishStagedAction', 'getPlayerAttackFrameDelta', stageTickSource + '\nreturn updateStagedAction;')(window, deps,
  a => { a.strikeFired = true; a.onStrike(); }, a => { a.phase = 'done'; a.onComplete(); }, dt => dt); // Isolated fixture has no published browser frame.
const firstAction = Object.assign(actions[0], { t: 0, totalS: actions[0].windupS + actions[0].strikeS }); // Minimal real action timing state.
tickStage(firstAction, config.flurry.WINDUP_S);
assert.equal(hits, 0);
assert.equal(firstAction.strikeFired, undefined);
tickStage(firstAction, firstAction.totalS - firstAction.t + 0.000001);
assert.equal(hits, 1);
assert.equal(firstAction.phase, 'done');
time += 1;
ability.onHoldUpdate(); // Previous movement has not yet finished: no duplicate payment or strike.
assert.equal(lunges.length, 1);
assert.equal(costs.length, 1);
player.lunging = false;
staggered = true;
ability.onHoldUpdate();
assert.equal(lunges.length, 1);
assert.equal(costs.length, 1);
staggered = false;
window.FeyHypedAttacks = { isReplaying: actor => actor === player }; // Even a held input with no active lunge must respect the paid echo lock.
ability.onHoldUpdate();
assert.equal(costs.length, 1, 'held flurry cannot consume another payment during the independent Hyped echo');
assert.equal(actions.length, 1);
window.FeyHypedAttacks.isReplaying = () => false;
for (let i = 1; i < 16; i++) {
  player.lunging = false;
  time += 1;
  ability.onHoldUpdate();
  assert.equal(lunges.length, i + 1);
  assert.equal(actions.length, i + 1);
  const expectedLunge = baseLunge * growth ** i; // Each committed strike compounds independently of wall stops and stagger pauses.
  near(lunges[i].distance, expectedLunge);
  near(lunges[i].distance, lunges[i - 1].distance * growth);
  near(contexts[i].lungePx, expectedLunge);
  near(actions[i].data.meleeThreat.lungePx, expectedLunge);
  assert.equal(costs[i], config.flurry.COST_BASE + i * config.flurry.COST_PER_STRIKE);
  const expectedDelay = Math.max(config.flurry.NEXT_STRIKE_MIN_S, config.flurry.NEXT_STRIKE_BASE_S - (i + 1) * config.flurry.NEXT_STRIKE_DECAY_PER_STRIKE); // Accelerated interval for this strike.
  assert.equal(lunges[i].duration, Math.min(config.flurry.WINDUP_S + config.flurry.STRIKE_S, expectedDelay));
  assert.equal(actions[i].windupS, lunges[i].duration);
  assert.equal(actions[i].strikeS, 0);
  assert.equal(visuals[i].duration, lunges[i].duration);
  player.lunging = false;
  time += expectedDelay + 0.001; // Make the next strike actually due while the previous stage remains pending.
  ability.onHoldUpdate(); // Even an early movement stop cannot start a second paid strike before the first impact.
  assert.equal(costs.length, i + 1);
  actions[i].onComplete();
}
assert.equal(lunges[15].duration, config.flurry.NEXT_STRIKE_MIN_S);
near(window.Combat.flurryDebug.snapshot().lastRequestedLungePx, baseLunge * growth ** 15);
near(window.Combat.flurryDebug.snapshot().nextLungeMultiplier, growth ** 16);
player.lunging = false;
mastery = 0.5;
modifier = 2;
time += 1;
ability.onHoldUpdate();
near(contexts[16].lungePx, baseLunge * 1.5 * growth ** 16);
near(lunges[16].distance, baseLunge * 3 * growth ** 16);
near(actions[16].data.meleeThreat.lungePx, baseLunge * 3 * growth ** 16);
rejected = true;
actions[16].onStrike();
assert.equal(hits, 1, 'rejected damage cannot grant an aerial hit confirmation');
actions[16].onCancel();
ability.onHoldEnd();
time += 1;
player.lunging = false;
ability.onHoldUpdate();
assert.equal(lunges.length, 17);
assert.equal(window.Combat.flurryData.getNextLungeMultiplier(), 1);
ability.onHoldStart();
time += 1;
ability.onHoldUpdate();
assert.equal(lunges[17].distance, baseLunge * 3, 'fresh hold resets the growth, but still applies both buffs');
assert.equal(window.Combat.flurryData.getNextLungeMultiplier(), growth);
actions[17].onComplete();
ability.onHoldEnd();
player.lunging = false;
window.Combat.applyFlurryConfig({ LUNGE_TILE_MUL: 0.25 });
assert.equal(window.Combat.flurryData.LUNGE_TILE_MUL, 0.25);
window.Combat.applyFlurryConfig({ LUNGE_TILE_MUL: -1 });
assert.equal(window.Combat.flurryData.LUNGE_TILE_MUL, 0.25);
// Verify the real HUD profile consumes the new base tuning, not its old range-as-lunge estimate.
const hud = fs.readFileSync('docs/js/combat/melee-hud-reticle.js', 'utf8'); // Extract the read-only profile owner without booting the DOM.
const profileSource = hud.slice(hud.indexOf('  function baseAttackProfile('), hud.indexOf('\n  function profiles()'));
const profile = new Function('window', 'THREE', 'SLOT_IDS', 'SLOT_LABELS', profileSource + '\nreturn baseAttackProfile;')(window, { MathUtils: { degToRad: n => n * Math.PI / 180 } }, ['hold1'], ['Held 1']);
window.Combat.applyFlurryConfig(config.flurry);
mastery = 0;
deps.getPlayerMeleeAimPitch = () => 0;
const preview = profile('hold1', 'acceleratingFlurry', deps); // Initial ground-strike envelope.
assert.equal(preview.lungePx, baseLunge);
assert.equal(preview.attackRangePx, 128);
assert.equal(preview.reachPx, 128 + baseLunge);
assert.equal(preview.previewColliderRangePx, preview.reachPx);
assert.equal(preview.halfConeRad, 29 * Math.PI / 180);
mastery = 0.5;
const masteredPreview = profile('hold1', 'acceleratingFlurry', deps); // Mastered approach must match attack preparation before cross-cutting modifiers.
assert.equal(masteredPreview.lungePx, baseLunge * 1.5);
assert.equal(masteredPreview.reachPx, 128 + baseLunge * 1.5);
ability.onHoldStart();
time += 1;
ability.onHoldUpdate();
const heldPreview = profile('hold1', 'acceleratingFlurry', deps); // Next strike includes growth without triggering a prepare hook.
near(heldPreview.lungePx, baseLunge * 1.5 * growth);
near(heldPreview.reachPx, 128 + baseLunge * 1.5 * growth);
assert.ok(Math.abs(heldPreview.halfConeRad - 30.4 * Math.PI / 180) < 1e-9);
window.ResourceSystem.movementMultiplier = (_player, mode) => { assert.equal(mode, 'lunge'); return 2; };
near(profile('hold1', 'acceleratingFlurry', deps).lungePx, baseLunge * 1.5 * growth * 2);
window.EnchantmentSystem = { hasBase: () => true, getEnchantmentPowerMultiplier: () => 2, levelMultiplier: () => 1.5, TUNING: { LIVING_GUST_LUNGE_MULTIPLIER: 1.25 } };
near(profile('hold1', 'acceleratingFlurry', deps).lungePx, baseLunge * 1.5 * growth * 2 * 1.75);
ability.onHoldEnd();
assert.equal(window.Combat.flurryData.getNextLungeMultiplier(), 1);
actions.at(-1).onComplete();
player.lunging = false;
denyLunge = true;
rejected = false;
deps.getPlayerMeleeAimPitch = () => 0.25; // Restore the live hit fixture after horizontal HUD projections.
const beforeDenied = lunges.length; // Denied movement can strike but cannot advance or borrow hit-confirm permission.
ability.onHoldStart();
time += 1;
ability.onHoldUpdate();
assert.equal(lunges.length, beforeDenied);
assert.equal(window.Combat.flurryData.getNextLungeMultiplier(), 1);
assert.equal(window.Combat.flurryDebug.snapshot().lastLungeStarted, false);
assert.ok(actions.at(-1).data.meleeThreat.lungePx > 0, 'the warning shows the planned lunge; denial is only known when the windup ends');
actions.at(-1).onStrike();
assert.equal(hits, 1, 'denied lunge cannot confirm another lunge serial');
actions.at(-1).onComplete();
denyLunge = false;
time += 1;
ability.onHoldUpdate();
assert.equal(lunges.at(-1).distance, baseLunge * 3);
assert.equal(window.Combat.flurryData.getNextLungeMultiplier(), growth);
ability.onHoldEnd();
window.Combat.applyFlurryConfig({ LUNGE_DISTANCE_GROWTH: 0.5 });
assert.equal(window.Combat.flurryData.LUNGE_DISTANCE_GROWTH, growth);
actions.at(-1).onComplete();
player.lunging = false;
const beforeRestart = costs.length; // Track fresh input ownership without advancing the clock.
ability.onHoldStart();
ability.onHoldEnd();
ability.onHoldUpdate();
assert.equal(costs.length, beforeRestart, 'release before the first update must not pay for a strike');
ability.onHoldStart();
staggered = true;
ability.onHoldUpdate();
assert.equal(costs.length, beforeRestart, 'immediate first strike must still obey stagger');
staggered = false;
ability.onHoldUpdate();
assert.equal(costs.length, beforeRestart + 1, 'first strike is eligible immediately after its blocker clears');
actions.at(-1).onComplete();
ability.onHoldEnd();
// Exercise the actual input owner as well as the actual flurry ability. The
// echo is a temporary action reservation, not a physical input cancellation.
player.lunging = false;
window.Combat.loadout = { getSlot: () => 'acceleratingFlurry' };
window.Combat.abilities.get = () => ability;
window.Combat.update = () => {};
window.addEventListener = () => {};
window.dispatchEvent = () => {};
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-input.js', 'utf8'), {
  window, performance: { now: () => time * 1000 }, console,
  document: { readyState: 'loading', addEventListener() {} }, CustomEvent: class {},
});
const input = window.Combat.input;
const beforePhysicalHold = costs.length; // Verify actual input threshold rather than calling the ability directly.
input.pressStart(1);
time += input.HOLD_THRESHOLD_S - .001;
input.update(input.HOLD_THRESHOLD_S - .001);
assert.equal(costs.length, beforePhysicalHold, 'a tap-eligible press must not start flurry');
time += .002;
input.update(.002);
assert.equal(costs.length, beforePhysicalHold + 1, 'the first paid windup starts on the hold-threshold frame, just like Charged Breaker');
near(window.Combat.flurryDebug.snapshot().nextStrikeDelayS, tripleCadence);
const paidBeforeEcho = costs.length;
assert.equal(window.Combat.flurryDebug.snapshot().active, true);
actions.at(-1).onComplete();
player.lunging = false;
window.FeyHypedAttacks.isReplaying = actor => actor === player;
time += 1;
input.update(1);
assert.equal(window.Combat.flurryDebug.snapshot().active, true, 'echo must preserve active flurry');
assert.equal(input.getState(1).down, true, 'echo must preserve the physical hold');
assert.equal(costs.length, paidBeforeEcho, 'echo never starts a third overlapping swing');
input.pressStart(2);
assert.equal(input.getState(2).down, false, 'echo blocks new attacks');
window.FeyHypedAttacks.isReplaying = () => false;
time += 1;
input.update(1);
assert.equal(costs.length, paidBeforeEcho + 1, 'held flurry automatically resumes');
assert.equal(window.Combat.flurryDebug.snapshot().strikes, 2, 'acceleration does not restart');
actions.at(-1).onComplete();
player.lunging = false;
window.FeyHypedAttacks.isReplaying = () => true;
input.pressEnd(1);
assert.equal(window.Combat.flurryDebug.snapshot().active, false, 'physical release still ends a flurry during replay');
window.FeyHypedAttacks.isReplaying = () => false;
time += 1;
input.update(1);
assert.equal(costs.length, paidBeforeEcho + 1, 'released flurry cannot restart after echo');
// A synthetic hold discovered only on release must not launch a stray strike.
const beforeReleaseOnly = costs.length;
input.pressStart(1);
time += input.HOLD_THRESHOLD_S + .01;
input.pressEnd(1);
assert.equal(costs.length, beforeReleaseOnly, 'release-only hold reconstruction must not commit a flurry strike');
// Normal held repeats respect the actual new timing, including attack-speed scaling.
deps.combatBurstSpeedScale = 2;
input.pressStart(1);
time += input.HOLD_THRESHOLD_S + .001;
input.update(input.HOLD_THRESHOLD_S + .001);
const paidAtStart = costs.length;
assert.equal(paidAtStart, beforeReleaseOnly + 1);
const firstInterval = tripleCadence / 2;
near(window.Combat.flurryDebug.snapshot().nextStrikeDelayS, firstInterval);
actions.at(-1).onComplete();
player.lunging = false;
time += firstInterval - .001;
input.update(firstInterval - .001);
assert.equal(costs.length, paidAtStart, 'no early repeat even when the stage has completed');
time += .002;
input.update(.002);
assert.equal(costs.length, paidAtStart + 1, 'the repeat starts as soon as the new cadence is due');
assert.ok(window.Combat.flurryDebug.snapshot().nextStrikeDelayS < firstInterval, 'the following strike still accelerates');
input.pressEnd(1);
// A landed strike funds exactly the next held lunge; a paid echo gets its own pursuit.
actions.at(-1).onComplete();
player.lunging = false;
deps.combatBurstSpeedScale = 1;
mastery = 0; modifier = 1; simulatedShove = 180;
ability.onHoldStart();
ability.onHoldUpdate();
const pursuedPrimary = actions.at(-1);
player.lunging = false;
pursuedPrimary.onStrike();
assert.equal(pursuedPrimary.deferCompletionThroughEcho, true);
assert.equal(pursuedPrimary.getFeyHypedPursuitPx(), 180);
assert.equal(pursuedPrimary.getFeyHypedPursuitContacts().get(target), 180);
pursuedPrimary.onFeyHypedEchoHit(target, 240);
assert.equal(pursuedPrimary.getFeyHypedPursuitPx(), 240);
pursuedPrimary.onComplete();
time += 1;
ability.onHoldUpdate();
near(lunges.at(-1).distance, baseLunge * growth + 240);
assert.equal(lunges.at(-1).cone.comboPursuitPx, 240);
assert.equal(lunges.at(-1).cone.comboPursuitContacts.get(target), 240);
assert.equal(window.Combat.flurryDebug.snapshot().lastEarnedPursuitPx, 240);
player.lunging = false;
rejected = true;
actions.at(-1).onStrike();
actions.at(-1).onComplete();
time += 1;
ability.onHoldUpdate();
near(lunges.at(-1).distance, baseLunge * growth ** 2);
assert.equal(lunges.at(-1).cone.comboPursuit, undefined, 'a rejected hit cannot fund another lunge');
player.lunging = false;
rejected = false;
actions.at(-1).onStrike();
actions.at(-1).onComplete();
target._downed = true;
time += 1;
ability.onHoldUpdate();
near(lunges.at(-1).distance, baseLunge * growth ** 3);
target._downed = false;
player.lunging = false;
actions.at(-1).onStrike();
ability.onHoldEnd();
ability.onHoldStart();
actions.at(-1).onComplete();
time += 1;
ability.onHoldUpdate();
near(lunges.at(-1).distance, baseLunge, 'a released hold cannot leak its old pursuit into a fresh flurry');
ability.onHoldEnd();
// Exercise the real Fey bridge for both stamina IDs, not just its callback contract.
actions.at(-1).onComplete();
player.lunging = false;
delete window.FeyHypedAttacks;
vm.runInNewContext(fs.readFileSync('docs/js/combat/fey-hyped-attacks.js', 'utf8'), { window, performance: { now: () => time * 1000 }, console });
const fey = window.FeyHypedAttacks; // Production replay owner.
window.CombatAttackEvents.prepare = context => {
  context.modifiers = { damage: 1, footingDamage: 1, affliction: 1, knockback: 1, lunge: 1 };
  fey.prepare(context);
  return context;
};
window.CombatAttackEvents.hit = (context, patch) => fey.onHit({ ...context, ...patch, metadata: { ...context.metadata, ...patch.metadata } });
for (const [staminaId, burstSpeed] of [['hypedStamina', 1], ['echoedStamina', 1], ['echoedStamina', 4]]) {
  deps.combatBurstSpeedScale = burstSpeed; // The fast case falls below the old generic echo floor.
  // Simulate one paid doubled strike, then an ordinary repeat.
  const originalSpend = window.ResourceSystem.spendStamina;
  window.ResourceSystem.spendStamina = (p, cost, reason, transaction) => {
    originalSpend(p, cost);
    fey.onStaminaSpent(p, { consumed: [{ id: staminaId, rawConsumed: 5 }] }, transaction);
  };
  ability.onHoldStart();
  time += 1;
  ability.onHoldUpdate();
  const primary = actions.at(-1); // Actual wrapped stage.
  primary.totalS = primary.windupS + primary.strikeS + primary.recoverS;
  simulatedShove = 160;
  player.lunging = false;
  primary.onStrike();
  primary.onComplete(primary);
  const echo = actions.at(-1); // The production bridge creates this separate stage.
  assert.notEqual(echo, primary);
  assert.equal(echo.data.feyHypedReplay, true);
  assert.equal(echo.useVisualRecovery, false);
  near(primary.totalS, tripleCadence / burstSpeed / 2);
  near(echo.windupS + echo.strikeS + echo.recoverS, tripleCadence / burstSpeed / 2);
  near(primary.totalS + echo.windupS + echo.strikeS + echo.recoverS, tripleCadence / burstSpeed); // Exactly two impacts in one ordinary interval.

  assert.equal(fey.isReplaying(player), true);
  const firstLunge = lunges.at(-1); // Echo chase waits until the second approach actually nears impact.
  echo.approach.tick({ t: 0 });
  assert.equal(lunges.at(-1), firstLunge, 'the chase must not stop early while the victim is still being pushed');
  echo.approach.tick({ t: echo.windupS * .999 });
  assert.equal(lunges.at(-1).cone.comboPursuitPx, 160);
  assert.equal(lunges.at(-1).cone.comboPursuitContacts.get(target), 160);
  assert.ok(lunges.at(-1).duration <= echo.windupS / 3 + 1e-9);
  assert.ok(lunges.at(-1).distance / lunges.at(-1).duration >= 3 * firstLunge.distance / firstLunge.duration);
  assert.equal(echo.approach.ready(), false, 'damage waits for the actual chase');

  const paidBefore = costs.length;
  time += 1;
  ability.onHoldUpdate();
  assert.equal(costs.length, paidBefore, 'no third attack while either kind of echo is active');
  player.lunging = false;
  simulatedShove = 220;
  echo.onStrike();
  echo.onComplete();
  assert.equal(fey.isReplaying(player), false);
  window.ResourceSystem.spendStamina = originalSpend;
  time += 1;
  ability.onHoldUpdate();
  near(lunges.at(-1).distance, baseLunge * growth + 220);
  assert.equal(window.Combat.flurryDebug.snapshot().strikes, 2, 'a doubled attack does not restart the hold');
  player.lunging = false;
  actions.at(-1).onComplete(actions.at(-1));
  ability.onHoldEnd();
}
console.log('Accelerating Flurry cadence, hold-start, per-strike and doubled-hit pursuit regression passed');
