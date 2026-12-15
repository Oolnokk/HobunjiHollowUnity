// Kill attribution: deaths the player (or their companion) contributed to award
// Motes of Prowess, combat XP and the creature_killed activity event; NPC-vs-NPC
// battles nearby award nothing. Executes game.js's real transitionCreatureToDeath
// with the real js/player-downed.js and js/activity-events.js.
// Run with: node scripts/test-kill-attribution.js
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const game = fs.readFileSync('docs/game.js', 'utf8');
const deathFn = game.slice(game.indexOf('function transitionCreatureToDeath('), game.indexOf('function damageCreature('));
assert(deathFn.startsWith('function transitionCreatureToDeath('), 'death transition source located');

let nowMs = 100000;
const motes = [], xp = [], events = [], corpses = [], training = [];
const context = {
  performance: { now: () => nowMs }, console, Date,
  document: { querySelector: () => null }, queueMicrotask: fn => fn(),
  hostileObjects: new Set(), companionObjects: new Set(),
  MOTES_PER_KILL: 1, TILE: 60,
  awardMotesOfProwess: amount => motes.push(amount),
  createCreatureVisuals() {}, tryRevealMineDescent: () => false, showToast() {},
};
context.window = context;
context.CreatureDeath = { begin: c => corpses.push(c.id) };
context.StableAnimalXpEvents = { handleEnemyDefeat: c => training.push(c.id) }; // Verifies the real death dispatch; the training module has its own runtime fixture.
context.dispatchEvent = () => {};
context.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/js/player-downed.js', 'utf8'), context, { filename: 'player-downed.js' });
vm.runInContext(fs.readFileSync('docs/js/activity-events.js', 'utf8'), context, { filename: 'activity-events.js' });
vm.runInContext(`${deathFn}; this.transitionCreatureToDeath = transitionCreatureToDeath;`, context);
const player = { id: 'player', x: 0, y: 0 };
context.PlayerDowned.init({ player });
context.Combat = { deps: { player, hostileObjects: context.hostileObjects, damageCreature() {} } };
context.ResourceSystem = { applyDamage() {} };
vm.runInContext(fs.readFileSync('docs/js/skill-system.js', 'utf8'), context);
context.SkillSystem.init({});
context.SkillSystem.onAward(event => { if (event.skillKey === 'combat') xp.push(event); });
const xpPerKill = context.SkillSystem.XP_GAINS.combatKill * context.SkillSystem.xpGainMultiplier('combat'); // Actual persisted progression, not a mocked award call.
const favor = new Map([['porakaneki_chief', 40], ['omgurku_chief', -20]]); // Real point storage exceeds the obsolete -5..10 clamp.
const factionStates = new Map([...favor].map(([id, points]) => [id, { favor: points }]));
context.DialogueContent = {
  getNpcDlgState: id => factionStates.get(id),
  adjustNpcFavor(id, amount) { factionStates.get(id).favor += amount; return amount; }
};
context.SceneReadyPoller = { ensureInstalled() { return false; } }; // Isolate death attribution from startup hook installation.
context.fetch = async () => ({ ok: true, json: async () => ({ reputation: {} }) });
let crossfire = false;
context.TribeCamps = { hasSharedEnemyNearby: () => crossfire };
vm.runInContext(fs.readFileSync('docs/js/porakaneki-faction-rules.js', 'utf8'), context);
context.HobunjiActivityEvents.on(event => { if (event.type === 'creature_killed') events.push(event); });
const PD = context.PlayerDowned;
const kill = c => { c.health = 0; return context.transitionCreatureToDeath(c, c.x, c.y); };
const actor = (id, extra = {}) => ({ id, x: 0, y: 0, health: 10, def: { hostile: true }, ...extra });

// The player's own kill rewards everything.
const mine = actor('mine');
PD.noteTeamHit(mine, {});
assert.equal(kill(mine), true);
assert.deepEqual([motes.length, xp.length, events.length], [1, 1, 1], 'player kill: Motes, XP and the activity event');

// An Omgurku killing a Porakaneki next to the player rewards nothing, but still leaves a corpse.
const victim = actor('pora', { isTribeHunter: true, tribeId: 'porakaneki', isBandit: true });
PD.noteTeamHit(victim, { friendlyFire: true, factionCombat: true, attacker: { id: 'omgurku' } });
assert.equal(kill(victim), true);
assert.deepEqual([motes.length, xp.length, events.length], [1, 1, 1], 'NPC-vs-NPC death: no Motes, XP or kill event');
assert(corpses.includes('pora'), 'the NPC-killed hunter still becomes a corpse');

