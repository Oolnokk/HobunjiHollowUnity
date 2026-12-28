'use strict';

const assert = require('node:assert'); // Strict checks for per-hit condition resolution, reach, and stamina refund behavior.
const fs = require('node:fs'); // Reads the committed browser module directly from the checkout.
const path = require('node:path'); // Resolves the runtime source path from this script.
const vm = require('node:vm'); // Executes the browser IIFE against a deterministic combat mock.

const source = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'combat', 'combat-quickattacks.js'), 'utf8'); // Exact runtime source under test.

function runBackstabScenario(targetFacing, conditionOverride = null, secondary = null, withMastery = secondary != null, scenario = {}) {
  const registered = new Map(); // Ability registrations captured so the test can fire Backstab Flick exactly as gameplay does.
  const damageCalls = []; // Damage payloads used to prove the struck creature's conditional controls damage/vulnerability.
  const lungeCalls = []; // Lunge distances used to pin the authored 4.5-tile reach.
  const debuffs = [], bleedout = [], slashSounds = []; // Capture actual conditional mastery requests at the resource boundary.
  const toasts = []; // In-game feedback retained to prove the refund is surfaced without devtools.
  const player = {
    x: 0, y: 0, angle: 0,
    stamina: 100, maxStamina: 100,
    exhaustion: { active: false, blackStamina: 100 },
  };
  const target = {
    x: 20, y: 0, facing: targetFacing,
    health: 100, maxHealth: 100,
    stamina: 100, maxStamina: 100,
    areaId: 'test',
    def: { label: 'Target' },
  };

  Object.assign(target, scenario.target || {});
  let clock = 1000; // Deterministic separation of input commitment and actual impact.
  const ResourceSystem = {
    spendStamina(entity, amount) {
      const spent = Math.min(entity.stamina, amount);
      entity.stamina -= spent;
      const excess = amount - spent;
      if (excess > 0) {
        entity.exhaustion.active = true;
        entity.exhaustion.blackStamina = Math.max(0, 100 - excess);
      }
      return { spent, excess };
    },
    getExhaustionSpeed() { return 1; },
    getEffectiveMax(entity) { return entity.maxStamina; },
    enforceCaps() {},
    applyTimedDebuff(_target, id, durationS, options) { debuffs.push({ id, durationS, ...options }); return { durationS, stacks: options.stacks, power: options.power }; },
    bleedOut(_target, amount) { bleedout.push(amount); return { consumed: amount }; },
  };

  const Combat = {
    abilities: {
      register(id, def) { registered.set(id, def); },
    },
    animalAttacks: { isStriking() { return false; } },
    isStaggered() { return false; },
    meleeHit() { return true; },
    playerMeleeThreat(rangePx, halfConeRad, options = {}) { return { rangePx, halfConeRad, ...options }; },
    beginStagedAction(options) {
      scenario.beforeStrike?.(target, player);
      clock += scenario.elapsedMs || 0;
      options.onStrike();
      if (scenario.share) options.onFeyHypedEchoTarget?.(target); // The second of a Hyped pair reaching the same target.
      options.onComplete();
      return null;
    },
    deps: {
      TILE: 32,
      player,
      hostileObjects: [target],
      currentWeaponKey() { return 'test_weapon'; },
      currentWeaponDamageType() { return 'sharp'; },
      weaponAbility() { return { damage: 10, rangePx: 64, knockbackPxS: 100 }; },
      triggerWeaponHoldVisual(...args) { return this.triggerWeaponSwingVisual(...args); }, triggerWeaponSwingVisual() {},
      beginCombatLunge(distancePx) { lungeCalls.push(distancePx); },
      clearVegetationInAttackCone() { return 0; },
      getPlayerMeleeAimPitch() { return 0; },
      getCurrentArea() { return 'test'; },
      damageCreature(creature, damage, x, y, knockbackPxS, options) {
        if (creature.rejectHit) return false; // Real damage admission rejects before accepted-hit payloads.
        options.beforeAcceptedHit?.();
        damageCalls.push({ creature, damage, knockbackPxS, options });
        return true;
      },
      playWeaponHitSfx() {},
      showToast(message) { toasts.push(message); },
      awardWeaponMasteryXp() {},
      debugLog() {},
      // Deliberately wrong/irrelevant auto-target: the runtime must not use it
      // to decide the struck target's conditional anymore.
      findAutoTarget() { return { x: -999, y: -999, facing: 0, health: 1, maxHealth: 100, stamina: 0, maxStamina: 100 }; },
    },
  };

  const context = vm.createContext({
    console,
    performance: { now: () => clock },
    window: { Combat, ResourceSystem, AudioSystem: { playQuickAttackBonusSfx(...args) { slashSounds.push(args); } },
      CombatProgression: withMastery ? {
        getSecondaryCondition: () => secondary,
        getEffects: () => ({ stats: {}, afflictions: {}, quickBonusAfflictions: { bleedingHealth: 0.5 },
          quickBonusDebuffs: [{ id: 'exposed', durationS: 12 }, { id: 'knockdown', durationS: 1 }],
          quickBonusInstantEffects: [{ id: 'bleedout', amount: 6 }], secondaryEffects: secondary ? { quickBonusAfflictions: { bleedingHealth: 0.25 }, quickBonusDebuffs: [{ id: 'sapped', durationS: 12 }], quickBonusInstantEffects: [{ id: 'bleedout', amount: 2 }] } : null }),
      } : undefined,
      CombatAttackEvents: { ...(scenario.share ? { prepare: input => ({ ...input, modifiers: { damage: scenario.share, affliction: scenario.share, knockback: scenario.share, footingDamage: 1, lunge: 1 }, metadata: { feyHypedShare: scenario.share } }) } : {}), scaleAfflictions: (map, power) => Object.fromEntries(Object.entries(map || {}).map(([id, value]) => [id, value * power])) },
    },
  });
  require('./support/instant-attack-commit')(context.window);
  vm.runInContext(source, context, { filename: 'combat-quickattacks.js' });

  if (conditionOverride) Combat.getQuickAttackConditions = conditionOverride; // Simulates the shared evaluator installed by the later-loaded condition contract.
  const backstab = registered.get(scenario.attackId || 'backstabFlick');
  assert(backstab, 'Backstab Flick should register');
  backstab.onTap();

  return { Combat, player, target, damageCalls, lungeCalls, toasts, backstab, debuffs, bleedout, slashSounds };
}

