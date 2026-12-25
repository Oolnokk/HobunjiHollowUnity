#!/usr/bin/env node
'use strict';

// Downed companion + player Second Wind + companion resilience perks.
// Executes the real modules in a VM against small stubs (no game.js).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let nowMs = 1000;
const toasts = [];
const context = {
  console,
  performance: { now: () => nowMs },
  Date,
  dispatchEvent() {}, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
};
context.window = context;
context.globalThis = context;
vm.createContext(context);
const load = file => vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });

load('docs/config/config.js');
const makeElement = () => ({ style: {}, children: [], textContent: '', appendChild(child) { this.children.push(child); return child; } });
context.document = { addEventListener() {}, getElementById: () => null, querySelector: () => null, createElement: makeElement, body: makeElement() }; // After config.js, which installs browser-only hooks when a document exists.
context.SCRATCHBONES_CONFIG = { game: { combat: { resourceSystem: { pukeChancePerSec: 0 } } } };
load('docs/js/combat/resource-system.js');
const RS = context.ResourceSystem;

const TILE = 64;
const player = { x: 1000, y: 1000, angle: 0, health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100, areaId: 'zone', invulnUntil: 0 };
RS.initEntity(player);
const companionObjects = new Set();
const stableEntry = { id: 'wolf1', kind: 'gar-wolf', name: 'Moro', animalPerks: {} };
context.StableAnimalProgression = {
  trees: { companion: [{ id: 'keenSenses', name: 'Keen Senses', maxRank: 5, desc: '' }] },
  findStableEntry: id => (id === stableEntry.id ? stableEntry : null),
  activeEntryForRole: () => stableEntry,
  perkRank: (entry, id) => entry?.animalPerks?.[id] || 0,
};
context.Combat = { deps: { player, companionObjects }, cancelAllStaged() {}, telegraph: { cancel() {} }, animalAttacks: { cancel() {} } };
let respawns = [];
let meshUpdates = 0;

load('docs/js/combat/companion-offense.js');
load('docs/js/stable-companion-resilience.js');
load('docs/js/companion-downed.js');
load('docs/js/player-downed.js');
const { CompanionResilience: CR, CompanionDowned: CD, PlayerDowned: PD, CompanionOffense: CO } = context;

CD.init({
  player, companionObjects, TILE, showToast: message => toasts.push(message),
  getCurrentArea: () => 'zone',
  updateCreatureMesh: () => { meshUpdates++; },
  updateCreatureAnimFrame: () => {},
  canOccupyAt: () => true,
  getRootTotems: () => [{ x: 18, y: 17 }], // Tile (18,17) is ~2 tiles from the player at tile (15.6,15.6).
});
let ranged = true;
PD.init({
  player, showToast: message => toasts.push(message),
  die: reason => respawns.push(reason),
  forceRangedTool: () => ranged,
});

function makeCompanion(extra = {}) {
  const actor = {
    id: 'comp', isCompanion: true, stableRole: 'companion', stableId: 'wolf1', name: 'Moro', master: player,
    x: 1100, y: 1000, health: 40, maxHealth: 40, stamina: 50, maxStamina: 50, footing: 40, maxFooting: 40, areaId: 'zone',
    scaleY: 1, avatarRef: { group: {} }, ...extra,
  };
  RS.initEntity(actor);
  actor.health = 40;
  companionObjects.add(actor);
  return actor;
}
const setPerks = perks => { stableEntry.animalPerks = { ...perks }; };

// ── Perk definitions ──────────────────────────────────────────────
const treeIds = context.StableAnimalProgression.trees.companion.map(perk => perk.id);
for (const id of ['companionClaws', 'companionStagger', 'companionFester', 'companionHide', 'companionVigor', 'companionPoise', 'companionMending', 'companionRally', 'companionHeel', 'companionRallyAll', 'companionLastStand']) {
  assert(treeIds.includes(id), `${id} is appended to the companion training tree`);
}
assert(treeIds.includes('keenSenses'), 'existing perks stay in the tree');
assert.equal(treeIds.length, new Set(treeIds).size, 'installing twice never duplicates perks');

// ── Revive perks: cooldown and the multiplying hold perks ─────────
setPerks({});
assert.equal(CR.autoReviveMultiplier(stableEntry), 1);
setPerks({ companionRally: 5 });
assert.equal(CR.autoReviveMultiplier(stableEntry), 0.5, 'Quick Rally caps at a 50% shorter auto-revive');
setPerks({ companionHeel: 5 });
assert.equal(CR.reviveHoldMultiplier(stableEntry, true), 0.5, 'Heel to Master halves the owner hold');
assert.equal(CR.reviveHoldMultiplier(stableEntry, false), 1, 'Heel to Master never helps anyone else');
setPerks({ companionRallyAll: 5 });
assert.equal(CR.reviveHoldMultiplier(stableEntry, false), 0.5, 'Rallying Presence halves any reviver');
setPerks({ companionHeel: 5, companionRallyAll: 5 });
assert.equal(CR.reviveHoldMultiplier(stableEntry, true), 0.25, 'both perks multiply for the owner: 75% shorter');
assert.equal(CR.reviveHoldMultiplier(stableEntry, false), 0.5, 'other revivers only get the shared perk');
setPerks({ companionHeel: 99, companionRallyAll: 99 });
assert.equal(CR.reviveHoldMultiplier(stableEntry, true), 0.25, 'over-ranked data cannot exceed the 75% cap');

