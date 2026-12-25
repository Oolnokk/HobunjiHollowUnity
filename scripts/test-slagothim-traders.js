#!/usr/bin/env node
// Executes docs/js/slagothim-traders.js and docs/js/town-mine.js in a VM
// against small synthetic maps: Town Value spawn odds, road-preferring
// routing, the full caravan trip (road camp -> market -> home) with its
// notices, night halts, stock rules, buying, and save/restore.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const CF = 'map_southern_cloud_forest';

function makeZoneLayout() {
  // 40x60: road down column 20 from the town gate (top) to the trade exit (bottom),
  // grass elsewhere, a band of rock with one gap so the road is the sensible way.
  const cols = 40, rows = 60, tiles = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    let type = c === 20 ? 'path' : 'grass';
    if (r === 30 && c !== 20) type = 'rock';
    tiles.push({ c, r, type, elevTier: 0, incline: false });
  }
  return { cols, rows, tiles, toTownExit: { col: 20, row: 0 }, tradeExit: { col: 20, row: 59, side: 'south' }, buildings: [], dens: [], localeInstances: [] };
}

function makeHarness({ townValue = 3, season = 'Stormtide', townBuildings = [], marketStations = [], tactics = false } = {}) {
  const toasts = [];
  const townZone = { buildings: townBuildings, npcStations: marketStations }; // Active authoring layout queried by caravan pathfinding.
  const window = {
    __farmLog: () => {},
    TownZoneBuildings: { grassContext: () => ({ getTownZone: () => townZone }) },
    CalendarSystem: { constants: { TARGET_DAY_LENGTH_SECONDS: 672 }, currentSeason: () => ({ name: season }) },
    PorakanekiCamps: { occupiedSites: zoneId => zoneId === CF ? [{ x: 24, y: 40, w: 4, h: 4 }] : [] },
    FishCatalog: { entries: [
      { key: 'fish_summer', seasons: 'summer', sellPrice: 20 },
      { key: 'fish_spring', seasons: 'spring', sellPrice: 20 },
      { key: 'fish_winter', seasons: 'winter', sellPrice: 30 },
      { key: 'fish_any', seasons: 'any', sellPrice: 10 },
    ] },
    __hobunjiGameStarted: true,
    DevCompanion: { panels: new Map(), registerPanel(spec) { this.panels.set(spec.id, spec); return true; } },
    TrinketSystem: { DEFINITIONS: { harlyaoA: { id: 'harlyaoA', source: 'harlyaoRuin', attunementCost: 2, displayName: 'A' } }, grant: () => 'uid' },
  };
  const packClothing = []; // Tracks physical clothing grants made by the fake equipment owner in trade tests.
  window.EquipmentPanel = {
    grantPackClothing(article) {
      const item = { ...article, uid: `test-caravan-clothing-${packClothing.length}` }; // Distinct Pack instance for each successful purchase.
      packClothing.push(item);
      saves++; // Mirrors EquipmentPanel.grantPackClothing's immediate world-member save after the Pack insertion.
      return item;
    },
    buildPackClothingSection() {},
  };
  window.window = window;
  const context = vm.createContext(window);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs/js/building-subtle-elevation.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs/js/town-mine.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs/js/metal-rarity.js'), 'utf8'), context); // Shared structural-metal rarity authority.
  window.TownMine.restore({ townValue });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs/js/shop-quantity.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs/js/slagothim-traders.js'), 'utf8'), context);
  const zone = makeZoneLayout();
  const townGrid = Array.from({ length: 30 }, (_, r) => Array.from({ length: 30 }, (_, c) => ({ type: r === 15 || c === 15 ? 'path' : 'grass' })));
  const calendar = { day: 10, time01: 8 / 24 };
  const ITEM_DEFS = {
    fish_summer: { label: 'Summer Fish', sellPrice: 20 }, fish_spring: { label: 'Spring Fish', sellPrice: 20 },
    fish_winter: { label: 'Winter Fish', sellPrice: 30 }, fish_any: { label: 'Any Fish', sellPrice: 10 },
    yellowDew: { label: 'Yellow Dew', sellPrice: 9, tags: ['Dry Season'] }, greenDew: { label: 'Green Dew', sellPrice: 9, tags: ['Wet Season'] },
  };
  if(tactics){window.BattleTactics={UNLOCK_ITEMS:{vault:{key:'battleTacticVaultScroll'}}};ITEM_DEFS.battleTacticVaultScroll={label:'Monastic Technique: Vault',sellPrice:120};}
  const metals = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'];
  metals.forEach((m, i) => { ITEM_DEFS[`bar_${m}`] = { label: `Bar ${i + 1}`, sellPrice: 4 + (i + 1) * 3 }; });
  const inventory = { gold: 10000 };
  let saves = 0;
  window.SlagothimTraders.init({
    calendar, inventory, ITEM_DEFS, BASE_PRICES: {},
    EXTERIOR_ZONES: {
      [CF]: { label: 'Southern Cloud Forest', townReturnCol: 15, townReturnRow: 28 },
      map_northern_cliffs: { label: 'Northern Cliffs', townReturnCol: 15, townReturnRow: 1 },
      map_western_slope: { label: 'Western Slope', townReturnCol: 1, townReturnRow: 15 },
      map_eastern_mire: { label: 'Eastern Mire', townReturnCol: 28, townReturnRow: 15 },
    },
    VERDIGRIS_METAL_KEYS: metals, metalBarItemKey: key => `bar_${key}`,
    getZoneLayout: id => (id === CF || id.startsWith('map_')) ? zone : null,
    getTownGrid: () => townGrid, isTownTileWalkable: () => true,
    getCurrentArea: () => 'farm', getPlayerTile: () => ({ col: 1, row: 1 }),
    tothalWorldId: () => 'test-world', showToast: message => toasts.push(message), save: () => { saves++; },
  });
  const T = window.SlagothimTraders;
  const step = hours => {
    calendar.time01 += hours / 24;
    while (calendar.time01 >= 1) { calendar.time01 -= 1; calendar.day += 1; }
    T.update(0.016);
  };
  return { window, T, calendar, toasts, inventory, packClothing, zone, step, saves: () => saves };
}

