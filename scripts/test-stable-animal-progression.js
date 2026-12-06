'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const stable = [
  { id: 'comp1', kind: 'hound', name: 'Moro', role: 'companion', level: 0 },
  { id: 'mount1', kind: 'garwolf', name: 'Tallfoot', role: 'mount', level: 0 },
  { id: 'pet1', kind: 'bird', name: 'Pip', role: 'shoulderPet', level: 0 },
];
let saveCount = 0;
const levelToasts = []; // Capture actual point-grant notifications, including zero-point levels.
let activeCompanionId = 'comp1';
let activeMountId = 'mount1';
let activeShoulderPetId = 'pet1';
const player = { x: 0, y: 0 };
const companion = { id: 'liveComp', stableRole: 'companion', health: 10, areaId: 'town', master: player, def: { perceptionTiles: 6 }, avatarRef: { group: { visible: true } } };
const mount = { id: 'liveMount', stableRole: 'mount', health: 10, areaId: 'town', master: player, def: { mountSpeed: 100 }, avatarRef: { group: { visible: true } } };
const shoulder = { id: 'livePet', stableRole: 'shoulderPet', health: 10, areaId: 'town', master: player, def: {}, avatarRef: { group: { visible: true } } };
const beastHound = { id: 'enemyHound', stableRole: 'companion', health: 10, areaId: 'town', master: { id: 'bandit' }, def: { perceptionTiles: 6 } };
const companions = new Set([companion, mount, shoulder, beastHound]);
const hostiles = new Set();
let seenDiscoveryRoles = null;
let seenPerception = null;
let originalDialogueTreeId = null;
const rapportCalls = [];
const mountedChecks = {};
let mountRideState = 'mounted';

const document = {
  createElement(tag) {
    if (tag === 'canvas') return { width: 0, height: 0, getContext: () => ({ clearRect(){}, beginPath(){}, arc(){}, stroke(){}, moveTo(){}, lineTo(){}, set strokeStyle(v){}, set shadowColor(v){}, set shadowBlur(v){}, set lineWidth(v){}, set globalAlpha(v){} }) };
    return { style: {}, classList: { add(){}, remove(){} }, appendChild(){}, addEventListener(){}, remove(){}, querySelector(){ return null; }, textContent: '', disabled: false };
  },
  getElementById() { return null; },
};

const farmDeps = {
  getStable: () => stable,
  saveStable: () => { saveCount++; },
  getActiveCompanionId: () => activeCompanionId,
  getActiveMountId: () => activeMountId,
  getActiveShoulderPetId: () => activeShoulderPetId,
  showToast(message) { levelToasts.push(message); },
};

const dialogueStates = new Map([['friend1', { favor: 3, memory: [] }]]);
const DialogueContent = {
  init() {},
  getNpcDlgState(id) {
    if (!dialogueStates.has(id)) dialogueStates.set(id, { favor: 0, memory: [] });
    return dialogueStates.get(id);
  },
  recordNpcMemory(id, event) { this.getNpcDlgState(id).memory.push({ event, day: 1, ts: 1 }); },
  beginNpcConversation(rec) { originalDialogueTreeId = rec.dialogueTrees?.[0]?.id || null; },
};

const BanditCamps = {
  init(deps) { this.deps = deps; },
  updateCompanionPerception() {
    seenDiscoveryRoles = [...this.deps.companionObjects].map(a => a.stableRole + ':' + (a.master === player ? 'player' : 'other'));
    seenPerception = companion.def.perceptionTiles;
  },
  updateRandomEncounters() {
    seenDiscoveryRoles = [...this.deps.companionObjects].map(a => a.stableRole + ':' + (a.master === player ? 'player' : 'other'));
  },
};

const mountDeps = {
  ACCEL: 10,
  clamp(value, min, max) { return Math.max(min, Math.min(max, value)); },
};
const Mounts = {
  init(deps) { this.deps = deps; },
  updateMountedMovement(dt) {
    mountedChecks.dt = dt;
    mountedChecks.speed = this.rideEntity.def.mountSpeed;
    mountedChecks.accel = this.deps.ACCEL;
    mountedChecks.turnClamp = this.deps.clamp(1, -0.1, 0.1);
  },
  updateMountRide(dt) { mountedChecks.rideDt = dt; },
  get rideState() { return mountRideState; },
  get rideEntity() { return mount; },
};

