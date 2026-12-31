'use strict';
// Real detached metadata transactions, shared family plan, nursery fixture placement and local saves.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const home = 'home:hand', adoptionHome = 'home:adopt', missingHome = 'home:missing';
const person = (id, speciesId, gender) => ({id, appearance:{speciesId, gender, bodyColors:{A:{h:10,s:.5,v:.5}}}});
const resident = (id, spouseId, homeId) => ({ ...(homeId ? {residence:{id:homeId,kind:'cabin'}} : {}),
  romanceState:{spouse:{npcId:spouseId,marriedRawDay:0},family:{children:[]}} });
const chars = [person('owner','mao-ao','male'),person('hand','kenkari','female'),person('adopt','mao-ao','female'),
  person('missing','mao-ao','male'),person('visitor','baruhii','male')];
let raw = JSON.stringify({characters:chars,worlds:[{id:'world',ownerCharacterId:'owner',
  farmhands:[{characterId:'hand',permissions:{}},{characterId:'adopt',permissions:{}},{characterId:'missing',permissions:{}}],
  members:{owner:resident('owner','ownerSpouse',null),hand:resident('hand','handSpouse',home),
    adopt:resident('adopt','adoptSpouse',adoptionHome),missing:resident('missing','missingSpouse',missingHome),
    visitor:resident('visitor','visitorSpouse',null)}}]});
const world=()=>JSON.parse(raw).worlds[0];
const saved=id=>world().members[id].romanceState.family;
const plan=id=>saved(id).pregnancy;
const npcs = {
  ownerSpouse:person('ownerSpouse','mao-ao','female'),handSpouse:person('handSpouse','kenkari','male'),
  adoptSpouse:person('adoptSpouse','mao-ao','female'),missingSpouse:person('missingSpouse','mao-ao','female'),
  visitorSpouse:person('visitorSpouse','baruhii','female'),
};
let day=84, hour=6, failMeta=false, failLayout=false, cloudGuest=false, sent=0, writes=0;
const houses=[{id:'owner-room',homeId:null,stage:'built',col:0,row:0,w:4,h:4},
  {id:'hand-room',homeId:home,stage:'built',col:0,row:100,w:4,h:4},
  {id:'adopt-room',homeId:adoptionHome,stage:'built',col:0,row:200,w:4,h:4}];