// ── Offense / defense perks through the shared providers ──────────
setPerks({ companionClaws: 5, companionStagger: 5, companionFester: 5 });
const companion = makeCompanion();
const mods = CO.getModifiers(companion, {});
assert(Math.abs(mods.damage - 1.3) < 1e-9 && Math.abs(mods.footing - 1.5) < 1e-9 && Math.abs(mods.affliction - 1.5) < 1e-9, 'offense perks scale damage/footing/affliction through CompanionOffense');
setPerks({ companionVigor: 5 });
assert.equal(RS.getEffectiveMax(companion, 'health'), 60, 'Hardy Constitution raises max Health through the ResourceSystem provider');
assert.equal(RS.getEffectiveMax({ ...companion, isCompanion: false, master: null }, 'health'), 40, 'non-companions are untouched');
setPerks({ companionHide: 5 });
assert(Math.abs(CR.damageTakenMultiplier(companion) - 0.7) < 1e-9, 'Thick Hide reduces damage taken');
setPerks({ companionHide: 5, companionLastStand: 3, companionClaws: 5 });
assert(Math.abs(CR.damageTakenMultiplier(companion) - 0.7) < 1e-9, 'Guardian Fury does nothing while the owner stands');
assert(Math.abs(CO.getModifiers(companion, {}).damage - 1.3) < 1e-9);

// ── Companion downed: timer and auto-revive ───────────────────────
setPerks({});
companion.health = 0;
assert.equal(CD.tryDown(companion), true, 'a lethal hit downs the player companion');
assert(companion._downed && companion.health === 0 && companion.scaleY < 1, 'downed pose: lying flat at zero Health');
assert.equal(CD.tryDown(companion), true, 'repeated lethal ticks are absorbed');
assert.equal(CD.tryDown({ ...companion, master: { x: 0, y: 0 }, _downed: false }), false, 'a companion owned by someone else still dies normally');
assert.equal(CD.tryDown({ ...companion, banditCompanion: true, _downed: false }), false, 'bandit pets are not downed');
CD.update(30);
assert(companion._downed, 'still down after 30s');
CD.update(29.9);
assert(companion._downed, 'still down just before 60s');
CD.update(0.2);
assert(!companion._downed, 'auto-revives at 60s');
assert.equal(companion.health, 20, 'revives at half Health');
const distToMaster = Math.hypot(companion.x - player.x, companion.y - player.y);
assert(distToMaster < TILE * 2, 'auto-revive reappears at the master\'s side');
assert(companion.invulnUntil > nowMs, 'brief invulnerability after getting up');

// Quick Rally halves the wait.
setPerks({ companionRally: 5 });
companion.health = 0; CD.tryDown(companion);
CD.update(29.9);
assert(companion._downed, 'Quick Rally: still down at 29.9s');
CD.update(0.2);
assert(!companion._downed, 'Quick Rally: up at 30s');

// ── Held revive ───────────────────────────────────────────────────
setPerks({});
Object.assign(companion, { x: player.x + 40, y: player.y, health: 0 });
CD.tryDown(companion);
const aimCol = Math.floor(companion.x / TILE), aimRow = Math.floor(companion.y / TILE);
const button = CD.getHoldButton(aimCol, aimRow);
assert(button && button.action === 'corpse_hold_loot' && /Revive/.test(button.label), 'a nearby downed companion offers the shared hold-interact prompt');
let hold = CD.getHoldTarget(aimCol, aimRow);
assert.equal(hold.getReviveProgress(), 0, 'direct revive displays the rally timer rather than a second hold');
hold.onRevivePulses(1);
assert.equal(CD.debugSnapshot().downed[0].remainingS, 59, 'a base pulse removes one second');
CD.update(1);
assert.equal(CD.debugSnapshot().downed[0].remainingS, 58, 'natural rally continues between holds');
setPerks({ companionHeel: 5, companionRallyAll: 5 });
hold = CD.getHoldTarget(aimCol, aimRow);
hold.onRevivePulses(1);
assert.equal(CD.debugSnapshot().downed[0].remainingS, 54, 'both perks quadruple the rescue pulse');
const before = { x: companion.x, y: companion.y };
hold.onRevivePulses(14);
assert(!companion._downed && companion.health === 20, 'completing the hold revives at half Health');
assert.deepEqual({ x: companion.x, y: companion.y }, before, 'a held revive stands the companion up in place');
assert.equal(CD.getHoldButton(aimCol, aimRow), null, 'no prompt once nobody is down');