const context = {
  window: null,
  document,
  console,
  performance: { now: () => 1000 },
  requestAnimationFrame: () => 1,
  setTimeout,
  clearTimeout,
};
context.window = context;
context.CreatureGenetics = { stableEntryRole: entry => entry.role };
context.FarmAnimals = { init() {}, addToStable() {} };
context.FarmPanel = { init() {}, renderStablePanel() {} };
context.BanditCamps = BanditCamps;
context.AmbientDialogue = { init() {}, update() {}, show() { return {}; } };
context.DialogueContent = DialogueContent;
context.NpcRapport = Object.freeze({
  currentGameDay: () => 1,
  adjust(npcId, amount, source) { rapportCalls.push({ npcId, amount, source }); return amount; },
});
context.Combat = {
  deps: { player, companionObjects: companions, hostileObjects: hostiles, TILE: 64, getCurrentArea: () => 'town' },
  loadout: { getSlot: () => 'opportunistJab' },
  quickAttackData: { TECHNIQUES: { opportunistJab: { condKey: 'enemyStriking' } } },
  getQuickAttackConditions: (_deps, enemy) => ({ enemyStriking: !!enemy.quickOk }),
  chargedBreakerData: { POWER: 1.7 },
  heavyTelegraphVisuals: { activeVisuals: () => [] },
};
context.Mounts = Mounts;
context.AnimalVocalizations = { warning() {}, profileForDebug: () => ({ warning: { allowedClips: ['a.ogg','b.ogg','c.ogg'] } }) };
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/js/stable-animal-progression.js', 'utf8'), context, { filename: 'stable-animal-progression.js' });
vm.runInContext(fs.readFileSync('docs/js/stable-animal-perk-adjustments.js', 'utf8'), context, { filename: 'stable-animal-perk-adjustments.js' });
const bridgeSource = fs.readFileSync('docs/js/livestock-nursery-install-bridge.js', 'utf8'); // Verifies the parser-time farm bridge loads both progression layers before game initialization.
assert.match(bridgeSource, /globalKey: 'StableAnimalProgression'/, 'farm feature bridge loads stable animal progression');
assert.match(bridgeSource, /globalKey: 'StableAnimalPerkAdjustments'/, 'farm feature bridge loads the corrected role/perk integration');
assert.match(bridgeSource, /installStableAnimalProgression\(\)/, 'farm feature bridge installs stable animal progression');

const api = context.StableAnimalProgression;
api.install();
context.FarmAnimals.init(farmDeps);
context.FarmPanel.init(farmDeps);
context.BanditCamps.init({ player, companionObjects: companions });
context.Mounts.init(mountDeps);

assert.equal(stable[0].level, 0, 'existing stable level 0 is preserved as the progression baseline');
assert.equal(Object.keys(stable[0].animalPerks).length, 0, 'perks normalize onto stable entries');
assert(!api.trees.companion.some(perk => /XP/i.test(perk.desc) || perk.id === 'fieldLessons'), 'companions have no XP multiplier perk');
for (const role of ['companion', 'shoulderPet']) {
  const perk = api.trees[role].find(candidate => candidate.id === 'rapportBond'); // Check live replacement tree while preserving the saved perk ID.
  assert.match(perk.desc, /positive NPC bonding per rank/);
}
assert(!api.trees.shoulderPet.some(perk => /XP/i.test(perk.desc) || perk.id === 'perchLessons'), 'shoulder pets have no XP multiplier perk');
assert(!api.trees.mount.some(perk => perk.id === 'rapportBond' || /XP/i.test(perk.desc) || perk.id === 'roadLessons'), 'mounts have neither rapport nor XP multiplier perks');
assert.deepEqual(Array.from(api.trees.mount, perk => perk.id),
  ['mountSpeed', 'mountAcceleration', 'mountManeuverability', 'mountCliffClimb', 'mountMeleeDamage', 'mountMeleeStamina', 'mountCombatBurst'],
  'mount tree retains the saved Cliff Runner ID alongside mounted melee training');

