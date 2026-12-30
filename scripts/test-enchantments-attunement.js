#!/usr/bin/env node
'use strict';

// Enchantments / Immundanity / Enhanced Resources / Trinket Attunement /
// Harlyao relics — executes the real modules in a VM against a minimal
// Combat stub (no game.js), covering the design's validation list.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let testNowMs = 1000;
let randomQueue = []; // Deterministic GameRandom: shift queued values, else 0.99 (never procs).
const events = [];
const companionPanels = new Map(); // Captures the real feature registrations for companion-action regression coverage.
const context = {
  console,
  DevCompanion: { registerCheatPanel: panel => companionPanels.set(panel.id, panel) },
  performance: { now: () => testNowMs },
  Date,
  CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  GameRandom: { random: () => (randomQueue.length ? randomQueue.shift() : 0.99) },
};
const listeners = {};
context.addEventListener = (type, fn) => { (listeners[type] ||= []).push(fn); };
context.dispatchEvent = event => { for (const fn of listeners[event.type] || []) fn(event); return true; };
context.window = context;
context.globalThis = context;
vm.createContext(context);
const load = file => vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });

load('docs/config/config.js');
context.document = { addEventListener() {}, getElementById: () => null, querySelector: () => null }; // After config.js (which installs browser-only hooks when a document exists). No DOM: UI renderers early-out.
context.SCRATCHBONES_CONFIG = { game: { combat: { resourceSystem: { pukeChancePerSec: 0 } } } };
load('docs/js/combat/resource-system.js');
const RS = context.ResourceSystem;
context.GameRandom.random = () => (randomQueue.length ? randomQueue.shift() : 0.99); // resource-system.js installs the shared seeded GameRandom; drive it deterministically.

function makeEntity(extra = {}) {
  const e = { health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100, x: 0, y: 0, areaId: 'arena', ...extra };
  RS.initEntity(e);
  return e;
}

const player = makeEntity({ name: 'Player', angle: 0 });
let gear = {}; // Plays the role of game.js's gearInventory (character save record).
let weapon = 'sword';
const slotAbilities = { tap1: 'swingCombo', tap2: 'opportunistJab', hold1: 'chargedBreaker', hold2: 'counterShield' };
const categories = { swingCombo: 'combo', opportunistJab: 'quickAttack', chargedBreaker: 'offensiveHold', acceleratingFlurry: 'offensiveHold', counterShield: 'defensiveHold' };
const hostileObjects = [];
const companionObjects = [];
const knockbacks = [];
let saves = 0;
function inCone(fromX, fromY, facing, toX, toY, rangePx, halfCone) {
  const dx = toX - fromX, dy = toY - fromY;
  if (Math.hypot(dx, dy) > rangePx) return false;
  let diff = Math.atan2(dy, dx) - facing;
  while (diff > Math.PI) diff -= 2 * Math.PI;
  while (diff < -Math.PI) diff += 2 * Math.PI;
  return Math.abs(diff) <= halfCone;
}
context.Combat = {
  deps: {
    player, hostileObjects, companionObjects, TILE: 64,
    currentWeaponKey: () => weapon,
    getGearInventory: () => gear,
    saveGearInventory: () => { saves++; },
    getCurrentArea: () => 'arena',
    isDevMode: () => false,
    inCone,
    applyKnockback: (target, fromX, fromY, speed, meta) => knockbacks.push({ target, speed, meta }),
    showToast: () => {},
    weaponDamageTypeForTool: () => 'sharp',
    toolMasteryLevel: () => 5,
  },
  loadout: {
    SLOT_IDS: ['tap1', 'tap2', 'hold1', 'hold2'],
    get: () => ({ ...slotAbilities }),
    getSlot: slot => slotAbilities[slot],
  },
  abilities: { get: id => (categories[id] ? { id, category: categories[id], label: id } : null) },
};

load('docs/js/perk-system.js');
load('docs/js/combat/companion-offense.js');
load('docs/js/combat/combat-attack-events.js');
load('docs/js/combat/combat-enchantments.js');
load('docs/js/combat/fey-illusions.js'); // Tests the real sensory effects through ResourceSystem.
load('docs/js/combat/fey-hyped-attacks.js'); // Tests the staged second attack rather than a cosmetic delayed impact.
context.__hobunjiPlayerProfile = { abilityProgression: { plain: { chargedBreaker: { 1: 0 } }, magic: { chargedBreaker: { 1: 0 } } } }; // CombatProgression loads its saved choices from the profile at startup.
load('docs/js/combat/combat-progression.js');
delete context.__hobunjiPlayerProfile;
load('docs/js/trinket-system.js');
load('docs/js/artifact-collection.js');
load('docs/js/harlyao-relics.js');
const { EnchantmentSystem: ES, CombatAttackEvents: CAE, TrinketSystem: TS, CompanionOffense: CO, HarlyaoRelics: HR, PerkSystem } = context;
const same = (actual, expected, message) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), message); // VM-realm arrays/objects fail strict cross-realm deepEqual.
const log = () => ES.debugSnapshot().recentEvents.join('\n');
const reset = () => { gear = {}; weapon = 'sword'; };

// ── 1-3: Base limit, independent Flourishes ────────────────────────
reset();
assert.equal(ES.addBase('sword', 'burning'), true);
assert.equal(ES.addBase('sword', 'frostbitten'), true);
assert.equal(ES.addBase('sword', 'mirrored'), false, '3. a third Base enchantment is rejected');
same([...ES.stateFor('sword').base], ['burning', 'frostbitten'], '3. rejection leaves the two existing Base enchantments intact');
assert.equal(ES.equipBase('sword', 2, 'mirrored'), false, '3. no hidden third Base index');
assert.equal(ES.addBase('sword', 'burning'), false, 'the same Base enchantment cannot occupy both slots');
assert.equal(ES.setFlourish('sword', 'tap1', 'sicced'), true);
assert.equal(ES.setFlourish('sword', 'hold1', 'fury'), false);
assert.equal(ES.setFlourish('sword', 'tap2', 'fury'), true);
assert.equal(ES.setFlourish('sword', 'tap1', 'burning'), false, 'Base enchantments cannot be Flourishes');
assert.equal(ES.flourishForSlot('tap1', 'sword'), 'sicced');
assert.equal(ES.flourishForSlot('tap2', 'sword'), 'fury', '3. each slot holds its own Flourish');
assert.equal(ES.flourishForSlot('hold1', 'sword'), null);
ES.setFlourish('sword', 'tap1', 'moralized');
assert.equal(ES.flourishForSlot('tap1', 'sword'), 'fury', 'one Flourish per slot: setting replaces');
assert.ok(saves > 0, 'enchantment edits persist through saveGearInventory');

// 1. Two Base enchantments operate simultaneously on one hit.
const enemy = makeEntity({ name: 'Bandit', x: 40, y: 0 });
hostileObjects.push(enemy);
let ctx = CAE.prepare({ attacker: player, abilityId: 'swingCombo', comboStep: 1, comboFinisher: false });
CAE.hit(ctx, { target: enemy, actualDamage: 10 });
assert.ok(RS.getAffliction(enemy, 'burningHealth') > 0, '1. Burning applied');
assert.ok(RS.getAffliction(enemy, 'frostbittenStamina') > 0, '1. Frostbitten applied on the same hit');

// ── 9-11: Immundanity ─────────────────────────────────────────────
function immFor(state) { gear = { weaponEnchantments: { w: state } }; return ES.getWeaponImmundanity('w'); }
// Planes: sicced=Kanthic fury=Hronal stormRenewal=Tothal resolve=Ohthic frostbitten=Tothal burning=Hronal mirrored=Kanthic livingGust=Tothal livingFlame=Hronal
assert.equal(immFor({ base: ['frostbitten'], flourishes: {} }), 1, 'Tothal 1 → 1');
assert.equal(immFor({ base: ['frostbitten', 'burning'], flourishes: {} }), 0, '9. Tothal + Hronal cancel');
assert.equal(immFor({ base: ['frostbitten'], flourishes: { tap1: 'stormRenewal', tap2: 'fury' } }), 1, 'Tothal 2, Hronal 1 → 1');
assert.equal(immFor({ base: ['frostbitten', 'burning'], flourishes: { tap1: 'stormRenewal', tap2: 'fury' } }), 0, '11. Tothal 2, Hronal 2 → 0 (one-for-one, not Cartesian)');
assert.equal(immFor({ base: ['burning'], flourishes: { tap1: 'stormRenewal' } }), 0, 'Storm Renewal cancels Hronal');
assert.equal(ES.planarCounts('w').Tothal, 1, 'Storm Renewal has Tothal presentation');
assert.equal(immFor({ base: ['ancestralSight'], flourishes: { tap1: 'sicced' } }), 0, 'Sicced cancels Ohthic');
assert.equal(ES.planarCounts('w').Kanthic, 1, 'Sicced has Kanthic presentation');
assert.equal(immFor({ base: ['mirrored', 'ancestralSight'], flourishes: {} }), 0, '10. Kanthic + Ohthic cancel');
assert.equal(immFor({ base: ['livingGust', 'burning'], flourishes: {} }), 0, 'Living Gust cancels Hronal');
assert.equal(immFor({ base: ['livingGust', 'mirrored'], flourishes: {} }), 2, 'Living Gust does not cancel Kanthic');
assert.equal(immFor({ base: ['livingGust', 'frostbitten'], flourishes: {} }), 2, 'Living Gust stacks with Tothal');
assert.equal(ES.planarCounts('w').Tothal, 2, 'Living Gust is counted as Tothal for presentation');
assert.equal(ES.planarCounts('w').Ohthic, 0, 'Living Gust is no longer Ohthic');
assert.equal(immFor({ base: ['frostbitten', 'mirrored'], flourishes: { tap1: 'sicced' } }), 3, 'Tothal 1, Kanthic 2 → 3');
assert.equal(ES.getEnchantmentPowerMultiplier('w'), 1.3, '12. +10% enchantment power per Immundanity');
assert.ok(Math.abs(ES.getMasteryPowerMultiplier('w') - 0.7) < 1e-9, '12. −10% mastery power per Immundanity');
gear = { weaponEnchantments: { w: { base: ['frostbitten', 'mirrored'], flourishes: { tap1: 'sicced', tap2: 'stormRenewal', hold1: 'sicced', hold2: 'stormRenewal' } } } };
assert.equal(ES.getWeaponImmundanity('w'), 6);
assert.ok(Math.abs(ES.getMasteryPowerMultiplier('w') - 0.4) < 1e-9);
gear.weaponEnchantments.w.flourishes = { tap1: 'sicced', tap2: 'stormRenewal', hold1: 'sicced', hold2: 'stormRenewal' };
gear.weaponEnchantments.w.base = ['frostbitten', 'mirrored'];
// Force a huge Immundanity through the fallback-free path: mastery never negative.
const hugeKey = 'huge';
gear.weaponEnchantments[hugeKey] = { base: ['frostbitten', 'mirrored'], flourishes: { tap1: 'sicced', tap2: 'stormRenewal', hold1: 'sicced', hold2: 'stormRenewal' } };
assert.ok(ES.getMasteryPowerMultiplier(hugeKey) >= 0, 'mastery multiplier never negative');

// 12. Immundanity scales only mastery-derived effects (combat-progression), not perks.
gear = { weaponEnchantments: {} };
gear.weaponEnchantments.magic = { base: ['frostbitten'], flourishes: { tap1: 'sicced' } }; // Immundanity 2
const plainFx = context.CombatProgression.getEffects('plain', 'chargedBreaker');
const magicFx = context.CombatProgression.getEffects('magic', 'chargedBreaker');
const plainTotal = [...Object.values(plainFx.afflictions), ...Object.entries(plainFx.stats).filter(([k]) => k !== 'rangeMul' && k !== 'lungeMul').map(([, v]) => v)].reduce((a, b) => a + Math.abs(b), 0);
const magicTotal = [...Object.values(magicFx.afflictions), ...Object.entries(magicFx.stats).filter(([k]) => k !== 'rangeMul' && k !== 'lungeMul').map(([, v]) => v)].reduce((a, b) => a + Math.abs(b), 0);
assert.ok(plainTotal > 0, 'fixture chooses a real mastery option');
assert.ok(Math.abs(magicTotal - plainTotal * 0.8) < 1e-9, '12. mastery-derived effects ×0.8 at Immundanity 2');

// ── 4-8: Flourish trigger qualification ───────────────────────────
reset();
ES.setFlourish('sword', 'tap1', 'resolve');
ES.setFlourish('sword', 'tap2', 'resolve');
ES.setFlourish('sword', 'hold1', 'resolve');
ES.setFlourish('sword', 'hold2', 'resolve');
const MORALIZED_IDS = ['resoluteHealth', 'resoluteFooting'];
const moralized = () => MORALIZED_IDS.reduce((sum, id) => sum + RS.getAffliction(player, id), 0);
const clearMoralized = () => MORALIZED_IDS.forEach(id => RS.removeAffliction(player, id, 999));
for (const step of [1, 2]) {
  CAE.hit(CAE.prepare({ abilityId: 'swingCombo', comboStep: step, comboFinisher: false }), { target: enemy, actualDamage: 5 });
}
assert.equal(moralized(), 0, '4. Combo Flourish does not fire on Combo I/II');
CAE.hit(CAE.prepare({ abilityId: 'swingCombo', comboStep: 3, comboFinisher: true }), { target: enemy, actualDamage: 5 });
assert.ok(moralized() > 0, '4. Combo Flourish fires on Combo III');
assert.match(log(), /Combo Flourish triggered/);
clearMoralized();
CAE.hit(CAE.prepare({ abilityId: 'opportunistJab', quickConditionalBonus: false, quickBonusEffectProc: false }), { target: enemy, actualDamage: 5 });
assert.equal(moralized(), 0, '5. Quick Attack without its conditional bonus cannot fire');
CAE.hit(CAE.prepare({ abilityId: 'opportunistJab', quickConditionalBonus: true, quickBonusEffectProc: false }), { target: enemy, actualDamage: 5 });
assert.equal(moralized(), 0, '5. matching a Quick Attack condition during cooldown does not fire its Flourish');
CAE.hit(CAE.prepare({ abilityId: 'opportunistJab', quickConditionalBonus: true, quickBonusEffectProc: true }), { target: enemy, actualDamage: 5 });
assert.ok(moralized() > 0, '5. cooldown-ready Quick Attack bonus proc qualifies');
clearMoralized();
CAE.hit(CAE.prepare({ abilityId: 'chargedBreaker', chargePercentage: 0.9, fullCharge: false }), { target: enemy, actualDamage: 5 });
assert.equal(moralized(), 0, '6. partial charge cannot fire');
CAE.hit(CAE.prepare({ abilityId: 'chargedBreaker', chargePercentage: 1, fullCharge: true }), { target: enemy, actualDamage: 5 });
assert.ok(moralized() > 0, '6. full charge fires');
clearMoralized();

// 7. Flurry: per-hit proc chance for duration effects.
slotAbilities.hold1 = 'acceleratingFlurry';
randomQueue = [0.18];
CAE.hit(CAE.prepare({ abilityId: 'acceleratingFlurry', isFlurry: true, flurryHitIndex: 0 }), { target: enemy, actualDamage: 2 });
assert.ok(moralized() > 0, '7. flurry proc at 0.18 < 0.25');
assert.match(log(), /Flurry Flourish rolled 0\.18 \/ 0\.25 → PROC/);
clearMoralized();
randomQueue = [0.30, 0.31, 0.32, 0.33, 0.34, 0.35, 0.36, 0.37];
for (let i = 0; i < 8; i++) CAE.hit(CAE.prepare({ abilityId: 'acceleratingFlurry', isFlurry: true, flurryHitIndex: i }), { target: enemy, actualDamage: 2 });
assert.equal(moralized(), 0, '7. failed per-hit rolls never multiply the effect');
assert.equal(ES.TUNING.FLURRY_FLOURISH_NUMERIC_MULTIPLIER, 0.25);
assert.equal(ES.TUNING.FLURRY_FLOURISH_PROC_CHANCE, 0.25);
slotAbilities.hold1 = 'chargedBreaker';

// 8. Defensive Flourish on block / near-hit dodge (published by the ability modules).
CAE.defensive({ attacker: player, abilityId: 'counterShield', defensiveResult: 'block', target: enemy });
assert.ok(moralized() > 0, '8. block triggers the Defensive Flourish');
assert.match(log(), /Defensive Flourish triggered on block/);
clearMoralized();
CAE.defensive({ attacker: player, abilityId: 'counterShield', defensiveResult: 'nearHitDodge', target: enemy });
assert.ok(moralized() > 0, '8. near-hit dodge triggers the Defensive Flourish');

clearMoralized(); // Resolve reserves must not absorb later Footing costs.

// ── Quick Attack stackable percentage debuffs + Bleedout ──────────
const quickSharpTree = context.CombatProgression.getTree('opportunistJab', 'sharp'); // Level-three options preserve the first cooldown-debuff indexes and append the broader pool.
const quickDebuffIds = quickSharpTree[2].filter(option => option.quickBonusDebuff?.id).map(option => option.quickBonusDebuff.id); // Used to prove every authored percentage debuff is selectable.
same(quickDebuffIds, ['exposed', 'sapped', 'unsteady', 'reeling', 'heavy', 'sluggish', 'brittle', 'taxed', 'enfeebled', 'inhibited', 'lingering', 'aggravated'], 'Quick Attack level 3 exposes the complete stackable debuff pool with the original first three indexes preserved');
const bleedoutChoice = quickSharpTree[2].find(option => option.quickBonusInstantEffect?.id === 'bleedout'); // Used to verify the one-shot alternative lives beside timed choices.
assert.equal(bleedoutChoice?.quickBonusInstantEffect?.amount, 6, 'Bleedout authors six base points so the default 2× Quick bonus power realizes 12');

// Verify one new stack, arbitrary intermediate grants, legacy-equivalent grants, and caps for every severity status.
const formerTimedDebuffs = {
  exposed: [5,{"incomingDamage":1.075}],
  sapped: [5,{"staminaRegen":0.9}],
  unsteady: [5,{"footingRegen":0.9}],
  reeling: [5,{"knockbackTaken":1.15}],
  heavy: [5,{"moveSpeed":0.925,"dodgeLungeDistance":0.925}],
  sluggish: [5,{"attackSpeed":0.925}],
  brittle: [5,{"footingDamageTaken":1.1}],
  taxed: [5,{"staminaCost":1.075}],
  enfeebled: [5,{"outgoingDamage":0.925}],
  inhibited: [5,{"healingReceived":0.9}],
  disoriented: [4,{"moveSpeed":0.93,"dodgeLungeDistance":0.89}],
  trembling: [4,{"attackSpeed":0.92,"dodgeLungeDistance":0.94}],
  startled: [4,{"outgoingDamage":0.92,"staminaCost":1.1}],
};
for (const [id, [oldCap, oldModifiers]] of Object.entries(formerTimedDebuffs)) {
  const def = RS.TIMED_DEBUFFS[id];
  assert.equal(def.maxStacks, oldCap * 8, id + ' cap');
  for (const stacks of [1, 3, 4, 8, 16, oldCap * 8, oldCap * 8 + 1]) {
    const actor = makeEntity();
    const effect = RS.applyTimedDebuff(actor, id, 12, { stacks });
    assert.equal(effect.stacks, Math.min(stacks, oldCap * 8), id + ' stack count');
    for (const [key, previous] of Object.entries(oldModifiers)) {
      const expected = Math.max(def.minModifier ?? .05, Math.min(def.maxModifier ?? Infinity, 1 + (previous - 1) * effect.stacks / 8));
      assert.ok(Math.abs(effect.modifiers[key] - expected) < 1e-9, id + ' ' + key + ' at ' + stacks);
    }
  }
}
assert.equal(RS.TIMED_DEBUFFS.potionTolerance.modifiers.potionEfficacy, .8);
assert.equal(RS.TIMED_DEBUFFS.knockdown.maxStacks, 1);
assert.ok(quickSharpTree[2].some(o => o.effectId === 'debuff_durationS_12_id_exposed'), 'existing learned mastery IDs survive the rescale');

