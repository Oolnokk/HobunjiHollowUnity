#!/usr/bin/env node
'use strict';

// Stage 2 economy: shared structural-metal rarity, every metal source using it, mine
// reforge-ore deposits, and permanent mote-unlocked cosmetic finishes. Runs production code.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p, 'utf8');
const plain = v => JSON.parse(JSON.stringify(v));

const metals = ['nativeCopper', 'lowTinBronze', 'tinBronze', 'highTinBronze', 'arsenicalBronze', 'leadedBronze'];
const metalDefs = Object.fromEntries(metals.map((k, i) => [k, { tier: i + 1, label: k, hex: '#888888' }]));
Object.assign(metalDefs, { tin: { tier: null, label: 'Tin', hex: '#ccc' }, silver: { tier: null, label: 'Silver', hex: '#ddd' } });

const window = {};
vm.runInNewContext(read('docs/js/metal-reinforcement.js'), { window });
vm.runInNewContext(read('docs/js/metal-rarity.js'), { window });
const MR = window.MetalRarity;

// ── Rarity curve ─────────────────────────────────────────────────────────
const early = plain(MR.chances(metals, { progress: 0 }));
const late = plain(MR.chances(metals, { progress: 1 }));
for (const k of metals) {
  assert(early[k] > 0 && late[k] > 0, `${k} is always obtainable`);
}
assert(Math.abs(early.nativeCopper - 0.45) < 1e-9 && Math.abs(early.leadedBronze - 0.02) < 1e-9, 'early curve matches the plan');
for (let i = 1; i < metals.length; i++) assert(early[metals[i]] <= early[metals[i - 1]], 'rarity index ordering holds early');
assert(late.leadedBronze > early.leadedBronze * 4 && late.nativeCopper < early.nativeCopper, 'progression flattens the curve');
assert(MR.chances(metals, { progress: 0, bonus: true }).leadedBronze > early.leadedBronze, 'bonus rolls favour rarer metals');
assert.equal(MR.worldProgress({ mineTier: 1, townValue: 0 }), 0);
assert.equal(MR.worldProgress({ mineTier: 10, townValue: 9 }), 1);
assert(Math.abs(MR.worldProgress({ mineTier: 10, townValue: 0 }) - 0.5) < 1e-9, 'mine tier and Town Value each contribute');
// Statistical: every metal actually drops from the sampler.
let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const counts = Object.fromEntries(metals.map(k => [k, 0]));
for (let i = 0; i < 20000; i++) counts[MR.pick(rnd, metals, { progress: 0 })]++;
for (const k of metals) assert(counts[k] > 0, `${k} sampled at least once in a fresh world`);
assert(Math.abs(counts.nativeCopper / 20000 - 0.45) < 0.02, 'sampler matches weights');

// ── Sources all route through MetalRarity (no Town Value ceiling for weapon metals) ──
for (const file of ['docs/js/wild-treasure.js', 'docs/js/slagothim-traders.js', 'docs/js/combat/combat-bandit.js']) {
  assert(/MetalRarity/.test(read(file)), `${file} uses the shared rarity authority`);
}
assert(/rollTreasureBundle/.test(read('docs/js/fishing-events.js')), 'Gullet delegates to the shared buried-chest MetalRarity authority');
assert(!/filterMetalKeysForTownValue/.test(read('docs/js/wild-treasure.js') + read('docs/js/fishing-events.js')), 'treasure sources dropped the metal ceiling');
// Execute the production bandit roll: a tier-0 grunt can carry leaded bronze.
const bandit = read('docs/js/combat/combat-bandit.js');
const fnText = name => { const s = bandit.indexOf('function ' + name + '('); const o = bandit.indexOf('{', bandit.indexOf(')', s)); let d = 0; for (let i = o; i < bandit.length; i++) { if (bandit[i] === '{') d++; else if (bandit[i] === '}' && --d === 0) return bandit.slice(s, i + 1); } };
const banditCtx = { window: { MetalRarity: MR, EnemyTierProgression: { MAX_TIER: 7 } }, deps: { rnd: () => 0.999, VERDIGRIS_METAL_KEYS: metals, METAL_DEFS: metalDefs, clamp: (v, a, b) => Math.min(b, Math.max(a, v)) } };
vm.runInNewContext(fnText('rollBanditWeaponMetalKey'), banditCtx);
assert.equal(vm.runInNewContext("rollBanditWeaponMetalKey({ weaponMetalTierRangeByRank: { grunt: [1, 1] } }, 'grunt', 0)", banditCtx), 'leadedBronze', 'no metal is gated by danger tier');
banditCtx.deps.rnd = () => 0;
assert.equal(vm.runInNewContext("rollBanditWeaponMetalKey({ _preserveMineEnemyTiers: true, weaponMetalTierRangeByRank: { grunt: [1, 1] } }, 'grunt', 0)", banditCtx), 'nativeCopper', 'legacy mine enemies keep their old roll');

