'use strict';

// Verifies the production loot pool, buried-treasure metal picker, and dungeon
// chest grant path together without booting the Three.js renderer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const poolConfig = JSON.parse(fs.readFileSync('docs/config/loot/loot-pools.json', 'utf8')); // Authored pools loaded by the game.
const metals = ['nativeCopper', 'lowTinBronze', 'tinBronze', 'highTinBronze']; // Representative ordered crafting metals for Town Value gating.
let mineTier = 1; // Deepest unlocked mine tier used by upgrade ore rewards.
let townValue = 0, randomValue = 0.5; // Controlled inputs for chest quality and material progression.
const bonusGrants = []; // Earned quantities transmitted separately to the grant authority.
const granted = [], toasts = []; // Observe the actual inventory grant and player feedback.
const windowObject = { // Browser globals used by the four production modules under test.
  CalendarSystem: { currentWeekdayName: () => 'Anan', currentSeason: () => ({ name: 'Stormtide' }) },
  Fishing: { timeOfDay: () => 'day' },
  TownMine: {
    getTownValue: () => townValue,
    unlockedMineTier: () => mineTier,
  },
  GameRandom: { random: () => randomValue },
  LocalDBOverrides: { loadDatabase: async id => id === 'lootPools' ? poolConfig : { shops: {} } },
  ArtifactCollection: { ARTIFACTS: { harlyaoCopperCoin: {} }, rollArtifacts: tier => ({ harlyaoCopperCoin: tier }) },
  THREE: {},
  DynamicSurfaces: { addBeforeRenderClient() {} },
  DevSpawner: { init() {} },
  __farmLog() {},
};
const sandbox = vm.createContext({ window: windowObject, performance: { now: () => 0 }, console }); // Executes real browser IIFEs in isolation.
const load = path => vm.runInContext(fs.readFileSync(path, 'utf8'), sandbox, { filename: path }); // Loads production source rather than duplicate test logic.
for (const modulePath of ['metal-reinforcement.js', 'metal-rarity.js', 'condition-registry.js', 'wild-treasure.js', 'loot-rolling.js', 'dev-random-ruin-dungeon-chests.js']) load('docs/js/' + modulePath);
windowObject.WildTreasure.init({ VERDIGRIS_METAL_KEYS: metals, rnd: () => randomValue, metalBarItemKey: key => 'bar_' + key });
windowObject.LootRolling.init({ calendar: { weather: 'clear' }, getCurrentArea: () => 'ruin', getPlayerData: () => null, applyLoadedShopStock() {} });
windowObject.DevSpawner.init({
  grantLoot: (loot, bonus) => { bonusGrants.push({ ...bonus }); granted.push({ ...loot }); return Object.keys(loot); },
  showToast: message => toasts.push(message),
});

