'use strict';

// Standalone regression: node scripts/test-crop-varieties.js
// Runs real browser modules in a lightweight fake game; no renderer or desktop devtools required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { window: {}, console, setInterval: () => 0, clearInterval() {}, localStorage: { setItem() {} } }; // Fake browser host used throughout this test.
const run = path => vm.runInNewContext(fs.readFileSync(path, 'utf8'), context, { filename: path }); // Evaluates production files unchanged.
const game = context.window; // Shared game globals supplied to the extracted modules.
run('docs/config/farm-specializations.js');
const catalog = game.FARM_SPECIALIZATIONS_CONFIG.buildings; // Real carpenter/farm preset authority.
assert.equal(catalog.seedMakerSmall.price, 150);
assert.equal(catalog.seedMakerSmall.daysPerInput, 2);
assert.equal(catalog.seedMakerSmall.yield, 2);
assert.equal(catalog.seedMakerSmall.modelKey, 'compostBinSmall', 'seed maker reuses the crate visual without changing recipe base keys');
assert.equal(catalog.windmillSmall.base, 'handMill', 'existing processing recipe base is untouched');
assert.ok(game.FARM_SPECIALIZATIONS_CONFIG.specializations.grower.buildings.includes('seedMakerSmall'));

const cropData = { // Canonical crop data supplied by game.js in production.
  needlegrain: { cropKey: 'needlegrain', seedKey: 'needlegrainSeeds', label: 'Needlegrain', emoji: '🌾', growDays: 3, idealMin: .2, idealMax: .5 },
  heftroot: { cropKey: 'heftroot', seedKey: 'heftrootSeeds', label: 'Heftroot', emoji: '🥔', growDays: 4, idealMin: .2, idealMax: .5 },
  redberries: { cropKey: 'redberries', seedKey: 'redberrySeeds', label: 'Redberries', emoji: '🍓', growDays: 3, idealMin: .2, idealMax: .5 },
};
const itemDefs = { // Current native item/seed records used as templates for variants.
  needlegrain: { label: 'Needlegrain', cat: 'crop', sellPrice: 24, cookingCategories: ['grain'] },
  needlegrainSeeds: { label: 'Needlegrain Seeds', cat: 'seed', sellPrice: 5 },
  heftroot: { label: 'Heftroot', cat: 'crop', sellPrice: 34, cookingCategories: ['vegetable'] },
  heftrootSeeds: { label: 'Heftroot Seeds', cat: 'seed', sellPrice: 5 },
  redberries: { label: 'Redberries', cat: 'crop', sellPrice: 36, cookingCategories: ['berry', 'fruit'] },
  redberrySeeds: { label: 'Redberry Seeds', cat: 'seed', sellPrice: 5 },
};
const inventory = { seedMakerSmallPlan: 1, needlegrain: 1, heftroot: 1, gold: 999 }; // Bag inventory used by parent validation and building purchases.
const inventoryItems = [{ key: 'cv_needlegrain_222222Seeds', label: 'RESTORED IMPORTED SEEDS', max: 999 }]; // Existing entries may precede cultivar registration after a save reload.
const storage = { needlegrain: 1 }; // Farm-storage inventory used for the second parent.
const calendar = { day: 1, time01: 0, season: 'Coldmuck' }; // Controllable in-game clock for processing and crop growth.
game.InventoryStacks = { MAX_TOTAL: 999 };
game.CookingSystem = { registerIngredientItems() {}, recordItemQuality() {} };
game.HobunjiCookingData = { items: {
  needlegrain: { id: 'needlegrain', primaryEffect: 'farming', categories: ['grain', 'crop'] },
  heftroot: { id: 'heftroot', primaryEffect: 'fortitude', categories: ['vegetable', 'crop'] },
  redberries: { id: 'redberries', primaryEffect: 'speed', categories: ['berry', 'fruit'] },
} };
game.GameRandom = { random: () => .6 };
run('docs/js/crop-varieties.js');
game.CropVarieties.attach({ cropData, ITEM_DEFS: itemDefs, inventory, inventoryItems, loadStorage: () => storage });
const regions = game.CropVarieties.REGIONS; // Source geography and climate gene indices.
assert.equal(regions.length, 6);
assert.equal(regions[2].label, 'Eastern Highplains');
assert.equal(regions[3].label, 'Western Highlands');
const east = game.CropVarieties.ensure('cv_needlegrain_222222'); // Mashtzarr permafrost-plains genotype.
const west = game.CropVarieties.ensure('cv_needlegrain_333333'); // Eternal-snow western plateau genotype.
assert.equal(east.region, 'Eastern Highplains');
for (const entry of inventoryItems.filter(item => item.key.startsWith('cv_') && item.key.endsWith('Seeds'))) {
  const plantedCrop = entry.key.slice(0, -'Seeds'.length); // Foreign seed IDs must resolve to their own cultivar, not a copied native parent.
  assert.equal(entry.seedFor, plantedCrop, 'every imported seed has a plant action in the held-item scroll');
  assert.equal(itemDefs[entry.key].seedFor, plantedCrop, 'canonical metadata survives cooking/pack re-registration');
}
assert.equal(inventoryItems.filter(item => item.key === east.seedKey).length, 1, 'an existing saved seed entry is repaired without duplication');
assert.equal(west.region, 'Western Highlands');
assert.notEqual(east.idealMin, west.idealMin);
assert.ok(west.seasonGrowth.Coldmuck > east.seasonGrowth.Coldmuck);
const offspring = game.CropVarieties.breed(east.id, west.id, () => .6); // Predictable recombination without mutation.
assert.ok(offspring.id.startsWith('cv_needlegrain_'));
assert.equal(Object.keys(offspring.effects).length, 2);
assert.equal(Object.keys(game.CropVarieties.effectsOf(offspring.id)).length, 2, 'harvested crossbreed retains two edible buffs');
assert.equal(game.CropVarieties.possibleOffspringEffects(east.id, west.id).length, 1, 'pure regional parents have one ordinary two-buff outcome');
assert.equal(game.CropVarieties.possibleOffspringEffects(east.id, west.id)[0].probability, 1, 'pure effect alleles predict the ordinary result with certainty');
const mixedOdds = game.CropVarieties.possibleOffspringEffects(offspring.id, east.id); // One mixed parent yields multiple possible buff outcomes next generation.
assert.equal(mixedOdds.length, 2, 'second generation previews distinct possible outcomes');
assert.equal(mixedOdds.reduce((sum, outcome) => sum + outcome.probability, 0), 1, 'distinct buff possibilities account for every ordinary offspring');
assert.equal(game.CropVarieties.possibleOffspringEffects(east.id, 'heftroot').length, 0, 'incompatible species cannot preview a cross');
assert.ok(itemDefs[offspring.id].desc.includes('Food buffs:'), 'harvested cultivars explain their multiple food effects');
assert.ok(itemDefs[offspring.seedKey].desc.includes('Harvest buffs:'), 'seed tooltips expose their reason to crossbreed');
for (const family of ['heftroot', 'redberries']) {
  const native = game.CropVarieties.effectsOf(family); // Native Fortitude previously collided with the Highplains import in these two species.
  const imported = Array.from({length:5}, (_, i) => game.CropVarieties.ensure('cv_' + family + '_' + String(i + 1).repeat(6)).effects);
  const effects = [Object.keys(native)[0], ...imported.map(effect => Object.keys(effect)[0])]; // All six geographic origins must contribute a distinct trait.
  assert.equal(new Set(effects).size, 6, family + ' offers six unique buffs for selective breeding');
}
const canonicalContext = { window: {} }; // Independent world with the complete authored cooking catalog instead of this test's three-crop fixture.
vm.runInNewContext(fs.readFileSync('docs/js/cooking-data.js', 'utf8'), canonicalContext);
vm.runInNewContext(fs.readFileSync('docs/js/crop-varieties.js', 'utf8'), canonicalContext);
const canonicalGame = canonicalContext.window; // All eleven real crop species and their existing native cooking effects.
const canonicalCrops = Object.fromEntries(canonicalGame.CropVarieties.FAMILIES.map(family =>
  [family, { cropKey: family, seedKey: family + 'Seeds', label: family, growDays: 3, idealMin: .2, idealMax: .7 }])); // Minimal crop geometry uses real recipe metadata.