Object.assign(companion, { x: player.x + 600, y: player.y + 600, health: 0 }); // Far away: only the totem helps.
setPerks({});
CD.tryDown(companion);
assert.equal(CD.getHoldButton(0, 0), null, 'no prompt with no downed companion or totem in reach');
player.x = 18.5 * TILE; player.y = 18 * TILE; // Beside the totem.
const totemCol = 18, totemRow = 18;
assert(/Call Companion/.test(CD.getHoldButton(totemCol, totemRow)?.label || ''), 'a Root Totem offers recall while a companion is down');
const totemHold = CD.getHoldTarget(totemCol, totemRow);
assert.equal(totemHold.holdSeconds, 3, 'base totem hold is 3s');
totemHold.onAction('obj_loot_corpse');
assert(!companion._downed, 'Root Totem hold revives the companion');
assert(Math.hypot(companion.x - player.x, companion.y - player.y) < TILE * 2, 'and teleports it to the player');
player.x = 1000; player.y = 1000;

// ── Owner respawn / teleport revive (deferred teleport) ───────────
Object.assign(companion, { x: 5000, y: 5000, health: 0 });
CD.tryDown(companion);
assert.equal(CD.reviveAll({ reason: 'player-respawn', teleport: 'deferred' }), 1);
assert(!companion._downed && companion.x === 5000, 'deferred revive waits for the owner to finish moving');
player.x = 300; player.y = 300; // The respawn moves the player.
CD.update(0.016);
assert(Math.hypot(companion.x - player.x, companion.y - player.y) < TILE * 2, 'next frame the companion joins the owner');
player.x = 1000; player.y = 1000;

// Downed state survives an area change respawn.
companion.health = 0; CD.tryDown(companion);
companionObjects.delete(companion);
const respawned = makeCompanion({ id: 'comp2' });
CD.onCompanionSpawned(respawned);
assert(respawned._downed && respawned.health === 0, 'a freshly spawned actor of a downed companion comes back down');
CD.reviveAll({ reason: 'test' });
companionObjects.delete(respawned);
companionObjects.add(companion);

// ── Player Second Wind ────────────────────────────────────────────
assert.equal(PD.isDowned(), false);
assert.equal(PD.allowsAction('tool', 'weapon'), true);
player.health = 0;
assert.equal(PD.tryDown('damage'), true);
assert.equal(PD.isDowned(), true);
assert.equal(player.health, 1, 'Health is pinned above zero while down');
const START_S = PD.CONFIG.initialBleedOutSeconds, FULL_S = PD.CONFIG.bleedOutSeconds;
assert.equal(PD.debugSnapshot().remainingS, START_S);
assert.equal(PD.debugSnapshot().totalS, FULL_S);
assert.equal(PD.isDowned(), true);
assert.equal(PD.allowsAction('tool', 'weapon'), false, 'melee is blocked while down');
assert.equal(PD.allowsAction('tool', 'ranged'), true, 'the ranged weapon still works while down');
assert.equal(PD.allowsAction('item', 'ranged'), false, 'held bag items are blocked while down');
assert.equal(PD.interceptDeath('kanthic-plasm'), true, 'already-down players are not killed by scripted deaths either');

// Companion perk Guardian Fury is live only while down.
setPerks({ companionHide: 5, companionLastStand: 3, companionClaws: 5 });
assert(Math.abs(CR.damageTakenMultiplier(companion) - 0.25) < 1e-9, 'Guardian Fury stacks defense while the owner is down');
assert(CO.getModifiers(companion, {}).damage > 2, 'Guardian Fury stacks damage while the owner is down');
setPerks({});

// A ranged hit focuses the companion; melee hits and companion hits do not.
const enemy = { id: 'bandit', health: 30, def: { hostile: true }, areaId: 'zone' };
PD.noteTeamHit(enemy, { ranged: true });
assert.equal(PD.getFocusTarget(), enemy, 'ranged hit while down sets the companion focus');
const other = { id: 'other', health: 30, def: { hostile: true }, areaId: 'zone' };
PD.noteTeamHit(other, { fromCompanion: companion });
assert.equal(PD.getFocusTarget(), enemy, 'companion hits do not steal the focus');
enemy.health = 0;
assert.equal(PD.getFocusTarget(), null, 'focus clears when the target dies');