let layout=houses.map(room=>({id:'bed:'+room.id,key:'basicBed',area:'interior',col:1,row:room.row+1,homeId:room.homeId}));
const clone=value=>JSON.parse(JSON.stringify(value));
const roomAt=(c,r)=>houses.find(h=>c>=h.col&&c<h.col+h.w&&r>=h.row&&r<h.row+h.h);
function session(id) {
  const m=world().members[id];
  const profile={characterId:id,worldId:'world',appearance:chars.find(c=>c.id===id).appearance,
    isWorldOwner:id==='owner',membershipRole:id==='owner'?'owner':id==='visitor'?'visitor':'farmhand',
    residence:m.residence,farmhandPermissions:{}};
  const furniture=clone(layout); // Layout is reloaded independently, as in the real game.
  let area='town', position={x:1,z:1};
  const trees=new Map(), walkers=[], graph=[{type:'friend',members:['authored1','authored2']}];
  let invalidations=0;
  const W={SCRATCHBONES_CONFIG:{game:{socialRelationships:{relationships:graph}}},
    NpcSocialSeating:{invalidateRelationships(){invalidations++;}},DialogueContent:{registerTreeProvider(id,fn){trees.set(id,fn);}},
    __hobunjiGameStarted:true,__hobunjiPlayerProfile:profile,CalendarSystem:{getRawDay:()=>day,getHour:()=>hour,getClockAuthority:()=>cloudGuest?'guest':'local'},
    HousePieces:{cabinForHome:id=>houses.find(h=>h.homeId===id)},addEventListener(){},
    MailDelivery:{registerSeries(){},sendSeries(){sent++;return {ok:true};}},
    FarmEditor:{saveFarmLayout(){if(failLayout)return false;layout=furniture.map(({mesh,...f})=>f);return true;}}};
  const ctx=vm.createContext({window:W,console,Date,Math,performance:{now:()=>0},setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,
    localStorage:{getItem:key=>key==='hobunjiSaveMeta'?raw:null,setItem(key,value){assert.equal(key,'hobunjiSaveMeta');if(failMeta)throw Error('quota');raw=value;writes++;}},
    document:{getElementById:()=>null},housePieces:houses,interiorFurnitureObjects:furniture,
    DECORATIVE_FURNITURE_DEFS:{babyBasket:{fixture:true}},_interiorExitTiles:new Set(),interiorRoomRect:p=>p,
    furnitureHomeId:o=>o.homeId,canPlaceDecorativeFurnitureAt:(c,r)=>!furniture.some(f=>f.col===c&&f.row===r),
    makeDecorativeFurnitureMesh:()=>({mesh:{}}),interiorScene:{},furnitureOwnerFields:(c,r)=>({homeId:roomAt(c,r).homeId}),
    disposeDecorativeFurniture:o=>furniture.splice(furniture.indexOf(o),1),recoverFurnitureInInteriorRect(){throw Error('must not displace absent resident furniture');}});
  const script=fs.readFileSync('docs/game.js','utf8');
  const source=script.slice(script.indexOf('      function placeInteriorFixtureFurniture('),script.indexOf('      function seedCabinBed('));
  const fixture=vm.runInContext(source+'\n({placeInteriorFixture:placeInteriorFixtureFurniture,reconcileOfflineBabyBasket});',ctx);
  for(const file of ['docs/config/romance-config.js','docs/config/romance-family-reproduction.js',...['farm-membership','farm-access','world-meta-store','romance-family','romance-system','family-baby-care'].map(f=>'docs/js/'+f+'.js')])
    vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
  W.FarmAccess.init({getWorldId:()=>profile.worldId,getPlayerData:()=>profile});
  W.RomanceSystem.init({npcWalkers:walkers,getNpcRecord:id=>npcs[id],getCurrentArea:()=>area,
    getPlayerTilePosition:()=>position,spawnNpcRecord(rec,target){walkers.push({rec,area:target.area,root:{position:{x:target.c,z:target.r}}});return Promise.resolve(walkers.at(-1));},getInteriorFurniture:(target=W.FarmAccess.householdHomeId())=>furniture.filter(f=>f.homeId===target),
    homeAtInteriorCell:(c,r)=>roomAt(c,r)?.homeId ?? null,furniture:fixture,
    despawnNpcWalker(walker){const i=walkers.indexOf(walker);if(i>=0)walkers.splice(i,1);},
    saveMemberWorldData(){const meta=JSON.parse(raw);meta.worlds[0].members[id].romanceState=W.RomanceSystem.serialize();raw=JSON.stringify(meta);},
    showToast(){}});
  W.RomanceSystem.restore(id==='visitor'?null:m.romanceState);
  W.installSchedule=()=>{ // Real station/timing resolver, without constructing unobserved buildings.
    vm.runInContext(fs.readFileSync('docs/js/npc-scheduling.js','utf8'),ctx,{filename:'npc-scheduling.js'});
    W.CalendarSystem.currentWeekdayName=()=> 'Anan';
    W.NpcScheduling.init({npcWalkers:walkers,getCurrentArea:()=>area,getSharedSchedules:()=>[],getWorldNpcPaths:()=>[],
      normalizeNpcArea:a=>a==='map_hobunji_town'?'town':a,isBuildingArea:a=>a.startsWith('map_i_'),buildingScenes:new Map(),
      loadBuildingScene(){throw Error('displaced family must not warm unobserved rooms');}});
    return W.NpcScheduling;
  };
  W.fixture=furniture;
  W.social={trees,walkers,graph,invalidations:()=>invalidations,observe(next,pos){area=next;position=pos;}};
  return W;
}
const edge=(W,d,h,source='natural')=>{day=d;hour=h;W.RomanceFamily.onInactiveClockHour({day,hour,isMorning:h===6,source});};
let W=session('visitor');
assert.equal(W.FarmAccess.otherHouseholds().length,4);
failMeta=true;edge(W,84,6);failMeta=false;
assert.equal(plan('hand'),undefined);
assert.equal(W.fixture.length,3);
assert.equal(W.RomanceFamily.snapshot().inactiveLifecycle.ok,false);
edge(W,84,7);
assert.equal(plan('hand').kind,'player_egg');
assert.equal(plan('hand').announced,true);
assert.equal(plan('owner').kind,'spouse_live');
assert.equal(plan('adopt').kind,'adoption');
assert.equal(saved('adopt').adoptionMailOutbox.length,1);
assert.equal(sent,0,'never send adoption mail into a visitor’s inbox');
assert.equal(plan('missing'),undefined,'unbuilt cabin has no simulated pregnancy');
assert.equal(plan('visitor'),undefined,'visitor does not gain family simulation');
assert.equal(W.FarmAccess.otherHouseholdNpc('handSpouse').household.romance.family.pregnancy.announced,true,'saved roster refreshed after commit');
const before=writes;edge(W,84,6);assert.equal(writes,before,'replayed morning does not rewrite identical family data');
assert.equal(saved('adopt').adoptionMailOutbox.length,1);
console.log('Inactive announcements and adoption mail: atomic, member-specific, visitor and unbuilt cabin excluded.');
// The active owner's overdue birth is not simulated by the inactive handler.
W=session('owner');cloudGuest=true;edge(W,112,6,'sleep');cloudGuest=false;
assert.equal(plan('hand').born,false,'network guest cannot advance household state');
failMeta=true;edge(W,112,6,'sleep');failMeta=false;
assert.equal(saved('hand').children.length,0);
assert.equal(layout.filter(f=>f.key==='babyBasket').length,0);
failLayout=true;edge(W,112,7,'sleep');failLayout=false;
let handBaby=saved('hand').children[0];
assert.equal(handBaby.origin,'egg');assert.equal(handBaby.speciesId,'kenkari');assert.equal(handBaby.bornRawDay,112);
assert.equal(saved('hand').pendingBaby.childId,handBaby.id);
assert.equal(plan('owner').born,false,'active character still needs their own real bed sleep');
assert.ok(!saved('adopt').pendingAdoption,'no offline adoption consent');
assert.ok(!saved('adopt').pendingBaby);
assert.equal(layout.filter(f=>f.key==='babyBasket').length,0,'layout failure is independent from paid family record');
assert.equal(W.fixture.filter(f=>f.key==='babyBasket').length,1);
assert.equal(W.fixture.find(f=>f.id===handBaby.basketId).homeId,home);
assert.equal(W.RomanceFamily.snapshot().inactiveLifecycle.nurseryLayoutPending,true);
W=session('visitor');
edge(W,112,8);
assert.equal(layout.filter(f=>f.key==='babyBasket').length,1,'first clock edge after reload restores the exact derived basket');
assert.equal(layout.find(f=>f.key==='babyBasket').id,handBaby.basketId);
assert.equal(saved('hand').children.length,1);
assert.equal(plan('owner').born,false,'a non-morning switch never invents another simulated night');
const ownerBed=layout.find(f=>f.homeId===null&&f.key==='basicBed');
layout=layout.filter(f=>f.id!==ownerBed.id);
W=session('visitor');edge(W,113,6,'wait');
assert.equal(plan('owner').born,false,'an absent resident still needs a bed in their own home');
layout.push(ownerBed);
W=session('visitor');edge(W,114,6,'wait');assert.equal(saved('owner').children[0].bornRawDay,114);
assert.equal(layout.filter(f=>f.key==='babyBasket').length,2);
assert.equal(layout.find(f=>f.id===saved('owner').children[0].basketId).homeId,null,'owner nursery stays in the farmhouse');
assert.equal(saved('hand').children[0].id,handBaby.id);
const nursery=W.FamilyBabyCare.offlineSpouseTarget(npcs.handSpouse,W.FarmAccess.otherHouseholdNpc('handSpouse').household,19);
assert.equal(nursery.activity,'caring for the baby');
assert.equal(nursery.r>=100&&nursery.r<104,true);
assert.equal(W.FamilyBabyCare.offlineSpouseTarget(npcs.handSpouse,W.FarmAccess.otherHouseholdNpc('handSpouse').household,12),null);
console.log('Inactive biological birth: correct date/parent identity, safe layout retry, active exclusion, real nursery placement and care target.');
// Child grows while unnamed: the nursery is retired without taking any other furniture.
day=140;hour=6;edge(W,140,6);
assert.equal(W.RomanceFamily._test.phaseOf(saved('hand').children[0]),'toddler');
assert.equal(layout.some(f=>f.id===handBaby.basketId),false);
assert.equal(layout.some(f=>f.id===saved('owner').children[0].basketId),true);
W=session('hand');
const f=W.RomanceFamily._test.getFamily();
const baby=f.pendingBaby;
assert.equal(baby.childId,handBaby.id);
assert.equal(W.RomanceFamily._test.finishPendingBaby(baby,'Hatched Name'),true);
assert.equal(saved('hand').children.length,1);
assert.equal(saved('hand').children[0].name,'Hatched Name');
assert.equal(saved('hand').children[0].bornRawDay,112);
assert.equal(saved('hand').children[0].id,handBaby.id);
assert.equal(saved('hand').pendingBaby,null);
assert.equal(plan('hand').awaitingChild,false);
assert.equal(W.RomanceFamily._test.finishPendingBaby(baby,'Duplicate'),false);
assert.equal(layout.filter(f=>f.homeId===home&&f.key==='babyBasket').length,0,'late naming never creates a cradle for a toddler');
assert.equal(saved('owner').pendingBaby.childId,saved('owner').children[0].id);
assert.equal(sent,0,'no unrelated member mail was sent on returning to the hand');
console.log('Late naming keeps the same child/age and independent household. Inactive newborn growth removes the precise basket.');

