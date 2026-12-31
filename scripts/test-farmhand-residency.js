'use strict';
// Offline integration: use the shipping onboarding join/play handlers, the
// real FarmAccess owner mutation, and the real RomanceSystem across reloads.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(path, 'utf8');
const backing = new Map(); // Shared local save storage across character sessions.
const saveKey = 'hobunjiSaveMeta';
const getMeta = () => JSON.parse(backing.get(saveKey));
const setMeta = meta => backing.set(saveKey, JSON.stringify(meta));
const person = id => ({ id, nickname: id, playerId: 'p-' + id, stats: {}, gearInventory: {}, appearance: {} });
setMeta({
  characters: ['owner', 'guest', 'third', 'fourth', 'fifth'].map(person),
  worlds: [{ id: 'farm', label: 'Hollow', ownerCharacterId: 'owner', farmhands: [],
    members: { owner: { npcRelationships: {}, romanceState: { spouse: { npcId: 'taken' }, engagement: null } } } },
    { id: 'other', label: 'Other farm', ownerCharacterId: 'guest', farmhands: [], members: {} }],
});
let failWrites = false; // Inject browser quota errors only during explicit join/play operations.
let reads = 0; // Prove command wheel eligibility avoids repeated world-meta parsing.
const localStorage = { getItem: key => { if (key === saveKey) reads++; return backing.get(key) ?? null; }, setItem: (key, value) => { if (key === saveKey && failWrites) throw Error('QuotaExceededError'); backing.set(key, String(value)); } };

function boot(characterId, worldId, join = false, deferPlay = false) {
  let ready;
  const alerts = []; // Browser-facing failure feedback captured without a console.
  const W = { FarmWorldSettings: { normalize: () => ({}), randomName: () => 'Generated Farm', initializeWorld: world => world }, CalendarSystem: { getHour: () => 12, getRawDay: () => 7 },
    NpcFavorBalance: { relationshipHeartsForNpc: () => 10 } };
  const context = vm.createContext({ window: W, localStorage, console, setTimeout() {}, setInterval: () => 1,
    document: { dispatchEvent: event => { ready = event.detail; } }, alert: message => alerts.push(message),
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
  });
  const load = path => vm.runInContext(read(path), context, { filename: path });
  load('docs/js/farm-membership.js');
  load('docs/js/farm-access.js');
  // Hook only private UI state; execute actual production listeners and save
  // selection without loading portraits, canvas, or the game's world.
  const source = read('docs/onboarding-core.js');
  const hook = '  window.HobunjiOnboarding = ';
  assert.ok(source.includes(hook));
  vm.runInContext(source.replace(hook, `
    window.__offlineTest = {
      open(char, worldId) {
        _saveMeta = loadSaveMeta();
        migrateSaveMeta(_saveMeta);
        _selCharId = char;
        _selWorldId = worldId;
        const joinButton = { dataset: { slWorldJoin: worldId }, addEventListener(type, handler) { this.click = handler; } };
        _el = { classList: {add() {}}, querySelector() { return null; },
          querySelectorAll(selector) { return selector === '[data-sl-world-join]' ? [joinButton] : []; } };
        rerenderSaveSelect = () => {}; // No DOM portraits in this isolated test.
        attachWorldListeners();
        this.join = () => joinButton.click();
      },
      play: () => _playSaveSelect(),
      name: value => { _newWorldName = value; },
      menu: () => ({ meta: _saveMeta, worldId: _selWorldId, newName: _newWorldName }),
    };
  ` + hook), context);
  W.__offlineTest.open(characterId, worldId);
  if (join) W.__offlineTest.join();
  if (deferPlay) return { W, alerts, profile: () => ready };
  W.__offlineTest.play();
  assert.ok(ready, 'real save-select emits a playable profile');
  W.FarmAccess.init({ getWorldId: () => ready.worldId, getPlayerData: () => ready });
  W.HousePieces = { cabinForHome: id => JSON.parse(backing.get(W.FarmMembership.farmLayoutKey(worldId)) || '{}').housePieces?.find(piece => piece.homeId === id) || null };
  load('docs/js/romance-system.js');
  const walkers = ['taken', 'free'].map(id => ({ rec: { id, name: id, relationship: { canDate: true } }, area: 'town' }));
  W.RomanceSystem.init({ npcWalkers: walkers, getNpcRecord: id => walkers.find(w => w.rec.id === id)?.rec,
    saveMemberWorldData() {
      const meta = getMeta();
      meta.worlds.find(w => w.id === worldId).members[characterId].romanceState = W.RomanceSystem.serialize();
      setMeta(meta);
    },
  });
  W.RomanceSystem.restore(ready.romanceState);
  return { W, ready, walkers };
}

