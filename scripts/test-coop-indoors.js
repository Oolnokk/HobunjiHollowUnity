#!/usr/bin/env node
'use strict';
// Caves, mines, forts and ruins shared by co-op windows: the shipped CoopIndoors + CoopCreatures + CoopSession + TownMineDescent
// in three windows joined by an in-memory BroadcastChannel. The places and creature building are stand-ins.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

let nowMs = 1000, serial = 0;
const channels = new Set();
class FakeChannel {
  constructor(name) { this.name = name; channels.add(this); }
  postMessage(data) { for (const c of Array.from(channels)) if (c !== this && c.name === this.name) c.onmessage?.({ data: structuredClone(data) }); }
  close() { channels.delete(this); }
}
const group = () => ({ visible: true, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });

function makeWindow(name, { guest = false, area = 'map_a' } = {}) {
  const timers = [], frames = new Map();
  const w = {
    addEventListener() {}, removeEventListener() {}, location: { search: '' }, __hobunjiGameStarted: true,
    __hobunjiPlayerProfile: { nickname: name, worldId: 'w1', characterId: name, appearance: { speciesId: name } },
    RuntimeFrameScheduler: { register: (id, fn) => frames.set(id, fn), unregister: id => frames.delete(id) },
    RemotePlayerAvatar: { rebuild() {}, sync() {} },
    Mounts: { isMountedActor: () => t.riding === true },
  };
  if (guest) w.HobunjiCoopGuest = {};
  w.dispatchEvent = () => true;
  w.THREE = {};
  const seeds = {};
  w.TownMine = { floorFromMapId: id => Number(/^map_i_mine_(\d+)$/.exec(id)?.[1]) || null, floorSeed: id => seeds[id] ?? null, mapIdForFloor: n => 'map_i_mine_' + n };
  w.DevRandomRuin = { getSeed: () => t.ruinSeed ?? null };
  w.CavernOreRocks = { removeVisual() {} };
  const ctx = { window: w, performance: { now: () => nowMs }, document: { hidden: false, addEventListener() {} }, CustomEvent: class { constructor(type, init) { Object.assign(this, { type }, init); } }, console, structuredClone, BroadcastChannel: FakeChannel, URLSearchParams,
    setInterval: fn => { timers.push(fn); return timers.length; }, clearInterval() {}, setTimeout };
  vm.createContext(ctx);
  for (const f of ['combat/resource-system', 'actor-registry', 'damage-authority', 'remote-player-state', 'coop-transport', 'town-mine-descent', 'coop-indoors', 'coop-creatures', 'coop-session']) vm.runInContext(read(`docs/js/${f}.js`), ctx);
  const me = { x: 100, y: 100, angle: 0, health: 90, maxHealth: 100, stamina: 40, maxStamina: 100, footing: 100, maxFooting: 100 };
  const t = { w, seeds, me, name, hostiles: new Set(), companions: new Set(), hurt: [], struck: [], dead: [], despawned: [], area };
  w.ActorRegistry.registerPlayer(me, { local: true });
  w.ActorRegistry.setLocalAreaResolver(() => t.area);
  const make = (creatureKey, x, y, opts = {}) => ({ id: creatureKey + ++serial, creatureKey, def: { sprites: { run: ['r1'] } }, x, y, facing: 0, groupRot: 0, health: 50, maxHealth: 50, stamina: 10, maxStamina: 10,
    footing: 100, maxFooting: 100, state: 'idle', afflictions: { burningHealth: 0, bleedingHealth: 0 }, areaId: t.area, avatarRef: { group: group() }, halfHeight: 0.5, ...opts });
  const damageCreature = (c, amount, x, y, kb, opts) => { if (c.coopCopy) return w.CoopCreatures.strike(c, amount, x, y, kb, opts); t.struck.push({ c, amount, kb, opts }); c.health -= amount; if (c.health <= 0) { c._deathTransitionStarted = true; t.hostiles.delete(c); } return true; };
  w.DamageAuthority.init({ damageLocalPlayer: (amount, x, y, kb, opts) => { t.hurt.push({ amount, opts }); return true; }, damageCreature, getLocalPlayer: () => me });
  w.CoopCreatures.init({
    TILE: 55, hostileObjects: t.hostiles, companionObjects: t.companions, getPlayer: () => me, getCurrentArea: () => t.area, isSharedArea: a => a.startsWith('map_'), isIndoors: a => a.startsWith('map_i_'), isStacked: a => a.startsWith('map_i_'),
    makeCreatureEntity: make, despawnCreature: c => t.despawned.push(c), damageCreature, estimateLoss: (c, amount, opts, guarding) => w.ResourceSystem.estimateHealthLoss(c, amount * (guarding ? 0.3 : 1), opts), floorYAt: () => 0, updateVisualLod: () => false, updateCreatureMesh() {}, updateCreatureAnimFrame() {}, showLeapFrame() {},
    transitionCreatureToDeath: c => { assert.equal(c.coopCopy, null); t.hostiles.delete(c); t.dead.push(c); return true; },
  });
  Object.assign(t, {
    add: (key, x, y, opts) => { const c = make(key, x, y, opts); t.hostiles.add(c); return c; },
    pet: (key, x, y) => { const c = make(key, x, y, { isCompanion: true, stableRole: 'companion', master: me }); t.companions.add(c); return c; },
    beat: () => timers.forEach(fn => fn()), copies: () => [...t.hostiles, ...t.companions].filter(c => c.coopCopy), remote: n => w.ActorRegistry.getPlayers().find(p => p.name === n),
    step: () => { for (const fn of Array.from(frames.values())) fn({}); for (const set of [t.hostiles, t.companions]) for (const c of set) if (c.coopCopy && c.areaId === t.area) w.CoopCreatures.tickCopy(c, 0.016); },
  });
  return t;
}
const run = async (windows, n = 60) => { for (let i = 0; i < n; i++) { nowMs += 16; for (const t of windows) t.step(); await null; await null; } };
const beat = windows => { nowMs += 1000; windows.forEach(t => t.beat()); };