const canonicalDefs = Object.fromEntries(canonicalGame.CropVarieties.FAMILIES.flatMap(family =>
  [[family, { label: family, sellPrice: 10, cookingPrimaryEffect: canonicalGame.HobunjiCookingData.items[family].primaryEffect }],
    [family + 'Seeds', { label: family + ' Seeds', sellPrice: 4 }]])); // Native recipes stay quality-driven; imported variants store fixed multi-effect data.
canonicalGame.CropVarieties.attach({ cropData: canonicalCrops, ITEM_DEFS: canonicalDefs, inventory: {}, inventoryItems: [] });
vm.runInNewContext(fs.readFileSync('docs/js/cooking-system.js', 'utf8'), canonicalContext); // Check real cooking totals after cultivar setup, not during an uninitialized cooking registration.
canonicalGame.CookingSystem.registerIngredientItems = () => {}; // The pure-effect harness has no full inventory or DOM; prevent unrelated recipe-picker boot work during breeding.
for (const family of canonicalGame.CropVarieties.FAMILIES) {
  const nativeEffect = canonicalGame.HobunjiCookingData.items[family].primaryEffect; // Actual native food identity for every currently growable crop.
  const imported = Array.from({ length: 5 }, (_, i) =>
    canonicalGame.CropVarieties.ensure('cv_' + family + '_' + String(i + 1).repeat(6))); // Five climate imports each resolve to one pure effect.
  const regionEffects = imported.map(variety => Object.keys(variety.effects)[0]); // Prevent collisions among any of the eleven families, including blueberries and green mushtard.
  assert.equal(new Set([nativeEffect, ...regionEffects]).size, 6, family + ' has six distinct origin effects');
  const crossed = canonicalGame.CropVarieties.breed(family, imported[0].id, () => .6); // Native × imported produces an ordinary two-buff cultivar without requiring cross-species mixing.
  assert.equal(Object.keys(crossed.effects).length, 2, family + ' inherits both parent effects');
  assert.equal(crossed.effects[nativeEffect], 1, family + ' retains its original native buff in the hybrid');
  assert.equal(crossed.effects[regionEffects[0]], 1, family + ' gains the foreign regional buff');
  const ingredient = canonicalDefs[crossed.id]; // Cooking resolves precisely this harvested ingredient definition.
  assert.equal(Object.keys(canonicalGame.CookingSystem.ingredientEffectTotals(ingredient, 1)).length, 2, family + ' affects actual cooked-food buff totals');
}
const nativeCooking = canonicalGame.CookingSystem; // Verify why the Seed Maker must not claim a native ingredient has a fixed buff amount.
const nativeDef = canonicalDefs.needlegrain;
assert.notEqual(nativeCooking.ingredientEffectTotals(nativeDef, 1).farming,
  nativeCooking.ingredientEffectTotals(nativeDef, 5).farming, 'native crop buff strength scales with quality');
