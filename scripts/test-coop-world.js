#!/usr/bin/env node
'use strict';
// The shipped CoopWorld + CoopSession + WorldMetaStore + FarmMembership + FarmAccess in three windows joined by an in-memory
// BroadcastChannel. The farm grid, zones and walkers are stand-ins; who decides, what is sent and what is saved are real.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

let nowMs = 1000;
const channels = new Set();
class FakeChannel {
  constructor(name) { this.name = name; channels.add(this); }
  postMessage(data) { for (const c of Array.from(channels)) if (c !== this && c.name === this.name) c.onmessage?.({ data: structuredClone(data) }); }
  close() { channels.delete(this); }
}
const same = (a, b, note) => assert.equal(JSON.stringify(a), JSON.stringify(b), note);
const TileType = { GRASS: 'grass', DIRT: 'dirt', TILLED: 'tilled', TRENCH: 'trench', WEEDS: 'weeds', SHRUB: 'shrub', ROCK: 'rock', STUMP: 'stump' };
const meta = extra => JSON.stringify({ characters: [{ id: 'Ana', gold: 5 }, ...(extra || [])], worlds: [{ id: 'w1', ownerCharacterId: 'Ana', storage: { wood: 10 },
  farmhands: [{ characterId: 'Bo', permissions: { plant: true, harvest: true, storage: true, alterFarm: true } }],
  members: { Ana: { note: 'host' }, Bo: { visiting: true } }, wagonBlueprints: extra?.length ? [] : ['cargo-racks'], ruinProgress: { version: 1, cycle: 3, sites: { den: { openedChests: ['c1'] } }, authored: { hronal: { siteId: 's1', completed: true, progress: { a: 1 } } } } }] });

