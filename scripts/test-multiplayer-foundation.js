#!/usr/bin/env node
'use strict';
// Executes the single-player multiplayer foundations: ActorRegistry (stable
// ids, player list, area-aware targeting), DamageAuthority (target-aware
// routing) and SimClock. See MULTIPLAYER.md.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

let nowMs = 1000;
const ctx = { window: {}, performance: { now: () => nowMs }, console };
vm.createContext(ctx);
for (const f of ['docs/js/sim-clock.js', 'docs/js/actor-registry.js', 'docs/js/damage-authority.js']) vm.runInContext(read(f), ctx);
const { SimClock, ActorRegistry: reg, DamageAuthority: dmg } = ctx.window;

// --- SimClock: identical to performance.now() until a session sets an offset.
assert.equal(SimClock.now(), 1000);
SimClock.setOffsetMs(250);
assert.equal(SimClock.now(), 1250, 'guest offset shifts gameplay time');
SimClock.setOffsetMs(NaN);
assert.equal(SimClock.now(), 1000, 'bad offset falls back to 0');

// --- ActorRegistry: one local player, live shared array, stable ids.
const local = { x: 0, y: 0, health: 100, areaId: 'farm' };
const players = reg.getPlayers();
reg.setLocalAreaResolver(() => 'town'); // game.js `currentArea`, not local.areaId
reg.registerPlayer(local, { local: true });
assert.equal(reg.getPlayers(), players, 'array identity is stable (modules hold it by reference)');
assert.equal(reg.getLocalPlayer(), local);
assert.equal(reg.areaOf(local), 'town', 'local avatar area comes from the game, not a stale areaId');
const localId = reg.idOf(local);
assert.ok(localId.startsWith('player:'));
assert.equal(reg.assignId(local, 'hostile'), localId, 'ids never change once assigned');
assert.equal(reg.getById(localId), local);
assert.deepEqual(Object.keys(local).sort(), ['areaId', 'health', 'x', 'y'], 'ids are not written onto entities (saves stay clean)');

// Second player in another area.
const guest = { x: 100, y: 0, health: 50, areaId: 'cave' };
reg.registerPlayer(guest, { playerId: 'guest-1' });
assert.equal(reg.idOf(guest), 'guest-1');
assert.equal(reg.isLocalPlayer(guest), false);
assert.equal(reg.getLocalPlayer(), local, 'registering a remote player does not steal local');
assert.equal(reg.playerCount(), 2);
assert.equal(reg.nearestPlayer(90, 0), guest, 'unfiltered nearest');
assert.equal(reg.nearestPlayer(90, 0, { areaId: 'town' }), local, 'area filter prefers same-area player');
assert.equal(reg.nearestPlayer(90, 0, { areaId: 'cave' }), guest);
assert.equal(reg.nearestPlayer(90, 0, { areaId: 'mine', strict: true }), null, 'strict: nobody in that area');
assert.equal(reg.nearestPlayer(90, 0, { areaId: 'mine' }), guest, 'non-strict falls back to nearest anywhere');
guest.health = 0;
assert.equal(reg.nearestPlayer(90, 0, { aliveOnly: true }), local);
guest.health = 50;
assert.deepEqual(Array.from(reg.playersInArea('cave')), [guest]);

// Occupied areas: every zone with a player in it must be kept alive by the host.
{
  const occ = Array.from(reg.occupiedAreas()).sort();
  assert.deepEqual(occ, ['cave', 'town'], 'local avatar (town, via the game) + guest (cave)');
  guest.areaId = 'town';
  assert.deepEqual(Array.from(reg.occupiedAreas()), ['town'], 'two players in one area occupy it once');
  guest.areaId = 'cave';
  const nowhere = { x: 0, y: 0, health: 1 };
  reg.registerPlayer(nowhere, { playerId: 'ghost' });
  assert.equal(reg.occupiedAreas().has(undefined) || reg.occupiedAreas().has(null), false, 'a player with no known area occupies nothing');
  reg.unregisterPlayer(nowhere);
}

