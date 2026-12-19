#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function source(relativePath) {
  return fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
}

const game = source('docs/game.js');
const actionPromptUi = source('docs/js/world-action-input-claims.js'); // Item-button classification is part of canonical input policy.
const alcohol = source('docs/js/alcohol-gameplay-bridge.js');
const inventoryMetadata = source('docs/js/inventory-action-metadata-bridge.js');
const controls = source('docs/config/scratchbones-config.js');
const combat = source('docs/js/combat/combat-core.js');
const loader = source('docs/js/combat/combat-config-loader.js');
// Mobile Pixel Probe diagnostics expose the populated action-arch slots.
const pixelProbe = source('docs/js/pixel-probe.js');

assert.doesNotMatch(alcohol, /\['Space', 'Enter', 'KeyE'\]/,
  'consumption must not intercept literal desktop keys');
assert.doesNotMatch(alcohol, /btn\(\?:Item\)\?Action\[1-5\][\s\S]{0,200}beginHeldItemAction/,
  'consumption must not intercept action-button pointer events outside normal dispatch');
assert.match(alcohol, /getHeldItemAction[\s\S]*?action: 'consume_held_item'/,
  'the alcohol bridge exposes a semantic consumable action');
assert.match(alcohol, /holdToCommit: held\.kind === 'drink' \|\| held\.kind === 'food'/,
  'only food/drink route through the hold controller — raw reagents and recipe scrolls stay immediate');
assert.match(alcohol, /const heldMode = itemDeps\?\.getHeldMode\?\.\(\);[\s\S]*?heldMode !== 'item'/,
  'consumable eligibility uses synchronous held mode instead of waiting for a rendered plane');
assert.match(alcohol, /function beginHeldItemAction\(\)[\s\S]*?window\.HeldItemActionInput\.begin\(key, descriptor\)/,
  'pressing a held food/drink action begins the shared hold controller rather than consuming immediately');
assert.match(alcohol, /function consumeHeldItemImmediate\(\)[\s\S]*?commitHeldConsumable\(held\.key\)/,
  'the immediate path is kept only as a compatibility fallback for non-held/programmatic dispatch');

assert.match(game, /getHeldItemAction\?\.\(\);\s*if \(!flaskActions\.length && consumeAction\) btns\.unshift\(consumeAction\);/,
  'a held consumable occupies item action slot 1');
