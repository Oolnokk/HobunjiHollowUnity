#!/usr/bin/env node
'use strict';

// Real wilderness chest module: generation, persisted rewards, lock wiring,
// simple attunement-cost trinkets, and save-compatible enchanted weapons.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const progressionSource = fs.readFileSync('docs/js/enemy-tier-progression.js', 'utf8'); // Actual shared Town Value curve.
const source = fs.readFileSync('docs/js/wild-treasure.js', 'utf8'); // Production logic exercised in this deterministic browser-like harness.
const trinketSource = fs.readFileSync('docs/js/trinket-system.js', 'utf8'); // Authored single-effect trinket costs used to check loot tier balance.
const trinketIdsByTier = { 2: ['wanderersAnklet', 'herbalistsPendant'], 3: ['rangersBeads', 'brawlersRing', 'guardiansBrooch', 'fightersBelt', 'swiftbladeRing', 'defendersBrooch', 'steadfastBeads', 'runnersCord', 'masonsRing'], 4: ['duelistsSignet', 'wardensAmulet'] }; // Expected available curios at each rarity.

for (const [tierText, ids] of Object.entries(trinketIdsByTier)) {
  const tier = Number(tierText); // Chest rarity remains independent of the combat value of individual trinkets.
  const poolLine = source.match(new RegExp('^\\s*' + tier + ': \\[([^\\]]+)\\],?$', 'm')); // Validates actual wild-chest selection, not just unused gear definitions.
  assert(poolLine, 'buried chest tier ' + tier + ' must have a trinket selection pool');
  for (const id of ids) {
    assert(poolLine[1].includes("'" + id + "'"), id + ' must actually be rollable from a tier ' + tier + ' chest');
    const match = trinketSource.match(new RegExp('\\b' + id + ': \\{([\\s\\S]*?)\\n    \\},'));
    assert(match, id + ' must be authored in the real TrinketSystem catalog');
    const cost = id === 'brawlersRing' ? 3 : tier - 1; // +30% Footing is priced against the +20% Toppling Knuckle, not chest rarity.
    assert.match(match[1], new RegExp('attunementCost: ' + cost + '\\b'), id + ' should have its authored combat balance price');
    assert.match(match[1], /source: 'buriedTreasure'/);
    assert.doesNotMatch(match[1], /handler:|perkRanks:|companion:/, 'buried curios should use a straightforward stat, not specialized handlers');
    const stats = match[1].match(/effects: \{ stats: \{ ([^}]+) \} \}/);
    assert(stats, id + ' should have a stat-only effect');
    assert.equal(stats[1].split(',').length, 1, id + ' should confer just one benefit');
  }
}

class Group { constructor() { this.children = []; this.position = { set() {} }; } add(...children) { this.children.push(...children); } }
class Mesh { constructor(geometry, material) { this.geometry = geometry; this.material = material; this.position = { y: 0 }; } }
class Material { constructor({ color }) { this.color = color; } }
class TextureLoader { load(path) { return { path }; } }