// ── Calendar-rate integration ────────────────────────────────────────
{
  const { T, window } = makeHarness();
  const rate = T.TUNING.WALK_TILES_PER_SECOND; // Fixed real-time caravan walking speed.
  assert.ok(Math.abs(T.__test.tilesPerHour() - rate * 28) < 1e-9, 'alternate calendar rate is respected');
  window.CalendarSystem.constants.TARGET_DAY_LENGTH_SECONDS = 1440;
  assert.ok(Math.abs(T.__test.tilesPerHour() - rate * 60) < 1e-9, 'normal clock allows 60 real seconds of travel per game hour');
  delete window.CalendarSystem.constants.TARGET_DAY_LENGTH_SECONDS;
  assert.ok(Math.abs(T.__test.tilesPerHour() - rate * 60) < 1e-9, 'bootstrap fallback agrees with the normal calendar');
}

// ── Town Value gates ─────────────────────────────────────────────────
{
  const { T, window } = makeHarness();
  const { dailySpawnChance, maxActiveCaravans } = T.__test;
  assert.equal(dailySpawnChance(0), 0, 'no caravans before Town Value rises');
  assert.ok(Math.abs(dailySpawnChance(1) - T.TUNING.DAILY_CHANCE_BASE) < 1e-9);
  assert.ok(dailySpawnChance(4) > dailySpawnChance(2), 'odds rise with Town Value');
  assert.equal(dailySpawnChance(50), T.TUNING.DAILY_CHANCE_MAX, 'odds are capped (never clockwork)');
  assert.equal(maxActiveCaravans(1), 1);
  assert.equal(maxActiveCaravans(T.TUNING.HIGH_TOWN_VALUE), 2);
  // TownMine sale bonus.
  assert.equal(window.TownMine.salePriceMultiplier(0), 1);
  assert.ok(Math.abs(window.TownMine.salePriceMultiplier(5) - 1.15) < 1e-9);
  assert.ok(Math.abs(window.TownMine.salePriceMultiplier(99) - 1.3) < 1e-9, 'sale bonus caps at +30%');
  assert.equal(window.TownMine.applySaleBonus(100, 5), 115);
  assert.equal(window.TownMine.applySaleBonus(0, 5), 0);
}

// ── Spawning only happens with Town Value >= 1 ──────────────────────
{
  const { T, step } = makeHarness({ townValue: 0 });
  for (let i = 0; i < 24 * 20; i++) step(1);
  assert.equal(T.debugSnapshot().caravans.length, 0, 'Town Value 0 never spawns a caravan');
}
{
  const { T, step } = makeHarness({ townValue: 10 });
  let seen = 0;
  for (let i = 0; i < 24 * 40; i++) { step(1); seen = Math.max(seen, T.debugSnapshot().caravans.length); }
  assert.ok(seen >= 1, 'high Town Value eventually spawns caravans');
  assert.ok(seen <= 2, 'never more than the active cap');
}