const behind = runBackstabScenario(0); // Target faces east while the player stands west of it: player is behind.
assert.strictEqual(behind.damageCalls.length, 1);
assert.strictEqual(behind.damageCalls[0].damage, 34, 'actual struck target should receive the stronger Backstab Flick conditional damage');
assert.strictEqual(behind.damageCalls[0].options.consumeHealthVulnerability, true, 'conditional hit should consume power-hit vulnerability');
assert.strictEqual(behind.player.stamina, 70, '60 stamina is spent and 30 is refunded after the correct conditional lands');
assert.strictEqual(behind.lungeCalls[0], 32 * 4.5, 'quick-attack forward reach should be 4.5 tiles');
assert.match(behind.toasts[0], /refunded 30 stamina/);
assert.strictEqual(behind.Combat.quickAttackData.lastResolution.conditionalHits, 1);
assert.strictEqual(behind.Combat.quickAttackData.lastResolution.actualCost, 60);
assert.strictEqual(behind.Combat.quickAttackData.lastResolution.refunded, 30);
assert.strictEqual(behind.Combat.quickAttackData.lastResolution.bonusEffectProcs, 1);
assert.strictEqual(behind.Combat.quickAttackData.lastResolution.cooldownRemainingS, 5);

// The authored backstab condition still matches immediately afterward, but
// the five-second bonus-effect cooldown must demote that repeat to the base
// hit and suppress the refund/Flourish-facing proc flag.
behind.backstab.onTap();
assert.strictEqual(behind.damageCalls.length, 2);
assert.strictEqual(behind.damageCalls[1].damage, 6, 'matching the condition during cooldown uses base Quick Attack damage');
assert.strictEqual(behind.player.stamina, 10, 'cooling repeat spends its full 60-point commitment with no refund');
assert.match(behind.toasts[1], /cooling down/);
assert.strictEqual(behind.Combat.quickAttackData.lastResolution.conditionalHits, 1, 'raw condition remains true while cooling');
assert.strictEqual(behind.Combat.quickAttackData.lastResolution.bonusEffectProcs, 0, 'cooling condition match does not proc the bonus package');
assert.strictEqual(behind.Combat.quickAttackData.lastResolution.refunded, 0);