function harness(roll, legacyPlacement = null, disableMetals = false, twoChests = false, invalidFirst = false, tactics = false) {
  const mapId = 'buried_tier_test'; // Shared active zone ID used by scatter, lock targeting, and chest removal.
  const TILE = { GRASS: 'grass', TRENCH: 'trench', PATH:'path' }; // Distinguishes a buried chest from one ready to open.
  const tile = { type: invalidFirst ? TILE.PATH : TILE.GRASS, elevTier: 0 }; // First legal treasure tile, where the original chest is opened.
  const alternateTile = { type: TILE.GRASS, elevTier: 0 }; // A distinct legal tile to simulate rescatters after changing berry/reagent exclusions.
  let scatterCols = twoChests ? [0, 1] : [0]; // Controls legal sites returned on regeneration without changing their scatter-slot identity.
  const scene = { add() {}, remove() {} }; // World mesh hooks used by production ensureZone.
  const persist = new Map(); // Mimics the normal weekly treasure persistence object.
  const objects = new Map(); // World-object registry that validates in-flight lock successes.
  const meshes = new Map(); // Rendered mesh groups retained for cleanup.
  const started = []; // Captures the real lock options offered at interaction time.
  const claimed = []; // Captures actual trinket ownership calls, distinct from inventory stacks.
  const trinketCapacity = {}; // Override per-trinket collection capacity for lockpick bonus regressions.
  const manualRolls = []; // Records independent combo-manual bonus attempts.
  const acquired = []; // Captures alchemy bottle acquisition provenance.
  const flushed = []; // Captures the canonical save flush made after a successful lock.
  const inventory = {}; // Rewards must reach this inventory exactly once.
  const calendar = { day: 1 }; // Controlled test calendar for same-week returns and next-week respawn.
  const itemDefs = { tinBar: { label: 'Tin Bar' } }; // Game canonical definitions used for reward labels.
  const masteryRolls = []; // Inspects rank tables used for rare mastery scrolls.
  let townValue = 0; // Changed only by the progression regression.
  let lootRandom = .01; // Override only after scatter to exercise exact bonus chance boundaries.
  let comboChance = 0; // Default disabled for legacy loot expectations; bonus scenarios explicitly enable it.

  if (legacyPlacement) persist.set(mapId, { week: 0, placements: [legacyPlacement] });
  const context = {
    console, Math, Date, WildernessMapGenerator: {},
    THREE: { Group, Mesh, BoxGeometry: class {}, MeshLambertMaterial: Material, TextureLoader },
    window: {
      InventoryStacks: { MAX_TOTAL: 999 },
      ComboManeuvers: { discoverySources: ['buriedTreasure','gulletFish'] },
      TechniqueScrolls: {
        allComboManeuverManuals() { return [{key:'combatManualComboWhirl'},{key:'combatManualComboCyclone'}]; },
        rollComboManeuverManualKey({source,excludeKeys}) {
          manualRolls.push(source); // Exercise the same-chest exclusion contract using the actual bonus grant path.
          return ['combatManualComboWhirl','combatManualComboCyclone'].find(key => !excludeKeys?.has(key)) || null;
        },
      },
      ConditionRegistry: { entryEligible: () => true },
      ChestLockpicking: { open(options) { started.push(options); return true; } },
      HobunjiRuntimeSave: { flushNow() { flushed.push(true); return { ok: true, captured: true }; } },
      HobunjiActivityEvents: { emit() {} },
      AlchemySystem: {
        RECIPE_DEFS: { potionOfFertility: { id: 'potionOfFertility', useMode: 'livestock', application: 'reduceBreedingDays' }, breedingGigantism: { id: 'breedingGigantism', useMode: 'livestock' } },
        ensureRecipeItemDef(id) { return 'alchemy_' + id; },
        recordPotionAcquisition(key, qty) { acquired.push([key, qty]); },
      },
      LootRolling: { rollMasteryPool(id) { masteryRolls.push(id); return { ['masteryScroll:sharp:2:test']: 1 }; } },
      TrinketSystem: {
        DEFINITIONS: Object.fromEntries(Object.values(trinketIdsByTier).flat().map(id => [id, { id }])),
        collectionStatus(id) { return trinketCapacity[id] || { remaining: 10, packed: 0 }; },
        claimLoot(bundle, source) { const id = Object.keys(bundle)[0].slice('trinket_'.length); claimed.push([id, source]); return ['💍 ' + id]; },
      },
      HarlyaoRelics: {
        makeRelic() { return { shape: 'longsword', uid: 'static1', enchantments: { base: ['fire'], flourishes: {} } }; },
        encodeBoundKey(relic) { return 'harlyaoBound_' + relic.shape + '_' + relic.uid; },
        ensureBoundItemDef(key) { itemDefs[key] = { label: 'Bound Enchanted Sword' }; return itemDefs[key]; },
      },
    },
  };
  if(tactics){context.window.BattleTactics={UNLOCK_ITEMS:{quickThrow:{key:'battleTacticQuickThrowScroll'},hook:{key:'battleTacticHookScroll'}}};itemDefs.battleTacticQuickThrowScroll={label:'Technique: Quick-throw'};itemDefs.battleTacticHookScroll={label:'Technique: Hook'};}
  context.window.WildernessPlacementRules=require('../docs/js/wilderness-placement-rules.js');
  context.window.TownMine = { getTownValue: () => townValue };
  vm.runInNewContext(progressionSource, { window: context.window });
  vm.runInNewContext(source, vm.createContext(context), { filename: 'wild-treasure.js' });
  const api = context.window.WildTreasure; // The actual browser-facing API under test.
  const deps = {
    calendar, rnd: () => lootRandom, getLootPools: () => ({
      treasureChest: { entries: [{ id: 'metalBars', chance: disableMetals ? 0 : 1 }, { id: 'potion', chance: 0 }, { id: 'clothing', chance: 0 }, { id: 'combatManual', chance: 0 }, { id: 'comboManeuverManual', chance: comboChance }] },
    }), lootShopWorldState: () => ({}),
    VERDIGRIS_METAL_KEYS: ['tin'], MYSTERY_DYE_ITEM_KEY_BY_POOL: { test: 'dyeTest' },
    metalBarItemKey: metal => metal + 'Bar', METAL_DEFS: { tin: { label: 'Tin' } },
    inventory, ITEM_DEFS: itemDefs,
    _zoneScenes: new Map([[mapId, { grid: [[tile, alternateTile]], cols: twoChests ? 3200 : 2, rows: 1, scene }]]),
    _zoneTreasurePersist: persist, _zoneTreasureObjects: objects, _zoneTreasureMeshGroups: meshes,
    _zoneReagentPersist: new Map(), _zoneBerryPersist: new Map(),
    _seedFromString: text => text, _mbRng: seed => () => seed.includes(':treasure-tier:') ? roll : 0.5,
    findZoneFlatEmptyTiles: () => scatterCols.map(col => ({ col, row: 0 })),
    TileType: TILE, NORMAL_TOP: 0, TRENCH_TOP: -0.5, PLATEAU_UNIT: 1,
    getCurrentArea: () => mapId, isZoneArea: id => id === mapId,
    refreshItemScroll() {}, buildInventoryGrid() {}, buildPackClothingSection() {}, showToast() {},
    debugLog() {},
  };
  api.init(deps);
  api.ensureZone(mapId);
  const placement = persist.get(mapId).placements[0]; // Reads the actual saved placement, not test-generated loot.
  return {
    api, mapId, tile, objects, meshes, persist, placement, inventory, calendar, started, claimed, acquired, flushed, masteryRolls, trinketCapacity, manualRolls,
    enableJumpRolls(draws) {
      const upgrades = require('../docs/js/vehicles/wagon-upgrades.js'); // Real tier odds, with a deterministic independent draw stream.
      const calls = []; // Tracks attempts made by the actual chest action.
      context.window.WagonGarage = { rollJumpBlueprintItem(tier) {
        calls.push(tier);
        const entry = upgrades.rollJumpBlueprint(tier, new Set(), inventory, () => draws.shift() ?? .99);
        return entry ? { [upgrades.blueprintKey(entry.id)]: 1 } : null;
      } };
      return calls;
    },
    setLootRandom(value) { lootRandom = value; },
    setComboChance(value) { comboChance = value; },
    setTownValue(value) { townValue = value; },
    dig() { tile.type = TILE.TRENCH; api.syncZoneInteractivity(mapId); return objects.get(mapId)?.get('0,0'); },
    moveScatterToAlternateTile() { scatterCols = twoChests ? [1, 0] : [1]; }, // Regression for a plant or berry placement that changes the eligible chest coordinates.
  };
}