api.awardXp('comp1', 181, 'test');
assert.equal(stable[0].level, 3, 'XP crosses level 0->1, 1->2, and 2->3 thresholds');
assert.equal(api.totalRankCapacity(stable[0]), 10);
assert.equal(api.maxPointsForEntry(stable[0]), 5);
assert.equal(api.availablePoints(stable[0]), 1, 'rounding distributes the half-tree budget across 30 levels');
assert.equal(api.maxPointsForEntry(stable[1]), 18, '35 mounted ranks round up to 18 points');
assert.equal(api.maxPointsForEntry(stable[2]), 4, '8 shoulder-pet ranks give four points');
assert.equal(api.pointEntitlementAtLevel(stable[1], 0), 0);
assert.equal(api.pointEntitlementAtLevel(stable[1], 1), 2);
assert.equal(api.pointEntitlementAtLevel(stable[1], 10), 18);
assert.equal(api.pointEntitlementAtLevel(stable[2], 1), 0);
assert.equal(api.pointEntitlementAtLevel(stable[2], 10), 4);
const extraDef = { id: 'testSpeciesOnly', maxRank: 7 };
api.perkDefsForEntry = entry => entry.id === 'comp1' ? [...api.trees.companion, extraDef] : api.trees[entry.role];
assert.equal(api.totalRankCapacity(stable[0]), 17, 'only this animal’s eligible species ranks count');
assert.equal(api.maxPointsForEntry(stable[0]), 9, 'odd rank capacity rounds up');
assert.equal(api.maxPointsForEntry(stable[1]), 18, 'other species and roles do not inflate the mount budget');
delete api.perkDefsForEntry;
stable[0].level = 18; // Three points in the intentionally small fixture tree.
assert(api.spendPoint('comp1', 'rapportBond').ok);
assert(api.spendPoint('comp1', 'rapportBond').ok);
assert(api.spendPoint('comp1', 'rapportBond').ok);
assert.equal(api.rapportMultiplierDetails().multiplier, 1.18, 'companion rapport perk applies while the companion is present');
context.NpcRapport.adjust('friend1', 2, 'gift');
assert.equal(rapportCalls.at(-1).amount, 2.36, 'positive rapport is multiplied through the shared NpcRapport API');

// A removed legacy XP perk is refunded by normalization and cannot change XP gain.
stable[0].animalPerks.fieldLessons = 5;
const beforeXp = stable[0].stableXp;
const xpResult = api.awardXp('comp1', 7, 'no-multiplier-check');
assert.equal(xpResult.amount, 7, 'animal XP is never multiplied');
assert.equal(stable[0].stableXp, beforeXp + 7, 'raw animal XP is applied exactly');
assert(!('fieldLessons' in stable[0].animalPerks), 'removed XP perk ranks are normalized away/refunded');

stable[0].level = 24; // Four points in the fixture tree.
assert(api.spendPoint('comp1', 'keenSenses').ok);
context.BanditCamps.updateCompanionPerception(1);
assert(!seenDiscoveryRoles.includes('shoulderPet:player'), 'shoulder pets are removed only for camp/den discovery checks');
assert(!seenDiscoveryRoles.includes('mount:player'), 'mounts are removed only for camp/den discovery checks');
assert(seenDiscoveryRoles.includes('companion:player'), 'the player animal companion remains eligible for discovery');
assert(seenDiscoveryRoles.includes('companion:other'), 'bandit-owned companion actors remain untouched');
assert(Math.abs(seenPerception - 6.6) < 1e-9, 'Keen Senses scales the authoritative companion perception radius');
assert(companions.has(shoulder) && companions.has(mount), 'temporarily filtered roles are restored immediately afterward');

stable[1].level = 20;
stable[1].animalPerks = { mountSpeed: 1, mountAcceleration: 1, mountManeuverability: 1,
  mountMeleeDamage: 2, mountMeleeStamina: 3, mountCombatBurst: 4, mountCliffClimb: 1 }; // Existing Cliff Runner investment stays active alongside combat perks.