// Enemies leave a downed player alone and hits never shorten the timer; participation never expires.
assert.equal(player._downed, true, 'a downed player is flagged as not a target');
assert.equal(PD.noteHitWhileDowned, undefined, 'there is no damage-to-timer path');
assert.equal(context.ResourceSystem && PD.CONFIG.hitPenaltySecondsPerDamage, undefined);
PD.noteKill({ id: 'nobody-hit-this', def: { hostile: true } });
assert.equal(PD.isDowned(), true, 'a kill neither the player nor the companion contributed to does not count');
nowMs += 20000;
assert.equal(PD.isTeamKill(other), true, 'a companion contribution survives the former credit window');
const stolen = { id: 'stolen', health: 30, def: { hostile: true }, areaId: 'zone' };
PD.noteTeamHit(stolen, {});
const lastTeamHit = stolen._teamHitAt;
PD.noteTeamHit(stolen, { friendlyFire: true, factionCombat: true, attacker: { id: 'omgurku-hunter' } });
assert.equal(stolen._teamHitAt, lastTeamHit, 'NPC hits do not alter the AI recency timestamp');
assert.equal(PD.isTeamKill(stolen), true, 'an NPC finishing the enemy off cannot erase participation');
PD.noteKill(stolen);
assert.equal(PD.isDowned(), false, 'shared kill triggers Second Wind');
player.health = 0; PD.tryDown('damage');
const arrowed = { id: 'arrowed', health: 30, def: { hostile: true }, areaId: 'zone' };
PD.noteTeamHit(arrowed, { ranged: true, friendlyFire: true });
assert.equal(PD.isTeamKill(arrowed), false, 'an attacker-less NPC arrow is never the player\'s hit');
const npcPet = { isCompanion: true, master: { id: 'npc' } };
PD.noteTeamHit(arrowed, { attacker: npcPet, fromCompanion: npcPet });
assert.equal(PD.isTeamKill(arrowed), false, 'an NPC-owned companion does not grant credit');
PD.noteTeamHit(arrowed, {}, false);
assert.equal(PD.isTeamKill(arrowed), false, 'a zero-strength hit does not grant participation');
const burned = { id: 'burned', health: 30, def: { hostile: true }, areaId: 'zone' };
PD.noteTeamHit(burned, {});
nowMs += 61000;
PD.noteTeamHit(burned, { friendlyFire: true, attacker: { id: 'bandit' } });
burned._deathByAffliction = true;
assert.equal(PD.isTeamKill(burned), true, 'lingering damage retains credit after other hits and the old DoT timeout');
PD.noteKill(burned);
assert.equal(PD.isDowned(), false, 'mixed-combat DoT death triggers Second Wind');
player.health = 0; PD.tryDown('damage');
const passive = { id: 'deer', def: { hostile: false } };
PD.noteTeamHit(passive, {});
PD.noteKill(passive);
assert.equal(PD.isDowned(), true, 'killing passive wildlife does not count for Second Wind');
assert.equal(PD.isTeamKill({ ...burned }), false, 'a new actor does not inherit participation from a previous life');

// Exercise the real territorial state machine, which keeps hostile=false in fights.
context.addEventListener ||= () => {};
context.WildlifeSpawn = { init() {}, updateHostileSpawning() {} };
load('docs/js/wildlife-territorial.js');
const territorialActors = new Set();
context.WildlifeSpawn.init({ player, TILE, hostileObjects: territorialActors, getCurrentArea: () => 'zone' });
function territorialDrenkirra(id) {
  const actor = { id, creatureKey: 'drenkirra', def: { hostile: false }, health: 30,
    x: player.x + TILE * 3, y: player.y, homeX: player.x + TILE * 3, homeY: player.y, areaId: 'zone' };
  territorialActors.add(actor);
  return actor;
}
const warningDrenkirra = territorialDrenkirra('warning-drenkirra');
context.WildlifeSpawn.updateHostileSpawning(.1);
assert.notEqual(warningDrenkirra._territorialBehavior?.phase, 'warning', 'territorial animals ignore a downed player');
delete player._downed; // The rest of this block exercises the ordinary warning flow.
context.WildlifeSpawn.updateHostileSpawning(.25);
assert.equal(warningDrenkirra._territorialBehavior.phase, 'warning');
PD.noteTeamHit(warningDrenkirra, { attacker: player, ranged: true });
PD.noteKill(warningDrenkirra);
assert.equal(PD.isDowned(), true, 'a warning-only territorial animal is not an enemy yet');
player._downed = true;
territorialActors.delete(warningDrenkirra);

const fightingDrenkirra = territorialDrenkirra('fighting-drenkirra');
assert.equal(context.HobunjiTerritorialWildlife.provoke(fightingDrenkirra, player), true);
assert.equal(fightingDrenkirra.def.hostile, false, 'territorial AI must retain its non-hostile flag');
PD.noteKill(fightingDrenkirra);
assert.equal(PD.isDowned(), true, 'an uncredited territorial enemy cannot grant Second Wind');
PD.noteTeamHit(fightingDrenkirra, { attacker: player, ranged: true });
assert.equal(PD.getFocusTarget(), fightingDrenkirra, 'ranged hits can focus a companion on a territorial enemy');
PD.noteKill(fightingDrenkirra);
assert.equal(PD.isDowned(), false, 'a fighting Drenkirra grants Second Wind');
assert.equal(player.health, 50);
territorialActors.delete(fightingDrenkirra);