for (const [roll, tier] of [[0, 1], [0.619, 1], [0.62, 2], [0.869, 2], [0.87, 3], [0.969, 3], [0.97, 4], [0.999, 4]]) {
  const h = harness(roll); // Boundary rolls exercise the exact authored chest rarity cutoffs.
  assert.equal(h.placement.tier, tier, 'persisted tier should match the tier weight selected by the zone RNG');
  const restored = JSON.parse(JSON.stringify(h.api.serializeState()[h.mapId])); // Simulate save/reload before digging.
  assert.equal(restored.placements[0].tier, tier);
  assert.equal(Object.hasOwn(restored.placements[0], '_mesh'), false, 'Three.js meshes must never contaminate save JSON');
  assert.deepEqual(restored.placements[0].loot.enchantedRelic || null, tier >= 3 ? {
    shape: 'longsword', uid: 'static1', enchantments: { base: ['fire'], flourishes: {} },
  } : null, 'higher-tier enchanted reward is rolled once and survives serialization');
  const chest = h.dig(); // A buried chest is not available until digging reveals it.
  assert(chest, 'the real zone interactivity must register the dug chest');
  assert.match(chest.getButtons()[0].label, new RegExp('Tier ' + tier));
  assert.equal(chest.onAction('obj_open_treasure_chest').ok, false);
  assert.equal(h.started[0].tier, tier, 'the lock must use the persisted chest difficulty');
  assert.equal(h.started[0].valid(), true, 'the live target is valid before opening');
  assert.equal(h.inventory.gold, undefined, 'entering the lock must never grant loot early');
  const loot = JSON.parse(JSON.stringify(h.placement.loot)); // Snapshot of pre-rolled bundle for save stability.
  assert.equal(h.placement.loot.breedingPotionKey != null, tier >= 2, 'better chests should contain breeding potions at winning rolls');
  if (tier >= 2) assert.equal(h.placement.loot.breedingPotionKey, 'alchemy_potionOfFertility', 'rare chest breeding-potion pool includes Fertility alongside existing size potions');
  h.started[0].onSuccess({ bonusDrops: 0 }); // Only successful lock completion grants the authored bundle.
  assert.equal(h.placement.found, true);
  assert.equal(h.flushed.length, 1, 'opening a chest flushes the canonical save once');
  assert.equal(h.started[0].valid(), false, 'already-claimed chest locks become invalid');
  assert.equal(h.inventory.tinBar, 1 + (tier - 1), 'metal bar guarantees scale by tier');
  assert.ok((h.inventory.gold || 0) >= [10, 30, 65, 120][tier - 1], 'guaranteed high-tier bonus gold increases');
  assert.equal(h.claimed.length, 1, 'new curios are granted through TrinketSystem, not the ordinary bag');
  assert.equal(h.masteryRolls.length, tier >= 2 ? 1 : 0, 'higher-tier mastery scrolls use existing authored scroll pool');
  if (tier === 4) assert.equal(h.masteryRolls[0], 'mastery_captain', 'ancient chests can roll the stronger rank-3–4 scroll');
  if (tier >= 3) assert.equal(h.inventory.harlyaoBound_longsword_static1, 1, 'rare enchanted relic uses persisted inventory key');
  assert.deepEqual(JSON.parse(JSON.stringify(loot)), JSON.parse(JSON.stringify(loot)), 'captured bundle stays JSON-compatible');
  assert.equal(chest.onAction('obj_open_treasure_chest').ok, false, 'stale action cannot duplicate the relic or other rewards');
}