// Player softened it up, an NPC finished it: shared kill credit.
const stolen = actor('stolen');
PD.noteTeamHit(stolen, {});
PD.noteTeamHit(stolen, { friendlyFire: true, attacker: { id: 'bandit' } });
kill(stolen);
assert.deepEqual([motes.length, xp.length, events.length], [2, 2, 2], 'shared kill rewards all three progression channels');
assert.equal(kill(stolen), false, 'the same death cannot reward twice');

// Untouched by anyone on the player's side (e.g. a predator's prey).
kill(actor('prey'));
assert.equal(motes.length, 2, 'a death nobody on the player\'s side touched rewards nothing');

// A burn the player started that kills 30s later (resource-tick death) still counts.
const burned = actor('burned');
PD.noteTeamHit(burned, {});
nowMs += 61000;
PD.noteTeamHit(burned, { attacker: { id: 'omgurku' }, friendlyFire: true });
burned._deathByAffliction = true; // What game.js's tickCreatureResources marks before the transition.
kill(burned);
assert.deepEqual([motes.length, xp.length, events.length], [3, 3, 3], 'a lingering burn with intervening NPC hits grants shared credit');
assert.match(game, /c\._deathByAffliction = true;[^\n]*\n\s*transitionCreatureToDeath\(c, c\.x, c\.y\);/, 'resource-tick deaths are marked as damage-over-time deaths');

// Companions never award kill progression.
const pet = actor('pet', { isCompanion: true });
kill(pet);
assert.equal(motes.length, 3);

// Use actual central death, actual attribution and actual faction code together.
const tribal = actor('tribal', { isTribeHunter: true, tribeId: 'porakaneki', isBandit: true, _porakanekiPlannerControlled: true });
context.hostileObjects.add(tribal);
PD.recordDamageContribution(tribal, { attacker: player }, .1);
assert.equal(kill(tribal), true);
assert.equal(context.hostileObjects.has(tribal), false, 'death removes tribe hunter immediately');
assert.deepEqual([...factionStates.values()].map(s => s.favor), [37, -19], 'neutral player kill pays exact murder/rival deltas');
assert.equal(kill(tribal), false);
assert.deepEqual([...factionStates.values()].map(s => s.favor), [37, -19], 'duplicate death cannot settle favor twice');
const defensive = actor('defensive', { isTribeHunter: true, tribeId: 'omgurku', isBandit: true, _porakanekiPlannerControlled: false });
PD.recordDamageContribution(defensive, { attacker: player }, 1);
PD.noteTeamHit(defensive, { attacker: { id: 'rival' }, friendlyFire: true });
kill(defensive);
assert.deepEqual([...factionStates.values()].map(s => s.favor), [38, -20], 'hostile assisted kill uses self-defense penalty');
const forgiven = actor('forgiven', { isTribeHunter: true, tribeId: 'omgurku', _porakanekiPlannerControlled: true });
crossfire = true;
PD.recordDamageContribution(forgiven, { attacker: player }, 1);
kill(forgiven);
assert.deepEqual([...factionStates.values()].map(s => s.favor), [38, -20], 'existing shared-enemy forgiveness stays intact');
crossfire = false;
assert(context.PorakanekiFactionRules.debugSnapshot().recentEvents.some(event => event.includes('without player-team damage')), 'untouched hunter death was explicitly rejected');
const compKill = actor('companion-kill');
PD.recordDamageContribution(compKill, { attacker: { isCompanion: true, master: player } }, .1);
kill(compKill);
const uncredited = actor('rejected-hit');
context.SkillSystem.tagCombatTarget(uncredited, 'obsolete legacy marker');
kill(uncredited);
assert.equal(xp.length, motes.length, 'every shared kill pays exactly one real combat skill award, and obsolete tags never grant extra XP');
assert.equal(context.SkillSystem.snapshot(false).experience.combat, motes.length * xpPerKill, 'actual persisted combat XP matches shared kills');
assert(xp.every(event => event.deferSave === true), 'combat saves remain deferred');
const nonCorpse = actor('rootledoot');
context.Rootledoots = { onDeath: c => c === nonCorpse };
PD.recordDamageContribution(nonCorpse, { attacker: player }, 1);
kill(nonCorpse);
assert(!corpses.includes(nonCorpse.id), 'special death bypasses ordinary corpse');
assert.equal(context.SkillSystem.snapshot(false).experience.combat, motes.length * xpPerKill, 'special deaths still grant the shared XP once');
assert.equal(training.length, motes.length, 'central death dispatches animal training only for shared kills');
assert(!training.includes(victim.id) && !training.includes(uncredited.id), 'NPC-only and obsolete legacy tags never dispatch training');
// Real death dispatcher + real territorial AI: the species' auto-aggro flag is
// deliberately false even in a fight, but a credited combat death must revive.
context.addEventListener = () => {};
context.WildlifeSpawn = { init() {}, updateHostileSpawning() {} };
vm.runInContext(fs.readFileSync('docs/js/wildlife-territorial.js', 'utf8'), context);
context.WildlifeSpawn.init({ player, TILE: context.TILE, hostileObjects: context.hostileObjects, getCurrentArea: () => 'zone' });
const drenkirra = actor('territorial-drenkirra', { creatureKey: 'drenkirra', def: { hostile: false }, areaId: 'zone', x: 180, homeX: 180, homeY: 0 });
context.hostileObjects.add(drenkirra);
assert.equal(context.HobunjiTerritorialWildlife.provoke(drenkirra, player), true);
assert.equal(drenkirra.def.hostile, false, 'fighting does not change territorial auto-aggro');
PD.recordDamageContribution(drenkirra, { attacker: player, ranged: true }, 1);
player.health = 0;
PD.tryDown('damage');
assert.equal(kill(drenkirra), true);
assert.equal(PD.isDowned(), false, 'real territorial death dispatch grants Second Wind');
assert.equal(player.health, 50, 'Second Wind revives with half maximum Health');
assert.equal(PD.debugSnapshot().lastKillDecision.territorialPhase, 'fight');
assert.equal(PD.debugSnapshot().lastKillDecision.participated, true);
assert(!context.hostileObjects.has(drenkirra), 'revival does not skip ordinary death cleanup');