// The queued letter is dispatched only when the adoption household is loaded.
W=session('adopt');W.RomanceFamily.tick();
assert.equal(sent,1);
assert.equal(saved('adopt').adoptionMailOutbox.length,0);
assert.ok(!saved('adopt').pendingAdoption,'loading a character does not manufacture consent');
assert.ok(!saved('adopt').pendingBaby);
W.RomanceFamily.tick();assert.equal(sent,1);
console.log('Adoption letter dispatch belongs only to the adopting member and is not repeated.');
// If the actual adoption doorstep visit completed before a switch, only
// naming remains. Its already chosen child must not be regenerated.
const accepted=JSON.parse(raw);
const acceptedFamily=accepted.worlds[0].members.adopt.romanceState.family;
acceptedFamily.pregnancy.born=true;acceptedFamily.pregnancy.awaitingChild=true;
acceptedFamily.pendingBaby={speciesId:'kenkari',gender:'female',bodyColors:{A:{h:47,s:.2,v:.1}},
  origin:'adopted',otherParentId:'adoptSpouse',bornRawDay:day};
raw=JSON.stringify(accepted);
W=session('visitor');edge(W,day,10);
const adopted=saved('adopt').children[0];
assert.equal(adopted.origin,'adopted');assert.equal(adopted.speciesId,'kenkari');
assert.equal(adopted.bodyColors.A.h,47);assert.equal(adopted.bornRawDay,day);
assert.equal(saved('adopt').pendingBaby.childId,adopted.id);
assert.equal(layout.find(o=>o.id===adopted.basketId).homeId,adoptionHome);
W=session('adopt');
assert.equal(W.RomanceFamily._test.finishPendingBaby(W.RomanceFamily._test.getFamily().pendingBaby,'Adopted Name'),true);
assert.equal(saved('adopt').children.length,1);
assert.equal(saved('adopt').children[0].id,adopted.id);
assert.equal(saved('adopt').children[0].name,'Adopted Name');
console.log('An accepted adoption awaiting naming also preserves its chosen appearance, date and exact cabin fixture.');