const exposedTarget = makeEntity();
const firstExpose = RS.applyTimedDebuff(exposedTarget, 'exposed', 12, { stacks: 8, power: 2, source: 'test' }); // First stack establishes the refreshed stack window.
assert.equal(firstExpose.stacks, 8);
assert.equal(RS.applyTimedDebuff(exposedTarget, 'exposed', 100, { stacks: 8, power: 0 }), null, 'zero potency cannot borrow old stack strength');
assert.equal(RS.getTimedDebuffs(exposedTarget)[0].stacks, 8);
testNowMs += 5000;
const secondExpose = RS.applyTimedDebuff(exposedTarget, 'exposed', 12, { stacks: 8, power: 2, source: 'test' }); // A second cooldown-spaced proc must stack instead of replacing the first.
assert.equal(secondExpose.stacks, 16);
assert.equal(RS.applyDamage(exposedTarget, 10, {}), 13, 'sixteen fine-grained 2× Exposed stacks add to +30% direct damage rather than compounding');
for (let i = 0; i < 5; i++) RS.applyTimedDebuff(exposedTarget, 'exposed', 12, { stacks: 8, power: 2, source: 'test' });
assert.equal(RS.getTimedDebuffs(exposedTarget)[0].stacks, 40, 'same-name debuffs cap at forty stacks');
testNowMs += 12001;
assert.equal(RS.applyDamage(exposedTarget, 10, {}), 10, 'the refreshed timed stack expires on the combat clock');

const modifierTarget = makeEntity({ health: 50, stamina: 100, footing: 100 }); // Exercises every non-regeneration percentage hook without needing game.js.
RS.applyTimedDebuff(modifierTarget, 'reeling', 12, { stacks: 8, power: 2 });
RS.applyTimedDebuff(modifierTarget, 'heavy', 12, { stacks: 8, power: 2 });
RS.applyTimedDebuff(modifierTarget, 'sluggish', 12, { stacks: 8, power: 2 });
RS.applyTimedDebuff(modifierTarget, 'brittle', 12, { stacks: 8, power: 2 });
RS.applyTimedDebuff(modifierTarget, 'taxed', 12, { stacks: 8, power: 2 });
RS.applyTimedDebuff(modifierTarget, 'enfeebled', 12, { stacks: 8, power: 2 });
RS.applyTimedDebuff(modifierTarget, 'inhibited', 12, { stacks: 8, power: 2 });
assert.ok(Math.abs(RS.timedDebuffModifier(modifierTarget, 'knockbackTaken') - 1.3) < 1e-9, 'Reeling is +30% knockback at default Quick-bonus power');
assert.ok(Math.abs(RS.timedDebuffModifier(modifierTarget, 'moveSpeed') - 0.85) < 1e-9, 'Heavy is -15% movement per eight default-power stacks');
assert.ok(Math.abs(RS.timedDebuffModifier(modifierTarget, 'dodgeLungeDistance') - 0.85) < 1e-9, 'Heavy unifies movement and dodge/lunge distance');
assert.ok(Math.abs(RS.getExhaustionSpeed(modifierTarget) - 0.85) < 1e-9, 'Sluggish reduces central attack timing');
assert.ok(Math.abs(RS.timedDebuffModifier(modifierTarget, 'outgoingDamage') - 0.85) < 1e-9, 'Enfeebled exposes a source-side direct-damage multiplier');
RS.spendFooting(modifierTarget, 10, 'test');
assert.equal(modifierTarget.footing, 88, 'Brittle increases 10 Footing damage to 12 at default Quick-bonus power');
RS.spendStamina(modifierTarget, 20, 'test');
assert.equal(modifierTarget.stamina, 77, 'Taxed increases a 20 Stamina action cost to 23 at default Quick-bonus power');
RS.applyHealthRecovery(modifierTarget, 10);
assert.equal(modifierTarget.health, 58, 'Inhibited reduces 10 Health recovery to 8 at default Quick-bonus power');

const normalRecovery = makeEntity({ stamina: 0, footing: 0 });
const slowedRecovery = makeEntity({ stamina: 0, footing: 0 });
RS.applyTimedDebuff(slowedRecovery, 'sapped', 12, { stacks: 8, power: 2 });
RS.applyTimedDebuff(slowedRecovery, 'unsteady', 12, { stacks: 8, power: 2 });
RS.tick(normalRecovery, 0.25);
RS.tick(slowedRecovery, 0.25);
assert.ok(slowedRecovery.stamina < normalRecovery.stamina, 'Sapped reduces central Stamina recovery');
assert.ok(slowedRecovery.footing < normalRecovery.footing, 'Unsteady reduces central Footing recovery');

const bleedTarget = makeEntity({ health: 100 }); // Bleedout must consume existing buildup and never fabricate the missing remainder.
RS.addAffliction(bleedTarget, 'bleedingHealth', 20);
const bleedout = RS.bleedOut(bleedTarget, 12, { source: 'test' });
assert.equal(bleedout.consumed, 12);
assert.equal(bleedout.damage, 12);
assert.equal(RS.getAffliction(bleedTarget, 'bleedingHealth'), 8);
assert.equal(bleedTarget.health, 88);
const shortBleedout = RS.bleedOut(bleedTarget, 20, { source: 'test' });
assert.equal(shortBleedout.consumed, 8, 'Bleedout clamps to the Bleeding Health actually available');
assert.equal(RS.getAffliction(bleedTarget, 'bleedingHealth'), 0);
// Two light Bleedouts consume only their respective budgets from the real resource pool.
const lightBleedTarget = makeEntity({ health: 100 });
RS.addAffliction(lightBleedTarget, 'bleedingHealth', 5);
for (let i = 0; i < 2; i++) assert.equal(RS.bleedOut(lightBleedTarget, 1.9).consumed, 1.9);
assert.equal(RS.getAffliction(lightBleedTarget, 'bleedingHealth'), 1.2);
assert.equal(RS.bleedOut(lightBleedTarget, 1.9).consumed, 1.2, 'the final hit consumes only the remainder');
assert.equal(RS.bleedOut(lightBleedTarget, 1.9).damage, 0, 'empty bleeding pools cannot grant extra damage');


// ── 15: Moralized / Resolute 3:1 ──────────────────────────────────
reset();
const p2 = makeEntity();
RS.addEnhancedResource(p2, 'unshackledStamina', 4);
const pay = RS.spendStamina(p2, 12, 'test', { actionKind: 'combatCombo' });
assert.equal(RS.getAffliction(p2, 'unshackledStamina'), 0, '15. 4 Unshackled consumed');
assert.equal(pay.enhancedPaid, 12);
assert.equal(p2.stamina, 100, '15. 4 Unshackled paid all 12 Stamina');
RS.addEnhancedResource(p2, 'resoluteFooting', 2);
RS.spendFooting(p2, 9, 'hit');
assert.equal(p2.footing, 97, '15. 2 Resolute Footing absorb 6 of 9 Footing loss');
RS.addEnhancedResource(p2, 'resoluteHealth', 5);
RS.applyDamage(p2, 15, {});
assert.equal(p2.health, 100, '15. 5 Resolute Health absorb 15 Health loss');

// ── 14: Furious Stamina snapshots the amount before payment ────────
const p3 = makeEntity();
RS.addEnhancedResource(p3, 'furiousStamina', 6);
RS.addEnhancedResource(p3, 'unshackledStamina', 10);
const charge = RS.spendStamina(p3, 12, 'charge', { actionKind: 'offensiveHeldCharge' });
assert.equal(charge.consumed[0].id, 'furiousStamina', 'Furious pays before Unshackled only for an action it benefits (priority mechanism, not a one-off check)');
assert.ok(Math.abs(charge.tempoMultiplier - 1.12) < 1e-9, '14. pre-payment 6 Furious points give +12% tempo');
const walk = makeEntity();
RS.addEnhancedResource(walk, 'furiousStamina', 6);
RS.addEnhancedResource(walk, 'unshackledStamina', 10);
const ordinary = RS.spendStamina(walk, 12, 'dodge');
assert.equal(ordinary.consumed.length, 0, 'a dodge spends neither attack buff');
const comboPayment = RS.spendStamina(walk, 12, 'combo', { actionKind: 'combatCombo' });
assert.equal(comboPayment.consumed[0].id, 'unshackledStamina', 'Unshackled pays for its own attack type');
assert.equal(ordinary.tempoMultiplier, 1, '14. no acceleration outside offensive held actions');

// ── 16: Mirrored uses actual damage ───────────────────────────────
reset();
ES.addBase('sword', 'mirrored');
const mirrorBefore = RS.getAffliction(player, 'mirroredHealth');
CAE.hit(CAE.prepare({ abilityId: 'swingCombo', damage: 50 }), { target: enemy, actualDamage: 0 });
assert.equal(RS.getAffliction(player, 'mirroredHealth'), mirrorBefore, '16. zero actual damage grants nothing');
CAE.hit(CAE.prepare({ abilityId: 'swingCombo', damage: 50 }), { target: enemy, actualDamage: 7 });
assert.ok(Math.abs(RS.getAffliction(player, 'mirroredHealth') - mirrorBefore - 7 * ES.TUNING.MIRRORED_HEALTH_RATIO * ES.getEnchantmentPowerMultiplier('sword')) < 0.11, '16. Mirrored grants half of post-mitigation damage (× enchantment power)');

// Spirit Heal: ordinary recovery, one full grant per nearby ally, actual damage only.
{
  reset();
  load('docs/js/actor-registry.js');
  const registry = context.ActorRegistry;
  const savedHealth = player.health;
  const savedArea = player.areaId; // Exercise the live local-area resolver rather than a stale avatar field.
  const savedMirrored = RS.getAffliction(player, 'mirroredHealth'); // Ensure Spirit Heal does not create a shield.
  const pet = makeEntity({ health: 50, x: 20, master: player, isCompanion: true, stableRole: 'companion' });
  const guest = makeEntity({ health: 50, x: 30 });
  const guestPet = makeEntity({ health: 50, x: 40, master: guest, isCompanion: true, stableRole: 'companion' });
  const distant = makeEntity({ health: 50, x: 1000 });
  const offArea = makeEntity({ health: 50, areaId: 'elsewhere' });
  const hostilePet = makeEntity({ health: 50, banditCompanion: true, master: enemy });
  const shoulder = makeEntity({ health: 50, master: player, stableRole: 'shoulderPet' });
  const downed = makeEntity({ health: 50, master: player, _downed: true });
  const hunter = makeEntity({ health: 50, isTribeHunter: true, _porakanekiPlannerControlled: true, _chunkCombatTarget: enemy });
  const neutral = makeEntity({ health: 50, isTribeHunter: true, _porakanekiPlannerControlled: true });
  const hostileHunter = makeEntity({ health: 50, isTribeHunter: true, _porakanekiPlannerControlled: false, _chunkCombatTarget: enemy });
  registry.registerPlayer(player, { local: true });
  for (const actor of [guest, distant, offArea]) registry.registerPlayer(actor);
  companionObjects.push(pet, guestPet, hostilePet, shoulder, downed, pet); // Duplicate pet exercises recipient deduplication.
  hostileObjects.push(hunter, neutral, hostileHunter);
  player.health = 50;
  player.areaId = 'old-map';
  assert.equal(ES.addBase('sword', 'spiritHeal'), true);
  assert.equal(ES.DEFINITIONS.spiritHeal.alignment, 'Ohthic');
  const hit = actualDamage => CAE.hit(CAE.prepare({ abilityId: 'swingCombo', damage: 100 }), { target: enemy, actualDamage });
  hit(0);
  for (const actor of [player, pet, guest, guestPet, hunter]) assert.equal(actor.health, 50, 'Spirit Heal requires actual Health damage');
  hit(20); // One Ohthic point: 1.1 multiplier, 1.1 self and 3.3 per ally.
  assert.equal(player.health, 51.1);
  for (const actor of [pet, guest, guestPet, hunter]) assert.equal(actor.health, 53.3, 'Each eligible ally gets the full 15% independently');
  for (const actor of [distant, offArea, hostilePet, shoulder, downed, neutral, hostileHunter]) assert.equal(actor.health, 50, 'Ineligible actors receive no recovery');
  assert.equal(RS.getAffliction(player, 'mirroredHealth'), savedMirrored, 'Spirit Heal grants no enhanced Health');
  pet.health = 99;
  hit(20);
  assert.equal(pet.health, 100, 'Spirit Heal respects maximum Health');
  // Exact projectile weapon identity, including a weapon swap before impact.
  assert.equal(ES.addBase('throwingBlade', 'spiritHeal'), true);
  weapon = 'unenchanted';
  const beforeRanged = player.health; // Proves a non-enchanted source does not borrow the equipped or stored enchantment.
  ES.applyRangedSpiritHeal(player, enemy, 'unenchanted', 20);
  ES.applyRangedSpiritHeal(player, enemy, 'throwingBlade', 0);
  assert.equal(player.health, beforeRanged);
  ES.applyRangedSpiritHeal(player, enemy, 'throwingBlade', 20);
  assert.ok(Math.abs(player.health - beforeRanged - 1.1) < 1e-9, 'Projectile hit uses the thrown weapon even after a swap');
  // Healing respects the resource system's actual recovery penalties.
  guest.health = 50;
  RS.applyTimedDebuff(guest, 'inhibited', 12, { stacks: 8, power: 2 });
  ES.applyRangedSpiritHeal(player, enemy, 'throwingBlade', 20);
  assert.equal(guest.health, 52.6, 'Inhibited reduces the ordinary ally recovery');
  // Hostile wielders cannot heal the player party, even using the same enchantment definition.
  const hostileWielder = makeEntity({ health: 50 });
  const beforeHostileHit = player.health;
  ES.applyRangedSpiritHeal(hostileWielder, player, 'throwingBlade', 20);
  assert.equal(hostileWielder.health, 51.1);
  assert.equal(player.health, beforeHostileHit, 'Victim and player party never receive hostile healing');
  weapon = 'sword';
  companionObjects.splice(companionObjects.length - 6, 6);
  hostileObjects.splice(hostileObjects.length - 3, 3);
  for (const actor of [player, guest, distant, offArea]) registry.unregisterPlayer(actor);
  delete context.ActorRegistry;
  player.health = savedHealth;
  player.areaId = savedArea;
}

// ── 17: Kindling conversion ───────────────────────────────────────
const k = makeEntity();
RS.addAffliction(k, 'kindlingHealth', 6);
RS.addAffliction(k, 'burningHealth', 1);
assert.equal(RS.getAffliction(k, 'kindlingHealth'), 0, '17. ordinary Burning converts Kindling with 100% probability');
assert.equal(RS.getAffliction(k, 'burningHealth'), 7, '17. Kindling becomes equivalent Burning');
const k2 = makeEntity();
RS.addAffliction(k2, 'kindlingHealth', 4);
randomQueue = [0.05];
RS.addAffliction(k2, 'kindlingHealth', 2);
assert.equal(RS.getAffliction(k2, 'burningHealth'), 6, 'spontaneous Kindling ignition converts the whole stack');

// ── 18: Living Flame roll transfer (3× actually cured, no proc loop) ─
reset();
ES.addBase('sword', 'livingFlame');
const near = makeEntity({ name: 'Near', x: 50, y: 0 });
const far = makeEntity({ name: 'Far', x: 900, y: 0 });
hostileObjects.length = 0;
hostileObjects.push(near, far);
let hitEvents = 0;
const off = CAE.on('hit', () => { hitEvents++; });
context.dispatchEvent(new context.CustomEvent('hobunji-burning-roll-cured', { detail: { entity: player, removed: 4 } }));
off();
const expected = 4 * 3 * ES.getEnchantmentPowerMultiplier('sword');
assert.ok(Math.abs(RS.getAffliction(near, 'burningHealth') - expected) < 0.11, '18. 3× the Burning actually cured, to enemies in radius');
assert.equal(RS.getAffliction(far, 'burningHealth'), 0, '18. enemies outside the radius receive nothing');
assert.equal(hitEvents, 0, '18. the transfer is not an attack event (no recursive procs)');

// ── 19-20: Living Gust ────────────────────────────────────────────
reset();
ES.addBase('sword', 'livingGust');
hostileObjects.length = 0;
const center = makeEntity({ name: 'Center', x: 60, y: 0 });
const periph = makeEntity({ name: 'Periph', x: 60 * Math.cos(0.5), y: 60 * Math.sin(0.5) }); // 0.5 rad: outside 0.4 half-cone, inside 0.6
const outside = makeEntity({ name: 'Outside', x: 60 * Math.cos(1.2), y: 60 * Math.sin(1.2) });
hostileObjects.push(center, periph, outside);
knockbacks.length = 0;
const gustCtx = CAE.prepare({ abilityId: 'swingCombo', rangePx: 100, halfConeRad: 0.4, knockbackPxS: 200, metadata: { attackAngle: 0 } });
assert.equal(player.footing, 100, 'Living Gust windup does not spend Footing');
assert.equal(ES.beginLivingGustImpact(gustCtx), false, 'standing impact pays once without a bonus');
const afterGustCost = player.footing; // Used to verify repeated callbacks cannot spend twice.
assert.ok(afterGustCost < 100);
assert.equal(ES.beginLivingGustImpact(gustCtx), false);
assert.equal(player.footing, afterGustCost);
const hitSet = new Set([center]);
const affected = ES.applyPeripheralGust(gustCtx, hitSet);
assert.equal(affected, 1, '19. only the peripheral target gets the gust');
assert.equal(knockbacks[0].target, periph);
const gustPower = ES.getEnchantmentPowerMultiplier('sword'); // Living Gust alone: Tothal 1 → Immundanity 1 → ×1.1.
assert.ok(Math.abs(knockbacks[0].speed - 200 * (1 + 0.25 * gustPower) * 0.5) < 1e-9, '19. peripheral target gets half of the (power-scaled) +25% knockback');
assert.equal(periph.health, 100, '19. no damage outside the real hit cone');
assert.ok(gustCtx.modifiers.lunge > 1.24, '21. lunge goes through the attack context modifier (+25%)');
assert.equal(gustCtx.causedAttackerProne, false, '20. no ×3 while Footing stays above zero');
assert.equal(gustCtx.modifiers.damage, 1);
player.footing = 5; player.prone = false;
const proneCtx = CAE.prepare({ abilityId: 'swingCombo', rangePx: 100, halfConeRad: 0.4, knockbackPxS: 200, metadata: { attackAngle: 0 } });
assert.equal(player.footing, 5, 'an interrupted windup cannot consume the self-cost');
assert.equal(proneCtx.causedAttackerProne, false);
// Exercise the real game prone owner and staged strike completion, not a
// fabricated prone flag. Airborne physics and throw motion have their own tests.
const gameSource = fs.readFileSync('docs/game.js', 'utf8');
const coreSource = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8');
function extractGustSource(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start + ' source boundaries');
  return source.slice(a, b);
}
const gustOrder = [];
const priorCancel = context.Combat.cancelAllStaged;
const priorRagdoll = context.ImpactRagdollPlayback;
const priorKnockdown = context.HobunjiKnockdown;
context.Combat.cancelAllStaged = () => gustOrder.push('cancel');
const classifyGustDirection = new Function(extractGustSource(gameSource, 'function hitDirectionRelativeToFacing(', '// Splits an incoming hit') + '\nreturn hitDirectionRelativeToFacing;')(); // Real hit-pole classifier; front/back are named for the source, not the fall.
assert.equal(classifyGustDirection(0, 0, 0), 'front', 'ordinary source-less knockdown keeps its old direction');
context.ImpactRagdollPlayback = { trigger: (bank, direction) => gustOrder.push(bank + ':' + direction) };
const gustThrowConstants = ['PRONE_THROW_DUR_S', 'PRONE_THROW_PLAYER_MIN_PX_S', 'PRONE_THROW_CREATURE_MIN_PX_S'].map(name => {
  const declaration = gameSource.match(new RegExp('const ' + name + ' = [^;]+;')); // Use the shipped throw tuning, not a test-only speed.
  assert.ok(declaration, name);
  return declaration[0];
}).join('\n');
const nativeGustThrow = new Function('window', gustThrowConstants + '\n' +
  extractGustSource(gameSource, 'function startProneThrow(', '// Classifies where a hit landed') +
  '\nreturn startProneThrow;')(context);
