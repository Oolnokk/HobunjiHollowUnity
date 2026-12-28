'use strict';
// Run the real clock hook, cooking, age/usefulness and metadata ledger in
// fresh local-character sessions. No active player state is swapped to cook.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const home = 'home:hand';
const mealKey = '__meals:' + home;
const pantryKey = '__pantry:' + home;
const hand = { residence:{id:home,kind:'cabin'}, romanceState:{spouse:{npcId:'spouseHand'},family:{
  spouseUsefulness:{npcId:'spouseHand',level:2,xp:4},children:[
    {id:'toddler',bornRawDay:100,usefulnessLevel:1},{id:'baby',bornRawDay:199},{id:'grown',bornRawDay:10,usefulnessLevel:2},
  ]}},npcFarmPlotState:{version:1,states:{town:{a:1}},work:{day:199,energy:{spouseHand:49,toddler:29},purse:17,log:{199:{}}}},
  cookingState:{favoriteRecipes:[],unlockedRecipeIds:['rare']}};
const initial = {worlds:[{id:'world',ownerCharacterId:'owner',farmhands:[
  {characterId:'hand',permissions:{}},{characterId:'pending',permissions:{storage:true}}
],members:{
  owner:{romanceState:{spouse:{npcId:'spouseOwner'},family:{children:[]}},cookingState:{favoriteRecipes:[]}},
  hand,pending:{residence:{id:'home:pending'},romanceState:{spouse:{npcId:'pendingSpouse'}}},
  visitor:{visiting:true,romanceState:{spouse:{npcId:'visitorSpouse'}}},
},storage:{root:20,rareRoot:20,__pantry:{root:5},[pantryKey]:{rareRoot:4},'__pantry:home:pending':{root:5}}}],
characters:[]};
let raw = JSON.stringify(initial), fail=false, writes=0, day=200, hour=8;
const state=()=>JSON.parse(raw).worlds[0];
const ledger=id=>state().members[id]?.npcFarmPlotState?.work;
const recipes=[
  {id:'stew',name:'Stew',description:'',outputTags:[],slots:[{id:'root',label:'Root',accepts:['root'],required:true}]},
  {id:'rare',name:'Rare stew',description:'',outputTags:[],lockedByDefault:true,slots:[{id:'rare',label:'Rare',accepts:['rare'],required:true}]}
];
function session(id) {
  const member=state().members[id];
  const profile={characterId:id,worldId:'world',isWorldOwner:id==='owner',membershipRole:id==='owner'?'owner':id==='hand'?'farmhand':'visitor',residence:member.residence};
  const inventory={}, defs={
    root:{label:'Root',cookingCategories:['root'],cookingPrimaryEffect:'speed',cookingBaseBoost:1,cookingDefaultStars:3},
    rareRoot:{label:'Rare root',cookingCategories:['rare'],cookingPrimaryEffect:'speed',cookingBaseBoost:1,cookingDefaultStars:3},
    milk:{label:'Milk',cookingCategories:['milk'],cookingPrimaryEffect:'speed',cookingBaseBoost:1,cookingDefaultStars:3},
  };
  const W={__hobunjiGameStarted:true,__hobunjiPlayerProfile:profile,
    CalendarSystem:{getRawDay:()=>day,getHour:()=>hour,getAbsoluteGameHour:()=>day*24+hour,isInitialized:()=>true,getClockAuthority:()=> 'local'},
    HousePieces:{cabinForHome:id=>id===home?{homeId:id}:null},
    HobunjiCookingData:{categoryLabels:{},itemNameTokenOverrides:{},identityNameRules:{},effectPrefixVariants:{},processingTiers:{raw:{multiplier:1}},items:{},recipes},
    EffectBuffBar:{registerProvider(){},refresh(){}},addEventListener(){},InventoryStacks:{MAX_TOTAL:999},
    CreatureTextureCache:{create:()=>({})},GameRandom:{random:()=>.5}
  };
  const element=()=>({querySelector:()=>null,classList:{add(){},remove(){}},setAttribute(){},addEventListener(){}});
  const ctx=vm.createContext({window:W,console,Date,performance:{now:()=>0},setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,
    document:{getElementById:()=>element(),querySelector:()=>null,addEventListener(){}},CustomEvent:class{},
    localStorage:{getItem:()=>raw,setItem(key,value){if(fail)throw Error('quota');raw=value;writes++;}}});
  vm.runInContext(fs.readFileSync('docs/config/romance-config.js','utf8'),ctx);
  for(const f of ['farm-membership','farm-access','world-meta-store','cooking-system','work-budget','romance-family','romance-system','family-meals','farm-animals','npc-farm-plots'])
    vm.runInContext(fs.readFileSync('docs/js/'+f+'.js','utf8'),ctx,{filename:f});
  W.FarmAccess.init({getWorldId:()=>profile.worldId,getPlayerData:()=>profile});
  W.RomanceSystem.init({npcWalkers:[],getCurrentArea:()=> 'town'});
  // Treat the visitor as a real visitor, not their corrupt historical romance record.
  W.RomanceSystem.restore(id==='visitor'?null:member.romanceState);
  W.CookingSystem.init({ITEM_DEFS:defs,inventory,inventoryItems:[],clampInventoryStack(){},refreshItemScroll(){},buildInventoryGrid(){},refreshActionBar(){},showToast(){},saveMemberWorldData(){},random:()=>.5});
  W.CookingSystem.restore(member.cookingState || {});
  W.WorkBudget.init({calendar:{get day(){return day;}},inventory});
  W.WorkBudget.restore(member.npcFarmPlotState?.work);
  const currentHome=W.FarmAccess.householdHomeId();
  W.FamilyMeals.init({calendar:{get day(){return day;}},inventory,
    loadStore:()=>W.WorldMetaStore.loadStorage('world'),saveStore:next=>W.WorldMetaStore.saveStorage('world',next),
    homeId:()=>currentHome,hasHousehold:W.FarmAccess.hasHousehold,itemDefs:()=>defs,
    furniture:()=>[{id:'pot',key:'mealPot'}],playerId:()=>id,onFarm:()=>false});
  W.FarmAnimals.init({calendar:{get day(){return day;}},inventory,ITEM_DEFS:defs,
    LIVESTOCK_RESOURCE_DEFS:{cow:{itemKey:'milk',cooldownDays:3}},animalObjects:new Set(),
    getFarmBuildings:()=>[{id:'barn',kind:'barn',stage:'built',col:3,row:4}],getCurrentArea:()=> 'town',
    hasFarmPermission:W.FarmAccess.hasFarmPermission});
  W.NpcFarmPlots.init({getCurrentArea:()=> 'town'});
  return W;
}
const visitor=session('visitor');
const edge=(W,h,source='natural')=>{hour=h;W.FamilyMeals.onClockHour({day,hour:h,source});};
edge(visitor,8);
let world=state();
assert.equal(writes,1,'all inactive households use exactly one metadata commit');
assert.equal(world.storage[pantryKey].rareRoot,3,'inactive hand knows own locked recipe, not visitor recipes');
assert.equal(world.storage.__pantry.root,4,'owner independently ate');
assert.equal(world.storage.root,20,'spare meals never borrow shared stock');
assert.deepEqual(world.storage[mealKey].fed,['spouseHand','toddler','grown'],'babies do not eat or earn work points');
assert.equal(ledger('hand').energy.spouseHand,50,'adult level 2 cap');
assert.equal(ledger('hand').energy.toddler,30,'toddler cap');
assert.equal(ledger('hand').energy.grown,3);
assert.equal(ledger('hand').energy.baby,undefined);
assert.equal(ledger('hand').purse,17);
assert.deepEqual(world.members.hand.npcFarmPlotState.states,{town:{a:1}});
assert.equal(world.storage['__meals:home:pending'],undefined,'unbuilt cabin not served');
assert.equal(world.storage['__meals:unplaced:visitor'],undefined,'visitors never form households');
assert.equal(visitor.WorkBudget.remaining('spouseHand'),0,'active member never gets inactive budget');
edge(visitor,8);
assert.equal(writes,1,'same hour idempotent, no extra save');
const firstRaw=raw;
fail=true;edge(visitor,12,'sleep');
assert.equal(raw,firstRaw,'failed transaction does not lose food or add points');
fail=false;edge(visitor,13);
assert.equal(state().storage[pantryKey].rareRoot,2,'fallback meal edge retries failed skipped meal');
assert.equal(ledger('hand').energy.grown,6);
edge(visitor,8); // Clock rolls back before the saved meal after a crash.
assert.equal(state().storage[pantryKey].rareRoot,2,'old meal must not replace newer persisted meal');
const handSession=session('hand');
assert.equal(handSession.WorkBudget.remaining('grown'),6,'switching restores actual member energy');
assert.equal(handSession.FamilyMeals.serve(handSession.FamilyMeals.MEALS[1],'grown'),null,'active household cannot eat the same saved lunch again');
assert.equal(state().storage[pantryKey].rareRoot,2);
// Private favorite request: it may borrow shared stock only if that household has permission.
world=state();
world.storage[pantryKey]={};
world.storage[mealKey].request={stamp:'200:dinner',id:'rootFavorite'};
world.members.hand.cookingState.favoriteRecipes=[{id:'rootFavorite',recipeId:'stew',ingredients:{root:'root'}}];
raw=JSON.stringify({worlds:[world],characters:[]});
edge(session('visitor'),19);
assert.equal(state().storage.root,20,'owner/visitor permissions cannot grant a different household shared stock access');
assert.equal(state().storage[mealKey].stamp,'200:lunch');
world=state();world.farmhands[0].permissions.storage=true;raw=JSON.stringify({worlds:[world],characters:[]});
edge(session('visitor'),19);
assert.equal(state().storage.root,19);
assert.equal(state().storage[mealKey].dish.source,'request');
assert.equal(ledger('hand').energy.grown,9);
assert.equal(state().storage[mealKey].request,undefined);
console.log('Inactive household meals: real cooking, private recipes/pantries, caps, retry, permissions, replay, local character switching and atomic credit passed.');

