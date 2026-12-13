#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const abilityDefs = [
  ['exhaustCutter', 'Exhaustion Strike', 'quickAttack'],
  ['backstabFlick', 'Blindside Strike', 'quickAttack'],
  ['mercySpike', 'Mercy Strike', 'quickAttack'],
  ['opportunistJab', 'Opportunist Strike', 'quickAttack'],
  ['balanceBreaker', 'Balance Breaker', 'quickAttack'],
  ['crossStrike', 'Cross Strike', 'quickAttack'],
  ['groundingStrike', 'Grounding Strike', 'quickAttack'],
  ['momentumBreaker', 'Momentum Breaker', 'quickAttack'],
  ['retaliator', 'Retaliator', 'quickAttack'],
  ['reelingStrike', 'Reeling Strike', 'quickAttack'],
  ['crushingCorner', 'Crushing Corner', 'quickAttack'],
  ['bloodiedResolve', 'Bloodied Resolve', 'quickAttack'],
  ['counterShield', 'Counter Shield', 'defensiveHold'],
  ['blinkDodge', 'Blink Dodge', 'defensiveHold'],
  ['chargedBreaker', 'Charged Breaker', 'offensiveHold'],
  ['acceleratingFlurry', 'Accelerating Flurry', 'offensiveHold'],
]; // Mirrors every currently registered slottable combat technique.

const abilities = new Map(abilityDefs.map(([id, label, category]) => [id, { id, label, category }]));
let activeItem = null; // Used to simulate selecting a specific manual in the item arch.
let heldMode = 'item'; // Used to prove an Inventory Hold selection works even when the item arch is not the active held mode.
let manualHeldItem = null; // Used to simulate game.js's off-arch Inventory Hold selector.
const inventory = { gold: 999 };
const itemDefs = {};
const inventoryItems = [];
const loadoutState = {};
const noop = () => {};
let playerReady=null; // Capture the real character switch/load event.
const documentStub = { addEventListener: (name,fn)=>{if(name==='hobunjiPlayerReady')playerReady=fn;}, querySelector: () => null, getElementById: () => null };
const profile={characterId:'a',combatTechniqueUnlocks:[]};
let savedMeta=JSON.stringify({characters:[{id:'a'},{id:'b'}]}); // Simulated persistent storage across character switches.
const windowStub = {
  __hobunjiPlayerProfile:profile,
  Combat: {
    abilities: {
      get: id => abilities.get(id),
      listForCategories: cats => [...abilities.values()].filter(def => cats.includes(def.category)),
    },
    loadout: {
      getSlot: () => null, get: () => ({}), setSlot: () => true,
      serialize: () => JSON.parse(JSON.stringify(loadoutState)),
      load: value => { Object.keys(loadoutState).forEach(key => delete loadoutState[key]); Object.assign(loadoutState, value || {}); },
    },
    deps: { awardMotesOfProwess: noop, currentWeaponKey: () => 'bronzesword' },
  },
  CookingSystem: { init: noop },
  EquipmentPanel: { init: noop },
  HobunjiDrunkGameplayBridge: { getHeldItemAction: () => null, beginHeldItemAction: () => false, consumeHeldItemImmediate: () => false },
  dispatchEvent: noop,
};
const techniqueContext = vm.createContext({
  window: windowStub, document: documentStub, console,
  localStorage: { getItem: () => savedMeta, setItem: (_key,value)=>{savedMeta=value;} },
  requestAnimationFrame: fn => fn(), CustomEvent: function CustomEvent() {},
  Event: function Event() {}, MutationObserver: function MutationObserver() { this.observe = noop; },
});
vm.runInContext(fs.readFileSync('docs/js/combat/battle-tactics.js', 'utf8'), techniqueContext, { filename: 'battle-tactics.js' });
vm.runInContext(fs.readFileSync('docs/js/combat/technique-scrolls.js', 'utf8'), techniqueContext, { filename: 'technique-scrolls.js' });
windowStub.CookingSystem.init({
  inventory, ITEM_DEFS: itemDefs, inventoryItems,
  getHeldMode: () => heldMode, getActiveInventoryItem: () => activeItem,
  clampInventoryStack: noop, refreshItemScroll: noop, buildInventoryGrid: noop,
  refreshActionBar: noop, saveMemberWorldData: noop, showToast: noop,
});
windowStub.EquipmentPanel.init({
  inventory,
  getManualHeldItem: () => manualHeldItem,
  setManualHeldItem: value => { manualHeldItem = value; },
});

