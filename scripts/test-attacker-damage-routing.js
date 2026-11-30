#!/usr/bin/env node
'use strict';
// Co-op damage routing for enemy attacks that pick a player target themselves: the hit must land on the player the
// attack actually targeted (a guest takes it through DamageAuthority -> the remote-player handler), never on the local
// player's `damagePlayer`, and a player standing in another area is not struck by coordinate coincidence.
// Executes the shipped attack modules with the real ActorRegistry + DamageAuthority wired the way game.js wires them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p, 'utf8');
const tuning = JSON.parse(read('docs/config/combat/attack-values.json')).creatureAttacks;

// One fixture per scenario: a local player, a guest registered in the actor registry, and spies for each damage route.
function world(files, { guestArea = 'outside' } = {}) {
  const hits = { local: [], remote: [], creature: [] };
  const local = { x: 5000, y: 0, health: 100, areaId: 'outside', name: 'local' };
  const guest = { x: 150, y: 0, health: 100, areaId: guestArea, name: 'guest' };
  const damagePlayer = (amount, fromX, fromY, kb, opts) => { hits.local.push({ amount, opts }); return { applied: true }; }; // game.js passes the same function as deps.damagePlayer and damageLocalPlayer
  const damageCreature = (target, amount, fromX, fromY, kb, opts) => { hits.creature.push({ target, amount, opts }); };
  const ctx = {
    console, Math, Number, Object, Array, JSON, Promise, performance, setTimeout, document: { getElementById() { return null; } }, addEventListener() {},
    Audio: class { constructor() { this.preload = ''; } play() { return Promise.resolve(); } pause() {} cloneNode() { return new ctx.Audio(); } addEventListener() {} }, // Impact SFX only; sound is not under test.
    GameRandom: { random: () => 0.9 },
    ResourceSystem: { spendStamina() {}, AFFLICTIONS: {}, addAffliction() { return 0; }, afflictionBonusesForTag: () => ({}) },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['actor-registry', 'damage-authority']) vm.runInContext(read(`docs/js/${f}.js`), ctx);
  const reg = ctx.ActorRegistry;
  reg.setLocalAreaResolver(() => 'outside');
  reg.registerPlayer(local, { playerId: 'local', local: true });
  reg.registerPlayer(guest, { playerId: 'guest' });
  ctx.DamageAuthority.init({ damageLocalPlayer: damagePlayer, damageCreature, getLocalPlayer: () => local });
  ctx.DamageAuthority.setRemotePlayerHandler((target, amount, fx, fy, kb, opts) => { hits.remote.push({ target, amount, opts }); return { applied: true }; });
  ctx.Combat = { init() {}, deps: {
    TILE: 100, player: local, players: reg.getPlayers(), hostileObjects: [], companionObjects: [],
    canOccupyAt: () => true, damagePlayer, damageCreature, playCreatureClawHit() {},
    inCone: (x, y, angle, tx, ty, range, halfCone) => Math.hypot(tx - x, ty - y) <= range && Math.abs(Math.atan2(ty - y, tx - x) - angle) <= halfCone,
  } };
  for (const f of files) vm.runInContext(read(f), ctx);
  return { ctx, hits, local, guest, reg };
}
const creature = (key, area = 'outside') => ({
  creatureKey: key, x: 0, y: 0, areaId: area, facing: 0, health: 100, maxStamina: 100, stamina: 100, maxFooting: 100, footing: 100,
  avatarRef: { group: { visible: true, rotation: { z: 0 } }, frontPlane: { rotation: { x: 0 }, scale: { x: 1 } }, backPlane: { rotation: { x: 0 }, scale: { x: 1 } } },
  groundShadow: { visible: true }, _ringHud: { visible: true },
  def: { chaseSpeed: 205, modelWidth: 2.2, attackDamage: 14, maxStamina: 100, attackRangePx: 120 },
});