// Real livestock job discovery, resource collection, quality and budget in one transaction.
world=state();day=201;
world.members.hand.romanceState.family.farmChores={livestock:'spouseHand'};
world.livestock=[
  {id:'cow1',kind:'cow',lifeStage:'adult',barnId:'barn',heartLevel:2.5,resourceReady:true},
  {id:'cow2',kind:'cow',lifeStage:'adult',barnId:'barn',heartLevel:2.5,resourceReady:true},
  {id:'stasis',kind:'cow',lifeStage:'adult',resourceReady:true},
  {id:'babycow',kind:'cow',lifeStage:'baby',barnId:'barn',resourceReady:true},
];
raw=JSON.stringify({worlds:[world],characters:[]});
const workEdge=(W,h,source='natural')=>{hour=h;W.NpcFarmPlots.onClockHour({day,hour:h,source});};
const owner=session('owner');
workEdge(owner,9);
assert.equal(state().storage.milk,undefined,'owner playing cannot lend the hand livestock permission');
world=state();world.farmhands[0].permissions.livestock=true;raw=JSON.stringify({worlds:[world],characters:[]});
const guest=session('visitor');
const beforeWork=raw;
fail=true;workEdge(guest,9);
assert.equal(raw,beforeWork,'failed write cannot debit energy, reset cooldown, or grant goods');
fail=false;workEdge(guest,9);
world=state();
assert.equal(world.storage.milk,1,'inactive worker delivers directly to shared storage');
assert.deepEqual(JSON.parse(JSON.stringify(guest.CookingSystem.storageQualityEntries(world.storage,'milk'))),[{stars:2,count:1}],'worker usefulness controls stored grade, not active player skill');
assert.equal(world.livestock[0].resourceReady,false);
assert.equal(world.livestock[0].daysUntilResource,2);
assert.equal(world.livestock[1].resourceReady,true,'bounded one job per worker per hour');
assert.equal(ledger('hand').energy.spouseHand,48);
assert.equal(world.members.hand.romanceState.family.spouseUsefulness.xp,16);
assert.equal(ledger('hand').log[201].spouseHand['Collected milk'].count,1);
assert.equal(guest.WorkBudget.remaining('spouseHand'),0);
const wrote=writes;
workEdge(guest,9);
assert.equal(writes,wrote,'same hour receipt prevents collecting another animal');
const resident=session('hand');
assert.equal(resident.WorkBudget.remaining('spouseHand'),48);
const receipt=resident.WorkBudget.serialize();
assert.equal(receipt.lastInactiveLivestockHour,201*24+9,'active character serializer preserves offline receipt');
world=state();world.members.hand.npcFarmPlotState.work=JSON.parse(JSON.stringify(receipt));
raw=JSON.stringify({worlds:[world],characters:[]});
workEdge(session('owner'),9);
assert.equal(state().storage.milk,1,'switching characters cannot replay the same work hour');
workEdge(guest,10,'sleep');
assert.equal(state().storage.milk,2);
assert.equal(ledger('hand').energy.spouseHand,46);
workEdge(guest,11);
assert.equal(state().livestock[0].lastPettedDay,201,'next assigned chore pets adult housed animal');
assert.equal(ledger('hand').energy.spouseHand,45);
assert.equal(state().livestock[2].resourceReady,true,'stasis ignored');
assert.equal(state().livestock[3].resourceReady,true,'baby livestock ignored');
workEdge(guest,12);
assert.equal(state().livestock[1].lastPettedDay,undefined,'meal hour outranks work');
console.log('Inactive livestock chores: authorization, atomic collection/grade/cooldown, petting, work XP, replay and member-switch receipt passed.');

// Explicitly test the grant distinction and a reserved newborn-care worker.
world=state();world.farmhands[0].permissions.storage=false;
world.livestock[1].resourceReady=true;world.members.hand.romanceState.family.pregnancy={kind:'spouse_egg',announced:true,born:false};
raw=JSON.stringify({worlds:[world],characters:[]});
workEdge(session('visitor'),13);
assert.equal(state().livestock[1].lastPettedDay,undefined,'egg care interrupts assigned livestock work');
world=state();delete world.members.hand.romanceState.family.pregnancy;raw=JSON.stringify({worlds:[world],characters:[]});
workEdge(session('visitor'),14);
assert.equal(state().storage.milk,2,'livestock-only permission cannot deliver to shared storage');
assert.equal(state().livestock[1].resourceReady,true);
assert.equal(state().livestock[1].lastPettedDay,201,'livestock-only permission still permits petting');