const recordedGustThrow = (actor, isPlayer, facing, direction) => {
  gustOrder.push('throw:' + direction);
  nativeGustThrow(actor, isPlayer, facing, direction);
}; // Log order while executing actual native displacement and collision setup.
context.HobunjiKnockdown = { enter: new Function('window', 'player', 'beginProneAirFall', 'startProneThrow', 'hitDirectionRelativeToFacing',
  'let _nestHoldT = 0;\n' +
  extractGustSource(gameSource, 'function enterPronePose(', '// Normal 0-Footing hits') +
  extractGustSource(gameSource, 'function enterTimedKnockdown(', 'window.HobunjiKnockdown =') +
  '\nreturn enterTimedKnockdown;'
)(context, player, () => false, recordedGustThrow, classifyGustDirection) };
const fireGustStrike = new Function('window', 'deps',
  'let currentStagedStrike = null;\n' + extractGustSource(coreSource, 'function fireStagedStrike(', 'function finishStagedAction(') + '\nreturn fireStagedStrike;'
)(context, context.Combat.deps);
Object.assign(player, { lunging: true, lungeT: .2, lungeHopCurrent: .1, lungeFlightWorldY: 0, lungeHitTest: {}, midairLungeWindowUntilMs: 2000, _lungeHitConfirmEligibleUntilMs: 2000 });
const priorGustFacing = player.angle; // Restore facing after the directional regression so later tests retain their original setup.
player.angle = Math.PI * 0.73; // Non-cardinal world bearing: the fall must be forward relative to the wielder.
const action = { attackContext: proneCtx, onStrike() {
  assert.equal(ES.beginLivingGustImpact(proneCtx), true);
  assert.equal(player.footing, 0);
  assert.equal(player.prone, false, 'the outgoing strike must resolve before action-cancelling prone');
  assert.equal(proneCtx.causedAttackerProne, true);
  for (const key of ['damage', 'affliction']) assert.equal(proneCtx.modifiers[key], 3);
  assert.equal(proneCtx.modifiers.footingDamage, 1, 'Footing derives from the already tripled raw damage, never ×9');
  const splitDamage = new Function('window', extractGustSource(gameSource, 'function hitResourceDamage(', '// Footing loss + stagger lockout') + '\nreturn hitResourceDamage;')(context); // Actual game damage split.
  const normalSplit = splitDamage(20, { tag: 'sharp' });
  const gustSplit = splitDamage(20 * proneCtx.modifiers.damage, { tag: 'sharp', footingDamageMultiplier: proneCtx.modifiers.footingDamage });
  assert.equal(gustSplit.health, normalSplit.health * 3);
  assert.equal(gustSplit.footing, normalSplit.footing * 3);
  assert.ok(Math.abs(proneCtx.modifiers.knockback - (1 + .25 * gustPower) * 3) < 1e-9);
  knockbacks.length = 0;
  ES.applyPeripheralGust(proneCtx, hitSet);
  assert.ok(Math.abs(knockbacks[0].speed - 200 * (1 + .25 * gustPower) * .5 * 3) < 1e-9);
  gustOrder.push('strike');
} };
fireGustStrike(action);
assert.equal(player.prone, true, 'the real prone owner entered its full knockdown pose');
assert.equal(player._temporaryKnockdownProne, false, 'self-toppling requires genuine Footing recovery');
assert.equal(player.lunging, false, 'grounded lunge cannot resume after recovery');
for (const field of ['lungeT','lungeHopCurrent','midairLungeWindowUntilMs','_lungeHitConfirmEligibleUntilMs']) assert.equal(player[field], 0, field + ' retired');
assert.equal(player.lungeHitTest, null);
same(gustOrder, ['strike', 'throw:back', 'cancel', 'breakThrow:back'], 'impact precedes the forward self-knockdown and interruption');
assert.ok(player.proneThrowT > 0, 'the real throw timer starts');
assert.ok(player.proneThrowVX * Math.cos(player.angle) + player.proneThrowVY * Math.sin(player.angle) > 0, 'self-topple travels forward when no external impulse exists');
assert.ok(Math.abs(player.proneThrowVX * Math.sin(player.angle) - player.proneThrowVY * Math.cos(player.angle)) < 1e-8, 'no sideways drift in the native fallback throw');
player.angle = priorGustFacing;
assert.equal(ES.finishLivingGustImpact(proneCtx), false, 'duplicate completion cannot replay the fall');
assert.match(log(), /Living Gust prone bonus ×3/);
assert.match(log(), /Living Gust self-knockdown: prone/);
// A second offensive Base must inherit the same buildup boost without multiplying self-grants.
assert.equal(ES.addBase('sword', 'burning'), true);
const plainBurn = makeEntity(), gustBurn = makeEntity(); // Separate targets avoid caps and stacking effects.
CAE.hit(CAE.prepare({ abilityId: 'swingCombo' }), { target: plainBurn, actualDamage: 1 });
CAE.hit(proneCtx, { target: gustBurn, actualDamage: 1 });
assert.ok(Math.abs(RS.getAffliction(gustBurn, 'burningHealth') - 3 * RS.getAffliction(plainBurn, 'burningHealth')) < 0.21, 'self-topple triples hostile enchantment buildup too');
ES.equipBase('sword', 1, '');
// A missed swing is still a committed swing. The shared stage must finish
// self-toppling without an enemy or any hit-event listener.
player.prone = false; player.footing = 5;
const missedGust = CAE.prepare({ abilityId: 'swingCombo' });
const stageFactory = new Function('window', 'deps', 'fireStagedStrike', 'finishStagedAction',
  'let stagedActionSerial = 0; const activeStaged = new Set();\n' +
  extractGustSource(coreSource, 'function beginStagedAction(', 'function playerMeleeThreat(') +
  '\nreturn beginStagedAction;'
)(context, context.Combat.deps, fireGustStrike, () => {});
const cancelledGust = stageFactory({ attackContext: missedGust, windupS: .5, onStrike() { throw Error('cancelled strike must not fire'); } });
cancelledGust.cancel();
assert.equal(player.footing, 5);
assert.equal(player.prone, false);
const missStage = stageFactory({ attackContext: missedGust, onStrike() { assert.equal(ES.beginLivingGustImpact(missedGust), true); } });
assert.equal(missStage.strikeFired, true);
assert.equal(player.prone, true, 'a miss still topples the wielder');
assert.equal(gustOrder.at(-1), 'breakThrow:back', 'a missed strike still uses the forward-fall clip');
assert.ok(player.proneThrowVX * Math.cos(player.angle) + player.proneThrowVY * Math.sin(player.angle) > 0, 'missed strike also travels forward');
assert.equal(player.footing, 0);
player.proneThrowT = player.proneThrowVX = player.proneThrowVY = 0; // The fixture has no world tick to retire its throw.
context.Combat.cancelAllStaged = priorCancel;
context.ImpactRagdollPlayback = priorRagdoll;
context.HobunjiKnockdown = priorKnockdown;
player.footing = 0; player.prone = true;
const alreadyProne = CAE.prepare({ abilityId: 'swingCombo' });
assert.equal(ES.beginLivingGustImpact(alreadyProne), false);
assert.equal(alreadyProne.causedAttackerProne, false, '20. being prone already is not enough');
assert.equal(alreadyProne.modifiers.damage, 1);
player.footing = 100; player.prone = false;
player.footing = 5;
RS.addEnhancedResource(player, 'resoluteFooting', 10);
const absorbedGust = CAE.prepare({ abilityId: 'swingCombo' });
assert.equal(ES.beginLivingGustImpact(absorbedGust), false, 'Resolute Footing can absorb the self-cost');
assert.ok(player.footing >= 4.8, 'Resolute absorbs the cost apart from resource transaction rounding');
assert.ok(RS.getAffliction(player, 'resoluteFooting') < 10, 'the enhanced reserve actually paid the cost');
RS.removeAffliction(player, 'resoluteFooting', 100);
player.footing = 100;

// ── 13 + 25: Sicced targeting and Engraved Whistle stacking ───────
reset();
ES.setFlourish('sword', 'tap1', 'sicced');
const companion = makeEntity({ isCompanion: true, master: player, stableRole: 'companion' });
companionObjects.push(companion);
const a = makeEntity({ name: 'A', health: 80 });
const b = makeEntity({ name: 'B', health: 30 });
const c = makeEntity({ name: 'C', health: 50 });
CAE.hit(CAE.prepare({ abilityId: 'swingCombo', comboFinisher: true }), { target: a, actualDamage: 1 });
assert.equal(ES.getCurrentSiccedTarget(), a, '13. Sicced target is exclusive');
const firstSicced = RS.getTimedDebuff(a, 'sicced'); // Real Flourish applies stacks, not a replacement multiplier.
assert.equal(firstSicced.stacks, Math.round(8 * ES.getEnchantmentPowerMultiplier('sword')));
for (let hit = 0; hit < 6; hit++) CAE.hit(CAE.prepare({ abilityId: 'swingCombo', comboFinisher: true }), { target: a, actualDamage: 1 });
assert.equal(RS.getTimedDebuff(a, 'sicced').stacks, 40, 'Sicced is additive and capped');
assert.ok(Math.abs(ES.getCompanionTargetPowerMultiplier(companion, a) - 2) < 1e-9, 'maximum companion amplification is +100%');
const siccedExpiry = testNowMs; // Advance the same timer that owns the stack window and targeting.
testNowMs += 8001;
assert.equal(ES.getCompanionTargetPowerMultiplier(companion, a), 1, 'expired mark grants no offense even before AI pruning');
assert.equal(ES.getCurrentSiccedTarget(), null, 'expired mark releases exclusive target');
testNowMs = siccedExpiry;
CAE.hit(CAE.prepare({ abilityId: 'swingCombo', comboFinisher: true }), { target: a, actualDamage: 1 });
CAE.hit(CAE.prepare({ abilityId: 'swingCombo', comboFinisher: true }), { target: b, actualDamage: 1 });
CAE.hit(CAE.prepare({ abilityId: 'swingCombo', comboFinisher: true }), { target: c, actualDamage: 1 });
assert.equal(ES.getCurrentSiccedTarget(), c, '13. newest Sicced target takes over immediately');
c.health = 0;
assert.equal(ES.getCurrentSiccedTarget(), b, '13. fallback picks the living Sicced enemy with the lowest Health');
assert.match(log(), /Companion retargeted Sicced enemy: B/);
b.health = 0; a.health = 0;
assert.equal(ES.getCurrentSiccedTarget(), null, '13. normal AI resumes with no living Sicced enemy');
a.health = 80;
CAE.hit(CAE.prepare({ abilityId: 'swingCombo', comboFinisher: true }), { target: a, actualDamage: 1 });
const siccedOnly = CO.getModifiers(companion, a);
assert.ok(siccedOnly.damage > 1 && siccedOnly.footing === siccedOnly.damage && siccedOnly.affliction === siccedOnly.damage, 'Sicced scales the complete offensive output');
const uid = TS._grantRegistered('engravedWhistle');
assert.equal(TS.equip(uid).ok, true);
const both = CO.getModifiers(companion, a);
assert.ok(Math.abs(both.damage - siccedOnly.damage * 1.3) < 1e-9, '25. Whistle × Sicced damage stack multiplicatively');
assert.ok(Math.abs(both.affliction - siccedOnly.affliction * 1.4) < 1e-9, '25. Whistle × Sicced affliction stack');
const unmarked = CO.getModifiers(companion, makeEntity());
assert.equal(unmarked.damage, 1.3, '25. Whistle alone off the Sicced target');
const scaled = CO.scaleHit(companion, a, 10, { afflictionBonuses: { bleedingHealth: 1 } });
assert.ok(Math.abs(scaled.amount - 10 * both.damage) < 1e-9);
assert.ok(Math.abs(scaled.opts.afflictionBonuses.bleedingHealth - both.affliction) < 1e-9, '25. independent Attack Power uses the full stacked affliction multiplier');
assert.ok(siccedOnly.knockback > 1, 'Sicced also empowers the defensive Guard Charge impulse');
assert.equal(CO.getModifiers(makeEntity({ isCompanion: false }), a).damage, 1, 'wild attackers are never empowered');
a.areaId = 'forest';
b.health = 30; b.areaId = 'mine';
CAE.hit(CAE.prepare({ abilityId: 'swingCombo', comboFinisher: true }), { target: b, actualDamage: 1 });
assert.equal(ES.getCurrentSiccedTarget('forest'), a, 'newest mark elsewhere cannot hide a local mark');
assert.equal(ES.getCurrentSiccedTarget('mine'), b, 'local mark is still available in its own area');
b._denHidden = true;
assert.equal(ES.getCurrentSiccedTarget('mine'), null, 'hidden mark cannot hijack targeting');
a._downed = true;
assert.equal(ES.getCurrentSiccedTarget('forest'), null, 'downed mark cannot hijack targeting');
assert.equal(ES.getCompanionTargetPowerMultiplier(companion, a), 1, 'invalid mark cannot empower an attack');

// ── 22-24: Attunement ─────────────────────────────────────────────
reset();
const ids = ['harlyaoReachShard', 'harlyaoStridingBone'];
const ones = [];
for (let i = 0; i < 8; i++) ones.push(TS._grantRegistered(ids[i % 2]));
for (const u of ones) assert.equal(TS.equip(u).ok, true);
assert.equal(TS.usedAttunement(), 8, '22. eight 1-point trinkets are legal');
const extra = TS._grantRegistered('harlyaoReachShard');
const rejected = TS.equip(extra);
assert.equal(rejected.ok, false);
assert.equal(rejected.reason, 'insufficient-attunement');
assert.equal(TS.equippedEntries().length, 8, '23. rejection unequips nothing');
reset();
const n1 = TS._grantRegistered('iconNaoung'), n2 = TS._grantRegistered('iconNarShangBo'), n3 = TS._grantRegistered('iconKruurenShai');
assert.equal(TS.equip(n1).ok, true);
assert.equal(TS.equip(n2).ok, true);
assert.equal(TS.equip(n3).ok, false, 'three Icons (9) exceed the 8 budget');
same(TS.equippedEntries().map(e => e.id), ['iconNaoung', 'iconNarShangBo']);
reset();
const crown = TS._grantRegistered('harlyaoWarCrown'), bead = TS._grantRegistered('harlyaoTirelessBead'), knuckle = TS._grantRegistered('harlyaoTopplingKnuckle');
assert.equal(TS.equip(crown).ok, true);
assert.equal(TS.equip(bead).ok, true, '4 + 3 = 7 is legal');
assert.equal(TS.equip(knuckle).ok, false, '4 + 3 + 2 rejected');
assert.equal(TS.equip(TS._grantRegistered('harlyaoReachShard')).ok, true, '4 + 3 + 1 = 8 is legal');
reset();
const crown2 = TS._grantRegistered('harlyaoWarCrown'), bead2 = TS._grantRegistered('harlyaoTirelessBead'), bone = TS._grantRegistered('harlyaoStridingBone');
assert.equal(TS.equip(crown2).ok, true);
assert.equal(TS.equip(bone).ok, true);
assert.equal(TS.equip(bead2).ok, true, '4 + 1 + 3 = 8 is legal');
assert.equal(TS.equip(TS._grantRegistered('harlyaoTopplingKnuckle')).ok, false, '4 + 1 + 3 + 2 rejected');
assert.equal(TS.usedAttunement(), 8);

// 24. Town Icons modify their intended stats through ResourceSystem.
reset();
const naoung = TS._grantRegistered('iconNaoung');
const baseMaxHealth = RS.getEffectiveMax(player, 'health');
TS.equip(naoung);
assert.ok(Math.abs(RS.getEffectiveMax(player, 'health') - baseMaxHealth * 1.25) < 1e-9, '24. Nao\'ung raises Max Health');
assert.equal(RS.statModifier(player, 'healthRegenInCombat'), 2.5, '24. Nao\'ung boosts in-combat Health regen');
assert.equal(RS.statModifier(player, 'staminaRegen'), 1, 'no stray Stamina effect');
assert.equal(RS.statModifier(enemy, 'maxHealth'), 1, 'trinkets affect only the wearer');
// In-combat (not rested) vs rested regen with the Icon.
player.health = 50; player.lastAttackAttemptAt = testNowMs; // just fought → not rested
RS.tick(player, 1, { healthRegenPerSec: 1 });
const inCombatGain = player.health - 50;
assert.ok(Math.abs(inCombatGain - 2.5) < 0.11, '24. in-combat regen uses the in-combat bonus');
TS.unequip(naoung);
const nar = TS._grantRegistered('iconNarShangBo'), kru = TS._grantRegistered('iconKruurenShai');
TS.equip(nar); TS.equip(kru);
assert.equal(RS.statModifier(player, 'maxStamina'), 1.25);
assert.equal(RS.statModifier(player, 'staminaRegen'), 1.35);
assert.equal(RS.statModifier(player, 'maxFooting'), 1.3);
assert.equal(RS.statModifier(player, 'footingRegen'), 1.5);

// Harlyao trinkets reuse the Combat perk vocabulary (bonus ranks).
reset();
const lungeBefore = context.CombatProgression.getEffects('sword', 'swingCombo').stats.lungeMul;
TS.equip(TS._grantRegistered('harlyaoStridingBone'));
assert.equal(PerkSystem.rank('combat', 'increaseLungeDistance'), 2, 'bonus ranks show through rank()');
assert.equal(PerkSystem.purchasedRank('combat', 'increaseLungeDistance'), 0, 'bonus ranks are not spent points');
assert.ok(Math.abs(context.CombatProgression.getEffects('sword', 'swingCombo').stats.lungeMul - lungeBefore - 0.24) < 1e-9, 'Striding Bone reaches ability lunge through the perk path');
const trinketPack = {}; // Real acquisition and explicit registration.
TS.bindInventory({ inventory: trinketPack, ITEM_DEFS: {}, inventoryItems: [] });
context.GearMemberTransaction = { run: ({mutate}) => mutate() };
const lootBundle = { gold: 5, trinket_harlyaoQuickFang: 1 };
const parts = TS.claimLoot(lootBundle, 'harlyaoRuin');
same(Object.keys(lootBundle), ['gold'], 'trinket loot never reaches the inventory grant');
assert.equal(parts.length, 1);
assert.equal(trinketPack.trinket_harlyaoQuickFang, 1);
assert.ok(!TS.ownedEntries().some(e => e.id === 'harlyaoQuickFang'));
assert.equal(TS.registerFromPack('harlyaoQuickFang').ok, true);
assert.ok(TS.ownedEntries().some(e => e.id === 'harlyaoQuickFang'));

// ── 26-27: Save round-trip and old saves ──────────────────────────
reset();
ES.addBase('sword', 'burning');
ES.setFlourish('sword', 'hold2', 'resolve');
const saveUid = TS._grantRegistered('iconNaoung');
TS.equip(saveUid);
const saved = JSON.parse(JSON.stringify(gear)); // gearInventory is what saveGearInventory writes.
gear = saved;
same([...ES.stateFor('sword').base], ['burning'], '26. Base enchantments survive reload');
assert.equal(ES.flourishForSlot('hold2', 'sword'), 'resolve', '26. Flourishes survive reload');
assert.equal(TS.isEquipped(saveUid), true, '26. equipped trinkets survive reload');
assert.equal(TS.usedAttunement(), 3);
const oldSave = { tools: { hatchet_nativeCopper: true }, charms: [] };
gear = oldSave;
assert.equal(ES.getWeaponImmundanity('hatchet_nativeCopper'), 0, '27. old saves: no enchantments');
same(TS.equippedEntries(), [], '27. old saves: no trinkets');
assert.equal(TS.capacity(), 8, '27. default Attunement capacity 8');
assert.equal(oldSave.tools.hatchet_nativeCopper, true, '27. nothing removed');
// Over-budget save: preserved, but equipping more is blocked.
const overA = { uid: 'a', id: 'harlyaoWarCrown' }, overB = { uid: 'b', id: 'harlyaoBloodPact' }, overC = { uid: 'c', id: 'harlyaoReachShard' };
gear = { trinkets: [overA, overB, overC], equippedTrinkets: ['a', 'b'] };
assert.equal(TS.usedAttunement(), 6);
gear.trinkets.push({ uid: 'd', id: 'harlyaoHexSigil' });
gear.equippedTrinkets.push('d');
assert.equal(TS.usedAttunement(), 9, 'over-budget loadout is preserved');
assert.equal(TS.equip('c').ok, false, 'no further equips while over budget');
assert.equal(gear.equippedTrinkets.length, 3, 'nothing was silently unequipped');