// A rejected write must neither add a phantom member to the live menu nor
// emit a ready profile. The exact same listeners can be retried immediately.
const originalSave = backing.get(saveKey);
const blocked = boot('guest', 'farm', false, true);
failWrites = true;
blocked.W.__offlineTest.join();
assert.match(blocked.alerts[0], /Could not save your visit/);
assert.equal(blocked.W.__offlineTest.menu().meta.worlds[0].members.guest, undefined);
assert.equal(backing.get(saveKey), originalSave);
blocked.W.__offlineTest.play();
assert.equal(blocked.profile(), undefined, 'failed join cannot enter the owner world');
failWrites = false;
blocked.W.__offlineTest.join();
assert.equal(getMeta().worlds[0].members.guest.visiting, true);
const visitedSave = backing.get(saveKey);
const visitedMenu = JSON.stringify(blocked.W.__offlineTest.menu().meta);
failWrites = true;
blocked.W.__offlineTest.play();
assert.match(blocked.alerts[1], /Could not save this session/);
assert.equal(blocked.profile(), undefined, 'rejected Play does not dispatch the gameplay startup event');
assert.equal(backing.get(saveKey), visitedSave);
assert.equal(JSON.stringify(blocked.W.__offlineTest.menu().meta), visitedMenu, 'failed Play retains the prior menu snapshot');
failWrites = false;
blocked.W.__offlineTest.play();
assert.equal(blocked.profile().membershipRole, 'visitor');
assert.equal(getMeta().worlds[0].farmhands.length, 0, 'successful retry does not promote a visitor');
assert.equal(getMeta().worlds[0].members.guest.residence, undefined);
backing.set(saveKey, originalSave);
const fresh = boot('guest', 'new', false, true);
fresh.W.__offlineTest.name('Retry Farm');
failWrites = true;
fresh.W.__offlineTest.play();
assert.match(fresh.alerts[0], /Could not save this session/);
assert.equal(fresh.profile(), undefined);
assert.equal(getMeta().worlds.length, 2);
assert.equal(fresh.W.__offlineTest.menu().meta.worlds.length, 2);
assert.equal(fresh.W.__offlineTest.menu().newName, 'Retry Farm', 'retry retains the typed farm name');
failWrites = false;
fresh.W.__offlineTest.play();
assert.equal(fresh.profile().worldLabel, 'Retry Farm');
assert.equal(fresh.profile().membershipRole, 'owner');
assert.equal(getMeta().worlds.length, 3, 'retry creates exactly one world');
backing.set(saveKey, originalSave); // Restore the untouched fixture for the full two-world lifecycle below.

let visitor = boot('guest', 'farm', true);
assert.equal(visitor.ready.membershipRole, 'visitor');
assert.equal(visitor.ready.residence, null);
assert.equal(visitor.W.FarmAccess.hasFarmPermission('plant'), false);
assert.equal(visitor.W.FarmAccess.hasFarmPermission('wagon'), false);
assert.equal(visitor.W.RomanceSystem.askEligibility('free').reason, 'visitor');
assert.equal(visitor.W.RomanceSystem.startDate('free'), false);
assert.equal(visitor.W.RomanceSystem.engage('free'), false);
assert.equal(visitor.W.RomanceSystem.completeWedding('free'), false);
assert.equal(visitor.W.RomanceSystem.commandOptionsFor(visitor.walkers[1]).length, 0);
assert.equal(visitor.W.FarmAccess.addFarmhand('guest', {}).ok, false, 'visitor cannot accept themselves');
let meta = getMeta();
meta.worlds[0].members.guest.npcRelationships.free = { favor: 120, rapport: 8 };
setMeta(meta);

const owner = boot('owner', 'farm');
assert.equal(owner.ready.membershipRole, 'owner');
assert.equal(owner.ready.residence.kind, 'farmhouse');
assert.equal(owner.W.FarmAccess.addFarmhand('third', {}).ok, false, 'unvisited character cannot be accepted');
const preGrant = backing.get(saveKey);
failWrites = true;
assert.equal(owner.W.FarmAccess.addFarmhand('guest', {}).ok, false);
assert.equal(owner.W.FarmAccess.cabinEntitlement('guest'), null);
assert.equal(backing.get(saveKey), preGrant, 'a failed owner acceptance grants no cabin');
failWrites = false;
assert.equal(owner.W.FarmAccess.addFarmhand('guest', {}).ok, true);
assert.equal(owner.W.FarmAccess.addFarmhand('guest', { harvest: true, wagon: true }).ok, true);
assert.equal(getMeta().worlds[0].farmhands.length, 1);
assert.equal(getMeta().worlds[0].members.guest.residence.placement, 'pending');