assert.equal(nativeCooking.ingredientEffectTotals(canonicalDefs['cv_needlegrain_111111'], 1).foraging,
  nativeCooking.ingredientEffectTotals(canonicalDefs['cv_needlegrain_111111'], 5).foraging,
  'pure imported cultivar retains its fixed base buff when ingredient quality changes');
const repeated = game.CropVarieties.breed(east.id, east.id, () => .6); // Crossing the same pure strain cannot invent a second trait.
assert.equal(Object.keys(repeated.effects).length, 1);
assert.ok(itemDefs[offspring.seedKey]);
assert.equal(itemDefs[offspring.seedKey].seedFor, offspring.id, 'crossbred seeds retain their distinct planting target');
assert.equal(inventoryItems.find(item => item.key === offspring.seedKey)?.seedFor, offspring.id, 'new hybrid seeds expose Plant in the inventory');
const rgbMidpoint = (a, b) => [16, 8, 0].reduce((rgb, shift) => rgb | (Math.round((((a >>> shift) & 255) + ((b >>> shift) & 255)) / 2) << shift), 0); // Independent exact 50/50 color expectation.
const expectedPigment = rgbMidpoint(east.color, west.color); // Both visible parent colors contribute equally.
assert.equal(offspring.color, expectedPigment, 'first-generation color must blend both parents');
assert.equal(game.CropVarieties.colorOf(offspring.seedKey), expectedPigment, 'seed key must preserve blended crop pigment');
assert.equal(itemDefs[offspring.id].ingredientColor, expectedPigment, 'harvested item uses the same inherited color');
assert.equal(offspring.id.endsWith('_' + expectedPigment.toString(16).padStart(6, '0')), true, 'blended RGB remains in serialized cultivar identity');
const grandchild = game.CropVarieties.breed(offspring.id, east.id, () => .6); // Breed an already mixed cultivar again.
assert.equal(grandchild.color, rgbMidpoint(expectedPigment, east.color), 'second generation blends actual parent appearances, not original allele colors');
assert.equal(game.CropVarieties.details(grandchild.seedKey).color, grandchild.color, 'genetic color survives round-trip through a seed key');
assert.equal(game.CropVarieties.colorOf('cv_needlegrain_222222'), east.color, 'older six-gene imported seeds retain their original coloring');
assert.equal(game.CropVarieties.blendedColor(east.id, 'heftroot'), null, 'incompatible crop species cannot get a preview color');
assert.equal(game.CropVarieties.blendedColor(offspring.id, east.id), grandchild.color, 'seed-maker preview exactly matches actual breeding result');

