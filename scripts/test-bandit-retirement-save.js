'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function main() {
  const zone = 'map_test_zone', world = 'test-world';
  let civilDay = 10, rawDay = 10, time01 = .5, cycle = 1, ms = 10000, nextActor = 0, failWrite = false, writes = 0;
  const storage = new Map([['hobunjiSaveMeta', JSON.stringify({ worlds: [{ id: world, calendar: { day: 9, time01: .1, weather: 'rain' } }, { id: 'other-world', calendar: { day: 2, time01: .2 } }] })]]);
  const localStorage = {
    getItem: key => storage.get(key) || null,
    setItem(key, value) { if (failWrite) throw new Error('simulated storage failure'); writes++; storage.set(key, value); },
  };
  class TestDate extends Date { static now() { return ms; } }
  const locale = {
    id: 'test-camp', category: 'bandit', placement: { clearanceTiles: 0, minDistanceFromEntry: 0 },
    tiles: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i % 4 + ',' + Math.floor(i / 4), { type: 'grass' }])),
    objects: [
      { id: 'a', kind: 'tent', col: 0, row: 0, w: 2, h: 2, interactable: { lootable: true, burnable: true } },
      { id: 'b', kind: 'tent', col: 2, row: 2, w: 2, h: 2, interactable: { lootable: true, burnable: true } },
      { id: 'supplies', kind: 'decor', key: 'crateStack', col: 2, row: 0, w: 1, h: 1 },
    ],
  };
  const cfg = { gangComposition: { gruntsMin: 3, gruntsMax: 3, lieutenantsMin: 1, lieutenantsMax: 1, captains: 1 },
    campLifecycle: { maxCampsPerZone: 1 } };

  function harness(worldId = world, blockedSite = null, recoverBounty = false, maxCamps = 1, atomicRewards = false, crateCountOnReload = null) {
    let area = zone, guest = false, bountyDeaths = 0, pin = recoverBounty ? { captainName: 'Captain Test', tier: 1 } : null;
    const actors = new Set();
    const warnings = [], forgotten = [];
    let rapport = 0;
    const scene = { add(mesh) { mesh.parent = this; }, remove(mesh) { mesh.parent = null; } };
    const window = {
      __hobunjiPlayerProfile: { worldId }, CalendarSystem: { civilDayForRawDay: () => civilDay, tothalCycle: () => cycle, getRawDay: () => rawDay, getRawTime01: () => time01 },
      AuthoredFurniture: { peek: () => ({}), buildGroup: () => ({ position: { set() {} } }) },
      CratePiles: { registerPile: ({ count, onChange }) => {
        if (crateCountOnReload !== null && count !== crateCountOnReload) onChange(crateCountOnReload);
      } },
      WildernessMap: { forgetDiscoveredThreat: key => forgotten.push(key) },
      NpcRapport: { adjust: (_id, amount) => { rapport += amount; } },
      ActorRegistry: { occupiedAreas: () => new Set(guest ? [zone] : []) }, performance: { now: () => ms },
      BanditCombat: {
        loadGangConfig: async () => ({ ...cfg, campLifecycle: { ...cfg.campLifecycle, maxCampsPerZone: maxCamps } }), loadCampLocaleDefs: async () => [locale],
        makeEntity: async (_cfg, rank, _tier, x, y, opts) => ({ id: 'actor-' + ++nextActor, name: opts.nameOverride || rank,
          health: 100, maxHealth: 100, x, y, areaId: opts.zoneId, banditRank: rank, ...opts.extra }),
      },
      BountyBoard: { createCaptainIdentity: () => ({ captainName: 'Captain Test' }), recordCaptainDeath: () => { bountyDeaths++; pin = null; } },
      __farmLog: (message, kind) => { if (kind === 'warn') warnings.push(message); },
    };
    const env = { window, localStorage, Date: TestDate, performance: window.performance, console,
      fetch: () => new Promise(() => {}), document: { addEventListener() {} } };
    window.WildernessPlacementRules = require('../docs/js/wilderness-placement-rules.js');
    for (const file of ['temporary-locales', 'world-meta-store', 'bandit-camps'])
      vm.runInNewContext(fs.readFileSync('docs/js/' + file + '.js', 'utf8'), env, { filename: file });
    const layout = { cols: 14, rows: 14, tiles: Array.from({ length: 196 }, (_, i) => {
      const c = i % 14, r = Math.floor(i / 14);
      return { c, r, type: blockedSite && c === blockedSite.x && r === blockedSite.y ? 'rock' : 'grass' };
    }) };
    const camps = window.BanditCamps, store = window.WorldMetaStore;
    const captureMemberWorldData = meta => {
      const record = meta.worlds.find(w => w.id === worldId);
      record.members = { character: { rapport } };
      camps.captureRetirements(record);
      return meta;
    };
    camps.init({ ...(atomicRewards ? { captureMemberWorldData } : {}), TILE: 1, rnd: () => .25, clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
      getCurrentArea: () => area, isZoneArea: a => a === zone,
      zoneLayouts: new Map([[zone, layout]]), zoneScenes: new Map([[zone, { scene }]]), markOutline() {}, EXTERIOR_ZONES: {}, WATERWAY_TYPES: new Set(),
      TileType: { GRASS: 'grass', ROCK: 'rock', SHRUB: 'shrub', PATH: 'path', RAMP: 'ramp', WATERFALL: 'waterfall' },
      hostileObjects: actors, player: { x: 0, y: 0 }, activeBountyForZone: () => pin,
      debugLog: message => warnings.push(message), showToast() {}, showZoneBanner() {}, scheduleLootMemberSave() {} });
    return { camps, store, actors, warnings, forgotten, setArea: a => { area = a; }, setGuest: v => { guest = v; },
      get bountyDeaths() { return bountyDeaths; },
      memberSave() {
        localStorage.setItem('hobunjiSaveMeta', JSON.stringify(captureMemberWorldData(JSON.parse(localStorage.getItem('hobunjiSaveMeta')))));
        camps.memberSaveCommitted(worldId);
      },
      async seed() { camps.ensureCurrentZoneCamps(); for (let i = 0; i < 100; i++) await Promise.resolve(); },
      records: () => camps.campInstances.get(zone) || [],
      saved: () => store.loadBanditRetirements(worldId),
      tick: () => camps.updateCampBanners(.5),
    };
  }

  const first = harness();
  await first.seed();
  assert.equal(first.records().length, 1, first.warnings.join('; '));
  const rec = first.records()[0], site = JSON.parse(JSON.stringify(rec.instance.site)), id = rec.instance.id;
  const guards = [...first.actors];
  assert.equal(guards.length, 3);
  guards[0].health = 0; first.camps.recordDeath(guards[0]); // Dead before the captain: do not restore this guard.
  rec.props[0].interactable.lootable = false;
  const captain = await first.camps._simpleHydra.spawnBandit(rec, 'captain', rec.captainName);
  captain.health = 0; failWrite = true;
  assert.equal(first.camps.recordDeath(captain), true);
  assert.equal(first.saved(), null, 'failed initial save is observable');
  failWrite = false; ms += 5001; first.tick();
  assert.equal(first.saved().camps[0].due, 11, 'retry keeps the original next-midnight deadline');
  const worldMeta = JSON.parse(storage.get('hobunjiSaveMeta')).worlds;
  assert.deepEqual(worldMeta[0].calendar, { day: 10, time01: .5, weather: 'rain' }, 'retirement and authoritative clock save together without overwriting weather');
  assert.deepEqual(worldMeta[1].calendar, { day: 2, time01: .2 }, 'other world clock remains unchanged');
  assert.equal(first.saved().camps[0].ranks.grunt, 2);
  assert.equal(first.bountyDeaths, 1);
  assert.equal(first.camps.recordDeath(captain), false);
  guards[1].health = 0; first.camps.recordDeath(guards[1]);
  first.camps._simpleHydra.finishBurnBanditTent(zone, rec.props[0]);
  const saved = first.saved();
  assert.equal(saved.camps[0].ranks.grunt, 1);
  assert.equal(saved.camps[0].ranks.lieutenant, 1);
  assert.equal(saved.camps[0].props[0].destroyed, true);
  assert.equal(saved.camps[0].props[0].lootable, false);
  assert.equal(first.store.loadBanditRetirements('other-world'), null);

  ms += 10000;
  const restored = harness(world, null, false, 1, false, 1);
  await restored.seed();
  assert.equal(restored.records().length, 1, restored.warnings.join('; '));
  const restoredRec = restored.records()[0];
  assert.equal(restoredRec.instance.id, id);
  assert.deepEqual(JSON.parse(JSON.stringify(restoredRec.instance.site)), site);
  assert.equal(restoredRec.captainDefeated, true);
  assert.equal(restoredRec.captainSpawned, true);
  assert.equal(restoredRec.reserveByRank.captain, 0);
  assert.equal(restoredRec.props[0].destroyed, true);
  assert.equal(restoredRec.props[0].interactable.lootable, false);
  assert.equal(restored.actors.size, 1, 'only the surviving exterior guard is restaged');
  assert.equal(restoredRec.reserveByRank.lieutenant, 1, 'remaining specialist stays in reserve');
  assert.equal(restored.bountyDeaths, 0, 'restoration is not a second kill');
  const afterCrateSync = restored.saved().camps[0];
  assert.equal(afterCrateSync.props.find(prop => prop.id.endsWith('_supplies')).crateCount, 1);
  assert.equal(afterCrateSync.captainName, saved.camps[0].captainName, 'crate registration cannot save a partial captain identity');
  assert.deepEqual({ ...afterCrateSync.ranks }, { ...saved.camps[0].ranks }, 'crate registration cannot drop survivors before their roster is restored');

  // If an old footprint is unsafe, retain its budget slot rather than spawning a new captain.
  const blocked = harness(world, site);
  assert.equal(blocked.camps.canSeedBounty(zone), false, 'unrestored defeated slot cannot promise a replacement bounty');
  await blocked.seed();
  assert.equal(blocked.records().length, 0);
  assert.equal(blocked.saved().camps[0].id, id);

  restored.setArea('town'); restored.tick();
  assert.equal(restored.saved().camps.length, 1, 'leaving before midnight preserves the deadline');
  civilDay = 11; restored.setArea(zone); restored.tick();
  assert.equal(restored.records().length, 1, 'occupied zone at midnight stays intact');
  restored.setArea('town'); restored.setGuest(true); restored.tick();
  assert.equal(restored.records().length, 1, 'guest presence also blocks retirement');
  assert.equal(restored.camps.canSeedBounty(zone), false, 'a guest in the retiring zone blocks invented replacement bounties');
  restored.setGuest(false);
  failWrite = true; restored.tick();
  assert.equal(restored.records().length, 1, 'failed removal save must retain the physical camp');
  assert.equal(restored.saved().camps[0].id, id, 'failed removal retains the saved receipt');
  failWrite = false; ms += 4999; restored.tick();
  assert.equal(restored.records().length, 1, 'removal retry respects backoff');
  ms += 2; restored.tick();
  assert.equal(restored.records().length, 0);
  assert.equal(restored.saved().camps.length, 0, 'physical release removes the persistent receipt');
  assert.equal(restored.actors.size, 0);
  assert.equal(restored.camps.recordDeath(captain), false, 'a late death from a retired roster cannot pay a new bounty');

  // Restart in town after midnight: no need to generate the old scene to retire its saved slot.
  first.store.saveBanditRetirements(world, saved);
  const away = harness(world, null, true); away.setArea('town');
  failWrite = true; away.tick();
  assert.equal(away.saved().camps.length, 1, 'unloaded retirement cannot disappear on write failure');
  failWrite = false; ms += 5001; away.tick();
  assert.equal(away.bountyDeaths, 1, 'recovery settles a matching bounty missed by the previous member save');
  away.tick(); assert.equal(away.bountyDeaths, 1, 'recovery is idempotent');
  assert.equal(away.saved().camps.length, 0);
  const last = away.saved().lastSites[zone]; // Written with the removal, so a reload cannot forget it.
  assert.deepEqual(JSON.parse(JSON.stringify(last)), JSON.parse(JSON.stringify(saved.camps[0].site)));
  away.setArea(zone); ms += 10000; await away.seed();
  assert.equal(away.records().length, 1);
  const next = away.records()[0].instance.site;
  assert(next.x >= last.x + last.w || next.x + next.w <= last.x || next.y >= last.y + last.h || next.y + next.h <= last.y,
    'the replacement camp stands somewhere else');
  assert.notEqual(away.records()[0].instance.id, id);
  assert.equal(away.records()[0].captainDefeated, undefined);
  assert.equal(away.records()[0].reserveByRank.captain, 1);

  // An unrestorable slot remains reserved even if the zone has room for another camp.
  civilDay = 10; first.store.saveBanditRetirements(world, saved);
  const multi = harness(world, site, false, 2); await multi.seed();
  assert.equal(multi.records().length, 1, 'the second camp can occupy another valid site');
  const liveCamp = multi.records()[0];
  assert.notEqual(liveCamp.discoverySlot, saved.camps[0].discoverySlot, 'blocked old footprint reserves its map marker slot');
  civilDay = 11; multi.setArea('town'); multi.tick();
  assert.ok(multi.forgotten.includes(saved.camps[0].discoveryKey));
  assert.ok(!multi.forgotten.includes(liveCamp.discoveryKey), 'retiring the old receipt cannot delete the new camp marker');

  // Consumed props and the associated member reward are one transaction.
  civilDay = 10; first.store.saveBanditRetirements(world, saved);
  const reward = harness(world, null, false, 1, true); await reward.seed();
  const rewardCamp = reward.records()[0];
  reward.camps._simpleHydra.finishBurnBanditTent(zone, rewardCamp.props[1]);
  assert.equal(reward.saved().camps[0].props[1].destroyed, false, 'deferred reward does not persist its consumed tent ahead of the member');
  failWrite = true; reward.tick();
  assert.equal(reward.saved().camps[0].props[1].destroyed, false, 'failed combined save leaves original tent in storage');
  assert.equal(JSON.parse(storage.get('hobunjiSaveMeta')).worlds[0].members, undefined, 'failed combined save cannot persist partial rapport');
  failWrite = false; ms += 5001; reward.tick();
  assert.equal(reward.saved().camps[0].props[1].destroyed, true);
  assert.equal(JSON.parse(storage.get('hobunjiSaveMeta')).worlds[0].members.character.rapport, 30, 'all three faction rewards persisted with the destroyed tent');
  // Also exercise the canonical member-save path winning the race with the fallback tick.
  first.store.saveBanditRetirements(world, saved);
  const direct = harness(world, null, false, 1, true); await direct.seed();
  direct.camps._simpleHydra.finishBurnBanditTent(zone, direct.records()[0].props[1]);
  direct.memberSave();
  const before = writes;
  direct.tick();
  assert.equal(writes, before, 'a successful member save settles the pending receipt without a second storage write');
  assert.equal(direct.saved().camps[0].props[1].destroyed, true);
  assert.equal(JSON.parse(storage.get('hobunjiSaveMeta')).worlds[0].members.character.rapport, 30);
  const game = fs.readFileSync('docs/game.js', 'utf8');
  assert.ok(game.includes('window.BanditCamps?.captureRetirements?.(world)'));
  assert.ok(game.includes('window.BanditCamps?.memberSaveCommitted?.(_tothalWorldId())'));
  assert.ok(game.includes('captureMemberWorldData, // Rare retirement fallback'));

  // A new world or reshaped terrain cycle must not inherit the old camp.
  first.store.saveBanditRetirements(world, saved);
  const other = harness('other-world'); await other.seed();
  assert.equal(other.records()[0].captainDefeated, undefined);
  cycle = 2; const shifted = harness(); await shifted.seed();
  assert.equal(shifted.records()[0].captainDefeated, undefined);
  console.log('Outdoor captain retirement: real world metadata, exact camp restoration, survivors, blocked footprints, restart, occupancy and cycle isolation passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
