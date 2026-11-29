const fs = require('fs');
const vm = require('vm');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../docs/js/porakaneki-faction-rules.js'), 'utf8');

function state(favor = 0) {
  return { favor, memory: [], visitedSeqSlots: {}, heardTrees: [], heardPoolEntries: [] };
}

const relationMap = new Map([
  ['porakaneki_chief', state(0)],
  ['baruhi_chief', { ...state(2), memory: [{ event: 'old' }], localNickname: 'oldfriend' }],
]);
const popups = [];
let attackOnSight = false;
let sharedEnemyNearby = false; // Drives the new active-chunk crossfire forgiveness hook.
let afflictionCalls = 0;
const hostileObjects = new Set();
const teamDamage = new WeakSet(); // Models the shared damage-credit authority in this isolated faction fixture.
const player = { id: 'player', x: 10, y: 20, isPlayer: true };
const resourceSystem = {
  AFFLICTIONS: { windedStamina: {} },
  applyDamage(target, amount, opts = {}) {
    const before = Number(target.health) || 0;
    target.health = Math.max(0, before - Math.max(0, Number(amount) || 0));
    if (target.health < before && !opts.friendlyFire && (!opts.attacker || opts.attacker === player)) {
      teamDamage.add(target);
      window.PorakanekiFactionRules?.noteTeamDamage(target);
    }
    if (before > 0 && target.health <= 0) {
      window.PorakanekiFactionRules?.noteCreatureDeath(target);
      hostileObjects.delete(target); // Real death transition removes the actor synchronously before the next camp poll.
    }
    return before - target.health;
  },
  addAffliction() { afflictionCalls++; return 1; },
};
const combatDeps = {
  hostileObjects,
  player,
  damageCreature(target, amount, fromX, fromY, knockbackPxS, opts) {
    return resourceSystem.applyDamage(target, amount, opts);
  },
};
const animalAttacks = {
  start() { return true; },
  update(creature) {
    if (typeof window._duringAnimalUpdate === 'function') return window._duringAnimalUpdate(creature);
    return false;
  },
};
const skillSystem = {
  award() { return true; },
};
const window = {
  __farmLog: () => {},
  WorldPopupText: { queueReward(type, text) { popups.push([type, text]); } },
  DialogueContent: {
    npcDlgState: relationMap,
    getNpcDlgState(id) { if (!relationMap.has(id)) relationMap.set(id, state(0)); return relationMap.get(id); },
    loadNpcRelationships() {},
  },
  ResourceSystem: resourceSystem,
  PlayerDowned: { isTeamKill: target => teamDamage.has(target) },
  SkillSystem: skillSystem,
  Combat: {
    deps: combatDeps,
    animalAttacks,
    meleeHit() { return true; },
  },
  PorakanekiCamps: { debugSnapshot() { return { attackOnSight }; }, hasSharedEnemyNearby() { return sharedEnemyNearby; } },
  BanditCamps: { updateCampBanners() { if (typeof window._duringTick === 'function') window._duringTick(); } },
};
const sandbox = {
  window,
  console,
  Date,
  Math,
  Number,
  Object,
  Array,
  String,
  Set,
  Map,
  WeakSet,
  JSON,
  Promise,
  fetch: async url => ({
    ok: true,
    json: async () => ({ reputation: { killPenalty: 0, selfDefenseKillPenalty: -1, murderKillPenalty: -3, rivalNpcId: String(url).includes('omgurku') ? 'porakaneki_chief' : 'omgurku_chief', rivalKillFavor: 1 } }),
  }),
  setInterval(fn) { return { unref() {} }; },
  clearInterval() {},
  setTimeout,
  clearTimeout,
  performance,
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs/js/scene-ready-poller.js'), 'utf8'), sandbox, { filename: 'scene-ready-poller.js' });
vm.runInContext(src, sandbox, { filename: 'porakaneki-faction-rules.js' });
const rules = window.PorakanekiFactionRules;
if (rules.version !== 3) throw new Error(`Porakaneki faction rules version ${rules.version}, expected 3`);
function assert(cond, msg) { if (!cond) throw new Error(msg); }

// Canonical data rewrite.
const db = { worldContext: { tribalWar: { summary: 'Baruhi and bushdog people', keyNpcs: ['baruhi_chief'] } }, npcs: [{ id: 'baruhi_chief', tags: ['baruhi'], name: 'Baruhi Leader' }] };
rules.canonicalizeNpcDatabaseInPlace(db);
assert(db.worldContext.tribalWar.summary === 'Omgurku and sheep people', 'canon summary');
assert(db.worldContext.tribalWar.keyNpcs[0] === 'omgurku_chief', 'canon id');
assert(db.npcs[0].id === 'omgurku_chief' && db.npcs[0].tags[0] === 'omgurku', 'canon npc');

// Legacy relationship migration.
rules.migrateLegacyRelationshipState();
assert(!relationMap.has('baruhi_chief'), 'legacy id removed');
assert(relationMap.get('omgurku_chief')?.favor === 2, 'favor migrated');
assert(relationMap.get('omgurku_chief')?.localNickname === 'oldfriend', 'nickname migrated');

function hunter(id, camp = 'camp1') {
  return {
    id,
    isPorakanekiHunter: true,
    porakanekiCampId: camp,
    _porakanekiPlannerControlled: true,
    def: { hostile: true },
    health: 10,
    maxHealth: 10,
    areaId: 'map',
    x: 0,
    y: 0,
  };
}

function resetFavor() {
  relationMap.get('porakaneki_chief').favor = 0;
  relationMap.get('omgurku_chief').favor = 0;
}

const e = hunter('e');
hostileObjects.add(e);
rules.syncNow();
assert(e.def.hostile === false, 'neutral targetability false');
assert(window.Combat.meleeHit({ isCompanion: true }, e, {}) === false, 'neutral companion melee blocked');
assert(window.Combat.animalAttacks.start({ isCompanion: true }, 'pounce', { target: e }) === false, 'neutral companion named attack selection blocked');

// Direct named-attack effects must not hit a neutral Porakaneki even when a special attack bypasses meleeHit.
const companion = { id: 'companion', isCompanion: true, x: 99, y: 99 };
const beforeNeutralNamedAttack = e.health;
window._duringAnimalUpdate = () => {
  window.Combat.deps.damageCreature(e, 4, companion.x, companion.y, 0, { tag: 'special' });
  window.ResourceSystem.applyDamage(e, 4, { tag: 'special' });
  window.ResourceSystem.addAffliction(e, 'windedStamina', 4);
  return true;
};
window.Combat.animalAttacks.update(companion, 0.016);
assert(e.health === beforeNeutralNamedAttack, 'neutral companion named-attack damage blocked');
assert(afflictionCalls === 0, 'neutral companion named-attack affliction blocked');

e._porakanekiPlannerControlled = false;
rules.syncNow();
assert(e.def.hostile === true, 'hostile targetability true');
assert(window.Combat.meleeHit({ isCompanion: true }, e, {}) === true, 'hostile companion melee allowed');
assert(window.Combat.animalAttacks.start({ isCompanion: true }, 'pounce', { target: e }) === true, 'hostile companion named attack allowed');

// Murder: a player-authored neutral hit marks first blood before the same tick's one-shot death.
e.health = 10;
e._porakanekiPlannerControlled = true;
resetFavor();
rules.syncNow();
window._duringTick = () => { window.Combat.deps.damageCreature(e, 10, player.x, player.y, 0, { tag: 'sharp' }); };
window.BanditCamps.updateCampBanners();
assert(relationMap.get('porakaneki_chief').favor === -3, `murder favor ${relationMap.get('porakaneki_chief').favor}`);
assert(relationMap.get('omgurku_chief').favor === 1, `murder rival favor ${relationMap.get('omgurku_chief').favor}`);

// Symmetric rivalry: murdering a neutral Omgurku costs Omgurku Favor and earns Porakaneki Favor.
const omg = { ...hunter('omg', 'omgurku_camp'), isPorakanekiHunter: false, isTribeHunter: true, tribeId: 'omgurku' };
hostileObjects.delete(e);
hostileObjects.add(omg);
resetFavor();
rules.syncNow();
assert(omg.def.hostile === false, 'neutral Omgurku is not a companion target');
assert(window.Combat.meleeHit({ isCompanion: true }, omg, {}) === false, 'neutral Omgurku companion melee blocked');
window._duringTick = () => { window.Combat.deps.damageCreature(omg, 10, player.x, player.y, 0, { tag: 'sharp' }); };
window.BanditCamps.updateCampBanners();
assert(relationMap.get('omgurku_chief').favor === -3, `Omgurku murder favor ${relationMap.get('omgurku_chief').favor}`);
assert(relationMap.get('porakaneki_chief').favor === 1, `Omgurku murder rival favor ${relationMap.get('porakaneki_chief').favor}`);
assert(popups.some(([, text]) => text === '+1 Porakaneki Favor'), 'rival reward is labelled with the Porakaneki tribe');
hostileObjects.delete(omg);
hostileObjects.add(e);
window._duringTick = null;

// Shared-enemy crossfire: a player hit/kill while a bandit or predator is in
// the same observed chunk is forgiven rather than becoming murder/self-defense.
const crossfire = hunter('crossfire', 'camp_crossfire');
hostileObjects.add(crossfire);
resetFavor();
rules.syncNow();
sharedEnemyNearby = true;
window._duringTick = () => { window.Combat.deps.damageCreature(crossfire, 10, player.x, player.y, 0, { tag: 'sharp' }); };
window.BanditCamps.updateCampBanners();
sharedEnemyNearby = false;
assert(relationMap.get('porakaneki_chief').favor === 0, `crossfire Porakaneki favor ${relationMap.get('porakaneki_chief').favor}`);
assert(relationMap.get('omgurku_chief').favor === 0, `crossfire rival favor ${relationMap.get('omgurku_chief').favor}`);

// Self-defense: AOS Porakaneki initiates hostility on one tick, then the player's kill stays on the smaller penalty.
const e2 = hunter('e2', 'camp2');
hostileObjects.add(e2);
resetFavor();
rules.syncNow();
attackOnSight = true;
window._duringTick = () => { e2._porakanekiPlannerControlled = false; };
window.BanditCamps.updateCampBanners();
window._duringTick = () => { window.Combat.deps.damageCreature(e2, 10, player.x, player.y, 0, { tag: 'sharp' }); };
window.BanditCamps.updateCampBanners();
assert(relationMap.get('porakaneki_chief').favor === -1, `self defense favor ${relationMap.get('porakaneki_chief').favor}`);
assert(relationMap.get('omgurku_chief').favor === 1, `self defense rival favor ${relationMap.get('omgurku_chief').favor}`);

// Multi-hunter neutral one-shot: surviving retaliation must not reclassify the player's first blood as self-defense.
const a = hunter('a', 'camp3');
const b = hunter('b', 'camp3');
hostileObjects.add(a);
hostileObjects.add(b);
resetFavor();
attackOnSight = false;
rules.syncNow();
window._duringTick = () => {
  window.Combat.deps.damageCreature(a, 10, player.x, player.y, 0, { tag: 'sharp' });
  b._porakanekiPlannerControlled = false;
};
window.BanditCamps.updateCampBanners();
assert(relationMap.get('porakaneki_chief').favor === -3, `multi murder favor ${relationMap.get('porakaneki_chief').favor}`);
assert(relationMap.get('omgurku_chief').favor === 1, `multi murder rival ${relationMap.get('omgurku_chief').favor}`);

// Third-party/friendly-fire death: a neutral hunter losing HP is not proof the player started the fight.
const e3 = hunter('e3', 'camp4');
hostileObjects.add(e3);
resetFavor();
rules.syncNow();
window._duringTick = () => { window.Combat.deps.damageCreature(e3, 10, 999, 999, 0, { tag: 'sharp', friendlyFire: true }); };
window.BanditCamps.updateCampBanners();
assert(relationMap.get('porakaneki_chief').favor === 0, `third-party Porakaneki favor ${relationMap.get('porakaneki_chief').favor}`);
assert(relationMap.get('omgurku_chief').favor === 0, `third-party rival favor ${relationMap.get('omgurku_chief').favor}`);

// Player ranged: direct ResourceSystem ranged damage still marks neutral first blood.
const e4 = hunter('e4', 'camp5');
hostileObjects.add(e4);
resetFavor();
rules.syncNow();
window._duringTick = () => { window.ResourceSystem.applyDamage(e4, 10, { ranged: true, tag: 'sharp' }); };
window.BanditCamps.updateCampBanners();
assert(relationMap.get('porakaneki_chief').favor === -3, `ranged murder favor ${relationMap.get('porakaneki_chief').favor}`);
assert(relationMap.get('omgurku_chief').favor === 1, `ranged rival favor ${relationMap.get('omgurku_chief').favor}`);

// Legacy player melee: SkillSystem's landed-hit signal bridges to the following direct ResourceSystem damage call.
const e5 = hunter('e5', 'camp6');
hostileObjects.add(e5);
resetFavor();
rules.syncNow();
window._duringTick = () => {
  window.SkillSystem.award('combat', 0, 'landed hit');
  window.ResourceSystem.applyDamage(e5, 10, { tag: 'sharp' });
};
window.BanditCamps.updateCampBanners();
assert(relationMap.get('porakaneki_chief').favor === -3, `legacy murder favor ${relationMap.get('porakaneki_chief').favor}`);
assert(relationMap.get('omgurku_chief').favor === 1, `legacy rival favor ${relationMap.get('omgurku_chief').favor}`);

// Date/romance classification at the moment of death: a still-neutral hunter
// or one the player provoked is not self-defense; an already-hostile hunter
// whose camp attacked first (attack-on-sight / its own aggression) is.
const sd = hunter('sd');
sd.porakanekiCampId = 'sd_camp';
sd._porakanekiPlannerControlled = true;
assert(rules.killedInSelfDefense(sd) === false, 'a neutral hunter is never killed in self-defense');
sd._porakanekiPlannerControlled = false;
assert(rules.killedInSelfDefense(sd) === true, 'a hostile hunter that attacked first is self-defense');
const provoked = hunter('provoked');
provoked.porakanekiCampId = 'provoked_camp';
hostileObjects.add(provoked);
rules.syncNow();
window.Combat.deps.damageCreature(provoked, 1, player.x, player.y, 0, { tag: 'sharp' }); // Player first blood on a neutral camp.
provoked._porakanekiPlannerControlled = false; // Camp retaliates.
assert(rules.killedInSelfDefense(provoked) === false, 'a fight the player started is not self-defense');
assert(rules.killedInSelfDefense({ id: 'wolf' }) === false, 'non-tribe creatures are never classified');
hostileObjects.delete(provoked);

// A hostile NPC-only death must not penalize the player even in an aggressive camp.
const npcOnly = hunter('npc-only', 'npc-only-camp');
npcOnly._porakanekiPlannerControlled = false;
hostileObjects.add(npcOnly);
resetFavor();
rules.syncNow();
window.Combat.deps.damageCreature(npcOnly, 10, 999, 999, 0, { attacker: { id: 'rival' }, friendlyFire: true });
assert(relationMap.get('porakaneki_chief').favor === 0, 'unassisted NPC death never changes favor');

// A prior player hit still counts when another source lands the fatal blow.
const assisted = hunter('assisted', 'assisted-camp');
hostileObjects.add(assisted);
rules.syncNow();
window.Combat.deps.damageCreature(assisted, 1, player.x, player.y, 0, { attacker: player });
assisted._porakanekiPlannerControlled = false;
window.Combat.deps.damageCreature(assisted, 100, 999, 999, 0, { attacker: { id: 'rival' }, friendlyFire: true });
assert(relationMap.get('porakaneki_chief').favor === -3, 'player-initiated assisted death still loses Favor');
assert(relationMap.get('omgurku_chief').favor === 1, 'assisted death earns rival Favor');
assert(rules.noteCreatureDeath(assisted) === false, 'repeated death notification is ignored');

// The live point-based API must not clamp or reverse changes at the old limits.
const exact = [];
window.DialogueContent.adjustNpcFavor = (id, amount, reason, spillover, skipPositiveMultiplier) => {
  exact.push({ id, amount, reason, spillover, skipPositiveMultiplier });
  relationMap.get(id).favor += amount;
  return amount;
};
relationMap.get('porakaneki_chief').favor = -20;
relationMap.get('omgurku_chief').favor = 42;
const points = hunter('points', 'points-camp');
points._porakanekiPlannerControlled = false;
hostileObjects.add(points);
teamDamage.add(points);
points.health = 0;
hostileObjects.delete(points); // Even a removed actor can still be settled by its death event.
assert(rules.noteCreatureDeath(points), 'death event does not depend on roster membership');
assert(relationMap.get('porakaneki_chief').favor === -21, 'negative point balance does not suppress or reverse penalty');
assert(relationMap.get('omgurku_chief').favor === 43, 'positive point balance does not reverse rival reward');
assert(exact.every(entry => entry.skipPositiveMultiplier === true && entry.spillover === false), 'configured kill deltas are exact');
// A real first hit can occur before the 5 Hz camp planner flips the neutral flag.
const delayed = hunter('delayed', 'delayed-camp');
hostileObjects.add(delayed);
rules.syncNow();
window.PlayerDowned.recordDamageContribution = () => true; // Live pipeline owns aggression; legacy pre-hit tags are disabled.
window._duringTick = null;
window.Combat.deps.damageCreature(delayed, 0, player.x, player.y, 0, { attacker: player });
assert(!rules.debugSnapshot().campAggressionOrigin['delayed-camp'], 'blocked hit cannot start a player fight');
window.Combat.deps.damageCreature(delayed, 1, player.x, player.y, 0, { attacker: player });
window.BanditCamps.updateCampBanners(.016);
assert(rules.debugSnapshot().campAggressionOrigin['delayed-camp'] === 'player', 'neutral planner delay cannot erase first blood');
delayed._porakanekiPlannerControlled = false;
window.BanditCamps.updateCampBanners(.2);
assert(!rules.killedInSelfDefense(delayed), 'later retaliation is not reclassified as self-defense');
const hooks = rules.debugSnapshot().hooks;
assert(Object.values(hooks).every(Boolean), `all hooks installed: ${JSON.stringify(hooks)}`);

console.log('PASS', JSON.stringify({ debug: rules.debugSnapshot(), popups }, null, 2));