(async () => {
  await windowObject.LootRolling.loadLootShopConfig();
  const tier2Label = windowObject.DevRandomRuinDungeonChests.TIERS[2].name; // Live prompt and toast prefix for Tier 2 chests.
  const tier2Furniture = JSON.parse(fs.readFileSync('docs/config/furniture-authored/ruinDungeonChestT2.json', 'utf8')); // Authored furniture's player-visible metadata.
  assert.equal(tier2Label, 'Bronze-bound', 'the runtime Tier 2 display name must say Bronze-bound');
  assert.equal(tier2Furniture.name, 'Bronze-bound Dungeon Chest', 'authored chest name must match the runtime name');
  assert.equal(poolConfig.pools.dungeonChest_tier2.label, 'Dungeon Chest — Tier 2 (Bronze-bound)', 'loot editor labels match the visible chest');

  for (let tier = 1; tier <= 4; tier++) {
    const entries = poolConfig.pools['dungeonChest_tier' + tier].entries; // The editor-owned entries for this chest tier.
    assert.equal(entries.filter(entry => entry.generatorKey === 'dungeonMetalBars').length, 1, 'every tier has exactly one bar generator');
  }

  const chestApi = windowObject.DevRandomRuinDungeonChests; // Real upgrade-ore roller and inventory grant path.
  const materials = windowObject.MetalReinforcement.REFORGE_MATERIALS.filter(m => m.obtainable); // Canonical obtainable upgrade ladder.
  for (const material of materials) {
    mineTier = material.mineTier;
    const oreKey = offset => 'ore_' + (materials.find(m => m.mineTier === mineTier + offset) || materials.at(-1)).key; // Includes the obtainable cap.
    const expected = (...batches) => { // Combine ore batches that resolve to the same capped material.
      const out = {};
      for (const [offset, count] of batches) if (count) out[oreKey(offset)] = (out[oreKey(offset)] || 0) + count;
      return out;
    };
    const check = (formulaTier, rewardRole, rolls, ...batches) => { // Independently exercise chance thresholds and quantity endpoints.
      let index = 0;
      const actual = chestApi.rollUpgradeOre({ formulaTier, tier:4, rewardRole }, () => {
        assert(index < rolls.length, 'unexpected extra ore roll');
        return rolls[index++];
      });
      assert.equal(index, rolls.length, 'all expected ore rolls consumed');
      assert.deepEqual({ ...actual }, expected(...batches), formulaTier + '/' + rewardRole);
    };
    for (const roll of [0, 0.5, 0.999999]) {
      const base = 4 + Math.floor(roll * 3); // Unchanged current-tier vault batch.
      const small = 2 + Math.floor(roll * 2); // Tier I next-tier batch.
      const medium = 3 + Math.floor(roll * 2); // Tier II next-tier and Tier III two-ahead batch.
      const large = 5 + Math.floor(roll * 3); // Tier II ordinary and Tier III advanced next-tier batch.
      for (const tier of ['cave', 1]) check(tier, 'central', [roll, roll], [0, base], [1, small]);
      for (const tier of ['hole', 2]) check(tier, 'central', [roll, roll], [0, base], [1, medium]);
      check('cave', 'outer', [roll], [0, base]);
      check('cave', 'ordinary', [0.349, roll], [0, small]);
      check('cave', 'ordinary', [0.35]);
      check('hole', 'ordinary', [roll], [0, large]);
      check('hole', 'outer', [roll, 0.249, roll], [0, base], [1, medium]);
      check('hole', 'outer', [roll, 0.25], [0, base]);
      check('lich', 'ordinary', [roll], [1, medium]);
      for (const tier of ['lich', 3]) {
        check(tier, 'central', [roll, 0.299, roll], [0, base], [2, medium]);
        check(tier, 'central', [roll, 0.30, roll], [0, base], [1, large]);
      }
      check('lich', 'outer', [roll, 0.399, 0.299, roll], [0, base], [2, medium]);
      check('lich', 'outer', [roll, 0.399, 0.30, roll], [0, base], [1, large]);
      check('lich', 'outer', [roll, 0.40], [0, base]);
      assert.deepEqual({ ...chestApi.rollUpgradeOre({ formulaTier:'cave', rewardRole:'central', culture:'hachutu' }, () => { throw Error('Hachutu must not roll ore'); }) }, {});
    }
  }
  mineTier = 1;
  randomValue = 0.5;
  const centralCaveChest = { tier:4, poolId:'dungeonChest_tier4', tierName:chestApi.TIERS[4].name, id:'central-cave-ore', boss:true, formulaTier:'cave', rewardRole:'central' }; // Mimics the actual sanctum's Ancient chest in a Tier I ruin.
  assert.equal(chestApi.open(centralCaveChest, { bonusDrops:4 }), true);
  assert(granted.at(-1).ore_phosphorus >= 4 && granted.at(-1).ore_phosphorus <= 6);
  assert(granted.at(-1).ore_nickel >= 2 && granted.at(-1).ore_nickel <= 3);
  assert.equal(granted.at(-1).ore_nickel, centralCaveChest.upgradeOre.ore_nickel, 'lockpick bonuses do not multiply the guaranteed ore');
  assert.equal(chestApi.open(centralCaveChest), false, 'central chest cannot grant ore twice');

  let checked = 1; // Total successful open/grant regression scenarios.
  for (const value of [0, 1, 3]) {
    townValue = value;
    for (const roll of [0, 0.3, 0.5, 0.99]) {
      randomValue = roll;
      for (let tier = 1; tier <= 4; tier++) {
        const chest = { tier, poolId: 'dungeonChest_tier' + tier, tierName: windowObject.DevRandomRuinDungeonChests.TIERS[tier].name, id: 'test_' + checked, boss: tier === 4, opened: false }; // Minimal live chest shape used by open().
        assert.equal(windowObject.DevRandomRuinDungeonChests.open(chest), true);
        const loot = granted.at(-1); // Inventory quantities emitted by the production chest grant path.
        const bars = Object.entries(loot).filter(([key]) => key.startsWith('bar_')); // Actual material rewards, excluding relic artifacts and trinkets.
        const count = bars.reduce((sum, [, qty]) => sum + qty, 0); // Total granted bars for this chest.
        assert(count >= 1 && count <= 3, 'each dungeon chest grants 1-3 metal bars');
        assert(loot.harlyaoCopperCoin >= 1, 'metal bars do not replace the guaranteed artifact');
        assert(bars.every(([key]) => metals.includes(key.slice(4))), 'chest bars are structural metals (weighted by MetalRarity, never ceiling-gated)');
        if (tier === 2) assert(toasts.at(-1).startsWith('Bronze-bound Dungeon Chest:'), 'Tier 2 loot popup uses Bronze-bound');
        assert.equal(windowObject.DevRandomRuinDungeonChests.open(chest), false, 'opened chests cannot pay out again');
        checked++;
      }
    }
  }

  const firstPool = poolConfig.pools.dungeonChest_tier1; // Mutated to verify authoring control over the new generator.
  const metalEntry = firstPool.entries.find(entry => entry.generatorKey === 'dungeonMetalBars'); // The new independently gated editor entry.
  metalEntry.chance = 0;
  const disabled = windowObject.LootRolling.rollLootPool('dungeonChest_tier1'); // Independent chance-zero roll must suppress only the metal generator.
  assert.equal(Object.keys(disabled).some(key => key.startsWith('bar_')), false);
  assert(disabled.harlyaoCopperCoin >= 1, 'disabling bars does not disable artifacts');
  assert.equal(Object.keys(windowObject.LootRolling.rollLootPool('dungeonChest_tier1', { bonusReward: true })).some(key => key.startsWith('bar_')), false, 'bonus odds never enable disabled entries');
  metalEntry.chance = 1;
  townValue = 3;
  randomValue = 0.65;
  const barIndex = loot => metals.indexOf(Object.keys(loot)[0].slice(4)); // Rarity index of the single rolled metal (fixed rnd => one key).
  const ordinaryIndex = barIndex(windowObject.WildTreasure.rollTreasureMetalBarLoot());
  assert(barIndex(windowObject.WildTreasure.rollTreasureMetalBarLoot(true)) >= ordinaryIndex, 'bonus roll favors rarer metals');
  townValue = 0;
  randomValue = 0.999;
  assert.deepEqual(Object.keys(windowObject.WildTreasure.rollTreasureMetalBarLoot()), ['bar_' + metals.at(-1)], 'no Town Value ceiling: the rarest metal is reachable in a fresh world');
  randomValue = 0.65;
  assert.equal(windowObject.DevRandomRuinDungeonChests.open({ tier: 1, poolId: 'dungeonChest_tier1', tierName: 'Weathered', id: 'bonus-test' }, { bonusDrops: 2 }), true);
  assert(Object.keys(bonusGrants.at(-1)).length > 0, 'earned items are identified separately');
  for (const [key, qty] of Object.entries(bonusGrants.at(-1))) assert(granted.at(-1)[key] >= qty);
  checked++;

  const wildernessPool = windowObject.LootRolling.rollLootPool('treasureChest'); // Wilderness uses its separate treasure bundle generator.
  assert.equal(Object.keys(wildernessPool).some(key => key.startsWith('bar_')), false, 'do not double-grant buried-chest bars');

  assert.equal(granted.length, checked, 'only first-time openings grant inventory');
  assert.equal(toasts.length, checked, 'every successful chest opening reports its loot');
  console.log('Dungeon metal bars: ' + checked + ' live rolls across four tiers, rarity weighting, authoring chance, and duplicate guard passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
