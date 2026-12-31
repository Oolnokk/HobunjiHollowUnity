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
let newcomerArrived = false, currentArea = 'town'; // Watchhouse official follows the real arrival and physical location rules.
const clock = { day: 7, hour: 12 }; // Shared represented time across local character switches.
let reads = 0; // Prove command wheel eligibility avoids repeated world-meta parsing.
const localStorage = { getItem: key => { if (key === saveKey) reads++; return backing.get(key) ?? null; }, setItem: (key, value) => { if (key === saveKey && failWrites) throw Error('QuotaExceededError'); backing.set(key, String(value)); } };

function boot(characterId, worldId, join = false, deferPlay = false) {
  let ready;
  const alerts = []; // Browser-facing failure feedback captured without a console.
  const W = { FarmWorldSettings: { normalize: () => ({}), randomName: () => 'Generated Farm', initializeWorld: world => world }, CalendarSystem: { getHour: () => clock.hour, getRawDay: () => clock.day },
    NpcFavorBalance: { relationshipHeartsForNpc: () => 10 }, NewcomerArrival:{introduced:()=>newcomerArrived} };
  const context = vm.createContext({ window: W, localStorage, console, setTimeout() {}, setInterval: () => 1,
    document: { dispatchEvent: event => { ready = event.detail; } }, alert: message => alerts.push(message),
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
  });
  const load = path => vm.runInContext(read(path), context, { filename: path });
  load('docs/js/farm-membership.js');
  load('docs/js/farm-access.js');
  load('docs/js/world-meta-store.js');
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
  W.__hobunjiGameStarted = true;
  W.__hobunjiPlayerProfile = ready;
  W.FarmAccess.init({ getWorldId: () => ready.worldId, getPlayerData: () => ready, getCurrentArea:()=>currentArea });
  W.HousePieces = { cabinForHome: id => JSON.parse(backing.get(W.FarmMembership.farmLayoutKey(worldId)) || '{}').housePieces?.find(piece => piece.homeId === id) || null };
  load('docs/js/romance-system.js');
  const walkers = ['taken', 'free'].map(id => ({ rec: { id, name: id, relationship: { canDate: true } }, area: 'town' }));
  W.RomanceSystem.init({ npcWalkers: walkers, getNpcRecord: id => walkers.find(w => w.rec.id === id)?.rec,
    saveMemberWorldData() {
      const meta = getMeta();
      meta.worlds.find(w => w.id === worldId).members[characterId].romanceState = W.RomanceSystem.serialize();
      localStorage.setItem(saveKey,JSON.stringify(meta));
    },
    commitWeddingFamily(npcId) {
      const meta = getMeta(), world = meta.worlds.find(entry => entry.id === worldId);
      world.members[characterId].romanceState = W.RomanceSystem.serialize();
      const result = W.FarmMembership.stageRemarriage(world,characterId,npcId,W.FarmMembership.absoluteHour());
      if (result.ok) localStorage.setItem(saveKey,JSON.stringify(meta));
      return result;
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
clock.hour = 23;
assert.equal(hand.W.RomanceSystem.startDate('free'), true);
assert.equal(hand.W.RomanceSystem.activeDate().npcId, 'free');
assert.equal(hand.W.RomanceSystem.engage('free'), false, 'pending cabin cannot host a marriage yet');
assert.equal(hand.W.RomanceSystem.completeWedding('free'), false);
assert.equal(boot('guest', 'farm').W.RomanceSystem.activeDate().npcId, 'free', 'date saved independently across offline reopens');
assert.equal(boot('guest', 'other').ready.membershipRole, 'owner', 'residency is world-scoped');
assert.equal(boot('guest', 'other').W.FarmAccess.npcReservedByOther('taken'), false, 'NPC commitment is world-scoped');
// Switch away mid-date: no simulated companion, but the NPC is reserved only
// until the actual deadline. The raw day does not roll over at civil midnight.
clock.hour = 1.5;
const resumed = boot('guest', 'farm');
assert.equal(resumed.W.RomanceSystem.dateHoursLeft(), 1.5);
let datingOwner = boot('owner', 'farm');
assert.equal(datingOwner.W.RomanceSystem.activeDate(), null);
assert.equal(datingOwner.W.FarmAccess.npcReservedByOther('free'), true);
assert.equal(datingOwner.W.RomanceSystem.startDate('free'), false);
const beforeExpiryReads = reads;
for (let i = 0; i < 100; i++) datingOwner.W.FarmAccess.expireInactiveDates();
assert.equal(reads, beforeExpiryReads, 'inactive timer checks are cached and do not poll storage');
clock.hour = 3;
assert.equal(datingOwner.W.FarmAccess.npcReservedByOther('free'), false, 'release at the exact fractional clock deadline');
const dateMeta = backing.get(saveKey);
failWrites = true;
datingOwner.W.FarmAccess.expireInactiveDates();
assert.equal(backing.get(saveKey), dateMeta, 'failed detached expiry preserves the canonical save');
failWrites = false;
clock.hour = 3.2;
datingOwner.W.FarmAccess.expireInactiveDates();
const ended = getMeta().worlds[0].members.guest;
assert.equal(ended.romanceState.date, null);
assert.equal(ended.romanceState.dateCounts.free, 1);
assert.equal(ended.npcRelationships.free.romance, JSON.parse(dateMeta).worlds[0].members.guest.npcRelationships.free.romance, 'no absent date rewards or penalties');
datingOwner.W.FarmAccess.expireInactiveDates();
assert.equal(getMeta().worlds[0].members.guest.romanceState.dateCounts.free, 1, 'settled once');
assert.equal(boot('guest', 'farm').W.RomanceSystem.activeDate(), null);
// A legacy pre-dawn date used the previous raw day plus a wrapped civil hour.
const legacy = getMeta(), guestState = legacy.worlds[0].members.guest.romanceState;
guestState.date = { npcId: 'free', startHour: 7 * 24 + 3, endHour: 7 * 24 + 7 };
legacy.worlds[0].calendar = { day: 8, time01: 1 / 24 }; // 07:00 next raw day, exactly four elapsed hours.
setMeta(legacy);
clock.day = 8; clock.hour = 7;
assert.equal(boot('guest', 'farm').W.RomanceSystem.activeDate(), null);
assert.equal(getMeta().worlds[0].members.guest.romanceState.dateCounts.free, 2, 'play handoff durably settles a legacy date before gameplay');
clock.day = 8; clock.hour = 12;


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

// Cabin ownership is independent of its physical home ID. Exercise the
// staged watchhouse plumbing without enabling eviction before custody and
// remarriage are ready. No layout object (including furniture) is rewritten.
const cabinWorld = {ownerCharacterId:'owner', farmhands:[{characterId:'a',permissions:{}},{characterId:'b',permissions:{}}],members:{a:{},b:{}}};
const aHome = membership.ensureResidence(cabinWorld,'a',()=>({}));
const bHome = membership.ensureResidence(cabinWorld,'b',()=>({}));
const preserveLayout = {housePieces:[{id:'cabin:'+aHome.id, homeId:aHome.id, stage:'built',cabinSlot:0},{id:'room-2',homeId:aHome.id}],interiorFurniture:[{id:'kept-bed',homeId:aHome.id},{id:'kept-chair',homeId:aHome.id}]};
const beforeLayout = JSON.stringify(preserveLayout);
assert.equal(membership.unassignResidence(cabinWorld,'a',null).ok,false,'unavailable layout cannot detach a possibly placed house');
assert.equal(membership.unassignResidence(cabinWorld,'a',preserveLayout).vacantHomeId,aHome.id);
assert.equal(cabinWorld.members.a.residence,undefined);
assert.equal(cabinWorld.vacantCabins[0].id,aHome.id);
assert.notEqual(membership.ensureResidence(cabinWorld,'a',()=>({})).id,aHome.id,'returning hand cannot silently reclaim vacant cabin');
assert.equal(membership.assignVacantResidence(cabinWorld,'b',aHome.id,preserveLayout).ok,true);
assert.equal(cabinWorld.members.b.residence.id,aHome.id);
assert.notEqual(cabinWorld.members.a.residence.id,aHome.id);
assert.equal(cabinWorld.vacantCabins.length,0);
assert.equal(membership.assignVacantResidence(cabinWorld,'a',aHome.id,preserveLayout).ok,false);
assert.equal(JSON.stringify(preserveLayout),beforeLayout,'cabin footprint, all rooms and furnishings remain untouched');
assert.notEqual(bHome.id,cabinWorld.members.b.residence.id);
console.log('Vacant cabin metadata foundation: secure unique home IDs, explicit reassignment, no changes to physical layout or furnishings.');

// Full detached save transition using the shipping Play, owner-action,
// reservation and wedding APIs. Keep the physical cabin bytes identical.
const departureFixture = {characters:['owner','guest','third'].map(person),worlds:[{
  id:'farm',label:'Hollow',ownerCharacterId:'owner',calendar:{day:20,time01:.25},
  farmhands:[{characterId:'guest',permissions:{plant:true}}],members:{
    owner:{npcRelationships:{},romanceState:{}}, third:{visiting:true,npcRelationships:{},romanceState:{}},
    guest:{npcRelationships:{},residence:{id:'home:guest',kind:'cabin',placement:'placed'},romanceState:{
      spouse:{npcId:'free',marriedRawDay:2},family:{children:[{id:'kid-old',name:'Old Child',otherParentId:'free',origin:'birth',bornRawDay:1,basketId:'original-basket',vatId:'vat-old',followPlayer:true}]},
    }},
  }}]};
const savedWorld = () => getMeta().worlds[0];
const placedLayout = JSON.stringify({housePieces:[{id:'cabin:home:guest',homeId:'home:guest',stage:'built'}],interiorFurniture:[{id:'original-basket',homeId:'home:guest'}]});
function resetDepartureFixture() {
  setMeta(JSON.parse(JSON.stringify(departureFixture)));
  backing.set(membership.farmLayoutKey('farm'),placedLayout);
  clock.day=20;clock.hour=12;newcomerArrived=false;currentArea='town';
}
resetDepartureFixture();
const spear={rec:{id:'spearhead_unumanuk'},area:'town'};
const namui={rec:{id:'namui_u_hakaru'},area:'map_i_watchhouse'};
let reportOwner=boot('owner','farm');
assert.equal(reportOwner.W.FarmAccess.watchhouseOptions(spear).length,1);
assert.equal(reportOwner.W.FarmAccess.declareDeparture(namui,'guest','missing').ok,false);
assert.equal(boot('third','farm').W.FarmAccess.declareDeparture(spear,'guest','missing').ok,false,'even real official cannot authorize a visitor');
const originalReport=backing.get(saveKey);
failWrites=true;
assert.equal(reportOwner.W.FarmAccess.declareDeparture(spear,'guest','evicted').ok,false);
assert.equal(backing.get(saveKey),originalReport);
failWrites=false;
assert.equal(reportOwner.W.FarmAccess.declareDeparture(spear,'guest','evicted').ok,true);
assert.equal(savedWorld().members.guest.departure.status,'evicted');
assert.equal(savedWorld().farmhands.length,0);
assert.equal(savedWorld().members.guest.romanceState.spouse,null);
assert.equal(savedWorld().members.guest.displacedHousehold.spouse.npcId,'free');
assert.equal(savedWorld().vacantCabins[0].id,'home:guest');
assert.equal(backing.get(membership.farmLayoutKey('farm')),placedLayout);
assert.equal(reportOwner.W.FarmAccess.npcReservedByOther('free',true),true,'evicted partner remains married');
assert.equal(reportOwner.W.FarmAccess.otherHouseholdNpc('free'),null,'town spouse is not an inactive farm worker');
assert.equal(reportOwner.W.FarmAccess.displacedHouseholdNpc('kid-old').child.id,'kid-old');
assert.equal(reportOwner.W.FarmAccess.projectedChildNpc('kid-old').child.vatId,null);
newcomerArrived=true;
assert.equal(reportOwner.W.FarmAccess.watchhouseOptions(spear).length,0);
currentArea='town';
assert.equal(reportOwner.W.FarmAccess.declareDeparture(namui,'guest','missing').ok,false);
currentArea='map_i_watchhouse';
assert.equal(reportOwner.W.FarmAccess.declareDeparture(namui,'guest','missing').ok,true,'evicted spouse opens up only through proper report');
assert.equal(reportOwner.W.FarmAccess.npcReservedByOther('free',true),false);
assert.equal(reportOwner.W.FarmAccess.addFarmhand('guest',{}).ok,false,'missing player cannot be accepted before returning');
assert.equal(reportOwner.W.RomanceSystem.startDate('free'),true);
assert.equal(reportOwner.W.RomanceSystem.engage('free'),true);
// Before remarriage, the missing person returns. No phantom transition on failed Play.
const pendingReturn=boot('guest','farm',false,true), beforeReturn=backing.get(saveKey);
failWrites=true;
pendingReturn.W.__offlineTest.play();
assert.equal(pendingReturn.profile(),undefined);
assert.equal(backing.get(saveKey),beforeReturn);
failWrites=false;
const returned=boot('guest','farm');
assert.equal(returned.ready.membershipRole,'visitor');
assert.equal(returned.ready.displacedMarriage,true);
assert.equal(savedWorld().members.guest.departure.status,'returned');
assert.equal(savedWorld().members.owner.romanceState.engagement,null,'return before wedding cancels intervening engagement');
assert.equal(returned.W.FarmAccess.canRomance(),false);
assert.match(returned.W.FarmAccess.reunionTreeFor({id:'free'}).nodes[0].text,/You're alive/);
assert.ok(returned.W.FarmAccess.reunionTreeFor({id:'kid-old'}));
reportOwner=boot('owner','farm');
assert.equal(reportOwner.W.FarmAccess.npcReservedByOther('free'),true);
assert.equal(reportOwner.W.FarmAccess.declareDeparture(namui,'guest','missing').ok,true,'returned visitor can be redeclared missing');
assert.equal(reportOwner.W.FarmAccess.npcReservedByOther('free'),false);
assert.equal(reportOwner.W.RomanceSystem.engage('free'),true);
const beforeMarriage=backing.get(saveKey);
failWrites=true;
assert.equal(reportOwner.W.RomanceSystem.completeWedding('free'),false);
assert.equal(reportOwner.W.RomanceSystem.getSpouse(),null);
assert.equal(backing.get(saveKey),beforeMarriage);
failWrites=false;
assert.equal(reportOwner.W.RomanceSystem.completeWedding('free'),true);
const adoptedChild=savedWorld().members.owner.romanceState.family.children[0];
assert.equal(adoptedChild.id,'kid-old');
assert.equal(adoptedChild.name,'Old Child');
assert.equal(adoptedChild.bornRawDay,1);
assert.equal(adoptedChild.originalParentCharacterId,'guest');
assert.equal(adoptedChild.adoptedByCharacterIds[0],'owner');
assert.equal(adoptedChild.basketId,null);
assert.equal(savedWorld().members.guest.displacedHousehold,undefined);
assert.equal(savedWorld().members.guest.departure.remarriedTo,'owner');
assert.equal(backing.get(membership.farmLayoutKey('farm')),placedLayout,'the former nursery furnishing and cabin remain intact');
const remarriedReturn=boot('guest','farm');
assert.match(remarriedReturn.W.FarmAccess.reunionTreeFor({id:'free'}).nodes[0].text,/moved on/);
assert.ok(remarriedReturn.W.FarmAccess.reunionTreeFor({id:'kid-old'}));
assert.equal(remarriedReturn.ready.membershipRole,'visitor');
assert.equal(remarriedReturn.ready.displacedMarriage,false);
assert.equal(boot('owner','farm').W.RomanceSystem.serialize().family.children.length,1,'adoptive family remains after character switches');

// No remarriage: reaccept and assign the original intact cabin explicitly.
resetDepartureFixture();
reportOwner=boot('owner','farm');
assert.equal(reportOwner.W.FarmAccess.declareDeparture(spear,'guest','missing').ok,true);
boot('guest','farm');
reportOwner=boot('owner','farm');
assert.equal(reportOwner.W.FarmAccess.addFarmhand('guest',{}).ok,true);
assert.notEqual(savedWorld().members.guest.residence.id,'home:guest');
assert.equal(boot('guest','farm').ready.displacedMarriage,true,'accepted without a built home cannot yet move the family');
assert.equal(reportOwner.W.FarmAccess.assignVacantCabin('guest','home:guest').ok,true);
const rehoused=boot('guest','farm');
assert.equal(rehoused.ready.membershipRole,'farmhand');
assert.equal(rehoused.ready.displacedMarriage,false);
assert.equal(rehoused.W.RomanceSystem.getSpouse().npcId,'free');
assert.equal(rehoused.W.RomanceSystem.serialize().family.children[0].id,'kid-old');
assert.equal(savedWorld().members.guest.displacedHousehold,undefined);
assert.equal(savedWorld().vacantCabins.length,0);
assert.equal(backing.get(membership.farmLayoutKey('farm')),placedLayout);
console.log('Watchhouse authority, eviction versus missing, failed writes, return and redeclaration, atomic remarriage/adoption and explicit cabin reassignment passed.');

// Abrupt interruption after layout demolition but before metadata cleanup:
// successful Play reconciles the receipt with return, never erases the family.
resetDepartureFixture();
reportOwner=boot('owner','farm');
assert.equal(reportOwner.W.FarmAccess.declareDeparture(spear,'guest','missing').ok,true);
backing.set(membership.farmLayoutKey('farm'),JSON.stringify({version:3,housePieces:[],demolishedCabins:['home:guest']}));
const beforeCleanup=backing.get(saveKey);
const pendingCleanup=boot('guest','farm',false,true);
failWrites=true;
pendingCleanup.W.__offlineTest.play();
assert.equal(pendingCleanup.profile(),undefined);
assert.equal(backing.get(saveKey),beforeCleanup,'failed Play cannot retire the cabin or return the player');
failWrites=false;
const afterDemolition=boot('guest','farm');
assert.equal(afterDemolition.ready.membershipRole,'visitor');
assert.equal(savedWorld().vacantCabins.length,0);
assert.deepEqual(savedWorld().retiredCabinIds,['home:guest']);
assert.equal(savedWorld().members.guest.displacedHousehold.family.children[0].id,'kid-old');
reportOwner=boot('owner','farm');
assert.equal(reportOwner.W.FarmAccess.addFarmhand('guest',{}).ok,true);
assert.equal(savedWorld().members.guest.residence.id,'home:guest:2');
assert.equal(boot('guest','farm').ready.displacedMarriage,true,'destroyed home cannot rehouse a family');
backing.set(membership.farmLayoutKey('farm'),JSON.stringify({version:3,housePieces:[{id:'cabin:home:guest:2',homeId:'home:guest:2',stage:'built'}],demolishedCabins:['home:guest']}));
const newHome=boot('guest','farm');
assert.equal(newHome.ready.displacedMarriage,false);
assert.equal(newHome.W.RomanceSystem.serialize().family.children[0].id,'kid-old');
assert.notEqual(newHome.W.RomanceSystem.serialize().family.children[0].basketId,'original-basket');
console.log('Demolition receipt reconciles on actual Play; failed handoff, family continuity and new home identity passed.');