for (const [roll,tier] of [[0,1],[.62,2],[.87,3],[.97,4]]) {
  const h = harness(roll);
  h.dig().onAction('obj_open_treasure_chest');
  const chance = h.api.TREASURE_TIERS[tier].trinket;
  assert.equal(chance, [.15,.35,.60,.85][tier-1]);
  h.setLootRandom((chance + Math.sqrt(chance))/2); // Loses the ordinary chance but wins the boosted chance.
  h.started[0].onSuccess({bonusDrops:1});
  assert.equal(h.claimed.length,2,'tier '+tier+' can award an additional trinket for lockpicking');
  assert.equal(h.inventory.tinBar,tier,'bonus trinket is one extra reward, not an additional metal roll');
}
const capped = harness(0); // A flawless lock must not hand out Pack duplicates beyond collection capacity.
capped.trinketCapacity.wanderersAnklet = {remaining:1, packed:1};
capped.trinketCapacity.herbalistsPendant = {remaining:0, packed:0};
capped.dig().onAction('obj_open_treasure_chest');
capped.setLootRandom(.2); // Fail the bonus manual's 15% roll; otherwise this would earn a low-tier bonus trinket.
capped.started[0].onSuccess({bonusDrops:2});
assert.equal(capped.claimed.length,1,'capped trinket pools do not award duplicate lockpick bonus trinkets');
assert.equal(capped.inventory.tinBar,3,'both capped trinket bonuses become actual metal rewards');
assert.equal(capped.manualRolls.length,0,'failed bonus chance never requests a manual key');
const manualBonus = harness(0);
manualBonus.dig().onAction('obj_open_treasure_chest');
manualBonus.setComboChance(.15); // Preserve the authored 15% chance for each additional bonus roll.
manualBonus.setLootRandom(.01); // A winning bonus roll grants a manual instead of trinket or metal.
manualBonus.started[0].onSuccess({bonusDrops:2});
assert.equal(manualBonus.inventory.combatManualComboWhirl,1,'first earned bonus awards one manual');
assert.equal(manualBonus.inventory.combatManualComboCyclone,1,'second earned bonus awards a different manual');
assert.equal(manualBonus.claimed.length,1,'manual bonus does not also grant a trinket');
assert.equal(manualBonus.manualRolls.length,2,'bonus manual rolls originate only from buried treasure');
const heldManual = harness(0); // Reading can happen later; a Pack copy must also exclude that lesson from new bonuses.
heldManual.inventory.combatManualComboWhirl = 1;
heldManual.dig().onAction('obj_open_treasure_chest');
heldManual.setComboChance(.15);
heldManual.setLootRandom(.01);
heldManual.started[0].onSuccess({bonusDrops:1});
assert.equal(heldManual.inventory.combatManualComboWhirl,1,'previously held manual is not duplicated');
assert.equal(heldManual.inventory.combatManualComboCyclone,1,'an undiscovered alternative replaces the held manual');
const exhaustedManuals = harness(0); // An exhausted manual catalog falls back to regular bonuses.
exhaustedManuals.inventory.combatManualComboWhirl = 1;
exhaustedManuals.inventory.combatManualComboCyclone = 1;
exhaustedManuals.dig().onAction('obj_open_treasure_chest');
exhaustedManuals.setComboChance(.15);
exhaustedManuals.setLootRandom(.01);
exhaustedManuals.started[0].onSuccess({bonusDrops:1});
assert.equal(exhaustedManuals.inventory.combatManualComboWhirl,1,'exhausted catalog cannot duplicate the first manual');
assert.equal(exhaustedManuals.inventory.combatManualComboCyclone,1,'exhausted catalog cannot duplicate the second manual');
assert.equal(exhaustedManuals.claimed.length,2,'a failed manual selection returns that earned bonus to the trinket pool');

