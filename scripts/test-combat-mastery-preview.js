'use strict';
const assert = require('node:assert/strict'); // Exercises real effect calculations and persistence isolation.
const fs = require('node:fs'); // Loads production progression.
const vm = require('node:vm'); // Supplies a deterministic weapon and saved build.
let spent = 0; // A preview must never call the mote-spending boundary.
const window = { Combat: { deps: { toolMasteryLevel: () => 5, weaponDamageTypeForTool: () => 'sharp', spendMotesOfProwess: () => { spent++; return true; } } }, __hobunjiPlayerProfile: { abilityProgression: { axe: { swingCombo: { 1: 0, 2: 0, 3: 0 } } } } }; // Existing choices should survive every comparison.
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-progression.js', 'utf8'), { window, document: { addEventListener() {} }, localStorage: { getItem: () => null } });
const api = window.CombatProgression; // Production preview API consumed by training.
const savedEffects = JSON.stringify(api.getEffects('axe', 'swingCombo')); // Baseline includes three permanently selected ranks.
const savedChoice = api.getChosenOption('axe', 'swingCombo', 2); // Permanent option must stay unchanged during the preview.
const handle = api.beginPreview('axe', 'swingCombo', 2, 1); // Compare Extended Reach against the saved Deeper Cut.
assert.ok(handle);
assert.equal(api.getEffects('axe', 'swingCombo').stats.rangeMul, 0.12);
assert.equal(api.getEffects('axe', 'swingCombo').afflictions.bleedingHealth, 0.5, 'earlier rank is retained; replaced and later rows do not stack into the trial');
assert.equal(api.getChosenOption('axe', 'swingCombo', 2), savedChoice);
assert.equal(api.choose('axe', 'swingCombo', 2, 1), false);
assert.equal(spent, 0);
assert.equal(api.beginPreview('axe', 'swingCombo', 6, 0), null);
api.endPreview({});
assert.equal(api.getEffects('axe', 'swingCombo').stats.rangeMul, 0.12, 'only the owning handle can clear this preview');
api.endPreview(handle);
assert.equal(JSON.stringify(api.getEffects('axe', 'swingCombo')), savedEffects);
console.log('Mastery preview: actual effects, earlier-row baseline, persistence isolation, validity and owned cleanup passed.');