// ── Harlyao relics + Garanki ─────────────────────────────────────
reset();
const TOOL_ITEM_DEFS = { sword: { label: 'Sword', slots: ['weapon'] } };
const ITEM_DEFS = {};
const inventory = { gold: 10000 };
context.CharacterMetaSave = { update(mutate) {
  try { mutate({ id: 'test-character' }, { characters: [{ id: 'test-character' }] }); return true; }
  catch { return false; }
} }; // The game adapter saves character gear and world-member inventory in one update.
load('docs/js/gear-member-transaction.js');
context.GearMemberTransaction.init({
  inventory, getGearInventory: () => gear, captureMemberWorldData: meta => meta,
  buildInventoryGrid() {}, buildEquipmentSlots() {}, showToast() {},
});
const texturesRequested = [];
HR.init({
  TOOL_ITEM_DEFS, ITEM_DEFS, inventoryItems: [], inventory,
  getGearInventory: () => gear, saveGearInventory: () => {}, saveMemberWorldData: () => {},
  ensureToolTexture: key => texturesRequested.push(key), showToast: () => {},
});
let collectionSave = null; // Real collection progression supplies service gates for the relic/enchantment behavior tests below.
context.WorldMetaStore = { loadArtifactCollection: () => collectionSave, saveArtifactCollection: (_id, value) => { collectionSave = value; return true; } };
context.ArtifactCollection.init({ ITEM_DEFS, inventoryItems: [], inventory, tothalWorldId: () => 'test-world' });
assert.equal(HR.unbind('missing').reason, 'collection', 'unbinding starts locked');
for (const key of Object.keys(context.ArtifactCollection.ARTIFACTS).slice(0, 6)) { inventory[key] = 1; assert.equal(context.ArtifactCollection.donate(key).ok, true); }
gear.tools = { sword: true };
const relic = { shape: 'longsword', uid: 'abc123', enchantments: { base: ['burning', 'livingGust'], flourishes: { tap1: 'sicced', hold2: 'fury' } } };
const boundKey = HR.grantBoundRelic(relic);
assert.equal(inventory[boundKey], 1, 'bound relic lands in the world-scoped inventory');
same(HR.decodeBoundKey(boundKey).enchantments, { base: ['burning', 'livingGust'], flourishes: { tap1: 'sicced', hold2: 'fury' } }, 'the key round-trips every enchantment');
delete ITEM_DEFS[boundKey];
HR.ensureInventoryItemDefs(inventory);
assert.ok(ITEM_DEFS[boundKey]?.harlyaoBoundRelic, 'bound relic item def rebuilds from its key after reload');
assert.equal(ES.isBaseUnlocked('burning'), false, 'nothing learned before unbinding');
const price = HR.unbindPrice(relic.enchantments);
assert.equal(price, HR.TUNING.UNBIND_BASE_PRICE + 4 * HR.TUNING.UNBIND_PRICE_PER_ENCHANTMENT);
load('docs/js/tool-mastery.js');
context.ToolMastery.init({ getGearInventory: () => gear, TOOL_ITEM_DEFS });
const relicToolKey = 'harlyaoRelic_longsword_abc123'; // Used to seed former-owner affinity before the actual unbinding action.
gear.toolMastery = { [relicToolKey]: { xp: 300 }, sword: { xp: 150 } };
gear.toolPlating = { [relicToolKey]: { mode: 'pattern', pattern: {} } };
const res = HR.unbind(boundKey);
assert.equal(res.ok, true);
assert.equal(res.toolKey, relicToolKey);
assert.equal(context.ToolMastery.toolMasteryLevel(res.toolKey), 0, 'unbinding resets former-owner mastery');
assert.equal(gear.toolMastery.sword.xp, 150, 'unbinding preserves other weapon mastery');
assert.equal(gear.toolPlating[res.toolKey], undefined, 'unbinding clears stale verdigris patterns');
assert.equal(TOOL_ITEM_DEFS[res.toolKey].metalKey, 'tinBronze', 'unbound relics use the normal mastery-driven bronze recolor pipeline');
assert.equal(inventory[boundKey], undefined, 'bound stack consumed');
assert.equal(inventory.gold, 10000 - price, 'Garanki charged his fee');
assert.equal(gear.tools[res.toolKey], true, 'unbound relic is now a gear weapon');
assert.ok(TOOL_ITEM_DEFS[res.toolKey]?.slots.includes('weapon'));
assert.ok(texturesRequested.includes(res.toolKey), 'relic weapon textures load through the shared tool path');
same([...ES.stateFor(res.toolKey).base], ['burning', 'livingGust'], 'relic keeps its enchantments');
assert.equal(ES.flourishForSlot('tap1', res.toolKey), 'sicced');
assert.equal(ES.flourishForSlot('hold2', res.toolKey), 'fury', 'old bound relic retains its inactive Fury without failing the unbind transaction');
assert.equal(ES.allowsFlourishSlot('fury', 'hold2'), false);
assert.equal(ES.setFlourish(res.toolKey, 'hold2', 'fury'), false, 'new invalid slot assignments still fail');
assert.equal(ES.isBaseUnlocked('burning'), true);
assert.equal(ES.isFlourishUnlocked('sicced', 'tap1'), true, 'Flourish learned for its own slot');
assert.equal(ES.isFlourishUnlocked('sicced', 'tap2'), false, 'slot permutations unlock separately');
// Applying learned enchantments to another weapon.
const gold0 = inventory.gold;
assert.equal(HR.applyBase('sword', 0, 'burning').ok, true);
assert.equal(inventory.gold, gold0 - HR.TUNING.APPLY_BASE_PRICE);
assert.equal(HR.applyBase('sword', 1, 'mirrored').ok, false, 'unlearned Base cannot be applied');
assert.equal(HR.applyFlourish('sword', 'tap2', 'sicced').ok, false, 'unlearned slot permutation cannot be applied');
assert.equal(HR.applyFlourish('sword', 'tap1', 'sicced').ok, true);
assert.equal(ES.flourishForSlot('tap1', 'sword'), 'sicced');
// Reload: relic tool re-registers from gear.
const reloaded = JSON.parse(JSON.stringify(gear));
delete TOOL_ITEM_DEFS[res.toolKey];
gear = reloaded;
assert.equal(HR.restore(), 1);
assert.ok(TOOL_ITEM_DEFS[res.toolKey], 'unbound relic weapon survives reload');
// Rolled relics are never empty.
for (let i = 0; i < 40; i++) {
  randomQueue = [0.99, 0.99, 0.99, 0.99, 0.99, 0.99, 0.2, 0.1, 0.4];
  const rolled = HR.rollEnchantments();
  assert.ok(rolled.base.length + Object.keys(rolled.flourishes).length >= 1, 'a relic always teaches something');
}

// Delver credit uses the existing transaction, not a second inventory or save.
{
  const oldGear=gear, oldSave=context.CharacterMetaSave.update;
  gear=JSON.parse(JSON.stringify(gear));
  context.DelversGuild={hasStone:()=>true,isMember:()=>true,canEnchant:()=>true};
  const key=HR.encodeBoundKey({shape:'longsword',uid:'delvercredit1',origin:'Harlyao',enchantments:{base:['burning'],flourishes:{}}});
  inventory[key]=1;
  assert.equal(HR.creditCandidates().some(item=>item.key==='sword'),false,'self-enchanted ordinary weapon is not eligible');
  assert.equal(HR.surrenderForCredit(res.toolKey).ok,false,'must stow an unbound weapon first');
  context.CharacterMetaSave.update=()=>false;
  assert.equal(HR.surrenderForCredit(key).ok,false);
  assert.equal(inventory[key],1,'failed save restores the loot');
  assert.equal(HR.delverCredit(),0);
  context.CharacterMetaSave.update=oldSave;
  assert.equal(HR.surrenderForCredit(key).ok,true);
  assert.equal(inventory[key],undefined);
  assert.equal(HR.delverCredit(),1);
  inventory[key]=1;
  assert.equal(HR.surrenderForCredit(key).ok,false,'same unique surrendered loot cannot award credit again');
  assert.equal(HR.unbind(key).ok,false,'surrendered loot cannot return to gear via a stale bound copy');
  const alias=HR.encodeBoundKey({shape:'longsword',uid:'delvercredit1',enchantments:{base:['livingGust'],flourishes:{}}});
  inventory[alias]=1;
  assert.equal(HR.surrenderForCredit(alias).ok,false,'changing the bound payload cannot change physical identity');
  delete inventory[alias];
  delete inventory[key];
  assert.equal(HR.upgradeStone('hronal').ok,true);
  assert.equal(HR.stoneRadius('hronal'),13.5);
  assert.equal(HR.stoneRadius('kanthic'),0);
  assert.equal(HR.upgradeStone('hronal').ok,false);
  gear.delverCredit=3;
  context.CharacterMetaSave.update=()=>false;
  assert.equal(HR.upgradeStone('hronal').ok,false);
  assert.equal(HR.stoneRadius('hronal'),13.5);
  assert.equal(HR.delverCredit(),3);
  context.CharacterMetaSave.update=oldSave;
  assert.equal(HR.upgradeStone('hronal').ok,true);
  assert.equal(HR.stoneRadius('hronal'),18);
  assert.equal(HR.upgradeStone('kanthic').ok,true);
  assert.equal(HR.stoneRadius('kanthic'),13.5);
  gear.archivedTools={[res.toolKey]:true};
  inventory[boundKey]=1;
  assert.equal(HR.surrenderForCredit(boundKey).ok,false,'cannot redeem a stale bound copy of a currently owned relic');
  assert.equal(HR.surrenderForCredit(res.toolKey).ok,true);
  assert.equal(HR.surrenderForCredit(boundKey).ok,false,'bound and unbound copies share the same redemption identity');
  delete inventory[boundKey];
  assert.equal(gear.tools[res.toolKey],undefined);
  assert.equal(gear.weaponEnchantments[res.toolKey],undefined);
  assert.equal(HR.delverCredit(),1);
  const editedKey=HR.grantBoundRelic({shape:'longsword',uid:'delveredit1',origin:'Harlyao',enchantments:{base:['burning'],flourishes:{}}});
  const edited=HR.unbind(editedKey);
  assert.equal(edited.ok,true);
  assert.equal(HR.applyBase(edited.toolKey,1,'livingGust').ok,true);
  gear.archivedTools[edited.toolKey]=true;
  assert.equal(HR.surrenderForCredit(edited.toolKey).ok,false,'new player-enchantment disqualifies a looted relic');
  assert.equal(HR.clearSlot(edited.toolKey,'base',1).ok,true);
  assert.equal(HR.surrenderForCredit(edited.toolKey).ok,false,'stripping the new enchantment cannot reset provenance');
  gear=oldGear;
  delete context.DelversGuild;
}
console.log('enchantments / immundanity / enhanced resources / attunement / Harlyao relics checks passed');


// Companion grants/editors run the same authoritative mutation and save paths.
reset();
const enchanting = companionPanels.get('enchantment-editing'); // Registered by the real enchantment module.
assert.equal(enchanting.onAction('base', { key: 'sword', index: 0, value: 'burning' }).ok, true);
assert.equal(ES.stateFor('sword').base[0], 'burning');
assert.equal(enchanting.onAction('base', { key: 'sword', index: 5, value: 'burning' }).ok, false);
assert.equal(enchanting.onAction('base', { key: 'sword', index: 0, value: 'invalid' }).ok, false);
weapon = 'axe';
assert.equal(enchanting.onAction('base', { key: 'sword', index: 0, value: '' }).ok, false, 'stale weapon selectors cannot edit a previous weapon');
assert.equal(ES.stateFor('sword').base[0], 'burning');
const trinkets = companionPanels.get('trinket-grants'); // Registered by the real trinket module.
const choice = trinkets.render().actions[0].options.find(option => option.value); // Uses authored dropdown options rather than a copied definition.
assert.equal(trinkets.onAction('grant', { value: choice.value }).ok, true);
assert.equal(TS.ownedEntries().length, 0, 'developer grants also start in Pack');
assert.equal(trinketPack['trinket_' + choice.value], 1);
assert.equal(TS.registerFromPack(choice.value).ok, true);
assert.equal(TS.ownedEntries().length, 1);
assert.equal(trinkets.onAction('grant', { value: 'invalid' }).ok, false);
assert.equal(companionPanels.get('relic-grants').onAction('grant').ok, true);