const reloadedWindow = { HobunjiCookingData: game.HobunjiCookingData, CookingSystem: { registerIngredientItems() {} } }; // Brand-new browser world with no cached hybrid registry.
vm.runInNewContext(fs.readFileSync('docs/js/crop-varieties.js', 'utf8'), { window: reloadedWindow });
const reloadedCrops = { needlegrain: { ...cropData.needlegrain }, heftroot: { ...cropData.heftroot }, redberries: { ...cropData.redberries } }; // Existing native crop definitions only.
const reloadedItemDefs = Object.fromEntries(Object.entries(itemDefs).filter(([key]) => !key.startsWith('cv_'))); // No hybrid definitions survive memory reset.
reloadedWindow.CropVarieties.attach({ cropData: reloadedCrops, ITEM_DEFS: reloadedItemDefs,
  inventory: { [grandchild.seedKey]: 1 }, inventoryItems: [], loadStorage: () => ({}) });
assert.equal(reloadedWindow.CropVarieties.colorOf(grandchild.seedKey), grandchild.color, 'fresh runtime restores second-generation pigment solely from saved seed ID');
assert.equal(reloadedCrops[grandchild.id].varietyColor, grandchild.color, 'restored farm crop mesh uses exactly the saved hybrid color');
assert.equal(reloadedItemDefs[grandchild.seedKey].seedFor, grandchild.id, 'reloaded seeds regain their planting target from their saved item key');

const lateWindow = { HobunjiCookingData: game.HobunjiCookingData, CookingSystem: { registerIngredientItems() {} } }; // Real boot attaches crops before restoring the world's saved bag.
vm.runInNewContext(fs.readFileSync('docs/js/crop-varieties.js', 'utf8'), { window: lateWindow });
const lateCrops = { needlegrain: { ...cropData.needlegrain } }; // Fresh runtime has only the native crop and no restored hybrid definitions.
const lateDefs = { needlegrain: { ...itemDefs.needlegrain }, needlegrainSeeds: { ...itemDefs.needlegrainSeeds } };
const lateBag = {}; // Restored world data arrives only after the initial farm startup attachment.
lateWindow.CropVarieties.attach({ cropData: lateCrops, ITEM_DEFS: lateDefs, inventory: lateBag });
assert.equal(lateDefs[grandchild.seedKey], undefined, 'late-loaded hybrid does not exist in definitions before save restore');
lateBag[grandchild.seedKey] = 2;
const lateCatalog = []; // Also reproduces an inventory scroll first supplied on the second attachment.
lateWindow.CropVarieties.attach({ cropData: lateCrops, ITEM_DEFS: lateDefs, inventory: lateBag, inventoryItems: lateCatalog });
assert.equal(lateDefs[grandchild.seedKey].seedFor, grandchild.id, 'save restore registers a late-loaded hybrid in the canonical item table');
assert.equal(lateCatalog.find(entry => entry.key === grandchild.seedKey)?.seedFor, grandchild.id, 'save restore makes the owned hybrid selectable and plantable');
assert.equal(lateCatalog.filter(entry => entry.key === grandchild.seedKey).length, 1, 'late-bound catalog is registered only once');
assert.equal(lateCrops[grandchild.id].varietyColor, grandchild.color, 'late restore also preserves multi-generation pigment');
lateWindow.CropVarieties.attach({ cropData: lateCrops, ITEM_DEFS: lateDefs, inventory: lateBag, inventoryItems: lateCatalog });
assert.equal(lateCatalog.filter(entry => entry.key === grandchild.seedKey).length, 1, 'subsequent world reattachment does not duplicate saved cultivar entries');
const storageOnlyWindow = { HobunjiCookingData: game.HobunjiCookingData, CookingSystem: { registerIngredientItems() {} } }; // Separate restored farm stores the seed outside the bag.
vm.runInNewContext(fs.readFileSync('docs/js/crop-varieties.js', 'utf8'), { window: storageOnlyWindow });
storageOnlyWindow.CropVarieties.attach({ cropData: { needlegrain: { ...cropData.needlegrain }, heftroot: { ...cropData.heftroot }, redberries: { ...cropData.redberries } },
  ITEM_DEFS: { ...reloadedItemDefs }, inventory: {}, inventoryItems: [], loadStorage: () => ({ [grandchild.seedKey]: 1 }) });