// isElsewhere: attacks skip a registered player known to be on another map; everything uncertain counts as "here".
{
  assert.equal(reg.isElsewhere(guest, 'town'), true, 'a guest in the cave is elsewhere from a town attacker');
  assert.equal(reg.isElsewhere(guest, 'cave'), false, 'and not from a cave attacker');
  assert.equal(reg.isElsewhere(local, 'town'), false, 'the local avatar resolves to the live area: single player never trips it');
  assert.equal(reg.isElsewhere(local, 'cave'), true, 'while a creature in another zone is not near the local avatar');
  assert.equal(reg.isElsewhere(guest, null), false, 'no attacker area: stay conservative');
  assert.equal(reg.isElsewhere({ x: 0, y: 0, areaId: 'mine' }, 'town'), false, 'an unregistered entity (creature, NPC) is never "elsewhere"');
  assert.equal(reg.isElsewhere(null, 'town'), false);
  const unknownArea = { x: 0, y: 0, health: 1 };
  reg.registerPlayer(unknownArea, { playerId: 'unknown-area' });
  assert.equal(reg.isElsewhere(unknownArea, 'town'), false, 'a player with no known area is treated as here');
  reg.unregisterPlayer(unknownArea);
}

// Ownership: companion master / projectile owner resolve to a player.
assert.equal(reg.ownerPlayerOf({ master: guest }), guest);
assert.equal(reg.ownerPlayerOf({ owner: local }), local);
assert.equal(reg.ownerPlayerOf({ master: { x: 0 } }), null, 'NPC-owned companion has no owning player');

// Cap.
for (let i = 0; i < 6; i++) reg.registerPlayer({ x: 0, y: 0, health: 1 });
assert.equal(reg.playerCount(), reg.MAX_PLAYERS, 'four-player cap');
for (const p of Array.from(reg.getPlayers())) if (p !== local && p !== guest) reg.unregisterPlayer(p);
assert.equal(reg.playerCount(), 2);

// --- DamageAuthority: routes by the actual victim.
const calls = [];
dmg.init({
  damageLocalPlayer: (...a) => { calls.push(['local', ...a]); return 'L'; },
  damageCreature: (...a) => { calls.push(['creature', ...a]); return 'C'; },
});
const wolf = { x: 5, y: 5, health: 10 };
reg.assignId(wolf, 'hostile');
const opts = { attacker: wolf, tag: 'sharp' };

assert.equal(dmg.hit(local, 7, 1, 2, 30, opts), 'L');
assert.deepEqual(calls.pop(), ['local', 7, 1, 2, 30, opts]);

{ // game.js late-binds the local route to the live Combat.deps.damagePlayer: wrappers (dodge feedback, trinket knockback,
  // back-burden) are installed on that dep AFTER init, so every hit on the local avatar must call the route fresh.
  let live = () => 'bare';
  const holder = { fn: (...x) => live(...x) };
  dmg.init({ damageLocalPlayer: (...x) => holder.fn(...x) });
  assert.equal(dmg.hit(local, 1, 0, 0, 0, opts), 'bare');
  const bare = live;
  live = (...x) => 'wrapped:' + bare(...x); // a wrapper installed later
  assert.equal(dmg.hit(local, 1, 0, 0, 0, opts), 'wrapped:bare', 'a hit on the local player reaches a wrapper installed after init');
  dmg.init({ damageLocalPlayer: (...a) => { calls.push(['local', ...a]); return 'L'; } }); // restore the spy for the checks below
}
assert.equal(dmg.hit(guest, 9, 1, 2, 30, opts), undefined, 'no remote handler: unhandled');
assert.equal(calls.length, 0, 'a hit on a remote player must never damage the local player');
assert.equal(dmg.getRecent().pop().outcome, 'unhandled');

const forwarded = [];
dmg.setRemotePlayerHandler((target, amount) => { forwarded.push([reg.idOf(target), amount]); return 'R'; });
assert.equal(dmg.hit(guest, 9, 1, 2, 30, opts), 'R');
assert.deepEqual(forwarded, [['guest-1', 9]]);
assert.equal(calls.length, 0);