const manuals = windowStub.TechniqueScrolls.allManuals();
assert.equal(manuals.length, abilityDefs.length, 'every slottable combat ability has exactly one specific manual');
assert.equal(new Set(manuals.map(manual => manual.key)).size, manuals.length, 'manual inventory keys are unique');
for (const manual of manuals) {
  assert.equal(itemDefs[manual.key].combatManualAbilityId, manual.abilityId, `${manual.label} targets its exact ability`);
}
const scrollApi = windowStub.TechniqueScrolls; // Real scroll registry and weighted outcome eligibility, not a stub.
for (const tier of [1, 2, 3]) assert.equal(scrollApi.hasUnlearnedTechniqueForTier(tier), true);
assert.equal(scrollApi.hasUnlearnedTechniqueForTier(99), false);
const targetManual = windowStub.TechniqueScrolls.manualForAbility('blinkDodge');
inventory[targetManual.key] = 1;
activeItem = itemDefs[targetManual.key];
activeItem.key = targetManual.key;
assert.equal(windowStub.TechniqueScrolls.consumeManual(), true, 'reading a wheel-selected manual succeeds');
assert.equal(inventory[targetManual.key], 0, 'reading consumes one manual');
assert.equal(windowStub.TechniqueScrolls.isUnlocked('blinkDodge'), true, 'reading unlocks the exact ability');
assert.equal(windowStub.TechniqueScrolls.consumeManual(), false, 'an empty manual stack cannot be read again');

const heldManual = windowStub.TechniqueScrolls.manualForAbility('counterShield');
inventory[heldManual.key] = 1;
activeItem = null;
heldMode = 'tool';
manualHeldItem = { kind: 'bagItem', key: heldManual.key };
const heldAction = windowStub.HobunjiDrunkGameplayBridge.getHeldItemAction(); // Used to exercise the same Item Action path the game uses after pressing Hold in Inventory.
assert.equal(heldAction?.action, 'consume_held_item', 'Inventory Hold exposes the combat manual Item Action while the item arch is inactive');
assert.match(heldAction?.label || '', /Read Counter Shield Combat Manual/, 'Inventory Hold resolves the exact off-arch manual');
assert.equal(windowStub.TechniqueScrolls.getDebug().resolvedHeldBagKey, heldManual.key, 'mobile debug reports the manually held off-arch stack');
assert.equal(windowStub.HobunjiDrunkGameplayBridge.consumeHeldItemImmediate(), true, 'the action arch immediate dispatcher reads a manual selected through Inventory Hold');
assert.equal(inventory[heldManual.key], 0, 'reading a held off-arch manual consumes one manual');
assert.equal(windowStub.TechniqueScrolls.isUnlocked('counterShield'), true, 'the held off-arch manual unlocks its exact ability');
assert.equal(manualHeldItem, null, 'consuming the last manually held copy clears the Hold selector');
heldMode = 'item';

const scroll = windowStub.TechniqueScrolls.SCROLLS[1]; // Used to prove ordinary wheel-selected technique scrolls share the same immediate action route as combat manuals.
inventory[scroll.key] = 1;
activeItem = { ...itemDefs[scroll.key], key: scroll.key };
const scrollAction = windowStub.HobunjiDrunkGameplayBridge.getHeldItemAction();
assert.match(scrollAction?.label || '', /^Read Tier 1 Technique Scroll$/, 'a held technique scroll exposes Read on the action arch');
assert.equal(windowStub.HobunjiDrunkGameplayBridge.consumeHeldItemImmediate(), true, 'the action arch immediate dispatcher reads a technique scroll');
assert.equal(inventory[scroll.key], 0, 'reading through the immediate dispatcher consumes the technique scroll');
for (const [id] of abilityDefs) scrollApi.unlockAbility(id, 'test');
for (const tier of [1, 2, 3]) assert.equal(scrollApi.hasUnlearnedTechniqueForTier(tier), false, 'fully learned tiers stop glowing');

