// Town Mine floor encounters: spawns a generated floor's planned enemies once
// its scene is built. Extracted from game.js's mine-floor build block.
//
//  - mapData.mineEnemySpawns: Grehlr (floors 1..3) and the Ghoul roster
//    (Ghoul, Shadowknight, Wyrm-witch) through BanditCombat's humanoid factory.
//  - Floors 61..90: tradition-themed Mao'ao skeletons through MinionCombat.
//  - mapData.skeeriFlock: natural Skeeri + nest (11..60) or the planebent flock (61..90) via
//    MineSkeeriFlock.build + SkeeriRuins' shared flight engine. Birds spawn
//    when the floor becomes the active area; failed spawns are removed from
//    the floor's descent count through onSpawned.
//
// spawn() returns the number of enemies that count toward the floor's
// guaranteed descent fallback (TownMineDescent: remainingEnemies).
(function (global) {
  'use strict';
  if (global.MineFloorEncounters) return;

  let deps = null; // { TILE, hostileObjects, makeCreatureEntity, getPlayerFeetY, runStates }

  function init(injected) { deps = injected; }

  function ghoulOptions(spawn, mapData, mapId, scene, grid, cols, rows) {
    const TILE = deps.TILE;
    const gender = ((spawn.col + spawn.row + mapData.mineFloor) & 1) ? 'female' : 'male'; // Used to distribute both authored Ghoul appearances deterministically.
    const isShadowknight = spawn.kind === 'ghoul-shadowknight'; // Mine Tier 4+ counterpart to a Bandit Lieutenant.
    const isWitch = spawn.kind === 'ghoul-wyrm-witch'; // Mine Tier 5+ has two distinct magical attack packages.
    const rank = isShadowknight ? 'lieutenant' : 'grunt'; // Reuse the shared rank/mastery and staged melee mechanics.
    const label = isShadowknight ? 'Ghoul Shadowknight' : isWitch
      ? (spawn.witchType === 'rend-water' ? 'Rend-water Wyrm-witch' : 'Shadow-wind Wyrm-witch') : 'Ghoul';
    const rosterOverride = {
      name: label,
      appearance: { speciesId: 'ghoul', gender, cosmetics: {}, randomSeed: `mine-ghoul:${mapData.mineFloor}:${spawn.col}:${spawn.row}` }, // Use Ghoul's authored pink skin palette instead of the old bright desaturated white override.
      equippedCosmetics: [],
      appliedDyes: {},
    };
    return { rank, options: {
      zoneId: mapId,
      scene,
      grid,
      cols,
      rows,
      rosterOverride,
      defOverride: {
        label,
        maxHealth: isShadowknight ? 78 : isWitch ? 60 : 34,
        maxStamina: isShadowknight ? 75 : 55,
        attackDamage: isShadowknight ? 13 : isWitch ? 10 : 6,
        rangedWeaponKey: isWitch ? null : (spawn.rangedWeaponKey || null),
        aggroRangePx: TILE * (isWitch ? 10 : 8),
        leashRangePx: TILE * 30,
      },
      extra: {
        isMineGhoul: true, isGhoulShadowknight: isShadowknight,
        mineWyrmWitchType: isWitch ? (spawn.witchType || 'shadow-wind') : null,
        mineGroupId: `mine-ghouls-${mapData.mineFloor}`,
      },
    } };
  }

  async function spawnRoster({ mapId, mapData, scene, grid, cols, rows }) {
    const TILE = deps.TILE;
    let spawned = 0;
    const spawns = mapData.mineEnemySpawns || [];
    if (!spawns.length) return 0;
    const gangConfig = await global.BanditCombat?.loadGangConfig?.(); // Used as the existing melee humanoid combat baseline for Ghoul instances.
    for (const spawn of spawns) {
      const x = (spawn.col + 0.5) * TILE, y = (spawn.row + 0.5) * TILE;
      if (spawn.kind === 'mao-ao-skeleton') {
        const skeleton = await global.MinionCombat?.makeEntity?.({
          speciesId: 'mao-ao-skeleton', name: "Mao'ao Skeleton", tier: Math.max(1, mapData.mineTier), x, y,
          zoneId: mapId, scene, grid, cols, rows, weaponMetalKey: 'nativeCopper',
          ruinTheme: spawn.theme, // Same tradition paint, back stalagmites and trails as ruin Harlyao skeletons.
          defOverride: { label: "Mao'ao Skeleton", aggroRangePx: TILE * 8, leashRangePx: TILE * 30 },
          extra: { homeX: x, homeY: y, state: 'idle', isMineSkeleton: true, mineGroupId: `mine-skeletons-${mapData.mineFloor}` },
        });
        if (skeleton) { deps.hostileObjects.add(skeleton); spawned++; }
        continue;
      }
      if (spawn.kind === 'grehlr') {
        const genotype = global.CreatureGenetics?.makeDefaultGenotype?.('grehlr') || null; // Roll the normal wild coat and size once for this mine spawn.
        const creature = deps.makeCreatureEntity('grehlr', x, y, { scene, grid, cols, rows, areaId: mapId, state: 'idle', genotype });
        if (creature) { deps.hostileObjects.add(creature); spawned++; }
        continue;
      }
      const { rank, options } = ghoulOptions(spawn, mapData, mapId, scene, grid, cols, rows);
      const ghoul = await global.BanditCombat?.makeEntity?.(gangConfig || {}, rank, Math.max(1, mapData.mineTier), x, y, options);
      if (ghoul) { deps.hostileObjects.add(ghoul); spawned++; }
    }
    return spawned;
  }

  // Planebent floors 61..90: the Skeeri flock is this floor's encounter. Kills count
  // toward descent through the ordinary mine-death roll, and failed spawns are uncounted.
  function mountFlock({ mapId, mapData, scene }) {
    const planned = mapData.skeeriFlock?.birds?.length || 0;
    if (!planned) return 0;
    const session = global.MineSkeeriFlock?.build?.({
      mapId, scene, mapData,
      getPlayerY: () => Number(deps.getPlayerFeetY?.()) || 0,
      onSpawned: (spawned, total) => {
        const run = deps.runStates?.get?.(mapId);
        if (run) run.remainingEnemies = Math.max(0, run.remainingEnemies - Math.max(0, total - spawned));
      },
    });
    return session ? planned : 0;
  }

  async function spawn(context) {
    if (!deps) return 0;
    const roster = await spawnRoster(context);
    return roster + mountFlock(context);
  }

  // Capture only on an armed Pixel Probe tap; use the tapped area's existing owners.
  function formatProbe({ area } = {}) {
    const floor = global.TownMine?.floorFromMapId?.(area); // Reject non-mine areas before reading any live state.
    if (!floor) return null;
    const run = deps?.runStates?.get?.(area); // Existing descent counters; never recreate or advance a run.
    const session = global.MineSkeeriFlock?.active?.(area); // Only this floor's flock can contribute nest data.
    const liveFlock = session && !session.disposed ? global.SkeeriRuins?.debugSnapshot?.() : null;
    const flock = liveFlock?.flock?.mapId === area ? liveFlock.flock : null;
    const nest = flock ? session.mineNest?.nest : null;
    const planar = global.MinePlanarEnvironment?.snapshot?.(area) || null;
    return 'Town Mine: ' + JSON.stringify({
      area, floor, tier: global.TownMine?.tierForFloor?.(floor) ?? null,
      remainingEnemies: run?.remainingEnemies ?? null, remainingRocks: run?.remainingRocks ?? null,
      descent: global.TownMineDescent?.debugStatus?.(area) || null,
      planar, flock,
      nest: nest ? { remaining: nest.remaining, loaded: nest.loaded, babies: nest.babies } : null,
      genotypeCache: flock ? liveFlock.genotypeCache : null,
    });
  }

  global.MineFloorEncounters = Object.freeze({ init, spawn, ghoulOptions });
  global.PixelProbeReports?.register('Town Mine', formatProbe, { atClick: true });
})(typeof window !== 'undefined' ? window : globalThis);