const companion = { x: 1, y: 1, health: 5 };
assert.equal(dmg.hit(companion, 3, 0, 0, 0, {}), 'C');
assert.equal(calls.pop()[0], 'creature');

// Event stream carries stable ids for a future host broadcast.
const seen = [];
dmg.onHit(ev => seen.push(ev));
dmg.hit(local, 4, 0, 0, 0, opts);
assert.equal(seen[0].attackerId, reg.idOf(wolf));
assert.equal(seen[0].targetId, localId);
assert.equal(seen[0].amount, 4);
assert.equal(dmg.hit(null, 1, 0, 0, 0, {}), undefined);

// A Fey phase is orthogonal to map residency, with no fallback across an instance.
guest.areaId = 'town';
const fey = 'fey:test:town:1';
const beforeVersion = reg.instanceVersion();
assert.equal(reg.setInstance(local, fey), true);
assert.equal(reg.instanceVersion(), beforeVersion + 1);
assert.equal(reg.setInstance(local, fey), true);
assert.equal(reg.instanceVersion(), beforeVersion + 1, 'idempotent updates do not churn view sync');
assert.equal(reg.setInstance(local, ''), false);
assert.equal(reg.instanceOf(local), fey);
assert.equal(reg.instanceOf(guest), reg.WORLD_INSTANCE);
assert.equal(reg.areaOf(local), 'town');
assert.deepEqual(Array.from(reg.occupiedAreas()), ['town']);
assert.deepEqual(Array.from(reg.playersInArea('town')), [local, guest]);
assert.deepEqual(Array.from(reg.playersInArea('town', { instanceId: reg.WORLD_INSTANCE })), [guest]);
assert.deepEqual(Array.from(reg.playersInArea('town', { instanceId: fey })), [local]);
assert.equal(reg.nearestPlayer(0, 0, { areaId: 'town', instanceId: reg.WORLD_INSTANCE }), guest);
assert.equal(reg.nearestPlayer(0, 0, { areaId: 'town', instanceId: 'fey:missing' }), null);
assert.equal(reg.isElsewhere(local, 'town', reg.WORLD_INSTANCE), true);
assert.equal(reg.isElsewhere(guest, 'town', reg.WORLD_INSTANCE), false);
assert.equal(reg.sameInstance(local, wolf), false);
// The actual companion/mount spawn shape inherits only its registered master's phase.
// No respawn, relocation, inventory change, or separate follower membership write.
const activeFollowers = ['companion', 'shoulderPet', 'mount'].map(stableRole => ({
  isCompanion: true, stableRole, master: local, health: 100, x: 10, y: 20,
}));
const guestPet = { isCompanion: true, stableRole: 'companion', master: guest };
const npcPet = { isCompanion: true, stableRole: 'companion', master: { health: 100 } };
const projectile = { owner: local };
const livestock = { master: local, stableRole: 'companion' };
for (const follower of activeFollowers) {
  assert.equal(reg.instanceOf(follower), fey);
  assert.equal(reg.sameInstance(follower, local), true);
  assert.equal(reg.setInstance(follower, reg.WORLD_INSTANCE), false);
  assert.equal(reg.setInstance(follower, fey), true);
  assert.equal(follower.x, 10);
  assert.equal(follower.y, 20);
}
activeFollowers[0].health = 0; // Downed companions retain their owner's membership.
assert.equal(reg.instanceOf(activeFollowers[0]), fey);
assert.equal(reg.instanceOf(guestPet), reg.WORLD_INSTANCE);
assert.equal(reg.instanceOf(npcPet), reg.WORLD_INSTANCE);
assert.equal(reg.instanceOf(projectile), reg.WORLD_INSTANCE);
assert.equal(reg.instanceOf(livestock), reg.WORLD_INSTANCE);
reg.setInstance(projectile, fey); // Projectiles can explicitly capture their launch phase.
reg.setInstance(guest, 'fey:other');
assert.equal(reg.instanceOf(guestPet), 'fey:other');
assert.equal(reg.sameInstance(guestPet, local), false);
reg.setInstance(guest);
const beforeHits = calls.length, beforeEvents = seen.length;
assert.equal(dmg.hit(local, 10, 0, 0, 0, opts), false, 'ordinary wolf cannot hit phased player');
assert.equal(dmg.hit(wolf, 10, 0, 0, 0, { attacker: local }), false, 'phased player cannot hit ordinary wolf');
assert.equal(calls.length, beforeHits);
assert.equal(seen.length, beforeEvents, 'rejected hits do not publish a confirmed hit');
reg.setInstance(wolf, fey);
assert.equal(dmg.hit(local, 10, 0, 0, 0, opts), 'L', 'same-instance damage still works');
assert.equal(dmg.getRecent().pop().instanceId, fey);
reg.setInstance(local);
assert.equal(reg.instanceOf(local), reg.WORLD_INSTANCE);
assert.equal(reg.areaOf(local), 'town');
for (const follower of activeFollowers) assert.equal(reg.instanceOf(follower), reg.WORLD_INSTANCE, 'followers return with the player');
assert.equal(reg.instanceOf(projectile), fey, 'in-flight projectile stays in its explicit launch instance');
reg.setInstance(guest, fey);
reg.unregisterPlayer(guest);
reg.registerPlayer(guest, { playerId: 'guest-1' });
assert.equal(reg.instanceOf(guest), reg.WORLD_INSTANCE, 'session membership is cleared on disconnect');
assert.equal(reg.instanceOf(guestPet), reg.WORLD_INSTANCE, 'disconnected player cannot leave a follower stranded in the Fey instance');