// ── Grehlr burrow bite ────────────────────────────────────────────────────────────────────────────────────────
function burrowBite(w, target) {
  w.ctx.HobunjiGrehlrBurrow.applyConfig(tuning.grehlrBurrow);
  const attacks = w.ctx.Combat.animalAttacks;
  const c = creature('grehlr');
  assert(attacks.start(c, 'pounce', { target }));
  assert.equal(c._animalAttack.id, 'grehlrBurrow');
  attacks.update(c, tuning.grehlrBurrow.DIVE_S);
  attacks.update(c, tuning.grehlrBurrow.BURROW_MAX_S);
  assert.equal(c._animalAttack.state.stage, 'telegraph');
  attacks.update(c, tuning.grehlrBurrow.TELEGRAPH_S); // the warning circle resolves here
  return c;
}
const grehlrFiles = ['docs/js/combat/combat-animal-attacks.js', 'docs/js/combat/combat-grehlr-burrow.js'];
{
  const w = world(grehlrFiles);
  w.guest.x = 200; // inside the telegraph circle when it locks
  burrowBite(w, w.guest);
  assert.equal(w.hits.remote.length, 1, 'the guest the burrow chose takes the bite through the remote-player route');
  assert.equal(w.hits.local.length, 0, "the local player's damagePlayer is never used for a bite on someone else");
  assert.equal(w.hits.remote[0]?.target, w.guest);
  assert.equal(w.hits.remote[0]?.opts?.tag, 'sharp');
}
{
  const w = world(grehlrFiles);
  w.local.x = 200;
  burrowBite(w, w.local);
  assert.equal(w.hits.local.length, 1, 'single player / local target: unchanged, the bite goes through damagePlayer');
  assert.equal(w.hits.remote.length, 0);
}
{
  const w = world(grehlrFiles, { guestArea: 'cave' }); // same coordinates, different map
  w.guest.x = 200;
  burrowBite(w, w.guest);
  assert.equal(w.hits.remote.length + w.hits.local.length, 0, 'a guest who is in another area is not bitten by coordinate coincidence');
}


// ── Drenkirra caustic pellet ──────────────────────────────────────────────────────────────────────────────────
const pelletFiles = ['docs/js/combat/combat-animal-attacks.js', 'docs/js/combat/combat-drenkirra-pellet.js'];
function shoot(w, target) {
  w.ctx.HobunjiDrenkirraPellet.applyConfig(tuning.causticPellet);
  const attacks = w.ctx.Combat.animalAttacks;
  const c = creature('drenkirra');
  assert(attacks.start(c, 'causticPellet', { target }));
  for (let i = 0; i < 400 && c._animalAttack; i++) attacks.update(c, 0.016);
  return c;
}
{
  const w = world(pelletFiles);
  w.guest.x = 300; // the guest is the target, straight ahead
  shoot(w, w.guest);
  assert.equal(w.hits.remote.length, 1, 'the guest the pellet hit takes it through the remote-player route');
  assert.equal(w.hits.local.length, 0, "the local player's damagePlayer is not used for a pellet that struck someone else");
  assert.equal(w.hits.remote[0]?.target, w.guest);
  assert.equal(w.hits.remote[0]?.opts?.tag, 'corrosive');
}
{
  const w = world(pelletFiles);
  w.local.x = 300;
  w.guest.y = 900; // off the line of fire (a friend standing in the way would rightly take the pellet instead)
  shoot(w, w.local);
  assert.equal(w.hits.local.length, 1, 'local target: unchanged');
  assert.equal(w.hits.remote.length, 0);
}
{ // The converse of the next case: a guest in the SAME area standing in the line of fire does take a pellet meant for someone else.
  const w = world(pelletFiles);
  w.local.x = 300; // guest stays at x=150, between the shooter and the local player
  shoot(w, w.local);
  assert.equal(w.hits.remote.length, 1, 'a friend in the way takes the pellet');
  assert.equal(w.hits.local.length, 0, 'and the local player is not charged for it');
}
{
  const w = world(pelletFiles, { guestArea: 'cave' }); // a guest on another map happens to stand on this map's line of fire
  w.guest.x = 150;
  w.local.x = 300;
  shoot(w, w.local);
  assert.equal(w.hits.remote.length, 0, 'a pellet does not strike a guest who is in another area');
  assert.equal(w.hits.local.length, 1, 'it flies on and hits the player it was aimed at');
}