// Social links are ordinary NPC graph edges, not player-relative romances or duplicated saved family state.
const familyMeta=JSON.parse(raw);
const sibling={...familyMeta.worlds[0].members.hand.romanceState.family.children[0],id:'sibling',name:'Sibling'};
familyMeta.worlds[0].members.hand.romanceState.family.children.push(sibling);
familyMeta.worlds[0].members.missing.romanceState.family.children.push({...sibling,id:'unbuilt-child',otherParentId:'missingSpouse'});
raw=JSON.stringify(familyMeta);
W=session('owner');
const graph=W.social.graph;
const kin=(...ids)=>graph.some(link=>link.type==='family'&&ids.every(id=>link.members.includes(id)));
assert.ok(kin(handBaby.id,'handSpouse'),'inactive NPC parent link');
assert.ok(kin(handBaby.id,'sibling'),'inactive siblings are kin');
assert.ok(!kin(handBaby.id,adopted.id),'unrelated households are not siblings');
assert.ok(!kin('unbuilt-child','missingSpouse'),'unbuilt home excluded');
const length=graph.length, invalidations=W.social.invalidations();
for(let i=0;i<100;i++) W.RomanceFamily._test.syncChildFriendships();
assert.equal(graph.length,length);
assert.equal(W.social.invalidations(),invalidations,'steady state must not rebuild graph');
day=141;hour=22;W.social.observe('interior',{x:1,z:101});
W.RomanceFamily._test.updateOfflineChildren();
assert.ok(W.social.walkers.some(w=>w.rec.id===handBaby.id&&w.rec.homeId===home));
assert.ok(!W.social.walkers.some(w=>w.rec.id===adopted.id),'unobserved cabin does not spawn child rig');
const provider=W.social.trees.get(handBaby.id);
assert.ok(provider,'visited child has actual interaction dialogue');
for(let i=0;i<4;i++){day=141+i;assert.doesNotMatch(provider().nodes[0].text,/Da!|Papa|Mama|just like you/);}
const renamed=JSON.parse(raw);
renamed.worlds[0].members.hand.romanceState.family.children[0].name='New Name';
raw=JSON.stringify(renamed);
W.FarmAccess.invalidateOtherHouseholds();
assert.equal(provider().label,'New Name','dialogue resolves live roster after cache invalidation');
W.RomanceFamily._test.syncChildFriendships();
assert.equal(graph.length,length);
assert.equal(graph.filter(link=>link.members.includes('authored1')).length,1,'authored graph survives rebuild');
W=session('hand');
assert.ok(W.social.graph.some(link=>link.type==='family'&&link.members.includes(handBaby.id)&&link.members.includes('sibling')));
assert.equal(W.social.trees.get(handBaby.id)().label,'New Name');
console.log('Inactive child visit dialogue, parent/sibling kinship, no unrelated/dangling kinship, cache stability and role switch: passed.');