function makeWindow(name, { guest = false, area = 'farm' } = {}) {
  const timers = [], frames = new Map(), store = new Map([['hobunjiSaveMeta', meta(guest ? [{ id: name, gold: 1 }] : [])]]);
  const localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); }, removeItem: k => store.delete(k), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } };
  const w = {
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { search: '' }, __hobunjiGameStarted: true, localStorage,
    __hobunjiPlayerProfile: { nickname: name, worldId: 'w1', characterId: name, isWorldOwner: !guest, membershipRole: guest ? 'visitor' : 'owner', appearance: { speciesId: name } },
    RuntimeFrameScheduler: { register: (id, fn) => frames.set(id, fn), unregister: id => frames.delete(id) },
    RemotePlayerAvatar: { rebuild() {}, sync() {} },
  };
  if (guest) w.HobunjiCoopGuest = {};
  const me = { x: 100, y: 100, angle: 0, health: 90, maxHealth: 100 };
  const grid = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ({ type: 'grass', depth: 0, crop: '', cropAge: 0, cropReady: false, water: 0 })));
  const zones = new Map([['map_z', { grid: Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ({ type: 'grass', crop: '' }))) }]]);
  const z = zones.get('map_z').grid;
  z[1][1].type = z[2][1].type = 'shrub'; z[1][2].type = 'rock'; z[1][3].type = 'weeds';
  const t = { w, me, name, grid, zones, z, area, store, dirty: 0, saves: 0, loot: 0, mornings: 0, cycle: 1, mapCycle: 1, reshapes: [], changing: false, toasts: [], shipping: null, orders: [], terrain: { chunks: null, felled: {}, mined: {} }, stored: [] };
  w.ZoneRegrowth = {
    npcCompleteResourceWork: (zone, { kind, col, row }) => { zones.get(zone).grid[row][col].type = kind === 'tree' ? 'stump' : 'grass'; return true; },
    updateClearedZoneVegetationVisual() {}, refreshZoneGroundVisuals() {},
  };
  w.FarmCrates = { serializeShipping: () => t.shipping, restoreShipping: v => { t.shipping = v; } };
  const ctx = { window: w, localStorage, performance: { now: () => nowMs }, document: { hidden: false, getElementById: () => null, addEventListener() {} }, console, structuredClone, BroadcastChannel: FakeChannel, URLSearchParams,
    CustomEvent: class { constructor(type, init) { Object.assign(this, { type }, init); } }, setInterval: fn => { timers.push(fn); return timers.length; }, clearInterval() {}, setTimeout, clearTimeout };
  vm.createContext(ctx);
  for (const f of ['actor-registry', 'remote-player-state', 'coop-transport', 'world-meta-store', 'farm-membership', 'farm-access', 'coop-world', 'coop-session']) vm.runInContext(read(`docs/js/${f}.js`), ctx);
  w.ActorRegistry.registerPlayer(me, { local: true });
  w.ActorRegistry.setLocalAreaResolver(() => t.area);
  w.FarmAccess?.init?.({ getPlayerData: () => w.__hobunjiPlayerProfile });
  t.walker = id => ({ rec: { id }, area: 'farm', root: { position: { x: 1, z: 1 } }, transferToArea(a, at) { this.area = a; this.root.position = { x: at.c, z: at.r }; } });
  t.npcs = [t.walker('garanki')];
  t.calendar = { day: 1, weather: guest ? 'clear' : 'rain', nextRainWindows: guest ? [] : [{ start: 1, end: 2 }], lastRainDay: 0 };
  const own = () => JSON.parse(store.get('hobunjiSaveMeta'));
  w.CoopWorld.init({
    TileType, CropType: { NONE: '' }, MAX_WATER: 1, COLS: 4, ROWS: 4, calendar: t.calendar, npcWalkers: t.npcs, zoneScenes: zones, felled: new Map(), mined: new Map(),
    getGrid: () => grid, getCurrentArea: () => t.area, isZoneArea: a => a.startsWith('map_'), getDialogueWalker: () => t.talking || null,
    markTileDirty: () => t.dirty++, scheduleSave: () => t.saves++,
    saveMember: () => { const m = own(); m.worlds[0].members[name] = { ...m.worlds[0].members[name], looted: t.loot }; store.set('hobunjiSaveMeta', JSON.stringify(m)); },
    loadStorage: () => w.WorldMetaStore.loadStorage('w1') || {}, saveStorage: v => w.WorldMetaStore.saveStorage('w1', v), getPendingOrders: () => t.orders,
    serializeTerrain: () => t.terrain, restoreTerrain: v => { t.terrain = v; }, storeZoneTile: (zone, tile) => { t.stored.push(tile); return true; },
    tothalCycle: () => t.cycle, tothalCycleOfArea: a => (a.startsWith('map_') ? t.mapCycle : null), reshapeWilderness: () => t.reshapes.push(t.cycle), isWildernessChanging: () => t.changing,
    onGuestMorning: () => t.mornings++, showToast: m => t.toasts.push(m),
  });
  return Object.assign(t, {
    beat: () => timers.forEach(fn => fn()), world: () => own().worlds[0], chars: () => own().characters, step: () => { for (const fn of Array.from(frames.values())) fn({}); },
    edit: (c, r, fields) => { Object.assign(grid[r][c], fields); w.CoopWorld.noteFarmEdit(c, r); }, stats: () => w.CoopWorld.debug(),
  });
}
const run = async (windows, n = 80) => { for (let i = 0; i < n; i++) { nowMs += 16; for (const t of windows) t.step(); await null; await null; } };
const beat = windows => { nowMs += 1000; windows.forEach(t => t.beat()); };