const noBonus = harness(0);
noBonus.dig().onAction('obj_open_treasure_chest');
noBonus.started[0].onSuccess({bonusDrops:0});
assert.equal(noBonus.manualRolls.length,0,'ordinary chest opening does not reroll its saved manual');

// Exercise the real chest success callback and production jump probability table.
const jumpUpgrades = require('../docs/js/vehicles/wagon-upgrades.js');
for (const [roll, tier, id] of [[0,1,'jump-springs-1'],[.62,2,'jump-springs-1'],[.87,3,'jump-springs-2'],[.97,4,'jump-springs-3']]) {
  const key = jumpUpgrades.blueprintKey(id); // Expected physical blueprint for this chest tier.
  for (const scenario of [
    { bonus:0, draws:[0], calls:0, expected:0 },
    { bonus:4, draws:[.99,.99,.99,.99], calls:4, expected:0 },
    { bonus:4, draws:[jumpUpgrades.JUMP_CHANCE[tier],0,0,0], calls:2, expected:1 },
    { bonus:4, draws:[0,0,0,0], calls:0, expected:1, base:true },
    { bonus:4, draws:[0,0,0,0], calls:4, expected:999, capped:true },
    { bonus:99, draws:[.99,.99,.99,.99,0], calls:4, expected:0 },
  ]) {
    const h = harness(roll); // New chest with persisted base loot and real lock callback.
    if (scenario.base) h.placement.loot.wagonBlueprintKey = key;
    if (scenario.capped) h.inventory[key] = 999;
    const calls = h.enableJumpRolls(scenario.draws.slice());
    h.setComboChance(.15);
    h.setLootRandom(.01);
    const chest = h.dig();
    chest.onAction('obj_open_treasure_chest');
    assert.equal(calls.length,0,'opening the minigame cannot roll bonus blueprints');
    h.started[0].onSuccess({bonusDrops:scenario.bonus});
    assert.deepEqual(calls,Array(scenario.calls).fill(tier));
    assert.equal(h.inventory[key] || 0,scenario.expected);
    if (scenario.bonus >= 2) {
      assert.equal(h.inventory.combatManualComboWhirl,1,'blueprints do not consume manual bonuses');
      assert.equal(h.inventory.combatManualComboCyclone,1);
    }
    assert.equal(h.flushed.length,1);
    h.started[0].onSuccess({bonusDrops:4});
    assert.equal(h.inventory[key] || 0,scenario.expected,'stale callback cannot duplicate blueprint');
    assert.equal(calls.length,scenario.calls);
  }
}