assert.ok(storageOnlyWindow.CropVarieties.registered({ ownedOnly: true }).some(v => v.id === grandchild.id), 'farm-storage-only hybrids are selectable after loading');

assert.equal(game.CropVarieties.breed(east.id, 'heftroot', () => .6), null);
assert.equal(game.CropVarieties.breed('needlegrain', 'needlegrain', () => .6).seedKey, 'needlegrainSeeds');
assert.equal(game.CropVarieties.offers(() => .5).length, 3); // One import offering per available family in this fixture.
assert.equal(game.CropVarieties.registered({ ownedOnly: true }).length, 0); // Unpurchased imports do not clutter the Farm Editor.
inventory[east.seedKey] = 3;
assert.ok(game.CropVarieties.registered({ ownedOnly: true }).some(v => v.id === east.id));

game.FarmProduction = { irrigate() {} };
game.CalendarSystem = { currentSeason: () => ({ name: calendar.season }) };
run('docs/js/crop-growth.js');
const tile = { crop: east.id, type: 'tilled', water: .9, cropAge: 0, cropReady: false, stress: '' }; // Well-watered east-highplains crop tile.
game.CropGrowth.init({ cropData, getGrid: () => [[tile]], getCalendar: () => calendar, MAX_WATER: 3, RAIN_RATE: 0, ROWS: 1, COLS: 1, cardinalNeighbors: () => [] });
const winterRate = game.CropGrowth.cropGrowthMultiplier(tile, 0, 0);
calendar.season = 'Deadgrass';
assert.ok(winterRate > game.CropGrowth.cropGrowthMultiplier(tile, 0, 0));
calendar.season = 'Coldmuck';

run('docs/js/item-processing.js');
game.ItemProcessing.init({ ITEM_DEFS: itemDefs, cropData, PROCESSING_METHODS: ['grinding', 'mashing', 'squeezing'], getActiveInventoryItem: () => null });
const flour = game.ItemProcessing.getProcessingOutputs('grinding', offspring.id); // The existing mill recipe should preserve hybrid traits.
assert.equal(flour[0].key, offspring.id + 'Flour');
assert.equal(Object.keys(flour[0].foodEffects).length, 2);
game.ItemProcessing.ensureProcessedItemDef(flour[0]);
assert.equal(Object.keys(itemDefs[flour[0].key].foodEffects).length, 2);

const southernHeftroot = game.CropVarieties.ensure('cv_heftroot_555555'); // Southern Archipelago heirloom supplies the Perception vegetable-to-flour route.
assert.equal(southernHeftroot.region, 'Southern Archipelago', 'regional seed creates an actual vegetable cultivar');
assert.equal(southernHeftroot.effects.perception, 2, 'the harvest carries Perception');
assert.equal(itemDefs[southernHeftroot.seedKey].seedFor, southernHeftroot.id, 'the usual seed action plants this vegetable');
assert(game.CropVarieties.offers(() => .99).some(offer => offer.key === southernHeftroot.seedKey),
  'Southern Archipelago Heftroot seed can appear in normal regional trader stock');