assert.match(game, /if \(item && item\.seedFor\)[\s\S]{0,500}?const plantAct\s*=\s*'plant_' \+ cropName;[\s\S]{0,500}?btns\.push\(/,
  'every selected seedFor entry routes through the generic numbered plant action');
assert.doesNotMatch(game, /action: 'consume_food_item'/, 'cooked meals never expose an independent immediate action that bypasses the shared held action');
assert.match(game, /activeAction === 'consume_food_item'[\s\S]{0,500}?HobunjiDrunkGameplayBridge\?\.consumeHeldItemImmediate\?\.\(/,
  'stale cooked-food action IDs still respect the shared held-consumption owner');
const itemButtonClassifier = actionPromptUi.match(/const isItemButton = b =>([\s\S]*?);/)?.[0]; // Executes the shipped action packing policy.
assert(itemButtonClassifier);
const classifyItem = vm.runInNewContext(`(() => { ${itemButtonClassifier} return isItemButton; })()`); // Uses the actual predicate to cover contextual harvest versus held item actions.
for (const action of ['consume_held_item', 'consume_food_item', 'plant_turnip', 'place_chair', 'spawn_chicken']) {
  assert.equal(classifyItem({ action }), true, `${action} stays in the held-item slots`);
}
assert.equal(classifyItem({ action: 'harvest', inputAction: 'action1' }), false, 'ripe crop harvest uses primary world Action 1');

assert.match(game, /window\.FarmCrates\?\.init\(\{[\s\S]*?getHeldMode: \(\) => heldMode/,
  'the consumable bridge receives the current semantic held mode');
assert.match(game, /const actionButtonKey = btns\.map[\s\S]*?\|\$\{actionButtonKey\}\|\$\{window\.GameplayInputRouter\?\.getArchRevision\?\.\(\) \?\? 0\}`/,
  'the action-bar cache invalidates for both dynamic item actions and visible contextual-arch claims');
// Normal held-item input (touch/desktop-keyboard-via-router/controller/direct
// mouse click) no longer mutates on the first dispatch edge — it is claimed
// by the generic held-item hold controller on press and only commits once,
// at the drink-style animation's strike frame. useActiveAction's own
// consume_held_item branch survives only as an immediate compatibility
// fallback for a caller with no natural press/release pairing.
assert.match(game, /activeAction === 'consume_held_item'[\s\S]{0,60}Compatibility fallback only[\s\S]{0,400}?consumeHeldItemImmediate\?\.\(\)/,
  'the immediate dispatcher only ever runs as a documented fallback, not the primary path');
assert.match(game, /function beginHeldItemActionDescriptor\(action\)[\s\S]*?beginHeldItemAction[\s\S]*?beginHeldProcessorInsertion/,
  'a single generic dispatch point decides which hold-controller descriptor a holdToCommit action begins');
assert.match(game, /function isHoldToCommitAction\(action\)[\s\S]*?holdToCommit/,
  'holdToCommit eligibility is read from whichever button currently occupies the pressed slot');
assert.match(game, /isHoldToCommitAction\(act\)[\s\S]*?_heldItemPress = beginHeldItemActionDescriptor\(act\)/,
  'the mobile/desktop action-button pointer path claims a holdToCommit press before it can fall through to immediate dispatch');
assert.match(game, /else if \(_heldItemPress\)\s*\{[\s\S]*?else window\.HeldItemActionInput\?\.release\(\);/,
  'releasing a claimed action-button press resolves through the hold controller instead of firing immediately');
const numberedActionStart = game.indexOf('const actionSlot = '); // The real numbered physical-action dispatcher.
assert(numberedActionStart >= 0);
const numberedAction = game.slice(numberedActionStart, game.indexOf("if (actionId === 'dodge') { performContextAction(); return; }", numberedActionStart));
assert.match(numberedAction, /if \(btn\?\.holdToCommit && btn\.allowed !== false\)[\s\S]*?beginHeldItemActionDescriptor\(btn\.action\)[\s\S]*?heldItemActionPresses\.add\(actionId\)/,
  'controller press/release for a holdToCommit slot routes through the hold controller too');
assert.match(game, /heldItemActionPresses\.delete\(actionId\)[\s\S]{0,60}window\.HeldItemActionInput\?\.release\(\)/,
  'a controller release only resolves the hold controller for the exact action that began it');
assert.match(game, /\^action\(\\d\+\)\$[\s\S]*?runActionButtonAtSlot/,
  'configurable action bindings continue to route by semantic slot');

// Processor insertion (obj_process_<furnitureKey>) shares the same
// press/hold/cancel/arm/release contract instead of firing on tap.
assert.match(game, /holdToCommit: allowed,/,
  'a processor insertion button is marked holdToCommit; collection/aging buttons are not');
assert.match(game, /heldMode === 'item' \? getActiveInventoryItem\(\) : null;[\s\S]{0,200}getProcessingOutputs/,
  'processor eligibility requires the ingredient to actually be the held item, not merely the selected stack');
assert.match(game, /if \(heldMode !== 'item'\) return \{ ok: false, message: def\.name \+ ' needs a held ingredient\.' \};/,
  'the processor mutation gate itself re-checks held-not-merely-selected eligibility at commit time');
assert.match(game, /beginHeldInsertion\(\) \{[\s\S]*?return \{ ok: true, itemKey: active\.key \};/,
  'the processor exposes a non-mutating precheck the hold controller can call on press');
assert.match(game, /function routeDesktopHoldKey[\s\S]*?if \(!wasHeld && key !== 'c'\) tapGameplayInput\(key === 'e' \? 'interact'/,
  'a desktop E tap uses world Interact after the tool-wheel hold check');
assert.match(pixelProbe, /Mobile action arch:/,
  'Pixel Probe reports all mobile action-arch slots without desktop devtools');

const inventoryStart = game.indexOf('const inventoryItems = ['); // Used to audit every currently authored seed-bearing item instead of naming a hand-picked subset.
const inventoryEnd = game.indexOf('];', inventoryStart);
assert.ok(inventoryStart >= 0 && inventoryEnd > inventoryStart, 'inventory item registry is present');
const inventoryBlock = game.slice(inventoryStart, inventoryEnd); // Used to scope seed consistency checks to selectable inventory entries.
const seedEntries = [...inventoryBlock.matchAll(/\{[^{}\n]*key:\s*'([^']+)'[^{}\n]*seedFor:\s*'([^']+)'[^{}\n]*\}/g)]; // Used to enumerate all authored seeds in the held-item scroll.
assert.ok(seedEntries.length > 0, 'at least one held seed entry is authored');
for (const [, seedKey, cropKey] of seedEntries) {
  const escapedSeedKey = seedKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // Used to safely match the current seed key inside ITEM_DEFS.
  assert.match(game, new RegExp(`\\b${escapedSeedKey}\\s*:\\s*\\{[^\\n]*cat:\\s*'seed'`),
    `${seedKey} (${cropKey}) has a canonical seed definition`);
}

for (let slot = 1; slot <= 5; slot++) {
  const binding = new RegExp(`\\{\\s*"id":\\s*"action${slot}"[^\\n]*"desktop":\\s*"[^"]+"[^\\n]*"controller":\\s*"[^"]+"[^\\n]*\\}`); // Used to verify each mobile-visible semantic slot remains reachable from keyboard and controller.
  assert.match(controls, binding, `action${slot} has both desktop and controller bindings`);
}

assert.match(inventoryMetadata, /Object\.assign\(entry, \{ \.\.\.definition, \.\.\.entry \}\);/,
  'canonical metadata enriches selectable entries without overwriting scroll-owned context fields');
assert.match(inventoryMetadata, /originalInit\(injectedDeps\);[\s\S]{0,120}?syncInventoryEntries\(injectedDeps\);/,
  'inventory metadata synchronizes immediately after cooking/item registration');
assert.doesNotMatch(inventoryMetadata, /addEventListener\(['"]pointer/, 'crop metadata does not dispatch physical inputs');
assert.match(game, /HobunjiInventoryActionMetadataBridge\?\.tryCropAction\?\.\(activeAction\)/, 'touch and other devices share the immediate crop path');
assert.match(inventoryMetadata, /scene\.onBeforeRender[\s\S]*?applyPlantReticleOverride\(scene\);/,
  'held seeds can override the stale active-tool reticle color immediately before rendering');
assert.match(loader, /inventory-action-metadata-bridge\.js\?v=[A-Za-z0-9_.-]+/,
  'the mobile seed-action bridge revision is cache-busted');

const bridgeWindow = {}; // Used to exercise future-global hooks without requiring a browser.
vm.runInNewContext(inventoryMetadata, { window: bridgeWindow });
const fakeCookingSystem = {
  init(injectedDeps) { return injectedDeps; },
  registerIngredientItems() { return true; },
}; // Used to verify late CookingSystem assignment receives the bridge wrappers.
bridgeWindow.CookingSystem = fakeCookingSystem;
const heldCropEntry = { key: 'redberries', icon: '🍓', label: 'REDBERRIES', max: 99 }; // Used to model the minimal scroll entry that previously lost food semantics.
const heldFishEntry = { key: 'testFish', icon: '🐟', label: 'TEST FISH', max: 99 }; // Used to model canonical fish, whose ITEM_DEFS category is material but which is still ordinary edible food.
const heldSeedEntry = { key: 'redberrySeeds', icon: '🍓', label: 'REDBERRY SEEDS', max: 99, seedFor: 'redberries' }; // Used to exercise the same seedFor metadata the mobile Plant button consumes.
const fakeTile = { type: 'tilled', crop: null, cropAge: 0, cropReady: false, stress: '' }; // Used as the live mutable reticle tile for the mobile planting regression.
const calls = { clamp: 0, refreshItems: 0, buildInventory: 0, refreshActions: 0, saveMember: 0, water: 0, dirty: 0, saveLayout: 0, toast: [] }; // Used to verify the direct mobile route mirrors the ordinary successful farm-mutation side effects.
const fakeCookingDeps = {
  ITEM_DEFS: {
    redberries: { icon: '🍓', label: 'Redberries', cat: 'crop', tags: ['Crop', 'Berry'] },
    testFish: { icon: '🐟', label: 'Test Fish', cat: 'material', tags: ['Fish', 'Common'] },
    redberrySeeds: { icon: '🍓', label: 'Redberry Seeds', cat: 'seed', tags: ['Seed', 'Berry'] },
  },
  inventoryItems: [heldCropEntry, heldFishEntry, heldSeedEntry],
  inventory: { redberrySeeds: 2 },
  clampInventoryStack() { calls.clamp++; },
  refreshItemScroll() { calls.refreshItems++; },
  buildInventoryGrid() { calls.buildInventory++; },
  refreshActionBar() { calls.refreshActions++; },
  saveMemberWorldData() { calls.saveMember++; },
  showToast(message, ok) { calls.toast.push({ message, ok }); },
}; // Used to prove canonical food metadata and direct mobile planting share the same inventory registry.
bridgeWindow.CookingSystem.init(fakeCookingDeps);
vm.runInNewContext(source('docs/js/crop-planting.js'), { window: bridgeWindow });
bridgeWindow.CropPlanting.init({
  inventory: fakeCookingDeps.inventory,
  cropData: { redberries: { label: 'Redberries', emoji: '🍓', seedKey: 'redberrySeeds', idealMin: 0.35, idealMax: 0.7, needsAdjacentDitch: true } },
  canPlantCropOnTile: (_crop, tile) => ['tilled', 'raised'].includes(tile.type) && !tile.crop,
  clampInventoryStack: fakeCookingDeps.clampInventoryStack,
}); // The immediate-input adapter now delegates planting to the same owner as ordinary game dispatch.
assert.equal(heldCropEntry.cat, 'crop', 'raw crop category reaches the selectable held item');
assert.deepEqual(Array.from(heldCropEntry.tags), ['Crop', 'Berry'], 'raw crop tags reach the selectable held item');
assert.equal(heldCropEntry.label, 'REDBERRIES', 'scroll-owned presentation survives metadata synchronization');
assert.ok(Array.from(heldFishEntry.tags).includes('Food'), 'canonical fish gains the held-food semantic tag');
assert.equal(heldFishEntry.cat, 'material', 'fish keeps its canonical inventory category while becoming edible');

const fakeFishingSystem = { init(injectedDeps) { return injectedDeps; } }; // Used to prove the future targeting hook retains the game's real reticle/tile providers.
const fakeHousePieces = { init(injectedDeps) { return injectedDeps; } }; // Used to prove the future farm-world hook retains persistence/permission helpers.
bridgeWindow.Fishing = fakeFishingSystem;
bridgeWindow.HousePieces = fakeHousePieces;
bridgeWindow.Fishing.init({
  getReticleTile: () => ({ col: 4, row: 7 }),
  getActiveTileAt: () => fakeTile,
  getCurrentArea: () => 'farm',
});
bridgeWindow.HousePieces.init({
  hasFarmPermission: permission => permission === 'plant',
  recomputeWater() { calls.water++; },
  markTileDirty(col, row) { assert.deepEqual([col, row], [4, 7]); calls.dirty++; },
  saveFarmLayout() { calls.saveLayout++; },
  scene: null,
});
assert.equal(bridgeWindow.HobunjiInventoryActionMetadataBridge.getDebug().plantingReady, true,
  'mobile planting becomes ready after cooking, targeting, and farm-world init');

const planted = bridgeWindow.HobunjiInventoryActionMetadataBridge.tryPlantAction('plant_redberries');
assert.equal(planted.handled, true, 'the mobile seed bridge claims authored plant actions');
assert.equal(planted.ok, true, 'tilled soil accepts the selected seed immediately');
assert.equal(fakeCookingDeps.inventory.redberrySeeds, 1, 'successful mobile planting consumes exactly one seed');
assert.equal(fakeTile.crop, 'redberries', 'successful mobile planting writes the crop onto the targeted tile');
assert.equal(fakeTile.cropAge, 0, 'new mobile-planted crops start at age zero');
assert.equal(fakeTile.cropReady, false, 'new mobile-planted crops are not prematurely harvestable');
assert.equal(calls.dirty, 1, 'successful mobile planting marks the target tile dirty for visual rebuild');
assert.equal(calls.saveLayout, 1, 'successful mobile planting persists the farm layout');
assert.equal(calls.water, 0, 'successful mobile planting persists the crop without advancing calendar-owned irrigation');
assert.equal(calls.clamp, 1, 'successful mobile planting clamps the consumed seed stack');
assert.equal(calls.refreshItems, 1, 'successful mobile planting refreshes the selected-item HUD');
assert.equal(calls.refreshActions, 1, 'successful mobile planting refreshes action availability');
assert.equal(calls.saveMember, 1, 'successful mobile planting also persists member/world inventory state');

fakeTile.type = 'grass';
fakeTile.crop = null;
const blockedPlant = bridgeWindow.HobunjiInventoryActionMetadataBridge.tryPlantAction('plant_redberries');
assert.equal(blockedPlant.handled, true, 'invalid soil is still handled by the mobile seed route for immediate feedback');
assert.equal(blockedPlant.ok, false, 'grass remains invalid planting soil');
assert.equal(fakeCookingDeps.inventory.redberrySeeds, 1, 'blocked mobile planting does not consume a seed');
assert.equal(calls.dirty, 1, 'blocked mobile planting does not dirty or rebuild the tile');
assert.match(calls.toast.at(-1)?.message || '', /tilled or raised soil/i,
  'blocked mobile planting explains the soil requirement instead of silently doing nothing');

const metadataModuleIndex = loader.indexOf('inventory-action-metadata-bridge.js'); // Used to verify the bridge installs before the consumable provider in the parser-blocking compatibility bootstrap.
const alcoholBridgeIndex = loader.indexOf('alcohol-gameplay-bridge.js');
assert.ok(metadataModuleIndex >= 0 && alcoholBridgeIndex > metadataModuleIndex,
  'inventory action metadata bridge loads before alcohol gameplay action discovery');

const areaSet = combat.indexOf('devDeps.setCurrentArea(targetArea);');
const townBuild = combat.indexOf('devDeps.buildTownScene?.();', areaSet);
const gridRead = combat.indexOf('devDeps.getActiveGrid?.();', townBuild);
assert.ok(areaSet >= 0 && townBuild > areaSet && gridRead > townBuild,
  'blackout travel builds town before reading its grid and attaching scene objects');
assert.match(game, /window\.DevSpawner\?\.init\(\{[\s\S]*?buildTownScene,[\s\S]*?buildZoneScene,/,
  'blackout travel receives the town-scene builder');

const elevationBridge = loader.indexOf('town-player-body-elevation-bridge.js');
const alcoholBridge = loader.indexOf('alcohol-gameplay-bridge.js?v=');
assert.ok(elevationBridge >= 0 && alcoholBridge > elevationBridge,
  'the latest town body-elevation bridge remains loaded before alcohol gameplay');

assert.match(game, /_heldDrinkIdleStart\.position\.copy\(heldItemHolder\.position\)/,
  'eating and processor insertion capture the visible idle hand position before switching to Drink');
assert.match(game, /function applyHeldDrinkPose[\s\S]*?blendHeldDrinkFromIdle\(idleBlend\)/,
  'drink windup begins at the existing hand position instead of teleporting to a low neutral pose');
assert.match(game, /placeAtMouth\(heldItemHolder, _headFrame, _heldAttachJob\.pose[\s\S]{0,250}blendHeldDrinkFromIdle\(_heldAttachJob\.idleBlend\)/,
  'render-time head adjustment cannot undo the idle-start animation blend');
assert.match(game, /function beginHeldProcessorInsertion[\s\S]{0,1800}beginHeldDrinkAnimation\(itemKey, applyInsertion\)/,
  'processor insertion shares the same corrected idle-to-drink presentation as food');
console.log('blackout travel and standard item action routing tests passed');