// ── Routing follows the road ─────────────────────────────────────────
{
  const { T, zone } = makeHarness();
  const grid = T.__test.buildZoneGrid('test', zone);
  const route = T.__test.findRoute(grid, { c: 5, r: 2 }, { c: 5, r: 57 });
  assert.ok(route, 'route found');
  const cols = route.map(index => index % grid.cols);
  assert.ok(cols.includes(20), 'route goes through the gap/road rather than through rock');
  assert.ok(route.every(index => grid.cost[index] >= 0), 'route never crosses blocked tiles');
}

// ── Trader spacing and soul dyes ─────────────────────────────────────
{
  // Buildings and vendor stations crowd the market, so several ring spots snap to open ground.
  const { T, calendar, window } = makeHarness({ townBuildings: [{ gridX: 19, gridZ: 18, footprintW: 3, footprintD: 5 }],
    marketStations: [[23, 20], [24, 20], [23, 21]].map(([col, row], i) => ({ id: `station_market_${i}`, col, row })) });
  window.SCRATCHBONES_CONFIG = { game: { dyes: { catalog: ['red', 'blue', 'gold', 'teal', 'plum'].map(k => ({ id: `dye:CLOTH:${k}`, group: 'cloth' })).concat({ id: 'dye:LEATHER:tan', group: 'leather' }) } } };
  window.ClothingDyeGroups = { groupFor: id => id === 'bandolier1' ? 'leather' : 'cloth' };
  const hours = (calendar.day + calendar.time01) * 24;
  const first = T.__test.createCaravan(10), second = T.__test.createCaravan(10);
  T.__test.state.caravans.push(first, second);
  const spots = [];
  for (const caravan of [first, second]) {
    const route = T.__test.legRoute(caravan, 1);
    caravan.legIndex = 1; caravan.dist = route.length; caravan.pauseLeft = 1;
    for (const member of caravan.members) spots.push(T.__test.memberTarget(caravan, member.index, route, hours));
  }
  spots.forEach((a, i) => spots.slice(i + 1).forEach(b => assert.ok(
    Math.hypot(a.x - b.x, a.z - b.z) >= T.TUNING.MEMBER_MIN_SEPARATION_TILES - 1e-6, 'no two traders share a spot, within or across caravans')));
  T.__test.state.caravans.length = 0;

  const member = first.members[0];
  assert.equal(new Set(member.soulDyes).size, 2, 'two distinct soul dyes are rolled at spawn');
  assert.ok(member.soulDyes.every(id => id.startsWith('dye:CLOTH:')), 'soul dyes are cloth dyes');
  member.roster = { appearance: { speciesId: 'tletingan', gender: 'male' }, equippedCosmetics: ['bandolier1', 'fine_hood'],
    appliedDyes: { TORSO: 'dye:LEATHER:tan', HOOD: 'dye:CLOTH:other', CLOTH: 'dye:CLOTH:other', PANTS: 'dye:CLOTH:other' } };
  const dyes = T.__test.memberRecord(first, member).appliedDyes;
  for (const [key, id] of Object.entries(dyes)) if (key !== 'TORSO') assert.ok(member.soulDyes.includes(id), `${key} uses a soul dye`);
  assert.equal(dyes.TORSO, 'dye:LEATHER:tan', 'leather keeps its material finish');
  assert.notEqual(dyes.HOOD, dyes.HOOD_B, 'two-color cloth shows both soul dyes');
  assert.notEqual(dyes.CLOTH, dyes.PANTS, 'single-color pieces show both soul dyes');
  const legacy = { ...first.members[1], soulDyes: [] };
  T.__test.memberRecord(first, legacy);
  assert.deepEqual(legacy.soulDyes, first.members[1].soulDyes, 'older saves derive the same stable pair');
}