// ── Mine: reforge-ore deposits and rare structural ingredients ───────────
const config = JSON.parse(read('docs/config/town-mine.json'));
const floor = []; for (let r = 1; r <= 30; r++) for (let c = 1; c <= 30; c++) floor.push([c, r]);
let rngState = 1;
const mineCtx = {
  console, Date, Math, setTimeout, fetch: async () => ({ ok: true, json: async () => config }),
  window: {
    MetalReinforcement: window.MetalReinforcement,
    WildernessMapGenerator: { makeRng: () => () => ((rngState = (rngState * 16807) % 2147483647) / 2147483647) },
    CavernGenerator: { generateCavernFloor: () => ({ cols: 32, rows: 32, floor, exitTiles: [[1, 1]], exitCol: 1, exitRow: 1, mesh: {} }) },
  },
};
vm.createContext(mineCtx);
vm.runInContext(read('docs/js/town-mine.js'), mineCtx);
(async () => {
  const mine = mineCtx.window.TownMine;
  mine.init({ save() {} });
  mine.restore({ deepestFloor: 0, unlockedShortcutTiers: [], townValue: 0, discoveredOreKeys: [] });
  assert.equal(mine.unlockedMineTier(), 1);
  const seenByTier = {}; const ingredients = new Set();
  for (const floorNo of [1, 15, 25, 35, 45, 55, 65, 75, 85, 95]) {
    for (let visit = 0; visit < 12; visit++) {
      const map = await mine.synthesizeFloorMapData(mine.mapIdForFloor(floorNo));
      const tier = mine.tierForFloor(floorNo);
      const reforge = map.oreRocks.filter(r => window.MetalReinforcement.MATERIAL_BY_KEY[r.oreKey]);
      for (const r of reforge) (seenByTier[tier] ||= new Set()).add(r.oreKey);
      for (const r of map.oreRocks) if (mine.STRUCTURAL_INGREDIENT_ORE_KEYS.includes(r.oreKey)) ingredients.add(r.oreKey);
      if (tier <= 9) assert(reforge.length >= 1 && reforge.length <= 2, `floor ${floorNo}: 1–2 upgrade-ore deposits`);
      else assert.equal(reforge.length, 0, 'no Adamaercium deposits while it is sealed');
    }
  }
  for (let tier = 1; tier <= 9; tier++) {
    assert.deepEqual([...seenByTier[tier]], [window.MetalReinforcement.REFORGE_MATERIALS[tier - 1].key], `tier ${tier} yields only its own upgrade ore`);
  }
  for (const k of mine.STRUCTURAL_INGREDIENT_ORE_KEYS) assert(ingredients.has(k), `${k} (alloy ingredient) can appear in the mine`);
  assert(/isGenericOreKey/.test(read('docs/game.js')), 'generic ore rolls exclude reforge ores');

  // ── Cosmetic finish unlocks ─────────────────────────────────────────────
  const gang = JSON.parse(read('docs/config/bandits/bandit-gang-config.json')).gangComposition;
  let roster = 0, n = 0;
  for (let g = gang.gruntsMin; g <= gang.gruntsMax; g++) for (let l = gang.lieutenantsMin; l <= gang.lieutenantsMax; l++) {
    roster += g + l + gang.captains + Math.floor(g / gang.regularBanditsPerFlasker); n++;
  }
  const shopWin = { setInterval: () => 1, SmithyItemPreview: null, InventoryStacks: { MAX_TOTAL: 9999 } };
  vm.runInNewContext(read('docs/js/metal-craft-shop.js'), { window: shopWin, console, document: { getElementById: () => null, querySelector: () => null } });
  const T = shopWin.MetalCraftShop.__test;
  assert.equal(T.COSMETIC_FINISH_MOTE_COST, Math.round(roster / n), 'finish price = expected ordinary camp roster');
  const gear = { tools: { hatchet_nativeCopper: true }, motesOfProwess: 20, toolPlating: { other_tool: { mode: 'cosmetic', metalKey: 'silver' } } };
  const inventory = { gold: 100, bar_leadedBronze: 0 };
  const toasts = [];
  let txOk = true;
  shopWin.GearMemberTransaction = { run({ mutate }) { const snap = JSON.stringify(gear); const r = mutate(); if (!txOk) { for (const k of Object.keys(gear)) delete gear[k]; Object.assign(gear, JSON.parse(snap)); return { ok: false }; } return r; } };
  shopWin.MetalCraftShop.init({
    UNLOCKED_TOOL_SHAPES: [], METAL_DEFS: metalDefs, TOOL_ITEM_DEFS: { hatchet_nativeCopper: { metalKey: 'nativeCopper', label: 'Hatchet' } }, inventory,
    getGearInventory: () => gear, metalBarItemKey: k => 'bar_' + k, clampInventoryStack() {}, saveGearInventory() {}, showToast: m => toasts.push(m),
    toolPlating: k => gear.toolPlating[k], setToolPlating: (k, mode, metalKey, extra) => { gear.toolPlating[k] = { mode, metalKey, ...(extra?.unlocked ? { unlocked: true } : {}) }; },
    clearToolPlating: k => { delete gear.toolPlating[k]; }, refreshMetalToolWorldTexture() {}, buildInventoryGrid() {}, saveMemberWorldData() {},
  });
  assert(T.cosmeticFinishUnlocks().has('silver'), 'already-applied finishes are grandfathered');
  T.applyMetalToolPlating('hatchet_nativeCopper', 'cosmetic:leadedBronze');
  assert.equal(gear.toolPlating.hatchet_nativeCopper, undefined, 'locked finish cannot be applied');
  txOk = false; T.unlockCosmeticFinish('leadedBronze');
  assert.equal(gear.motesOfProwess, 20, 'failed save spends no motes');
  txOk = true; T.unlockCosmeticFinish('leadedBronze');
  assert.equal(gear.motesOfProwess, 12, 'unlock costs the configured motes');
  assert(T.cosmeticFinishUnlocks().has('leadedBronze'), 'verdigris alloys can be unlocked as finishes');
  T.unlockCosmeticFinish('leadedBronze');
  assert.equal(gear.motesOfProwess, 12, 'cannot pay twice for one finish');
  T.applyMetalToolPlating('hatchet_nativeCopper', 'cosmetic:leadedBronze');
  assert.deepEqual(plain(gear.toolPlating.hatchet_nativeCopper), { mode: 'cosmetic', metalKey: 'leadedBronze', unlocked: true });
  assert.equal(inventory.bar_leadedBronze, 0, 'unlocked finishes need no bars');
  assert.equal(inventory.gold, 92, 'applying an unlocked finish costs labor only');
  T.applyMetalToolPlating('hatchet_nativeCopper', 'clear');
  assert.equal(inventory.bar_leadedBronze, 0, 'clearing an unlocked finish refunds no phantom bars');
  gear.motesOfProwess = 3; T.unlockCosmeticFinish('tinBronze');
  assert(!T.cosmeticFinishUnlocks().has('tinBronze'), 'insufficient motes cannot unlock');
  console.log(`Metal rarity & cosmetics passed: every metal obtainable, mine deposits per tier, finish price ${T.COSMETIC_FINISH_MOTE_COST} motes.`);
})().catch(err => { console.error(err); process.exit(1); });