const ROCK = 'rock', GRASS = 'grass';
// What game.js does when a player walks into a mine floor.
function enterFloor(t, mapId) {
  const seed = t.w.CoopIndoors.seedFor(mapId) || 'seed-' + t.name + '-' + ++serial;
  t.seeds[mapId] = seed; t.w.CoopIndoors.noteSeed(mapId, seed);
  t.grid = Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => ({ type: ROCK, rockKind: 'diggableRockOre' })));
  t.states.set(mapId, { canDescend: true, descentRevealed: false, remainingRocks: 36, remainingEnemies: 2 });
  t.scenes.set(mapId, { scene: { add() {} }, grid: t.grid, transitions: [] });
  t.holes.set(mapId, new Map([['2,3', {}]])); // Already drawn: no meshes here.
  t.area = mapId;
}

(async () => {
  const host = makeWindow('Ana'), guest = makeWindow('Bo', { guest: true }), third = makeWindow('Cy', { guest: true }), all = [host, guest, third];
  for (const t of all) {
    t.states = new Map(); t.scenes = new Map(); t.holes = new Map(); t.rocksGone = [];
    t.w.TownMineDescent.init({ runStates: t.states, buildingScenes: t.scenes, holeMeshes: t.holes, TileType: { ROCK, GRASS } });
    t.w.CoopIndoors.init({ getCurrentArea: () => t.area, isIndoors: a => a.startsWith('map_i_'), gridOf: () => (t.building ? null : t.grid), TileType: { ROCK, GRASS }, removeRockVisual: (a, c, r) => t.rocksGone.push(c + ',' + r) });
  }
  host.w.CoopSession.host({}); guest.w.CoopSession.start('join', {}); third.w.CoopSession.start('join', {});
  beat(all); beat(all); await run(all);
  const FLOOR = 'map_i_mine_1', home = { homeX: 275, homeY: 275 };

  // ── A mine floor: whoever comes later builds the same one ──
  enterFloor(host, FLOOR); await run(all);
  const ghoul = host.add('ghoul', 275, 275, home), bat = host.add('bat', 110, 110, { homeX: 110, homeY: 110 });
  host.grid[1][1].type = GRASS; host.w.CoopIndoors.noteRock(FLOOR, 1, 1);
  const killed = host.add('rat', 55, 55, { homeX: 55, homeY: 55 }); await run(all, 5);
  killed.health = 0; killed._deathTransitionStarted = true; host.hostiles.delete(killed); await run(all, 5);
  enterFloor(guest, FLOOR); guest.building = true; // The player stands there before the floor does.
  assert.equal(guest.seeds[FLOOR], host.seeds[FLOOR]);
  const own = guest.add('ghoul', 275, 275, home), ownRat = guest.add('rat', 55, 55, { homeX: 55, homeY: 55 }); guest.add('bat', 110, 110, { homeX: 110, homeY: 110 });
  await run(all, 20); assert.equal(guest.grid[1][1].type, ROCK); guest.building = false;
  await run(all, 120);
  assert.equal(guest.w.CoopCreatures.isFollowing(), true);
  assert.equal(own.coopCopy != null, true, 'its own ghoul shows the host’s'); assert.equal(guest.copies().length, 2);
  assert.equal(guest.hostiles.has(ownRat), false, 'killed before they came in'); assert.ok(!guest.dead.includes(ownRat));
  assert.equal(guest.grid[1][1].type, GRASS); assert.equal(guest.grid[2][2].type, ROCK); assert.ok(guest.rocksGone.includes('1,1'));
  ghoul.x = 330; await run(all); assert.equal(own.x, 330);

  // A death there is the death of the very entity the place made here.
  ghoul.health = 0; ghoul._deathTransitionStarted = true; host.hostiles.delete(ghoul); host.w.CoopCreatures.creatureDied?.(ghoul); await run(all);
  assert.ok(guest.dead.includes(own)); assert.equal(guest.states.get(FLOOR).remainingEnemies, 0, 'two enemies less, without a roll of our own');

  // A hole found by one is there for both.
  Object.assign(host.states.get(FLOOR), { remainingRocks: 1, remainingEnemies: 0 }); // The last rock always shows the way down.
  host.grid[3][2].type = GRASS; assert.equal(host.w.TownMineDescent.tryReveal(FLOOR, 2, 3, 'rock'), true);
  await run(all, 5);
  assert.equal(guest.states.get(FLOOR).descentRevealed, true); assert.deepEqual([guest.states.get(FLOOR).descentCol, guest.states.get(FLOOR).descentRow], [2, 3]);

  // ── A different build of the same map is another place ──
  third.seeds[FLOOR] = 'other'; third.area = FLOOR; third.add('ghoul', 275, 275, home); await run(all, 120);
  assert.equal(third.w.CoopCreatures.isFollowing(), false); assert.equal(third.copies().length, 0);
  assert.notEqual(third.remote('Ana').areaId, FLOOR); assert.notEqual(host.remote('Cy').areaId, FLOOR); assert.equal(host.remote('Bo').areaId, FLOOR);

  // ── A ruin: what only the guest set off, the guest runs ──
  for (const t of all) { for (const c of [...t.hostiles]) t.hostiles.delete(c); t.ruinSeed = 77; t.area = 'map_i_dev_random_ruin'; }
  await run(all, 120);
  const guard = host.add('guard', 500, 500, { homeX: 500, homeY: 500 }); await run(all, 30);
  assert.equal(guest.copies().length, 1);
  const coffin = guest.add('skeleton', 220, 220, { homeX: 220, homeY: 220, surfaceYOverride: () => 7 });
  await run(all, 260);
  assert.equal(guest.w.CoopCreatures.isFollowing(), false); assert.equal(host.w.CoopCreatures.following(), guest.w.CoopSession.getStatus().selfId); assert.equal(third.w.CoopCreatures.following(), guest.w.CoopSession.getStatus().selfId);
  assert.equal(coffin.coopCopy ?? null, null); assert.equal(coffin.surfaceYOverride(), 7); assert.ok(guard.coopCopy, 'the host sees its own guard move as the guest’s does');
  assert.deepEqual(host.copies().map(c => c.creatureKey).sort(), ['guard', 'skeleton']); assert.equal([...guest.hostiles].filter(c => c.creatureKey === 'guard' && c.areaId === guest.area).length, 1);
  const claims = guest.w.CoopCreatures.debug().claimed; await run(all, 400); assert.equal(guest.w.CoopCreatures.debug().claimed + host.w.CoopCreatures.debug().claimed, claims, 'no tug of war');
  // One put away unharmed and made again is the same one; one that died makes room for the next.
  const named = coffin.coopId; guest.hostiles.delete(coffin); await run(all, 60);
  const again = guest.add('skeleton', 220, 220, { homeX: 220, homeY: 220 }); await run(all, 5); assert.equal(again.coopId, named);
  again.health = 0; again._deathTransitionStarted = true; guest.hostiles.delete(again); await run(all, 30);
  const next = guest.add('skeleton', 220, 220, { homeX: 220, homeY: 220 }); await run(all, 5); assert.notEqual(next.coopId, named);

  // Solved rooms: each takes over what is further along, and never falls back.
  const ruinOf = (t, state) => { t.merged = []; t.w.CoopIndoors.shareRuin({ seed: 77, read: () => state, merge: found => { t.merged.push(structuredClone(found)); for (const part in found) for (const wing in found[part]) state[part][wing] = { ...found[part][wing] }; } }); return state; };
  const a = ruinOf(host, { layer: { N: { solved: 2, lit: false }, S: { solved: 0, lit: false } } }), b = ruinOf(guest, { layer: { N: { solved: 1, lit: false }, S: { solved: 3, lit: true } } });
  await run(all, 120);
  for (const state of [a, b]) assert.deepEqual(state, { layer: { N: { solved: 2, lit: false }, S: { solved: 3, lit: true } } });
  const merges = host.merged.length + guest.merged.length; await run(all, 120); assert.equal(host.merged.length + guest.merged.length, merges);

  // Ending the session leaves everybody with a place of their own.
  guest.w.CoopSession.stop(); await run([guest]); assert.equal(guest.copies().length, 0); assert.equal(guest.w.CoopIndoors.seedFor(FLOOR), null);
  console.log('coop indoors: ok');
})().catch(error => { console.error(error); process.exit(1); });