// ── Authored market and footprint safety ───────────────────────────
{
  const building = { gridX: 13, gridZ: 13, footprintW: 5, footprintD: 5 }; // Occupies the old average-of-gates market point.
  const { T, calendar } = makeHarness({ townBuildings: [building], marketStations: [{ id: 'station_ginju_market_test', col: 22, row: 20 }] });
  const caravan = T.__test.createCaravan(10);
  const grid = T.__test.gridForArea('town');
  for (let row = 13; row < 18; row++) for (let col = 13; col < 18; col++) {
    assert.equal(grid.cost[row * grid.cols + col], -1, 'every authored building footprint cell is blocked');
  }
  const route = T.__test.legRoute(caravan, 1);
  assert.ok(route, 'a routed approach to the authored market is available');
  const market = route.points.at(-1);
  assert.ok(Math.hypot(market.x - 22.5, market.z - 20.5) > 0, 'merchant avoids overlapping the NPC vendor station');
  assert.ok(Math.hypot(market.x - 22.5, market.z - 20.5) <= 2.5, 'caravan stays within the authored market area');
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1], b = route.points[i];
    for (let t = 0; t <= 1; t += 0.1) {
      const c = Math.floor(a.x + (b.x - a.x) * t), r = Math.floor(a.z + (b.z - a.z) * t);
      assert.ok(grid.cost[r * grid.cols + c] >= 0, 'town route never clips a building footprint');
    }
  }
  caravan.legIndex = 1;
  caravan.dist = route.length;
  caravan.pauseLeft = 1;
  caravan.members.forEach((_, i) => {
    const point = T.__test.memberTarget(caravan, i, route, (calendar.day + calendar.time01) * 24);
    assert.ok(grid.cost[Math.floor(point.z) * grid.cols + Math.floor(point.x)] >= 0, 'stationary trader is outside all buildings');
    assert.notDeepEqual([Math.floor(point.x), Math.floor(point.z)], [22, 20], 'stationary trader does not overlap the market vendor');
  });
  assert.ok(caravan.members.every(member => member.gender === 'male'), 'new caravans contain only male traders');
  // Starting within a footprint simulates a bad stale walker position. The
  // runtime steering step must eject it rather than interpolate through walls.
  caravan._walkers = [{ root: { position: { x: 17.5, y: 0, z: 17.5 } }, applyFacingDeadzone: () => {} }];
  T.__test.steerWalkers(caravan, 0.001, (calendar.day + calendar.time01) * 24, null);
  const walked = caravan._walkers[0].root.position;
  assert.ok(grid.cost[Math.floor(walked.z) * grid.cols + Math.floor(walked.x)] >= 0, 'steering never leaves a walker inside a building');
}

// ── Rotated footprints and in-place map edits ────────────────────────
{
  // In the real town, the rotated Temple and potion shop extend beyond their
  // original unrotated bounding boxes. Share the building footprint authority.
  const rotated = { gridX: 13, gridZ: 13, footprintW: 5, footprintD: 3, rotationDeg: 270 };
  const { T } = makeHarness({ townBuildings: [rotated], marketStations: [{ id: 'market_test', col: 22, row: 20 }] });
  const before = T.__test.gridForArea('town');
  assert.equal(before.cost[17 * before.cols + 14], -1, 'rotated building extension cell is blocked');
  assert.ok(before.cost[14 * before.cols + 17] >= 0, 'unoccupied side of the original bbox stays passable');
  rotated.gridZ = 15; // Existing Map Editor objects may be updated without replacing the buildings array.
  const after = T.__test.gridForArea('town');
  assert.notEqual(after, before, 'in-place building relocation invalidates the cached grid');
  assert.ok(after.cost[13 * after.cols + 14] >= 0, 'old footprint is unblocked after moving');
  assert.equal(after.cost[19 * after.cols + 14], -1, 'new rotated footprint is blocked');
  const { T: shared, window } = makeHarness({ townBuildings: [rotated] });
  const priorGrid = shared.__test.gridForArea('town');
  window.BuildingGrassSuppression = { authoredBuildingFootprintKeys: () => new Set(['12,12', '13,12']) };
  const sharedGrid = shared.__test.gridForArea('town');
  assert.notEqual(sharedGrid, priorGrid, 'late-loaded footprint authority invalidates prior town grid');
  assert.equal(sharedGrid.cost[12 * sharedGrid.cols + 12], -1, 'shared footprint includes placement extensions');
  assert.ok(sharedGrid.cost[19 * sharedGrid.cols + 14] >= 0, 'shared footprint authority wins over the generic rectangular fallback');
}


// ── A full trip: arrival notice, road camp, market, home ────────────
{
  const { T, toasts, step, calendar } = makeHarness();
  const caravan = T.spawnCaravan(calendar.day, (calendar.day + calendar.time01) * 24);
  assert.ok(caravan, 'caravan spawned');
  assert.match(toasts[0], /southern road/, 'arrival is announced at the region entrance');
  assert.match(toasts[0], /market around/, 'arrival notice gives an ETA to the market');
  const firstLeg = T.__test.legRoute(caravan, 0);
  assert.equal(firstLeg.pauses[0]?.kind, 'camp', 'stops at the Porakaneki camp near the road');
  let sawMarket = false;
  for (let i = 0; i < 24 * 4 * 8 && T.debugSnapshot().caravans.length; i++) {
    step(0.25);
    if (caravan.legs[caravan.legIndex]?.area === 'town' && caravan.pauseLeft > 0) sawMarket = true;
  }
  assert.ok(sawMarket, 'caravan stops at the town market');
  assert.ok(toasts.some(t => /set up at the town market/.test(t)), 'market arrival is announced');
  assert.ok(toasts.some(t => /packing up/.test(t)), 'market departure is announced');
  assert.equal(T.debugSnapshot().caravans.length, 0, 'caravan leaves by the southern road and is removed');
}