player.health = 0; PD.tryDown('damage');
const retreatingDrenkirra = territorialDrenkirra('retreating-drenkirra');
context.HobunjiTerritorialWildlife.provoke(retreatingDrenkirra, player);
PD.noteTeamHit(retreatingDrenkirra, { fromCompanion: companion });
retreatingDrenkirra.state = 'return';
context.WildlifeSpawn.updateHostileSpawning(.25);
assert.equal(retreatingDrenkirra._territorialBehavior.phase, 'disengage');
retreatingDrenkirra._deathByAffliction = true;
PD.noteKill(retreatingDrenkirra);
assert.equal(PD.isDowned(), false, 'a retreating territorial enemy still grants Second Wind from lingering damage');
territorialActors.clear();
player.health = 0; PD.tryDown('damage');

// A companion kill gets the player back up at half Health.
const prey = { id: 'wolfkill', health: 30, def: { hostile: true }, areaId: 'zone' };
PD.noteTeamHit(prey, { fromCompanion: companion });
PD.noteKill(prey);
assert.equal(PD.isDowned(), false, 'a companion kill triggers Second Wind');
assert.equal(player.health, 50, 'Second Wind restores half Health');
assert(player.invulnUntil > nowMs);

// Own ranged kill does too; then bleed-out finally kills.
player.health = 0; PD.tryDown('damage');
const shot = { id: 'shot', health: 30, def: { hostile: true }, areaId: 'zone' };
PD.noteTeamHit(shot, { ranged: true });
PD.noteKill(shot);
assert.equal(PD.isDowned(), false, 'the player\'s own kill triggers Second Wind');

player.health = 0; PD.tryDown('damage');
PD.update(START_S - 0.1);
assert.equal(respawns.length, 0, 'still bleeding just before the timer ends');
PD.update(0.2);
assert.deepEqual(Array.from(respawns), ['bleed-out'], 'the timer running out kills through the normal respawn path');
assert.equal(PD.isDowned(), false);

// A completed rescue pulse adds to the same countdown and does not pause it.
player.health = 0; PD.tryDown('damage');
PD.update(0.5); assert.equal(PD.applyRevivePulses(1), false);
assert.equal(PD.debugSnapshot().remainingS, START_S + 0.5);
PD.update(0.5); assert.equal(PD.debugSnapshot().remainingS, START_S);
for (let i = 0; i < 20 && PD.isDowned(); i++) { PD.update(0.5); PD.applyRevivePulses(1); }
assert.equal(PD.isDowned(), false, 'full timer revives');
assert.equal(player.health, 50);

// Floating-point frame sums must not strand a full bar just short of its end.
player.health = 0; PD.tryDown('damage');
for (let pulse=0; pulse<20 && PD.isDowned(); pulse++) {
  for (let frame=0; frame<30; frame++) PD.update(1/60);
  PD.applyRevivePulses(1);
}
assert.equal(PD.isDowned(), false, 'ordinary-rate assistance revive even with floating-point frame sums');

// Vitals-tick deaths go down; scripted deaths do not.
player.health = 0;
assert.equal(PD.interceptDeath('kanthic-plasm'), false, 'scripted deaths still kill');
assert.equal(PD.interceptDeath('resource-tick'), true, 'bleeding/burning ticks put the player down instead');
PD.reset();
assert.equal(PD.isDowned(), false, 'respawn clears the downed state');

// Without a ranged weapon the player is told only the companion can help.
ranged = false;
toasts.length = 0;
player.health = 0; PD.tryDown('damage');
assert(toasts.some(message => /no ranged weapon/i.test(message)), 'no ranged weapon: the player is warned');
PD.reset();