player.health = 0;
PD.tryDown('damage');
assert.equal(kill(drenkirra), false, 'repeat death is rejected by the death authority');
assert.equal(PD.isDowned(), true, 'an already-dead creature cannot revive a later downing');
const freshDrenkirra = actor('fresh-drenkirra', { creatureKey: 'drenkirra', def: { hostile: false }, areaId: 'zone' });
PD.recordDamageContribution(freshDrenkirra, { attacker: player }, 1);
kill(freshDrenkirra);
assert.equal(PD.isDowned(), true, 'fresh passive territorial spawn does not inherit combat eligibility');
PD.reset();

// Real shared-herd combat also keeps passive species definitions unchanged.
// Group defense must qualify a credited member during combat and after retreat.
vm.runInContext(fs.readFileSync('docs/js/shared-herd-combat.js', 'utf8'), context);
const herdApi = context.SharedHerdCombat;
player.areaId = 'zone';
player.health = 100;
const herd = [0, 1, 2].map(i => actor('puktuk-' + i, {
  creatureKey: 'puktuk', herdKey: 'puktuk-test', areaId: 'zone',
  x: 10 + i, homeX: 10 + i, homeY: 0, isHerdMother: i === 0, def: { hostile: false },
}));
const herdTick = () => herdApi.tick(.25, herd, [player], [], 'zone', context.TILE, null, 'second-wind-herds');
herdTick();
assert(herdApi.fighting(herd[1]), 'approaching the mother makes the normally passive herd fight');
assert.equal(herd[1].def.hostile, false, 'herd combat does not alter ordinary auto-aggro');
PD.recordDamageContribution(herd[1], { attacker: player }, 1);
PD.tryDown('damage');
assert.equal(kill(herd[1]), true);
assert.equal(PD.isDowned(), false, 'credited shared-herd defender grants Second Wind');
assert.equal(PD.debugSnapshot().lastKillDecision.herdCombatant, true);
assert.equal(player.health, 50);

herd[0].health = 0; // Another casualty forces the final surviving member to retreat.
herdTick();
assert(herdApi.controlled(herd[2]) && !herdApi.fighting(herd[2]), 'survivor is retreating, no longer fighting');
PD.recordDamageContribution(herd[2], { attacker: { isCompanion: true, master: player } }, 1);
PD.tryDown('damage');
assert.equal(kill(herd[2]), true);
assert.equal(PD.isDowned(), false, 'retreat does not revoke previously established combat eligibility');

