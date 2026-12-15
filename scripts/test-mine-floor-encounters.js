#!/usr/bin/env node
'use strict';

// MineFloorEncounters (extracted from game.js's mine-floor build): spawns the
// floor's Grehlr / Ghoul roster through the shared factories, mounts the
// planebent Skeeri flock, and returns the count that feeds the descent fallback.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function load(windowExtras = {}) {
  const ctx = { console, Math, ...windowExtras };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('docs/js/mine-floor-encounters.js', 'utf8'), ctx, { filename: 'mine-floor-encounters.js' });
  return ctx;
}

(async () => {
  const TILE = 55;
  const made = [], creatures = [], builds = [], skeletons = [], genotypeRolls = []; // Record species and identity for each mine Grehlr roll.
  const ctx = load({
    CreatureGenetics: { makeDefaultGenotype: kind => { const genotype = { base: { color: '#123456' }, sizeClass: 'medium' }; genotypeRolls.push({ kind, genotype }); return genotype; } },
    BanditCombat: {
      loadGangConfig: async () => ({ id: 'gang' }),
      makeEntity: async (config, rank, tier, x, y, options) => { made.push({ config, rank, tier, x, y, options }); return options.extra.isGhoulShadowknight && x < 0 ? null : { id: made.length }; },
    },
    MineSkeeriFlock: { build: options => { builds.push(options); return { id: 'flock' }; } },
    MinionCombat: { makeEntity: async options => { skeletons.push(options); return { id: 'skeleton' }; } },
  });
  const hostile = new Set(), runStates = new Map();
  ctx.MineFloorEncounters.init({ TILE, hostileObjects: hostile, runStates, getPlayerFeetY: () => 0.4,
    makeCreatureEntity: (key, x, y, opts) => { creatures.push({ key, x, y, opts }); return { key }; } });

  // Floor 45 roster: grehlr + ghoul + shadowknight + witch.
  const mapData = { mineFloor: 45, mineTier: 5, mineEnemySpawns: [
    { col: 1, row: 2, kind: 'grehlr' },
    { col: 3, row: 4, kind: 'ghoul', rangedWeaponKey: 'fishingspear' },
    { col: 5, row: 6, kind: 'ghoul-shadowknight' },
    { col: 7, row: 8, kind: 'ghoul-wyrm-witch', witchType: 'rend-water', rangedWeaponKey: 'fishingspear' },
  ] };
  const count = await ctx.MineFloorEncounters.spawn({ mapId: 'map_i_town_mine_f_045', mapData, scene: {}, grid: {}, cols: 30, rows: 30 });
  assert.equal(count, 4, 'every spawned roster enemy counts toward descent');
  assert.equal(hostile.size, 4);
  assert.deepEqual([creatures[0].key, creatures[0].x, creatures[0].y, creatures[0].opts.areaId], ['grehlr', 1.5 * TILE, 2.5 * TILE, 'map_i_town_mine_f_045']);
  assert.equal(genotypeRolls.length, 1, 'only the Grehlr rolls a genotype');
  assert.equal(genotypeRolls[0].kind, 'grehlr');
  assert.equal(creatures[0].opts.genotype, genotypeRolls[0].genotype, 'factory receives the actual rolled genotype');
  const [ghoul, knight, witch] = made;
  assert.equal(ghoul.rank, 'grunt'); assert.equal(knight.rank, 'lieutenant'); assert.equal(ghoul.tier, 5);
  assert.equal(ghoul.options.defOverride.rangedWeaponKey, 'fishingspear');
  assert.equal(witch.options.defOverride.rangedWeaponKey, null, 'witches never carry spears');
  assert.equal(witch.options.defOverride.label, 'Rend-water Wyrm-witch');
  assert.equal(witch.options.extra.mineWyrmWitchType, 'rend-water');
  assert.equal(knight.options.defOverride.maxHealth, 78);
  assert.equal(ghoul.options.rosterOverride.appearance.randomSeed, 'mine-ghoul:45:3:4');
  assert.deepEqual([...ghoul.options.rosterOverride.equippedCosmetics], [], 'ghouls start unclothed for the ghoul outfitter');
  assert.equal(ghoul.options.extra.mineGroupId, 'mine-ghouls-45');
  assert.equal(builds.length, 0, 'no flock above the planar bands');

  // Planebent floor: no roster, flock counted at its planned size, failed spawns removed later.
  const flockData = { mineFloor: 85, mineTier: 9, mineEnemySpawns: [{ col: 2, row: 3, kind: 'mao-ao-skeleton', theme: 'kanthic' }], skeeriFlock: { birds: new Array(17).fill({}) } };
  runStates.set('map_i_town_mine_f_085', { remainingEnemies: 0 });
  const flockCount = await ctx.MineFloorEncounters.spawn({ mapId: 'map_i_town_mine_f_085', mapData: flockData, scene: {}, grid: {}, cols: 30, rows: 30 });
  assert.equal(flockCount, 18, 'the planned flock and the skeletons count toward descent');
  assert.equal(skeletons.length, 1);
  assert.deepEqual([skeletons[0].speciesId, skeletons[0].ruinTheme, skeletons[0].zoneId, skeletons[0].tier], ['mao-ao-skeleton', 'kanthic', 'map_i_town_mine_f_085', 9], 'planar Mao\'ao skeleton wears the floor tradition');
  assert.equal(skeletons[0].extra.isMineSkeleton, true);
  assert.equal(builds.length, 1);
  assert.equal(builds[0].getPlayerY(), 0.4, 'flock reads the player feet height');
  runStates.get('map_i_town_mine_f_085').remainingEnemies = 17;
  builds[0].onSpawned(15, 17);
  assert.equal(runStates.get('map_i_town_mine_f_085').remainingEnemies, 15, 'birds that failed to spawn are uncounted');

  // Without MineSkeeriFlock the flock contributes nothing (no unreachable descent count).
  const bare = load({ BanditCombat: { loadGangConfig: async () => ({}), makeEntity: async () => null } });
  bare.MineFloorEncounters.init({ TILE, hostileObjects: new Set(), runStates: new Map(), makeCreatureEntity: () => null });
  assert.equal(await bare.MineFloorEncounters.spawn({ mapId: 'x', mapData: { ...flockData, mineEnemySpawns: [] } }), 0);

  // New mine encounters roll fresh genes without rerolling other enemy types.
  assert.equal(await ctx.MineFloorEncounters.spawn({ mapId: 'mine', mapData: { mineFloor: 1, mineEnemySpawns: [{ col: 1, row: 1, kind: 'grehlr' }, { col: 2, row: 2, kind: 'grehlr' }] } }), 2);
  assert.equal(genotypeRolls.length, 3);
  assert.equal(creatures[1].opts.genotype, genotypeRolls[1].genotype);
  assert.equal(creatures[2].opts.genotype, genotypeRolls[2].genotype);
  assert.notEqual(creatures[1].opts.genotype, creatures[2].opts.genotype, 'independent rolls per creature');
  let fallbackOptions; // Verify the normal spawn still works without the optional genetics module.
  bare.MineFloorEncounters.init({ TILE, hostileObjects: new Set(), runStates: new Map(), makeCreatureEntity: (kind, x, y, opts) => { fallbackOptions = opts; return { kind }; } });
  assert.equal(await bare.MineFloorEncounters.spawn({ mapId: 'mine', mapData: { mineFloor: 1, mineEnemySpawns: [{ col: 1, row: 1, kind: 'grehlr' }] } }), 1);
  assert.equal(fallbackOptions.genotype, null);

  // game.js keeps only the breadcrumb and the single call.
  const game = fs.readFileSync('docs/game.js', 'utf8');
  assert(game.includes('now lives in js/mine-floor-encounters.js'), 'breadcrumb left in game.js');
  assert(!game.includes('mine-ghoul:${mapData.mineFloor}'), 'no duplicate ghoul spawner left in game.js');
  const html = fs.readFileSync('docs/index.html', 'utf8');
  assert(html.indexOf('js/mine-floor-encounters.js') > 0 && html.indexOf('js/mine-floor-encounters.js') < html.indexOf('game.js?v='), 'module loads before game.js');
  console.log('mine floor encounters: ok');
})().catch(error => { console.error(error); process.exit(1); });