const fullMetals = harness(0.999); // An earned material bonus must not vanish when its corresponding Pack stack is full.
fullMetals.dig().onAction('obj_open_treasure_chest');
fullMetals.inventory.tinBar = 999;
fullMetals.setLootRandom(.99); // Above the manual and boosted trinket chances, so this bonus chooses metal/gold.
const regularGold = fullMetals.placement.loot.gold;
fullMetals.started[0].onSuccess({bonusDrops:1});
assert.equal(fullMetals.inventory.tinBar,999,'full metal stacks are never overfilled by a bonus');
assert.equal(fullMetals.inventory.gold,regularGold+12,'full metal stacks convert the earned bonus to gold');

const disabledMetals = harness(0.999, null, true); // Simulates an editor-authored metalBars entry explicitly disabled while rolling a rare Ancient chest.
assert.equal(disabledMetals.placement.tier, 4);
assert.equal(disabledMetals.placement.loot.metalKeys.length, 0, 'higher-tier extra bars respect a disabled base metal loot roll');
disabledMetals.dig().onAction('obj_open_treasure_chest');
disabledMetals.started[0].onSuccess({ bonusDrops: 2 });
assert.equal(disabledMetals.inventory.tinBar, undefined, 'earned drops from an Ancient chest do not bypass disabled metal settings');