// A spouse's adopted children occupy the same six slots as biological
// children. Use the real detached lifecycle, including a stale legacy plan.
const capacity = world();
const capacityRomance = capacity.members.hand.romanceState;
const capacityFamily = capacityRomance.family;
const capacityKid = capacityFamily.children[0];
capacityFamily.children = Array.from({length:5}, (_,i)=>({...capacityKid,id:'capacity-'+i,origin:'adopted'}));
capacityFamily.pendingBaby = null;
capacityFamily.pendingAdoption = null;
capacityFamily.pregnancy = null;
W.RomanceFamily.stageInactiveFamilyLifecycle(capacity,'owner',day,chars,false);
assert.equal(capacityFamily.pregnancy.spouseId,'handSpouse','five adopted children leaves one slot');
capacityFamily.children.push({...capacityKid,id:'capacity-5',origin:'birth'});
W.RomanceFamily.stageInactiveFamilyLifecycle(capacity,'owner',day,chars,true);
assert.equal(capacityFamily.pregnancy,null,'six children cancels a stale unfulfilled plan');
assert.equal(capacityFamily.children.length,6);
W.RomanceFamily.stageInactiveFamilyLifecycle(capacity,'owner',day+300,chars,true);
assert.equal(capacityFamily.pregnancy,null,'later mornings cannot schedule a seventh child');
assert.equal(capacityFamily.children.length,6);
console.log('Six-child cap counts adopted children and prevents legacy unfulfilled plans from producing a seventh child.');

