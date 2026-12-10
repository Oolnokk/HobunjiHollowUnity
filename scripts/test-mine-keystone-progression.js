#!/usr/bin/env node
'use strict';

// Stage 3: mine tier access, keystone chambers, keystone crafting, ladder gating and
// ruin upgrade-ore rewards — all executed from production modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p, 'utf8');

const config = JSON.parse(read('docs/config/town-mine.json'));
const reinforcementWin = {};
vm.runInNewContext(read('docs/js/metal-reinforcement.js'), { window: reinforcementWin });
const R = reinforcementWin.MetalReinforcement;

const floor = []; for (let r = 1; r <= 30; r++) for (let c = 1; c <= 30; c++) floor.push([c, r]);
let rngState = 3;
const ctx = {
  console, Date, Math, setTimeout, fetch: async () => ({ ok: true, json: async () => config }),
  window: {
    MetalReinforcement: R, InventoryStacks: require('./lib/inventory-stacks'),
    WildernessMapGenerator: { makeRng: () => () => ((rngState = (rngState * 16807) % 2147483647) / 2147483647) },
    CavernGenerator: { generateCavernFloor: () => ({ cols: 32, rows: 32, floor, exitTiles: [[2, 2]], exitCol: 2, exitRow: 2, mesh: {} }) },
  },
};
vm.createContext(ctx);
vm.runInContext(read('docs/js/town-mine.js'), ctx);
const mine = ctx.window.TownMine;