// ── Night halts travel ───────────────────────────────────────────────
{
  const { T } = makeHarness();
  const caravan = T.__test.createCaravan(1);
  T.__test.legRoute(caravan, 0);
  caravan.dist = 3;
  T.__test.advance(caravan, 1 * 24 + 22, 4); // 22:00 -> 02:00
  assert.equal(caravan.dist, 3, 'no movement at night');
  T.__test.advance(caravan, 1 * 24 + 6, 1); // 06:00 -> 07:00
  assert.ok(caravan.dist > 3, 'moves again by day');
}

// ── Stock rules ──────────────────────────────────────────────────────
{
  const { T } = makeHarness({ townValue: 2, season: 'Stormtide' });
  const fish = T.__test.outOfSeasonFish('Stormtide').map(f => f.key).sort();
  assert.deepEqual([...fish], ['fish_summer', 'fish_winter'], 'only out-of-season fish');
  assert.deepEqual([...T.__test.outOfSeasonProduce('Stormtide')], ['yellowDew'], 'wet season sells dry-season produce');
  let mulberry = 7;
  const rng = () => { mulberry = (mulberry * 1103515245 + 12345) % 2147483648; return mulberry / 2147483648; };
  const counts = [0, 0, 0];
  const kasaVariants = new Set(); // All caravans must sell the same Bowl-Kasa identity regardless of wearer's gender.
  let kasaCount = 0; // Counts seeded caravans offering a physical imported bowl-kasa.
  for (let i = 0; i < 2000; i++) {
    const stock = T.__test.rollStock(rng, 2);
    const high = stock.filter(e => e.kind === 'item' && /^bar_m(\d)$/.test(e.key) && e.rare).reduce((s, e) => s + e.qty, 0); // Rarity-biased caravan imports (MetalRarity; no Town Value ceiling).
    counts[Math.min(2, high)]++;
    for (const entry of stock) {
      assert.ok(entry.price > 0 && entry.qty > 0);
      if (entry.kind === 'clothing') {
        kasaCount++;
        kasaVariants.add(entry.cosmeticId);
        assert.equal(entry.slot, 'hat');
        assert.equal(entry.qty, 1);
        assert.equal(entry.price, 121, 'caravan markup applies to the authored 55g Bowl-Kasa price');
      }
    }
  }
  assert.ok(counts[0] > counts[1] && counts[1] > counts[2] && counts[2] > 0, `high-tier bars: usually 0, sometimes 1, rarely 2 (${counts})`);
  assert.ok(kasaCount > 300 && kasaCount < 700, `bowl-kasas appear sometimes, not on every caravan (${kasaCount}/2000)`);
  assert.deepEqual([...kasaVariants], ['appearance::hat::bowlkasa'], 'there is only one physical Bowl-Kasa item');
}