// Real Item Action bridge and persisted, character-specific tactic unlocks.
const tacticItems=windowStub.BattleTactics.UNLOCK_ITEMS;
const gear={};
windowStub.BattleTactics.init({getGearInventory:()=>gear});
for(const [id,item] of Object.entries(tacticItems)){
  assert.equal(scrollApi.isBattleTacticUnlocked(id),false);
  assert.equal(windowStub.BattleTactics.assign(id),false,'unlearned tactic cannot be equipped');
  assert.equal(itemDefs[item.key].battleTacticUnlock,id);
  assert.equal(itemDefs[item.key].cat,'scroll');
  inventory[item.key]=2;activeItem={key:item.key};
  const action=windowStub.HobunjiDrunkGameplayBridge.getHeldItemAction();
  assert.equal(action.label,item.verb+' '+item.label);
  if(id==='flaskHolster'){
    activeItem=null;
    assert.equal(scrollApi.consumeBattleTacticItem(item.key),true,'direct inventory use does not require a held item');
    activeItem={key:item.key};
  }else assert.equal(windowStub.HobunjiDrunkGameplayBridge.consumeHeldItemImmediate(),true);
  assert.equal(inventory[item.key],1);
  assert.equal(scrollApi.isBattleTacticUnlocked(id),true);
  assert.equal(windowStub.BattleTactics.assign(id),true);
  assert.equal(windowStub.HobunjiDrunkGameplayBridge.consumeHeldItemImmediate(),false,'duplicate item is not wasted');
  assert.equal(inventory[item.key],1);
}
assert.equal(scrollApi.allManuals().length,abilityDefs.length,'unique tactics do not enter manual pool');
const learnedA=JSON.parse(savedMeta).characters.find(ch=>ch.id==='a').combatTechniqueUnlocks;
assert.ok(Object.keys(tacticItems).every(id=>learnedA.includes('battleTactic:'+id)));
windowStub.__hobunjiPlayerProfile={characterId:'b'};playerReady({detail:windowStub.__hobunjiPlayerProfile});
assert.equal(scrollApi.isBattleTacticUnlocked('vault'),false);
assert.equal(windowStub.BattleTactics.selected(),null);
windowStub.__hobunjiPlayerProfile={characterId:'a',combatTechniqueUnlocks:learnedA};playerReady({detail:windowStub.__hobunjiPlayerProfile});
assert.equal(scrollApi.isBattleTacticUnlocked('vault'),true);
assert.equal(windowStub.BattleTactics.assign('hook'),true,'Hook unlock restores with the original character');
activeItem=null;
assert.equal(windowStub.HobunjiDrunkGameplayBridge.getHeldItemAction(),null,'empty held stack falls through');
const lootConfig = JSON.parse(fs.readFileSync('docs/config/loot/loot-pools.json', 'utf8'));
const manualLoot = lootConfig.pools.treasureChest.entries.find(entry => entry.id === 'combatManual');
assert(manualLoot && manualLoot.chance > 0 && manualLoot.chance <= 0.1, 'treasure/Gullet manual chance is rare');
const shopConfig = JSON.parse(fs.readFileSync('docs/config/shops/shop-stock.json', 'utf8'));
const trapGoods=shopConfig.shops.generalStoreWares.goods.find(entry=>entry.key===tacticItems.beastTrap.key);
assert.equal(trapGoods.gives[tacticItems.beastTrap.key],1);
const holsterGoods=shopConfig.shops.kunjiPotionWares.goods.find(entry=>entry.key===tacticItems.flaskHolster.key);
assert.equal(holsterGoods.gives[tacticItems.flaskHolster.key],1);
assert.ok(!shopConfig.shops.generalStoreWares.goods.some(entry=>entry.key===tacticItems.flaskHolster.key));
assert.ok(!shopConfig.shops.jubmirWares.goods.some(entry=>Object.values(tacticItems).some(item=>entry.key===item.key)));
const shopManuals = shopConfig.shops.jubmirWares.goods.filter(entry => entry.abilityId);
assert.deepEqual(new Set(shopManuals.map(entry => entry.abilityId)), new Set(abilityDefs.map(([id]) => id)), 'Jubmir commonly stocks every specific manual');