// Shared-terrain occurrence lifecycle and whole-frame character visibility.
vm.runInContext(read('docs/js/fey-phenomenon-instances.js'), ctx);
vm.runInContext(read('docs/js/combat/enemy-pet-targeting.js'), ctx);
const phases = ctx.window.FeyPhenomenonInstances;
const phaseScene = {}, otherScene = {};
const ordinaryRoot = { parent: phaseScene, visible: true };
const feyRoot = { parent: phaseScene, visible: true };
const guestRoot = { parent: phaseScene, visible: true };
const hiddenRoot = { parent: phaseScene, visible: false };
const elsewhereRoot = { parent: otherScene, visible: true };
const rewardRoot = { parent: phaseScene, visible: true };
const remoteWalker = {}; // Provider emits the visual walker, not the authoritative player.
const monster = { x: 0, y: 0, health: 100, areaId: 'town' };
const wolf2 = { x: 1, y: 0, health: 100, areaId: 'town' };
let enumerations = 0;
ctx.window.RemotePlayerAvatar = { playerForWalker: walker => walker === remoteWalker ? guest : null };
ctx.window.CharacterVisuals = { forEachCharacter(area, visit) {
  enumerations++;
  visit('npc', ordinaryRoot, wolf2);
  visit('npc', hiddenRoot, wolf2);
  visit('npc', elsewhereRoot, wolf2);
  visit('creature', feyRoot, monster);
  visit('npc', guestRoot, remoteWalker);
}};
assert.equal(phases.suspendForRender({ scene: phaseScene, area: 'town' }), null);
assert.equal(enumerations, 0, 'ordinary rendering does not scan the actor roster');
const occurrence = phases.open('rootledoot', 'town');
const another = phases.open('rootledoot', 'town');
assert.notEqual(occurrence.id, another.id);
assert.equal(phases.join(occurrence, local), true);
assert.equal(phases.join(another, local), false, 'one player cannot enter two occurrences simultaneously');
assert.equal(phases.adopt(occurrence, monster), true);
assert.equal(phases.trackRoot(occurrence, rewardRoot), true);
assert.deepEqual(Array.from(phases.participants(occurrence)), [local]);
let phaseRestore = phases.suspendForRender({ scene: phaseScene, area: 'town' });
assert.equal(ordinaryRoot.visible, false);
assert.equal(guestRoot.visible, false);
assert.equal(feyRoot.visible, true);
assert.equal(rewardRoot.visible, true);
assert.equal(elsewhereRoot.visible, true);
phaseRestore();
assert.equal(ordinaryRoot.visible, true, 'simulation sees original visibility again');
assert.equal(hiddenRoot.visible, false, 'originally hidden actors stay hidden');
assert.equal(guestRoot.visible, true);
assert.equal(ctx.window.EnemyPetTargeting.chooseAggroTarget(wolf2, [local, guest], [], 'town', 500, () => true), guest);
assert.equal(ctx.window.EnemyPetTargeting.chooseAggroTarget(monster, [local, guest], [], 'town', 500, () => true), local);
assert.equal(phases.join(occurrence, guest), true);
phaseRestore = phases.suspendForRender({ scene: phaseScene, area: 'town' });
assert.equal(guestRoot.visible, true, 'same-phase remote walker is visible');
phaseRestore();
assert.equal(phases.leave(occurrence, local), true);
phaseRestore = phases.suspendForRender({ scene: phaseScene, area: 'town' });
assert.equal(feyRoot.visible, false);
assert.equal(rewardRoot.visible, false);
assert.equal(guestRoot.visible, false);
assert.equal(ordinaryRoot.visible, true);
phaseRestore();
guest.areaId = 'cave';
phases.pruneDeparted(occurrence);
assert.equal(reg.instanceOf(guest), reg.WORLD_INSTANCE);
assert.equal(phases.close(occurrence, 'test reset'), true);
assert.equal(phases.close(another), true);
assert.equal(phases.join(occurrence, local), false, 'stale async occurrence cannot reactivate');
assert.equal(phases.isExperimentalEnabled(), false, 'production behavior remains disabled pending full isolation');
assert.equal(phases.suspendForRender({ scene: phaseScene, area: 'town' }), null);
// Accompanying family walkers use the registered owner, not an independent NPC phase.
const toddlerWalker = { rec: { id: 'toddler-test' } };
ctx.window.RomanceFamily = { feyFollowingPlayer: actor => actor === toddlerWalker ? local : null };
reg.setInstance(local, 'fey:family');
assert.equal(reg.instanceOf(toddlerWalker), 'fey:family');
assert.equal(reg.instanceOf({ rec: { id: 'unrelated' } }), reg.WORLD_INSTANCE);
reg.setInstance(local);
assert.equal(reg.instanceOf(toddlerWalker), reg.WORLD_INSTANCE);
// Launch membership overrides a moving shooter's current phase, but never a different victim phase.
assert.equal(reg.canHitInstance(local,{attacker:local,sourceInstanceId:fey}),false);
assert.equal(reg.canHitInstance(wolf,{attacker:local,sourceInstanceId:fey}),true);
assert.equal(dmg.hit(wolf,1,0,0,0,{attacker:local,sourceInstanceId:fey}),'C');
assert.equal(dmg.hit(local,1,0,0,0,{attacker:wolf,sourceInstanceId:fey}),false);
vm.runInContext(read('docs/js/companion-combat-response.js'),ctx);
const response=ctx.window.CompanionCombatResponse;
const pet2={isCompanion:true,stableRole:'companion',master:local,health:100,x:0,y:0,areaId:'town'};
const transition=phases.open('transition','town');
phases.visualState(0,'town');
assert.equal(phases.join(transition,local),true);
assert.equal(phases.adopt(transition,monster),true);
assert.equal(response.chooseTarget(pet2,local,[wolf2,monster],'town',500),monster);
for(let t=100;t<=500;t+=100)phases.visualState(t,'town');
assert.equal(phases.visualState(500,'town').strength,1,'entry easing completes');
assert.equal(phases.leave(transition,local),true);
assert.equal(response.shouldReevaluate(pet2,local,'town',500),true,'phase switch invalidates cached companion selection');
assert.equal(response.chooseTarget(pet2,local,[monster,wolf2],'town',500),wolf2);
for(let t=600;t<=1000;t+=100)phases.visualState(t,'town');
assert.equal(phases.visualState(1000,'town').strength,0,'exit easing restores sharp world');
phases.close(transition);
console.log('multiplayer foundation tests passed');
