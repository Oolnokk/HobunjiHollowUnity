#!/usr/bin/env node
'use strict';

// Exercise the real equipment snapshot and each service's eligible-item list.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const window = { setInterval: () => 0 };
const context = vm.createContext({ window, console });
const run = name => vm.runInContext(fs.readFileSync('docs/js/' + name + '.js', 'utf8'), context);
const worn = { uid: 'worn', cosmeticId: 'replica_bzabag_helm', materialKind: 'metal', metalKey: 'nativeCopper' };
const spare = { ...worn, uid: 'spare' };
const stowed = { ...worn, uid: 'stowed', archived: true };
const woodMask = { uid: 'mask', cosmeticId: 'woodMask', label: 'Wood mask' };
const duplicateMask = { ...woodMask, uid: 'spareMask' };
const gear = { tools: { spareBlade: true, wornBlade: true, dual: true, instrument: true, archived: true },
  clothing: { hat: worn, mask: woodMask, hood: stowed }, clothingItems: [spare, worn, stowed, duplicateMask, woodMask],
  archivedTools: { archived: true } };
const slots = { weapon: 'wornBlade', ranged: 'dual', instrument: 'instrument', axe: 'wornBlade', pick: 'archived' };
const def = (label, slots) => ({ label, slots, sprite: label + '.png', modular: true, metalKey: 'nativeCopper' });
const defs = { spareBlade: def('Spare', ['weapon']), wornBlade: def('Worn', ['weapon']), dual: def('Dual', ['weapon','ranged']),
  instrument: def('Instrument', ['instrument']), archived: def('Archived', ['weapon']) };
const deps = { getGearInventory: () => gear, equipmentSlots: slots, TOOL_ITEM_DEFS: defs, getPackClothing: () => [] };
run('equipment-panel');
window.EquipmentPanel.__test.setCrownTestDeps(deps);
const equipped = window.EquipmentPanel.equippedGearSnapshot();
assert.deepEqual([...equipped.toolKeys], ['wornBlade','dual','instrument'], 'duplicates and archived assignments never count as equipped');
assert.deepEqual([...equipped.clothingKeys], ['worn','mask'], 'worn identities, not cosmetic names, determine priority');
assert.equal(equipped.slots.pick, null);
assert.equal(slots.pick, 'archived', 'read-only snapshot does not alter assignments');

run('metal-armor-system');
run('metal-craft-shop');
window.MetalCraftShop.init(deps);
const smith = window.MetalCraftShop.__test.gearEntries();
const smithKeys = Array.from(smith, item => item.key);
assert(smithKeys.indexOf('tool:wornBlade') < smithKeys.indexOf('tool:spareBlade'));
assert(smithKeys.indexOf('armor:worn') < smithKeys.indexOf('armor:spare'));
assert(smithKeys.indexOf('armor:worn') < smithKeys.indexOf('tool:spareBlade'), 'worn armor also precedes unused tools');
assert(!smith.find(item => item.key === 'armor:stowed').equipped, 'stowed armor is not prioritized');

window.EnchantmentSystem = { rangedKey: key => 'ranged:' + key, itemKeyFor: key => key.replace(/^ranged:/, '') };
run('harlyao-relics');
window.HarlyaoRelics.init(deps);
const service = window.HarlyaoRelics.__test.enchantmentServiceChoices();
assert.deepEqual(Array.from(service.weapons).slice(0,2), ['wornBlade','ranged:dual']);
assert(!service.equipped.has('dual'), 'dual-use weapon only counts as equipped in its actual assigned mode');
slots.weapon = 'spareBlade';
slots.axe = null; // Remove the second assignment before treating the former weapon as unused.
assert.equal(window.HarlyaoRelics.__test.enchantmentServiceChoices().weapons[0], 'spareBlade', 'live assignment changes are picked up');
assert.equal(window.MetalCraftShop.__test.gearEntries()[0].key, 'tool:spareBlade');

window.ClothingWeavingSystem = {
  baseCosmeticId: item => item.cosmeticId,
  cosmeticConfig: async id => id === 'woodMask' ? { material: 'wood' } : null,
  resolveLayersForCosmetic: async () => [{paletteKey:'A'}],
};
run('wood-engraving');
window.WoodEngraving.init(deps);
(async () => {
  const pieces = await window.WoodEngraving.__test.stationPieces();
  const ids = Array.from(pieces, item => item.id);
  assert(ids.indexOf('clothing:mask') < ids.indexOf('clothing:spareMask'));
  assert(ids.indexOf('tool:instrument') < ids.indexOf('tool:wornBlade'));
  assert(ids.indexOf('clothing:mask') < ids.indexOf('tool:wornBlade'));
  assert.equal(new Set(ids).size, ids.length, 'no duplicates from worn and owned lists');
  assert.equal(pieces[0].id, 'tool:spareBlade');
  run('menu-panel-renderers');
  window.MenuPanelRenderers.register('shop', () => {});
  assert.equal(window.MenuPanelRenderers.renderEpoch('shop'), 0);
  window.MenuPanelRenderers.render('shop');
  assert.equal(window.MenuPanelRenderers.renderEpoch('shop'), 1);
  window.MenuPanelRenderers.render('shop');
  assert.equal(window.MenuPanelRenderers.renderEpoch('shop'), 2);
  console.log('Equipped-first smith, enchantment, and engraving candidates passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