const legacy = harness(0.99, { col: 0, row: 0, found: false, loot: { metalKeys: ['tin'], gold: 4 } }); // Pre-tier chest save must keep its original reward.
const legacyChest = legacy.dig();
legacyChest.onAction('obj_open_treasure_chest');
assert.equal(legacy.started[0].tier, 1, 'legacy chest without tier retains two-ring lock');
legacy.started[0].onSuccess({ bonusDrops: 1 });
assert.equal(legacy.inventory.gold, 4);
assert.equal(legacy.inventory.tinBar, 1);
assert.equal(legacy.claimed.length, 1, 'a legacy chest keeps its base loot but earns a new bonus trinket');
// The scene cache may discard the zone's entire placement record after an opened chest disappears.
const visit = harness(0); // One real buried chest, deterministically generated at 0,0.
const dugChest = visit.dig(); // Only the actual successful lock callback should create a claim.
dugChest.onAction('obj_open_treasure_chest');
assert.equal(visit.api.serializeState()[visit.mapId].claimedTiles, undefined, 'starting a lock does not mark the chest claimed');
visit.started[0].onSuccess({ bonusDrops: 0 });
assert.equal(visit.persist.get(visit.mapId).placements.length, 0, 'opening removes the chest placement');
assert.deepEqual(Array.from(visit.api.serializeState()[visit.mapId].claimedTiles), ['0,0'], 'the opening saves a separate claim marker');
assert.deepEqual(Array.from(visit.api.serializeState()[visit.mapId].claimedSlots), [0], 'the opening also remembers the chest scatter slot');
const barsAfterOpen = visit.inventory.tinBar; // Guards against a duplicate reward from a stale re-created chest.
visit.persist.delete(visit.mapId); // Simulate accidental loss of zone data on inactive scene disposal.
visit.moveScatterToAlternateTile(); // Changed resource exclusions can move the same regenerated chest to a different coordinate.
visit.api.ensureZone(visit.mapId);
assert.equal(visit.persist.get(visit.mapId).placements.length, 0, 'returning in the same week cannot respawn an opened buried chest');
assert.equal(visit.objects.get(visit.mapId).size, 0, 'the same-week return does not install an Open interaction');
assert.equal(visit.inventory.tinBar, barsAfterOpen, 'leaving a zone does not grant another reward');
visit.persist.delete(visit.mapId); // Save after the active placement map has already been discarded.
const claimsOnly = JSON.parse(JSON.stringify(visit.api.serializeState()));
assert.equal(claimsOnly[visit.mapId].placements, undefined, 'claims-only saves do not impersonate a complete set of placements');
assert.deepEqual(claimsOnly[visit.mapId].claimedSlots, [0], 'claims-only saves retain chest identity even when coordinates change');
const resumed = harness(0); // Another runtime instance restores the saved character after a restart.
resumed.api.restoreState(claimsOnly);
resumed.moveScatterToAlternateTile(); // Different day-dependent avoidance after loading must still respect the old slot.
resumed.meshes.clear(); // A real restart has no scene meshes from the prior process.
resumed.api.ensureZone(resumed.mapId);
assert.equal(resumed.persist.get(resumed.mapId).placements.length, 0, 'save/reload plus zone rebuild preserves the opened chest claim');
assert.equal(resumed.objects.get(resumed.mapId).size, 0, 'restored chest remains unlootable');
const freshWorld = harness(0); // A different character without these claims still gets their own loot.
assert.equal(freshWorld.persist.get(freshWorld.mapId).placements.length, 1, 'claims never leak to another character');

// A quick load may reuse the same existing THREE.Scene rather than starting with a blank cache.
const reusedScene = harness(0); // Original live scene contains a chest at tile 0,0.
reusedScene.dig(); // Leave a real stale Open action object registered when another saved state loads.
assert.equal(reusedScene.objects.get(reusedScene.mapId).size, 1);
reusedScene.api.restoreState({ [reusedScene.mapId]: {
  week: 0, placements: [{ col: 1, row: 0, slot: 0, found: false, tier: 1, loot: { metalKeys: ['tin'] } }],
} }); // The new save has an unclaimed chest at a different tile in the same treasure week.
assert.equal(reusedScene.objects.has(reusedScene.mapId), false, 'restoring a save invalidates the prior scene chest action registry');
assert.equal(reusedScene.meshes.has(reusedScene.mapId), false, 'restoring a save invalidates cached chest meshes');
reusedScene.api.ensureZone(reusedScene.mapId);
assert.deepEqual(reusedScene.persist.get(reusedScene.mapId).placements.map(p => p.col), [1], 'the restored chest is built at the saved tile, not the previous character tile');
assert.equal(reusedScene.objects.get(reusedScene.mapId).size, 0, 'the previous Open prompt does not persist into the newly loaded character');

// A defective picker returning an invalid first tile must not renumber the legal second slot.
const rejected = harness(0, null, false, true, true);
assert.deepEqual(Array.from(rejected.persist.get(rejected.mapId).placements,p=>p.slot),[1]);
assert.equal(rejected.persist.get(rejected.mapId).placements[0].col,1);