// ── Buying + save/restore ────────────────────────────────────────────
{
  const { T, inventory, calendar, saves, window } = makeHarness();
  const caravan = T.spawnCaravan(calendar.day, null);
  caravan.stock = [{ id: 'item:fish_winter', kind: 'item', key: 'fish_winter', qty: 1, price: 66, label: 'Winter Fish' }];
  const result = T.buy(caravan.id, 'item:fish_winter');
  assert.equal(result.ok, true);
  assert.equal(inventory.fish_winter, 1);
  assert.equal(inventory.gold, 10000 - 66);
  assert.equal(T.buy(caravan.id, 'item:fish_winter').ok, false, 'limited stock');
  caravan.stock[0].qty = 5;
  const savesBeforeBulk = saves(); // A bulk order is one persisted transaction.
  assert.equal(T.buy(caravan.id, 'item:fish_winter', 3).ok, true);
  assert.equal(saves(), savesBeforeBulk + 1);
  assert.equal(inventory.fish_winter, 4);
  assert.equal(inventory.gold, 10000 - 66 * 4);
  assert.equal(caravan.stock[0].qty, 2);
  for (const invalid of [0, -1, 1.5, NaN, Infinity, 3]) assert.equal(T.buy(caravan.id, 'item:fish_winter', invalid).ok, false);
  assert.equal(caravan.stock[0].qty, 2);
  assert.equal(inventory.gold, 10000 - 66 * 4);
  const savesAfterBulk = saves();
  inventory.gold = 100;
  assert.equal(T.buy(caravan.id, 'item:fish_winter', 2).reason, 'gold');
  assert.equal(inventory.gold, 100);
  assert.equal(caravan.stock[0].qty, 2);
  inventory.gold = 10000 - 66 * 4;
  window.InventoryStacks = { MAX_TOTAL: 9999 };
  inventory.fish_winter = 9998;
  assert.equal(T.buy(caravan.id, 'item:fish_winter', 2).reason, 'full');
  assert.equal(inventory.fish_winter, 9998);
  assert.equal(inventory.gold, 10000 - 66 * 4);
  assert.equal(caravan.stock[0].qty, 2);
  assert.equal(saves(), savesAfterBulk, 'failed purchases do not save or change stock');
  inventory.fish_winter = 4;
  caravan.dist = 12.5;
  caravan.members[0].speciesId = 'longoran';
  caravan.members[0].roster = null;
  caravan.members[1].speciesId = 'nuhongan';
  caravan.members[1].roster = { appearance: { speciesId: 'nuhongan', gender: 'male' } };
  const saved = JSON.parse(JSON.stringify(T.serialize()));
  assert.equal(saved.caravans[0].members[0].speciesId, 'longoran');
  T.restore(null);
  assert.equal(T.debugSnapshot().caravans.length, 0);
  T.restore(saved);
  const restored = T.debugSnapshot().caravans[0];
  assert.equal(T.__test.state.caravans[0].members[0].speciesId, 'longoran');
  assert.equal(T.__test.state.caravans[0].members[1].roster.appearance.speciesId, 'nuhongan');
  assert.equal(restored.id, caravan.id);
  assert.equal(restored.dist, 12.5);
  assert.deepEqual([...restored.stock], ['Winter Fish×2@66g'], 'remaining bulk-purchase stock persists across reload');
  saved.caravans[0].members[0] = { index: 0, gender: 'female', name: 'Old Female', roster: { appearance: { speciesId: 'tletingan', gender: 'female' } } };
  T.restore(saved);
  const migrated = T.__test.state.caravans[0].members[0];
  assert.equal(migrated.gender, 'male', 'female traders in existing saves migrate to male');
  assert.notEqual(migrated.name, 'Old Female', 'migrated trader name matches male naming');
  assert.equal(migrated.roster, null, 'female cosmetics are re-rolled for male anatomy');
}

// ── Hound lineage stock ─────────────────────────────────────────────
{
  const { T, window, calendar, inventory } = makeHarness();
  const caravan = T.spawnCaravan(calendar.day, null);
  const black = { base: { color: '#111111' }, sizeClass: 'medium' };
  const brown = { base: { color: '#443322' }, sizeClass: 'medium' };
  let rolls = 0;
  const queued = [];
  window.JubmirDabinggiHounds = { escortCount: () => 2 };
  window.CreatureGenetics = { makeDefaultGenotype: () => JSON.parse(JSON.stringify(++rolls === 1 ? brown : black)) };
  window.InventoryStacks = { MAX_TOTAL: 9999, genotypeKey: JSON.stringify };
  window.LivestockItemGenotypePersistence = { commitAcquisition: (key, genotype, save) => { save(); queued.push({ key, genotype }); return true; } };
  const walker = { _slagothimTrader: true, _slagothimCaravanId: caravan.id, rec: { id: `slagothim_trader:${caravan.id}:0` } };
  const genes = T.getHoundGenotypes(walker);
  assert.equal(genes.length, 2);
  const eggs = caravan.stock.filter(entry => entry.key === 'dabinggiHoundEgg');
  assert.equal(eggs.length, 2, 'shared genes are deduplicated across all escorts');
  assert.ok(eggs.every(entry => entry.qty === 2 || entry.qty === 3));
  assert.equal(rolls, caravan.members.length * 2);
  const egg = eggs.find(entry => entry.genotype.base.color === brown.base.color);
  assert.equal(egg.genotype.base.color, genes[0].base.color);
  const original = egg.qty;
  assert.equal(T.buy(caravan.id, egg.id, 2).ok, false, 'one lineage transaction at a time');
  const gold = inventory.gold;
  window.LivestockItemGenotypePersistence.commitAcquisition = (key, genotype, save) => { assert.equal(inventory.gold, gold - egg.price); assert.equal(egg.qty, original - 1); return false; };
  assert.equal(T.buy(caravan.id, egg.id).ok, false);
  assert.equal(inventory.gold, gold);
  assert.equal(egg.qty, original);
  assert.equal(inventory.dabinggiHoundEgg, 0);
  window.LivestockItemGenotypePersistence.commitAcquisition = (key, genotype, save) => { save(); queued.push({ key, genotype }); return true; };
  for (let n = 0; n < original; n++) assert.equal(T.buy(caravan.id, egg.id).ok, true);
  assert.equal(queued.length, original);
  assert.ok(queued.every(record => record.genotype.base.color === brown.base.color));
  const saved = JSON.parse(JSON.stringify(T.serialize()));
  T.restore(saved);
  const restored = T.__test.state.caravans[0];
  assert.equal(T.getHoundGenotypes(walker)[0].base.color, brown.base.color);
  assert.equal(restored.stock.find(entry => entry.id === egg.id).qty, 0);
  assert.equal(T.buy(caravan.id, egg.id).ok, false);
  assert.equal(rolls, caravan.members.length * 2, 'reload does not regenerate hounds or restock sold eggs');
}

