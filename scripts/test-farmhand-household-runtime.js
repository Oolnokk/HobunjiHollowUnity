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
  hand:{residence:{id:homeId,kind:'cabin'},romanceState:{spouse:{npcId:'hand_spouse'},family:{children:[handChild]}}},
  visitor:{visiting:true},
}};
const metadata=JSON.stringify({worlds:[world]});
let reads=0, hour=23, area='interior', playerTile={x:3,z:3};
let store={root:20,__pantry:{root:5},['__pantry:'+homeId]:{root:3}};
const furniture=[
  {id:'owner_bed',key:'doubleBed',area:'interior',col:3,row:3,homeId:null},
  {id:'basket_owner',key:'babyBasket',area:'interior',col:4,row:4,homeId:null},
  {id:'owner_pot',key:'mealPot',area:'interior',col:5,row:5,homeId:null},
  {id:'hand_bed',key:'basicBed',area:'interior',col:9,row:103,homeId},
  {id:'hand_pot',key:'mealPot',area:'interior',col:10,row:105,homeId},
];
function session(id) {
  const saved=world.members[id], profile={characterId:id,worldId:'world',isWorldOwner:id==='owner',
    membershipRole:id==='owner'?'owner':id==='hand'?'farmhand':'visitor',residence:saved.residence};
  const walkers=[], feeds=[], spawns=[];
  const W={__hobunjiPlayerProfile:profile,__hobunjiGameStarted:true,
    addEventListener(){}, CalendarSystem:{getRawDay:()=>200,getHour:()=>hour},
    HousePieces:{cabinForHome:id=>id===homeId?{homeId,stage:'built'}:null,debugPieceFeatures:()=>[
      {homeId:null,features:[{type:'entrance',doorTile:'20,2',approachTile:'20,3'}]},
      {homeId,features:[{type:'entrance',doorTile:'7,5',approachTile:'7,6'}]},
    ]},NpcPathfinding:{isNpcTileWalkable:()=>true},
    WorkBudget:{feed:(id,amount)=>feeds.push({id,amount})},
    CookingSystem:{
      favoriteRecipes:[], canCookSpare:stock=>!!stock.root,
      cookSpare(pantry){if(!pantry.root)return null;pantry.root--;return {dish:{label:'Stew',stars:1,effects:{},definition:{}},next:0};},
      takeStorageQuality(pantry,key,n){if((pantry[key]||0)<n)return false;pantry[key]-=n;return true;},
    },
  };
  const ctx=vm.createContext({window:W,console,performance:{now:()=>10000},setTimeout(){},clearTimeout(){},setInterval:()=>1,
    localStorage:{getItem(){reads++;return metadata;}}});
  for(const file of ['farm-membership','farm-access','romance-family','romance-system','family-meals'])
    vm.runInContext(fs.readFileSync('docs/js/'+file+'.js','utf8'),ctx,{filename:file});
  W.FarmAccess.init({getWorldId:()=>profile.worldId,getPlayerData:()=>profile});
  const access=W.FarmAccess;
  const homeAt=(c,r)=>r>=102?homeId:null;
  const scoped=(id=access.householdHomeId())=>furniture.filter(item=>item.homeId===id);
  W.RomanceSystem.init({npcWalkers:walkers,getInteriorFurniture:scoped,homeAtInteriorCell:homeAt,
    getCurrentArea:()=>area,getPlayerTilePosition:()=>playerTile,
    spawnNpcRecord(rec,target){spawns.push(rec);const walker={rec,area:target.area,root:{position:{x:target.c+.5,z:target.r+.5}}};walkers.push(walker);return walker;},
    despawnNpcWalker(walker){walkers.splice(walkers.indexOf(walker),1);},
  });
  W.RomanceSystem.restore(saved.romanceState);
  W.FamilyMeals.init({calendar:{day:200},homeId:access.householdHomeId,hasHousehold:access.hasHousehold,
    furniture:scoped,ownsFurniture:item=>access.ownsHome(item.homeId),
    loadStore:()=>store,saveStore:next=>{store=next;return true;},commitStore:next=>{store=next;return true;},
    itemDefs:()=>({}),inventory:{},onFarm:()=>true,playerId:()=>id});
  return {W,walkers,feeds,spawns};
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
  await Promise.resolve(); await Promise.resolve();
  assert.equal(owner.spawns.length,1);
  assert.equal(owner.spawns[0].id,'child_hand');
  assert.equal(owner.spawns[0].offlineHouseholdChild,true);
  owner.W.RomanceFamily._test.updateOfflineChildren();
  assert.equal(owner.spawns.length,1,'no duplicate child rig on another tick');
  area='town';
  owner.W.RomanceFamily._test.updateOfflineChildren();
  assert.equal(owner.walkers.length,0,'unobserved child releases its rig');
  const before=reads;
  for(let i=0;i<50;i++) owner.W.FarmAccess.otherHouseholdNpc('hand_spouse');
  assert.equal(reads,before,'no repeated metadata reads');
  assert.equal(visitor.W.FarmAccess.canStartMarriage(),false);
  assert.equal(visitor.W.FamilyMeals.pantryStock(),null);
  assert.equal(visitor.W.FamilyMeals.takeFromPantry([{key:'root',stars:1}]),false);
  owner.W.FamilyMeals.configure({tableId:'owner-table'});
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
  console.log('Independent household runtime: active and inactive spouse beds, child aging/visibility, private pantry and meal state passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