const overrideSource = fs.readFileSync('docs/js/local-db-overrides.js', 'utf8');
const scheduleOverrides = JSON.parse(fs.readFileSync('docs/config/npcs/schedule-overrides.json', 'utf8'));
const overrideWindow = {};
vm.runInNewContext(overrideSource, {
  window: overrideWindow, console,
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  fetch: async () => { throw new Error('not used'); },
}, { filename: 'local-db-overrides.js' });
const composed = overrideWindow.LocalDBOverrides.applyNpcScheduleOverrides({ npcs: [{
  id: 'jubmir', agenda: [{ id: 'old-always-present' }],
  scheduleHooks: { defaultStationId: 'station_inn_dorm_bed', rules: [{ from: '09:00', to: '17:00' }] },
}] }, scheduleOverrides);
const jubmir = composed.npcs[0];
assert.equal(jubmir.agenda.length, 0, 'free-time planner cannot keep Jubmir present outside visits');
assert.equal(jubmir.scheduleHooks.defaultStationId, undefined, 'an inn fallback cannot spawn Jubmir outside visits');
assert.deepEqual(JSON.parse(JSON.stringify(jubmir.visitorPresence.entrance)), { mapId: 'map_hobunji_town', c: 30, r: 48, label: 'Southern Cloud Forest entrance' });

let weekday = 'Hronu'; // Used to drive the real recurring visitor resolver across arrival and departure boundaries.
let hour = 10.5; // Used with weekday to simulate game calendar time.
const walkers = [];
const schedulingWindow = {
  CalendarSystem: { currentWeekdayName: () => weekday, getHour: () => hour },
  NpcActivityPlanner: null,
};
const schedulingContext = vm.createContext({ window: schedulingWindow, console });
vm.runInContext(fs.readFileSync('docs/js/npc-scheduling.js', 'utf8'), schedulingContext, { filename: 'npc-scheduling.js' });
schedulingWindow.NpcScheduling.init({
  npcWalkers: walkers, normalizeNpcArea: area => area === 'map_hobunji_town' ? 'town' : area,
  getCurrentArea: () => 'town', getWorldNpcPaths: () => [], getSharedSchedules: () => [],
  isBuildingArea: () => false, buildingScenes: new Map(), loadBuildingScene: noop,
  getDecorativeFurnitureKeyByItemKey: () => '', decorativeFurnitureDefs: {},
});
assert.equal(schedulingWindow.NpcScheduling.resolveNpcScheduleTarget(jubmir), null, 'Jubmir is absent before Monday afternoon');
hour = 11;
let target = schedulingWindow.NpcScheduling.resolveNpcScheduleTarget(jubmir);
assert.equal(target.visitorArrival, true, 'Jubmir spawns at the entrance at Monday-afternoon arrival');
assert.deepEqual([target.area, target.c, target.r], ['town', 30, 48]);
walkers.push({ rec: jubmir, area: 'town' });
weekday = 'Kruru'; hour = 10.5;
assert.equal(schedulingWindow.NpcScheduling.getVisitorPresence(jubmir).active, true, 'Jubmir remains through Tuesday morning');
hour = 11;
target = schedulingWindow.NpcScheduling.resolveNpcScheduleTarget(jubmir);
assert.equal(target.visitorDeparture, true, 'Jubmir starts departure when Tuesday morning ends');
weekday = 'Tothu'; hour = 11;
assert.equal(schedulingWindow.NpcScheduling.getVisitorPresence(jubmir).active, true, 'Friday-afternoon visit activates');
weekday = 'Uung'; hour = 11;
assert.equal(schedulingWindow.NpcScheduling.getVisitorPresence(jubmir).active, false, 'Saturday-morning visit ends at 11:00');

const wildTreasure = fs.readFileSync('docs/js/wild-treasure.js', 'utf8');
const fishingEvents = fs.readFileSync('docs/js/fishing-events.js', 'utf8');
assert.match(wildTreasure, /combatManualKey[\s\S]*?rollManualKey/, 'buried chests roll and carry combat manuals');
assert.match(fishingEvents, /rollTreasureBundle\?\.\(gulletState\.tier \|\| 1, 'gulletFish'\)/, 'live fishing explicitly identifies the Gullet-only reward source');
assert.match(fishingEvents, /rollTreasureBundle[\s\S]*?grantTreasureBundle/, 'Gullet Fish uses the shared treasure bundle and grant authority, including combat manuals');

console.log('combat manual, technique-scroll action, and Jubmir visit tests passed');