(async () => {
  let saves = 0, area = null, travelled = null;
  const inventory = {};
  mine.init({ inventory, save: () => saves++, refreshInventory() {}, getCurrentArea: () => area, travelToFloor: f => { travelled = f; } });

  // ── Save migration / grandfathering ─────────────────────────────────────
  mine.restore({ deepestFloor: 0, unlockedShortcutTiers: [] });
  assert.equal(mine.unlockedMineTier(), 1, 'new world starts at tier 1');
  mine.restore({ deepestFloor: 37, unlockedShortcutTiers: [] });
  assert.equal(mine.unlockedMineTier(), 4, 'pre-keystone save keeps the tier it legitimately reached');
  mine.restore({ deepestFloor: 12, unlockedShortcutTiers: [1, 2, 3] });
  assert.equal(mine.unlockedMineTier(), 4, 'purchased ladders keep the tier they lead into');
  mine.restore({ deepestFloor: 100, unlockedShortcutTiers: [] });
  assert.equal(mine.unlockedMineTier(), 9, 'grandfathering never opens the sealed floors 91–100');
  mine.restore({ deepestFloor: 95, unlockedShortcutTiers: [], unlockedMineTier: 2, learnedKeystoneRecipes: ['nickel', 7, null] });
  assert.equal(mine.unlockedMineTier(), 2, 'an explicit saved tier wins over deepestFloor');
  assert.deepEqual([...mine.serialize().learnedKeystoneRecipes], ['nickel'], 'malformed recipe entries are dropped');
  assert.equal(mine.serialize().unlockedMineTier, 2, 'tier round-trips through the save');

  // ── Access authority ───────────────────────────────────────────────────
  mine.restore({ deepestFloor: 10, unlockedShortcutTiers: [], unlockedMineTier: 1 });
  assert.equal(mine.canEnterFloor(10), true);
  assert.equal(mine.canEnterFloor(11), false, 'tier 2 is locked until its keystone');
  assert.equal(mine.canEnterFloor(0), false);
  mine.restore({ unlockedMineTier: 9 });
  assert.equal(mine.canEnterFloor(90), true);
  assert.equal(mine.canEnterFloor(91), false, 'floor 91+ is sealed even at the highest tier');
  const game = read('docs/game.js');
  const enterStart = game.indexOf('function enterBuilding(');
  assert(/canEnterFloor\(requestedMineFloor\)[\s\S]{0,400}SAFE_ROOM_ID/.test(game.slice(enterStart, enterStart + 1200)), 'every route into a mine floor passes the access gate in enterBuilding');

  // ── Boundary floors: no descent holes, a reserved keystone chamber ─────
  mine.restore({ unlockedMineTier: 9 });
  for (const floorNo of [10, 20, 50, 90]) {
    const map = await mine.synthesizeFloorMapData(mine.mapIdForFloor(floorNo));
    assert.equal(map.mineCanDescend, false, `floor ${floorNo} never opens an ordinary descent hole`);
    const keys = JSON.parse(JSON.stringify(map.furniture.map(f => f.itemKey))).sort();
    assert.deepEqual(keys, ['mineCipherPillarFurniture', 'mineCipherPillarFurniture', 'mineGreatDoorFurniture', 'mineKeystoneTerminalFurniture']); // Fallback layout here (stubbed carve); the carved chamber is covered by test-mine-keystone-chamber.js.
    const taken = new Set([...map.oreRocks, ...map.mineEnemySpawns].map(e => `${e.col},${e.row}`));
    for (const f of map.furniture) assert(!taken.has(`${f.col},${f.row}`), 'rocks/enemies never cover chamber pieces');
    assert.equal(map.mineKeystoneChamber.sealed, floorNo === 90, 'only floor 90 is sealed');
  }
  const ordinary = await mine.synthesizeFloorMapData(mine.mapIdForFloor(15));
  assert.equal(ordinary.mineCanDescend, true);
  assert.equal(ordinary.furniture.length, 0);

  // ── Terminal, keystone, Great Door ─────────────────────────────────────
  mine.restore({ deepestFloor: 20, unlockedShortcutTiers: [], unlockedMineTier: 2 });
  const k2 = mine.keystoneForTier(2);
  assert.deepEqual(JSON.parse(JSON.stringify(k2.ingredients)), { ore_nickel: 20, ore_cobalt: 5 }, 'Nickel keystone = 20 Nickel + 5 Cobalt ore');
  assert.equal(mine.keystoneForTier(9), null, 'no Kanthium keystone: Adamaercium is sealed');
  area = mine.mapIdForFloor(20);
  const terminal = mine.makeKeystoneTerminalInteractable();
  const door = mine.makeGreatDoorInteractable();
  assert.equal(mine.hasLearnedKeystone(2), false);
  assert.equal(door.onAction('obj_mine_great_door').ok, false, 'door refuses without a keystone');
  assert.equal(travelled, null);
  assert.equal(terminal.onAction('obj_mine_terminal').ok, true);
  assert.equal(mine.hasLearnedKeystone(2), true, 'the terminal teaches the recipe permanently');

  // Crafting panel forges it from the learned recipe only.
  const craftWin = { TownMine: mine, InventoryStacks: { MAX_TOTAL: 9999 } };
  vm.runInNewContext(read('docs/js/crafting-panel.js'), { window: craftWin, document: { querySelectorAll: () => [], getElementById: () => null }, console });
  const toasts = [];
  craftWin.CraftingPanel.init({ inventory, clampInventoryStack() {}, showToast: m => toasts.push(m), buildInventoryGrid() {}, saveMemberWorldData() {}, ITEM_DEFS: {}, esc: String });
  assert.deepEqual(JSON.parse(JSON.stringify(craftWin.CraftingPanel.learnedKeystones().map(k => k.tier))), [2], 'only learned keystones are listed');
  Object.assign(inventory, { ore_nickel: 20, ore_cobalt: 4 });
  assert.equal(craftWin.CraftingPanel.craftKeystone(2), false, 'missing next-tier ore blocks forging');
  inventory.ore_cobalt = 5;
  assert.equal(craftWin.CraftingPanel.craftKeystone(3), false, 'unlearned keystones cannot be forged');
  assert.equal(craftWin.CraftingPanel.craftKeystone(2), true);
  assert.deepEqual([inventory.ore_nickel, inventory.ore_cobalt, inventory.keystone_nickel], [0, 0, 1]);

  const door2 = door.onAction('obj_mine_great_door');
  assert.equal(door2.ok, true);
  assert.equal(inventory.keystone_nickel, 0, 'the keystone is consumed');
  assert.equal(mine.unlockedMineTier(), 3, 'tier 3 is permanently open');
  assert.equal(travelled, 21, 'the door leads on to the next floor');
  travelled = null;
  assert.equal(door.onAction('obj_mine_great_door').ok, true, 'later visits need no keystone');
  assert.equal(travelled, 21);

  area = mine.mapIdForFloor(90);
  mine.restore({ unlockedMineTier: 9 });
  const sealed = mine.makeGreatDoorInteractable().onAction('obj_mine_great_door');
  assert.equal(sealed.ok, false);
  assert.equal(sealed.message, 'The passage beyond remains sealed.');
  assert.equal(mine.makeKeystoneTerminalInteractable().onAction('obj_mine_terminal').message, 'The passage beyond remains sealed.');

  // ── Ladder returns to the Great Door before its keystone is used ──────
  for (let tier = 1; tier <= 9; tier++) {
    const floor = tier * 10; // Expected chamber floor, including the sealed final door.
    mine.restore({ deepestFloor: floor - 1, unlockedMineTier: tier });
    assert.equal((await mine.ladderRows())[tier - 1].reached, false, 'one floor short is not enough');
    mine.recordFloorReached(floor);
    const rows = await mine.ladderRows();
    assert.equal(rows[tier - 1].targetFloor, floor, 'shortcut targets its own Great Door floor');
    assert.equal(rows[tier - 1].reached, true, 'reaching the chamber qualifies before opening the door');
    assert.equal(config.ladderUpgrades[tier - 1].targetFloor, floor, 'authored destination agrees with chamber progression');
    assert.equal(mine.canEnterFloor(floor + 1), false, 'ladder eligibility cannot unlock the next mine tier');
    if (tier < 9) assert.equal(rows[tier].reached, false, 'the next extension is not yet eligible');
  }
  mine.restore({ deepestFloor: 20, unlockedShortcutTiers: [1], unlockedMineTier: 2, townValue: 1 });
  const restoredRows = await mine.ladderRows(); // Existing purchases keep their identities and become chamber shortcuts.
  assert.equal(restoredRows[0].unlocked, true);
  assert.equal(restoredRows[0].targetFloor, 10);
  assert.equal(mine.getTownValue(), 1);
  mine.restore({ deepestFloor: 90, unlockedMineTier: 2 });
  assert.equal((await mine.ladderRows())[8].reached, false, 'inconsistent save depth cannot bypass mine access');

  // ── Ruin chest upgrade ore ────────────────────────────────────────────
  const src = read('docs/js/dev-random-ruin-dungeon-chests.js');
  const start = src.indexOf('  const RUIN_TIER_INDEX'), end = src.indexOf('  function clampTier(');
  const chestCtx = { window: { MetalReinforcement: R, TownMine: { unlockedMineTier: () => 3 } }, random: Math.random, Math };
  vm.runInNewContext(src.slice(start, end) + '\nthis.rollUpgradeOre = rollUpgradeOre; this.ORE_REWARDS = ORE_REWARDS;', chestCtx);
  const roll = (formulaTier, rewardRole, values) => { let i = 0; return JSON.parse(JSON.stringify(chestCtx.rollUpgradeOre({ formulaTier, rewardRole }, () => values[Math.min(i++, values.length - 1)]))); };
  // T = 3 (cobalt); T+1 = titanium; T+2 = zirconium.
  assert.deepEqual(roll('cave', 'ordinary', [0.99]), {}, 'Tier I ordinary: only a chance');
  assert.deepEqual(roll('cave', 'ordinary', [0, 0]), { ore_cobalt: 2 });
  assert.deepEqual(roll('hole', 'ordinary', [0.99]), { ore_cobalt: 6 }, 'Tier II ordinary: 4–6 T');
  assert.deepEqual(roll('lich', 'ordinary', [0]), { ore_titanium: 2 }, 'Tier III ordinary: 2–3 T+1');
  assert.deepEqual(roll('cave', 'outer', [0]), { ore_cobalt: 4 }, 'Tier I final chests: 4–6 T');
  assert.deepEqual(roll('cave', 'central', [0.99]), { ore_cobalt: 6 });
  assert.deepEqual(roll('hole', 'outer', [0, 0.99]), { ore_cobalt: 4 }, 'Tier II outer: T+1 only on a small chance');
  assert.deepEqual(roll('hole', 'outer', [0, 0, 0]), { ore_cobalt: 4, ore_titanium: 2 });
  assert.deepEqual(roll('hole', 'central', [0, 0]), { ore_cobalt: 4, ore_titanium: 2 }, 'Tier II central: guaranteed 2–3 T+1 on top of T');
  assert.deepEqual(roll('lich', 'central', [0, 0.99, 0]), { ore_cobalt: 4, ore_titanium: 4 }, 'Tier III central: advanced pool 75% → 4–6 T+1');
  assert.deepEqual(roll('lich', 'central', [0, 0, 0]), { ore_cobalt: 4, ore_zirconium: 2 }, 'Tier III central: advanced pool 25% → 2–3 T+2');
  assert.deepEqual(roll('lich', 'outer', [0, 0.99]), { ore_cobalt: 4 }, 'Tier III outer: advanced pool only on a chance');
  assert.deepEqual(JSON.parse(JSON.stringify(chestCtx.rollUpgradeOre({ formulaTier: 'lich', rewardRole: 'central', culture: 'hachutu' }, () => 0))), {}, 'Hachutu chests are unchanged');
  chestCtx.window.TownMine.unlockedMineTier = () => 9;
  assert.deepEqual(roll('lich', 'central', [0, 0, 0]), { ore_kanthium: 6 }, 'rewards above the cap fall back to Kanthium (never Adamaercium)');
  assert(src.indexOf('rollUpgradeOre(chest)') < src.indexOf('Old/local pool overrides') && src.indexOf('rollUpgradeOre(chest)') > src.indexOf('for (let bonusIndex'), 'ore is rolled once, after (outside) the bonus-drop loop');
  const sanctum = read('docs/js/dev-random-ruin-sanctum.js');
  assert(/rewardRole: central \? 'central' : 'outer'/.test(sanctum), 'sanctum vault assigns explicit outer/central roles');
  console.log('Mine keystone progression passed: access gate, grandfathering, chambers, recipes, keystones, ladders, ruin ore table.');
})().catch(error => { console.error(error); process.exit(1); });