const freshHerd = actor('fresh-puktuk', { creatureKey: 'puktuk', herdKey: 'puktuk-test', areaId: 'zone', def: { hostile: false } });
PD.recordDamageContribution(freshHerd, { attacker: player }, 1);
PD.tryDown('damage');
assert.equal(kill(freshHerd), true);
assert.equal(PD.isDowned(), true, 'passive wildlife and a reused herd ID do not grant Second Wind');
PD.reset();

const untouched = actor('untouched-defender', { def: { hostile: false } });
PD.noteHerdCombatant(untouched);
PD.tryDown('damage');
assert.equal(kill(untouched), true);
assert.equal(PD.isDowned(), true, 'combat eligibility without team contribution never grants Second Wind');
PD.reset();

const reused = actor('reused-defender', { def: { hostile: false } });
PD.noteHerdCombatant(reused);
PD.recordDamageContribution(reused, { attacker: player }, 1);
PD.clearTeamParticipation(reused);
PD.recordDamageContribution(reused, { attacker: player }, 1);
PD.tryDown('damage');
assert.equal(kill(reused), true);
assert.equal(PD.isDowned(), true, 'fresh resource initialization removes old herd combat eligibility');
PD.reset();

// An abstract herd skirmish is not a player-observed combat encounter.
const roaming = (key, n, extra = {}) => Array.from({ length: n }, (_, i) => actor(key + i, {
  creatureKey: 'puktuk', herdKey: key, areaId: 'zone', x: 600 + i,
  homeX: 600 + i, homeY: 0, grazingPatchId: 'same-patch', def: { hostile: false }, ...extra,
}));
const offA = roaming('offline-a', 3), offB = roaming('offline-b', 3);
herdApi.tick(.25, [...offA, ...offB], [], [], 'zone', context.TILE, null, 'offline-second-wind', true);
assert(herdApi.fighting(offA[0]), 'actual abstract herd fight begins');
PD.recordDamageContribution(offA[0], { attacker: player }, 1);
PD.tryDown('damage');
kill(offA[0]);
assert.equal(PD.isDowned(), true, 'off-area fight alone cannot establish revival eligibility');
PD.reset();

// A live observed fight does establish it, even if the opponent is another herd.
herdApi.tick(.25, [...offA, ...offB], [], [], 'zone', context.TILE, null, 'offline-second-wind');
assert(herdApi.fighting(offA[1]), 'observed herd fight continues');
PD.recordDamageContribution(offA[1], { attacker: player }, 1);
PD.tryDown('damage');
kill(offA[1]);
assert.equal(PD.isDowned(), false, 'observed inter-herd combat retains the shared kill rule');

// A fresh member arriving on the same tick an old opponent becomes invalid
// must not be treated as a participant in the fight that just ended.
const oldGroup = roaming('old-group', 3, { isHerdMother: false });
oldGroup[0].isHerdMother = true;
player.x = 600;
herdApi.tick(.25, oldGroup, [player], [], 'zone', context.TILE, null, 'stale-second-wind');
assert(herdApi.fighting(oldGroup[1]));
const late = roaming('old-group', 1)[0];
late.id = 'late-arrival';
player.x = 10000;
herdApi.tick(.25, [...oldGroup, late], [player], [], 'zone', context.TILE, null, 'stale-second-wind');
assert(!herdApi.fighting(late), 'stale fight ends before late arrival is classified');
PD.recordDamageContribution(late, { attacker: player }, 1);
PD.tryDown('damage');
kill(late);
assert.equal(PD.isDowned(), true, 'late passive arrival never inherits a fight that ended before engagement');
PD.reset();

// An accepted hit between group ticks can rally a mother and her living herd.
const rallied = roaming('rallied', 3);
rallied[0].isHerdMother = true;
player.x = 600;
herdApi.tick(.25, rallied, [], [], 'zone', context.TILE, null, 'rallied-second-wind');
assert(!herdApi.fighting(rallied[0]));
assert(herdApi.onHit(rallied[0], player), 'mother hit immediately rallies herd');
PD.recordDamageContribution(rallied[1], { attacker: player }, 1);
PD.tryDown('damage');
kill(rallied[1]);
assert.equal(PD.isDowned(), false, 'between-tick rally grants immediate eligibility');
console.log('Kill attribution checks passed.');