// Exercise the real ResourceSystem: requested strength alone is not credit.
function creditTarget(extra = {}) {
  const actor = { id: 'resource-credit', health: 30, maxHealth: 30, stamina: 30, maxStamina: 30, footing: 30, maxFooting: 30, def: { hostile: true }, ...extra };
  RS.initEntity(actor);
  return actor;
}
const blocked = creditTarget();
PD.noteTeamHit(blocked, { attacker: player }, false);
context.RomanceFamily = { isProtectedFamilyChild: () => true };
assert.equal(RS.applyDamage(blocked, 10, { attacker: player }), 0);
assert.equal(PD.isTeamKill(blocked), false, 'rejected direct hit is not damage participation');
delete context.RomanceFamily;
RS.applyDamage(blocked, 0, { attacker: player });
assert.equal(PD.isTeamKill(blocked), false, 'zero direct damage grants no credit');
RS.applyDamage(blocked, .1, { attacker: player });
assert.equal(PD.isTeamKill(blocked), true, 'one tenth Health damage is enough');
const shielded = creditTarget();
RS.addAffliction(shielded, 'resoluteHealth', 10);
assert.equal(RS.applyDamage(shielded, 3, { attacker: player }), 0, 'enhanced Health absorbs the whole hit');
assert.equal(PD.isTeamKill(shielded), true, 'consuming enhanced Health is real damage participation');
const pureDot = creditTarget();
RS.addAttackAffliction(pureDot, 'burningHealth', 3, { attacker: player });
assert.equal(PD.isTeamKill(pureDot), true, 'source-tagged damaging affliction works even with no direct attack');
PD.noteTeamHit(pureDot, { attacker: { id: 'omgurku' }, friendlyFire: true });
assert.equal(PD.isTeamKill(pureDot), true);
const ambient = creditTarget();
RS.applyDamage(ambient, 1, { environmental: true });
RS.applyDamage(ambient, 1, { attacker: null });
RS.applyDamage(ambient, 1, { source: 'afflictionTick' });
RS.addAttackAffliction(ambient, 'burningHealth', 3, { attacker: { id: 'npc' } });
assert.equal(PD.isTeamKill(ambient), false, 'anonymous environmental, source-less ticks and NPC buildup cannot claim player credit');
const playerBlast = creditTarget();
RS.applyDamage(playerBlast, 1, { environmental: true, killCreditAttacker: player });
assert.equal(PD.isTeamKill(playerBlast), true, 'explicit environmental attack ownership grants credit without changing damage options');
const debuff = creditTarget();
RS.addAttackAffliction(debuff, 'windedStamina', 3, { attacker: player });
assert.equal(PD.isTeamKill(debuff), false, 'non-damaging status alone is not damage');
RS.initEntity(pureDot);
assert.equal(PD.isTeamKill(pureDot), false, 'fresh resource initialization clears prior lifetime participation');


// Exercise the actual game damage dispatcher, not merely its bookkeeping API.
const gameSource = fs.readFileSync('docs/game.js', 'utf8');
const damageStart = gameSource.indexOf('function damageCreature(');
const damageEnd = gameSource.indexOf('function damagePlayer(', damageStart);
assert(damageStart >= 0 && damageEnd > damageStart, 'real creature damage entry point found');
Object.assign(context, {
  player, TILE, activeTool: 'ranged', heldMode: 'tool',
  banditTryGuard: (_target, amount) => amount,
  hitResourceDamage: (amount, opts) => ({ health: opts?.footOnly ? 0 : amount, footing: opts?.footOnly ? amount : 0 }),
  spawnCreatureHitSpark() {}, transitionCreatureToDeath: c => { PD.noteKill(c); return true; },
  applyKnockback() {},
  applyHitStagger: (c, _isPlayer, _facing, _x, _y, _fromX, _fromY, footing) => RS.spendFooting(c, footing),
});
vm.runInContext(gameSource.slice(damageStart, damageEnd) + '\nthis.creditDamage = damageCreature;', context);
const hit = (target, amount, options) => context.creditDamage(target, amount, player.x, player.y, 0, options);
const guarded = creditTarget({ x: 1000, y: 1000 });
context.RomanceFamily = { isProtectedFamilyChild: () => true };
hit(guarded, 10, { attacker: player, noStagger: true });
assert.equal(PD.isTeamKill(guarded), false, 'the real hit pipeline does not credit a blocked Health transaction');
delete context.RomanceFamily;
hit(guarded, .1, { noStagger: true });
assert.equal(PD.isTeamKill(guarded), true, 'legacy player attack via the real dispatcher credits actual damage');
PD.tryDown('damage');
hit(guarded, 100, { attacker: { id: 'omgurku' }, friendlyFire: true, noStagger: true });
assert.equal(PD.isDowned(), false, 'NPC lethal hit through real dispatcher revives the contributing player');
assert.equal(PD.debugSnapshot().lastKillDecision.participated, true, 'mobile diagnostics expose the credit decision');
const footOnly = creditTarget({ x: 1000, y: 1000 });
hit(footOnly, 1, { attacker: player, footOnly: true });
assert.equal(footOnly.health, 30);
assert.equal(PD.isTeamKill(footOnly), true, 'actual Footing damage counts even without Health loss');
const prone = creditTarget({ x: 1000, y: 1000, prone: true });
hit(prone, 1, { attacker: player, footOnly: true });
assert.equal(PD.isTeamKill(prone), false, 'prone immunity to Footing damage cannot earn credit');
const unownedBlast = creditTarget({ x: 1000, y: 1000 });
hit(unownedBlast, 1, { environmental: true, noStagger: true });
assert.equal(PD.isTeamKill(unownedBlast), false, 'ambient blast through the real dispatcher is not anonymous player damage');