const southernFlour = game.ItemProcessing.getProcessingOutputs('grinding', southernHeftroot.id)?.[0]; // Exercise the shared hand mill instead of inventing an item.
assert.equal(southernFlour?.key, southernHeftroot.id + 'Flour', 'milling creates cultivar-specific flour');
assert.equal(southernFlour?.cookingPrimaryEffect, 'perception', 'flour retains the inherited Perception trait');
assert.equal(southernFlour?.foodEffects?.perception, 2, 'flour preserves the variety effect strength');
assert(southernFlour?.cookingCategories?.includes('flour'), 'flour is eligible for bread, noodles and pie recipes');
assert(!southernFlour.cookingCategories.includes('vegetable'), 'ground flour loses the raw vegetable-only category');
game.ItemProcessing.ensureProcessedItemDef(southernFlour);
assert(itemDefs[southernFlour.key].cookingCategories.includes('flour'), 'registered flour remains usable at the hearth');
assert.equal(itemDefs[southernFlour.key].foodEffects.perception, 2, 'processed inventory metadata preserves Perception');
assert(canonicalGame.CookingSystem.ingredientEffectTotals(itemDefs[southernFlour.key], 3).perception > 0,
  'the shared cooking resolver grants Perception for meals cooked with this flour');
assert(game.ItemProcessing.getProcessingOutputs('grinding', 'heftroot')[0].cookingCategories.includes('flour'),
  'ordinary Heftroot Flour also fits flour recipe slots');
assert(game.ItemProcessing.getProcessingOutputs('grinding', 'needlegrain')[0].cookingCategories.includes('flour'),
  'ordinary Needlegrain Flour also fits flour recipe slots');

const orphanFlourKey = 'cv_heftroot_005500Flour'; // Legacy saved flour held without its cultivar, source vegetable or processed metadata.
assert.equal(itemDefs[orphanFlourKey], undefined, 'test starts with an unregistered source cultivar');
inventory[orphanFlourKey] = 1; // This lone flour stack is the only surviving reference to the old cultivar.
assert.equal(game.ItemProcessing.repairPreservedDefs(inventory), 1, 'load repair recognizes missing regional flour definitions');
assert(itemDefs[orphanFlourKey].cookingCategories.includes('flour'), 'orphan flour becomes usable in recipe slots');
assert.equal(itemDefs[orphanFlourKey].foodEffects.perception, 2, 'orphan flour restores its Perception from the genotype');
assert.equal(game.ItemProcessing.serializeProcessedDefinitions().find(entry => entry.key === orphanFlourKey)?.cookingProcessLastMethod,
  'grinding', 'next save persists recovered flour history without inventing a new item ID');
assert.equal(inventory[orphanFlourKey], 1, 'recovery never changes the owned flour count');
delete inventory[orphanFlourKey]; // Keep the unrelated later parent-breeding fixture's original bag contents.

