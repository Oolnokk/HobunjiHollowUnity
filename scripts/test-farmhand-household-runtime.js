'use strict';
// Two offline sessions share the same world storage, but not household
// family/meal state. Execute the real scheduling, family and meal APIs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const homeId = 'home:hand';
const ownerChild = {id:'child_owner', name:'Owner Child', speciesId:'mao-ao', gender:'female', bornRawDay:190, otherParentId:'owner_spouse', basketId:'basket_owner'};
const handChild = {id:'child_hand', name:'Hand Child', speciesId:'mao-ao', gender:'male', bornRawDay:10, otherParentId:'hand_spouse'};
const world = {id:'world',ownerCharacterId:'owner',farmhands:[{characterId:'hand',permissions:{}}],members:{
  owner:{romanceState:{spouse:{npcId:'owner_spouse'},family:{children:[ownerChild]}}},
  hand:{residence:{id:homeId,kind:'cabin'},cookingState:{unlockedRecipeIds:['family-recipe']},romanceState:{spouse:{npcId:'hand_spouse'},family:{children:[handChild]}}},
  visitor:{visiting:true},
}};
const characters=[{id:'owner',appearance:{speciesId:'mao-ao'}},{id:'hand',appearance:{speciesId:'engh-sho'}}];
const metadata=JSON.stringify({worlds:[world],characters});
let reads=0, hour=23, area='interior', playerTile={x:3,z:3}, weekday='Hronu', festival=false, community=null;
let stockReads=0, townStationReads=0; // Confirm cached schedule preflight and station choice.
let store={root:20,__pantry:{root:5},['__pantry:'+homeId]:{root:3}};
const furniture=[
  {id:'owner_bed',key:'doubleBed',area:'interior',col:3,row:3,homeId:null},
  {id:'basket_owner',key:'babyBasket',area:'interior',col:4,row:4,homeId:null},
  {id:'owner_pot',key:'mealPot',area:'interior',col:5,row:5,homeId:null},
  {id:'hand_bed',key:'basicBed',area:'interior',col:9,row:103,homeId},
  {id:'hand_pot',key:'mealPot',area:'interior',col:10,row:105,homeId},
  {id:'owner-table',key:'tableLong',area:'interior',col:8,row:4,homeId:null},
  {id:'owner-chair',key:'chair',area:'interior',col:8,row:5,homeId:null,tableId:'owner-table'},
  {id:'hand-table',key:'tableSmall',area:'interior',col:10,row:108,homeId},
  {id:'hand-chair1',key:'chair',area:'interior',col:10,row:109,homeId,tableId:'hand-table'},
  {id:'hand-chair2',key:'chair',area:'interior',col:11,row:109,homeId,tableId:'hand-table'},
  {id:'hand-other-table',key:'tableLong',area:'interior',col:14,row:108,homeId},
  {id:'hand-other-chair',key:'chair',area:'interior',col:14,row:109,homeId,tableId:'hand-other-table'},
];
function session(id, worldMetadata = metadata) {
  const saved=JSON.parse(worldMetadata).worlds[0].members[id], profile={characterId:id,worldId:'world',isWorldOwner:id==='owner',
    membershipRole:id==='owner'?'owner':id==='hand'?'farmhand':'visitor',residence:saved.residence,appearance:characters.find(c=>c.id===id)?.appearance};
  const walkers=[], feeds=[], spawns=[], previews=[], seatClaims=new Map(), devPanels=new Map();
  const W={__hobunjiPlayerProfile:profile,__hobunjiGameStarted:true,
    DevCompanion:{registerPanel:panel=>devPanels.set(panel.id,panel)},
    addEventListener(){}, CalendarSystem:{getRawDay:()=>200,getHour:()=>hour,currentWeekdayName:()=>weekday},
    SCRATCHBONES_CONFIG:{game:{romance:{family:{childTown:{visitPercent:100,stationRoles:['play']}}}}},
    NpcScheduling:{registerTargetOverride(){},invalidateTargetDecisions(){},getTargetRevision:()=>0,findStationsByRole(role,opts){
      if (role==='play' && opts.area==='town') {townStationReads++;return [{id:'town-play',area:'town',c:12,r:13}];}
      if (role==='spirit_communion' && opts.area==='map_i_temple') return [{id:'temple-night',area:'map_i_temple',c:9,r:9}];
      if (role==='sit' && opts.area==='map_i_inn') return [{id:'inn-seat',area:'map_i_inn',c:15,r:8}];
      return [];
    }},
    FestivalSystem:{festivalHours:()=>festival},NpcCommunitySchedules:{resolveTarget:()=>community},
    FestivalCalendar:{current:()=>festival?{name:'Test festival'}:null},
    FurnitureTableSystem:{setSeatTarget(id,target){if(target)seatClaims.set(id,target);else seatClaims.delete(id);},
      isSeatTaken(_area,target,id){return [...seatClaims].some(([who,seat])=>who!==id && seat.furnitureId===target.furnitureId && seat.seatIndex===target.seatIndex);}},
    HousePieces:{cabinForHome:id=>id===homeId?{homeId,stage:'built'}:null,debugPieceFeatures:()=>[
      {homeId:null,features:[{type:'entrance',doorTile:'20,2',approachTile:'20,3'}]},
      {homeId,features:[{type:'entrance',doorTile:'7,5',approachTile:'7,6'}]},
    ]},NpcPathfinding:{isNpcTileWalkable:()=>true},
    WorkBudget:{feed:(id,amount)=>feeds.push({id,amount})},
    CookingSystem:{
      favoriteRecipes:[], canCookSpare:(stock,saved)=>{previews.push(saved);return !!stock.root;},
      cookSpare(pantry){if(!pantry.root)return null;pantry.root--;return {dish:{label:'Stew',stars:1,effects:{},definition:{}},next:0};},
      takeStorageQuality(pantry,key,n){if((pantry[key]||0)<n)return false;pantry[key]-=n;return true;},
    },
  };
  const ctx=vm.createContext({window:W,console,performance:{now:()=>10000},setTimeout(){},clearTimeout(){},setInterval:()=>1,
    localStorage:{getItem(){reads++;return worldMetadata;}}});
  for(const file of ['farm-membership','farm-access','social-groups','spouse-social-life','family-agenda','family-kid-clique','family-baby-care','romance-family','romance-system','family-meals'])
    vm.runInContext(fs.readFileSync('docs/js/'+file+'.js','utf8'),ctx,{filename:file});
  W.FarmAccess.init({getWorldId:()=>profile.worldId,getPlayerData:()=>profile});
  const access=W.FarmAccess;
  const homeAt=(c,r)=>r>=102?homeId:null;
  const scoped=(id=access.householdHomeId())=>furniture.filter(item=>item.homeId===id);
  W.RomanceSystem.init({npcWalkers:walkers,getInteriorFurniture:scoped,homeAtInteriorCell:homeAt,
    getCurrentArea:()=>area,getPlayerTilePosition:()=>playerTile,getNpcRecord:id=>({id,appearance:{speciesId:'mao-ao'}}),
    spawnNpcRecord(rec,target){spawns.push(rec);const walker={rec,area:target.area,root:{position:{x:target.c+.5,z:target.r+.5}}};walkers.push(walker);return walker;},
    despawnNpcWalker(walker){walkers.splice(walkers.indexOf(walker),1);},
  });
  W.RomanceSystem.restore(saved.romanceState);
  W.FamilyMeals.init({calendar:{day:200},homeId:access.householdHomeId,hasHousehold:access.hasHousehold,
    furniture:scoped,furnitureSize:key=>({fw:key==='tableLong'?4:2,fd:2}),seatFurniture:key=>key==='chair',ownsFurniture:item=>access.ownsHome(item.homeId),
    loadStore:()=>{stockReads++;return store;},saveStore:next=>{store=next;return true;},commitStore:next=>{store=next;return true;},
    itemDefs:()=>({}),inventory:{},onFarm:()=>true,playerId:()=>id});
  return {W,walkers,feeds,spawns,previews,seatClaims,devPanels};
}
(async()=>{
  const owner=session('owner'), hand=session('hand'), visitor=session('visitor');
  const ownerRomance=owner.W.RomanceSystem, handRomance=hand.W.RomanceSystem;
  assert.equal(ownerRomance._test.scheduleOverride({id:'owner_spouse'}).bed.id,'owner_bed');
  assert.equal(ownerRomance._test.scheduleOverride({id:'hand_spouse'}).bed.id,'hand_bed','offline spouse sleeps in their own cabin');
  assert.equal(handRomance._test.scheduleOverride({id:'hand_spouse'}).bed.id,'hand_bed');
  assert.equal(handRomance._test.scheduleOverride({id:'owner_spouse'}).bed.id,'owner_bed');
  const handFamily=hand.W.RomanceFamily;
  assert.equal(handFamily._test.offlineChildTarget(ownerChild,hand.W.FarmAccess.otherHouseholdNpc('child_owner').household).c,4);
  assert.equal(handFamily.isBasketBaby('child_owner'),true);
  assert.equal(handFamily.isProtectedFamilyChild('child_owner'),true);
  assert.equal(handFamily._test.childRecord(handChild).homeId,homeId);
  assert.equal(handFamily._test.childRecord(ownerChild,hand.W.FarmAccess.otherHouseholdNpc('child_owner').household).homeId,'farmhouse');
  owner.W.RomanceFamily._test.updateOfflineChildren();
  assert.equal(owner.spawns.length,0,'a sleeping child in another household does not create a rig');
  hour=10;area='farm';playerTile={x:7,z:6};
  const handHousehold=owner.W.FarmAccess.otherHouseholdNpc('child_hand').household;
  const assignedChild={...handChild,vatId:'vat'};
  owner.W.DewVats={findSqueezingVatById:()=>({id:'vat',col:11,row:12,getJob:()=>({kind:'timed',source:'family',familyVatOwnerId:'hand',familyVatWorkerId:'child_hand',readyAtGameHour:99999})})};
  owner.W.ItemProcessing={gameHour:()=>4810};
  assert.equal(owner.W.RomanceFamily._test.offlineChildTarget(assignedChild,handHousehold).vatId,'vat');
  owner.W.ItemProcessing.gameHour=()=>100000;
  assert.equal(owner.W.RomanceFamily._test.offlineChildTarget(assignedChild,handHousehold).vatId,undefined);
  owner.W.RomanceFamily._test.updateOfflineChildren();
  await new Promise(setImmediate);
  assert.equal(owner.spawns.length,1);
  assert.equal(owner.spawns[0].id,'child_hand');
  assert.equal(owner.spawns[0].offlineHouseholdChild,true);
  owner.W.RomanceFamily._test.updateOfflineChildren();
  assert.equal(owner.spawns.length,1,'no duplicate child rig on another tick');
  area='town';
  owner.W.RomanceFamily._test.updateOfflineChildren();
  assert.equal(owner.walkers.length,0,'unobserved child releases its rig');
  // A town visit uses the same authored visit window/roll and a stable village
  // station, but only creates a rig when that town map is observed.
  hour=13;area='farm';playerTile={x:7,z:6};
  const visitReads=townStationReads;
  for(let i=0;i<20;i++) owner.W.RomanceFamily._test.updateOfflineChildren();
  assert.equal(owner.walkers.length,0,'town visit does not allocate a remote rig');
  assert.equal(townStationReads,visitReads+1,'station choice is cached per visit block');
  area='town';owner.W.RomanceFamily._test.updateOfflineChildren();
  await new Promise(setImmediate);
  assert.equal(owner.walkers.length,1);
  assert.equal(owner.walkers[0].area,'town');
  assert.equal(owner.W.RomanceFamily._test.offlineChildTarget(handChild,handHousehold).stationId,'family_child_town_child_hand');
  owner.W.NpcFarmPlots={hasPlotAssignment:id=>id==='child_hand'};
  assert.equal(owner.W.RomanceFamily._test.offlineChildTarget(handChild,handHousehold).area,'farm','assigned field worker does not leave for optional visits');
  delete owner.W.NpcFarmPlots;
  hour=17;
  assert.equal(owner.W.RomanceFamily._test.offlineChildTarget(handChild,handHousehold).area,'farm');
  // Every household gets its own actual table while previewing food from the
  // correct saved kitchen. This does not debit or serve the dish a second time.
  hour=7;area='interior';playerTile={x:10,z:108};
  store['__meals:'+homeId]={tableId:'hand-table'};
  const pantryBefore=JSON.stringify(store), mealReads=stockReads;
  const s=ownerRomance._test.scheduleOverride({id:'hand_spouse'});
  const k=owner.W.RomanceFamily._test.offlineChildTarget(handChild,handHousehold);
  assert.equal(s.furnitureId,'hand-chair1');
  assert.equal(k.furnitureId,'hand-chair2');
  assert.equal(s.pose,'sit');assert.equal(k.pose,'sit');
  const moved=furniture.find(item=>item.id==='hand-chair1');moved.col=12;
  assert.equal(ownerRomance._test.scheduleOverride({id:'hand_spouse'}).c,12,'move updates a cached chair destination');moved.col=10;
  owner.seatClaims.set('visitor-seat',{...s});
  assert.equal(ownerRomance._test.scheduleOverride({id:'hand_spouse'}).furnitureId,'hand-other-chair','occupied chosen chairs fall back to another table');
  owner.seatClaims.delete('visitor-seat');
  for(let i=0;i<20;i++) ownerRomance._test.scheduleOverride({id:'hand_spouse'});
  assert.equal(stockReads,mealReads+1,'one forecast read, not one per resident or query');
  assert.equal(JSON.stringify(store),pantryBefore);
  assert(owner.previews.some(saved=>saved?.unlockedRecipeIds?.includes('family-recipe')));
  const vs=visitor.W.RomanceSystem._test.scheduleOverride({id:'owner_spouse'});
  assert.equal(vs.furnitureId,'owner-chair');
  assert(!visitor.W.FamilyMeals.inactiveTargetFor({id:'child_owner'},visitor.W.FarmAccess.otherHouseholdNpc('child_owner').household),'basket newborn is not a diner');
  const emptySession=session('visitor'), oldPantry=store['__pantry:'+homeId];
  store['__pantry:'+homeId]={};
  assert.equal(emptySession.W.FamilyMeals.inactiveTargetFor({id:'hand_spouse'},emptySession.W.FarmAccess.otherHouseholdNpc('hand_spouse').household),null,'empty pantry does not send residents to eat');
  store['__pantry:'+homeId]=oldPantry;
  hour=8;visitor.W.FamilyMeals.onClockHour({day:200,hour:8,source:'natural'});
  assert(!visitor.seatClaims.has('owner_spouse'));
  // The absent resident's species, not the visitor or active character, sets
  // their family's traditions. Community/festival destinations override sleep.
  hour=1;weekday='Anan';area='map_i_temple';
  assert.equal(ownerRomance._test.scheduleOverride({id:'hand_spouse'}).familyEvent,'communion');
  assert.equal(handRomance._test.scheduleOverride({id:'owner_spouse'}).activity,'sleeping');
  assert(owner.W.FamilyAgenda.savedEventBusy(handHousehold,'child_hand'));
  const handEvent=owner.W.RomanceFamily._test.offlineChildTarget(handChild,handHousehold);
  assert.equal(handEvent.area,'map_i_temple');
  assert.notEqual(handEvent.c,9,'child stands separately from spouse');
  assert.equal(handFamily._test.offlineChildTarget(ownerChild,hand.W.FarmAccess.otherHouseholdNpc('child_owner').household).c,4);
  hour=10;weekday='Hronu';community={area:'map_i_temple',c:4,r:5,communityScheduleId:'service'};
  assert.equal(ownerRomance._test.scheduleOverride({id:'hand_spouse'}).communityScheduleId,'service');
  assert.equal(owner.W.RomanceFamily._test.offlineChildTarget(handChild,handHousehold).area,'map_i_temple');
  community=null;festival=true;
  assert.equal(ownerRomance._test.scheduleOverride({id:'hand_spouse'}),null,'ordinary spouse uses shared festival agenda');
  assert.equal(owner.W.RomanceFamily._test.offlineChildTarget(handChild,handHousehold).area,'town');
  festival=false;hour=19;
  visitor.W.SCRATCHBONES_CONFIG.game.romance.family.residentOuting={visitPercent:100};
  assert.equal(visitor.W.FamilyAgenda.residentOuting(visitor.W.FarmAccess.otherHouseholdNpc('owner_spouse').household).familyOuting,'inn','a real nursery now permits a parent to take their newborn along');
  assert.equal(visitor.W.RomanceSystem._test.scheduleOverride({id:'owner_spouse'}).stationId,'spouse_newborn_care');
  assert.equal(visitor.W.RomanceSystem._test.scheduleOverride({id:'owner_spouse'}).activity,'getting the baby ready for an outing');
  assert.equal(visitor.W.RomanceSystem._test.scheduleOverride({id:'owner_spouse'}).c,4);
  const before=reads;
  for(let i=0;i<50;i++) owner.W.FarmAccess.otherHouseholdNpc('hand_spouse');
  assert.equal(reads,before,'no repeated metadata reads');
  assert.equal(visitor.W.FarmAccess.canStartMarriage(),false);
  assert.equal(visitor.W.FamilyMeals.pantryStock(),null);
  assert.equal(visitor.W.FamilyMeals.takeFromPantry([{key:'root',stars:1}]),false);
  hour=10;owner.W.FamilyMeals.configure({tableId:'owner-table'});
  hand.W.FamilyMeals.configure({tableId:'hand-table'});
  assert.equal(store.__meals.tableId,'owner-table');
  assert.equal(store['__meals:'+homeId].tableId,'hand-table');
  assert.equal(hand.W.FamilyMeals.interactableFor(furniture[2]),null,'another household’s meal pot is private');
  assert.ok(hand.W.FamilyMeals.interactableFor(furniture[4]));
  assert.equal(hand.W.FamilyMeals.takeFromPantry([{key:'root',stars:1}]),true);
  assert.equal(store.__pantry.root,5);assert.equal(store['__pantry:'+homeId].root,2);
  const breakfast=hand.W.FamilyMeals.MEALS[0];
  hand.W.FamilyMeals.serve(breakfast,'hand_spouse');
  assert.equal(store['__pantry:'+homeId].root,1);
  assert.equal(store.__pantry.root,5);
  assert.equal(store.root,20,'pantries do not consume ordinary farm storage for spare meals');
  assert.equal(hand.feeds[0].id,'hand_spouse');
  owner.W.FamilyMeals.serve(owner.W.FamilyMeals.MEALS[0],'owner_spouse');
  assert.equal(store.__pantry.root,4);
  assert.equal(store['__pantry:'+homeId].root,1);
  assert.equal(owner.feeds[0].id,'owner_spouse');
  assert.notEqual(store.__meals.fed,store['__meals:'+homeId].fed);
  // Real shared proximity groups and real spouse destination owner, with
  // two absent families and a visitor who owns neither of them.
  const socialWorld=JSON.parse(metadata);
  const familyOf=id=>socialWorld.worlds[0].members[id].romanceState.family;
  familyOf('owner').children=[{...ownerChild,bornRawDay:10,basketId:null},{...ownerChild,id:'owner_sibling',bornRawDay:12,basketId:null}];
  familyOf('hand').children=[handChild,{...handChild,id:'hand_sibling',name:'Hand Sibling',bornRawDay:12},{...handChild,id:'hand_toddler',name:'Hand Toddler',bornRawDay:110}];
  const socialSession=session('visitor',JSON.stringify(socialWorld)), V=socialSession.W;
  const F=V.RomanceFamily, C=V.FamilyKidClique;
  V.SCRATCHBONES_CONFIG.game.romance.family.residentOuting={visitPercent:100};
  const resident=id=>V.FarmAccess.otherHouseholdNpc(id);
  const childTarget=id=>{ const r=resident(id); return F._test.offlineChildTarget(r.child,r.household); };
  const spouseTarget=id=>V.RomanceSystem._test.scheduleOverride({id});
  hour=10;area='farm';weekday='Hronu';
  F._test.updateOfflineChildren();await new Promise(setImmediate);
  assert.equal(socialSession.spawns.length,5,'all and only free-play children are represented on this map');
  socialSession.walkers.forEach((walker,i)=>{walker.root.position={x:20+i*.2,z:20};});
  F._test.updateOfflineChildren();F._test.updateOfflineChildren();
  const groups=C.snapshot();
  assert.equal(groups.length,2,'nearby siblings form groups without merging separate households');
  const panel=socialSession.devPanels.get('resident-family-social');
  assert(panel?.when());assert.match(panel.render().summary,/2 live sibling groups/);
  assert(panel.render().rows.some(row=>row[0].includes('play leader')),'actual mobile panel exposes group leadership');
  const handGroup=groups.find(g=>g.household==='resident:hand');
  assert.equal(handGroup.members.length,3);
  assert.notEqual(handGroup.leader,'hand_toddler','older child leads their toddler sibling');
  const leaderTarget=childTarget(handGroup.leader);
  assert.equal(leaderTarget.area,'farm');
  assert(leaderTarget.c>=2 && leaderTarget.c<=12,'leader plays around their actual cabin door, not the owner entrance');
  const follower=handGroup.members.find(id=>id!==handGroup.leader && id!=='hand_toddler');
  assert.equal(childTarget(follower).groupLeaderId,handGroup.leader);
  V.NpcFarmPlots={inactiveTargetFor:rec=>rec.id===handGroup.leader?{area:'farm',stationId:'paid',inactiveFarmwork:true}:null};
  assert.equal(childTarget(handGroup.leader).stationId,'paid');
  assert(!C.snapshot().some(g=>g.members.includes(handGroup.leader)),'paid work immediately releases a group member');
  delete V.NpcFarmPlots;

  hour=13;
  const oldTownReads=townStationReads;
  const a=childTarget('child_hand'), b=childTarget('hand_sibling');
  assert.equal(a.area,'town');assert.equal(b.area,'town');
  assert.equal(a.c,b.c);assert.equal(a.r,b.r);assert.notEqual(a.stationId,b.stationId);
  assert.equal(townStationReads,oldTownReads+1,'siblings share a cached logical rendezvous');
  assert.equal(childTarget('hand_toddler').area,'farm','toddler never follows older sibling on an unsupervised town visit');
  assert(!C.snapshot().some(g=>g.members.includes('child_hand')&&g.members.includes('hand_toddler')));
  const friend={rec:{id:'gantami_ginju',name:'Gantami',isChild:true},area:'town',root:{position:{x:32,z:40}}};
  socialSession.walkers.push(friend);
  assert.equal(childTarget('child_hand').stationId,'family_child_town_child_hand','unobserved friend cannot change a logical visit');
  area='town';
  assert.equal(childTarget('child_hand').stationId,'family_child_peer_child_hand_gantami_ginju');
  assert.match(childTarget('hand_sibling').activity,/Gantami/);
  assert(panel.render().rows.some(row=>row[1].includes('Gantami')),'mobile panel reads the cached observed rendezvous');
  C.prune();
  assert.equal(C.snapshot().length,0,'off-area sibling groups release immediately');

  // Use the real destination resolver, not a stub that ignores the selected
  // member's traditions. A visitor may attend neither family's romance.
  hour=1;weekday='Anan';area='map_i_temple';
  assert.equal(spouseTarget('hand_spouse').familyEvent,'communion');
  assert.equal(childTarget('hand_toddler').area,'map_i_temple','toddlers may attend a family event');
  assert.equal(spouseTarget('owner_spouse').activity,'sleeping','visitor does not lend a tradition to another household');
  assert(!V.FarmAccess.canRomance());
  hour=19;weekday='Hronu';area='map_i_inn';
  assert.equal(spouseTarget('hand_spouse').familyOuting,'inn');
  assert.equal(childTarget('child_hand').area,'map_i_inn');assert.equal(childTarget('hand_toddler').area,'map_i_inn');
  const target=V.FamilyAgenda.residentOuting(resident('hand_spouse').household);
  assert.equal(target,V.FamilyAgenda.residentOuting(resident('hand_spouse').household),'one cached authored destination per evening');
  V.WaterSystem={isTownFloodEmergency:()=>true};
  assert.equal(V.FamilyAgenda.residentOuting(resident('hand_spouse').household),null,'emergency outranks leisure');
  delete V.WaterSystem;
  const nashkaHousehold={...resident('hand_spouse').household,romance:{spouse:{npcId:'nashka_khibu'},family:{children:[]}}};
  assert.equal(V.SpouseSocialLife.destinationFor('family',nashkaHousehold).area,'map_i_carpenters','resident visits own relatives rather than active spouse relatives');
  assert.equal(V.SpouseSocialLife.destinationFor('family'),null,'visitor gets no personal invitation');
  V.NpcFarmPlots={inactiveTargetFor:rec=>rec.id==='hand_spouse'?{area:'farm',stationId:'paid-adult'}:rec.id==='child_hand'?{area:'farm',stationId:'paid-child'}:null};
  assert.equal(spouseTarget('hand_spouse').stationId,'paid-adult');
  assert.equal(childTarget('child_hand').stationId,'paid-child');
  assert.equal(childTarget('hand_sibling').area,'farm','spouse with paid work cannot lead an optional outing');
  delete V.NpcFarmPlots;
  festival=true;
  assert.equal(spouseTarget('hand_spouse'),null,'festival agenda wins over voluntary outing');
  assert.equal(childTarget('child_hand').area,'town');
  festival=false;hour=20;
  assert.equal(childTarget('child_hand').activity,'sleeping');
  assert.equal(V.FamilyAgenda.residentOuting(resident('hand_spouse').household),null,'optional visits end before sleep');
  assert(F.snapshot({includeSocial:true}).residentTownVisits.length,'mobile diagnostic exposes the resident plan');
  V.RomanceSystem.restore(null);
  assert.equal(C.snapshot().length,0);assert.equal(F.snapshot({includeSocial:true}).residentTownVisits.length,0,'character/world restore clears proximity and destination state');
  console.log('Resident social schedules: scoped sibling groups, actual peer visits, traditions, family outings, work priority and restore passed.');
  console.log('Independent household runtime: active and inactive spouse beds, child aging/visibility, private pantry and meal state passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
