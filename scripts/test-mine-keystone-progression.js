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

  // ── Explicit developer permission reset (no automatic migration) ────────
  mine.restore({ deepestFloor: 37, unlockedShortcutTiers: [1, 2, 3], townValue: 3,
    improvements: ['foundry'], discoveredOreKeys: ['copper'], learnedKeystoneRecipes: ['nickel'] });
  const beforeReset = JSON.parse(JSON.stringify(mine.serialize()));
  const inventoryBeforeReset = { ...inventory, keystone_nickel: 2 };
  Object.assign(inventory, inventoryBeforeReset);
  let savedReset = null, saveMode = 'ok', resetWrites = 0;
  mine.init({ inventory, getCurrentArea: () => area, save: () => {
    resetWrites++;
    if (saveMode === 'throw') throw new Error('test write failure');
    if (saveMode === 'false') return false;
    savedReset = JSON.parse(JSON.stringify(mine.serialize()));
    return true;
  }, travelToFloor: f => { travelled = f; } });
  area = 'farm';
  assert.equal(mine.resetTierPermissions().ok, false, 'cannot reset before gameplay starts');
  ctx.window.__hobunjiGameStarted = true;
  for (const floorNo of [10, 37]) {
    area = mine.mapIdForFloor(floorNo);
    assert.equal(mine.resetTierPermissions().ok, false, 'leave the live numbered floor before reset');
  }
  assert.equal(resetWrites, 0);
  area = mine.SAFE_ROOM_ID;
  for (const mode of ['false', 'throw']) {
    saveMode = mode;
    assert.equal(mine.resetTierPermissions().ok, false, 'failed persistence must not report success');
    assert.deepEqual(JSON.parse(JSON.stringify(mine.serialize())), beforeReset);
  }
  saveMode = 'ok';
  assert.equal(mine.resetTierPermissions().ok, true);
  assert.deepEqual(savedReset, { ...beforeReset, unlockedMineTier: 1 }, 'only permission changes');
  assert.deepEqual(inventory, inventoryBeforeReset, 'no item or key is removed or refunded');
  mine.restore(savedReset);
  assert.equal(mine.unlockedMineTier(), 1, 'legacy depth and ladders cannot re-grandfather the explicit reset');
  assert.equal(mine.canEnterFloor(10), true);
  assert.equal(mine.canEnterFloor(11), false);
  assert.equal(mine.useKeystone(1).needsKeystone, true, 'floor 10 requires its keystone again');
  const resetRows = await mine.ladderRows();
  assert.equal(resetRows[0].unlocked, true, 'purchased first shortcut remains');
  assert.equal(resetRows[1].unlocked, true, 'purchased deeper shortcut remains owned');
  assert.equal(mine.canEnterFloor(resetRows[1].targetFloor), false, 'deeper shortcut cannot bypass reset');
  const writesBeforeNoop = resetWrites;
  assert.equal(mine.resetTierPermissions().ok, true);
  assert.equal(resetWrites, writesBeforeNoop, 'already reset does not write again');
  delete inventory.keystone_nickel;
  delete ctx.window.__hobunjiGameStarted;
  area = null;
  mine.init({ inventory, save: () => saves++, refreshInventory() {}, getCurrentArea: () => area, travelToFloor: f => { travelled = f; } });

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
    assert.deepEqual(keys, ['mineCipherPillarFurniture', 'mineCipherPillarFurniture', 'mineCipherPillarFurniture', 'mineCipherPillarFurniture', 'mineGreatDoorFurniture', 'mineKeystoneTerminalFurniture']); // Fallback layout here (stubbed carve); the carved chamber is covered by test-mine-keystone-chamber.js.
    const pillars = map.furniture.filter(f => f.itemKey === 'mineCipherPillarFurniture');
    assert.deepEqual([...pillars.map(f => f.mineCipherSlot)].sort(), [0,1,2,3]);
    const colliders = new Set(map.colliders.map(t => t.join(',')));
    for (const p of pillars) assert(colliders.has(`${p.col},${p.row}`));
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

  // ── Settings reset button: real controller, minimal DOM ─────────────────
  {
    const nodes = new Map(); // Indexed by the same ids the production panel binds.
    function makeResetNode() {
      return { style: {}, dataset: {}, listeners: {}, setAttribute(k, v) { this[k] = v; },
        addEventListener(k, v) { this.listeners[k] = v; },
        set innerHTML(v) { const match = v.match(/id="([^"]+)"/); if (match) nodes.set(match[1], makeResetNode()); } };
    }
    const anchor = { after(...rows) { for (const row of rows) if (row.id) nodes.set(row.id, row); } };
    nodes.set('modeShiftList', { closest: () => anchor });
    nodes.set('settingDevMode', { checked: false });
    const document = { getElementById: id => nodes.get(id), querySelector: () => ({}), createElement: makeResetNode };
    let confirmReset = false, calls = 0;
    const window = { __hobunjiGameStarted: true, confirm: () => confirmReset,
      TownMine: { resetTierPermissions: () => { calls++; return { ok: true, message: 'Saved' }; } } };
    vm.runInNewContext(read('docs/js/input-settings-panel.js'), { window, document });
    window.InputSettingsPanel.init({});
    const button = nodes.get('resetMineTierPermissionsBtn');
    button.listeners.click();
    assert.equal(calls, 0, 'Dev Mode off cannot reset');
    nodes.get('settingDevMode').checked = true;
    button.listeners.click();
    assert.equal(calls, 0, 'cancelled confirmation cannot reset');
    confirmReset = true;
    window.__hobunjiGameStarted = false;
    button.listeners.click();
    assert.equal(calls, 0, 'no live world cannot reset');
    window.__hobunjiGameStarted = true;
    button.listeners.click();
    assert.equal(calls, 1, 'confirmed click delegates once');
    assert.equal(nodes.get('progressionResetStatus').textContent, 'Saved', 'result is visible in game');
  }

  // ── Purchase atomicity, saved ownership, and actual ladder UI callbacks ──
  const makeNode = () => ({
    style: {}, children: [], listeners: {},
    set innerHTML(value) { this.html = value; this.children.length = 0; },
    get innerHTML() { return this.html; },
    appendChild(child) { this.children.push(child); },
    addEventListener(event, fn) { this.listeners[event] = fn; },
  }); // Minimal DOM with real production button event handlers.
  const slots = Object.fromEntries(['[data-summary]', '[data-shortcuts]', '[data-upgrades]'].map(key => [key, makeNode()]));
  const panel = makeNode();
  panel.querySelector = selector => slots[selector];
  ctx.document = { getElementById: () => panel, createElement: makeNode };
  for (let tier = 1; tier <= 9; tier++) {
    const upgrade = config.ladderUpgrades[tier - 1]; // Exact material quote for this tier.
    const bar = 'bar_' + config.ladderMetalKeys[tier - 1];
    const previous = Array.from({ length: tier - 1 }, (_, i) => i + 1);
    const stock = { gold: upgrade.gold, stone: upgrade.stone, woodLog: upgrade.wood, [bar]: upgrade.metalBars };
    mine.init({ inventory: stock, woodItemKeys: ['woodLog'], save: () => saves++, travelToFloor: f => { travelled = f; } });
    mine.restore({ deepestFloor: tier * 10, unlockedMineTier: tier, unlockedShortcutTiers: previous, townValue: tier - 1 });
    const before = saves;
    const outcomes = await Promise.all([mine.buildLadderTier(tier), mine.buildLadderTier(tier)]);
    assert.equal(outcomes.filter(result => result.ok).length, 1, 'simultaneous requests may purchase a tier only once');
    assert.deepEqual(Object.values(stock), [0, 0, 0, 0], 'resources are deducted once');
    assert.equal(saves, before + 1, 'successful purchase saves once');
    assert.equal(mine.getTownValue(), tier, 'town value rises exactly once');
    assert.equal(mine.unlockedMineTier(), tier, 'purchase does not grant access to the next tier');
    mine.restore(mine.serialize());
    await mine.openLadderPanel();
    const buttons = slots['[data-shortcuts]'].children;
    assert.equal(buttons.length, tier + 1, 'all built destinations and Floor 1 appear');
    const button = buttons.at(-1);
    assert.equal(button.textContent, '🪜 Floor ' + tier * 10);
    travelled = null;
    button.listeners.click();
    assert.equal(travelled, tier * 10, 'actual ladder callback travels to the chamber');
    travelled = null;
    button.listeners.click();
    assert.equal(travelled, null, 'closed ladder cannot trigger duplicate travel');
    await mine.openLadderPanel();
    const staleButton = slots['[data-shortcuts]'].children.at(-1);
    mine.restore({ deepestFloor: tier * 10, unlockedMineTier: tier, unlockedShortcutTiers: previous });
    staleButton.listeners.click();
    assert.equal(travelled, null, 'a stale button cannot use a shortcut absent from the restored world');
  }
  // A button rendered before a reset must not remain an access bypass.
  mine.restore({ deepestFloor: 20, unlockedMineTier: 2, unlockedShortcutTiers: [1, 2] });
  ctx.window.__hobunjiGameStarted = true;
  mine.init({ getCurrentArea: () => mine.SAFE_ROOM_ID, save: () => true, travelToFloor: f => { travelled = f; } });
  await mine.openLadderPanel();
  const oldDeepShortcut = slots['[data-shortcuts]'].children.at(-1);
  assert.equal(oldDeepShortcut.textContent, '🪜 Floor 20');
  assert.equal(mine.resetTierPermissions().ok, true);
  travelled = null;
  oldDeepShortcut.listeners.click();
  assert.equal(travelled, null, 'stale deep shortcut refuses after reset');
  await mine.openLadderPanel();
  assert.deepEqual(slots['[data-shortcuts]'].children.map(button => button.textContent), ['🪜 Floor 1', '🪜 Floor 10']);
  delete ctx.window.__hobunjiGameStarted;
  mine.init({ inventory: {}, woodItemKeys: ['woodLog'], save: () => saves++, travelToFloor: f => { travelled = f; } });
  mine.restore({ deepestFloor: 20, unlockedMineTier: 2 });
  await mine.openLadderPanel();
  const blockedCard = slots['[data-upgrades]'].children[1];
  assert.match(blockedCard.innerHTML, /build Tier 1 first/, 'reached but non-sequential extension explains its prerequisite');
  assert.equal(blockedCard.children[0].disabled, true);
  assert.equal((await mine.buildLadderTier(2)).ok, false, 'direct calls enforce the same prerequisite');

  // ── Ruin chest upgrade ore ────────────────────────────────────────────
  const src = read('docs/js/dev-random-ruin-dungeon-chests.js');
  const start = src.indexOf('  const RUIN_TIER_INDEX'), end = src.indexOf('  function clampTier(');
  const chestCtx = { window: { MetalReinforcement: R, TownMine: { unlockedMineTier: () => 3 } }, random: Math.random, Math };
  vm.runInNewContext(src.slice(start, end) + '\nthis.rollUpgradeOre = rollUpgradeOre; this.ORE_REWARDS = ORE_REWARDS;', chestCtx);
  const roll = (formulaTier, rewardRole, values) => { let i = 0; return JSON.parse(JSON.stringify(chestCtx.rollUpgradeOre({ formulaTier, rewardRole }, () => values[Math.min(i++, values.length - 1)]))); };
  // T = 3 (cobalt); T+1 = titanium; T+2 = zirconium.
  assert.deepEqual(roll('cave', 'ordinary', [0.99]), {}, 'Tier I ordinary: only a chance');
  assert.deepEqual(roll('cave', 'ordinary', [0, 0]), { ore_cobalt: 2 });
  assert.deepEqual(roll('hole', 'ordinary', [0.99]), { ore_cobalt: 7 }, 'Tier II ordinary: 5–7 T');
  assert.deepEqual(roll('lich', 'ordinary', [0]), { ore_titanium: 3 }, 'Tier III ordinary: 3–4 T+1');
  assert.deepEqual(roll('cave', 'outer', [0]), { ore_cobalt: 4 }, 'Tier I outer: 4–6 T');
  assert.deepEqual(roll('cave', 'central', [0.99, 0.99]), { ore_cobalt: 6, ore_titanium: 3 }, 'Tier I central: guaranteed 2–3 T+1 on top of T');
  assert.deepEqual(roll('hole', 'outer', [0, 0.99]), { ore_cobalt: 4 }, 'Tier II outer: T+1 only on a small chance');
  assert.deepEqual(roll('hole', 'outer', [0, 0, 0]), { ore_cobalt: 4, ore_titanium: 3 });
  assert.deepEqual(roll('hole', 'central', [0, 0]), { ore_cobalt: 4, ore_titanium: 3 }, 'Tier II central: guaranteed 3–4 T+1 on top of T');
  assert.deepEqual(roll('lich', 'central', [0, 0.99, 0]), { ore_cobalt: 4, ore_titanium: 5 }, 'Tier III central: advanced pool 70% → 5–7 T+1');
  assert.deepEqual(roll('lich', 'central', [0, 0, 0]), { ore_cobalt: 4, ore_zirconium: 3 }, 'Tier III central: advanced pool 30% → 3–4 T+2');
  assert.deepEqual(roll('lich', 'outer', [0, 0.99]), { ore_cobalt: 4 }, 'Tier III outer: advanced pool only on a chance');
  assert.deepEqual(roll('hole', 'outer', [0, 0.249, 0.99]), { ore_cobalt: 4, ore_titanium: 4 }, 'Tier II outer bonus just below 25%');
  assert.deepEqual(roll('hole', 'outer', [0, 0.25]), { ore_cobalt: 4 }, 'Tier II outer bonus cutoff');
  assert.deepEqual(roll('lich', 'outer', [0, 0.399, 0.299, 0.99]), { ore_cobalt: 4, ore_zirconium: 4 }, 'Tier III outer advanced and two-ahead thresholds');
  assert.deepEqual(roll('lich', 'outer', [0, 0.4]), { ore_cobalt: 4 }, 'Tier III outer bonus cutoff');
  assert.deepEqual(roll('lich', 'central', [0, 0.3, 0.99]), { ore_cobalt: 4, ore_titanium: 7 }, 'Tier III central next-tier branch at cutoff');
  assert.deepEqual(JSON.parse(JSON.stringify(chestCtx.rollUpgradeOre({ formulaTier: 'lich', rewardRole: 'central', culture: 'hachutu' }, () => 0))), {}, 'Hachutu chests are unchanged');
  chestCtx.window.TownMine.unlockedMineTier = () => 9;
  assert.deepEqual(roll('lich', 'central', [0, 0, 0]), { ore_kanthium: 7 }, 'rewards above the cap fall back to Kanthium (never Adamaercium)');
  assert(src.indexOf('rollUpgradeOre(chest)') < src.indexOf('Old/local pool overrides') && src.indexOf('rollUpgradeOre(chest)') > src.indexOf('for (let bonusIndex'), 'ore is rolled once, after (outside) the bonus-drop loop');
  const sanctum = read('docs/js/dev-random-ruin-sanctum.js');
  assert(/rewardRole: central \? 'central' : 'outer'/.test(sanctum), 'sanctum vault assigns explicit outer/central roles');
  console.log('Mine keystone progression passed: access gate, grandfathering, chambers, recipes, keystones, ladders, ruin ore table.');
})().catch(error => { console.error(error); process.exit(1); });