game.FarmWorldSettings = { read: () => ({ meta: {}, world: { farmStarterBuildings: [] } }), current: () => ({}) };
game.FarmPanel = { cancelBarnPlacement() {}, render() {} };
game.FarmBuildings = { canPlaceAt: () => true, clearFootprint() {} };
const loadedBuildingModels = []; // Captures which authored exterior was requested, without loading real Three.js geometry.
game.AuthoredFurniture = { load: async key => { loadedBuildingModels.push(key); return null; } };
game.HoneyfuzzleHouse = { tick() {}, syncVisual() {}, removeVisual() {} };
run('docs/js/farm-production.js');
let rejectStorageWrite = false; // Simulates failed storage persistence during seed-parent reservation.
const deps = { // Same farm/production injection seam used by game.js.
  calendar, inventory, cropData, ITEM_DEFS: itemDefs, inventoryItems: [],
  loadStorage: () => storage, saveStorage(next) { if (rejectStorageWrite) return false; Object.assign(storage, next); return true; }, COLS: 30, ROWS: 30,
  TileType: { TRENCH: 'trench' }, MAX_WATER: 3, scene: { add() {}, remove() {} }, worldObjects: new Map(),
  hasFarmPermission: () => true, getGrid: () => [], surfaceY: () => 0, markOutline() {}, debugLog() {},
  showToast() {}, saveFarmLayout: () => true, saveMemberWorldData() {}, buildInventoryGrid() {},
  consumeInput(key) { inventory[key]--; return 4; },
};
game.FarmProduction.init(deps);
game.FarmProduction.load([{ id: 'windmillVisual', key: 'windmillSmall', col: 4, row: 4 }]);
assert.ok(loadedBuildingModels.includes('windmillSmall'), 'existing mills keep their authored building exterior, not their recipe base');
assert.equal(loadedBuildingModels.includes('handMill'), false, 'processor base never replaces the mill building');
game.FarmProduction.load([]);
game.FarmProduction.arm('seedMakerSmall');
assert.equal(game.FarmProduction.placeAt(0, 0).ok, true);
const maker = game.FarmProduction.entries()[0]; // The placed, persistent production machine.
assert.equal(inventory.seedMakerSmallPlan, 0);
assert.ok(loadedBuildingModels.includes('compostBinSmall'), 'seed maker deliberately reuses the real compost-crate exterior');
const incompatible = game.FarmProduction.enqueueSeeds(maker.id, { source: 'bag', itemKey: 'needlegrain' }, { source: 'bag', itemKey: 'heftroot' });
assert.equal(incompatible.ok, false);
assert.equal(inventory.needlegrain, 1);
const duplicate = game.FarmProduction.enqueueSeeds(maker.id, { source: 'bag', itemKey: 'needlegrain' }, { source: 'bag', itemKey: 'needlegrain' });
assert.equal(duplicate.ok, false);
assert.equal(inventory.needlegrain, 1);
rejectStorageWrite = true;
const rejectedCross = game.FarmProduction.enqueueSeeds(maker.id, { source: 'bag', itemKey: 'needlegrain' }, { source: 'storage', itemKey: 'needlegrain' });
assert.equal(rejectedCross.ok, false, 'storage persistence failure refuses the crossbreed');
assert.equal(inventory.needlegrain, 1, 'mixed-source rejection leaves the personal parent untouched');
assert.equal(storage.needlegrain, 1, 'rejected storage write leaves the original shared parent untouched');
assert.equal(maker.queue.length, 0, 'no offspring are queued after a rejected parent debit');
assert.equal(maker.nextAt, null, 'rejected crossbreed does not start a timer');
rejectStorageWrite = false;
const crossing = game.FarmProduction.enqueueSeeds(maker.id, { source: 'bag', itemKey: 'needlegrain' }, { source: 'storage', itemKey: 'needlegrain' });
assert.equal(crossing.ok, true);
assert.ok(crossing.message.includes('Farming (native; cooking strength depends on quality)'), 'native seed extraction never claims its quality-scaled buff is fixed at +2');
assert.equal(inventory.needlegrain, 0);
assert.equal(storage.needlegrain, 0);
calendar.day = 2; game.FarmProduction.tick(); assert.equal(maker.ready.length, 0);
calendar.day = 3; game.FarmProduction.tick(); assert.equal(maker.ready[0].count, 2);
const saved = game.FarmProduction.serialize(); // Finished seeds must be in the ordinary layout's saved ready buffer.
game.FarmProduction.load(saved);
const restored = game.FarmProduction.entries()[0];
assert.equal(restored.ready[0].count, 2);
assert.equal(game.FarmProduction.collect(restored.id).ok, true);
assert.ok(inventory.needlegrainSeeds >= 2);
inventory[east.id] = 1; inventory[west.id] = 1; // Parent harvests are standard bag stacks.
const hybridBatch = game.FarmProduction.enqueueSeeds(restored.id, { source: 'bag', itemKey: east.id }, { source: 'bag', itemKey: west.id });
assert.equal(hybridBatch.ok, true, 'seed maker accepts two regional crops of one species');
assert.ok(hybridBatch.message.includes('Fortitude +1') && hybridBatch.message.includes('Vigor +1'), 'crossbreed result reports both inherited cooking buffs');
calendar.day = 4; game.FarmProduction.tick(); assert.equal(restored.ready.length, 0, 'hybrid seeds must take two game days');
calendar.day = 5; game.FarmProduction.tick();
assert.equal(restored.ready[0].key, offspring.seedKey, 'actual machine breeding produces the same mixed-pigment genotype as the genetics module');
assert.equal(restored.ready[0].count, 2, 'actual breeding queue makes two seeds');
game.FarmProduction.load(JSON.parse(JSON.stringify(game.FarmProduction.serialize()))); // Mimics loading a world whose seed maker contains unfinished collected output.
const hybridMaker = game.FarmProduction.entries()[0];
assert.equal(game.FarmProduction.collect(hybridMaker.id).ok, true);
assert.equal(game.CropVarieties.colorOf(offspring.seedKey), expectedPigment, 'collected seeds retain both parental colors after machine save/reload');
assert.equal(inventory[offspring.seedKey], 2, 'collected mixed-color seeds use a normal stack');