// ── Imported clothing purchases ─────────────────────────────────────
{
  const { T, calendar, inventory, packClothing, window, saves } = makeHarness();
  const caravan = T.spawnCaravan(calendar.day, null); // Purchase against a real saved caravan's stock.
  const cosmeticId = 'appearance::hat::bowlkasa'; // Single reusable item; recipient determines the sprite.
  const catalogue = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/config/cosmetics/index.json'), 'utf8')); // Shipped headwear registration authority.
  assert.ok(catalogue.entries.some(article => article.id === cosmeticId), 'canonical Bowl-Kasa is registered');
  for (const legacyId of ['appearance::Kenkari_M::kenk_bowlkasa', 'appearance::Kenkari_F::kenk_bowlkasa']) {
    assert.ok(catalogue.entries.some(article => article.id === legacyId), 'older gendered cosmetic IDs remain loadable');
  }
  const entry = { id: `clothing:${cosmeticId}`, kind: 'clothing', cosmeticId, slot: 'hat', qty: 1,
    price: 121, sellPrice: 22, label: 'Bowl-Kasa', desc: 'Carved wooden headwear' }; // Single caravan garment listing.
  caravan.stock = [entry];
  const goldBefore = inventory.gold; // Purchase debit must be part of the Pack grant's own save.
  const savesBefore = saves(); // Used to prove the caravan does not write a second expensive full-member save.
  entry.qty = 2; // Even malformed or legacy stock must not enable a bulk clothing grant.
  assert.equal(T.buy(caravan.id, entry.id, 2).reason, 'quantity');
  assert.equal(inventory.gold, goldBefore);
  assert.equal(entry.qty, 2);
  assert.equal(packClothing.length, 0);
  assert.equal(saves(), savesBefore);
  entry.qty = 1;
  assert.equal(T.buy(caravan.id, entry.id).ok, true);
  assert.equal(inventory.gold, goldBefore - 121);
  assert.equal(entry.qty, 0);
  assert.equal(packClothing.length, 1);
  assert.equal(packClothing[0].cosmeticId, cosmeticId);
  assert.equal(packClothing[0].slot, 'hat');
  assert.equal(packClothing[0].sellPrice, 22);
  assert.equal(packClothing[0].sprite, 'assets/cosmetics/clothes/hat/bowlkasa-front.png',
    'the imported hat uses its real authored front PNG as the Pack icon fallback');
  assert.equal(saves(), savesBefore + 1, 'a clothing purchase performs one world-member save, not two');
  const persisted = JSON.parse(JSON.stringify(T.serialize())); // Simulates the snapshot the Pack grant just saved.
  assert.equal(persisted.caravans.find(c => c.id === caravan.id).stock[0].qty, 0,
    'the clothing grant saves sold-out stock and money as one transaction');
  assert.equal(inventory[`cosmetic:${cosmeticId}`], undefined, 'clothing must never be a numeric bag item');
  assert.equal(T.buy(caravan.id, entry.id).ok, false, 'sold-out hats cannot be duplicated');
  entry.qty = 1;
  window.EquipmentPanel.grantPackClothing = () => null;
  const refused = T.buy(caravan.id, entry.id); // VM results belong to a different JS realm; compare public fields rather than object prototypes.
  assert.equal(refused.ok, false, 'unavailable Pack refuses the purchase');
  assert.equal(refused.reason, 'clothing', 'failed grant returns the expected reason');
  assert.equal(inventory.gold, goldBefore - 121, 'failed clothing grants never charge the player');
  assert.equal(entry.qty, 1, 'failed clothing grants retain caravan stock');
  assert.equal(saves(), savesBefore + 1, 'rejected clothing grants never save a false purchase');
}