// The cooldown belongs to the enemy that received the bonus, not to the
// attack: a different enemy the player is behind still gets the full bonus
// while the first one is cooling down.
const second = { x: 20, y: 0, facing: 0, health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, areaId: 'test', def: { label: 'Second' } };
behind.player.stamina = 100;
behind.Combat.deps.hostileObjects = [second];
behind.backstab.onTap();
assert.strictEqual(behind.damageCalls[2].creature, second);
assert.strictEqual(behind.damageCalls[2].damage, 34, 'a fresh enemy receives the bonus while another enemy is cooling down');
assert.strictEqual(behind.Combat.quickAttackData.lastResolution.bonusEffectProcs, 1);
assert.strictEqual(behind.Combat.quickAttackData.bonusEffectCooldownRemaining(second), 5, 'the newly struck enemy starts its own cooldown');
assert.strictEqual(behind.Combat.quickAttackData.bonusEffectCooldownRemaining(behind.target), 5, "the first enemy's clock is untouched");

// One cleave across two ready enemies: both receive the bonus and both start
// their own cooldowns, but the stamina refund is still granted once.
const cleave = runBackstabScenario(0);
const partner = { ...cleave.target, def: { label: 'Partner' } };
cleave.player.stamina = 100;
cleave.Combat.quickAttackData.resetBonusEffectCooldowns();
cleave.Combat.deps.hostileObjects = [cleave.target, partner];
cleave.backstab.onTap();
const cleaveHits = cleave.damageCalls.slice(-2);
assert.deepStrictEqual(cleaveHits.map(call => call.damage), [34, 34], 'each ready enemy in one cleave gets the bonus');
assert.strictEqual(cleave.Combat.quickAttackData.lastResolution.bonusEffectProcs, 2);
assert.strictEqual(cleave.Combat.quickAttackData.lastResolution.cooldownTargets.length, 2, 'each bonus recipient starts its own cooldown');
assert.strictEqual(cleave.Combat.quickAttackData.lastResolution.refunded, 30, 'cleaving several bonus recipients still refunds once');

const front = runBackstabScenario(Math.PI); // Target faces west toward the player: the player is in front, not behind.
assert.strictEqual(front.damageCalls.length, 1);
assert.strictEqual(front.damageCalls[0].damage, 6, 'non-conditional Backstab Flick should use its base damage against the actual hit target');
assert.strictEqual(front.damageCalls[0].options.consumeHealthVulnerability, false);
assert.strictEqual(front.player.stamina, 40, 'missing the conditional keeps the full 60-point stamina commitment spent');
assert.doesNotMatch(front.toasts[0], /refunded/);

// Refunds must also unwind black-stamina debt instead of only painting normal
// Stamina back onto an Exhausted entity.
const debtEntity = {
  stamina: 0, maxStamina: 100,
  exhaustion: { active: true, blackStamina: 80 },
};
const debtRefunded = behind.Combat.quickAttackData.refundStamina(debtEntity, 30);
assert.strictEqual(debtRefunded, 20, 'only the live black-Stamina debt is refundable while Exhausted');
assert.strictEqual(debtEntity.exhaustion.active, false, '20 points clear the debt');
assert.strictEqual(debtEntity.exhaustion.blackStamina, 100);
assert.strictEqual(debtEntity.stamina, 0, 'clearing black Stamina never spills the same refund into normal Stamina');