// ── Fey illusions: real exertion responses, resource reservations,
// enhanced second strikes, seeded turns, save migration and neutral origin. ──
{
  reset();weapon='fey-testing-blade';
  const fey=context.FeyIllusions;
  assert(fey?.EFFECTS.feyDementedStamina&&fey?.EFFECTS.feyHypedPulse);
  assert.equal(fey.debugSnapshot().registered,false,'Fey defers HUD registration until shared owner is ready');
  let feyBuffProvider=null;
  context.EffectBuffBar={registerProvider(id,callback){assert.equal(id,'fey-illusions');feyBuffProvider=callback;return true;},refresh(){}};
  assert.equal(fey.ensureBuffProvider(),true);
  assert.equal(fey.ensureBuffProvider(),true,'HUD registration stays idempotent');
  assert.equal(typeof feyBuffProvider,'function');
  const feyIds=Object.keys(ES.DEFINITIONS).filter(id=>ES.DEFINITIONS[id].alignment==='Fey');
  same(feyIds.sort(),['feyDementedStamina','feyPanickedStamina','feyTurnabout','feyHypedPulse','feyEchoedPulse','feyPanicPulse'].sort());
  assert.equal(ES.getWeaponImmundanity('fey-testing-blade'),0);
  for(const id of ['feyDementedStamina','feyPanickedStamina'])assert.equal(ES.addBase('fey-testing-blade',id),true);
  assert.equal(ES.setFlourish('fey-testing-blade','tap1','feyPanicPulse'),true);
  assert.equal(ES.getWeaponImmundanity('fey-testing-blade'),0);
  const migrated=ES.cleanWeaponState({base:['feyPhantomWound','burning'],flourishes:{tap1:'feyMazeStep'}});
  same(migrated.base,['feyDementedStamina','burning'],'old Fey Base remaps on load');
  assert.equal(migrated.flourishes.tap1,'feyEchoedPulse','old Fey Flourish remaps on load');
  gear.weaponEnchantments['fey-mixed']=migrated;
  assert.equal(ES.getWeaponImmundanity('fey-mixed'),1,'ordinary Hronal still counts');
  assert.equal(fey.potency('fey-mixed'),1,'Fey ignores positive Immundanity');

  const victim=makeEntity({name:'Illusion-only target',health:75,footing:64,stamina:83,angle:0,facing:0});
  assert.equal(fey.apply('feyDementedStamina',victim,{weaponKey:'fey-testing-blade'}),true);
  assert.equal(fey.apply('feyPanickedStamina',victim,{weaponKey:'fey-testing-blade'}),true);
  assert.equal(RS.getAffliction(victim,'dementedStamina'),9);
  assert.equal(RS.getAffliction(victim,'panickedStamina'),9);
  assert.equal(victim.health,75,'an illusory sensation is not actual injury');
  assert.equal(victim.footing,64,'an illusory sensation does not instantly damage footing');
  randomQueue=[0.99]; // Chooses positive signed drift once per actual payment.
  RS.spendStamina(victim,10,'ordinary exertion',{durationS:.22});
  assert.equal(RS.getAffliction(victim,'panickedStamina'),9,'other stamina goes first');
  RS.advanceMovementClock(.11);
  assert(fey.movementRotationRad(victim)>0 && fey.movementRotationRad(victim)<80*Math.PI/180,'direction interpolates across action');
  RS.advanceMovementClock(.11);
  assert(Math.abs(fey.movementRotationRad(victim)-80*Math.PI/180)<.00001,'10 stamina causes exactly 80° of rotation');
  RS.spendStamina(victim,4,'ordinary exertion');
  assert.equal(RS.getAffliction(victim,'panickedStamina'),9,'ordinary exertion does not immediately spend panic reserve');
  victim.dodging=true;victim.dodgeT=.2;
  const payment=RS.spendStamina(victim,3,'roll dodge',{actionKind:'combatDodge'});
  assert.equal(payment.panicSpent,9,'dodge burns full panic reserve as a surcharge');
  assert.equal(RS.getAffliction(victim,'panickedStamina'),0,'no double spending of panic');
  fey.onDodgeStarted(victim);
  assert(Math.abs(victim.dodgeT-.83)<1e-6,'panic adds 35% roll duration per panic point');
  victim.isCompanion=true;victim.master=player; // Models a real player-side actor rather than assuming an unaffiliated enemy can friendly-fire the player's pets.
  const ally=makeEntity({name:'Roll-path companion',x:32,y:0,footing:100,isCompanion:true,master:player}); // Existing companion roster resolves panic collisions by swept path.
  const remoteAlly=makeEntity({name:'Remote-zone companion',areaId:'remote-zone',x:32,y:0,footing:100,isCompanion:true,master:player});
  companionObjects.push(ally, remoteAlly);
  victim.x=64;fey.onDodgeStep(victim,0,0,64,0);
  assert(ally.footing<100,'panic roll damages an intersected ally’s Footing');
  assert(knockbacks.some(k=>k.target===ally&&k.meta?.source==='fey-panicked-roll'),'panic roll uses the shared ally knockback seam');
  assert.equal(remoteAlly.footing,100,'preloaded remote companions cannot be struck by a local panic roll');
  const afterContact=ally.footing;
  fey.onDodgeStep(victim,64,0,0,0);
  assert.equal(ally.footing,afterContact,'the same movement action cannot hit an ally twice');
  assert(!fey.hasRuntime(makeEntity()),'ordinary actors have no additional movement tick');
  companionObjects.pop(); companionObjects.pop();
  const wallImpacts=[];
  context.KnockbackCollisionImpact={resolveStrength:(actor,desc,strength)=>{wallImpacts.push({actor,desc,strength});}};
  assert.equal(fey.onDodgeBlocked(victim),true,'blocked panic rolls resolve through knockback collision owner');
  assert.equal(fey.onDodgeBlocked(victim),false,'one blocked dodge gets only one wall impact');
  assert.equal(wallImpacts.length,1);
  assert(Math.abs(wallImpacts[0].strength-3.15)<1e-6,'wall impact strength is proportional to Panicked Stamina');
  victim.dodging=false;fey.endDodge(victim);
  randomQueue=[0];
  assert.equal(fey.apply('feyTurnabout',victim,{weaponKey:'fey-testing-blade'}),true);
  assert(Math.abs(Math.abs(victim.facing-victim.angle))<.000001,'turn proc does not overwrite authored facing');
  assert(fey.hasRuntime(victim), 'False Bearing retains a stacked movement distortion');
  const bearingActor=makeEntity();
  for(let hit=0;hit<8;hit++) assert(fey.apply('feyTurnabout',bearingActor,{weaponKey:'fey-testing-blade'}));
  assert.equal(RS.getTimedDebuff(bearingActor,'falseBearing').stacks,32);
  assert(Math.abs(Math.abs(fey.movementRotationRad(bearingActor))-Math.PI)<1e-9,'threshold triggers reversal');
  RS.advanceMovementClock(.7);
  for(let hit=0;hit<8;hit++) fey.apply('feyTurnabout',bearingActor,{weaponKey:'fey-testing-blade'});
  assert.equal(RS.getTimedDebuff(bearingActor,'falseBearing').stacks,40);
  assert(Math.abs(Math.abs(fey.movementRotationRad(bearingActor))-Math.PI/3)<1e-9,'rapid hits cannot refresh reversal');
  RS.advanceMovementClock(3);
  fey.apply('feyTurnabout',bearingActor,{weaponKey:'fey-testing-blade'});
  assert(Math.abs(Math.abs(fey.movementRotationRad(bearingActor))-Math.PI)<1e-9,'reversal can trigger after cooldown');
  const bearingNow = testNowMs; // Predict beyond the timed status window without expiring its actual current state.
  assert.equal(fey.movementRotationRad(bearingActor, RS.movementClockSeconds() + 8.01), 0, 'future integration samples honor expiry');
  assert.equal(RS.getTimedDebuff(bearingActor,'falseBearing').stacks,40,'future samples cannot delete current stacks');
  testNowMs += 8001;
  assert.equal(fey.movementRotationRad(bearingActor),0,'expired distortion is cleared');
  assert.equal(fey.hasRotationEnvelope(bearingActor),false,'expired distortion leaves no steering envelope');
  testNowMs = bearingNow;
  const combinedActor = makeEntity();
  RS.addAffliction(combinedActor,'dementedStamina',25);
  randomQueue=[.99];
  RS.spendStamina(combinedActor,10,'lunge',{durationS:.2});
  const baseline=RS.movementRotationRad(combinedActor);
  RS.advanceMovementClock(.1);
  const optsCombined={mode:'lunge',scalarApplied:true,rotationApplied:true,rotationBaseline:baseline,reference:100,dt:.1};
  const onlyTurn=RS.composeMovement(combinedActor,100,0,optsCombined);
  randomQueue=[.25];
  RS.addAffliction(combinedActor,'windblownStamina',20);
  const both=RS.composeMovement(combinedActor,100,0,optsCombined);
  const onlyWind=RS.composeMovement(combinedActor,100,0,{...optsCombined,rotationBaseline:RS.movementRotationRad(combinedActor)});
  assert(onlyTurn.rotated && both.rotated && both.wind,'one composed lunge contains both effects');
  assert(Math.abs(both.x-onlyTurn.x)<1e-6 && Math.abs(both.y-onlyTurn.y-80/3)<1e-6,'wind adds to rotated travel');
  assert(Math.hypot(both.x-onlyWind.x,both.y-onlyWind.y)>1,'combined travel differs from wind alone');
  const still=RS.composeMovement(combinedActor,100,0,optsCombined);
  assert.equal(still.x,both.x);assert.equal(still.y,both.y);
  const stopped=RS.composeMovement(combinedActor,0,0,{...optsCombined,reference:0});
  assert.equal(stopped.x,0);assert.equal(stopped.y,0);
  RS.advanceMovementClock(.1);
  assert(Math.abs(RS.movementRotationRad(combinedActor)-80*Math.PI/180)<1e-6,'clock alone completes the angular envelope');
  RS.removeAffliction(combinedActor,'dementedStamina',100);
  RS.advanceMovementClock(.2);
  assert(Math.abs(RS.movementRotationRad(combinedActor)-80*Math.PI/180*Math.exp(-1))<1e-6,'clear starts analytic decay');
  const fadeBefore=RS.movementRotationRad(combinedActor);
  assert.equal(fey.setActionDuration(combinedActor,.5),false,'finished turn must not be retimed by an unrelated attack');
  RS.advanceMovementClock(.1);
  assert(Math.abs(RS.movementRotationRad(combinedActor)-fadeBefore*Math.exp(-.5))<1e-6,'decay continues through unrelated action');
  RS.advanceMovementClock(10);
  assert.equal(RS.movementRotationRad(combinedActor),0,'expired steering becomes exactly zero');
  assert.equal(fey.hasRuntime(combinedActor),false,'expired steering has no pending update');
  const endpoints=[];
  for(const fps of [15,30,60,120]){
    const actor=makeEntity();
    RS.addAffliction(actor,'dementedStamina',25);
    randomQueue=[.99];
    RS.spendStamina(actor,10,'lunge',{durationS:.2});
    const rotationBaseline=RS.movementRotationRad(actor);
    randomQueue=[.25];
    RS.addAffliction(actor,'windblownStamina',20);
    let remaining=.2;
    while(remaining>1e-9){
      const dt=Math.min(remaining,1/fps);
      const step=100*((remaining/.2)**3-((remaining-dt)/.2)**3);
      const motion=RS.composeMovement(actor,step,0,{mode:'lunge',scalarApplied:true,rotationApplied:true,rotationBaseline,rotationIntervalS:dt,rotationEaseRemainingS:remaining,reference:step,dt});
      actor.x+=motion.x;actor.y+=motion.y;
      remaining-=dt;RS.advanceMovementClock(dt);
    }
    endpoints.push(actor);
  }
  for(const actor of endpoints) assert(Math.hypot(actor.x-endpoints[3].x,actor.y-endpoints[3].y)<.15,'one composed lunge stays consistent from 15–120 FPS');
  randomQueue=[.99];
  assert.equal(fey.apply('feyTurnabout',victim,{weaponKey:'fey-testing-blade'}),true,'False Bearing stacks deterministically regardless of random roll');
  const originalES=context.EnchantmentSystem;
  context.EnchantmentSystem={...originalES,getEnchantmentPowerMultiplier:()=>0};
  assert.equal(fey.apply('feyDementedStamina',victim,{weaponKey:'fey-testing-blade'}),false,'explicit 0% gate suppresses Fey');
  context.EnchantmentSystem=originalES;

  // Verify actual hit event uses the two on-hit afflictions and the new Panic Surge.
  const feyImpactTarget=makeEntity({name:'Fey combat-event target',health:77,footing:55});
  const feyImpact=CAE.prepare({attacker:player,abilityId:'swingCombo',comboStep:3,comboFinisher:true});
  CAE.hit(feyImpact,{target:feyImpactTarget,actualDamage:0});
  assert(RS.getAffliction(feyImpactTarget,'dementedStamina')>0,'Base applies Demented on real hits');
  assert.equal(RS.getAffliction(feyImpactTarget,'panickedStamina'),21,'Panic Surge adds its own panic on top of the Base buildup');
  assert.equal(feyImpactTarget.health,77,'Fey magical component cannot directly injure');
  assert.equal(feyImpactTarget.footing,55,'Fey magical component cannot directly remove footing');

  // Hyped is all-or-nothing while any other eligible Stamina is available.
  {
    const actor = makeEntity({ stamina: 60 });
    const tx = { actionKind: 'combatNpcMelee', abilityId: 'npcMelee' };
    RS.addEnhancedResource(actor, 'hypedStamina', 5);
    const underfunded = RS.spendStamina(actor, 8, 'melee', tx);
    assert.equal(underfunded.enhancedPaid, 0, 'partial Hyped is preserved');
    assert.equal(RS.getAffliction(actor, 'hypedStamina'), 5);
    assert.equal(actor.stamina, 52);
    assert.equal(context.FeyHypedAttacks.claimNpcMelee(actor), null);
    RS.addEnhancedResource(actor, 'hypedStamina', 3);
    const funded = RS.spendStamina(actor, 8, 'melee', tx);
    assert.equal(funded.enhancedPaid, 8);
    assert.equal(actor.stamina, 52);
    assert.equal(context.FeyHypedAttacks.claimNpcMelee(actor).used, 8);
    RS.addEnhancedResource(actor, 'hypedStamina', 5);
    actor.stamina = 0;
    const exhausted = RS.spendStamina(actor, 8, 'melee', tx);
    assert.equal(exhausted.enhancedPaid, 5, 'partial reserve is usable with no other Stamina');
    assert.equal(exhausted.excess, 3);
    assert.equal(context.FeyHypedAttacks.claimNpcMelee(actor).used, 5);
    const charging = makeEntity({ stamina: 80 });
    RS.addEnhancedResource(charging, 'hypedStamina', 5);
    const slice = RS.spendStamina(charging, 1, 'charging', { actionKind: 'offensiveHeldCharge', abilityId: 'chargedBreaker', hypedMinimumCost: 10 });
    assert.equal(slice.enhancedPaid, 0, 'one tiny charge slice cannot bypass full-cost threshold');
    assert.equal(RS.getAffliction(charging, 'hypedStamina'), 5);
    const rounded = makeEntity({ stamina: 50 });
    RS.addEnhancedResource(rounded, 'hypedStamina', 8);
    assert.equal(RS.spendStamina(rounded, 8.04, 'melee', tx).enhancedPaid, 8, 'threshold follows actual tenths-resolution cost');
    const deadTarget = makeEntity({health:0});
    const wielder = makeEntity();
    assert.equal(fey.apply('feyHypedPulse',deadTarget,{attacker:wielder,weaponKey:'fey-testing-blade',actualDamage:10}),true,'a qualifying lethal hit still grants Hyped to the living attacker');
    assert.equal(RS.getAffliction(wielder,'hypedStamina'),12);
    const chargeTurn = makeEntity({angle:0,facing:0});
    RS.addAffliction(chargeTurn,'dementedStamina',9);
    randomQueue=[.99,0];
    RS.spendStamina(chargeTurn,1,'charge',{actionKind:'offensiveHeldCharge',durationS:.1});
    RS.advanceMovementClock(.1);
    RS.spendStamina(chargeTurn,1,'charge',{actionKind:'offensiveHeldCharge',durationS:.1});
    RS.advanceMovementClock(.1);
    assert(Math.abs(fey.movementRotationRad(chargeTurn)-16*Math.PI/180)<1e-6,'held charge slices turn consistently, not alternating with random signs');
    fey.clearHeldCharge(chargeTurn);
    randomQueue=[];
  }

  // Hyped pays through central stamina owner, then arms one scaled echo impact.
  assert.equal(fey.apply('feyHypedPulse',player,{weaponKey:'fey-testing-blade',attacker:player}),true);
  const hypedPayment=RS.spendStamina(player,8,'combo attack',{actionKind:'combatCombo'});
  assert(hypedPayment.consumed.some(x=>x.id==='hypedStamina'&&x.rawConsumed===8));
  const echo=CAE.prepare({attacker:player,abilityId:'swingCombo',damage:25,rangePx:40,halfConeRad:1,knockbackPxS:100});
  assert.equal(echo.metadata.feyHypedUsed,8);
  const echoTarget=makeEntity({name:'Echo target',health:90,x:10});
  hostileObjects.push(echoTarget); // The staged second strike must find this target through the real hostile roster, not invent a hit off-roster.
  let secondary=null;
  const hypedStages=[]; // Actual first/second actions inspected without requiring a browser frame loop.
  const hypedVisuals=[]; // Captures both full authored pose durations for verifying the 2x speed rule.
  context.Combat.beginStagedAction=opts=>{
    const stage={...opts,totalS:(opts.windupS||0)+(opts.strikeS||0)+(opts.recoverS||0),cancelled:false};
    hypedStages.push(stage);
    return stage;
  };
  context.Combat.init=deps=>{context.Combat.deps=deps;};
  assert.equal(context.FeyHypedAttacks.installCombatBridge(),true);
  context.Combat.deps.triggerWeaponSwingVisual=(duration,options)=>hypedVisuals.push({duration,options});
  context.Combat.init(context.Combat.deps);
  context.Combat.meleeHit=(_actor,target)=>target===echoTarget; // The actual collider accepts only this single intersecting creature, not every hostile in the arena.
  context.Combat.deps.damageCreature=(target,damage,x,y,knockback,opts)=>{secondary={target,damage,knockback,opts};};
  context.Combat.deps.triggerWeaponSwingVisual(.30,{anim:'sweep',holdS:.1}); // Initial authored presentation belongs to the original strike.
  const firstStage=context.Combat.beginStagedAction({windupS:.2,strikeS:.1,recoverS:0});
  CAE.hit(echo,{target:echoTarget,actualDamage:0});
  firstStage.onComplete(firstStage);
  assert.equal(context.FeyHypedAttacks.isReplaying(player),true,'the first completed strike locks incoming weapon inputs until its Hyped follow-up finishes');
  assert.equal(hypedStages.length,2,'first attack schedules exactly one independent second staged attack');
  assert.equal(hypedVisuals.length,2,'Hyped attack replays the actual authored animation');
  assert(Math.abs(hypedVisuals[1].duration-.15)<1e-6,'second authored animation runs at exactly double speed');
  const newlyIntersected = makeEntity({name:'Echo-only target',health:90,x:10});
  const rejectedEcho = makeEntity({name:'Rejected echo target',health:90,x:10});
  hostileObjects.push(newlyIntersected, rejectedEcho);
  const echoMastery = [];
  context.CombatProgression = {applyContactBonuses(event, echoOnly) { echoMastery.push([event.target, event.metadata.feyHypedShare, echoOnly]); }};
  context.Combat.meleeHit = (_actor,target) => [echoTarget,newlyIntersected,rejectedEcho].includes(target);
  context.Combat.deps.damageCreature = (target,damage,x,y,knockback,opts) => {
    if (target === rejectedEcho) return false;
    secondary = {target,damage,knockback,opts};
  };
  hypedStages[1].onStrike(); // A second independently tested hit, not a copy of first on-hit damage.
  assert.deepEqual(echoMastery,[[newlyIntersected,.58,true]],'only a newly intersected accepted target gets independent echo mastery');
  hostileObjects.splice(hostileObjects.indexOf(newlyIntersected),1);
  hostileObjects.splice(hostileObjects.indexOf(rejectedEcho),1);
  context.Combat.meleeHit=(_actor,target)=>target===echoTarget;
  delete context.CombatProgression;
  assert(secondary,'Hyped paid attack strikes independently a second time');
  assert(Math.abs(secondary.damage-14.5)<1e-6,'8 Hyped stamina: each of the two strikes is half of 116% of 25');
  assert(Math.abs(echo.modifiers.damage-.58)<1e-6,'the first strike is scaled to the same share');
  assert(Math.abs(secondary.knockback-58)<1e-6,'knockback is split the same way');
  hypedStages[1].onComplete?.();
  assert.equal(context.FeyHypedAttacks.isReplaying(player),false,'the completed second strike releases its input lock');
  assert.equal(context.FeyHypedAttacks.debugSnapshot().replayCount,2,'each accepted second-strike contact is recorded once');
  assert.equal(CAE.prepare({attacker:player,abilityId:'swingCombo'}).metadata.feyHypedUsed,undefined,'echo credit spent once');

  const hypeReserved=RS.getAffliction(player,'hypedStamina');
  RS.spendStamina(player,2,'walking',{actionKind:'walking'});
  RS.spendStamina(player,2,'thrown spear',{actionKind:'offensiveHeldCharge',abilityId:'thrownWeapon'});
  assert.equal(RS.getAffliction(player,'hypedStamina'),hypeReserved,'Hyped stamina is not consumed by walking or the separate projectile/ammo pipeline');

  // The real player's hallucination rotates the camera and movement basis,
  // not their persistent facing angle or customized camera setting.
  RS.addAffliction(player,'dementedStamina',8);
  const playerAngleBefore=player.angle;
  randomQueue=[.99]; // Consistent random sign for one action in this harness.
  RS.spendStamina(player,4,'normal movement',{durationS:.2});
  RS.advanceMovementClock(.1);
  const yaw=fey.movementRotationRad(player);
  assert(Math.abs(Math.abs(yaw)-16*Math.PI/180)<.0001,'half action rotates the gameplay movement basis by half its 32° total');
  assert(Math.abs(fey.cameraYawDeg(player)+yaw*180/Math.PI)<.0001,'camera and movement use one additive yaw with correct camera azimuth sign');
  assert.equal(player.angle,playerAngleBefore,'Demented illusion cannot overwrite the player body facing/camera settings');
  RS.advanceMovementClock(.1);
  assert(Math.abs(Math.abs(fey.movementRotationRad(player))-32*Math.PI/180)<.0001,'full movement-camera interpolation ends at precisely 32°');
  const yawBeforeTimedSpend=fey.movementRotationRad(player);
  randomQueue=[.99]; // Deterministically choose one direction for this second, independently timed exertion.
  RS.spendStamina(player,2,'timed movement',{durationS:.22});
  assert.equal(fey.setActionDuration(player,.4),true,'actual authored action time replaces the 220ms fallback');
  RS.advanceMovementClock(.2);
  assert(Math.abs(Math.abs(fey.movementRotationRad(player)-yawBeforeTimedSpend)-8*Math.PI/180)<.0001,
    'halfway through a 400ms action, 2 spent stamina produce exactly 8° of the 16° turn');
  RS.advanceMovementClock(.2);
  const gameFeyHooks=fs.readFileSync('docs/game.js','utf8'); // Uses real closure-owned gameplay seam, not a duplicate mock camera.
  assert(gameFeyHooks.includes('window.FeyIllusions?.cameraYawDeg?.(player)'), 'real gameplay camera azimuth consumes Fey yaw');
  assert(gameFeyHooks.includes('window.ResourceSystem?.movementIntent?.(player, ix, iy)'), 'non-shoulder movement delegates yaw to the shared compositor');
  assert(gameFeyHooks.includes('window.FeyIllusions?.isPanickedRolling?.(player)'), 'ordinary dodge hot path skips Fey-only collision work');

  // A Hyped first swing that misses still makes its paid second swing, with its
  // own present-time hit test rather than requiring a first-hit target ledger.
  RS.addEnhancedResource(player,'hypedStamina',3);
  RS.spendStamina(player,3,'combo',{actionKind:'combatCombo',abilityId:'swingCombo'});
  const whiff=CAE.prepare({attacker:player,abilityId:'swingCombo',weaponKey:weapon,damage:10,rangePx:40,halfConeRad:1,knockbackPxS:50});
  context.Combat.deps.triggerWeaponSwingVisual(.2,{anim:'thrust'});
  const whiffStage=context.Combat.beginStagedAction({windupS:.1,strikeS:.1,recoverS:0});
  secondary=null;
  whiffStage.onComplete(whiffStage); // No CAE.hit from first swing, by construction.
  hypedStages.at(-1).onStrike(); // Target is now in range and can be struck by the second attack.
  assert(secondary&&secondary.damage>0,'an independently aimed second swing can hit when the first swing missed');
  hypedStages.at(-1).onComplete?.();

  // Actual ability consumers query the committed Hyped credit before calculating
  // windup/strike durations. Once the first is already 2x, the echo must be the
  // SAME duration, not another 2x on top (which would be 4x normal).
  RS.addEnhancedResource(player,'hypedStamina',4);
  RS.spendStamina(player,4,'combo',{actionKind:'combatCombo',abilityId:'swingCombo'});
  assert.equal(context.FeyHypedAttacks.speedMultiplierForNextAction(player,'swingCombo'),2,'a funded first attack has twice the ordinary speed');
  const accelerated=CAE.prepare({attacker:player,abilityId:'swingCombo',weaponKey:weapon,damage:15,rangePx:40,halfConeRad:1,knockbackPxS:50});
  assert.equal(accelerated.metadata.feyHypedUsed,4);
  context.Combat.deps.triggerWeaponSwingVisual(.15,{anim:'sweep'});
  const acceleratedStage=context.Combat.beginStagedAction({windupS:.1,strikeS:.05,recoverS:0});
  CAE.hit(accelerated,{target:echoTarget,actualDamage:0,metadata:{feyPrimaryDamage:40,feyPrimaryKnockback:200}}); // Deliberately differs from context's weaker base 15/50.
  acceleratedStage.onComplete(acceleratedStage);
  const equallyFastEcho=hypedStages.at(-1);
  assert(Math.abs(equallyFastEcho.windupS-.1)<1e-6,'accelerated echo retains the first strike phase');
  assert(Math.abs(equallyFastEcho.totalS-.15)<1e-6,'second staged swing is also 2x normal speed, not an accidental 4x');
  assert(Math.abs(hypedVisuals.at(-1).duration-.15)<1e-6,'second authored visual retains the accelerated first duration');
  secondary=null;
  equallyFastEcho.onStrike();
  assert(Math.abs(secondary?.damage-40)<1e-6,'the second strike matches what the first dealt (40), not the weaker 15 base damage');
  assert(Math.abs(secondary?.knockback-200)<1e-6,'and the same knockback');
  equallyFastEcho.onComplete?.();
  for(const file of ['combat-combo.js','combat-quickattacks.js','combat-flurry.js','combat-charged-breaker.js']) {
    const source=fs.readFileSync('docs/js/combat/'+file,'utf8'); // Tests each actual ability's stage-tempo integration, not only a mocked combat facade.
    assert(source.includes('hypedAttackTempo') && source.includes('speedMultiplierForNextAction'),file+' must accelerate its initial paid swing');
    assert(source.includes('setActionDuration') || source.includes('durationS, hypedMinimumCost },'),file+' must ease Demented rotation over the real action length');
  }

  RS.addEnhancedResource(player,'hypedStamina',2);
  RS.spendStamina(player,2,'combo',{actionKind:'combatCombo',abilityId:'swingCombo'});
  CAE.prepare({attacker:player,abilityId:'swingCombo',weaponKey:weapon,damage:10,rangePx:40,halfConeRad:1});
  const countBeforeCancel=hypedStages.length;
  const interrupted=context.Combat.beginStagedAction({windupS:.3,strikeS:.1,recoverS:0});
  interrupted.onCancel(interrupted);
  assert.equal(hypedStages.length,countBeforeCancel+1,'cancelled primary cannot create an extra Hyped attack');
  assert.equal(context.FeyHypedAttacks.debugSnapshot().activeHypedAttacks,0,'cancelled actions release their strong target references');
  // NPC Hyped: eligible resource payments must fund exactly two real staged
  // attacks from that NPC, never the player's unrelated staged-action bridge.
  const npc=makeEntity({name:'Hyped NPC',isBandit:true,health:100,stamina:100,areaId:'arena'});
  const npcTarget=makeEntity({name:'NPC opponent',health:100,x:18,areaId:'arena'});
  const nHype=context.FeyHypedAttacks;
  RS.addEnhancedResource(npc,'hypedStamina',8);
  const npcBefore=RS.getAffliction(npc,'hypedStamina');
  RS.spendStamina(npc,4,'patrol',{actionKind:'walking'});
  assert.equal(RS.getAffliction(npc,'hypedStamina'),npcBefore,'NPC walking leaves Hyped enhanced resource untouched');
  RS.spendStamina(npc,8,'NPC melee',{actionKind:'combatNpcMelee',abilityId:'npcMelee'});
  const npcPayment=nHype.claimNpcMelee(npc);
  assert.equal(npcPayment?.used,8,'NPC melee gets a separately paid Hyped transaction');
  assert.equal(npcPayment?.tempo,2,'NPC attack runs at precisely twice normal speed');
  assert.equal(nHype.claimNpcMelee(npc),null,'one NPC payment cannot be claimed twice');
  assert.equal(nHype.claimNpcMelee(player),null,'player pending credits cannot be stolen by NPC attack stages');
  const npcResults=[]; // First and second actual committed payloads share the NPC's normal damage authority.
  let npcCanHit=true, npcComplete=0, npcStrikeCount=0, npcEchoStarts=0, npcEchoMovementRatio=0; // Confirms the original NPC movement owner stages one scaled second lunge.
  const npcStagesBefore=hypedStages.length;
  const npcOptions={
    windupS:.2,strikeS:.1,recoverS:0,
    data:{isBandit:true,attacker:npc,voiceAbilityId:'opportunistJab'},
    feyHypedNpcTarget:npcTarget, // NPC stage must reject a target that changed map before the second contact.
    onFeyHypedNpcEchoStart(ratio){npcEchoStarts++;npcEchoMovementRatio=ratio;}, // Actual bandit owner uses the same callback to launch its second independently swept lunge.
    onStrike(){
      npcStrikeCount++;
      if (!npcCanHit) return; // An original miss cannot skip the paid, independently checked second attack.
      const second=nHype.npcDamagePayload(npc,npcTarget,40,200,{tag:'sharp',afflictionBonuses:{bleedingHealth:2},footingDamageMultiplier:1.4});
      npcResults.push(second || {damage:40,knockback:200,opts:{tag:'sharp',afflictionBonuses:{bleedingHealth:2}}});
    },
    onComplete(){npcComplete++;},
    onCancel(){npcComplete=-1;},
  };
  const npcFirst=nHype.beginNpcMelee(npc,npcOptions,npcPayment);
  npc._banditAction=npcFirst;
  assert(Math.abs(npcFirst.windupS-.1)<.00001&&Math.abs(npcFirst.strikeS-.05)<.00001,
    'NPC original attack windup and strike are both accelerated, not just its animation');
  npcFirst.onStrike(npcFirst);
  npcFirst.onComplete(npcFirst);
  assert.equal(npcComplete,0,'NPC combo cooldown/retreat cannot run between paired attacks');
  assert.equal(npcEchoStarts,1,'the second NPC strike starts one fresh lunge before its actual staged attack');
  assert(Math.abs(npcEchoMovementRatio-.16)<.000001,'the second NPC lunge scales distance by 2% per committed Hyped point');
  assert.equal(hypedStages.length,npcStagesBefore+2,'NPC attack creates exactly two authoritatively staged actions');
  const npcSecond=npc._banditAction;
  assert(Math.abs(npcSecond.windupS-.1)<.00001&&Math.abs(npcSecond.strikeS-.05)<.00001,'NPC second attack also runs at 2x');
  npcSecond.onStrike(npcSecond);
  npcSecond.onComplete(npcSecond);
  assert.equal(npcStrikeCount,2,'same authored NPC attack executes two independent actual strikes');
  assert.equal(npcComplete,1,'NPC authored completion runs once, after both strikes');
  assert(Math.abs(npcResults[0].damage-23.2)<.00001,'each NPC strike is half of 116% of the 40 damage');
  assert(Math.abs(npcResults[1].damage-23.2)<.00001,'the second NPC strike matches the first');
  assert(Math.abs(npcResults[1].knockback-116)<.00001,'knockback is split the same way');
  assert(Math.abs(npcResults[1].opts.afflictionBonuses.bleedingHealth-1.16)<.00001,'NPC second status magnitude copies committed original');
  assert.equal(npcResults[1].opts.footingDamageMultiplier,1.4,'Footing effect does not get incorrectly multiplied by the ratio twice');
  assert.equal(npc._feyHypedNpcSequence,undefined,'completed NPC attacks release all target snapshots and stage state');

  // A missed first NPC swing can still hit on the second actual hit test.
  RS.addEnhancedResource(npc,'hypedStamina',5);
  RS.spendStamina(npc,5,'NPC melee',{actionKind:'combatNpcMelee',abilityId:'npcMelee'});
  const npcNext=nHype.claimNpcMelee(npc);
  npcResults.length=0;npcStrikeCount=0;npcComplete=0;npcCanHit=false;
  const whiffNpc=nHype.beginNpcMelee(npc,npcOptions,npcNext);
  npc._banditAction=whiffNpc;
  whiffNpc.onStrike(whiffNpc);
  npcCanHit=true;
  whiffNpc.onComplete(whiffNpc);
  const catchNpc=npc._banditAction;
  catchNpc.onStrike(catchNpc);
  catchNpc.onComplete(catchNpc);
  assert.equal(npcResults.length,1,'second NPC strike can catch a target that dodged the original');
  assert(Math.abs(npcResults[0].damage-22)<.00001,'a missed first strike loses its half; the second still lands its own');

  // A target changed to another map after a valid first strike is never
  // damaged by the still-scheduled independent second collision check.
  RS.addEnhancedResource(npc,'hypedStamina',2);
  RS.spendStamina(npc,2,'NPC melee',{actionKind:'combatNpcMelee',abilityId:'npcMelee'});
  npcResults.length=0;npcStrikeCount=0;npcComplete=0;npcCanHit=true;
  const leftAreaNpc=nHype.beginNpcMelee(npc,npcOptions,nHype.claimNpcMelee(npc));
  npc._banditAction=leftAreaNpc;
  leftAreaNpc.onStrike(leftAreaNpc);
  leftAreaNpc.onComplete(leftAreaNpc);
  npcTarget.areaId='different-area';
  npc._banditAction.onStrike();
  npc._banditAction.onComplete();
  assert.equal(npcStrikeCount,1,'the second NPC strike cannot run on a target removed to another area');
  assert.equal(npcResults.length,1,'cross-area Hyped does not create ghost hits');
  npcTarget.areaId='arena'; // Restore shared fixture for subsequent cancel and ordinary combat tests.

  // NPC staggers/death cancel the pending echo without leaking stale status.
  RS.addEnhancedResource(npc,'hypedStamina',3);
  RS.spendStamina(npc,3,'NPC melee',{actionKind:'combatNpcMelee',abilityId:'npcMelee'});
  const interruptedNpc=nHype.beginNpcMelee(npc,npcOptions,nHype.claimNpcMelee(npc));
  const beforeNpcCancel=hypedStages.length;
  interruptedNpc.onCancel(interruptedNpc);
  assert.equal(hypedStages.length,beforeNpcCancel,'cancelled NPC action schedules no extra strike');
  assert.equal(npcEchoStarts,3,'a cancelled NPC attack never starts another lunge'); // Three completed NPC pairs (including map-change whiff) each requested one echo-lunge.
  assert.equal(npc._feyHypedNpcSequence,undefined,'NPC cancellation cleans paid state');
  assert.equal(nHype.npcDamagePayload(npc,npcTarget,5,10),null,'ordinary later hits get no stale Hyped multiplier');
  assert.equal(nHype.debugSnapshot().npcReplayCount>=2,true,'mobile diagnostics count independently tested NPC second contacts');

  // Validate actual gameplay and offscreen-duel call sites instead of a mock-only executor.
  const banditHypeSource=fs.readFileSync('docs/js/combat/combat-bandit.js','utf8');
  const stagedDuelHypeSource=fs.readFileSync('docs/js/combat/npc-duel-staging.js','utf8');
  const resourceHypeSource=fs.readFileSync('docs/js/combat/resource-system.js','utf8');
  for(const ability of ['fireBanditComboStep','fireBanditQuickAttack','fireBanditFlurry','fireBanditChargedBreaker']){
    const start=banditHypeSource.indexOf('  function '+ability+'(');
    const next=banditHypeSource.indexOf('\n  function ',start+1);
    assert(start>=0&&/beginBanditMeleeStage\(c,\s*\{/.test(banditHypeSource.slice(start,next)),
      'real NPC '+ability+' uses the shared Hyped executor');
  }
  assert(banditHypeSource.includes('npcDamagePayload?.(c, target, amount, knockbackPxS, opts)'),
    'real NPC damage-to-player and damage-to-NPC owner applies the scaled second payload');
  assert(banditHypeSource.includes('feyHypedNpcMotion: pairedMotion') && banditHypeSource.includes('beginBanditLunge(c, distance, travelS, hitTest, target)'),
    'the second NPC lunge is swept by the original NPC movement owner and scaled by the committed Hyped ratio');
  assert(stagedDuelHypeSource.includes('claimNpcMelee?.(c)'),
    'fully offscreen NPC battles cannot silently discard paid Hyped');
  assert(resourceHypeSource.includes('combatNpcMelee'),'NPC Hyped must remain action-eligible in enhanced-resource definitions');

  // Execute the actual shipped BanditCombat combo with paid Hyped; this
  // catches wiring errors between the shared staged executor, NPC strike
  // handler, lunge owner, actor-specific damage and combo-chain bookkeeping.
  {
    const npcCode=fs.readFileSync('docs/js/combat/combat-bandit.js','utf8');
    const npcSlice=(start,end)=>{
      const a=npcCode.indexOf(start),b=npcCode.indexOf(end,a);
      assert(a>=0&&b>a,'BanditCombat NPC seam found: '+start);
      return npcCode.slice(a,b);
    };
    const npcBanditSource=npcSlice('  function beginBanditMeleeStage(','  function resolvedBanditCombatTarget(')
      +npcSlice('  function damageBanditCombatTarget(','  // Mirrors combat-quickattacks.js')
      +npcSlice('  function namedMasteryScale(','  function fireBanditQuickAttack(');
    const liveStages=hypedStages; // Existing Combat.beginStagedAction test bridge records the real NPC stage options too.
    const liveLunges=[],liveNpcHits=[]; // Compare original and second real damage/lunge dispatch without reimplementing the bandit attack.
    const savedComboData=context.Combat.comboData,savedComboPose=context.Combat.comboStepPose;
    const savedAimSolution=context.Combat.meleeAimSolution,savedMeleeHit=context.Combat.meleeHit,savedAudio=context.AudioSystem;
    const npcDef={attackDamage:20,attackRangePx:45,attackCooldownS:1,attackTag:'blunt',
      attackStaminaCost:8,weaponShapeStats:{speed:1,power:1,range:1,efficiency:1}};
    const npcCombatant=makeEntity({name:'Stage integration NPC',isBandit:true,areaId:'arena',x:0,y:0,
      _banditComboIndex:0,def:npcDef});
    const npcOpponent=makeEntity({name:'Stage integration target',areaId:'arena',x:30,y:0});
    const stageNpcDeps={TILE:64,HOSTILE_BITE_KNOCKBACK_PX_S:200,
      damagePlayer:(damage,x,y,knockback)=>{liveNpcHits.push({damage,knockback});return damage;},
      damageCreature:()=>{throw Error('NPC attacking player must use the real player damage path');}};
    const npcCombatScope={
      window:context,performance:context.performance,Math,deps:stageNpcDeps,
      beginBanditLunge(c,durationPx,durationS,hitTest,target){
        c._banditLunging=true;c._banditLungeDistancePx=durationPx;c._banditLungeDur=durationS;
        c._banditLungeT=durationS;c._banditLungeHitTest=hitTest;
        liveLunges.push({distance:durationPx,duration:durationS});
      },
      cancelBanditLunge(c){c._banditLunging=false;},
      finishBanditAction(c){c._banditAction=null;},
      releaseBanditAttackTurn(){}, // Real coordinator tested separately; this extracted Fey-damage fixture supplies its lifecycle dependency.
      banditAttackBaseline:def=>({damage:def.attackDamage,rangePx:def.attackRangePx,knockbackPxS:200}),
      spawnBanditTrailArc(){},banditRetreatDurationS:()=>.2,
      BANDIT_COMBO_CHAIN_GAP_S:.1,BANDIT_LUNGE_HALT_MARGIN:.68,
    };
    try {
      context.Combat.comboData={NPC_COST_MUL:0.5,swingCombo:[
        {name:'First swing',damageMul:2,rangeMul:2,halfConeDeg:55,knockbackMul:1,windupS:.2,strikeS:.1,lungeMul:1,anim:'thrust',dirSign:1},
        {name:'Second swing',damageMul:1,rangeMul:1,halfConeDeg:45,knockbackMul:1,windupS:.2,strikeS:.1,lungeMul:1,anim:'thrust',dirSign:1},
      ]};
      context.Combat.comboStepPose=()=>({});
      context.Combat.meleeAimSolution=()=>({pitch:0});
      context.Combat.meleeHit=()=>true;
      context.AudioSystem={playWeaponHitSfx(){}};
      vm.createContext(npcCombatScope);
      vm.runInContext(npcBanditSource,npcCombatScope,{filename:'combat-bandit.js#hyped-npc-integration'});
      RS.addEnhancedResource(npcCombatant,'hypedStamina',8);
      const firstIndex=liveStages.length;
      assert.equal(npcCombatScope.fireBanditComboStep(npcCombatant,npcDef,{tap1:'swingCombo'},npcOpponent),true);
      const firstStage=liveStages[firstIndex];
      assert(firstStage&&Math.abs(firstStage.totalS-.15)<.00001,'real NPC combo first stage is sped up 2x');
      firstStage.onStrike(firstStage);firstStage.onComplete(firstStage);
      const secondStage=liveStages[firstIndex+1];
      assert(secondStage&&Math.abs(secondStage.totalS-.15)<.00001,'real NPC combo echo stage is sped up 2x');
      secondStage.t=secondStage.approach.atS; secondStage.approach.tick(secondStage); // Advance the shared late-burst scheduler before resolving the mocked strike.
      secondStage.onStrike(secondStage);secondStage.onComplete(secondStage);
      assert.equal(liveNpcHits.length,2,'real NPC melee damage authority dispatches exactly two independently tested strikes');
      assert(Math.abs(liveNpcHits[0].damage-21.6)<.00001,'each strike is half of 108% of 40 (4 of 8 Hyped spent after combo cost reduction)');
      assert(Math.abs(liveNpcHits[1].damage-21.6)<.00001,'the second real NPC hit matches the first');
      assert(Math.abs(liveNpcHits[1].knockback/liveNpcHits[0].knockback-1)<.00001);
      assert.equal(liveLunges.length,2,'the second real NPC combo stage launches its own swept lunge');
      assert(Math.abs(liveLunges[1].distance/liveLunges[0].distance-.08)<.00001);
      assert.equal(npcCombatant._banditComboLandCount,1,'two Hyped hits count as one combo step for NPC chain timing');
      assert.equal(npcCombatant._banditAction,null,'completed NPC echo clears the combat owner');
    } finally {
      context.Combat.comboData=savedComboData;context.Combat.comboStepPose=savedComboPose;
      context.Combat.meleeAimSolution=savedAimSolution;context.Combat.meleeHit=savedMeleeHit;
      context.AudioSystem=savedAudio;
    }
  }

  hostileObjects.pop(); // Restore the original combat roster before unrelated relic/quest assertions.

  // A Fey Flourish bound to a defensive slot cannot report a fake effect.
  ES.setFlourish('fey-testing-blade','hold2','feyPanicPulse');
  const feyDefensiveScope=fs.readFileSync('docs/js/combat/combat-enchantments.js','utf8');
  assert(feyDefensiveScope.includes("def.alignment === 'Fey'"),'defensive Fey handlers explicitly fail closed');

  // The loaded Harlyao bound relic authority supports both origins, and
  // neither the ordinary boss chest nor Boney's Fey roll can borrow the other's shapes.
  const feyShapes=new Set(['dagger','daggersword','fishingspear','hatchet']);
  const ruinShapes=new Set(['longsword','warhammer','broadsword']);
  for(let n=0;n<50;n++) {
    const relic=HR.makeFeyRelic();
    assert(feyShapes.has(relic.shape));
    const ids=[...relic.enchantments.base,...Object.values(relic.enchantments.flourishes)];
    assert(ids.length>=1,'Fey loot cannot be empty');
    assert(ids.every(id=>ES.DEFINITIONS[id].alignment==='Fey'),'Boney loot cannot learn non-Fey ruin enchantments');
    const key=HR.encodeBoundKey(relic);
    assert(key.startsWith('feyBound_'));
    const decoded=HR.decodeBoundKey(key);
    assert.equal(decoded.shape,relic.shape);
    assert.equal(decoded.origin,'Fey');
    assert(ruinShapes.has(HR.makeRelic().shape),'Harlyao boss relic shapes stay separate');
    assert(HR.rollEnchantments().base.every(id=>ES.DEFINITIONS[id].alignment!=='Fey'));
  }
  assert.equal(HR.decodeBoundKey('feyBound_longsword_abcd_BfeyPhantomWound_F'),null,'Fey key cannot impersonate Harlyao sword');
  assert.equal(HR.decodeBoundKey('feyBound_dagger_abcd_Bburning_F'),null,'Fey key cannot smuggle another origin');
}
console.log('Fey Immundanity, real Stamina illusions, proc, scaled echo, migrations and bound relics passed');

 
// Planar lore: real event bus and resource transactions, no mastery statuses.
{
  reset();
  const key = 'realm-test-blade'; // Private weapon and fresh NPC actors isolate resource arithmetic.
  const attacker = makeEntity({ name: 'Realm wielder' });
  const target = makeEntity({ name: 'Realm target' });
  const hit = (patch = {}) => CAE.hit(null, {
    attacker, target, weaponKey: key, slotId: 'tap1', attackCategory: 'combo',
    comboFinisher: true, actualDamage: 4, ...patch,
  });
  const equip = (base = [], flourishes = {}) => ES.load({ [key]: { base, flourishes } });
  const close = (value, expected) => assert(Math.abs(value - expected) < 0.0001, `${value} != ${expected}`);
  const amount = (actor, id) => RS.getAffliction(actor, id);
  const clear = (actor, id) => RS.removeAffliction(actor, id, 1000);
  // Fury triggers only on attacks, and a hostile wielding Fury cannot
  // accidentally buff the player's unassigned companions.
  const pet = makeEntity({ name: 'Player pet', isCompanion: true });
  const enemyAlly = makeEntity({ name: 'Hostile ally', master: attacker });
  const roster = context.Combat.deps.companionObjects;
  roster.push(pet, enemyAlly);
  try {
    equip([], { tap1: 'fury' });
    hit({ comboFinisher: false });
    close(amount(attacker, 'furiousStamina'), 0);
    hit();
    assert(amount(attacker, 'furiousStamina') > 0);
    close(amount(enemyAlly, 'furiousStamina'), amount(attacker, 'furiousStamina'));
    close(amount(pet, 'furiousStamina'), 0);
    clear(attacker, 'furiousStamina');
    equip([], { tap2: 'fury' });
    hit({ slotId: 'tap2', attackCategory: 'quickAttack', quickBonusEffectProc: false });
    close(amount(attacker, 'furiousStamina'), 0);
    hit({ slotId: 'tap2', attackCategory: 'quickAttack', quickBonusEffectProc: true });
    assert(amount(attacker, 'furiousStamina') > 0);
    clear(attacker, 'furiousStamina');
  } finally { roster.splice(roster.indexOf(pet), 2); }
  const newBases = [
    ['stormwake', 'Tothal', 'windblownStamina', 6.6],
    ['stonebind', 'Hronal', 'leadboundStamina', 5.5],
    ['soulweight', 'Kanthic', 'soulweightedHealth', 6.6],
  ]; // One equipped planar enchantment gives +10% Immundanity.
  for (const [id, alignment, status, expected] of newBases) {
    equip([id]);
    assert.equal(ES.DEFINITIONS[id].alignment, alignment);
    assert.equal(ES.DEFINITIONS[id].type, 'Base');
    assert(RS.AFFLICTIONS[status]);
    CAE.prepare({ attacker, target, weaponKey: key });
    assert.equal(amount(target, status), 0, 'preparation alone never inflicts a Base');
    hit({ comboFinisher: false });
    close(amount(target, status), expected);
    assert.equal(RS.getTimedDebuffs(target).length, 0, 'realm effects never reuse mastery debuffs');
    const dead = makeEntity({ health: 0 });
    hit({ target: dead });
    assert.equal(amount(dead, status), 0, 'no buildup on corpses');
    for (let i = 0; i < 30; i++) hit();
    close(amount(target, status), 100); // Canonical maximum-resource cap.
    clear(target, status);
  }
  equip(['stormwake', 'stonebind']);
  assert.equal(ES.getWeaponImmundanity(key), 0);
  hit();
  close(amount(target, 'windblownStamina'), 6);
  close(amount(target, 'leadboundStamina'), 5);
  clear(target, 'windblownStamina');
  clear(target, 'leadboundStamina');
  equip(['soulweight', 'ancestralSight']);
  assert.equal(ES.getWeaponImmundanity(key), 0);
  hit();
  close(amount(target, 'soulweightedHealth'), 6);
  close(amount(attacker, 'weightlessStamina'), 5);
  clear(target, 'soulweightedHealth');
  clear(attacker, 'weightlessStamina');

  // Windblown: rotate direction on every application, preserve world-space drift,
  // charge only assisted voluntary travel, and use the same scalar modifiers.
  const originalRandom = context.GameRandom.random;
  const oldFey = context.FeyIllusions;
  try {
    context.GameRandom.random = () => 0; // Eastward wind.
    RS.addAffliction(target, 'windblownStamina', 100);
    const opts = { mode: 'walk', reference: 100, dt: 1 };
    const east = RS.composeMovement(target, 100, 0, opts);
    const visualWind = {}; // Render samples use precisely the canonical movement vector and amount.
    assert(RS.sampleWindblown(target, visualWind));
    close(visualWind.x, east.windX); close(visualWind.y, east.windY); close(visualWind.amount, 100);
    context.GameRandom.random = () => { throw new Error('drawing must not consume gameplay RNG'); };
    assert(RS.sampleWindblown(target, visualWind));
    context.GameRandom.random = () => 0;
    let windRolls=0;
    context.GameRandom.random=()=>{windRolls++;return .5;};
    const direct = makeEntity({afflictions:{windblownStamina:50}}); // A hydrated actor starts with an existing stack.
    assert(RS.sampleWindblown(direct,visualWind)); close(visualWind.x,-1); close(visualWind.amount,50);
    assert.equal(windRolls,1,'restored initial stack chooses one canonical direction');
    RS.removeAffliction(direct,'windblownStamina',25);
    assert.equal(windRolls,1,'recovery preserves the original direction');
    assert(RS.sampleWindblown(direct,visualWind)); close(visualWind.amount,25);
    RS.addAffliction(direct,'windblownStamina',1);
    assert.equal(windRolls,2,'reapplication chooses exactly one direction');
    RS.initEntity(direct);
    assert(RS.sampleWindblown(direct,visualWind),'restored stacks are ready before movement');
    assert.equal(windRolls,3);
    context.GameRandom.random = () => 0;
    close(east.x, 700/3); close(east.y, 0); close(east.footingCost, 40);
    close(east.windStrength, 400/3); // Drift rebalance leaves Footing and presentation unchanged.
    const west = RS.composeMovement(target, -100, 0, opts);
    close(west.x, 100/3); close(west.footingCost, 0);
    for (const [amount, groundExpected, airExpected] of [[0,-100,-100],[25,-200/3,-50],[50,-100/3,0],[75,0,50],[100,100/3,100]]) {
      const walker = makeEntity(); // Isolate each severity against an eastward gust.
      if (amount) RS.addAffliction(walker, 'windblownStamina', amount);
      const opposing = RS.composeMovement(walker, -100, 0, {...opts, airborne:false});
      const airborne = RS.composeMovement(walker, -100, 0, {...opts, airborne:true});
      close(opposing.x, groundExpected); close(opposing.y, 0); close(opposing.footingCost, 0);
      close(airborne.x, airExpected); close(airborne.y, 0); close(airborne.footingCost, 0);
      if (amount === 50) assert.equal(airborne.x, 0, '50 Windblown points cancel opposing airborne movement exactly');
      if (amount === 75) assert.equal(opposing.x, 0, '75 Windblown points cancel opposing ground movement exactly');
    }
    const north = RS.composeMovement(target, 0, 100, opts);
    close(north.x, 400/3); close(north.y, 100); close(north.footingCost, 0);
    const idle = RS.composeMovement(target, 0, 0, opts);
    close(idle.x, 400/3); close(idle.footingCost, 0);
    const airOpts = { ...opts, airborne: true }; // One tuning value governs every native airborne caller.
    const airEast = RS.composeMovement(target, 100, 0, airOpts);
    close(airEast.x, 300); close(airEast.footingCost, 60);
    const airWest = RS.composeMovement(target, -100, 0, airOpts);
    close(airWest.x, 100); close(airWest.footingCost, 0);
    const airIdle = RS.composeMovement(target, 0, 0, airOpts);
    close(airIdle.x, 200); close(airIdle.footingCost, 0);
    target._freeJump = { phase: 'air' };
    close(RS.composeMovement(target, 100, 0, opts).x, 300);
    target._freeJump.phase = 'supported';
    close(RS.composeMovement(target, 100, 0, opts).x, 700/3);
    delete target._freeJump;
    target.lunging = true; target.lungeHopUnits = .5;
    close(RS.composeMovement(target, 100, 0, { ...opts, mode: 'lunge' }).x, 300);
    delete target.lunging; delete target.lungeHopUnits;
    const carrier = makeEntity();
    RS.addAffliction(carrier, 'windblownStamina', 100);
    const airPair = RS.composeMountedMovement(target, carrier, 100, 0, airOpts);
    close(airPair.x, 500);
    close(airPair.riderMotion.footingCost, 60); close(airPair.carrierMotion.footingCost, 60);
    target.footing = 100;
    RS.beginMovementFrame(target);
    assert(!RS.windMovementHandled(target));
    RS.commitMovement(target, idle, 1);
    assert(RS.windMovementHandled(target));
    close(target.footing, 100);
    RS.commitMovement(target, east, 0); // Blocked collision does not spend Footing.
    close(target.footing, 100);
    RS.commitMovement(target, east, .5); // Only actual movement costs Footing.
    close(target.footing, 80);
    for (let i = 0; i < 10; i++) {
      RS.commitMovement(target, RS.composeMovement(target, 1, 0, { reference: 1, dt: .01 }), 1);
    }
    close(target.footing, 76); // Fractional costs are accumulated, not rounded up per frame.
    context.GameRandom.random = () => .25; // Northward wind, even at maximum stack.
    RS.addAffliction(target, 'windblownStamina', 1);
    const changed = RS.composeMovement(target, 100, 0, opts);
    close(changed.x, 100); close(changed.y, 400/3);
    assert(RS.sampleWindblown(target, visualWind));
    close(visualWind.x, changed.windX); close(visualWind.y, changed.windY);
    RS.removeAffliction(carrier, 'windblownStamina', 50);
    assert(RS.sampleWindblown(carrier, visualWind)); close(visualWind.amount, 50);
    RS.removeAffliction(carrier, 'windblownStamina', 100);
    assert.equal(RS.sampleWindblown(carrier, visualWind), false, 'cleansed actor has no visual wind');
    context.FeyIllusions = { movementRotationRad: () => Math.PI / 2 };
    const combined = RS.composeMovement(target, 100, 0, opts);
    close(combined.x, 0); close(combined.y, 700/3); close(combined.footingCost, 40);
    const alreadyRotated = RS.composeMovement(target, 0, 100, { ...opts, rotationApplied: true });
    close(alreadyRotated.x, combined.x); close(alreadyRotated.y, combined.y);
    const dodge = RS.composeMovement(target, 0, -100, { ...opts, mode: 'dodge', rotationApplied: true });
    close(dodge.y, 100/3); close(dodge.footingCost, 0);
    const lunge = RS.composeMovement(target, 0, 100, { ...opts, mode: 'lunge', rotationApplied: true });
    close(lunge.y, 700/3); close(lunge.footingCost, 40);
    RS.addAffliction(target, 'weightlessStamina', 25);
    RS.addAffliction(target, 'leadboundStamina', 50);
    RS.applyTimedDebuff(target, 'heavy', 12, { stacks: 8, power: 2 });
    const speed = 100 * 1.5 * .625 * .85;
    const all = RS.composeMovement(target, 100, 0, { reference: speed, dt: 1 });
    close(all.x, 0); close(all.y, speed * 7/3);
    clear(target, 'weightlessStamina'); clear(target, 'leadboundStamina');
    RS.clearTimedDebuff(target, 'heavy');
    context.FeyIllusions = oldFey;
    target.stamina = 30;
    RS.restoreStamina(target, 4);
    close(target.stamina, 34); // No legacy Undertow regeneration tax.
    RS.tick(target, .5, { staminaRegenPerSec: 4, healthRegenPerSec: 0, footingRegenPerSec: 0 });
    assert(amount(target, 'windblownStamina') < 100, 'wind naturally fades');
    assert(target.stamina > 34, 'wind never steals regeneration');
    clear(target, 'windblownStamina');
    close(RS.composeMovement(target, 100, 0, { ...opts, rotationApplied: true }).x, 100);
    target.footing = 100;
  } finally {
    context.GameRandom.random = originalRandom;
    context.FeyIllusions = oldFey;
  }

  // Passive Blink upkeep must not consume dodge-only enhanced or Panicked Stamina.
  const blinkUser = makeEntity();
  RS.addEnhancedResource(blinkUser, 'currentStamina', 8);
  RS.addAffliction(blinkUser, 'panickedStamina', 5);
  RS.spendStamina(blinkUser, 2, 'Blink Dodge (passive)', { actionKind: 'blinkPassive' });
  close(amount(blinkUser, 'currentStamina'), 8);
  close(amount(blinkUser, 'panickedStamina'), 5);
  close(blinkUser.stamina, 98);
  RS.spendStamina(blinkUser, 2, 'Blink Dodge hop', { actionKind: 'combatDodge' });
  close(amount(blinkUser, 'currentStamina'), 7);
  close(amount(blinkUser, 'panickedStamina'), 0);

  // Leadbound is a stack debuff: exertion shakes off one stack per ordinary Stamina spent.
  target.stamina = 100;
  RS.addAffliction(target, 'leadboundStamina', 50);
  close(RS.movementMultiplier(target, 'walk'), .625);
  close(RS.movementMultiplier(target, 'dodge'), .625);
  close(RS.movementMultiplier(target, 'lunge'), .625);
  assert.equal(RS.getSegmentBox(target, 'stamina', 'leadboundStamina'), null, 'stack effects draw no bar band');
  RS.addAffliction(target, 'weightlessStamina', 25);
  close(RS.movementMultiplier(target, 'walk'), .9375);
  close(RS.timedDebuffModifier(target, 'moveSpeed'), .9375);
  close(RS.timedDebuffModifier(target, 'dodgeLungeDistance'), .9375);
  close(RS.timedDebuffModifier(target, 'attackSpeed'), 1);
  RS.applyTimedDebuff(target, 'heavy', 12, { stacks: 8, power: 2 });
  close(RS.movementMultiplier(target, 'walk'), .9375 * .85);
  close(RS.movementMultiplier(target, 'dodge'), .9375 * .85);
  close(RS.movementMultiplier(target, 'lunge'), .9375 * .85);
  RS.clearTimedDebuff(target, 'heavy');
  RS.spendStamina(target, 10, 'ordinary');
  close(amount(target, 'leadboundStamina'), 40);
  close(amount(target, 'weightlessStamina'), 25);
  RS.tick(target, 2, { staminaRegenPerSec: 0, healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert(amount(target, 'leadboundStamina') < 40);
  clear(target, 'leadboundStamina');
  clear(target, 'weightlessStamina');
  target.stamina = 10;
  RS.addAffliction(target, 'leadboundStamina', 100);
  close(amount(target, 'leadboundStamina'), 100);
  clear(target, 'leadboundStamina');
  close(RS.movementMultiplier(target, 'walk'), 1);

  // Soulweight: ordinary direct Health loss drains ordinary Stamina, no debt.
  target.health = 100; target.stamina = 3;
  RS.addAffliction(target, 'soulweightedHealth', 8);
  RS.addEnhancedResource(target, 'mirroredHealth', 5);
  close(RS.applyDamage(target, 5), 0);
  close(target.stamina, 3);
  close(RS.applyDamage(target, 5), 5);
  close(target.stamina, 0);
  close(amount(target, 'soulweightedHealth'), 5);
  assert.equal(target.exhaustion.active, false);
  clear(target, 'soulweightedHealth');

  // Veilmark bypasses only a finite portion, without inflating incoming damage.
  target.health = 100;
  RS.addEnhancedResource(target, 'mirroredHealth', 20);
  RS.addAffliction(target, 'veilmarkedHealth', 6);
  close(RS.applyDamage(target, 10), 6);
  close(amount(target, 'mirroredHealth'), 16);
  close(amount(target, 'veilmarkedHealth'), 0);
  clear(target, 'mirroredHealth');

  const flourishes = [
    ['stormRenewal', 'currentStamina', 8.8, 2.2],
    ['tempered', 'tempered', 11, 2.8],
    ['blackBargain', 'pactHealth', 8.8, 2.2],
  ];
  for (const [id, status, full, quarter] of flourishes) {
    assert(RS.AFFLICTIONS[status]);
    equip([], { tap1: id });
    hit({ comboFinisher: false });
    close(amount(attacker, status), 0);
    hit();
    close(amount(attacker, status), full);
    clear(attacker, status);
    hit({ attackCategory: 'offensiveHold', isFlurry: true, comboFinisher: false });
    close(amount(attacker, status), quarter);
    clear(attacker, status);
    equip([], { hold2: id });
    CAE.defensive({ attacker, weaponKey: key, slotId: 'hold2', defensiveResult: 'block' });
    close(amount(attacker, status), full);
    clear(attacker, status);
  }

  attacker.stamina = 40;
  RS.addEnhancedResource(attacker, 'currentStamina', 8);
  RS.spendStamina(attacker, 4, 'attack', { actionKind: 'combatCombo' });
  close(attacker.stamina, 36);
  close(amount(attacker, 'currentStamina'), 8);
  RS.spendStamina(attacker, 6, 'roll dodge');
  close(attacker.stamina, 36);
  close(amount(attacker, 'currentStamina'), 5);
  RS.spendStamina(attacker, 4, 'evade', { actionKind: 'combatDodge' });
  close(amount(attacker, 'currentStamina'), 3);
  clear(attacker, 'currentStamina');

  attacker.footing = 50; attacker.stamina = 40;
  RS.addEnhancedResource(attacker, 'tempered', 50);
  RS.spendStamina(attacker, 6, 'combo attack', { actionKind: 'combatCombo' });
  close(attacker.stamina, 34);
  close(amount(attacker, 'tempered'), 50); // Attacking never uses Tempered up.
  close(RS.attackPowerForAttack({ attacker, attackPower: 12 }), 24);
  const overCap = makeEntity();
  RS.addEnhancedResource(overCap, 'tempered', 100);
  close(amount(overCap, 'tempered'), 50);
  RS.spendStamina(overCap, 4, 'quick attack', { actionKind: 'combatQuickAttack' });
  close(RS.attackPowerForAttack({ attacker: overCap, attackPower: 12 }), 24);
  attacker.stamina = 20;
  const victim = makeEntity();
  close(RS.applyDamage(victim, 4, { attacker, attackPower: 10, afflictionBonuses: { bleedingHealth: .5 } }), 4);
  close(amount(victim, 'bleedingHealth'), 10);
  RS.spendFooting(attacker, 4);
  close(attacker.footing, 46);
  close(amount(attacker, 'tempered'), 46); // Lost Footing wears it off.
  clear(attacker, 'tempered');
  attacker.footing = 50; attacker.stamina = 20;

  attacker.health = 100; attacker.stamina = 50;
  RS.addEnhancedResource(attacker, 'pactHealth', 8);
  close(RS.applyDamage(attacker, 10), 0);
  close(amount(attacker, 'pactHealth'), 3);
  close(amount(attacker, 'soulweightedHealth'), 5);
  close(attacker.stamina, 50);
  close(RS.applyHealthAfflictionDamage(attacker, 4), 4);
  close(amount(attacker, 'pactHealth'), 3);
  close(amount(attacker, 'soulweightedHealth'), 5);
  close(RS.applyDamage(attacker, 8), 2);
  close(attacker.stamina, 48);
  close(amount(attacker, 'pactHealth'), 0);
  close(amount(attacker, 'soulweightedHealth'), 6);

  clear(attacker, 'soulweightedHealth');
  RS.addEnhancedResource(attacker, 'guardianHealth', 8);
  close(RS.applyDamage(attacker, 4), 4);
  close(amount(attacker, 'guardianHealth'), 8);
  close(RS.applyHealthAfflictionDamage(attacker, 10), 0);
  close(amount(attacker, 'guardianHealth'), 3);
  close(RS.applyHealthAfflictionDamage(attacker, 8), 2);

  // Ohth's Base grants the wielder rather than the victim.
  equip(['ancestralSight']);
  clear(attacker, 'weightlessStamina');
  hit({ comboFinisher: false });
  close(amount(attacker, 'weightlessStamina'), 5.5);
  close(amount(target, 'weightlessStamina'), 0);
  clear(attacker, 'weightlessStamina');
  RS.addAffliction(attacker, 'weightlessStamina', 100);
  close(RS.timedDebuffModifier(attacker, 'moveSpeed'), 3);
  close(RS.timedDebuffModifier(attacker, 'dodgeLungeDistance'), 3);
  close(RS.timedDebuffModifier(attacker, 'attackSpeed'), 1);
  clear(attacker, 'weightlessStamina');
  attacker.stamina = 100;
  RS.addAffliction(attacker, 'weightlessStamina', 20);
  RS.addAffliction(attacker, 'woundedStamina', 10);
  close(RS.getSegmentBox(attacker, 'stamina', 'woundedStamina').leftPoints, 0);
  RS.spendStamina(attacker, 100, 'ordinary');
  close(amount(attacker, 'woundedStamina'), 0);
  close(amount(attacker, 'weightlessStamina'), 20);
  RS.tick(attacker, 2, { staminaRegenPerSec: 0, healthRegenPerSec: 0, footingRegenPerSec: 0 });
  assert(amount(attacker, 'weightlessStamina') < 20, 'Weightless fades on the affliction tick');
  clear(attacker, 'weightlessStamina');
  equip([], { tap2: 'ancestralMercy', hold1: 'ancestralMercy', hold2: 'ancestralMercy' });
  clear(attacker, 'unshackledStamina');
  CAE.defensive({ attacker, weaponKey: key, slotId: 'hold2', defensiveResult: 'block' });
  close(amount(attacker, 'unshackledStamina'), 0); // A block is not a Held attack.
  equip([], { tap2: 'ancestralMercy', hold1: 'ancestralMercy' });
  hit({ slotId: 'tap2', attackCategory: 'quickAttack', quickBonusEffectProc: true });
  close(amount(attacker, 'unshackledStamina'), 9.6);
  clear(attacker, 'unshackledStamina');
  hit({ slotId: 'hold1', attackCategory: 'offensiveHold', isFlurry: true });
  close(amount(attacker, 'unshackledStamina'), 2.4);
  clear(attacker, 'unshackledStamina');
  RS.addEnhancedResource(attacker, 'unshackledStamina', 100);
  close(RS.attackTempoMultiplier(attacker, 'combatCombo'), 3);
  close(RS.attackTempoMultiplier(attacker, 'combatQuickAttack'), 1);
  const combo = RS.spendStamina(attacker, 12, 'combo', { actionKind: 'combatCombo' });
  close(combo.tempoMultiplier, 3);
  close(amount(attacker, 'unshackledStamina'), 96); // Three Stamina per point.
  close(RS.attackTempoMultiplier(attacker, 'combatCombo'), 2.92);
  assert(!ES.allowsFlourishSlot('fury', 'hold1'));
  assert(!ES.allowsFlourishSlot('ancestralMercy', 'tap1'));
  assert(ES.allowsFlourishSlot('ancestralMercy', 'hold2'));
  assert(!ES.setFlourish(key, 'tap1', 'ancestralMercy'));
  assert(context.HOBUNJI_CONFIG.resourceRings.afflictionColors.weightlessStamina);
  assert(context.HOBUNJI_CONFIG.resourceRings.afflictionColors.unshackledStamina);

  const savedState = { base: ['stormwake', 'ancestralSight'], flourishes: { tap1: 'blackBargain', hold2: 'ancestralMercy' } };
  equip(savedState.base, savedState.flourishes);
  ES.load(ES.serialize());
  same(ES.stateFor(key), savedState);
  const relic = { shape: 'longsword', uid: 'realmtest123', enchantments: savedState };
  const decoded = HR.decodeBoundKey(HR.encodeBoundKey(relic));
  assert(decoded);
  same(decoded.enchantments, savedState);
  for (const [, , id] of newBases) assert(context.HOBUNJI_CONFIG.resourceRings.afflictionColors[id]);
  for (const [, id] of flourishes) assert(context.HOBUNJI_CONFIG.resourceRings.afflictionColors[id]);
}
console.log('Planar enchantments: unique buildup, transactions, defensive/flurry triggers and persistence passed');

// The live game's Drunken Health compatibility adapter replaces applyDamage.
// Exercise its actual script (the preceding core animation IIFE is unrelated to this test).
{
  const source = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8');
  const start = source.indexOf('(() => {\n  "use strict";\n\n  const RS = window.ResourceSystem;');
  assert(start >= 0, 'live damage adapter must be present');
  vm.runInContext(source.slice(start), context, { filename: 'combat-core.js (Drunken Health adapter)' });
  assert(RS.__drunkenAfflictionsInstalled);
  const actor = makeEntity();
  RS.addEnhancedResource(actor, 'pactHealth', 8);
  assert.equal(RS.applyDamage(actor, 10), 0);
  assert.equal(RS.getAffliction(actor, 'soulweightedHealth'), 5);
  RS.addAffliction(actor, 'veilmarkedHealth', 4);
  assert.equal(RS.applyDamage(actor, 8), 4);
  assert.equal(actor.stamina, 96);
  assert.equal(RS.getAffliction(actor, 'pactHealth'), 1);
  assert.equal(RS.getAffliction(actor, 'soulweightedHealth'), 3, 'only old pact debt discharges');
  RS.addEnhancedResource(actor, 'guardianHealth', 5);
  RS.addAffliction(actor, 'woundedStamina', 10);
  actor.stamina = 10;
  RS.spendStamina(actor, 5, 'attack');
  assert.equal(actor.health, 96, 'Guardian absorbs Wounded expenditure damage');
  assert.equal(RS.getAffliction(actor, 'guardianHealth'), 2.5);
  assert.equal(RS.getAffliction(actor, 'pactHealth'), 1, 'Pact is reserved for direct damage');
  const drunk = makeEntity();
  RS.addAffliction(drunk, 'drunkenHealth', 6);
  RS.addAffliction(drunk, 'veilmarkedHealth', 5);
  assert.equal(RS.applyDamage(drunk, 10), 4);
  assert.equal(RS.getAffliction(drunk, 'bleedingHealth'), 6, 'Drunken conversion still precedes planar protection');
  assert.equal(RS.getAffliction(drunk, 'veilmarkedHealth'), 1);
}
console.log('Planar enchantments through live Drunken Health adapter passed');

// Performance regression: unrelated capacity providers must not run for one resource query.
{
  const actor=makeEntity(), calls=[]; // Record only the actual registered stat provider visits.
  const stop=RS.registerStatModifierProvider((entity,key)=>{if(entity===actor)calls.push(key);return 1;});
  for(const [resource,stat] of [['health','maxHealth'],['stamina','maxStamina'],['footing','maxFooting']]){
    calls.length=0;
    assert.equal(RS.getEffectiveMax(actor,resource),100);
    same(calls,[stat]);
  }
  stop();
  const definitions=RS.ENHANCED_RESOURCE_DEFS;
  for(const id of Object.keys(definitions)) RS.addEnhancedResource(actor,id,5);
  for(const resource of ['health','stamina','footing','missing']) for(const tx of [{},{source:'directDamage'},{source:'afflictionTick'},{actionKind:'combatCombo'},{actionKind:'offensiveHeldCharge'},{actionKind:'dodge'}]){
    const expected=Object.entries(definitions).filter(([id,def])=>def.resource===resource&&RS.getAffliction(actor,id)>0).map(([id,def])=>{
      const benefitsTransaction=typeof def.benefitsTransaction==='function'&&def.benefitsTransaction(tx);
      return {id,amount:RS.getAffliction(actor,id),benefitsTransaction,priority:benefitsTransaction?Number(def.beneficialPriority??def.normalPriority)||0:Number(def.normalPriority)||0,rate:def.conversionRate};
    }).sort((a,b)=>b.priority-a.priority||b.rate-a.rate);
    same(RS.getEnhancedResources(actor,resource,tx).map(({id,amount,benefitsTransaction,priority,def})=>({id,amount,benefitsTransaction,priority,rate:def.conversionRate})),expected);
  }
  const cleaned=ES.cleanWeaponState({base:['invalid','stormwake','stormwake','ancestralSight','burning'],flourishes:{tap1:'blackBargain',hold2:'ancestralMercy',bogus:'fury'}});
  same(cleaned,{base:['stormwake','ancestralSight'],flourishes:{tap1:'blackBargain',hold2:'ancestralMercy'}});
  console.log('Resource-specific provider dispatch, enhanced pool order and canonical enchantment normalization passed');
}


// Formula ranks strengthen real grants; Mirrored and Living Flame use their revised balance policies.
{
  const previousGear = gear, previousWeapon = weapon; // Restore the existing fixtures after isolated rank checks.
  weapon = 'rank-affliction-blade';
  const unchanged = new Set(['spiritHeal', 'livingGust', 'feyTurnabout']); // Non-affliction numerical effects retain the original progression.
  for (const def of Object.values(ES.DEFINITIONS)) {
    const slot = def.type === 'Flourish' ? (def.allowedSlots?.[0] || 'tap1') : undefined;
    const key = slot ? def.id + '@' + slot : def.id;
    for (let rank = 1; rank <= 5; rank++) {
      gear = { weaponEnchantments: { [weapon]: { base: slot ? [] : [def.id], flourishes: slot ? { [slot]: def.id } : {}, levels: { [key]: rank } } } };
      assert.equal(ES.levelMultiplier(weapon, def.id, slot), 1 + (rank - 1) * (def.id === 'mirrored' ? .05 : unchanged.has(def.id) ? .25 : .5), def.id + ' formula rank ' + rank);
    }
  }
  for (const [id, affliction, amount] of [
    ['burning', 'burningHealth', ES.TUNING.BURNING_APPLICATION],
    ['frostbitten', 'frostbittenStamina', ES.TUNING.FROSTBITTEN_APPLICATION],
    ['stormwake', 'windblownStamina', 6],
    ['stonebind', 'leadboundStamina', 5],
    ['soulweight', 'soulweightedHealth', 6],
    ['feyDementedStamina', 'dementedStamina', 9],
    ['feyPanickedStamina', 'panickedStamina', 9],
  ]) {
    for (let rank = 1; rank <= 5; rank++) {
      gear = { weaponEnchantments: { [weapon]: { base: [id], flourishes: {}, levels: { [id]: rank } } } };
      const attacker = makeEntity(), target = makeEntity(); // Fresh reserves avoid accumulation and cap interference.
      const hit = CAE.prepare({ attacker, weaponKey: weapon, abilityId: 'swingCombo', comboStep: 1 });
      CAE.hit(hit, { target, actualDamage: 10 });
      const expected = amount * ES.getEnchantmentPowerMultiplier(weapon) * (1 + (rank - 1) * .5);
      assert.ok(Math.abs(RS.getAffliction(target, affliction) - expected) <= .101, id + ' actual buildup at rank ' + rank);
    }
  }
  for (let rank = 1; rank <= 5; rank++) {
    gear = { weaponEnchantments: { [weapon]: { base: ['livingFlame'], flourishes: {}, levels: { livingFlame: rank } } } };
    const attacker = makeEntity(), target = makeEntity();
    CAE.hit(CAE.prepare({ attacker, weaponKey: weapon, abilityId: 'swingCombo', comboStep: 1 }), { target, actualDamage: 10 });
    assert.ok(Math.abs(RS.getAffliction(target, 'burningHealth') - 8 * 1.1 * (1 + (rank - 1) * .5)) <= .101);
    assert.ok(Math.abs(RS.getAffliction(attacker, 'kindlingHealth') - 5 * 1.1 * (1 + (rank - 1) * .5)) <= .101, 'Living Flame self-cost scales alongside enemy Burning');
  }
  for (let rank = 1; rank <= 5; rank++) {
    gear = { weaponEnchantments: { [weapon]: { base: [], flourishes: { tap1: 'tempered' }, levels: { 'tempered@tap1': rank } } } };
    const attacker = makeEntity(), target = makeEntity();
    CAE.hit(CAE.prepare({ attacker, weaponKey: weapon, abilityId: 'swingCombo', slotId: 'tap1', comboStep: 3, comboFinisher: true }), { target, actualDamage: 10 });
    assert.ok(Math.abs(RS.getAffliction(attacker, 'tempered') - 10 * 1.1 * (1 + (rank - 1) * .5)) <= .101, 'ranked Tempered Flourish grant');
  }
  gear = previousGear; weapon = previousWeapon;
  console.log('Affliction-specific formula ranks and real hit applications passed');
}

// A committed projectile carries its Base and Headshot Flourish IDs AND ranks.
{
  const previousGear=gear, key=ES.rangedKey('crossbow');
  gear={weaponEnchantments:{[key]:{base:['burning'],flourishes:{headshot:'tempered'},levels:{burning:2,'tempered@headshot':3}}}};
  const immediate=makeEntity(), delayed=makeEntity(), target1=makeEntity(), target2=makeEntity();
  const first=ES.prepareRangedAttack(immediate,'crossbow'), second=ES.prepareRangedAttack(delayed,'crossbow');
  ES.applyRangedImpact(immediate,target1,'crossbow',10,true,first);
  assert(RS.getAffliction(immediate,'tempered')>0 && RS.getAffliction(target1,'burningHealth')>0);
  gear.weaponEnchantments[key]={base:[],flourishes:{},levels:{}};
  ES.applyRangedImpact(delayed,target2,'crossbow',10,true,second);
  assert.equal(RS.getAffliction(delayed,'tempered'),RS.getAffliction(immediate,'tempered'),'late equipment changes cannot downgrade a committed Headshot Flourish');
  assert.equal(RS.getAffliction(target2,'burningHealth'),RS.getAffliction(target1,'burningHealth'),'a committed Base retains rank and alignment as well');
  const unenchanted=makeEntity(), target3=makeEntity(), clean=ES.prepareRangedAttack(unenchanted,'crossbow');
  gear.weaponEnchantments[key]={base:['burning'],flourishes:{headshot:'tempered'},levels:{burning:5,'tempered@headshot':5}};
  ES.applyRangedImpact(unenchanted,target3,'crossbow',10,true,clean);
  assert.equal(RS.getAffliction(target3,'burningHealth'),0,'late enchantments cannot imbue an already released unenchanted shot');
  assert.equal(RS.getAffliction(unenchanted,'tempered'),0);
  gear=previousGear;
}

// Menu previews use the proposed weapon alignment and known rank, not its current power.
{
  const oldGear = gear; // Preserve the existing fixture.
  gear = { weaponEnchantments: { sword: { base: ['burning','frostbitten'], flourishes: {}, levels: { burning: 2 } } } };
  for (let n=1;n<=5;n++) ES.unlockFromState({base:['livingFlame','frostbitten'],formulas:{livingFlame:n,frostbitten:n}},{deferSave:true});
  const before = JSON.stringify(gear.weaponEnchantments), saved = saves;
  const preview = ES.previewSelection('sword','livingFlame',1);
  assert.equal(preview.rank,5);
  assert.equal(preview.immundanity,2);
  assert.match(preview.summary,/\+28\.8 Burning Health/);
  assert.match(preview.summary,/\+18 Kindling Health/);
  assert.equal(ES.previewSelection('sword','burning',1),null,'duplicate Base rejected');
  const upgrade = ES.previewSelection('sword','frostbitten',1);
  assert.equal(upgrade.immundanity,0);
  assert.match(upgrade.summary,/\+10\.5 Frostbitten Stamina/);
  assert.equal(JSON.stringify(gear.weaponEnchantments),before,'preview does not equip or change ranks');
  assert.equal(saves,saved,'preview never saves');
  assert.equal(ES.equipBase('sword',1,'livingFlame',{level:5,deferSave:true}),true);
  assert.equal(ES.appliedEffectSummary('sword','livingFlame'),preview.summary,'preview equals applied effect');
  for (const def of Object.values(ES.DEFINITIONS)) {
    gear.weaponEnchantments.sword = {base:[],flourishes:{}};
    const slot = def.type==='Base' ? 0 : def.allowedSlots?.[0] || 'tap1';
    assert.ok(ES.previewSelection('sword',def.id,slot)?.summary.match(/\d/),def.id+' has numerical preview');
  }
  gear.weaponEnchantments.sword = { base: [], flourishes: { tap1: 'tempered', hold1: 'tempered' }, levels: { 'tempered@tap1': 1 } };
  const tap = ES.previewSelection('sword','tempered','tap1');
  const hold = ES.previewSelection('sword','tempered','hold1');
  assert.equal(tap.isChange,false,'already equipped rank is not a payable change');
  assert.match(tap.summary,/combo finishers/);
  assert.doesNotMatch(tap.summary,/Flurry/,'Flurry does not activate on tap slots');
  assert.match(hold.summary,/Flurry: \+3 Tempered per hit/);
  assert.match(ES.previewSelection('sword','tempered','hold2').summary,/defensive blocks/);
  assert.doesNotMatch(ES.previewSelection('sword','feyPanicPulse','hold2').summary,/defensive blocks/,'Fey cannot proc on defense');
  assert.equal(ES.appliedEffectSummary('sword','fury','hold1'),'Inactive legacy Flourish in this slot');
  gear=oldGear;
  console.log('Enchantment previews use proposed alignment, known rank and no mutation');
}

// Five independent formulas per enchantment: explicit application, migration and loot source gates.
{
  const originalGear=gear; // Isolate research from the preceding balance fixtures.
  gear={tools:{sword:true}};
  const formula=n=>({base:['burning'],flourishes:{tap1:'sicced'},formulas:{burning:n,sicced:n}});
  assert.equal(ES.formulaLevel('burning'),0);
  for(const [n,level] of [[4,1],[4,1],[2,2],[5,3],[1,4],[3,5]]) {
    ES.unlockFromState(formula(n),{deferSave:true});
    assert.equal(ES.formulaLevel('burning'),level);
    assert.equal(ES.formulaLevel('sicced'),level);
  }
  same(ES.formulaIds('burning'),[1,2,3,4,5]);
  assert.equal(ES.isFlourishUnlocked('sicced','tap2'),false,'formula research does not waive slot restrictions');
  const draws=[.01,.99];
  const independent=ES.rollFormulaState({base:['burning'],flourishes:{tap1:'sicced',tap2:'sicced'}},'final',3,()=>draws.shift());
  same(independent.formulas,{burning:5,sicced:4},'one independent roll per distinct enchantment, not per repeated slot');
  assert.equal(draws.length,0);
  const relic={shape:'longsword',uid:'formula123',enchantments:formula(4)};
  same(HR.decodeBoundKey(HR.encodeBoundKey(relic)).enchantments,formula(4),'bound formulas persist through the pack key');
  assert.equal(ES.appliedLevel('sword','burning'),1,'knowledge never upgrades existing weapons automatically');
  assert.equal(ES.equipBase('sword',0,'burning',{level:5,deferSave:true}),true);
  assert.equal(ES.setFlourish('sword','tap1','sicced',{level:3,deferSave:true}),true);
  assert.equal(ES.levelMultiplier('sword','burning'),3);
  assert.equal(ES.levelMultiplier('sword','sicced','tap1'),2);
  const snapshot=ES.serialize();
  ES.load(snapshot);
  assert.equal(ES.appliedLevel('sword','burning'),5);
  assert.equal(ES.appliedLevel('sword','sicced','tap1'),3);
  ES.equipBase('sword',0,null,{deferSave:true});
  assert.equal(ES.appliedLevel('sword','burning'),1,'remove clears old strength');
  ES.setFlourish('sword','tap1',null,{deferSave:true});
  assert.equal(ES.appliedLevel('sword','sicced','tap1'),1);
  gear={enchantmentUnlocks:{base:{burning:true},flourish:{'sicced@tap1':true}}};
  same(ES.formulaIds('burning'),[1],'legacy learned enchantment grants exactly formula I');
  same(ES.formulaIds('sicced'),[1]);
  for(const [source,difficulty,min,max] of [['captain',5,1,2],['captain',8,1,2],['coffin','cave',2,4],['coffin','hole',2,4],['coffin','lich',2,4],['ruinChest','cave',2,4],['ruinChest','hole',2,4],['ruinChest','lich',2,4],['final',4,4,5],['fey',1,1,5]]) {
    const results=Array.from({length:1000},(_,i)=>ES.formulaNumber(source,difficulty,()=>i/1000));
    assert.equal(Math.min(...results),min);
    assert.equal(Math.max(...results),max);
  }
  // Every integer percentage bucket is sampled at its midpoint; verify exact distributions, not just minimum/maximum.
  for(const [source,difficulty,expected] of [
    ['captain',5,[90,10,0,0,0]],['captain',6,[75,25,0,0,0]],['captain',7,[60,40,0,0,0]],['captain',8,[45,55,0,0,0]],
    ['coffin','cave',[0,87,12,1,0]],['coffin','hole',[0,74,24,2,0]],['coffin','lich',[0,61,36,3,0]],
    ['ruinChest','cave',[0,87,12,1,0]],['ruinChest','hole',[0,74,24,2,0]],['ruinChest','lich',[0,61,36,3,0]],
    ['final',4,[0,0,0,96,4]]
  ]){
    const actual=[0,0,0,0,0];
    for(let i=0;i<100;i++)actual[ES.formulaNumber(source,difficulty,()=>(i+.5)/100)-1]++;
    same(actual,expected,source+' '+difficulty+' exact formula distribution');
  }
  assert.equal(ES.formulaNumber('coffin','cave',()=>.009999),4);
  assert.equal(ES.formulaNumber('coffin','lich',()=>.03),3);
  assert.equal(ES.formulaNumber('final',4,()=>.039999),5);
  assert.equal(ES.formulaNumber('final',4,()=>.04),4);
  assert.equal(ES.formulaNumber('common',4,()=>0),1,'unclassified ordinary weapons cannot grant rare formulas');
  gear=originalGear;
  console.log('Enchantment formula identity, source weights, migration and applied ranks passed');
}

 // Exercise the actual chest open path with both category outcomes and bonus drops.
{
  const rewardContext = {
    THREE:{}, DynamicSurfaces:{addBeforeRenderClient(){}}, DevSpawner:{init(){}},
    performance:{now:()=>0}, GameRandom:{random:()=>.25},
    ArtifactCollection:{ARTIFACTS:{coin:{}},rollArtifacts:()=>({coin:1})},
    TrinketSystem:{DEFINITIONS:{a:{id:'a',source:'harlyaoRuin'},b:{id:'b',source:'harlyaoRuin'}},
      claimLoot(gained){for(const key of Object.keys(gained))if(key.startsWith('trinket_')){trinkets.push([key,gained[key]]);delete gained[key];}return [];}},
    LootRolling:{rollLootPool:(pool,options)=>{rollContexts.push({pool,...options});return {coin:1,trinket_a:3,trinket_b:1};},getLootPools:()=>({dungeonChest_tier1:{entries:[{itemKey:'trinket_a',chance:.1},{itemKey:'trinket_b',chance:.1}]}})},
    HarlyaoRelics:{makeRelic(_shape,_origin,source,tier){return {source,tier};},grantBoundRelic(relic){weapons.push(relic);return 'bound';}},
    DevRandomRuin:{getRuntimeContext:()=>({tier:'hole'})}
  };
  const weapons=[],trinkets=[],materials=[],rollContexts=[]; // Observe the actual normal and bonus loot pool context.
  rewardContext.window=rewardContext;
  vm.createContext(rewardContext);
  vm.runInContext(fs.readFileSync('docs/js/dev-random-ruin-dungeon-chests.js','utf8'),rewardContext);
  rewardContext.DevSpawner.init({grantLoot:gained=>(materials.push({...gained}),[])});
  const open=rewardContext.DevRandomRuinDungeonChests.open;
  for(const boss of [false,true])for(const secret of [false,true])for(const roll of [.25,.75]){
    weapons.length=trinkets.length=materials.length=rollContexts.length=0;
    rewardContext.GameRandom.random=()=>roll;
    const chest={id:'reward',tier:1,formulaTier:'lich',tierName:'Test',poolId:'dungeonChest_tier1',culture:'harlyao',boss,secret};
    assert.equal(open(chest,{bonusDrops:4}),true);
    assert.equal(weapons.length+trinkets.length,1);
    assert.equal(chest.equipmentReward,roll<.5?'weapon':'trinket');
    if(roll<.5){assert.equal(weapons[0].source,boss?'final':'ruinChest');assert.equal(weapons[0].tier,'lich','captured ruin tier wins over current runtime');}
    else assert.equal(trinkets[0][1],1);
    assert.equal(materials[0].coin,5,'bonus drops keep ordinary materials');
    assert.equal(rollContexts.length,5);
    assert.equal(rollContexts[0].bonusReward,undefined);
    assert(rollContexts.slice(1).every(context=>context.bonusReward===true&&context.boss===boss&&context.excludeTrinkets===true&&context.pool===chest.poolId),'earned drops use the same boss/non-boss loot pool without rerolling equipment');
    assert.equal(open(chest),false,'opened chest cannot grant again');
  }
  console.log('Ruin chest single equipment reward and bonus separation passed');
}
