#!/usr/bin/env node
'use strict';
// The shipped CoopCreatures + CoopSession + ActorRegistry + DamageAuthority + RemotePlayerState in three windows joined by
// an in-memory BroadcastChannel. Creature building and drawing are stand-ins; who runs what, copies and hits are real.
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
    ResourceSystem: { AFFLICTIONS: { burningHealth: {} }, addAffliction: (e, id, n) => { (e.got ||= []).push([id, n]); } },
  };
  if (guest) w.HobunjiCoopGuest = {};
  const ctx = { window: w, performance: { now: () => nowMs }, document: { hidden: false }, console, structuredClone, BroadcastChannel: FakeChannel, URLSearchParams,
    setInterval: fn => { timers.push(fn); return timers.length; }, clearInterval() {}, setTimeout };
  vm.createContext(ctx);
  for (const f of ['actor-registry', 'damage-authority', 'remote-player-state', 'coop-transport', 'coop-creatures', 'coop-session']) vm.runInContext(read(`docs/js/${f}.js`), ctx);
  const me = { x: 100, y: 100, angle: 0, health: 90, maxHealth: 100 };
  const t = { w, me, name, hostiles: new Set(), companions: new Set(), hurt: [], struck: [], dead: [], despawned: [], area };
  w.ActorRegistry.registerPlayer(me, { local: true });
  w.ActorRegistry.setLocalAreaResolver(() => t.area);
  const make = (creatureKey, x, y, opts = {}) => ({ id: creatureKey + ++serial, creatureKey, def: { sprites: { run: ['r1'] } }, x, y, facing: 0, groupRot: 0, health: 50, maxHealth: 50, stamina: 10, maxStamina: 10,
    footing: 100, maxFooting: 100, state: 'idle', afflictions: { burningHealth: 0 }, areaId: t.area, avatarRef: { group: group() }, halfHeight: 0.5, ...opts });
  const damageCreature = (c, amount, x, y, kb, opts) => { if (c.coopCopy) return w.CoopCreatures.strike(c, amount, x, y, kb, opts); t.struck.push({ c, amount, kb, opts }); c.health -= amount; if (c.health <= 0) { c._deathTransitionStarted = true; t.hostiles.delete(c); } return true; };
  w.DamageAuthority.init({ damageLocalPlayer: (amount, x, y, kb, opts) => { t.hurt.push({ amount, opts }); return true; }, damageCreature, getLocalPlayer: () => me });
  w.CoopCreatures.init({
    TILE: 55, hostileObjects: t.hostiles, companionObjects: t.companions, getPlayer: () => me, getCurrentArea: () => t.area, isSharedArea: a => a.startsWith('map_'),
    makeCreatureEntity: make, despawnCreature: c => t.despawned.push(c), damageCreature, floorYAt: () => 0, updateVisualLod: () => false, updateCreatureMesh() {}, updateCreatureAnimFrame() {}, showLeapFrame() {},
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

(async () => {
  const host = makeWindow('Ana'), guest = makeWindow('Bo', { guest: true }), all = [host, guest];
  const wolf = host.add('wolf', 300, 100), own = guest.add('boar', 200, 100), duel = guest.add('sparring', 1, 1, { combatTutorialTarget: true });
  host.w.CoopSession.host({}); guest.w.CoopSession.start('join', {});
  beat(all); beat(all); await run(all);

  // One set of creatures: the host's. The guest's own are parked, a private opponent is not.
  assert.equal(guest.w.CoopCreatures.following(), host.w.CoopSession.getStatus().selfId);
  assert.equal(host.w.CoopCreatures.isFollowing(), false);
  let [copy] = guest.copies();
  assert.equal(guest.copies().length, 1);
  assert.equal(copy.creatureKey, 'wolf');
  assert.notEqual(own.areaId, 'map_a'); assert.equal(own._wildernessLodAreaId, 'map_a'); assert.equal(own.avatarRef.group.visible, false);
  assert.equal(duel.areaId, 'map_a');

  // It goes where the host's goes, and reaching a low health number never kills it here.
  wolf.x = 420; wolf.health = 31; wolf.telegraphState = 'windup'; wolf.afflictions.burningHealth = 4;
  await run(all);
  assert.equal(copy.x, 420); assert.equal(copy.health, 31); assert.equal(copy.telegraphState, 'windup'); assert.equal(copy.afflictions.burningHealth, 4);

  // The guest hits it: only the host's creature is hurt, by the guest.
  guest.w.DamageAuthority.hit(copy, 11, 100, 100, 250, { attacker: guest.me, tag: 'sharp', beforeAcceptedHit() {}, afflictionBonuses: { burningHealth: 2 } });
  assert.equal(host.struck.length, 1);
  assert.equal(host.struck[0].amount, 11); assert.equal(host.struck[0].opts.attacker, host.remote('Bo')); assert.equal(host.struck[0].opts.tag, 'sharp');
  assert.equal(host.struck[0].opts.afflictionBonuses.burningHealth, 2); assert.equal(host.struck[0].opts.beforeAcceptedHit, undefined);
  guest.w.CoopCreatures.afflict(copy, 'burningHealth', 3); guest.w.CoopCreatures.afflict(copy, '__proto__', 3);
  assert.equal(JSON.stringify(wolf.got), '[["burningHealth",3]]');

  // Nonsense from the other window is refused.
  host.remote('Bo').x = 1e6;
  guest.w.CoopCreatures.strike(copy, 5, 0, 0, 0, {}); assert.equal(host.struck.length, 1, 'too far away');
  guest.w.CoopCreatures.strike(copy, NaN, 0, 0, 0, {}); assert.equal(host.struck.length, 1);
  await run(all, 5);

  // The host's wolf can target the guest, and its bite is judged in the guest's window.
  const bo = host.remote('Bo');
  assert.equal(host.w.ActorRegistry.isPresenceOnly(bo), false);
  assert.equal(host.w.ActorRegistry.nearestPlayer(bo.x, bo.y, { areaId: 'map_a' }) !== null, true);
  host.w.DamageAuthority.hit(bo, 7, wolf.x, wolf.y, 100, { attacker: wolf });
  assert.equal(guest.hurt.length, 1); assert.equal(guest.hurt[0].amount, 7); assert.equal(guest.hurt[0].opts.attacker, copy); assert.equal(host.hurt.length, 0);
  assert.equal(guest.w.ActorRegistry.isPresenceOnly(guest.remote('Ana')), true, 'a following window never targets anyone');

  // Pets: each window runs its own and shows the other's; the host's wolf can bite the guest's pet.
  const dog = guest.pet('dog', 120, 120); host.pet('cat', 90, 90);
  await run(all);
  const dogCopy = host.copies()[0];
  assert.equal(host.copies().length, 1); assert.equal(dogCopy.creatureKey, 'dog'); assert.equal(dogCopy.master, host.remote('Bo')); assert.ok(host.companions.has(dogCopy));
  host.w.DamageAuthority.hit(dogCopy, 6, wolf.x, wolf.y, 0, { attacker: wolf });
  assert.equal(dog.health, 44);
  guest.w.DamageAuthority.hit(copy, 2, dog.x, dog.y, 0, { attacker: dog });
  assert.equal(host.struck.at(-1).opts.attacker, dogCopy, 'the pet keeps the credit');

  // Death is announced once, and becomes the guest's own corpse.
  guest.w.DamageAuthority.hit(copy, 500, 100, 100, 0, { attacker: guest.me });
  assert.equal(guest.dead.length, 0);
  await run(all);
  assert.equal(guest.dead.length, 1); assert.equal(guest.dead[0], copy); assert.equal(copy.health, 0);
  assert.equal(guest.copies().filter(c => c.creatureKey === 'wolf').length, 0, 'not raised again');

  // A creature that merely leaves vanishes without a corpse.
  const deer = host.add('deer', 150, 150); await run(all); assert.ok(guest.copies().some(c => c.creatureKey === 'deer'));
  host.hostiles.delete(deer); await run(all);
  assert.ok(!guest.copies().some(c => c.creatureKey === 'deer')); assert.equal(guest.dead.length, 1);

  // The host walks off: the guest's own creatures come back and nobody follows anybody.
  host.area = 'map_b'; await run(all);
  assert.equal(guest.w.CoopCreatures.isFollowing(), false); assert.equal(own.areaId, 'map_a'); assert.equal(own._wildernessLodSleeping, false); assert.equal(guest.copies().length, 0);
  assert.equal(host.w.ActorRegistry.isPresenceOnly(host.remote('Bo')), true);

  // A second guest joins the first: the lower id runs the area, and hits reach them through the host.
  const third = makeWindow('Cy', { guest: true }); all.push(third);
  third.w.CoopSession.start('join', {}); beat(all); beat(all); await run(all, 120);
  const ids = new Map([guest, third].map(t => [t.w.CoopSession.getStatus().selfId, t]));
  const [runner, follower] = Array.from(ids.keys()).sort().map(id => ids.get(id));
  assert.equal(runner.w.CoopCreatures.isFollowing(), false); assert.equal(follower.w.CoopCreatures.following(), runner.w.CoopSession.getStatus().selfId);
  const bear = runner.add('bear', 160, 100); await run(all);
  const bearCopy = follower.copies().find(c => c.creatureKey === 'bear');
  follower.w.DamageAuthority.hit(bearCopy, 9, 100, 100, 0, { attacker: follower.me }); assert.equal(bear.health, 41);

  // The host comes back: both follow the host, whatever order messages arrive in.
  host.area = 'map_a'; await run(all, 120);
  for (const t of [guest, third]) assert.equal(t.w.CoopCreatures.following(), host.w.CoopSession.getStatus().selfId);

  // Indoors every window keeps its own creatures.
  for (const t of all) t.area = 'building_x'; await run(all, 120);
  for (const t of all) assert.equal(t.w.CoopCreatures.isFollowing(), false);

  // Ending the session puts everything back.
  for (const t of all) t.area = 'map_a'; await run(all, 120); assert.notEqual(own.areaId, 'map_a');
  guest.w.CoopSession.stop();
  assert.equal(own.areaId, 'map_a'); assert.equal(guest.copies().length, 0);
  console.log('coop creatures: ok');
})().catch(error => { console.error(error); process.exit(1); });