console.log('quick attack conditional/refund regression tests passed');

const sharedCondition = runBackstabScenario(0, () => ({ behind: false })); // Shared verdict deliberately differs from the private legacy geometry.
assert.strictEqual(sharedCondition.damageCalls[0].options.conditionBonusUsed, false, 'strike honors the same public condition verdict as the floating cue');
assert.strictEqual(sharedCondition.Combat.quickAttackData.lastResolution.bonusEffectProcs, 0, 'shared false verdict cannot consume the bonus cooldown');

for (const [primary, secondary, pf, sf] of [[false,false,0,0],[false,true,0,0.5],[true,false,0.5,0],[true,true,1,1]]) {
  const scenario = runBackstabScenario(0, () => ({ behind: primary, exhausted: secondary }), 'exhausted');
  const resolution = scenario.Combat.quickAttackData.lastResolution;
  assert.equal(scenario.Combat.quickAttackData.conditionalEffectScale('behind', 'exhausted', { behind: primary, exhausted: secondary }), 5/8 * pf);
  assert.equal(resolution.bonusEffectProcs, primary ? 1 : 0);
  assert.equal(resolution.refunded, primary ? 30 : 0);
  assert.equal(scenario.damageCalls[0].options.afflictionBonuses.bleedingHealth || 0, 5/8 * pf + 0.5 * 3/4 * sf);
  assert.deepEqual(scenario.debuffs.map(entry => entry.stacks), [...(pf ? [10*pf,2*pf] : []), ...(sf ? [12*sf] : [])]);
  assert.deepEqual(scenario.bleedout, [...(pf ? [7.5*pf] : []), ...(sf ? [3*sf] : [])]);
  assert.equal(resolution.conditionScales[0]?.scale || 0, 5/8 * pf);
  assert.equal(resolution.cooldownTargets.length, pf || sf ? 1 : 0);
  assert.equal(resolution.masteryEffectProcs, pf || sf ? 1 : 0);
  assert.equal(scenario.slashSounds.length, pf || sf ? 1 : 0);
  assert.equal(scenario.damageCalls[0].damage, primary ? 34 : 6);
}
assert.equal(behind.Combat.quickAttackData.conditionalEffectScale('behind', null, { behind: true }), 5/8);
console.log('Independent conditional tracks: zero, half, full, secondary-only and native primary rewards passed.');

const normalMastery = runBackstabScenario(0, () => ({ behind: true }), null, true);
assert.equal(normalMastery.damageCalls[0].options.afflictionBonuses.bleedingHealth, 5/8);
assert.deepEqual(normalMastery.debuffs.map(entry => entry.stacks), [10, 2], 'Backstab grants ten severity stacks and unchanged duration units');
assert.deepEqual(normalMastery.bleedout, [7.5]);
const mixed = runBackstabScenario(0, (_deps, target) => ({ behind: true, exhausted: target.stamina === 0 }), 'exhausted');
mixed.Combat.quickAttackData.resetBonusEffectCooldowns();
mixed.damageCalls.length = mixed.debuffs.length = mixed.bleedout.length = 0;
mixed.player.stamina = 100;
const dualTarget = { ...mixed.target, id: 'dual', stamina: 0 }; // Fresh second target in the same swing.
mixed.Combat.deps.hostileObjects.push(dualTarget);
mixed.backstab.onTap();
assert.deepEqual(mixed.damageCalls.map(call => call.options.afflictionBonuses.bleedingHealth), [5/16, 5/8 + 0.5 * 3/4]);
assert.deepEqual(mixed.debuffs.map(entry => entry.stacks), [5, 1, 10, 2, 12]);
assert.deepEqual(mixed.bleedout, [3.75, 7.5, 3]);
assert.equal(mixed.Combat.quickAttackData.lastResolution.refunded, 30, 'mixed cleave still refunds just once');
mixed.damageCalls.length = mixed.debuffs.length = mixed.bleedout.length = 0;
mixed.backstab.onTap();
assert.equal(mixed.Combat.quickAttackData.lastResolution.bonusEffectProcs, 0);
assert.deepEqual(mixed.debuffs, []);
assert.deepEqual(mixed.bleedout, []);
assert(mixed.damageCalls.every(call => !call.options.afflictionBonuses.bleedingHealth), 'cooldown blocks both strengths');
console.log('Unconfigured, mixed cleave, and per-target cooldown scaling passed.');