context.Mounts.updateMountedMovement(0.5);
assert.equal(mountedChecks.speed, 100, 'Fleet Stride no longer rewrites any mount species speed, even temporarily');
assert.equal(context.StableAnimalProgression.mountRidingModifiers().baseSpeed, 1.04, 'Fleet Stride still supplies its +4% multiplier to the mounted movement authority');
assert.equal(mountedChecks.accel, 11, 'Quick Start scales the existing mount acceleration');
assert(Math.abs(mountedChecks.turnClamp - 0.108) < 1e-9, 'Sure Turning expands the existing heading turn clamp');
assert.equal(mount.def.mountSpeed, 100, 'temporary riding speed scaling never mutates the shared mount definition');
assert.equal(mountDeps.ACCEL, 10, 'temporary acceleration scaling restores the shared movement dependency');
const mountedTraining = api.mountRidingModifiers(); // Existing perk API is also consumed by mounted weapon damage, stamina, and speed bursts.
assert(Math.abs(mountedTraining.meleeDamage - 1.12) < 1e-9, 'Battle Saddle scales actual melee impact damage');
assert(Math.abs(mountedTraining.meleeStamina - 0.85) < 1e-9, 'Weapon Discipline reduces mounted melee stamina spending');
assert(Math.abs(mountedTraining.combatBurstDuration - 1.32) < 1e-9, 'Sustained Gallop increases technique bursts');
assert.equal(stable[1].animalPerks.mountCliffClimb, 1, 'existing useful Cliff Runner ranks survive normalization');
assert.equal(mountedTraining.vaultForwardSpeed, 1.1, 'saved Cliff Runner rank now boosts vault launch velocity');
assert.match(api.trees.mount.find(p => p.id === 'mountCliffClimb').desc, /camera-directed vault impulse/);
context.Mounts.updateMountRide(1);
assert.equal(mountedChecks.rideDt, 1, 'Cliff Runner does not scale elapsed ride time');

stable[2].level = 3;
stable[2].animalPerks = { rapportBond: 3 };
assert.equal(api.availablePoints(stable[2]), 0, 'legacy overspending does not delete ranks or permit further purchases');
assert.equal(api.perkRank(stable[2], 'rapportBond'), 3);
assert.equal(api.spendPoint('pet1', 'heavyWindupAlert').ok, false);
stable[2].level = 8; // Three earned points under the new budget.
stable[2].animalPerks = { heavyWindupAlert: 1, quickOpportunityAlert: 1, rangedFocusAlert: 1 };
const heavyEnemy = { health: 10, isBandit: true, telegraphState: 'windup', _banditSwingAnim: 'sweep', _banditSwingPower: 1.7, def: {} };
const quickEnemy = { health: 10, quickOk: true, _rangedMode: false, def: { weaponKey: 'sword' } };
const rangedEnemy = { health: 10, _rangedMode: true, def: { rangedWeaponKey: 'crossbow', weaponKey: 'dagger' } };
assert.deepEqual([...api.alertKindsForTarget(heavyEnemy)], ['heavyWindup']);
assert.deepEqual([...api.alertKindsForTarget(quickEnemy)], ['quickOpportunity']);
assert.deepEqual([...api.alertKindsForTarget(rangedEnemy)], ['rangedFocus']);

// Greeting a rapport-trained pet produces one automatic Rapport gain per NPC/animal/day.
stable[2].level = 5;
stable[2].animalPerks = { rapportBond: 1 };
const callsBeforeGreeting = rapportCalls.length;
context.AmbientDialogue.show({}, 'Hello, Pip!', { speakerId: 'friend1', faceTarget: { root: shoulder.avatarRef.group } });
assert.equal(rapportCalls.length, callsBeforeGreeting + 1, 'a rendered greeting to a rapport-trained pet awards Rapport');
assert.equal(rapportCalls.at(-1).source, 'pet_greeting:pet1', 'pet greeting Rapport records the individual animal source');
context.AmbientDialogue.show({}, 'Hello again, Pip!', { speakerId: 'friend1', faceTarget: { root: shoulder.avatarRef.group } });
assert.equal(rapportCalls.length, callsBeforeGreeting + 1, 'the same NPC/pet pair cannot award greeting Rapport twice in one day');

stable[0].animalPerks.rapportBond = 3;
const rec = { id: 'friend1', name: 'Friend', dialogueTrees: [{ id: 'ordinary', trigger: 'interact', entryNode: 'x', nodes: [] }] };
context.DialogueContent.beginNpcConversation(rec);
assert.equal(originalDialogueTreeId, 'ordinary', 'a recognized animal never interrupts the NPC\'s regular conversation');
assert.equal(rec.dialogueTrees[0].id, 'ordinary', 'recognition does not mutate authored dialogue content');
assert(dialogueStates.get('friend1').memory.some(m => m.event === 'stableAnimalRecognized:comp1'), 'recognition is stored silently in normal NPC memory');
const recognitionMemories = dialogueStates.get('friend1').memory.filter(m => m.event === 'stableAnimalRecognized:comp1'); // Memory count confirms repeated conversations do not re-announce or re-record recognition.
context.DialogueContent.beginNpcConversation(rec);
assert.equal(originalDialogueTreeId, 'ordinary', 'subsequent conversations also use the authored dialogue tree');
assert.equal(dialogueStates.get('friend1').memory.filter(m => m.event === 'stableAnimalRecognized:comp1').length, recognitionMemories.length, 'animal recognition is only recorded once');
assert.doesNotMatch(fs.readFileSync('docs/js/stable-animal-progression.js', 'utf8'), /stable_animal_recognition_/, 'retired one-off recognition tree is no longer generated');

