'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const config = JSON.parse(fs.readFileSync('docs/config/combat/attack-values.json', 'utf8')); // Authored base tuning.
const source = fs.readFileSync('docs/js/combat/combat-flurry.js', 'utf8'); // Execute the production ability.
const tile = 64; // Test world tile size in pixels.
let time = 0, ability, staggered = false, mastery = 0, modifier = 1, hits = 0; // Controlled clock, registered ability, and runtime modifiers.
const lunges = [], actions = [], contexts = [], costs = []; // Calls observed at real production dependency boundaries.
const player = { x: 0, y: 0, angle: 0, lunging: false }; // Native movement owns this flag.
const target = { health: 1000, areaId: 'test', x: 20, y: 0, def: { label: 'Target' } }; // Real hit for aerial follow-up.
const deps = {
  player, TILE: tile, hostileObjects: [target], getCurrentArea: () => 'test',
  currentWeaponKey: () => 'test', currentWeaponDamageType: () => 'sharp',
  weaponAbility: () => ({ damage: 10, rangePx: 128, knockbackPxS: 100 }),
  triggerWeaponSwingVisual() {}, showToast() {}, awardWeaponMasteryXp() {},
  beginCombatLunge(distance, duration, hop, cone) { assert.equal(player.lunging, false); lunges.push({ distance, duration, hop, cone }); player.lunging = true; },
  inCone: () => true, damageCreature(c, damage) { c.health -= damage; },
};
const window = {
  Combat: {
    deps, abilities: { register(id, value) { assert.equal(id, 'acceleratingFlurry'); ability = value; } },
    isStaggered: () => staggered, setMovementSpeedMul() {},
    beginStagedAction: action => actions.push(action),
    playerMeleeThreat: (rangePx, halfConeRad, options) => ({ rangePx, halfConeRad, ...options }),
  },
  CombatProgression: { getEffects: () => ({ afflictions: {}, stats: { lungeMul: mastery } }) },
  ResourceSystem: { spendStamina: (p, cost) => costs.push(cost), getExhaustionSpeed: () => 1 },
  CombatAttackEvents: { prepare(context) { contexts.push(context); return { modifiers: { lunge: modifier }, afflictionBonuses: {} }; } },
  PlayerLunge: { confirmEnemyHit() { hits++; } },
};
vm.runInNewContext(source, { window, performance: { now: () => time * 1000 }, console });
window.Combat.applyFlurryConfig(config.flurry);
assert.equal(config.flurry.LUNGE_TILE_MUL, config.combo.LUNGE_SCALE / 3);
assert.equal(window.Combat.flurryData.LUNGE_TILE_MUL, 0.5);
ability.onHoldStart();
ability.onHoldUpdate();
assert.equal(lunges.length, 0);
time = 1;
ability.onHoldUpdate();
assert.equal(lunges.length, 1);
assert.equal(lunges[0].distance, tile / 2);
assert.equal(lunges[0].duration, config.flurry.WINDUP_S + config.flurry.STRIKE_S);
assert.equal(lunges[0].hop, 0);
assert.equal(lunges[0].cone.rangePx, contexts[0].rangePx);
assert.equal(lunges[0].cone.halfConeRad, contexts[0].halfConeRad);
assert.equal(actions[0].data.meleeThreat.lungePx, tile / 2);
actions[0].onStrike();
assert.equal(hits, 1);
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
for (let i = 1; i < 16; i++) {
  player.lunging = false;
  time += 1;
  ability.onHoldUpdate();
  assert.equal(lunges.length, i + 1);
  assert.equal(actions.length, i + 1);
  assert.equal(lunges[i].distance, tile / 2);
  assert.equal(contexts[i].lungePx, tile / 2);
  assert.equal(costs[i], config.flurry.COST_BASE + i * config.flurry.COST_PER_STRIKE);
  const expectedDelay = Math.max(config.flurry.NEXT_STRIKE_MIN_S, config.flurry.NEXT_STRIKE_BASE_S - (i + 1) * config.flurry.NEXT_STRIKE_DECAY_PER_STRIKE); // Accelerated interval for this strike.
  assert.equal(lunges[i].duration, Math.min(config.flurry.WINDUP_S + config.flurry.STRIKE_S, expectedDelay));
}
assert.equal(lunges[15].duration, config.flurry.NEXT_STRIKE_MIN_S);
assert.equal(window.Combat.flurryDebug.snapshot().lastRequestedLungePx, tile / 2);
player.lunging = false;
mastery = 0.5;
modifier = 2;
time += 1;
ability.onHoldUpdate();
assert.equal(contexts[16].lungePx, tile * 0.75);
assert.equal(lunges[16].distance, tile * 1.5);
assert.equal(actions[16].data.meleeThreat.lungePx, tile * 1.5);
ability.onHoldEnd();
time += 1;
player.lunging = false;
ability.onHoldUpdate();
assert.equal(lunges.length, 17);
window.Combat.applyFlurryConfig({ LUNGE_TILE_MUL: 0.25 });
assert.equal(window.Combat.flurryData.LUNGE_TILE_MUL, 0.25);
window.Combat.applyFlurryConfig({ LUNGE_TILE_MUL: -1 });
assert.equal(window.Combat.flurryData.LUNGE_TILE_MUL, 0.25);
console.log('Accelerating Flurry per-strike lunge regression passed');