// Run the live Drunken Health damage adapter used in actual gameplay.
const coreSource = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8');
const alcoholStart = coreSource.indexOf('// Alcohol / drunken-affliction integration');
const alcoholEnd = coreSource.indexOf('  RS.spendStamina = function drunkenAwareSpendStamina', alcoholStart);
assert(alcoholStart >= 0 && alcoholEnd > alcoholStart, 'production alcohol damage adapter found');
vm.runInContext(coreSource.slice(alcoholStart, alcoholEnd) + '\n})();', context);
const drunk = creditTarget();
RS.addAffliction(drunk, 'drunkenHealth', 10);
assert.equal(RS.applyDamage(drunk, 5, { attacker: player }), 0);
assert.equal(RS.getAffliction(drunk, 'bleedingHealth'), 5);
assert.equal(PD.isTeamKill(drunk), true, 'converted Bleeding grants credit in the live alcohol adapter');
const liveShield = creditTarget();
RS.addAffliction(liveShield, 'resoluteHealth', 10);
assert.equal(RS.applyDamage(liveShield, 3, { attacker: player }), 0);
assert.equal(PD.isTeamKill(liveShield), true, 'live adapter preserves shield damage credit');

// A source-tagged alchemy splash uses the real recipe application and capped buildup.
const alchemySource = fs.readFileSync('docs/js/alchemy-system.js', 'utf8');
const recipeStart = alchemySource.indexOf('function applyRecipeToEntity(');
const recipeEnd = alchemySource.indexOf('  function consumeRawReagent(', recipeStart);
assert(recipeStart >= 0 && recipeEnd > recipeStart, 'production recipe effect dispatcher found');
const applyRecipe = new Function('window', 'RECIPE_DEFS', 'empowerFactor', alchemySource.slice(recipeStart, recipeEnd) + '\nreturn applyRecipeToEntity;')(
  context, { fire: { id: 'fire', label: 'Test Fire', application: 'groundFire', amount: 5 }, poison: { id: 'poison', label: 'Test Poison', application: 'affliction', afflictionId: 'poisonedHealth', amount: 5 } }, () => 1);
const flaskVictim = creditTarget();
applyRecipe('poison', 1, flaskVictim, { killCreditAttacker: player });
assert.equal(PD.isTeamKill(flaskVictim), true, 'owned poison splash grants credit before any tick');
const npcFlaskVictim = creditTarget();
applyRecipe('fire', 1, npcFlaskVictim, { skipEmpower: true });
assert.equal(PD.isTeamKill(npcFlaskVictim), false, 'NPC flask splash grants no local credit');

// Real persistent ground fire: a later NPC overlap can extend the fire, but not player ownership.
load('docs/js/persistent-ground-fire.js');
const fire = context.PersistentGroundFire;
let fireVictim = creditTarget({ x: 32, y: 32, physicalFeetY: 0 });
fire.init({ TILE: 64, getPlayer: () => player, getCurrentArea: () => 'zone', getSplashEntities: () => [fireVictim] });
assert(fire.ignite({ area: 'zone', x: .5, z: .5, radius: .3, seconds: .5, source: 'fireFlask', killCreditAttacker: player }));
fire.update(.35);
assert.equal(PD.isTeamKill(fireVictim), true, 'standing in a player-created fire grants damage participation');
assert(fire.ignite({ area: 'zone', x: .5, z: .5, radius: .3, seconds: 2, source: 'npcFire' }));
fireVictim = creditTarget({ x: 32, y: 32, physicalFeetY: 0 });
fire.update(.35);
assert.equal(RS.getAffliction(fireVictim, 'burningHealth'), 5, 'NPC overlap extends the actual fire');
assert.equal(PD.isTeamKill(fireVictim), false, 'NPC overlap does not extend expired player credit ownership');
fire.clear();
fireVictim = creditTarget({ x: 32, y: 32, physicalFeetY: 0 });
fire.ignite({ area: 'zone', x: .5, z: .5, radius: .3, seconds: 1, source: 'companionFire', killCreditAttacker: companion });
fire.update(.35);
assert.equal(PD.isTeamKill(fireVictim), true, 'companion-created ground fire belongs to its master');
fire.clear();

console.log('companion downed / second wind: all assertions passed');

