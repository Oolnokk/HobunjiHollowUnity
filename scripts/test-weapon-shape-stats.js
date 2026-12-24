#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict'); // Verifies the shipped shape catalog, Foundry composition, and attack integration.
const fs = require('node:fs'); // Reads production modules rather than reimplementing their behavior.
const vm = require('node:vm'); // Runs gameplay IIFEs in a lightweight browser-compatible test context.

const player = { angle: 0, stamina: 100 }; // Fixed actor identity checks shape power is player-only.
const registrations = {}; // Captures the real attack ability registrations.
let costPaid = null; // Records stamina efficiency at the actual resource-spend seam.
let staged = null; // Records the real strike clock for tempo comparisons.
let visual = null; // Records the animation duration and hit-cone geometry.
let lunge = null; // Confirms shape range does not alter lunge travel.

const window = {
  location: { pathname: '/index.html' },
  RuntimeFrameScheduler: { register() {} },
  ResourceSystem: {
    spendStamina(_actor, amount) { costPaid = amount; return { spent: amount, excess: 0 }; },
    getExhaustionSpeed: () => 1,
  },
  CombatProgression: { getEffects: () => ({ afflictions: {}, stats: {} }) },
  Combat: {
    deps: {
      player,
      currentWeaponKey: () => 'dagger_tinBronze',
      getWeaponDefinition: () => ({ shapeKey: 'dagger' }),
      currentWeaponDamageType: () => 'sharp',
      TILE: 32,
      hostileObjects: [],
      weaponAbility: () => ({ damage: 6, rangePx: 64, knockbackPxS: 360 }),
      triggerWeaponHoldVisual(...args) { return this.triggerWeaponSwingVisual(...args); }, triggerWeaponSwingVisual(durationS, opts) { visual = { durationS, opts }; },
      beginCombatLunge(distancePx, durationS) { lunge = { distancePx, durationS }; },
    },
    isStaggered: () => false,
    abilities: { register(id, ability) { registrations[id] = ability; } },
    beginStagedAction(action) { staged = action; return action; },
    playerMeleeThreat: () => null,
  },
};
const context = vm.createContext({ window, console, performance: { now: () => 1000 } }); // Same browser namespace across modular and combat imports.
function load(path) { vm.runInContext(fs.readFileSync(path, 'utf8'), context, { filename: path }); }
function close(actual, expected, message) { assert(Math.abs(actual - expected) < 1e-8, `${message}: got ${actual}, expected ${expected}`); }

load('docs/config/modular-weapons.js');
load('docs/js/modular-weapons.js');
load('docs/js/combat/weapon-shape-stats.js');
load('docs/js/combat/combat-attack-events.js');
const stats = window.WeaponShapeStats; // Single production resolver for all assertions.
assert.deepEqual([...Object.keys(stats.DEFAULT)].sort(), ['attackPower', 'efficiency', 'power', 'range', 'speed']);
const inventoryUi = fs.readFileSync('docs/js/inventory-ui.js', 'utf8'); // Ensures the actual Pack screen exposes the new status stat.
const loadoutUi = fs.readFileSync('docs/js/combat/combat-loadout-ui.js', 'utf8'); // Same stat should be readable on mobile's combat loadout screen.
assert.match(inventoryUi, /Attack Power.*afflictions/, 'Pack displays independent melee and ranged Attack Power');
assert.match(inventoryUi, /parsed\.slot === 'ranged'/, 'ranged weapon inventory includes Attack Power for Bshuakauitl darts');
assert.match(loadoutUi, /Attack Power.*afflictions/, 'combat loadout shows Attack Power separately from damage Power');
const foundryConfig = window.ModularWeapons.getConfig(); // All authored donors must have an intentional profile instead of silent neutral fallback.
const donorShapes = [...new Set([...Object.values(foundryConfig.shafts), ...Object.values(foundryConfig.heads)].map(part => part.sourceShape))]; // Covers forgeable, saved-legacy and editor-only pieces.
for (const shape of donorShapes) assert(Object.hasOwn(stats.SHAPES, shape), `Foundry donor ${shape} is missing its shape stat profile`);
for (const [shape, expected] of Object.entries({
  warhammer: [1.5, 0.75, 1],
  dagger: [0.5, 2.0, 0.25],
  bshuakauitl: [0.5, 1.75, 1.25],
})) {
  const v = stats.forKey(shape + '_tinBronze', { shapeKey: shape });
  close(v.power, expected[0], `${shape} power`);
  close(v.speed, expected[1], `${shape} speed`);
  close(v.range, expected[2], `${shape} range`);
}
const shaft = stats.forShape('warhammer'), head = stats.forShape('dagger'); // Uses concrete donor shapes; head must never replace shaft identity.
const modular = stats.forKey('modular:warhammer:dagger:tinBronze');
for (const key of ['power', 'speed', 'range', 'efficiency']) {
  close(modular[key], shaft[key] * (1 + 0.5 * (head[key] - 1)), `Foundry shaft-first ${key}`);
}
assert.deepEqual(JSON.parse(JSON.stringify(stats.forKey('not-a-weapon'))), JSON.parse(JSON.stringify(stats.DEFAULT)));

