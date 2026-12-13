'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const window = {};
const context = vm.createContext({ window, console });
for (const file of ['docs/config/scratchbones-config.js','docs/js/activity-events.js','docs/js/dye-system.js']) vm.runInContext(fs.readFileSync(file,'utf8'),context);
const groups = window.ClothingDyeGroups, dye = window.DyeSystem;
const config = window.SCRATCHBONES_CONFIG.game.dyes;
const inventory = {}, ITEM_DEFS = {}, inventoryItems = [], gear = { dyeCollection: [] };
const deps = { inventory, ITEM_DEFS, inventoryItems, random: () => 0, getGearInventory: () => gear, saveGearInventory() {} };
dye.init(deps); dye.ensureCollection();
for (const [id, group] of [
  ['festivalmask_gar-wolf','varnish'], ['hachutu_binding_mask_ii','varnish'],
  ['appearance::hat::bowlkasa','varnish'], ['appearance::Kenkari_F::kenk_bowlkasa','varnish'],
  ['appearance::hat::riverlandskasa_tight','fiber'], ['appearance::Kenkari_M::kenk_riverlandskasa_low','fiber'],
  ['appearance::hat::leather_headband','leather'], ['bandolier1','leather'], ['rugged_poncho','cloth']
]) {
  assert.equal(groups.groupFor(id,'A'),group);
  assert.equal(groups.groupFor(id,'B'),'cloth');
  assert.equal(groups.groupFor(id,'C'),'cloth');
}
for (const group of ['varnish','fiber','leather']) {
  assert.equal(groups.palette(group).length,8);
  assert.equal(groups.palette(group).filter(x=>x.acquisition==='starter').length,1);
  assert.ok(gear.dyeCollection.includes(groups.defaultFor(group).id));
}
assert.equal(config.mysteryPools.some(p=>p.group),false);
const legacy = { cosmeticId:'bandolier1', colorA:{dyeId:'dye:CLOTH:pure_blue'} };
assert.equal(groups.normalizeItem(legacy),true);
assert.equal(dye.getById(legacy.colorA.dyeId).group,'leather');
assert.equal(groups.normalizeItem(legacy),false);
const roster = { id:'npc-a', equippedCosmetics:['appearance::hat::riverlandskasa_low','bandolier1','rugged_poncho'], appliedDyes:{HAT:'dye:CLOTH:pure_blue',TORSO:'dye:CLOTH:pure_red',CLOTH:'dye:CLOTH:pure_blue'} };
const normalized = groups.normalizeRoster(roster);
assert.equal(dye.getById(normalized.appliedDyes.HAT).group,'fiber');
assert.equal(dye.getById(normalized.appliedDyes.TORSO).group,'leather');
assert.equal(normalized.appliedDyes.CLOTH,roster.appliedDyes.CLOTH);
assert.equal(groups.normalizeRoster(normalized),normalized);
const replaced = groups.normalizeRoster({equippedCosmetics:['tankan_tunic'],cosmeticSlots:{tankan_tunic:'torso'},appliedDyes:{TORSO:'dye:LEATHER:tan'}});
assert.equal(dye.getById(replaced.appliedDyes.TORSO).group,'cloth');
window.HobunjiActivityEvents.emit('tree_felled');
window.HobunjiActivityEvents.emit('crop_harvested');
window.HobunjiActivityEvents.emit('wild_plant_picked');
window.HobunjiActivityEvents.emit('herb_picked');
window.HobunjiActivityEvents.emit('creature_killed',{creatureKey:'gar-wolf',isAnimal:true});
window.HobunjiActivityEvents.emit('creature_killed',{creatureKey:'bandit',isBandit:true});
assert.equal(inventory.mysteryDyeVarnish,1);
assert.equal(inventory.mysteryDyeFiber,3);
assert.equal(inventory.mysteryDyeLeather,1);
const used = dye.useMysteryDye('mysteryDyeVarnish');
assert.equal(used.ok,true);
assert.equal(dye.getById(used.dyeId).group,'varnish');
assert.equal(inventory.mysteryDyeVarnish,0);
for (const shade of groups.palette('fiber')) dye.unlock(shade.id);
assert.equal(dye.useMysteryDye('mysteryDyeFiber').ok,false);
assert.equal(inventory.mysteryDyeFiber,3);
dye.init(deps);
window.HobunjiActivityEvents.emit('tree_felled');
assert.equal(inventory.mysteryDyeVarnish,1,'reinitializing cannot duplicate event listeners');
assert.ok(dye.ownedByHue([],'fiber').every(section=>section.dyes.every(shade=>shade.group==='fiber')));
assert.ok(dye.ownedByHue([],'cloth').every(section=>section.dyes.every(shade=>shade.group==='cloth')));
console.log('Material palette, migration, rewards and collection tests passed');