// ── Dev Companion panel ──────────────────────────────────────────────
(async () => {
  const { T, window } = makeHarness({ townValue: 0 });
  const panel = window.DevCompanion.panels.get('slagothim-traders');
  assert.ok(panel, 'registers a Dev Companion panel');
  assert.equal(panel.when(), true);
  assert.match(panel.render().summary, /TV 0/);
  assert.equal((await panel.onAction('townValue', { delta: 1 })).townValue, 1, '+1 raises Town Value through TownMine');
  assert.equal(window.TownMine.getTownValue(), 1);
  assert.equal((await panel.onAction('townValue', { value: 5 })).townValue, 5);
  const spawned = await panel.onAction('spawn', {});
  assert.equal(spawned.ok, true, 'spawn button brings a caravan in');
  const view = panel.render();
  assert.ok(view.actions.some(action => action.id === 'skip' && action.args.id === spawned.id), 'per-caravan controls are listed');
  const caravan = T.debugSnapshot().caravans[0];
  assert.equal((await panel.onAction('skip', { id: spawned.id })).ok, true);
  assert.notEqual(T.debugSnapshot().caravans[0].dist + T.debugSnapshot().caravans[0].pauseLeft, caravan.dist + caravan.pauseLeft, 'skip moves the caravan to its next stop');
  const refused = await panel.onAction('goTo', { id: spawned.id }); // Harness has no travelTo and the player is on the farm.
  assert.equal(refused.ok, false, 'Go to fails cleanly instead of teleporting within the wrong area');
  assert.equal((await panel.onAction('dismiss', { id: spawned.id })).ok, true);
  assert.equal(T.debugSnapshot().caravans.length, 0, 'dismiss removes it');
  const { T: traders, window: traderWindow } = makeHarness();
  let genderOverride = null;
  traderWindow.BanditCombat = {
    loadGangConfig: async () => ({}),
    rollRoster: async (_cfg, _rank, _name, gender) => {
      genderOverride = gender;
      return { appearance: { speciesId: 'tletingan', gender }, equippedCosmetics: [], appliedDyes: {} };
    },
  };
  const member = traders.__test.createCaravan(3).members[0];
  await traders.__test.rollMemberRoster(member);
  assert.equal(genderOverride, 'male', 'shared bandit clothing generator receives a male-only override');
  assert.equal(member.roster.appearance.gender, 'male', 'roster never switches a trader to female');
  // Use the real garment policy: every trader is clothed, even a saved or fallback roster.
  for (const file of ['docs/config/pants-rigs.js', 'docs/js/pants-rig-core.js', 'docs/js/pants-garment-renderer.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), traderWindow, { filename: file });
  }
  const caravanForPants = traders.__test.createCaravan(3); // Synthetic caravan for wardrobe-only checks.
  const renderer = traderWindow.PantsGarmentRenderer; // Production garment owner, not a stub.
  for (const speciesId of ['tletingan', 'nuhongan', 'longoran']) {
    const cached = { index: 0, speciesId, gender: 'male', name: 'Trader', roster: {
      appearance: { speciesId, gender: 'male' }, equippedCosmetics: ['tankan_tunic'], appliedDyes: { CLOTH: 'dye:CLOTH:teal' },
    } }; // Simulates an older saved caravan without real pants.
    const rec = traders.__test.memberRecord(caravanForPants, cached);
    assert.equal(renderer.garmentForCosmetics(rec.equippedCosmetics), 'pants_basic', speciesId);
    assert.equal(rec.appliedDyes.PANTS, 'dye:CLOTH:teal');
    assert.ok(rec.equippedCosmetics.includes('tankan_tunic'));
    assert.equal(renderer.resolvePresentation({ speciesId, gender: 'male', cosmetics: rec.equippedCosmetics }).fallback, false);
    assert.equal(traders.__test.memberRecord(caravanForPants, cached).equippedCosmetics.filter(id => id === 'pants_basic').length, 1);
    assert.ok(cached.roster.equippedCosmetics.includes('pants_basic'), 'cached roster retains the garment');
    cached.roster.equippedCosmetics = ['draped_pants'];
    cached.roster.appliedDyes.PANTS = 'dye:CLOTH:brown';
    const dressed = traders.__test.memberRecord(caravanForPants, cached);
    assert.equal(renderer.garmentForCosmetics(dressed.equippedCosmetics), 'draped_pants');
    assert.equal(dressed.appliedDyes.PANTS, 'dye:CLOTH:brown');
    const fallback = traders.__test.memberRecord(caravanForPants, { ...cached, roster: null });
    assert.equal(renderer.garmentForCosmetics(fallback.equippedCosmetics), 'pants_basic', 'fallback roster has real pants');
  }
  console.log('slagothim traders: ok');
})().catch(error => { console.error(error); process.exit(1); });

{
  const {T}=makeHarness({tactics:true});
  let seed=7,seen=0;const rng=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for(let n=0;n<1000;n++){
    const offers=T.__test.rollStock(rng,2).filter(e=>String(e.key).startsWith('battleTactic'));
    assert.ok(offers.length<=1);
    if(offers.length){seen++;assert.equal(offers[0].key,'battleTacticVaultScroll');assert.equal(offers[0].qty,1);assert.equal(offers[0].rare,true);}
  }
  assert.ok(seen>30&&seen<140,'Vault has rare, nonzero caravan stock');
}