// ── Downed player: companion order and pet rescue ──────────────────
{
  PD.reset();
  assert.equal(player._downed, false, 'standing up clears the not-a-target flag');
  for (const id of ['wolf1']) CD.revive(id, { silent: true });
  companionObjects.clear();
  const claims = new Map();
  context.WorldActionInputClaims = { setClaims: (id, list) => claims.set(id, list), clearClaims: id => claims.delete(id) };
  load('docs/js/companion-command-wheel.js');
  const CW = context.CompanionCommandWheel;
  CW.init({ player, companionObjects, TILE, showToast() {}, getCurrentArea: () => 'zone' });
  const pet = makeCompanion({ id: 'rescuer', x: player.x + TILE * 4, y: player.y });
  setPerks({});
  CW.update();
  assert.equal(claims.size, 0, 'no companion button while standing');
  player.health = 0; PD.tryDown('damage');
  CW.update();
  assert.equal(claims.get('companion-command-wheel')[0].actionId, 'action3');
  assert.equal(CW.isReviving(pet), false, 'the default order is to fight');
  CW.setOrder('revive');
  assert.equal(CW.isReviving(pet), true);
  let travelled = 0;
  assert.equal(CW.tickRevive(pet, 1, actor => { travelled++; return true; }, 100), true);
  assert.equal(travelled, 1, 'the companion runs to its owner first');
  assert.equal(PD.debugSnapshot().remainingS, START_S, 'no progress until it arrives');
  pet.x = player.x + TILE;
  const respawnsBefore = respawns.length;
  const secondsToStand = () => {
    let seconds = 0;
    while (PD.isDowned() && seconds < 60) { CW.tickRevive(pet, 0.1, () => false, 100); PD.update(0.1); seconds += 0.1; }
    return seconds;
  };
  const untrained = secondsToStand();
  assert(!PD.isDowned() && respawns.length === respawnsBefore && untrained > 2 && untrained < 8, 'an untrained companion needs a few seconds beside its owner: ' + untrained);
  assert.equal(player.health, 50);
  CW.update();
  assert.equal(claims.size, 0, 'the button goes away once standing');

  setPerks({ companionNurse: 5, companionWarmth: 3, companionRush: 3 });
  assert(Math.abs(CR.ownerReviveStats(pet).speedMultiplier - 1.36) < 1e-9);
  player.health = 0; PD.tryDown('damage');
  const trained = secondsToStand();
  assert(trained < untrained / 2, 'Nursing Instinct speeds the revive: ' + trained);
  assert.equal(player.health, 74, 'Warm Vigil restores more Health');
  setPerks({});

  // The downed owner can revive a downed pet, but only from right beside it.
  player.health = 0; PD.tryDown('damage');
  pet.health = 0; assert.equal(CD.tryDown(pet), true);
  pet.x = player.x + TILE * 2; pet.y = player.y;
  const col = Math.floor(pet.x / TILE), row = Math.floor(pet.y / TILE);
  assert.equal(CD.getHoldTarget(col, row), null, 'too far to reach while down');
  CW.update();
  assert.equal(claims.size, 0, 'no companion order while the companion is down');
  pet.x = player.x + TILE;
  assert.equal(CD.getHoldTarget(col, row)?.id, 'companion-revive:wolf1');
  assert.equal(CD.applyRevivePulses('wolf1', 1000), true);
  assert(!pet._downed && PD.isDowned(), 'the pet stands up while its owner stays down');
  assert.equal(CW.isReviving(pet), true);
  CW.setOrder('fight');
  assert.equal(CW.isReviving(pet), false, 'the wheel still overrides the return revive');
  PD.reset(); CW.update();

  // Whole mutual rescue: both down with a fresh rally timer and 'fight' as the
  // standing order. Crawl over from facing away, hold Interact, get revived back.
  load('docs/js/player-crawl.js');
  context.PlayerCrawl.init({ TILE, getBaseYaw: () => Math.PI, getPlayerMesh: () => null }); // Starts facing directly away from the pet.
  const start = { x: player.x, y: player.y }, dt = 1 / 30;
  const mutualRescue = tiles => {
    Object.assign(player, start, { health: 0 });
    Object.assign(pet, { x: start.x + tiles * TILE, y: start.y, health: 0 });
    CD.tryDown(pet); PD.tryDown('damage');
    const deaths = respawns.length;
    let t = 0, hold = 0;
    context.CorpseHoldLoot = { isActiveDirectRescue: () => hold > 0 }; // The rally may expire between two pulses of a live hold.
    while (PD.isDowned() && t < 60) {
      t += dt;
      CD.update(dt); PD.update(dt); CW.update();
      if (!PD.isDowned()) break;
      if (!pet._downed) {
        assert.equal(CW.isReviving(pet), true, 'a pet its downed owner helped up returns the favour without an order');
        CW.tickRevive(pet, dt, (actor, x, y, speed) => { actor.x += Math.sign(x - actor.x) * speed * dt; return true; }, 100);
        continue;
      }
      const target = CD.getHoldTarget(Math.floor(pet.x / TILE), Math.floor(pet.y / TILE));
      if (!target) { const v = context.PlayerCrawl.step(dt, 1, 0, 1); player.x += v.vx * dt; player.y += v.vy * dt; continue; }
      const before = Math.floor((hold + 1e-9) / 0.5); hold += dt;
      const pulses = Math.floor((hold + 1e-9) / 0.5) - before;
      if (pulses) target.onRevivePulses(pulses);
    }
    const saved = respawns.length === deaths && !PD.isDowned() && !pet._downed;
    PD.reset(); CW.update(); CD.revive('wolf1', { silent: true });
    return { saved, t };
  };
  for (const tiles of [2, 5, 8]) assert(mutualRescue(tiles).saved, `an untrained pet ${tiles} tiles behind the player is a workable rescue`);
  assert(!mutualRescue(25).saved, 'a pet far across the area is still out of reach');
  assert.equal(CW.getOrder(), 'fight', 'the standing order is untouched after the rescue');
}
console.log('downed companion order + pet rescue checks passed');
