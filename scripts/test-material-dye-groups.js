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
let deferredSaves = 0; // Kills must schedule a save even if no corpse is looted.
const deps = { inventory, ITEM_DEFS, inventoryItems, random: () => 0, getGearInventory: () => gear, saveGearInventory() {}, scheduleMemberSave: () => deferredSaves++ };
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
  assert.equal(groups.palette(group).length,group==='varnish'?23:8);
  assert.equal(groups.palette(group).filter(x=>x.acquisition==='starter').length,1);
  assert.ok(gear.dyeCollection.includes(groups.defaultFor(group).id));
}
assert.equal(config.mysteryPools.some(p=>p.group),false);
// Every farm wood finish (these color the farm shingles) and shingle-palette color has an exact varnish.
for (const file of ['docs/config/farm-specializations.js','docs/js/foliage-generator.js']) vm.runInContext(fs.readFileSync(file,'utf8'),context);
const varnishHexes = new Set(groups.palette('varnish').map(x=>x.hex.toLowerCase()));
for (const [name,hex] of [
  ...window.FARM_SPECIALIZATIONS_CONFIG.palettes.wood,
  ...window.FoliageGenerator.surfaceMaterialPalette().map(x=>[x.name,x.color])
]) assert.ok(varnishHexes.has(hex.toLowerCase()), 'missing varnish for '+name+' '+hex);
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
assert.equal(roster.appliedDyes.HAT,'dye:CLOTH:pure_blue','authored source is immutable');
const absent = {id:'npc-no-dye',equippedCosmetics:['appearance::hat::bowlkasa']};
assert.equal(groups.normalizeRoster(absent).appliedDyes.HAT,groups.normalizeRoster(absent).appliedDyes.HAT,'missing colors resolve deterministically');
const mixed = {equippedCosmetics:['appearance::hat::riverlandskasa_low','appearance::hat::basic_headband'],appliedDyes:{HAT:'dye:CLOTH:pure_blue'}};
assert.equal(groups.normalizeRoster(mixed).appliedDyes.HAT,mixed.appliedDyes.HAT,'legacy duplicate hats obey catalog-first portrait selection');
const incompatible = {cosmeticId:'festivalmask_grehlr',colorA:{dyeId:'dye:CLOTH:pure_red'},colorB:{dyeId:'dye:VARNISH:honey'},colorC:{dyeId:'dye:FIBER:golden'}};
assert.equal(groups.normalizeItem(incompatible),true);
assert.equal(dye.getById(incompatible.colorA.dyeId).group,'varnish');
assert.equal(dye.getById(incompatible.colorB.dyeId).group,'cloth');
assert.equal(dye.getById(incompatible.colorC.dyeId).group,'cloth');
assert.equal(groups.normalizeItem(incompatible),false,'all repaired channels stay stable');
const legacyColor = {cosmeticId:'appearance::hat::bowlkasa',colorA:{dyeId:'dye:CLOTH:red'}};
assert.equal(groups.normalizeItem(legacyColor),true);
assert.ok(legacyColor.colorA.hex);
const initialCloth = {cosmeticId:'tankan_tunic',colorA:{hex:'#ff0000'}};
assert.equal(groups.normalizeItem(initialCloth),false,'ordinary custom cloth colors remain untouched');
const replaced = groups.normalizeRoster({equippedCosmetics:['tankan_tunic'],cosmeticSlots:{tankan_tunic:'torso'},appliedDyes:{TORSO:'dye:LEATHER:tan'}});
assert.equal(dye.getById(replaced.appliedDyes.TORSO).group,'cloth');
window.HobunjiActivityEvents.emit('tree_felled');
window.HobunjiActivityEvents.emit('crop_harvested');
window.HobunjiActivityEvents.emit('wild_plant_picked');
window.HobunjiActivityEvents.emit('herb_picked');
// Real game.js wildlife shape: creatureKey lives on the actor, not its def.
const events = window.HobunjiActivityEvents;
window.PlayerDowned = { isTeamKill: actor => actor.teamKill === true };
events.emitCreatureKilled({creatureKey:'gar-wolf',def:{label:'Gar-wolf'},teamKill:true});
events.emitCreatureKilled({creatureKey:'gar-wolf',def:{label:'Gar-wolf'},teamKill:false});
events.emitCreatureKilled({creatureKey:'bandit',isBandit:true,teamKill:true});
events.emitCreatureKilled({creatureKey:'tribe',isTribeHunter:true,teamKill:true});
events.emitCreatureKilled({creatureKey:'rootledoot',rootledoot:true,teamKill:true});
events.emitCreatureKilled({creatureKey:'dabinggi-hound',isCompanion:true,teamKill:true});
assert.equal(deferredSaves,1,'only an eligible animal reward schedules persistence');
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
window.InventoryStacks = { MAX_TOTAL: 1 };
events.emit('tree_felled');
assert.equal(inventory.mysteryDyeVarnish,1,'full bag does not exceed stack capacity');
window.InventoryStacks.MAX_TOTAL = 999;
const chance = config.materialDropChances.tree_felled;
config.materialDropChances.tree_felled = 0;
events.emit('tree_felled');
assert.equal(inventory.mysteryDyeVarnish,1,'disabled drop source never awards');
config.materialDropChances.tree_felled = chance;
assert.ok(dye.ownedByHue([],'fiber').every(section=>section.dyes.every(shade=>shade.group==='fiber')));
assert.ok(dye.ownedByHue([],'cloth').every(section=>section.dyes.every(shade=>shade.group==='cloth')));
console.log('Material palette, migration, rewards and collection tests passed');