// ── Pounce / leap / guard-charge (combat-animal-attacks.js): already routed through DamageAuthority, and its cone lunge
// already skips a target whose areaId differs. Pinned here so neither property regresses. ──────────────────────────
function pounce(w, target) {
  const c = creature('wolf');
  c.def = { chaseSpeed: 205, modelWidth: 1.4, attackDamage: 10, attackRangePx: 140, attackHalfConeRad: 0.7, attackTag: 'sharp', maxStamina: 100 };
  assert(w.ctx.Combat.animalAttacks.start(c, 'pounce', { target }));
  for (let i = 0; i < 300 && c._animalAttack; i++) w.ctx.Combat.animalAttacks.update(c, 0.02);
  return c;
}
{
  const w = world(['docs/js/combat/combat-animal-attacks.js']);
  w.guest.x = 100; w.local.x = 300; // a friend in the same area, in the cone, nearer than the local player
  pounce(w, w.local);
  assert.equal(w.hits.remote.length + w.hits.local.length, 1, 'a pounce lands exactly one player hit');
  assert.equal(w.hits.remote.length, 1, 'the first player the cone catches is hurt: the guest in the way');
  assert.equal(w.hits.local.length, 0);
}
{
  const w = world(['docs/js/combat/combat-animal-attacks.js'], { guestArea: 'cave' });
  w.guest.x = 100; w.local.x = 300; // the guest is on another map but their x/y sit in this map's pounce cone
  pounce(w, w.local);
  assert.equal(w.hits.remote.length, 0, 'a pounce does not catch a guest who is in another area');
}

// ── Tzatzul peck ──────────────────────────────────────────────────────────────────────────────────────────────
function peckWorld(opts) {
  const w = world([], opts);
  const registered = {};
  w.ctx.Combat.animalAttacks = { register(id, attack) { registered[id] = attack; } };
  vm.runInContext(read('docs/js/tzatzul-registration.js'), w.ctx);
  assert(registered.tzatzulPeck, 'the peck registers itself');
  return { ...w, peck: registered.tzatzulPeck };
}
function doPeck(w, target) {
  const c = creature('tzatzul-hatchling');
  const state = {};
  w.peck.start(c, state, { target });
  for (let i = 0; i < 2; i++) w.peck.update(c, state, 0.2, w.ctx.Combat.deps); // the peck clamps dt to 0.2 s; 0.4 s is past the 0.24 s wind-up, so the single strike lands
  return state;
}
{
  const w = peckWorld();
  w.guest.x = 60;
  doPeck(w, w.guest);
  assert.equal(w.hits.remote.length, 1, 'a peck on a guest is a player hit through the remote-player route');
  assert.equal(w.hits.creature.length, 0, 'a guest is never damaged as if it were a creature');
  assert.equal(w.hits.local.length, 0);
}
{
  const w = peckWorld();
  w.local.x = 60;
  doPeck(w, w.local);
  assert.equal(w.hits.local.length, 1, 'local target: unchanged');
  assert.equal(w.hits.remote.length + w.hits.creature.length, 0);
}
{
  const w = peckWorld({ guestArea: 'cave' });
  w.guest.x = 60; // within reach by x/y, but on another map
  doPeck(w, w.guest);
  assert.equal(w.hits.remote.length + w.hits.creature.length + w.hits.local.length, 0, 'a guest on another map is out of the peck\'s reach');
}
{
  const w = peckWorld();
  const prey = { x: 60, y: 0, health: 10, areaId: 'outside', def: {} };
  doPeck(w, prey);
  assert.equal(w.hits.creature.length, 1, 'a creature target still goes through damageCreature');
  assert.equal(w.hits.creature[0]?.target, prey);
  assert.equal(w.hits.local.length + w.hits.remote.length, 0);
}

console.log('test-attacker-damage-routing: ok');