const hand = boot('guest', 'farm');
assert.equal(hand.ready.membershipRole, 'farmhand');
assert.equal(hand.ready.npcRelationships.free.favor, 120);
assert.equal(hand.ready.npcRelationships.free.rapport, 8);
assert.equal(hand.ready.residence.kind, 'cabin');
assert.equal(hand.W.FarmAccess.hasFarmPermission('plant'), false);
assert.equal(hand.W.FarmAccess.hasFarmPermission('harvest'), true);
assert.equal(hand.W.FarmAccess.hasFarmPermission('wagon'), true, 'latest main wagon grant survives the centralized save-select model');
assert.equal(hand.W.RomanceSystem.askEligibility('taken').reason, 'npc-committed');
assert.equal(hand.W.RomanceSystem.startDate('taken'), false, 'direct start cannot bypass another character’s marriage');
assert.equal(hand.W.RomanceSystem.askEligibility('free').ok, true);
const beforeWheelReads = reads;
for (let i = 0; i < 100; i++) hand.W.RomanceSystem.commandOptionsFor(hand.walkers[1]);
assert.equal(reads, beforeWheelReads, 'repeated command wheel eligibility does not read storage');
const changed = getMeta();
changed.worlds[0].members.owner.romanceState.engagement = { npcId: 'free' };
setMeta(changed);
assert.equal(hand.W.RomanceSystem.startDate('free'), false, 'actual start refreshes reservation after a cached preview');
changed.worlds[0].members.owner.romanceState.engagement = null;
setMeta(changed);
assert.equal(hand.W.RomanceSystem.startDate('free'), true);
assert.equal(hand.W.RomanceSystem.activeDate().npcId, 'free');
assert.equal(hand.W.RomanceSystem.engage('free'), false, 'pending cabin cannot host a marriage yet');
assert.equal(hand.W.RomanceSystem.completeWedding('free'), false);
assert.equal(boot('guest', 'farm').W.RomanceSystem.activeDate().npcId, 'free', 'date saved independently across offline reopens');
assert.equal(boot('guest', 'other').ready.membershipRole, 'owner', 'residency is world-scoped');
assert.equal(boot('guest', 'other').W.RomanceSystem.askEligibility('taken').ok, true, 'NPC commitment is world-scoped');

const membership = owner.W.FarmMembership;
assert.equal(membership.CABIN_SCALE.x, .5);
assert.equal(membership.CABIN_SCALE.z, .5);
assert.equal(membership.CABIN_SCALE.y, 1);
assert.equal(membership.CABIN_SCALE.interior, 1);
for (const id of ['third', 'fourth', 'fifth']) boot(id, 'farm', true);
assert.equal(owner.W.FarmAccess.addFarmhand('third', {}).ok, true);
assert.equal(owner.W.FarmAccess.addFarmhand('fourth', {}).ok, true);
assert.equal(owner.W.FarmAccess.addFarmhand('fifth', {}).ok, false, 'three cabin entitlement limit');
assert.equal(boot('fifth', 'farm').ready.membershipRole, 'visitor');
assert.equal(owner.W.FarmAccess.removeFarmhand('guest').ok, true);
visitor = boot('guest', 'farm');
assert.equal(visitor.ready.membershipRole, 'visitor');
assert.equal(visitor.ready.residence, null);
assert.equal(visitor.W.RomanceSystem.activeDate(), null);
assert.equal(visitor.ready.npcRelationships.free.favor, 120);
// A real placed-cabin record (the geometry/serialization are exercised in test-farmhand-cabins).
const thirdMeta = getMeta();
thirdMeta.worlds[0].members.third.npcFarmPlotState = { work: { energy: { free: 9 }, purse: 7 } };
setMeta(thirdMeta);
backing.set(membership.farmLayoutKey('farm'), JSON.stringify({housePieces:[{homeId:'home:third',stage:'built'}]}));
const resident = boot('third', 'farm');
assert.equal(resident.ready.npcFarmPlotState.work.energy.free, 9, 'work budget is restored through actual save-select');
assert.equal(resident.W.FarmAccess.canStartMarriage(), true);
assert.equal(resident.W.RomanceSystem.startDate('free'), true);
assert.equal(resident.W.RomanceSystem.engage('free'), true);
assert.equal(resident.W.RomanceSystem.completeWedding('free'), true);
const restoredOwner = boot('owner', 'farm');
assert.equal(restoredOwner.W.RomanceSystem.getSpouse().npcId, 'taken');
assert.equal(restoredOwner.W.FarmAccess.otherHouseholdNpc('free').household.homeId, 'home:third');
assert.equal(restoredOwner.W.RomanceSystem.askEligibility('free').reason, 'npc-committed');
const beforeIndexReads = reads;
for(let i=0;i<100;i++) restoredOwner.W.FarmAccess.otherHouseholdNpc('free');
assert.equal(reads,beforeIndexReads,'inactive household scheduling indexes once, not on each lookup');
assert.equal(boot('third', 'farm').W.RomanceSystem.getSpouse().npcId, 'free');
assert.equal(boot('third', 'other', true).W.FarmAccess.otherHouseholdNpc('free'), null, 'household index is world-scoped');
console.log('Offline visitor → accepted farmhand → character switch, placed cabin marriage, relationship exclusivity and residence entitlements pass.');