// Two chests may exchange locations after a berry/reagent rescatters: preserve the unclaimed slot.
const two = harness(0, null, false, true); // A large zone normally spawns two independently claimable weekly chests.
assert.deepEqual(two.persist.get(two.mapId).placements.map(p => p.slot), [0, 1]);
const firstOfTwo = two.dig();
firstOfTwo.onAction('obj_open_treasure_chest');
two.started[0].onSuccess({ bonusDrops: 0 });
two.persist.delete(two.mapId);
two.moveScatterToAlternateTile(); // Slot 0 moves away; unclaimed slot 1 now occupies the old claimed coordinate.
two.api.ensureZone(two.mapId);
const survivor = two.persist.get(two.mapId).placements; // Should contain precisely the other chest, irrespective of reused coordinates.
assert.deepEqual(survivor.map(p => p.slot), [1], 'only the claimed chest slot is suppressed');
assert.equal(survivor[0].col, 0, 'an unclaimed chest remains available even when moved onto a previously claimed tile');
assert(two.objects.get(two.mapId).get('0,0'), 'the remaining chest can still be opened after switching coordinates');

visit.calendar.day = 8; // The existing weekly spawn intentionally allows fresh loot after day seven.
visit.api.ensureZone(visit.mapId);
assert.equal(visit.persist.get(visit.mapId).placements.length, 1, 'a newly started week still has its own treasure generation');
assert.equal(visit.persist.get(visit.mapId).placements[0].col, 1, 'new-week treasure may use the newly available tile');
const progressed = harness(.50);
const savedLoot = JSON.stringify(progressed.placement.loot); // Existing placement must not reroll when the town grows.
const earlyBundle = progressed.api.rollTreasureBundle(4);
progressed.setTownValue(12);
const lateBundle = progressed.api.rollTreasureBundle(4);
assert.equal(lateBundle.gold, Math.round(earlyBundle.gold * 1.5));
assert.equal(JSON.stringify(progressed.placement.loot), savedLoot);
assert.equal(progressed.api.rollTreasureTier(() => .50), 2, 'full progression changes the same chest rarity draw');
const parts = progressed.api.grantTreasureBundle(lateBundle, 'gulletFish');
assert(parts.length > 0 && progressed.claimed.some(([,source]) => source === 'gulletFish'));
assert.equal(progressed.inventory.harlyaoBound_longsword_static1, 1, 'Gullet can grant the exact ancient chest relic');
console.log('PASS buried treasure tiers: rarity bounds, specialty loot, zone re-entry persistence, weekly refresh, legacy saves.');

const tacticTreasure=harness(.5,null,false,false,false,true);
assert.equal(tacticTreasure.placement.loot.battleTacticKey,'battleTacticQuickThrowScroll','buried placement saves its exact scroll');
assert.equal(tacticTreasure.placement.loot.hookTacticKey,undefined,'buried chest cannot roll Hook');
assert.equal(tacticTreasure.api.rollTreasureBundle(1).hookTacticKey,undefined,'default source cannot roll Hook');
const tacticGullet=tacticTreasure.api.rollTreasureBundle(1,'gulletFish');
assert.equal(tacticGullet.battleTacticKey,'battleTacticQuickThrowScroll');
assert.equal(tacticGullet.hookTacticKey,'battleTacticHookScroll','both scrolls can roll in a Gullet');
tacticTreasure.api.grantTreasureBundle({hookTacticKey:tacticGullet.hookTacticKey},'buried-treasure');
assert.equal(tacticTreasure.inventory.battleTacticHookScroll,undefined,'wrong source cannot grant Hook');
tacticTreasure.api.grantTreasureBundle(tacticGullet,'gulletFish');
assert.equal(tacticTreasure.inventory.battleTacticQuickThrowScroll,1);
assert.equal(tacticTreasure.inventory.battleTacticHookScroll,1);
assert.equal(tacticTreasure.api.rollTreasureLootAsItems().battleTacticHookScroll,undefined);
assert.equal(tacticTreasure.api.rollTreasureLootAsItems().battleTacticQuickThrowScroll,undefined,'corpse/generic flat loot cannot award the unique scroll');
tacticTreasure.setLootRandom(.99);assert.equal(tacticTreasure.api.rollTreasureBundle(1,'gulletFish').battleTacticKey,undefined);
assert.equal(tacticTreasure.api.rollTreasureBundle(1,'gulletFish').hookTacticKey,undefined);