game.LootRolling = { rollItemStars: () => 3, starRatingText: () => '★★★☆☆' };
run('docs/js/crop-planting.js');
game.CropPlanting.init({ cropData, inventory, CropType: { NONE: '' },
  canPlantCropOnTile: (crop, target) => !!cropData[crop] && target.type === 'tilled',
  clampInventoryStack: key => { if (inventory[key] <= 0) delete inventory[key]; },
});
const planted = { crop: '', type: 'tilled' };
assert.equal(game.CropPlanting.plantCrop(planted, 'needlegrain').ok, true);
assert.equal(planted.crop, 'needlegrain');
inventory[offspring.seedKey] = 1; // Persisted mixed-color seed is plantable without a special inventory or tile format.
const blendedTile = { crop: '', type: 'tilled' }; // Holds a genuine crossbred plant in the ordinary farm grid.
assert.equal(game.CropPlanting.plantCrop(blendedTile, offspring.id).ok, true);
assert.equal(blendedTile.crop, offspring.id);
assert.equal(cropData[blendedTile.crop].varietyColor, expectedPigment, 'world renderer uses the exact blended offspring color');

const liveGame = fs.readFileSync('docs/game.js', 'utf8'); // Assert gameplay retains its existing inventory and restore boundaries.
const bagRestoreAt = liveGame.indexOf('Object.assign(inventory, playerData.isNewWorld'); // Saved bag contents arrive before the cooking restore hook.
const cookingRestoreAt = liveGame.indexOf('window.CookingSystem.restore(playerData.cookingState);', bagRestoreAt);
assert.ok(bagRestoreAt >= 0 && cookingRestoreAt > bagRestoreAt,
  'world-specific inventory is assigned before CookingSystem.restore() triggers seed rehydration');
assert.doesNotMatch(liveGame.slice(bagRestoreAt, cookingRestoreAt), /CropVarieties\?\.attach/,
  'saved-cultivar repair belongs in the inventory metadata bridge, not the game.js monolith');
const inventoryBridge = fs.readFileSync('docs/js/inventory-action-metadata-bridge.js', 'utf8'); // The inventory adapter is the authoritative owner of crop registration timing.
assert.match(inventoryBridge, /bindCultivarInventory\(injectedDeps\)/,
  'cooking initialization hands its live inventory registry to the cultivar owner');
assert.match(inventoryBridge, /api\.restore = function inventoryActionMetadataRestore[\s\S]*?bindCultivarInventory\(\)/,
  'cooking restore rehydrates saved varieties through the inventory bridge');
const html = fs.readFileSync('docs/index.html', 'utf8'); // The real Farm Editor hosts a mobile-accessible cultivar selector.
assert.match(html, /id="regionalCropBrushes"/);
assert.match(fs.readFileSync('docs/js/farm-production.js', 'utf8'), /Blended offspring/, 'mobile seed maker shows the parental color mixture');
assert.match(fs.readFileSync('docs/js/farm-production.js', 'utf8'), /Possible offspring buffs/, 'mobile seed maker previews ordinary multi-buff inheritance');
assert.match(fs.readFileSync('docs/js/farm-production.js', 'utf8'), /nativePair[^\n]*firstItem/, 'native-only breeding previews identify cooking buffs as quality-dependent');
assert.match(fs.readFileSync('docs/js/crop-sprite-art.js', 'utf8'), /hobunjiCropVarietyColor/, 'authored garlink\/ongyums sprite bridge carries hybrid pigment');
assert.match(fs.readFileSync('docs/js/vegetation-crop-rendering.js', 'utf8'), /hobunjiCropBaseKey/, 'renderer identifies hybrid plants by species, not their new hue');
new vm.Script(fs.readFileSync('docs/js/vegetation-crop-rendering.js', 'utf8'), { filename: 'docs/js/vegetation-crop-rendering.js' }); // Compile-check for duplicate let/const declarations without a Three.js scene.
assert.match(fs.readFileSync('docs/js/farm-production.js', 'utf8'), /AuthoredFurniture\.load\(definition\.modelKey \|\| entry\.key\)/);
console.log('crop-varieties: ok (regional climates, inheritance, processing, seeds, planting, persistence)');