const weights = behind.Combat.quickAttackData.CONDITION_MASTERY_STACKS;
assert.equal(Object.keys(weights).length, 12);
assert(Object.values(weights).every(value => Number.isInteger(value) && value % 2 === 0 && value >= 10 && value <= 24));
assert(weights.crushingCorner > weights.behind && weights.bloodiedResolve > weights.lowHealth);

const dodged = runBackstabScenario(0, () => ({ behind: true, exhausted: true }), 'exhausted');
dodged.Combat.quickAttackData.resetBonusEffectCooldowns();
dodged.target.invulnUntil = 1001;
dodged.player.stamina = 100;
dodged.damageCalls.length = dodged.debuffs.length = dodged.bleedout.length = dodged.slashSounds.length = 0;
dodged.backstab.onTap();
assert.equal(dodged.damageCalls.length, 0);
assert.equal(dodged.debuffs.length, 0);
assert.equal(dodged.bleedout.length, 0);
assert.equal(dodged.slashSounds.length, 0);
assert.equal(dodged.Combat.quickAttackData.lastResolution.refunded, 0);
assert.equal(dodged.Combat.quickAttackData.lastResolution.cooldownTargets.length, 0);
const secondaryOnly = runBackstabScenario(0, () => ({ behind: false, exhausted: true }), 'exhausted');
secondaryOnly.player.stamina = 100;
secondaryOnly.backstab.onTap();
assert.equal(secondaryOnly.debuffs.length, 1, 'secondary-only proc shares the same cooldown');
assert.equal(secondaryOnly.slashSounds.length, 1);
assert.match(secondaryOnly.toasts[0], /secondary mastery bonus/);
// Test named NPC affliction weighting using the actual runtime, not a copied rule.
const npcWindow = { Combat: behind.Combat };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'combat', 'npc-combat-profiles.js'), 'utf8'), { window: npcWindow });
const profile = { npcCombatMasteryEffects: { backstabFlick: { afflictions: { ordinary: 0.2 }, quickBonusAfflictions: { bleedingHealth: 0.5 } } } };
assert.equal(npcWindow.NpcCombatProfiles.afflictions(profile, 'backstabFlick', {}, true).bleedingHealth, 5/8);
assert.equal(npcWindow.NpcCombatProfiles.afflictions(profile, 'backstabFlick', {}, false).bleedingHealth, undefined);
assert.equal(npcWindow.NpcCombatProfiles.afflictions(profile, 'backstabFlick', {}, true).ordinary, 0.2);