let rank = 4; // Secondary condition unlocks independently of purchased mastery rows.
window.Combat.deps.toolMasteryLevel = () => rank;
window.Combat.quickAttackData = { TECHNIQUES: {
  backstabFlick: { label: 'Backstab Flick', condKey: 'behind' },
  exhaustCutter: { label: 'Exhaust Cutter', condKey: 'exhausted' },
  mercySpike: { label: 'Mercy Spike', condKey: 'lowHealth' },
  duplicate: { label: 'Duplicate', condKey: 'behind' },
} };
const learned = new Set(['backstabFlick', 'exhaustCutter', 'duplicate']);
window.TechniqueScrolls = { isUnlocked: id => learned.has(id) };
assert.equal(api.chooseSecondaryCondition('axe', 'backstabFlick', 'exhaustCutter'), false);
rank = 5;
assert.deepEqual(Array.from(api.secondaryConditionOptions('backstabFlick'), choice => choice.id), ['exhaustCutter']);
assert.equal(api.chooseSecondaryCondition('axe', 'backstabFlick', 'mercySpike'), false);
assert.equal(api.chooseSecondaryCondition('axe', 'backstabFlick', 'duplicate'), false);
assert.equal(api.chooseSecondaryCondition('axe', 'backstabFlick', 'backstabFlick'), false);
assert.equal(api.chooseSecondaryCondition('axe', 'backstabFlick', 'exhaustCutter'), true);
assert.equal(api.getSecondaryCondition('axe', 'backstabFlick'), 'exhausted');
assert.equal(api.getSecondaryCondition('otherAxe', 'backstabFlick'), null);
assert.equal(window.__hobunjiPlayerProfile.abilityProgression.axe.backstabFlick.secondaryQuickAttack, 'exhaustCutter');
assert.equal(api.getUnlockedLevel('axe', 'backstabFlick'), 0);
assert.equal(Object.keys(api.getEffects('axe', 'backstabFlick').quickBonusAfflictions).length, 0);
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-progression.js', 'utf8'), { window, document: { addEventListener() {} }, localStorage: { getItem: () => null } });
const reloaded = window.CombatProgression; // Reload the saved character through the production migration.
assert.equal(reloaded.getSecondaryCondition('axe', 'backstabFlick'), 'exhausted');
learned.delete('exhaustCutter');
assert.equal(reloaded.getSecondaryCondition('axe', 'backstabFlick'), null);
learned.add('exhaustCutter');
assert.equal(reloaded.chooseSecondaryCondition('axe', 'backstabFlick', null), true);
assert.equal(reloaded.getSecondaryCondition('axe', 'backstabFlick'), null);
assert.equal(spent, 0, 'optional condition selection does not spend motes');
assert(reloaded.chooseSecondaryCondition('axe', 'backstabFlick', 'exhaustCutter'));
assert.equal(reloaded.chooseSecondaryMastery('axe', 'backstabFlick', 2, 0), false);
assert.equal(reloaded.secondaryRows('axe', 'backstabFlick', 2).some(e => e.option.stat), false);
assert(reloaded.chooseSecondaryMastery('axe', 'backstabFlick', 1, 0));
assert.equal(spent, 1);
assert.equal(reloaded.getEffects('axe', 'backstabFlick').secondaryEffects.quickBonusAfflictions.bleedingHealth, 0.5);
assert.equal(Object.keys(reloaded.getEffects('axe', 'backstabFlick').quickBonusAfflictions).length, 0);
assert(reloaded.chooseSecondaryCondition('axe', 'backstabFlick', null));
assert.equal(reloaded.getEffects('axe', 'backstabFlick').secondaryEffects, null);
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-progression.js', 'utf8'), { window, document: { addEventListener() {} }, localStorage: { getItem: () => null } });
assert(window.CombatProgression.chooseSecondaryCondition('axe', 'backstabFlick', 'exhaustCutter'));
assert.equal(window.CombatProgression.getEffects('axe', 'backstabFlick').secondaryEffects.quickBonusAfflictions.bleedingHealth, 0.5);
assert.equal(window.CombatProgression.secondaryLevelState('axe', 'backstabFlick', 2), 'available');
const audit = window.CombatProgression;
learned.add('mercySpike');
assert(audit.chooseSecondaryCondition('axe', 'backstabFlick', 'mercySpike'));
assert.equal(audit.getEffects('axe', 'backstabFlick').secondaryEffects, null, 'donor switch does not inherit another track');
assert(audit.chooseSecondaryMastery('axe', 'backstabFlick', 1, 1));
assert(audit.chooseSecondaryCondition('axe', 'backstabFlick', 'exhaustCutter'));
assert.equal(audit.getEffects('axe', 'backstabFlick').secondaryEffects.quickBonusAfflictions.bleedingHealth, 0.5);
assert.equal(audit.getEffects('otherAxe', 'backstabFlick').secondaryEffects, null);
assert.equal(audit.getEffects('axe', 'mercySpike').secondaryEffects, null);
learned.delete('backstabFlick');
assert.equal(audit.getEffects('axe', 'backstabFlick').secondaryEffects, null, 'unlearned recipient cannot activate a donor track');
learned.add('backstabFlick');
rank = 4;
assert.equal(audit.getEffects('axe', 'backstabFlick').secondaryEffects, null);
rank = 5;
window.EnchantmentSystem = { getMasteryPowerMultiplier: () => 0 };
assert.equal(audit.getEffects('axe', 'backstabFlick').secondaryEffects, null, 'fully immundane mastery cannot trigger secondary-only procs');
delete window.EnchantmentSystem;
const trial2 = audit.beginPreview('axe', 'swingCombo', 5, 0, { demonstration: true });
assert(trial2);
assert.equal(audit.chooseSecondaryMastery('axe', 'backstabFlick', 2, 0), false, 'preview cannot mutate secondary purchases');
audit.endPreview(trial2);
console.log('Secondary mastery selection: rank gate, donor unlock, persistence, weapon isolation and removal passed.');