const contextForPower = window.CombatAttackEvents.prepare({
  attacker: player, weaponKey: 'dagger_tinBronze', abilityId: 'pokeCombo',
  damage: 8, knockbackPxS: 200, afflictionBonuses: { cut: 3 },
});
for (const field of ['damage', 'knockback']) close(contextForPower.modifiers[field], 0.5, `player ${field} multiplier`);
close(contextForPower.modifiers.footingDamage, 1, 'Dagger Footing must inherit its 0.5x shape Power only from hit damage, not twice');
close(8 * contextForPower.modifiers.damage * contextForPower.modifiers.footingDamage, 4, 'Dagger raw Footing source scales once from its 8-point hit');
close(contextForPower.modifiers.affliction, 1, 'shape Health-damage Power cannot modify separate affliction Attack Power');
close(stats.forShape('bshuakauitl').attackPower, 18, 'Bshuakauitl has high affliction Attack Power despite low Health damage');
close(stats.forShape('porakanekiGreatclub').attackPower, 16, 'Porakaneki Spiked Club has a distinct heavy attack potency');
const originalWeaponDefinition = window.Combat.deps.getWeaponDefinition; // Temporarily selects the heavy weapon for a real attack-event Power integration check.
window.Combat.deps.getWeaponDefinition = () => ({ shapeKey: 'warhammer' });
const warhammerContext = window.CombatAttackEvents.prepare({ attacker: player, weaponKey: 'warhammer_tinBronze', abilityId: 'swingCombo', damage: 8, knockbackPxS: 200 }); // Exercises the heavy Power path rather than a hand-written multiplier.
window.Combat.deps.getWeaponDefinition = originalWeaponDefinition; // The existing dagger animation/tempo test below still needs its original fixture.
close(warhammerContext.modifiers.damage, 1.5, 'Warhammer Health Power applies once');
close(warhammerContext.modifiers.knockback, 1.5, 'Warhammer knockback Power applies once');
close(warhammerContext.modifiers.footingDamage, 1, 'Warhammer Footing does not apply its 1.5x shape Power twice');
close(8 * warhammerContext.modifiers.damage * warhammerContext.modifiers.footingDamage, 12, 'Warhammer raw Footing source scales 1.5x, not 2.25x');
const npcPower = window.CombatAttackEvents.prepare({ attacker: {}, weaponKey: 'dagger_tinBronze', abilityId: 'pokeCombo' });
close(npcPower.modifiers.damage, 1, 'NPC shape damage is applied in the bandit executor only');

require('./support/instant-attack-commit')(window);
load('docs/js/combat/combat-combo.js');
registrations.pokeCombo.onTap();
assert(staged && visual && lunge, 'real dagger combo starts gameplay, visual, and lunge together');
close(costPaid, 6.5 / 1.4, 'dagger stamina efficiency');
const daggerTempo = Math.min(2, window.Combat.comboData.standardComboTempoLimit(window.Combat.comboData.pokeCombo)); // Standard combo cap preserves the intended reaction window.
close(staged.windupS, (0.144 + 0.072) / daggerTempo, 'dagger impact speed');
close(visual.durationS, (0.144 + 0.072) / daggerTempo, 'dagger animation speed');
close(visual.opts.holdS, 0.376 / daggerTempo, 'dagger strike hold speed');
close(visual.opts.coneRangePx, 64 * 1.15 * 0.6 * 0.25, 'dagger cone radial size');
close(visual.opts.coneHalfConeRad, 9 * Math.PI / 180 * 0.25, 'dagger cone angle');
close(lunge.distancePx, 32 * 2 * 1.5, 'dagger range leaves lunge distance unchanged');
// These subsystems use separate clocks/effect paths, so keep explicit integration checks alongside the executable combo test.
const vocalSource = fs.readFileSync('docs/js/combat/combat-vocalizations.js', 'utf8'); // Charged Breaker's stretched voice is paced by the same weapon-speed multiplier.
const chargeVoiceStart = vocalSource.indexOf('function liveChargeTargetDurationS(');
const chargeVoiceEnd = vocalSource.indexOf('const MAX_MAPPED_TEMPO', chargeVoiceStart);
const chargeVoice = new Function('window', 'config', vocalSource.slice(chargeVoiceStart, chargeVoiceEnd) + '\nreturn liveChargeTargetDurationS;')({
  Combat: { chargedBreakerData: { MAX_CHARGE_S: 4 }, playerAttackSpeed: shapeSpeed => shapeSpeed * 0.5 * 1.35 },
  WeaponShapeStats: { current: () => ({ speed: 2 }) },
}, {});
close(chargeVoice('chargedBreaker'), 4 / (2 * 0.5 * 1.35), 'live charged voice must follow shared attack speed including resource and trinket modifiers');
const npcSource = fs.readFileSync('docs/js/combat/combat-bandit.js', 'utf8'); // Independent counter riposte action must not bypass NPC shape tempo.
assert.match(npcSource, /windupS: 0\.05 \/ \(def\.weaponShapeStats\?\.speed \|\| 1\), strikeS: 0\.15 \/ \(def\.weaponShapeStats\?\.speed \|\| 1\)/, 'NPC counterstrike stages must follow weapon speed');
const enchantSource = fs.readFileSync('docs/js/combat/combat-enchantments.js', 'utf8'); // Living Gust's peripheral knockback is outside the normal attack's hit modifiers.
assert.match(enchantSource, /PERIPHERAL_KNOCKBACK_MULTIPLIER\s*\n\s*\* \(window\.WeaponShapeStats\?\.forKey/, 'peripheral Gust knockback must inherit Power once');
console.log('Weapon shape stats: Foundry blending, Power, shape timings, audio, NPC counters, stamina, range, lunge, special knockback: PASS');