// Departures: an established NPC pregnancy progresses in town, while an
// expecting player and adoption plan stay paused without fictitious sleep.
const town = world(), townMeta = JSON.parse(raw);
const d0=day+1, absolute=d0*24+12;
const townMother=town.members.missing.romanceState;
townMother.family={children:[],pregnancy:{spouseId:'missingSpouse',kind:'spouse_live',announced:true,born:false,dueRawDay:d0+2,announceRawDay:d0-26}};
const awayMother=town.members.hand.romanceState;
awayMother.family={children:[],pregnancy:{spouseId:'handSpouse',kind:'player_egg',announced:true,born:false,dueRawDay:d0+2,announceRawDay:d0-26}};
town.members.adopt.romanceState.family={children:[],pregnancy:{spouseId:'adoptSpouse',kind:'adoption',announced:true,born:false,dueRawDay:d0+2,announceRawDay:d0-26,nextDreamRawDay:d0+3}};
const detachedLayout={housePieces:houses.map(room=>({...room,id:'cabin:'+room.homeId}))};
assert.equal(W.FarmMembership.departFarmhand(town,'missing','missing',detachedLayout,absolute,chars.find(person=>person.id==='missing').appearance).ok,true);
assert.equal(W.FarmMembership.departFarmhand(town,'hand','missing',detachedLayout,absolute,chars.find(person=>person.id==='hand').appearance).ok,true);
assert.equal(W.FarmMembership.departFarmhand(town,'adopt','evicted',detachedLayout,absolute,chars.find(person=>person.id==='adopt').appearance).ok,true);
townMeta.worlds[0]=town;raw=JSON.stringify(townMeta);
const displaced=id=>world().members[id].displacedHousehold.family;
W=session('visitor');
failMeta=true;edge(W,d0+2,6);failMeta=false;
assert.equal(displaced('missing').children.length,0,'failed town birth commit never reveals a child');
edge(W,d0+2,7);
assert.equal(displaced('missing').children.length,1,'town birth settles on retried morning');
const townBaby=displaced('missing').children[0];
assert.equal(townBaby.bornRawDay,d0+2);
assert.equal(townBaby.originalParentCharacterId,'missing');
assert.equal(townBaby.basketId,null,'no fixture inserted into the farm on town birth');
assert.equal(displaced('hand').pregnancy.born,false);
assert.equal(displaced('hand').pregnancy.pausedAtRawDay,d0);
assert.equal(displaced('adopt').pregnancy.born,false);
assert.equal(displaced('adopt').pregnancy.pausedAtRawDay,d0);
edge(W,d0+20,6);
assert.equal(displaced('missing').children.length,1,'town birth persists exactly once');
assert.equal(displaced('missing').children[0].id,townBaby.id);

// Reuse the authored Gantami play place and the actual parent's home rule;
// displaced child routing cannot use the working farm household's stations.
const schedule=W.installSchedule();
const sourceDb=JSON.parse(fs.readFileSync('docs/config/npcs/hobunji-starter-npc-database.json','utf8'));
npcs.gantami_ginju=clone(sourceDb.npcs.find(rec=>rec.id==='gantami_ginju'));
npcs.missingSpouse.homeId='authoredHome';
// Real authored station and position redirect resolution. A work/home-like
// rule cannot outrank the parent's actual bed.
npcs.missingSpouse.scheduleHooks={rules:[
  {stationId:'parentWork',activity:'at home business',from:'08:00',to:'18:00'},
  {stationId:'parentBed',activity:'sleeping at home',from:'18:00',to:'08:00'}]};
const townMap=JSON.parse(fs.readFileSync('docs/config/maps/hobunji_hollow_town.map.json','utf8'));
schedule.registerNpcStations([
  townMap.npcStations.find(station=>station.id==='station_gantami_play'),
  {id:'parentWork',c:5,r:6,area:'town'}],'town');
schedule.replaceLogicalMapStations([{area:'map_i_parent_home',stations:[{id:'parentBed',c:5,r:6}]},
  {area:'map_i_gantami_home',stations:[{id:'station_ginju_bed_gantami',c:5,r:6}]}]);
