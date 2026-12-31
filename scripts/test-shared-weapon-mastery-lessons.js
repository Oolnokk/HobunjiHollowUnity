'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const listeners = {}; // Simulates profile switching.
let spent = 0; // A retired purchase must not charge a replacement.
const window = {
  Combat: { deps: {
    weaponDamageTypeForTool: key => key === 'club' ? 'blunt' : 'sharp',
    toolMasteryLevel: () => 5,
    spendMotesOfProwess: () => { spent++; return true; },
  }, quickAttackData: { TECHNIQUES: { exhaustCutter: { condKey: 'exhausted' }, backstabFlick: { condKey: 'blindside' } } } },
  TechniqueScrolls: { isUnlocked: () => true },
  dispatchEvent() {},
};
const context = vm.createContext({ window, document: { addEventListener(name, fn) { listeners[name] = fn; } }, CustomEvent: class {} });
const run = file => vm.runInContext(fs.readFileSync(file, 'utf8'), context);
run('docs/js/combat/combat-progression.js');
const api = window.CombatProgression;
const items = { ITEM_DEFS: {}, inventoryItems: [], inventory: {} };
api.registerItems(items);
const load = profile => { window.__hobunjiPlayerProfile = profile; listeners.hobunjiPlayerReady({ detail: profile }); };
const lunge = 'stat_lungeMul_0p2';
const scent = 'aff_scentMarkedHealth_0p55';
const retired = ['aff_shatteredStamina_0p4675', 'aff_shatteredStamina_0p385'];
const catalog = api.getEffectCatalog();

for (const entry of catalog) {
  assert.match(entry.label, /^[A-Za-z]/, 'descriptive name, not a numerical label');
  assert.ok(entry.numericLabel, 'lesson retains numeric effect text');
  if (entry.id.startsWith('aff_shatteredStamina')) assert.deepEqual(Array.from(entry.types), ['blunt']);
  if (entry.types.length !== 2) continue;
  for (let rank = 1; rank <= 5; rank++) for (const form of ['tablet', 'scroll']) {
    const key = api.itemKey('sharp', rank, entry.id, form);
    assert.equal(api.itemKey('blunt', rank, entry.id, form), key);
    assert.equal(items.ITEM_DEFS[key].masteryUnlock.type, 'shared');
    assert.equal(items.ITEM_DEFS[key.replace(':shared:', ':sharp:')].masteryUnlock.type, 'shared', 'saved sharp literature still teaches the shared lesson');
    assert.equal(items.ITEM_DEFS[key.replace(':shared:', ':blunt:')].masteryUnlock.type, 'shared', 'saved blunt literature still teaches the shared lesson');
  }
}
for (const ability of ['swingCombo', 'pokeCombo', 'chargedBreaker', 'acceleratingFlurry', 'exhaustCutter', 'swingComboFinisher', 'pokeComboFinisher']) {
  for (const row of api.getTree(ability, 'blunt')) assert.equal(row.find(o => o.effectId === lunge)?.stat.lungeMul, .2);
}
assert(!api.getTree('counterShield', 'blunt').flat().some(o => o.effectId === lunge), 'do not add lunge to abilities that did not support it');
for (const row of api.getTree('exhaustCutter', 'sharp')) assert(!row.some(o => retired.includes(o.effectId)));
for (const id of retired) {
  assert(!catalog.some(o => o.id === id));
  assert.equal(items.ITEM_DEFS['masteryTablet:sharp:3:'+id].masteryUnlock, undefined);
}

load({ masteryEffectUnlocks: [] });
const oldSharp = 'masteryScroll:sharp:1:'+lunge;
const oldBlunt = 'masteryScroll:blunt:1:'+lunge;
const bluntIndex = api.getTree('swingCombo', 'blunt')[0].findIndex(o => o.effectId === lunge);
items.inventory[oldSharp] = 1;
items.inventory[oldBlunt] = 1;
assert.equal(api.isOptionDiscovered('club', 'swingCombo', 1, bluntIndex), true);
assert.equal(api.isOptionUnlocked('club', 'swingCombo', 1, bluntIndex), false);
assert.equal(api.readMasteryItem(oldSharp), true);
assert.equal(api.hasEffectUnlock('blunt', 1, lunge), true);
assert.equal(api.hasEffectUnlock('sharp', 1, lunge), true);
assert.equal(api.hasEffectUnlock('blunt', 2, lunge), false, 'ranks remain independently learned');
assert.equal(api.readMasteryItem(oldBlunt), false, 'do not spend a duplicate associated with the other family');
assert.equal(items.inventory[oldBlunt], 1);
assert.equal(api.choose('club', 'swingCombo', 1, bluntIndex), true);
assert(Math.abs(api.getEffects('club', 'swingCombo').stats.lungeMul - .2) < 1e-12);
const range = 'stat_rangeMul_0p12';
items.inventory[api.itemKey('sharp', 1, range)] = 1;
assert(api.readMasteryItem(api.itemKey('sharp', 1, range)));
assert.equal(api.hasEffectUnlock('blunt', 1, range), false, 'exclusive lessons do not cross damage families');

const migrated = { masteryEffectUnlocks: ['blunt:2:'+scent, 'sharp:2:'+scent, 'sharp:3:'+retired[0]], abilityProgression: {
  axe: { exhaustCutter: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    backstabFlick: { 1: 0, secondaryQuickAttack: 'exhaustCutter', secondaryMasteries: { exhaustCutter: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } } } },
} };
load(migrated);
assert.deepEqual(Array.from(migrated.masteryEffectUnlocks), ['shared:2:'+scent]);
assert(api.hasEffectUnlock('sharp', 2, scent) && api.hasEffectUnlock('blunt', 2, scent));
assert.equal(api.getChosenOption('axe', 'exhaustCutter', 3), null);
assert.equal(api.getChosenOption('axe', 'exhaustCutter', 5), null);
assert.equal(api.getChosenOption('axe', 'exhaustCutter', 4).quickBonusAfflictions.infectedStamina, .36);
assert.equal(api.getUnlockedLevel('axe', 'exhaustCutter'), 5);
assert.equal(api.getEffects('axe', 'exhaustCutter').quickBonusAfflictions.shatteredStamina, undefined);
assert.equal(api.selectionCost('axe', 'exhaustCutter', 3), 0);
assert.equal(api.secondarySelectionCost('axe', 'backstabFlick', 3), 0);
assert.equal(api.secondaryLevelState('axe', 'backstabFlick', 5), 'chosen');
const before = spent;
assert(api.choose('axe', 'exhaustCutter', 3, 0));
assert(api.chooseSecondaryMastery('axe', 'backstabFlick', 3, 0));
assert.equal(spent, before);
assert.equal(api.selectionCost('axe', 'exhaustCutter', 3), 3, 'only a retired selection can be replaced for free');

run('docs/js/combat/npc-combat-profiles.js');
const npc = window.NpcCombatProfiles.resolve({ id: 'old-npc', combatProfile: { enabled: true, weaponKey: 'axe', weaponMastery: 5, loadout: { tap1: 'swingCombo', tap2: 'exhaustCutter' }, masteries: { exhaustCutter: [0,0,0,0,0] } } }, { axe: { slots: ['weapon'], dmgType: 'sharp' } });
assert.equal(npc.effects.exhaustCutter.quickBonusAfflictions.shatteredStamina, undefined);
assert(npc.effects.exhaustCutter.quickBonusAfflictions.infectedStamina > 0);
console.log('Shared weapon lessons, descriptive names, typed afflictions, retired primary/secondary selections and NPC migration passed.');