// Exercise the actual registered ability, rather than just the grace helper.
const landedBeforeContact = runBackstabScenario(0,null,null,false,{
  attackId:'groundingStrike',target:{_freeJump:{phase:'air'}},elapsedMs:200,
  beforeStrike:target=>{target._freeJump=null;},
});
assert.equal(landedBeforeContact.damageCalls[0].damage,30,'grounding opening committed during air survives landing before contact');
assert.equal(landedBeforeContact.Combat.quickAttackData.lastResolution.refunded,30);
assert.deepEqual(landedBeforeContact.Combat.quickAttackData.lastResolution.reservedOpenings[0].keys,['groundingStrike']);
const late = runBackstabScenario(0,null,null,false,{
  attackId:'groundingStrike',target:{_freeJump:{phase:'air'}},elapsedMs:501,
  beforeStrike:target=>{target._freeJump=null;},
});
assert.equal(late.damageCalls[0].damage,6,'grace cannot bank a condition beyond 500ms');
assert.equal(late.Combat.quickAttackData.lastResolution.refunded,0);
const newOpening = runBackstabScenario(0,null,null,false,{
  attackId:'groundingStrike',elapsedMs:200,beforeStrike:target=>{target._freeJump={phase:'air'};},
});
assert.equal(newOpening.damageCalls[0].damage,30,'condition becoming true during windup still procs at contact');
const reeling = runBackstabScenario(0,null,null,false,{
  attackId:'reelingStrike',target:{knockbackT:.1},elapsedMs:200,beforeStrike:target=>{target.knockbackT=0;},
});
assert.equal(reeling.damageCalls[0].damage,26,'reeling recovery does not invalidate a committed punish');
const momentum = runBackstabScenario(0,null,null,false,{
  attackId:'momentumBreaker',target:{vx:-200,vy:0},elapsedMs:200,beforeStrike:target=>{target.vx=0;},
});
assert.equal(momentum.damageCalls[0].damage,26,'stopping inside reach does not invalidate a committed interception');
const evade = runBackstabScenario(0,null,null,false,{
  attackId:'groundingStrike',target:{_freeJump:{phase:'air'}},elapsedMs:200,
  beforeStrike:target=>{target._freeJump=null;target.invulnUntil=1300;},
});
assert.equal(evade.damageCalls.length,0,'commitment grace never bypasses invulnerability');
assert.equal(evade.Combat.quickAttackData.lastResolution.refunded,0);
const reservedSecondary = runBackstabScenario(Math.PI,null,'groundingStrike',true,{
  target:{_freeJump:{phase:'air'}},elapsedMs:200,beforeStrike:target=>{target._freeJump=null;},
});
assert.equal(reservedSecondary.damageCalls[0].damage,6,'secondary-only reservation does not award primary damage');
assert.equal(reservedSecondary.Combat.quickAttackData.lastResolution.refunded,0);
assert.equal(reservedSecondary.Combat.quickAttackData.lastResolution.masteryEffectProcs,1);
assert.equal(reservedSecondary.Combat.quickAttackData.lastResolution.conditionScales[0].secondaryStacks,11);
console.log('Actual Quick Attack impact grace, expiration, late openings, dodge and secondary-only rewards passed.');

// Reject after geometry (e.g. a duel/attachment gate), not merely invulnerability.
{
  const rejected = runBackstabScenario(0, () => ({behind:true,exhausted:true}), 'exhausted');
  rejected.Combat.quickAttackData.resetBonusEffectCooldowns();
  rejected.target.rejectHit=true;
  rejected.player.stamina=100;
  rejected.damageCalls.length=rejected.debuffs.length=rejected.bleedout.length=rejected.slashSounds.length=0;
  rejected.backstab.onTap();
  assert.equal(rejected.damageCalls.length,0);
  assert.equal(rejected.debuffs.length,0);
  assert.equal(rejected.bleedout.length,0);
  assert.equal(rejected.slashSounds.length,0);
  assert.equal(rejected.Combat.quickAttackData.lastResolution.refunded,0);
}

const doubled = runBackstabScenario(0, () => ({ behind: true }), null, true, { share: 0.58 });
assert.deepEqual(doubled.debuffs.map(entry => entry.stacks), [6, 2, 6, 2], 'each strike applies its share of the stacks, rounded up');
assert.deepEqual(doubled.debuffs.map(entry => entry.durationS), [12, 0.58, 12, 0.58], 'Knockdown splits its added seconds');
assert.equal(doubled.bleedout.length, 2);
assert.ok(doubled.bleedout.every(amount => Math.abs(amount - 7.5 * 0.58) < 1e-9), 'Bleedout splits across both strikes');
console.log('A doubled quick attack splits its bonus across both strikes.');