const projected=W.FarmAccess.displacedHouseholdNpc(townBaby.id);
assert.ok(projected?.household.displaced);
assert.equal(W.FarmAccess.otherHouseholdNpc(townBaby.id),null);
const target=()=>W.RomanceFamily._test.offlineChildTarget(projected.child,projected.household);
assert.equal(target().area,'map_i_parent_home');
assert.equal(target().pose,'lie','baby naps instead of wandering by itself');
day=d0+400;hour=12;
assert.equal(target().area,'town');
assert.match(target().activity,/playing/);
hour=22;
assert.equal(target().area,'map_i_parent_home');
assert.equal(target().pose,'lie');
hour=7.99;
assert.equal(target().area,'map_i_parent_home');
hour=8;
assert.equal(target().area,'town');
hour=19;
assert.equal(target().area,'map_i_parent_home');
// Schedule-editor edits apply immediately, rather than a copied 08–19 test.
const play=npcs.gantami_ginju.scheduleHooks.rules.find(rule=>rule.activity==='playing');
play.start='09:00';play.end='18:00';
const sleep=npcs.gantami_ginju.scheduleHooks.rules.find(rule=>rule.activity==='sleeping');
sleep.start='18:00';sleep.end='09:00';
hour=8.5;assert.equal(target().area,'map_i_parent_home');
hour=9;assert.equal(target().area,'town');
hour=18;assert.equal(target().area,'map_i_parent_home');
const bedRule=npcs.missingSpouse.scheduleHooks.rules[1];
delete bedRule.stationId;Object.assign(bedRule,{area:'map_i_redirected_bedroom',c:7,r:8});
assert.equal(target().area,'map_i_redirected_bedroom','raw-position redirects also define an authored home');
assert.equal(target().c,7,'off-area route uses authored logical anchor, not unchecked offsets');
bedRule.contentIncomplete=true;
assert.equal(target(),null,'unfinished bedroom is not a spawn coordinate');
delete bedRule.contentIncomplete;Object.assign(bedRule,{area:'map_i_parent_home',c:5,r:6});
// An observed town schedule change should spawn at a real door, not pop
// directly into the square. The native door graph adapter is exercised across hops.
let routeQueries=0;
W.NpcPathfinding={findNpcAreaLink(from,to,opts){
  assert.equal(opts.warmBuildings,false);
  routeQueries++;
  if(from==='map_i_parent_home')return {toArea:'map_i_parent_hall',exit:{c:1,r:1},spawn:{c:2,r:2}};
  if(from==='map_i_parent_hall')return {toArea:'town',exit:{c:2,r:2},spawn:{c:11,r:12}};
  return null;
},isNpcTileWalkable:()=>true};
hour=8.9;W.RomanceFamily._test.updateOfflineChildren();
assert.equal(W.social.walkers.some(w=>w.rec.id===townBaby.id),false,'no rig while the child is elsewhere');
hour=9;W.RomanceFamily._test.updateOfflineChildren();
const arrived=W.social.walkers.find(w=>w.rec.id===townBaby.id);
assert.ok(arrived);
assert.equal(arrived.root.position.x,11);
assert.equal(arrived.root.position.z,12);
assert.equal(arrived.rec.displacedHouseholdChild,true);
assert.equal(routeQueries,2,'one two-hop trip, not a new offscreen simulation');
W.RomanceFamily._test.updateOfflineChildren();
assert.equal(routeQueries,2,'existing rig follows normal navigation');
// An in-flight portrait cannot survive a restore that changed which family
// may be projected. The mocked build is already resolved but its callback
// has not run, just like an image build finishing during a profile switch.
W.RomanceFamily.restore(null);
Promise.resolve().then(()=>new Promise(resolve=>setImmediate(resolve))).then(()=>{
  assert.equal(W.social.walkers.some(w=>w.rec.id===townBaby.id),false,'stale child rig retired after restore');
  console.log('Displaced child arrival on authored door graph and in-flight restore guard passed.');
}).catch(err=>{console.error(err);process.exitCode=1;});


// Returning and rehousing a still-married player resumes the remaining
// gestation/adoption duration, not the original overdue deadline.
const resumed=world(), later=d0+20, laterHour=later*24+12;
assert.equal(W.FarmMembership.returnMissing(resumed,'hand',laterHour),true);
assert.equal(W.FarmMembership.acceptFarmhand(resumed,'hand',{},()=>({})).ok,true);
assert.equal(W.FarmMembership.assignVacantResidence(resumed,'hand',home,detachedLayout).ok,true);
assert.equal(W.FarmMembership.rehouseDisplaced(resumed,'hand',detachedLayout,laterHour),true);
assert.equal(resumed.members.hand.romanceState.family.pregnancy.dueRawDay,later+2);
assert.equal(resumed.members.hand.romanceState.family.pregnancy.pausedAtRawDay,undefined);
console.log('NPC town birth, player/adoption pause, durable retry, Gantami/parent-home schedule and resumed gestation passed.');
