'use strict';
const assert = require('node:assert/strict'); // Behavioral checks exercise the shipped progression and loot code.
const fs = require('node:fs'); // Read production code and the actual authored drop pools.
const vm = require('node:vm'); // Isolated profiles make save migration and character switching testable.

async function main() {
  const listeners = {}; // Player-ready events reload the production character state.
  let saved = JSON.stringify({ characters: [{ id: 'hero' }] }); // In-memory browser save persists learned effects independently of inventory counts.
  let spent = 0; // Locked and malformed selections must not cross the mote-spend boundary.
  const window = { Combat: { deps: { toolMasteryLevel: () => 5, weaponDamageTypeForTool: key => key === 'club' ? 'blunt' : 'sharp', spendMotesOfProwess: () => { spent++; return true; } } }, __hobunjiPlayerProfile: { characterId: 'hero' }, dispatchEvent() {} }; // Two sharp weapons and one blunt weapon test unlock scope.
  const context = { window, document: { addEventListener(name, callback) { listeners[name] = callback; } }, localStorage: { getItem: () => saved, setItem(key, value) { saved = value; } }, CustomEvent: class { constructor(name, data) { this.type = name; this.detail = data?.detail; } } }; // Minimal browser dependencies leave all progression behavior intact.
  vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-progression.js', 'utf8'), context);
  const api = window.CombatProgression; // Canonical unlock, choice and effect authority.
  const items = { ITEM_DEFS: {}, inventoryItems: [], inventory: {} }; // Real registration supplies consumable tablets and scrolls.
  api.registerItems(items);
  const scrollKey = api.itemKey('sharp', 1, 'stat_rangeMul_0p12', 'scroll'); // Real registered mastery scroll used to verify the Pack selection path.
  let processorProbes = 0; // Verifies selecting or viewing a mastery item never enumerates workstation outputs.
  const processorWindow = {};
  vm.runInNewContext(fs.readFileSync('docs/js/item-processing.js', 'utf8'), { window: processorWindow });
  processorWindow.ItemProcessing.init({
    ITEM_DEFS: items.ITEM_DEFS,
    getInventoryItems() { processorProbes++; throw new Error('mastery literature must never enter wheel seed catalog'); },
    PROCESSING_METHODS: new Proxy([], { get() { processorProbes++; throw new Error('mastery literature must never enter workstation discovery'); } }),
  });
  assert.equal(processorWindow.ItemProcessing.isWheelEligible(scrollKey), false, 'mastery scrolls are read from their detail, not the wheel');
  assert.equal(processorWindow.ItemProcessing.isWheelEligible(api.itemKey('sharp', 1, 'stat_rangeMul_0p12', 'tablet')), false, 'mastery tablets are not processor inputs');
  assert.equal(processorProbes, 0, 'mastery selection bypasses every material/processor discovery path');
  for (const type of ['sharp', 'blunt']) for (const ability of ['opportunistJab', 'swingComboFinisher']) {
    for (const [rankIndex, row] of api.getTree(ability, type).entries()) {
      for (const id of ['lingering', 'aggravated']) {
        const option = row.find(entry => entry.quickBonusDebuff?.id === id);
        assert(option && row.indexOf(option) >= row.length - (type === 'sharp' ? 4 : 3), 'new masteries append without shifting saved indexes');
        assert(items.ITEM_DEFS[api.itemKey(type, rankIndex + 1, option.effectId, 'scroll')], 'new mastery lesson registered');
      }
    }
  }
  const itemCount = items.inventoryItems.length; // Repeated initialization must not duplicate item rows.
  assert.equal(items.ITEM_DEFS[api.itemKey('sharp', 1, 'stat_rangeMul_0p12')].sellPrice, 140, 'entry-level mastery literature has meaningful resale value');
  api.registerItems(items);
  assert.equal(items.inventoryItems.length, itemCount);

  const clearedFinalCopyKeys = []; // Ensures successful last-copy reads ask the existing Hold owner to release its empty stack.
  window.InventoryHeldOverride = { clearExhaustedBagHold(key) { clearedFinalCopyKeys.push(key); return true; }, refreshInventoryUseButton() {} };
  const effect = api.getEffectCatalog().find(entry => entry.id === 'stat_rangeMul_0p12'); // Extended Reach is supported by the sharp combo at every rank after expansion.
  assert.ok(effect);
  for (let rank = 1; rank <= 5; rank++) {
    const row = api.getTree('swingCombo', 'sharp')[rank - 1]; // Legacy indexes remain at the front of each row.
    assert.ok(api.isOptionUnlocked('axe', 'swingCombo', rank, 0));
    assert.ok(api.isOptionUnlocked('axe', 'swingCombo', rank, 1));
    const index = row.findIndex(option => option.effectId === effect.id); // Same exact bonus can occupy all five ranks.
    const key = api.itemKey('sharp', rank, effect.id, rank % 2 ? 'tablet' : 'scroll'); // Both literature forms unlock the same persistent lesson.
    if (index >= 2) {
      assert.equal(api.choose('axe', 'swingCombo', rank, index), false);
      assert.equal(spent, rank - 1, 'locked discoveries spend nothing');
    }
    assert.equal(api.readMasteryItem(key), false, 'unowned literature cannot teach anything');
    items.inventory[key] = 1;
    assert.equal(api.readMasteryItem(key), true);
    assert.equal(api.readMasteryItem(key), false, 'duplicate reads are harmless');
    assert.equal(items.inventory[key], 0, 'successful reading consumes exactly one copy');
    assert.equal(api.hasEffectUnlock('sharp', rank, effect.id), true);
    assert.equal(api.hasEffectUnlock('blunt', rank, effect.id), false);
    assert.equal(api.choose('axe', 'swingCombo', rank, index), true);
    assert.equal(api.isOptionUnlocked('sword', 'pokeCombo', rank, index), true, 'same-type weapons share the permanent lesson');
  }
  assert.equal(clearedFinalCopyKeys.length, 5, 'every exhausted mastery stack triggers Hold cleanup exactly once');
  assert.equal(api.getEffects('axe', 'swingCombo').stats.rangeMul, 0.6, 'all five repeated bonuses add');
  assert.equal(spent, 5);
  assert.equal(api.choose('axe', 'swingCombo', 1, 0.5), false);
  assert.equal(api.choose('axe', 'swingCombo', 1, NaN), false);
  assert.equal(spent, 5);
  assert.equal(JSON.parse(saved).characters[0].masteryEffectUnlocks.length, 5);
  const profile = JSON.parse(JSON.stringify(window.__hobunjiPlayerProfile)); // Simulated restart keeps unlocks even after the literature is sold.
  items.inventory = {};
  window.__hobunjiPlayerProfile = {};
  listeners.hobunjiPlayerReady({ detail: window.__hobunjiPlayerProfile });
  assert.equal(api.getDebug().unlocked.length, 0, 'characters do not leak discoveries');
  window.__hobunjiPlayerProfile = profile;
  listeners.hobunjiPlayerReady({ detail: profile });
  assert.equal(api.getDebug().unlocked.length, 5);
  assert.equal(api.getEffects('axe', 'swingCombo').stats.rangeMul, 0.6);

  const legacy = { abilityProgression: { axe: { swingCombo: { 1: 0, 2: 0, 3: 2 } } } }; // An already purchased legacy special option retains its numeric index and gameplay effect.
  listeners.hobunjiPlayerReady({ detail: legacy });
  assert.equal(api.getChosenOption('axe', 'swingCombo', 3).label, 'Lunging Form');
  assert.equal(api.hasEffectUnlock('sharp', 3, api.getChosenOption('axe', 'swingCombo', 3).effectId), true);

  const pools = JSON.parse(fs.readFileSync('docs/config/loot/loot-pools.json', 'utf8')).pools; // Validate every authored allocation, not a parallel fixture.
  const catalog = new Map(api.getEffectCatalog().map(entry => [entry.id, entry])); // Theme/type metadata is derived from real combat payloads.
  const assigned = new Map(); // Every damage-type/rank/effect combination belongs to exactly one source group.
  // Sources of one group that roll the same rank drop exactly the same lessons, so the group's description is true of each.
  const sameRank = new Map();
  for (const [id, pool] of Object.entries(pools)) if (pool.mastery) for (const rank of Object.keys(pool.mastery.rankWeights)) for (const type of ['sharp', 'blunt']) {
    const effects = api.effectsFor(id, rank, type);
    const key = api.provenanceFor(type, Number(rank), effects[0]).group + ':' + rank + ':' + type;
    if (sameRank.has(key)) assert.deepEqual(effects, sameRank.get(key), `${id} differs from its group at ${key}`);
    else sameRank.set(key, effects);
  }
  for (const [id, pool] of Object.entries(pools)) if (pool.mastery) {
    const config = pool.mastery; // Source-level chance is independent from the selected rank.
    assert.ok(config.chance > 0 && config.chance <= 1);
    for (const rank of Object.keys(config.rankWeights)) for (const type of ['sharp', 'blunt']) {
      const effects = api.effectsFor(id, rank, type); // Provenance groups decide what each source drops.
      assert.ok(effects.length, `${id} rank ${rank} ${type} must not have an empty outcome`);
      for (const effectId of effects) {
        const entry = catalog.get(effectId); // Imported or stale effect ids must never create unusable loot.
        assert.ok(entry?.types.includes(type), `${id}: unknown ${effectId}`);
        const key = `${type}:${rank}:${effectId}`; // Exact unlock identity; other ranks may belong to different activities.
        const group = api.provenanceFor(type, Number(rank), effectId).group; // The Loadout names this same group.
        assert.ok(!assigned.has(key) || assigned.get(key) === group, `two different source groups for ${key}`);
        assigned.set(key, group);
        assert.ok(items.ITEM_DEFS[api.itemKey(type, Number(rank), effectId, config.form)]);
      }
    }
  }
  assert.equal(assigned.size, api.getEffectCatalog().reduce((count, entry) => count + Object.values(entry.unlockRanks).reduce((total, ranks) => total + ranks.length, 0), 0), 'every non-initial bonus remains obtainable at every rank');
  assert.deepEqual(pools.mastery_captain.mastery.rankWeights, { 3: 66, 4: 33 });
  assert.deepEqual(pools.mastery_final_hronal.mastery.rankWeights, { 4: 75, 5: 25 });

  window.LocalDBOverrides = { loadDatabase: async id => id === 'lootPools' ? { pools } : null };
  window.CalendarSystem = { currentWeekdayName: () => 'Anan', currentSeason: () => ({ name: 'Stormtide' }) };
  window.Fishing = { timeOfDay: () => 'day' };
  window.ConditionRegistry = { rollIndependentEligible: () => [] };
  window.GameRandom = { random: () => 0 };
  window.CaveSiteSystem = { profileForMapId: area => area === 'cavern' ? { zoneId: 'map_eastern_mire' } : null };
  window.DevRandomRuin = { getState: () => ({ theme: 'kanthic' }) };
  vm.runInNewContext(fs.readFileSync('docs/js/loot-rolling.js', 'utf8'), context);
  const loot = window.LootRolling; // Production roll entry point used by chests and corpses.
  const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Reuse the live crafted-weapon shape metadata rather than independently assuming Kylie's damage type.

  // Execute the real Pack detail renderer, not a duplicate mock of its item-info
  // logic: a mastery scroll selected first must show details, and transitions from
  // an ordinary item or a tablet must never leave the previous item's content.
  class InventoryDetailElement {
    constructor() {
      this.style = {}; this.dataset = {}; this.textContent = ''; this.children = [];
      this.classList = { remove() {}, toggle() {} };
    }
    set innerHTML(value) { this.markup = value; this.children = []; }
    get innerHTML() { return this.markup || ''; }
    appendChild(element) { this.children.push(element); }
  }
  const detailIds = ['iiEmpty', 'iiDetail', 'iiIcon', 'iiName', 'iiPrice', 'iiQuality', 'iiTags', 'iiDesc', 'iiActions']; // Real game.js detail element IDs.
  const detailEls = Object.fromEntries(detailIds.map(id => [id, new InventoryDetailElement()])); // Mutable test DOM used by the original item selection function.
  const detailDocument = {
    getElementById: id => detailEls[id] || null,
    querySelectorAll: () => [{ dataset: {}, classList: { toggle() {} } }],
    createElement: () => new InventoryDetailElement(),
  };
  const detailWindow = {
    ItemProcessing: processorWindow.ItemProcessing,
    InventoryStacks: { applyHeadIcon() {} },
    CookingSystem: { valueMultiplierForStars: () => 1 },
  }; // Real item wheel policy, with only art and unrelated consumption behavior stubbed.
  processorWindow.ItemProcessing.init({ ITEM_DEFS: items.ITEM_DEFS, getInventoryItems: () => items.inventoryItems, PROCESSING_METHODS: [] });
  const first = gameSource.indexOf('function selectInventoryItem(key, skipGridUpdate, selectedStack = null)');
  const last = gameSource.indexOf('function disposeAvatarGroup(', first);
  assert(first >= 0 && last > first, 'the actual game.js Pack item selection renderer is present');
  const actualSelect = new Function('deps', 'document', 'window', `
    let invSelectedKey = null, invSelectedStack = null, activeItemIndex = 0, heldMode = 'tool';
    const inventory = deps.inventory, ITEM_DEFS = deps.ITEM_DEFS, TOOL_ITEM_DEFS = {}, gearInventory = { tools: {} }, equipmentSlots = {};
    const LIVESTOCK_ITEM_KINDS = {}, QUALITY_DESCRIPTORS = {}, MYSTERY_DYE_POOL_BY_ITEM_KEY = {};
    const clampInventoryStack = () => {}, starGlyphs = () => '', qualityDisplayForItem = () => '';
    const itemDescriptionWithFlavor = (key, def) => def.desc;
    const itemIconForKey = key => ITEM_DEFS[key]?.icon || '📦';
    const applyItemSpriteIcon = () => {}, getManualHeldItem = () => null, setManualHeldItem = () => {};
    const getInventoryStackItems = () => [], showToast = () => {}, saveMemberWorldData = () => {};
    const refreshActionBar = () => {}, closeMenu = () => {}, spGoldAmount = null;
    ${gameSource.slice(first, last)}
    return selectInventoryItem;
  `)({ inventory: { apple: 1, [scrollKey]: 1, [api.itemKey('sharp', 1, 'stat_rangeMul_0p12')]: 1 }, ITEM_DEFS: {
    ...items.ITEM_DEFS,
    apple: { label: 'Apple', icon: '🍎', cat: 'material', sellPrice: 1, tags: ['Fruit'], desc: 'A piece of fruit.' },
  } }, detailDocument, detailWindow);
  const tabletKey = api.itemKey('sharp', 1, 'stat_rangeMul_0p12'); // Concrete mastery tablet sharing the scroll's learning effect.
  for (const [key, label] of [
    [scrollKey, items.ITEM_DEFS[scrollKey].label], ['apple', 'Apple'],
    [tabletKey, items.ITEM_DEFS[tabletKey].label], [scrollKey, items.ITEM_DEFS[scrollKey].label],
    ['apple', 'Apple'], [tabletKey, items.ITEM_DEFS[tabletKey].label],
  ]) {
    actualSelect(key, false, { key, count: 1, stackId: key + '|plain|0' });
    assert.equal(detailEls.iiName.textContent, label + ' ×1', 'selected item always replaces the item-info heading');
    assert.notEqual(detailEls.iiDetail.style.display, 'none', 'selected item details remain visible');
    assert.ok(detailEls.iiDesc.textContent.length > 5, 'selected item description remains populated');
    if (key !== 'apple') assert.match(detailEls.iiDesc.textContent, /Read to permanently unlock/, 'real mastery item detail shows its lesson');
  }

  const generatedShapeCatalog = gameSource.slice(gameSource.indexOf('      const TOOL_SHAPE_DEFS ='), gameSource.indexOf('      window.ModularWeapons?.registerDefinitions')); // Executes only the existing weapon definition + smith-crafted registration block.
  const toolDefs = vm.runInNewContext(`const TOOL_ITEM_DEFS = {}; const METAL_DEFS = { nativeCopper: {label:'Native Copper'} }; const VERDIGRIS_METAL_KEYS = ['nativeCopper']; ${generatedShapeCatalog}; TOOL_ITEM_DEFS;`, { window: {} }); // Canonical runtime keys, including Kylie, feed the actual mastery loot type lookup.
  loot.init({ calendar: {}, getPlayerData: () => null, getCurrentArea: () => 'map_eastern_mire', weaponDamageTypeForTool: key => toolDefs[key]?.dmgType || (key === 'mace' ? 'blunt' : 'sharp') });
  await loot.loadLootShopConfig();
  for (const [id, pool] of Object.entries(pools)) if (pool.mastery) for (const type of ['sharp', 'blunt']) for (const rank of Object.keys(pool.mastery.rankWeights)) {
    const weights = Object.entries(pool.mastery.rankWeights); // Sample the midpoint of every authored rank interval.
    const total = weights.reduce((sum, [, weight]) => sum + weight, 0); // Same weighted domain as the runtime.
    const start = weights.slice(0, weights.findIndex(([value]) => value === rank)).reduce((sum, [, weight]) => sum + weight, 0); // Lower bound of this particular interval.
    const rolls = [0, (start + pool.mastery.rankWeights[rank] / 2) / total, 0]; // Chance succeeds, requested rank wins, first effect is selected.
    const gained = loot.rollLootPool(id, { damageType: type, random: () => rolls.shift() }); // Exercise all source/rank/type outcomes.
    assert.equal(Object.keys(gained).length, 1);
    const definition = items.ITEM_DEFS[Object.keys(gained)[0]]; // The rolled key must be a registered, readable item.
    assert.equal(definition.masteryUnlock.rank, Number(rank));
    assert.ok([type, 'shared'].includes(definition.masteryUnlock.type));
    assert.equal(Object.values(gained)[0], 1);
    const boundaryDrops = loot.rollLootPool(id, { random: () => pool.mastery.chance }); // The unattainable 1.0 RNG endpoint cannot defeat guaranteed mastery sources.
    if (pool.mastery.chance < 1) assert.deepEqual(Object.keys(boundaryDrops), [], 'optional drop chance boundary must fail');
    else assert.equal(Object.keys(boundaryDrops).length, 1, '100% mastery sources must never fail');
  }
  const skeleton = { enemyClass: 'minion', rosterRecord: { appearance: { speciesId: 'harlyao-skeleton' } }, def: { weaponKey: 'mace' } }; // Inherited bandit tables must not misclassify non-bandit humanoids.
  assert.equal(loot.masteryPoolForLoot('bandit_grunt', { entity: skeleton }), 'mastery_skeleton');
  assert.equal(loot.masteryPoolForLoot('bandit_grunt', { entity: { ...skeleton, rosterRecord: { appearance: { speciesId: 'ghoul' } } } }), 'mastery_ghoul');
  assert.equal(loot.masteryPoolForLoot('bandit_lieutenant', { entity: { isHarlyaoLich: true, lichType: 'tothal' } }), 'mastery_lich_tothal');
  assert.equal(loot.masteryPoolForLoot('caveSkeletonBody', { entity: { ...skeleton, areaId: 'cavern' } }), 'mastery_skeleton', 'cave skeletons share the skeleton pool');
  assert.equal(loot.masteryPoolForLoot('dungeonChest_tier2', { masterySource: 'caveCache', zoneId: 'map_eastern_mire' }), 'mastery_cave_map_eastern_mire');
  // Catacomb bodies roll the skeleton lesson, with one fallback ghoul roll only on a miss.
  const catacombBody = { ...skeleton, areaId: 'cavern', rosterRecord: { appearance: { speciesId: 'mao-ao-skeleton' } }, def: { weaponKey: 'sword', lootPool: 'caveSkeletonBody' } };
  function catacombRoll(poolId, context, values) {
    const rolls = values.slice(); // Fail if any unexpected additional mastery RNG draw occurs.
    const drops = loot.rollLootPool(poolId, { ...context, random: () => {
      assert.ok(rolls.length, 'unexpected mastery RNG draw');
      return rolls.shift();
    } });
    assert.equal(rolls.length, 0, 'all expected mastery RNG draws consumed');
    return Object.keys(drops);
  }
  const retiredId='debuff_durationS_1_id_knockdown';
  assert.equal(pools.mastery_ghoul.mastery.effectBiasBySource?.caveSkeletonBody,undefined);
  const rankMidpoints=[0.225,0.625,0.9];
  for(const [index,rankRoll] of rankMidpoints.entries()){
    const rank=index+1;
    const last=api.effectsFor('mastery_ghoul',rank,'blunt').at(-1);
    assert.notEqual(last,retiredId);
    const key=api.itemKey('blunt',rank,last,'tablet');
    assert.ok(items.ITEM_DEFS[key]?.masteryUnlock);
    assert.deepEqual(catacombRoll('caveSkeletonBody',{entity:catacombBody},[0.31,0.39,rankRoll,0.75,0.99]),[key]);
    assert.deepEqual(catacombRoll('mastery_ghoul',{damageType:'blunt'},[0,rankRoll,0.99]),[key]);
  }
  assert.deepEqual(catacombRoll('caveSkeletonBody', { entity: catacombBody }, [0.31, 0.39, 0, 0.25, 0]), [api.itemKey('sharp', 1, api.effectsFor('mastery_ghoul', 1, 'sharp')[0], 'tablet')], 'sharp ghoul tablets remain possible');
  assert.deepEqual(catacombRoll('caveSkeletonBody', { entity: catacombBody }, [0, 0, 0]), [api.itemKey('sharp', 1, api.effectsFor('mastery_skeleton', 1, 'sharp')[0], 'tablet')], 'successful skeleton loot does not roll or add a second tablet');
  assert.deepEqual(catacombRoll('caveSkeletonBody', { entity: catacombBody }, [0.3, 0.4]), [], 'both optional rolls can fail at their configured boundaries');
  assert.deepEqual(catacombRoll('dungeonChest_tier2', { masterySource: 'caveCache', zoneId: 'map_eastern_mire' }, [0.21]), [], 'ordinary cave caches do not gain the ghoul fallback');
  assert.deepEqual(catacombRoll('bandit_grunt', { entity: skeleton }, [0.999]), [], 'other skeleton corpses retain their normal mastery pool');

  assert.equal(loot.masteryPoolForLoot(null, { entity: { isDenMother: true, areaId: 'cavern' } }), 'mastery_den_map_eastern_mire');
  assert.equal(loot.masteryPoolForLoot('creature_drenkirra-den-mother', { entity: { isDenMother: true, nestTreeKey: 'tree', areaId: 'map_eastern_mire' } }), 'mastery_nest', 'tree nests are not caves');
  assert.equal(loot.masteryPoolForLoot(undefined, { entity: { isHerdMother: true, areaId: 'map_eastern_mire' } }), 'mastery_herd');
  for (const flags of [{ isHerdMother: true }, { isDenMother: true, nestTreeKey: 'tree' }]) {
    const drop = Object.keys(loot.rollLootPool('creature_moot', { entity: { ...flags, areaId: 'map_eastern_mire', def: {} }, random: () => 0 }));
    assert.ok(drop.some(key => items.ITEM_DEFS[key]?.masteryUnlock), 'a defeated mother really drops her lesson');
  }
  assert.equal(loot.masteryPoolForLoot('dungeonChest_tier1'), 'mastery_ruin_kanthic');
  assert.equal(loot.masteryPoolForLoot('dungeonChest_tier4', { boss: true, theme: 'hronal' }), 'mastery_final_hronal');
  assert.equal(loot.masteryPoolForLoot('bandit_captain', { entity: { enemyClass: 'bandit' } }), 'mastery_captain');
  assert.ok(Object.keys(loot.rollLootPool('bandit_grunt', { entity: skeleton }))[0].includes(':blunt:'), 'enemy weapon determines the damage type');
  assert.ok(Object.keys(loot.rollLootPool('bandit_captain', { entity: { enemyClass: 'bandit', def: { weaponKey: 'sword' } } }))[0].match(/:(sharp|shared):/));
  const bandit = { enemyClass: 'bandit', def: { weaponKey: 'mace' } }; // Real bandit corpse context is required to distinguish lieutenants from inherited skeleton and ghoul loot.
  assert.equal(pools.mastery_tent.mastery.chance, 1, 'every tent is guaranteed a mastery scroll');
  assert.equal(pools.mastery_captain.mastery.chance, 1, 'captains remain guaranteed');
  assert.equal(pools.mastery_bandit.mastery.chance, 0.05, 'grunt and flasker mastery chance remains 5%');
  assert.equal(pools.mastery_bandit.mastery.chanceBySource.bandit_lieutenant, 1, 'lieutenants guarantee the same bandit-exclusive effect pool');
  window.FestivalSystem = { fortuneMultiplier: () => 0.1 }; // Regression: reduced fortune must never defeat any guaranteed drop.
  for (const source of ['banditTent', 'bandit_lieutenant', 'bandit_captain']) {
    const context = source === 'banditTent' ? { zoneId: 'map_eastern_mire' } : { entity: bandit }; // Tent looting passes only a zone; corpse looting passes the defeated bandit.
    const drops = loot.rollLootPool(source, { ...context, random: () => 0.999999 }); // Worst-case valid random roll still returns exactly one readable scroll.
    const scrolls = Object.entries(drops).filter(([key, qty]) => key.startsWith('masteryScroll:') && qty >= 1); // Detect actual readable scroll keys, not unrelated corpse items.
    assert.equal(scrolls.length, 1, `${source} must always yield at least one mastery scroll`);
    assert.ok(items.ITEM_DEFS[scrolls[0][0]]?.masteryUnlock, `${source} must produce an actual registered lesson`);
  }
  const gruntDrops = loot.rollLootPool('bandit_grunt', { entity: bandit, random: () => 0.5 }); // Ordinary bandits still fail their optional mastery roll.
  assert.ok(!Object.keys(gruntDrops).some(key => key.startsWith('masteryScroll:')), 'ordinary bandits are not made guaranteed');
  const skeletonLieutenantDrops = loot.rollLootPool('bandit_lieutenant', { entity: skeleton, random: () => 0.999999 }); // Inherited skeleton loot must not receive bandit-specific guarantees.
  assert.ok(!Object.keys(skeletonLieutenantDrops).some(key => key.startsWith('masteryScroll:')), 'skeletons do not inherit the lieutenant guarantee');
  const tabletDrops = loot.rollLootPool('mastery_ruin_kanthic', { random: () => 0.5, damageType: 'sharp' }); // Preserve existing festival modifiers for mastery tablets.
  assert.equal(Object.keys(tabletDrops).length, 0, 'guaranteed scrolls must not make every tablet immune to reduced fortune');
  delete window.FestivalSystem;

  const kylieBandit = { enemyClass: 'bandit', def: { weaponKey: 'kylie_nativeCopper', attackTag: 'blunt' } }; // A real generated Kylie on a bandit must route to the existing blunt scroll pool.
  const kylieDrops = loot.rollLootPool('bandit_captain', { entity: kylieBandit });
  const kylieScroll = Object.keys(kylieDrops)[0];
  assert(/^masteryScroll:(blunt|shared):/.test(kylieScroll), 'Kylie bandits drop blunt mastery scrolls, not sharp ones');
  assert.ok(['blunt', 'shared'].includes(items.ITEM_DEFS[kylieScroll]?.masteryUnlock?.type));

  const noop = () => {}; // Minimal existing initialization owners let the held-item integration run without a browser.
  let held = null; // Simulate Inventory Hold while the item arch is inactive.
  window.CookingSystem = { init: noop };
  window.Combat.abilities = { get: () => null, listForCategories: () => [] };
  window.HobunjiDrunkGameplayBridge = { getHeldItemAction: () => null, beginHeldItemAction: () => false, consumeHeldItemImmediate: () => false };
  context.document.getElementById = () => null;
  context.document.querySelector = () => null;
  context.requestAnimationFrame = callback => callback();
  vm.runInNewContext(fs.readFileSync('docs/js/combat/technique-scrolls.js', 'utf8'), context);
  window.CookingSystem.init({ ...items, getManualHeldItem: () => held, getHeldMode: () => 'tool' });
  const heldKey = api.itemKey('sharp', 5, 'stat_lungeMul_0p2', 'scroll'); // This rank-specific lesson was not learned by the earlier migration test.
  items.inventory[heldKey] = 2;
  held = { kind: 'bagItem', key: heldKey };
  assert.equal(window.HobunjiDrunkGameplayBridge.getHeldItemAction().allowed, true);
  assert.equal(window.HobunjiDrunkGameplayBridge.consumeHeldItemImmediate(), true, 'normal item action reads a manually held mastery scroll');
  assert.equal(items.inventory[heldKey], 1, 'one held copy is consumed from a two-item stack');
  assert.equal(window.HobunjiDrunkGameplayBridge.getHeldItemAction().allowed, false, 'already learned lessons remain held, with Read disabled');
  assert.equal(window.HobunjiDrunkGameplayBridge.beginHeldItemAction(), false);
  assert.equal(items.inventory[heldKey], 1, 'repeat reads cannot consume the remaining duplicate');

  const fresh = { abilityProgression: {} }; // Five repeated cooldown reductions must never produce a negative cooldown.
  window.__hobunjiPlayerProfile = fresh;
  // TechniqueScrolls also listens for player-ready; reload progression directly through its original listener.
  vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-progression.js', 'utf8'), context);
  const stacked = window.CombatProgression; // Fresh production owner proves the same stat stacks through all five real choices.
  stacked.registerItems(items);
  for (let rank = 1; rank <= 5; rank++) {
    const key = stacked.itemKey('sharp', rank, 'stat_cooldownMul_p0p25'); // Quick Recovery is a -25% reduction per selected rank.
    items.inventory[key] = 1;
    stacked.readMasteryItem(key);
    const index = stacked.getTree('counterShield', 'sharp')[rank - 1].findIndex(option => option.effectId === 'stat_cooldownMul_p0p25'); // Preserve the original first two choices while using the appended repeatable bonus.
    assert.equal(stacked.choose('axe', 'counterShield', rank, index), true);
  }
  assert.equal(stacked.getEffects('axe', 'counterShield').stats.cooldownMul, -1);
  console.log('Mastery discoveries: permanent single-use lessons, five-rank stacking, legacy saves, all source allocations, exact rank boundaries and live loot routing passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