// Install the complete production tree extensions in their actual load order.
vm.runInContext(fs.readFileSync('docs/js/stable-companion-resilience.js', 'utf8'), context);
vm.runInContext(fs.readFileSync('docs/js/stable-animal-training-refinements.js', 'utf8'), context);
context.StableAnimalTrainingRefinements.install();
const hound = { id: 'fullHound', role: 'companion', kind: 'dabinggi-hound', level: 30, animalPerks: {} };
const grehlr = { id: 'fullGrehlr', role: 'companion', kind: 'grehlr', level: 30, animalPerks: {} };
const newMount = { id: 'fullMount', role: 'mount', kind: 'gar-wolf', level: 0, animalPerks: {} };
const newPet = { id: 'fullPet', role: 'shoulderPet', kind: 'pingdort', level: 0, animalPerks: {} };
stable.push(hound, grehlr, newMount, newPet);
context.FarmAnimals.init(farmDeps); // Refinements capture the same live Stable collection as the base owner.
context.FarmPanel.init(farmDeps);
for (const [entry, capacity, budget] of [[hound,69,35],[grehlr,69,35],[newMount,35,18],[newPet,8,4]]) {
  assert.equal(api.totalRankCapacity(entry), capacity, 'actual eligible production tree capacity');
  assert.equal(api.maxPointsForEntry(entry), budget, 'half of actual production tree rounded up');
  const cap = api.maxLevelForEntry(entry);
  let total = 0;
  for (let level = 1; level <= cap; level++) {
    const grant = api.pointEntitlementAtLevel(entry, level) - api.pointEntitlementAtLevel(entry, level-1);
    assert(grant >= 0, 'entitlement never decreases with leveling');
    total += grant;
  }
  assert.equal(total, budget, 'all per-level grants telescope to the exact max budget');
  assert.equal(api.pointEntitlementAtLevel(entry, -10), 0);
  assert.equal(api.pointEntitlementAtLevel(entry, 9999), budget);
}
assert.equal(api.spendPoint(hound.id, 'species_grehlr_burrowAmbush').ok, false, 'cannot buy another species perk');
assert(api.spendPoint(hound.id, 'species_dabinggi_toxicPounce').ok);
assert.equal(api.availablePoints(hound), 34);
hound.animalPerks.species_grehlr_burrowAmbush = 3; // A legacy mismatched species rank is inert, not a penalty on the valid tree.
assert.equal(api.spentPoints(hound), 1);
assert.equal(hound.animalPerks.species_grehlr_burrowAmbush, 3, 'never silently erase existing stored ranks');
const extension = { id: 'testFutureMountPerk', maxRank: 3 };
api.trees.mount.push(extension);
assert.equal(api.maxPointsForEntry(newMount), 19, 'future perk additions recalculate existing entitlements without migration');
api.trees.mount.pop();
assert.equal(api.maxPointsForEntry(newMount), 18);
api.awardXp(newPet, 40, 'zero-point-level');
assert.equal(newPet.level, 1);
assert.equal(api.availablePoints(newPet), 0);
assert.doesNotMatch(levelToasts.at(-1), /training point/, 'level granting no points does not advertise a point');
api.awardXp(newPet, 60, 'one-point-level');
assert.equal(api.availablePoints(newPet), 1);
assert.match(levelToasts.at(-1), /\+1 training point\./);
api.awardXp(newMount, 100, 'two-level-grant');
assert.equal(newMount.level, 2);
assert.equal(api.availablePoints(newMount), 4);
assert.match(levelToasts.at(-1), /\+4 training points\./, 'multi-level grant reports actual entitlement delta');
assert(saveCount > 0, 'progression mutations persist through the existing stable save function');
console.log('Stable animal progression regression tests passed.');
