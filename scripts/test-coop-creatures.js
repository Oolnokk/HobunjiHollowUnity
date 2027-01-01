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
    Mounts: { isMountedActor: () => t.riding === true },
  };
  if (guest) w.HobunjiCoopGuest = {};
  w.dispatchEvent = () => true;
  const ctx = { window: w, performance: { now: () => nowMs }, document: { hidden: false, addEventListener() {} }, CustomEvent: class { constructor(type, init) { Object.assign(this, { type }, init); } }, console, structuredClone, BroadcastChannel: FakeChannel, URLSearchParams,
    setInterval: fn => { timers.push(fn); return timers.length; }, clearInterval() {}, setTimeout };
  vm.createContext(ctx);
  for (const f of ['combat/resource-system', 'actor-registry', 'damage-authority', 'remote-player-state', 'coop-transport', 'coop-creatures', 'coop-session']) vm.runInContext(read(`docs/js/${f}.js`), ctx);
  const me = { x: 100, y: 100, angle: 0, health: 90, maxHealth: 100, stamina: 40, maxStamina: 100, footing: 100, maxFooting: 100 };
  const t = { w, me, name, hostiles: new Set(), companions: new Set(), hurt: [], struck: [], dead: [], despawned: [], area };
  w.ActorRegistry.registerPlayer(me, { local: true });
  w.ActorRegistry.setLocalAreaResolver(() => t.area);
  const make = (creatureKey, x, y, opts = {}) => ({ id: creatureKey + ++serial, creatureKey, def: { sprites: { run: ['r1'] } }, x, y, facing: 0, groupRot: 0, health: 50, maxHealth: 50, stamina: 10, maxStamina: 10,
    footing: 100, maxFooting: 100, state: 'idle', afflictions: { burningHealth: 0, bleedingHealth: 0 }, areaId: t.area, avatarRef: { group: group() }, halfHeight: 0.5, ...opts });
  const damageCreature = (c, amount, x, y, kb, opts) => { if (c.coopCopy) return w.CoopCreatures.strike(c, amount, x, y, kb, opts); t.struck.push({ c, amount, kb, opts }); c.health -= amount; if (c.health <= 0) { c._deathTransitionStarted = true; t.hostiles.delete(c); } return true; };
  w.DamageAuthority.init({ damageLocalPlayer: (amount, x, y, kb, opts) => { t.hurt.push({ amount, opts }); return true; }, damageCreature, getLocalPlayer: () => me });
  w.CoopCreatures.init({
    TILE: 55, hostileObjects: t.hostiles, companionObjects: t.companions, getPlayer: () => me, getCurrentArea: () => t.area, isSharedArea: a => a.startsWith('map_'),
    makeCreatureEntity: make, despawnCreature: c => t.despawned.push(c), damageCreature, estimateLoss: (c, amount, opts, guarding) => w.ResourceSystem.estimateHealthLoss(c, amount * (guarding ? 0.3 : 1), opts), floorYAt: () => 0, updateVisualLod: () => false, updateCreatureMesh() {}, updateCreatureAnimFrame() {}, showLeapFrame() {},
    transitionCreatureToDeath: (c, fromX, fromY) => { t.fall = { rest: c.deathRestAt, from: [fromX, fromY] }; assert.equal(c.coopCopy, null); t.hostiles.delete(c); t.dead.push(c); return true; },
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
  assert.equal(wolf.afflictions.burningHealth, 7);

  // The attacker sees the damage at once (Spirit Heal, Mirrored and the like read it), and it does not bounce back.
  assert.equal(wolf.health, 20); assert.equal(copy.health, 20);
  await run(all, 3); assert.equal(copy.health, 20, 'held while old positions still say 31'); await run(all); assert.equal(copy.health, 20);
  wolf.health = 31; wolf._banditGuardUntil = nowMs + 1e6; await run(all);
  guest.w.CoopCreatures.strike(copy, 10, 0, 0, 0, {}); assert.equal(copy.health, 28, 'a guard is seen and counted'); wolf._banditGuardUntil = 0; wolf.health = 31; await run(all);
  host.struck.length = 1;

  // Timed effects, Bleedout, lost Footing and healing reach the window that owns the target.
  const R = guest.w.ResourceSystem, slow = R.applyTimedDebuff(copy, 'sluggish', 5, { stacks: 3, source: 'test' });
  assert.equal(slow.stacks, 3); assert.equal(R.hasTimedDebuff(copy, 'sluggish'), true, 'shown at once');
  assert.equal(host.w.ResourceSystem.getTimedDebuff(wolf, 'sluggish').stacks, 3);
  assert.ok(R.applyTimedDebuff(copy, 'knockdown', 2, { fromX: 1, fromY: 2 })); assert.equal(R.hasTimedDebuff(copy, 'knockdown'), false, 'lying down is the runner\'s to start');
  assert.equal(host.w.ResourceSystem.hasTimedDebuff(wolf, 'knockdown'), true); host.w.ResourceSystem.clearTimedDebuff(wolf, 'knockdown');
  host.w.ResourceSystem.applyTimedDebuff(wolf, 'exposed', 4, { stacks: 2 }); await run(all);
  const seen = R.getTimedDebuff(copy, 'exposed'); assert.equal(seen.stacks, 2); assert.ok(Math.abs(seen.remainingS - 3) < 0.3, 'same end in both windows');
  await run(all, 320); assert.equal(R.hasTimedDebuff(copy, 'exposed'), false); assert.equal(host.w.ResourceSystem.hasTimedDebuff(wolf, 'sluggish'), false);
  wolf.afflictions.bleedingHealth = 6; await run(all); const bled = wolf.health;
  assert.equal(R.bleedOut(copy, 4).consumed, 4); assert.equal(wolf.afflictions.bleedingHealth, 2); assert.equal(wolf.health, bled - 4);
  R.spendFooting(copy, 5, 'hit'); assert.ok(wolf.footing < 100);
  const ana = guest.remote('Ana'); host.me.health = 50; await run(all); assert.equal(R.applyHealthRecovery(ana, 8), 8); assert.equal(host.me.health, 58);
  guest.w.CoopCreatures.sendEffect(copy, 'status', { id: '__proto__', s: 1, c: 1, p: 1 }); guest.w.CoopCreatures.sendEffect(copy, 'heal', { a: -5 }); assert.equal(wolf.health, bled - 4);
  wolf.health = 31; wolf.footing = 100; wolf.afflictions.bleedingHealth = 0; await run(all);

  // The host's creatures see the guest roll, ride and tire; and can slow the guest.
  Object.assign(guest.me, { dodging: true, _grappleEscapeDodgePaid: true, stamina: 5, invulnUntil: nowMs + 1e6 }); guest.riding = true; await run(all);
  const seenBo = host.remote('Bo');
  assert.deepEqual([seenBo.dodging, seenBo._grappleEscapeDodgePaid, seenBo.coopMounted, seenBo.stamina, seenBo.invulnUntil > nowMs], [true, true, true, 5, true]);
  Object.assign(guest.me, { dodging: false, invulnUntil: 0 }); guest.riding = false; await run(all);
  assert.deepEqual([seenBo.dodging, seenBo._grappleEscapeDodgePaid, seenBo.coopMounted, seenBo.invulnUntil > nowMs], [false, false, false, false]);
  host.w.ResourceSystem.applyTimedDebuff(seenBo, 'sluggish', 2, {}); assert.equal(R.hasTimedDebuff(guest.me, 'sluggish'), true); assert.equal(host.w.ResourceSystem.hasTimedDebuff(seenBo, 'sluggish'), false, 'their window already counts it');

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
  wolf.deathTargetX = wolf.x + 50; wolf.deathTargetY = wolf.y - 20; wolf.deathHadImpulse = true; wolf.deathAwayAngle = 0; // What js/creature-death.js rolled in the host's window.
  await run(all);
  assert.ok(Math.hypot(guest.fall.rest.x - wolf.deathTargetX, guest.fall.rest.y - wolf.deathTargetY) < 0.2, 'the body lies in the same place in both windows');
  assert.ok(guest.fall.from[0] < copy.x && Math.abs(guest.fall.from[1] - copy.y) < 0.01, 'and was thrown the same way'); assert.equal(copy.deathRestAt, null);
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

  // Handing over. The host walks in again: the guest was running the area, so its boar becomes the host's, not the other way round.
  host.area = 'map_a'; own.health = 33; await run(all, 20);
  assert.equal(guest.w.CoopCreatures.isFollowing(), false, 'the guest carries on until it is taken over');
  await run(all, 120); assert.equal(host.w.CoopCreatures.isFollowing(), false); assert.ok(guest.w.CoopCreatures.isFollowing());
  const boar = [...host.hostiles].find(c => c.creatureKey === 'boar');
  assert.equal(boar.health, 33); assert.equal(boar.coopCopy, null); assert.equal(own.coopCopy !== null && own.coopCopy !== undefined, true, 'the guest shows it with the body it already had');
  assert.equal([...guest.hostiles].filter(c => c.creatureKey === 'boar').length, 1);
  // The host leaves in the middle of a fight: the same bodies go on fighting here, hurt as they were, and count for their den.
  const fox = host.add('fox', 260, 100, { denKey: 'map_a:d1', homeX: 7, state: 'chase', health: 21 }), lynx = host.add('lynx', 270, 100, { state: 'chase' }), hunter = host.add('hunter', 280, 100, { isTribeHunter: true });
  const sameDen = guest.add('fox', 20, 20, { denKey: 'map_a:d1' }), otherDen = guest.add('hare', 30, 30, { denKey: 'map_a:d2' });
  await run(all); const foxHere = guest.copies().find(c => c.creatureKey === 'fox'), deadBefore = guest.dead.length;
  assert.equal(otherDen.areaId !== 'map_a', true);
  boar.health = 12; await run(all); host.area = 'map_b'; await run(all);
  assert.equal(guest.w.CoopCreatures.isFollowing(), false); assert.equal(guest.copies().length, 0);
  assert.ok(guest.hostiles.has(foxHere)); assert.equal(foxHere.health, 21); assert.equal(foxHere.state, 'chase'); assert.equal(foxHere.targetPlayer, guest.me);
  assert.equal(foxHere.denKey, 'map_a:d1'); assert.equal(foxHere.homeX, 7); assert.equal(foxHere.surfaceYOverride, undefined);
  assert.equal(guest.hostiles.has(sameDen), false, 'not the same pack twice'); assert.equal(otherDen.areaId, 'map_a');
  assert.ok(guest.hostiles.has(own)); assert.equal(own.health, 12); assert.equal(own.areaId, 'map_a');
  assert.ok(![...guest.hostiles].some(c => c.creatureKey === 'hunter'), 'camps drive their own hunters');
  // Killed while the host is away: the host's sleeping one goes too, without a second corpse or loot.
  foxHere.health = 0; foxHere._deathTransitionStarted = true; guest.hostiles.delete(foxHere);
  const lynxHere = [...guest.hostiles].find(c => c.creatureKey === 'lynx'); lynxHere.health = 9; await run(all);
  assert.equal(host.hostiles.has(fox), false); assert.ok(!host.dead.includes(fox)); assert.equal(guest.dead.length, deadBefore);
  host.area = 'map_a'; await run(all, 150);
  assert.equal(host.w.CoopCreatures.isFollowing(), false); assert.ok(host.hostiles.has(lynx)); assert.equal(lynx.health, 9); assert.equal(lynx.areaId, 'map_a'); assert.equal(host.copies().filter(c => !c.isCompanion).length, 0);
  assert.equal([...host.hostiles].filter(c => c.creatureKey === 'lynx').length, 1);
  for (const c of [lynx, hunter, ...[...host.hostiles].filter(c => c.creatureKey === 'hare')]) host.hostiles.delete(c);
  host.area = 'map_b'; await run(all);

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
  for (const t of all) t.area = 'map_a'; await run(all, 120); assert.ok(own.coopCopy);
  guest.w.CoopSession.stop(); assert.equal(own.coopCopy, null);
  assert.equal(own.areaId, 'map_a'); assert.equal(guest.copies().length, 0);
  console.log('coop creatures: ok');
})().catch(error => { console.error(error); process.exit(1); });