(async () => {
  const host = makeWindow('Ana'), bo = makeWindow('Bo', { guest: true }), cy = makeWindow('Cy', { guest: true }), all = [host, bo, cy];
  Object.assign(host.grid[0][0], { type: 'tilled', crop: 'corn', cropAge: 2 });
  host.terrain.felled = { map_z: [{ col: 1, row: 2 }] };
  bo.shipping = { copied: true };
  assert.equal(bo.w.FarmAccess.hasFarmPermission('plant'), false, 'nothing before the host answered');
  host.w.CoopSession.host({}); bo.w.CoopSession.start('join', {}); cy.w.CoopSession.start('join', {});
  beat(all); beat(all); await run(all);

  // Joining: the host's farm, weather, grant and terrain; an empty box of one's own; own ruin chests.
  assert.equal(bo.stats().synced, true); assert.equal(bo.grid[0][0].crop, 'corn'); assert.equal(bo.calendar.weather, 'rain');
  assert.equal(bo.w.__hobunjiPlayerProfile.membershipRole, 'farmhand'); assert.equal(cy.w.__hobunjiPlayerProfile.membershipRole, 'visitor');
  assert.equal(bo.z[2][1].type, 'stump'); assert.equal(bo.shipping, null);
  same(bo.world().ruinProgress.sites, {}); same(bo.world().ruinProgress.authored.hronal, { siteId: 's1', completed: false });
  for (const action of ['plant', 'harvest', 'storage', 'alterSoil']) { assert.equal(bo.w.FarmAccess.hasFarmPermission(action), true, action); assert.equal(cy.w.FarmAccess.hasFarmPermission(action), false, action); }
  for (const action of ['alterFarm', 'placeFurniture', 'livestock']) assert.equal(bo.w.FarmAccess.hasFarmPermission(action), false, action);
  assert.equal(host.w.FarmAccess.hasFarmPermission('alterSoil'), true);

  // Wagon knowledge replicates from the authoritative farm only.
  for (const t of all) same(t.world().wagonBlueprints, ['cargo-racks']);
  host.w.WorldMetaStore.saveField('w1', 'wagonBlueprints', ['cargo-racks', 'jump-springs-3']);
  await run(all);
  for (const t of all) same(t.world().wagonBlueprints, ['cargo-racks', 'jump-springs-3']);
  bo.w.WorldMetaStore.saveField('w1', 'wagonBlueprints', ['forged']);
  await run(all);
  same(host.world().wagonBlueprints, ['cargo-racks', 'jump-springs-3'], 'a replica cannot publish its own knowledge');
  same(cy.world().wagonBlueprints, ['cargo-racks', 'jump-springs-3']);
  bo.w.WorldMetaStore.saveField('w1', 'wagonBlueprints', host.world().wagonBlueprints);

  // Given a cabin while playing: they know it is theirs, and may furnish it.
  const housed = JSON.parse(host.store.get('hobunjiSaveMeta')); housed.worlds[0].members.Bo.residence = { id: 'home:Bo', kind: 'cabin' };
  host.w.localStorage.setItem('hobunjiSaveMeta', JSON.stringify(housed)); await run(all, 200);
  same(bo.w.__hobunjiPlayerProfile.residence, { id: 'home:Bo', kind: 'cabin' }); assert.ok(!cy.w.__hobunjiPlayerProfile.residence); assert.equal(bo.w.CoopWorld.guestMay('ownHome'), true);

  // A guest's hoe and seed reach everyone; growth on the host comes back.
  bo.edit(1, 1, { type: 'tilled' }); bo.edit(1, 1, { crop: 'tuberooot' });
  await run(all);
  for (const t of all) { assert.equal(t.grid[1][1].type, 'tilled', t.name); assert.equal(t.grid[1][1].crop, 'tuberooot', t.name); }
  assert.ok(host.saves >= 2); assert.equal(bo.stats().pending, 0);
  Object.assign(host.grid[1][1], { cropAge: 3, cropReady: true }); await run(all);
  assert.equal(bo.grid[1][1].cropReady, true);

  // What a guest's own simulation does is undone, and a visitor's edits are refused.
  bo.grid[1][1].cropAge = 9; await run(all); assert.equal(bo.grid[1][1].cropAge, 3);
  cy.edit(1, 1, { crop: '', cropReady: false }); await run(all);
  assert.equal(host.grid[1][1].crop, 'tuberooot'); assert.equal(cy.grid[1][1].crop, 'tuberooot');

  // Both harvest the same plant: the host was first, so the guest's harvest does not touch what was planted since.
  Object.assign(host.grid[1][1], { crop: 'corn', cropReady: false, cropAge: 0 });
  bo.edit(1, 1, { crop: '', cropReady: false, cropAge: 0 }); await run(all);
  assert.equal(host.grid[1][1].crop, 'corn'); assert.equal(bo.grid[1][1].crop, 'corn');

  // Storage: both at once, nothing lost; a visitor may give but not take.
  const put = (t, n, item = 'wood') => { const s = t.w.WorldMetaStore.loadStorage('w1') || {}; s[item] = (s[item] || 0) + n; t.w.WorldMetaStore.saveStorage('w1', s); };
  put(host, 5); put(bo, -3); put(bo, 2, 'stone'); await run(all);
  for (const t of all) same(t.world().storage, { wood: 12, stone: 2 }, t.name);
  put(cy, 1); await run(all); assert.equal(host.world().storage.wood, 13);
  put(cy, -4); await run(all); for (const t of all) assert.equal(t.world().storage.wood, 13, t.name);

  // Wilderness: tree, rock, cut weeds and a dug tile.
  bo.w.CoopWorld.noteZoneEdit('tree', 'map_z', 1, 1); bo.w.CoopWorld.noteZoneEdit('rock', 'map_z', 2, 1); bo.w.CoopWorld.noteZoneEdit('cut', 'map_z', 3, 1);
  host.w.CoopWorld.noteZoneEdit('ground', 'map_z', 0, 0, { col: 0, row: 0, type: 'trench', depth: 1 });
  await run(all);
  for (const t of [host, cy]) { assert.equal(t.z[1][1].type, 'stump'); assert.equal(t.z[1][2].type, 'grass'); assert.equal(t.z[1][3].type, 'grass'); }
  assert.equal(bo.z[0][0].type, 'trench'); assert.equal(bo.stored.length, 1);

  // Townspeople stand where the host's do; one being talked to stays.
  host.npcs[0].root.position.x = 3; await run(all); assert.ok(Math.abs(bo.npcs[0].root.position.x - 3) < 0.1);
  bo.talking = bo.npcs[0]; host.npcs[0].root.position.x = 6; await run(all); assert.ok(bo.npcs[0].root.position.x < 3.1); bo.talking = null;
  host.npcs[0].area = 'map_town'; host.npcs[0].root.position = { x: 9, z: 9 }; await run(all, 500); assert.equal(bo.npcs[0].area, 'map_town');

  // The Tothal Shift: a guest rebuilds its own maps, and an edit that arrives meanwhile waits for them.
  assert.equal(bo.reshapes.length, 1, 'checked once on joining');
  for (const t of all) t.cycle = 2;
  bo.changing = true; await run(all, 10);
  same(bo.reshapes, [1, 2]); assert.equal(host.reshapes.length, 0, 'the host has its own clock handlers');
  host.w.CoopWorld.noteZoneEdit('ground', 'map_z', 1, 0, { col: 1, row: 0, type: 'trench', depth: 1 }); await run(all);
  assert.equal(cy.z[0][1].type, 'trench'); assert.equal(bo.z[0][1].type, 'grass'); assert.equal(bo.stored.length, 1);
  bo.changing = false; await run(all, 10);
  assert.equal(bo.z[0][1].type, 'trench'); assert.equal(bo.stored.length, 2); same(bo.reshapes, [1, 2]);
  const seenHost = () => bo.w.ActorRegistry.getPlayers().find(p => p.coopOwner === host.w.CoopSession.getStatus().selfId);
  const homeArea = host.area; host.area = 'map_z'; host.mapCycle = 2; await run(all); assert.equal(seenHost()?.coopMapCycle, 2, 'the others know which map the host stands on');
  host.area = homeArea; await run(all); assert.equal(seenHost()?.coopMapCycle, null);

  // A grant taken back while playing; the next morning.
  const m = JSON.parse(host.store.get('hobunjiSaveMeta')); m.worlds[0].farmhands[0].permissions.plant = false; host.w.localStorage.setItem('hobunjiSaveMeta', JSON.stringify(m));
  bo.calendar.day = 2; await run(all, 200);
  assert.equal(bo.w.FarmAccess.hasFarmPermission('plant'), false); assert.equal(bo.mornings, 1);

  // Saving: the guest's farmer and own loot go into the host's real save; the host's record is untouched.
  bo.loot = 7; bo.shipping = { mine: 1 }; bo.orders.push({ id: 'o1' });
  bo.w.CoopSession.stop(); await run([host, cy], 5);
  const world = host.world();
  assert.equal(world.members.Bo.looted, 7); same(world.members.Bo.coopPrivate.shipping, { mine: 1 }); same(world.members.Bo.coopPrivate.orders, [{ id: 'o1' }]);
  assert.equal(world.members.Bo.visiting, true); same(world.members.Ana, { note: 'host' });
  same(world.ruinProgress.sites, { den: { openedChests: ['c1'] } });
  assert.deepEqual(Array.from(host.chars(), c => c.id).sort(), ['Ana', 'Bo', 'Cy']); assert.equal(host.chars()[0].gold, 5);

  // Somebody claiming to be the host's farmer is not let in.
  const fake = makeWindow('Ana', { guest: true }); fake.w.CoopSession.start('join', {}); beat([host, fake]); beat([host, fake]); await run([host, fake]);
  assert.equal(fake.w.CoopSession.getStatus().phase, 'refused');
  console.log('coop world: ok');
})().catch(error => { console.error(error); process.exit(1); });
