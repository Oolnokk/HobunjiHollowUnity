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
let raw = JSON.stringify(initial), fail=false, writes=0, reads=0, day=200, hour=8;
const layoutKey = 'hobunji_farm_layout_v3:world'; // Independent persisted farm layout for crop transaction recovery.
const extraStorage = new Map();
let failLayout = false, failAck = false, festival = false; // Separate interruption points after the metadata or layout commit.
const state=()=>JSON.parse(raw).worlds[0];
const ledger=id=>state().members[id]?.npcFarmPlotState?.work;
const recipes=[
  {id:'stew',name:'Stew',description:'',outputTags:[],slots:[{id:'root',label:'Root',accepts:['root'],required:true}]},
  {id:'rare',name:'Rare stew',description:'',outputTags:[],lockedByDefault:true,slots:[{id:'rare',label:'Rare',accepts:['rare'],required:true}]}
];
function session(id, withPlots = false, withProduction = false, withCare = false) {
  const member=state().members[id];
  const profile={characterId:id,worldId:'world',isWorldOwner:id==='owner',membershipRole:id==='owner'?'owner':id==='hand'?'farmhand':'visitor',residence:member.residence,farmhandPermissions:state().farmhands.find(h=>h.characterId===id)?.permissions};
  const inventory={}, defs={
    root:{label:'Root',cookingCategories:['root'],cookingPrimaryEffect:'speed',cookingBaseBoost:1,cookingDefaultStars:3},
    rareRoot:{label:'Rare root',cookingCategories:['rare'],cookingPrimaryEffect:'speed',cookingBaseBoost:1,cookingDefaultStars:3},
    milk:{label:'Milk',cookingCategories:['milk'],cookingPrimaryEffect:'speed',cookingBaseBoost:1,cookingDefaultStars:3},
    yellowDew:{label:'Yellow Uumkao\'ii Dew',cat:'material',tags:['Material','Dew','Uumkao\'ii'],sellPrice:18,spriteColor:0xF3D23A},
    needlegrain:{label:'Needlegrain',cat:'crop',tags:['Grain'],cookingCategories:['grain'],cookingPrimaryEffect:'speed',cookingBaseBoost:1,cookingDefaultStars:3},
  };
  const W={__hobunjiGameStarted:true,__hobunjiPlayerProfile:profile,
    CalendarSystem:{getRawDay:()=>day,getHour:()=>hour,getAbsoluteGameHour:()=>day*24+hour,isInitialized:()=>true,getClockAuthority:()=> 'local'},
    FestivalSystem:{festivalHours:()=>festival},
    HousePieces:{cabinForHome:id=>id===home?{homeId:id,stage:'built'}:null,getFixtureInventory:()=>[]},
    FormatUtils:{clamp:(x,a,b)=>Math.max(a,Math.min(b,x))},
    HobunjiCookingData:{categoryLabels:{},itemNameTokenOverrides:{},identityNameRules:{},effectPrefixVariants:{},processingTiers:{raw:{multiplier:1}},items:{},recipes},
    EffectBuffBar:{registerProvider(){},refresh(){}},addEventListener(){},InventoryStacks:{MAX_TOTAL:999},
    CreatureTextureCache:{create:()=>({})},GameRandom:{random:()=>.5}
  };
  const element=()=>({querySelector:()=>null,querySelectorAll:()=>[],classList:{add(){},remove(){}},setAttribute(){},addEventListener(){}});
  const ctx=vm.createContext({window:W,console,Date,performance:{now:()=>0},setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},
    document:{getElementById:id=>id==='farmPlotsPane'?null:element(),querySelector:()=>null,addEventListener(){}},CustomEvent:class{},
    localStorage:{getItem:key=>key==='hobunjiSaveMeta'?(reads++,raw):extraStorage.get(key)||null,setItem(key,value){
      if(key==='hobunjiSaveMeta'){
        if(fail || (failAck && state().pendingInactivePlotJob && !JSON.parse(value).worlds[0].pendingInactivePlotJob))throw Error('quota');
        raw=value;writes++;
      }else{if(key===layoutKey && failLayout)throw Error('layout quota');extraStorage.set(key,value);}
    }}});
  vm.runInContext(fs.readFileSync('docs/config/romance-config.js','utf8'),ctx);
  for(const f of ['farm-membership','farm-access','world-meta-store','cooking-system','work-budget','family-agenda','romance-family','romance-system','family-meals','farm-animals','npc-farm-plots'])
    vm.runInContext(fs.readFileSync('docs/js/'+f+'.js','utf8'),ctx,{filename:f});
  W.FarmAccess.init({getWorldId:()=>profile.worldId,getPlayerData:()=>profile});
  const careWalkers = []; // Real family lifecycle uses this NPC roster in the paid-trip fixture.
  if(withCare){
    vm.runInContext(fs.readFileSync('docs/js/family-baby-care.js','utf8'),ctx,{filename:'family-baby-care'});
    W.fixtureCareWalkers=careWalkers;
    W.fixtureCareSpawns=[]; W.fixtureCareDespawns=[]; W.fixtureCareTransfers=[];
    W.fixtureNurseries=[];
  }
  W.RomanceSystem.init({npcWalkers:careWalkers,getCurrentArea:()=> withCare ? (W.fixtureArea||'town') : 'town',
    ...(withCare?{
      getPlayerTilePosition:()=>({x:16,z:16}),homeAtInteriorCell:(c,r)=>c>=10&&r>=10?home:null,
      getInteriorFurniture:h=>h===home?W.fixtureNurseries:[],
      isAreaSettled:()=>W.fixtureSettled!==false,
      spawnNpcRecord:async(rec,target)=>{
        const walker={rec,area:target.area,root:{parent:{},position:{x:target.c+.5,z:target.r+.5}},
          transferToArea(area,spot){W.fixtureCareTransfers.push({id:rec.id,area});this.area=area;this.root.position={x:spot.c+.5,z:spot.r+.5};}};
        careWalkers.push(walker);W.fixtureCareSpawns.push({id:rec.id,area:target.area});return walker;
      },
      despawnNpcWalker:walker=>{const i=careWalkers.indexOf(walker);if(i>=0)careWalkers.splice(i,1);W.fixtureCareDespawns.push(walker.rec.id);walker.root.parent=null;}
    }:{})
  });
  // Treat the visitor as a real visitor, not their corrupt historical romance record.
  W.RomanceSystem.restore(id==='visitor'?null:member.romanceState);
  W.CookingSystem.init({ITEM_DEFS:defs,inventory,inventoryItems:[],clampInventoryStack(){},refreshItemScroll(){},buildInventoryGrid(){},refreshActionBar(){},showToast(){},saveMemberWorldData(){},random:()=>.5});
  W.CookingSystem.restore(member.cookingState || {});
  W.WorkBudget.init({calendar:{get day(){return day;}},inventory});
  W.WorkBudget.restore(member.npcFarmPlotState?.work);
  const currentHome=W.FarmAccess.householdHomeId();
  W.fixtureMealDeps = {calendar:{get day(){return day;}},inventory,
    loadStore:()=>W.WorldMetaStore.loadStorage('world'),saveStore:next=>W.WorldMetaStore.saveStorage('world',next),
    homeId:()=>currentHome,hasHousehold:W.FarmAccess.hasHousehold,itemDefs:()=>defs,
    furniture:()=>[{id:'pot',key:'mealPot'}],playerId:()=>id,onFarm:()=>false};
  W.FamilyMeals.init(W.fixtureMealDeps);
  const barns = withProduction ? [] : [{id:'barn',kind:'barn',stage:'built',col:3,row:4}]; // Layout-backed barns are restored from the recovered save below.
  W.fixtureBarns = barns;
  W.FarmAnimals.init({calendar:{get day(){return day;}},inventory,ITEM_DEFS:defs,
    LIVESTOCK_RESOURCE_DEFS:{cow:{itemKey:'milk',cooldownDays:3}},animalObjects:(W.fixtureAnimals=new Set()),
    getFarmBuildings:()=>barns,...(withProduction?{getBarnTiers:()=>({small:{slots:1}}),LIVESTOCK_DIET:{cow:'prey'}}:{}),getCurrentArea:()=> W.fixtureArea || 'town',
    hasFarmPermission:W.FarmAccess.hasFarmPermission});
  if (withPlots) {
    const makeTile=()=>({type:'grass',crop:'',water:0,depth:0,cropAge:0,cropReady:false}); // Real editor uses a sparse day-one baseline.
    const processingFurnitureObjects=new Set(); // Shared actual station instances for capture and production.
    W.fixtureProcessors=processingFurnitureObjects;
    const grid=[[makeTile(),makeTile()]];
    W.fixtureGrid=grid;
    const TileType={GRASS:'grass',WEEDS:'weeds',TILLED:'tilled',RAISED:'raised',TRENCH:'trench'};
    for(const f of ['farm-editor','farm-plot-editor'])vm.runInContext(fs.readFileSync('docs/js/'+f+'.js','utf8'),ctx,{filename:f});
    W.FarmEditor.init({getGrid:()=>grid,getPlayerData:()=>profile,getShippingBoxObject:()=>null,getSupplyBoxObject:()=>null,
      COLS:2,ROWS:1,TileType,CropType:{NONE:''},createDayOneTile:makeTile,processingFurnitureObjects,interiorFurnitureObjects:[],
      getHousePieces:()=>[],getFarmBuildings:()=>withProduction?barns:[],getWorldRoutes:()=>[],getWorldNpcPaths:()=>[],getWorldTransitions:()=>[],
      threeContainer:{addEventListener(){}},debugLog(){},markTileDirty(){},getCurrentArea:()=> 'town',worldObjects:new Map()});
    W.NpcFarmPlots.init({getCurrentArea:()=> W.fixtureArea || 'town',findWalker:id=>W.fixtureWalkers?.get(id),cropData:{root:{seedKey:'rootSeed',cropKey:'root'}},
      farmTileInfo(c,r){const t=grid[r]?.[c];return t&&{tilled:t.type==='tilled',crop:t.crop,ready:t.cropReady,dug:t.type==='trench'&&t.depth>=.6,canTill:t.type==='grass'&&!t.crop,canDig:!t.crop};}});
    W.FarmPlotEditor.init({save:()=>W.FarmEditor.saveFarmLayout()});
    const recovered = W.FarmEditor.loadFarmLayout(); // Same recovered snapshot is used for every layout domain.
    W.FarmEditor.applyFarmLayoutToGrid(recovered);
    if(withProduction){
      barns.push(...(recovered?.buildings||[]));
      W.FarmWorldSettings={read:()=>({world:state()})};
      W.AuthoredFurniture={load:async()=>null,primaryProcessTimeline:()=>null};
      vm.runInContext(fs.readFileSync('docs/config/farm-specializations.js','utf8'),ctx);
      for(const f of ['item-processing','farm-production','dew-vats'])vm.runInContext(fs.readFileSync('docs/js/'+f+'.js','utf8'),ctx,{filename:f});
      const cropData={needlegrain:{cropKey:'needlegrain',growDays:3}};
      W.ItemProcessing.init({ITEM_DEFS:defs,cropData,getActiveInventoryItem:()=>null});
      // Evaluate the actual game factory without booting the Three.js scene.
      const game=fs.readFileSync('docs/game.js','utf8'); // Real furniture job and quality state machine.
      Object.assign(ctx,{inventory,ITEM_DEFS:defs,PROCESSING_METHOD_CLASSES:{grinding:'quick',barrelAging:'aging',squeezing:'quick'},
        PROCESSING_FURNITURE_DEFS:{handMill:{method:'grinding',name:'Hand Mill',icon:'M'},agingBarrel:{method:'barrelAging',name:'Barrel',icon:'B'},
          squeezer:{method:'squeezing',name:'Vat',icon:'V'}},PROCESSING_SFX_KEY:{},AGING_METHODS:new Set(['barrelAging']),AUTHORED_FURNITURE_KEYS:new Set(),
        PROCESS_BURST_S:1.2,scene:{add(){}},buildFurnitureVisual:()=>({position:{set(){}},rotation:{}}),farmSurfaceYAtWorld:()=>0,
        _markOutline(){},_markFurnitureEdgeId(){},baseProcessingHours:W.ItemProcessing.baseProcessHours,hasFarmPermission:W.FarmAccess.hasFarmPermission,
        showToast(){},saveMemberWorldData(){},buildInventoryGrid(){},refreshActionBar(){}});
      const factory=vm.runInContext(game.slice(game.indexOf('      function resolveProcessedBatch('),game.indexOf('      function placeProcessingFurniture('))+'\nmakeProcessingFurniture;',ctx);
      for (const f of recovered?.furniture || []) processingFurnitureObjects.add(factory(f.col,f.row,f.key,f.job,f.rotYDeg));
      W.FarmProduction.init({processingFurnitureObjects,calendar:{get day(){return day;},get time01(){return (hour-6)/24;}},inventory,ITEM_DEFS:defs,cropData,
        COLS:20,ROWS:20,scene:{add(){},remove(){}},worldObjects:new Map(),getGrid:()=>grid,surfaceY:()=>0,
        hasFarmPermission:W.FarmAccess.hasFarmPermission,loadStorage:()=>W.WorldMetaStore.loadStorage('world'),
        saveStorage:stock=>W.WorldMetaStore.saveStorage('world',stock),saveFarmLayout:()=>W.FarmEditor.saveFarmLayout(),debugLog(){}});
      W.FarmProduction.load(recovered?.productionBuildings||[]);
      W.DewVats.init({COLS:2,ROWS:1,TileType,getGrid:()=>grid,processingFurnitureObjects,
        PROCESSING_FURNITURE_DEFS:ctx.PROCESSING_FURNITURE_DEFS,ITEM_DEFS:defs,
        dewItemKey:W.ItemProcessing.dewItemKey,getProcessingOutputs:W.ItemProcessing.getProcessingOutputs,
        loadWorldLivestock:()=>state().livestock||[],saveWorldLivestock(){},hasFarmPermission:W.FarmAccess.hasFarmPermission});
    }
  } else W.NpcFarmPlots.init({getCurrentArea:()=> W.fixtureArea || 'town',findWalker:id=>W.fixtureWalkers?.get(id)});
  return W;
}
const visitor=session('visitor');
const savedKitchen=state().members.hand.cookingState, savedPantry=state().storage[pantryKey];
assert(visitor.CookingSystem.canCookSpare(savedPantry,savedKitchen),'saved recipe unlock permits a preview without switching characters');
assert.equal(savedPantry.rareRoot,4,'preview does not consume stock');
assert(!visitor.CookingSystem.canCookSpare(savedPantry,{}),'visitor recipe policy cannot lend unlocks to an absent resident');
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

// Visit an inactive cabin during breakfast. Actual scoped transaction, actual
// furniture schedule membership, two physical stops and save/re-entry replay.
{
  const baseline={raw,day,hour,writes,reads};
  raw=JSON.stringify(initial);day=200;hour=7.25;
  const W=session('visitor'), meals=W.FamilyMeals;
  let observed=home, present=[];
  const drawn=[], carried=new Set(), bites=[];
  const vector=(x,y,z)=>({x,y,z,copy(v){Object.assign(this,v);}});
  const table={id:'residentTable',key:'tableLong',area:'interior',col:12,row:12,mesh:{position:vector(12.5,0,12.5)}};
  const chair=(id,col)=>({id,key:'chair',area:'interior',tableId:table.id,col,row:13,mesh:{position:vector(col+.5,0,13.5),rotation:{y:Math.PI}}});
  const chairs=[chair('kidChair',12),chair('grownChair',13),chair('spouseChair',14)];
  const pot={id:'residentPot',key:'mealPot',area:'interior',mesh:{position:vector(18.5,0,12.5)}};
  const furniture=[table,...chairs,pot], walkers=new Map(['spouseHand','toddler','grown'].map(id=>[id,{rec:{id},area:'interior',root:{parent:{},position:vector(0,0,0)},avatarGroup:{}}]));
  W.THREE={Box3:class{setFromObject(){return{max:{y:1}};}}};
  W.AuthoredFurniture={load:()=>({then:fn=>fn({})}),peek:()=>null,buildGroup:()=>({position:vector(0,0,0),scale:{setScalar(){}}})};
  W.FurnitureTableSystem={members:(_area,id)=>id===table.id?present:[],isSeatTaken:()=>false,setSeatTarget(){}};
  W.NpcPathfinding={isNpcTileWalkable:()=>true};
  W.NpcDrinkInteraction={setAmbientCarry:({ownerId})=>carried.add(ownerId),clearAmbientCarry:id=>carried.delete(id),
    playAutonomous:(walker,key)=>{bites.push([walker.rec.id,key]);return 1000;}};
  meals.init({...W.fixtureMealDeps,observedHome:()=>observed,homeAtInteriorCell:(c,r)=>c>=10&&r>=10?home:null,
    furniture:h=>h===home?furniture:[],furnitureSize:()=>({fw:3,fd:1}),seatFurniture:k=>k==='chair',walker:id=>walkers.get(id),
    sceneFor:()=>({add:bowl=>{drawn.push(bowl);bowl.parent={remove:b=>{drawn.splice(drawn.indexOf(b),1);b.parent=null;}};}})});
  const household=W.FarmAccess.otherHouseholdNpc('spouseHand').household;
  const target=id=>meals.inactiveTargetFor({id},household);
  function seatChild(id){const seat=target(id);present.push({id,chairId:seat.furnitureId,seatIndex:seat.seatIndex,actor:walkers.get(id)});}
  seatChild('toddler');seatChild('grown');
  meals.tick();
  const spouse=walkers.get('spouseHand');
  function stop(leg,selected=true){
    const t=target('spouseHand');
    assert.equal(t.stationId,'resident_meal_hand_'+leg);
    spouse.currentScheduleTarget=selected?t:{stationId:'nursery'};
    spouse.root.position=vector(t.c+.5,0,t.r+.5);
    meals.tick();meals.tick();
  }
  const untouched=raw;
  stop('pot',false);assert.equal(raw,untouched,'other agenda cannot settle a meal merely by passing the pot');
  fail=true;stop('pot');assert.equal(raw,untouched,'failed visible service has no debit or receipt');
  assert.equal(drawn.length,0);assert.equal(meals.snapshot().debug.residentService.receipt,null);
  fail=false;
  // Leaving and re-entering resets only the presentation retry timer.
  observed=undefined;meals.tick();observed=home;meals.tick();
  stop('pot');assert.equal(state().storage[pantryKey].rareRoot,3);
  assert.equal(state().storage.__pantry.root,5,'only the observed cabin commits early');
  assert.equal(drawn.length,0,'payment at the pot is not delivery');
  assert.equal(writes,baseline.writes+1);
  stop('table');assert.equal(drawn.length,1);assert.equal(carried.size,0);
  assert.deepEqual(bites[0],['toddler','festival_bowl']);
  stop('pot');stop('table');stop('pot');stop('table');
  assert.equal(drawn.length,3);assert.equal(writes,baseline.writes+1,'all bowls share the one dish receipt');
  assert.equal(ledger('hand').energy.grown,3);
  assert.equal(meals.snapshot().debug.bowls.length,0,'resident bowls never become local player bowls');
  observed=undefined;meals.tick();assert.equal(drawn.length,0,'leaving removes only resident visuals');
  observed=home;meals.tick();stop('pot');stop('table');
  assert.equal(writes,baseline.writes+1,'reentering a paid meal is presentation only');
  edge(W,8);assert.equal(drawn.length,0,'meal boundary cleans up visuals');
  assert.equal(state().storage[pantryKey].rareRoot,3);assert.equal(state().storage.__pantry.root,4,'owner gets normal offscreen settlement');
  assert.equal(writes,baseline.writes+2);
  ({raw,day,hour,writes,reads}=baseline);
  console.log('Observed inactive meal: scoped atomic payment, interrupted/failed trip, delivery, eating, re-entry and hour fallback passed.');
}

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
const paidTask = (W,id='spouseHand') => W.FarmAccess.otherHouseholdNpc(id)?.household?.lastInactiveTask || null;
const projected = (W,id='spouseHand') => W.NpcFarmPlots.inactiveTargetFor({id}, W.FarmAccess.otherHouseholdNpc(id)?.household);

const owner=session('owner');
workEdge(owner,9);
assert.equal(state().storage.milk,undefined,'owner playing cannot lend the hand livestock permission');
world=state();world.farmhands[0].permissions.livestock=true;raw=JSON.stringify({worlds:[world],characters:[]});
const guest=session('visitor');
const beforeWork=raw;
festival=true;workEdge(guest,9);festival=false;
assert.equal(raw,beforeWork,'festival suspends detached livestock work');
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
assert.equal(paidTask(guest).job,'livestockCollect');
assert.equal(paidTask(guest).livestockId,'cow1');
assert.equal(projected(guest).activity,'collecting livestock goods','a mere visitor sees the paid chore on the real farm schedule');
assert.equal(guest.RomanceSystem._test.offlineSpouseTarget({id:'spouseHand'}).inactiveFarmwork,true);
guest.fixtureArea='farm';
assert.equal(projected(guest),null,'never act on a missing live animal in the observed farm');
const cow={livestockId:'cow1',col:6,row:7};guest.fixtureAnimals.add(cow);
let site=guest.FarmAnimals.inactiveWorkSite(paidTask(guest));
assert.equal(site.c,6);assert.equal(site.r,7);
const cowTarget=projected(guest);
cow.col=9;
assert.notEqual(projected(guest).c,cowTarget.c,'moving livestock changes the worker destination');
const beforePresentation=raw, beforeReads=reads;
for(let i=0;i<20;i++) assert.equal(projected(guest).activity,'collecting livestock goods');
assert.equal(reads,beforeReads,'cached projection performs no metadata reads');
assert.equal(raw,beforePresentation,'repeated schedule resolution does not pay, pet or collect again');
assert.equal(guest.NpcFarmPlots.snapshot().familyChores.length,0,'no live active-worker claim for receipt visuals');
guest.fixtureArea='town';
const wrote=writes;
workEdge(guest,9);
assert.equal(writes,wrote,'same hour receipt prevents collecting another animal');
const resident=session('hand');
assert.equal(resident.WorkBudget.remaining('spouseHand'),48);
const receipt=resident.WorkBudget.serialize();
assert.equal(receipt.lastInactiveLivestockHour,201*24+9,'active character serializer preserves offline receipt');
assert.equal(receipt.lastInactiveTask.livestockId,'cow1','character switching preserves the validated presentation receipt');
world=state();world.members.hand.npcFarmPlotState.work=JSON.parse(JSON.stringify(receipt));
raw=JSON.stringify({worlds:[world],characters:[]});
workEdge(session('owner'),9);
assert.equal(state().storage.milk,1,'switching characters cannot replay the same work hour');
workEdge(guest,10,'sleep');
assert.equal(state().storage.milk,2);
assert.equal(ledger('hand').energy.spouseHand,46);
assert.equal(paidTask(guest),null,'skipped jobs do not replay a natural-hour animation');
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

// Use the real layout/editor and metadata transaction, including failure after payment.
world=state();day=202;
world.members.hand.romanceState.family.farmChores={};
world.farmhands[0].permissions={plant:true,harvest:true,storage:true,alterFarm:true};
world.storage.rootSeed=3;
world.members.hand.npcFarmPlotState.work.energy.spouseHand=50;
raw=JSON.stringify({worlds:[world],characters:[]});
extraStorage.set(layoutKey,JSON.stringify({version:3,tiles:[],water:[],farmPlots:[
  {id:'field',kind:'till',crop:'root',tiles:[[0,0]],workers:['spouseHand']},
  {id:'trench',kind:'dig',tiles:[[1,0]],workers:[]}
]}));
let cropSession=session('owner',true);
const tile=()=>cropSession.fixtureGrid[0][0];
assert(cropSession.FarmPlotEditor.family().some(p=>p.id==='spouseHand'),'owner can assign an inactive resident spouse');
assert(!cropSession.FarmPlotEditor.family().some(p=>p.id==='pendingSpouse'||p.id==='visitorSpouse'||p.id==='baby'));
assert.equal(cropSession.FarmPlotEditor.updateFamilyPlot('field',{workers:['spouseHand']}),true);
const beforeCrop=raw;
festival=true;workEdge(cropSession,9);festival=false;
assert.equal(raw,beforeCrop,'festival suspends detached crop work');
assert.equal(tile().type,'grass');
fail=true;workEdge(cropSession,9);fail=false;
assert.equal(raw,beforeCrop,'metadata rejection does not pay or modify farm');
assert.equal(tile().type,'grass');
workEdge(cropSession,9);
assert.equal(tile().type,'tilled');
assert.equal(projected(cropSession).toolKey,'bronzehoe','paid till uses ordinary hoe animation');
assert.equal(projected(cropSession).id.startsWith('inactive-farmwork:'),true);
assert.equal(cropSession.RomanceSystem._test.offlineSpouseTarget({id:'spouseHand'}).inactiveFarmwork,true);
assert.equal(ledger('hand').energy.spouseHand,47);
assert(!state().pendingInactivePlotJob);
workEdge(cropSession,9);
assert.equal(tile().crop,'','replaying hour cannot sow another job');
failLayout=true;workEdge(cropSession,10);failLayout=false;
assert.equal(tile().crop,'root','paid seed is applied to memory even if primary layout write fails');
assert.equal(state().storage.rootSeed,2);
assert.equal(ledger('hand').energy.spouseHand,45);
assert(state().pendingInactivePlotJob);
assert.equal(paidTask(cropSession),null,'no presentation while the paid layout patch is pending');
assert.equal(JSON.parse(extraStorage.get(layoutKey)).tiles[0].crop,'');
cropSession=session('owner',true); // Abrupt reload: original layout plus pending metadata.
assert.equal(tile().crop,'root');
assert(!state().pendingInactivePlotJob);
assert.equal(projected(cropSession).activity,'sowing seeds','reload recovers both crop and same-hour destination');
workEdge(cropSession,10);
assert.equal(state().storage.rootSeed,2);
tile().cropReady=true;tile().cropAge=10;tile().fertilized=true;
assert(cropSession.FarmEditor.saveFarmLayout());
const rootCount=state().storage.root;
failAck=true;workEdge(cropSession,11);failAck=false;
assert.equal(state().storage.root,rootCount+1);
assert.equal(tile().crop,'');
assert(!tile().fertilized);
assert(state().pendingInactivePlotJob,'layout committed but metadata acknowledgement failed');
assert.equal(projected(cropSession),null,'unacknowledged harvest cannot animate');
tile().crop='root';tile().cropAge=1; // A later ordinary player change must not be erased by recovery.
assert(cropSession.FarmEditor.saveFarmLayout());
assert(!state().pendingInactivePlotJob);
cropSession=session('owner',true);
assert.equal(tile().cropAge,1);
assert.equal(projected(cropSession),null,'player replacement crop cancels obsolete harvest presentation');
assert.equal(state().storage.root,rootCount+1);
assert.equal(ledger('hand').energy.spouseHand,43);
assert.equal(session('hand',true).WorkBudget.serialize().lastInactivePlotHour,day*24+11);
assert(cropSession.FarmPlotEditor.updateFamilyPlot('trench',{workers:['spouseHand']}));
workEdge(cropSession,12);
assert.equal(cropSession.fixtureGrid[0][1].type,'grass','work pauses at meal boundary');
workEdge(cropSession,13);
assert.equal(cropSession.fixtureGrid[0][1].type,'trench');
assert.equal(projected(cropSession).toolActivity,'dig','paid dig uses existing dig animation');
assert.equal(projected(cropSession).toolKey,'pickshovel');
assert.equal(ledger('hand').energy.spouseHand,39);
console.log('Inactive crop plots: owner assignment, atomic stock/energy, layout recovery, replay, till/seed/harvest/dig and meal priority passed.');
// A host's permissions must never be lent to an inactive worker.
world=state();
world.farmhands[0].permissions={plant:true};
raw=JSON.stringify({worlds:[world],characters:[]});
tile().cropReady=true;tile().cropAge=10;cropSession.FarmEditor.saveFarmLayout();
cropSession=session('owner',true);
const denied=raw;
workEdge(cropSession,14);
assert.equal(raw,denied,'plant alone cannot harvest into storage or dig trenches');
assert.equal(tile().cropReady,true);
world=state();world.farmhands[0].permissions={plant:true,harvest:true,storage:true};
raw=JSON.stringify({worlds:[world],characters:[]});
cropSession=session('owner',true);
workEdge(cropSession,14);
assert.equal(tile().crop,'');
assert.equal(state().storage.root,rootCount+2);
console.log('Inactive crop plots: per-member grants checked independently of host permissions.');

// Trough jobs use the same paid layout receipt. Reopening with another
// character must restore the shared food slots, not charge the same fodder.
world=state();day=203;hour=9;
world.farmhands[0].permissions={livestock:true,storage:false};
world.members.hand.romanceState.family.farmChores={livestock:'spouseHand',processing:{mill:{workerId:'spouseHand',inputs:['needlegrain']}}};
world.storage.needlegrain=2;
world.members.hand.npcFarmPlotState.work.energy.spouseHand=50;
world.livestock=[{id:'cow1',kind:'cow',lifeStage:'adult',barnId:'barn',troughIndex:0,resourceReady:false,lastPettedDay:day}];
world.storage.plantFodder=2;world.storage.meatFodder=2;
raw=JSON.stringify({worlds:[world],characters:[]});
extraStorage.set(layoutKey,JSON.stringify({version:3,tiles:[],water:[],buildings:[{id:'barn',kind:'barn',stage:'built',tier:'small',col:3,row:4,w:3,h:3,troughs:[{slots:Array(7).fill(null)}]}],productionBuildings:[{id:'mill',key:'windmillSmall',col:8,row:8,queue:[],ready:[],nextAt:null}]}));
let chores=session('owner',true,true);
const slots=()=>chores.fixtureBarns[0].troughs[0].slots;
workEdge(chores,9);
assert.equal(slots()[0],null,'inactive livestock permission alone cannot withdraw shared fodder');
world=state();world.farmhands[0].permissions.storage=true;raw=JSON.stringify({worlds:[world],characters:[]});
chores=session('owner',true,true);
fail=true;workEdge(chores,9);fail=false;
assert.equal(slots()[0],null,'failed metadata write does not fill a slot');
assert.equal(state().storage.plantFodder,2);
failLayout=true;workEdge(chores,9);failLayout=false;
assert.equal(slots()[0],'plantFodder');
assert.equal(state().storage.plantFodder,1);
assert.equal(state().storage.meatFodder,2,'diet-appropriate fodder only');
assert.equal(ledger('hand').energy.spouseHand,49);
assert(state().pendingInactivePlotJob?.troughs?.length);
chores=session('visitor',true,true);
assert.equal(slots()[0],'plantFodder');
assert(!state().pendingInactivePlotJob);
workEdge(chores,9);
assert.equal(state().storage.plantFodder,1,'same clock edge never repeats a paid refill');
failAck=true;workEdge(chores,10);failAck=false;
assert.equal(slots()[1],'plantFodder');
assert(state().pendingInactivePlotJob);
slots()[0]=null; // Ordinary later consumption survives acknowledgement retry.
assert(chores.FarmEditor.saveFarmLayout());
chores=session('owner',true,true);
assert.equal(slots()[0],null);
assert.equal(slots()[1],'plantFodder');
assert.equal(state().storage.plantFodder,undefined);
assert.equal(ledger('hand').energy.spouseHand,48);
assert.equal(chores.FarmProduction.serialize()[0].queue.length,0,'livestock work outranks assigned processing and blocks a second job per hour');
assert.equal(state().storage.needlegrain,2);
console.log('Inactive troughs: diet, grants, one slot per job, write failure, replay and later consumption passed.');

// Large production queue: actual authored windmill recipe and yield, with
// the worker's grade and real shared storage rather than the active Pack.
world=state();
world.members.hand.romanceState.family.farmChores={processing:{mill:{workerId:'spouseHand',inputs:['needlegrain']}}};
world.farmhands[0].permissions={storage:false};
world.storage.needlegrain=2;
raw=JSON.stringify({worlds:[world],characters:[]});
chores=session('owner',true,true);
const mill=()=>chores.FarmProduction.serialize().find(entry=>entry.id==='mill');
workEdge(chores,11);
assert.equal(mill().queue.length,0,'owner cannot lend storage permission to inactive processor worker');
world=state();world.farmhands[0].permissions.storage=true;raw=JSON.stringify({worlds:[world],characters:[]});
chores=session('owner',true,true);
festival=true;workEdge(chores,11);festival=false;
assert.equal(mill().queue.length,0,'festival suspends detached processing');
assert.equal(state().storage.needlegrain,2);
fail=true;workEdge(chores,11);fail=false;
assert.equal(mill().queue.length,0,'failed payment does not start the batch');
assert.equal(state().storage.needlegrain,2);
failLayout=true;workEdge(chores,11);failLayout=false;
assert.equal(mill().queue[0].itemKey,'needlegrain');
assert.equal(mill().queue[0].stars,2);
assert.equal(mill().queue[0].familyOwned,true);
assert.equal(state().storage.needlegrain,1);
assert(state().pendingInactivePlotJob?.processors?.length);
chores=session('visitor',true,true);
assert.equal(mill().queue[0].count,1);
assert(!state().pendingInactivePlotJob);
assert.equal(projected(chores).activity,'loading the processor','building job routes the paid worker to its front edge');
workEdge(chores,11);
assert.equal(state().storage.needlegrain,1);
assert.equal(ledger('hand').energy.spouseHand,46);
day+=2;hour=9;chores.FarmProduction.tick();
assert.equal(mill().queue.length,0);
assert.equal(mill().ready[0].count,3);
assert.equal(mill().ready[0].key,'needlegrainFlour');
failAck=true;workEdge(chores,9);failAck=false;
assert.equal(mill().ready.length,0);
assert.equal(state().storage.needlegrainFlour,3);
assert(state().pendingInactivePlotJob);
chores=session('owner',true,true);
assert.equal(mill().ready.length,0);
assert(!state().pendingInactivePlotJob);
assert.equal(projected(chores).activity,'collecting processed goods','ready goods are represented at the same processor');
workEdge(chores,9);
assert.equal(state().storage.needlegrainFlour,3,'collection does not duplicate after reload');
assert.equal(ledger('hand').energy.spouseHand,44);
assert.equal(session('hand',true,true).WorkBudget.serialize().lastInactivePlotHour,day*24+9);
console.log('Inactive large processors: assigned recipe, member permissions, quality/yield, queue and collection recovery, and replay passed.');

// Real small-station codecs and one mixed-domain receipt: an absent owner
// operates a building while an absent farmhand operates furniture.
world=state();day+=1;hour=10;
world.members.owner.npcFarmPlotState={work:{day,energy:{spouseOwner:50},log:{}}};
world.members.owner.romanceState.family.farmChores={processing:{mill:{workerId:'spouseOwner',inputs:['needlegrain']}}};
const smallId='processor_handMill_1_0', agingId='processor_agingBarrel_0_0';
world.members.hand.romanceState.family.farmChores={processing:{[smallId]:{workerId:'spouseHand',inputs:['needlegrain']}}};
world.members.hand.npcFarmPlotState.work.energy.spouseHand=50;
world.storage.needlegrain=4;
raw=JSON.stringify({worlds:[world],characters:[]});
const snapshot=JSON.parse(extraStorage.get(layoutKey));
snapshot.furniture=[{key:'handMill',col:1,row:0,rotYDeg:90},{key:'agingBarrel',col:0,row:0,rotYDeg:180}];
extraStorage.set(layoutKey,JSON.stringify(snapshot));
chores=session('visitor',true,true);
const station=id=>[...chores.fixtureProcessors].find(o=>o.id===id);
fail=true;workEdge(chores,10);fail=false;
assert.equal(station(smallId).getJob(),null);
assert.equal(mill().queue.length,0);
assert.equal(state().storage.needlegrain,4);
failLayout=true;workEdge(chores,10);failLayout=false;
assert.equal(state().pendingInactivePlotJob.processors.length,2,'mixed household receipt covers building and furniture');
assert.equal(station(smallId).getJob().kind,'timed');
assert.equal(station(smallId).getJob().inputStars,2);
assert.equal(station(smallId).getJob().readyAtGameHour,day*24+11);
assert.equal(mill().queue.length,1);
assert.equal(state().storage.needlegrain,2);
chores=session('owner',true,true);
assert.equal(station(smallId).getJob().source,'family-chore');
assert.equal(projected(chores).activity,'loading the processor','furniture processors also have a real worksite');
assert.equal(station(smallId).rotYDeg,90);
assert.equal(mill().queue.length,1);
assert(!state().pendingInactivePlotJob);
workEdge(chores,10);
assert.equal(state().storage.needlegrain,2,'repeated hour does not debit again');
const flourBefore=state().storage.needlegrainFlour;
failAck=true;workEdge(chores,11);failAck=false;
assert.equal(station(smallId).getJob(),null);
assert.equal(state().storage.needlegrainFlour,flourBefore+1);
assert(state().pendingInactivePlotJob);
chores=session('visitor',true,true);
assert.equal(station(smallId).getJob(),null);
assert(!state().pendingInactivePlotJob);
assert.equal(state().storage.needlegrainFlour,flourBefore+1);
assert.equal(ledger('hand').energy.spouseHand,46);
world=state();world.members.hand.romanceState.family.farmChores={processing:{[agingId]:{workerId:'spouseHand',inputs:['needlegrain']}}};
world.members.owner.romanceState.family.farmChores={};raw=JSON.stringify({worlds:[world],characters:[]});
chores=session('visitor',true,true);
workEdge(chores,12); // Noon meal has priority, so choose the next represented work hour.
workEdge(chores,13);
assert.equal(station(agingId).getJob().kind,'aging');
const readyHour=station(agingId).getJob().readyAtGameHour;
assert.equal(readyHour,day*24+13+168);
assert.equal(station(agingId).getJob().inputStars,2);
workEdge(chores,14);assert.equal(station(agingId).getJob().readyAtGameHour,readyHour);
day+=7;hour=14;chores=session('visitor',true,true);
failLayout=true;workEdge(chores,14);failLayout=false;
assert.equal(state().storage.needlegrainSake,1);
assert.equal(station(agingId).getJob(),null);
assert.equal(state().pendingInactivePlotJob.processors[0].after,null);
chores=session('hand',true,true);
assert.equal(station(agingId).getJob(),null);
assert.equal(station(agingId).rotYDeg,180);
assert.equal(state().storage.needlegrainSake,1);
assert(!state().pendingInactivePlotJob);
console.log('Inactive small processors: real timed and aging recipes, mixed receipts, absolute clock, interrupted loading/collection, and member switches passed.');

// Saved vat eligibility is evaluated without registering or spawning another
// household's child, and without lending the visitor storage privileges.
world=state();
world.livestock=[];
const vatId='processor_squeezer_0_1';
const toddler=world.members.hand.romanceState.family.children.find(c=>c.id==='toddler');
toddler.vatId=vatId;
assert.equal(chores.DewVats.hasSavedVatWorker(world,'visitor',vatId,day),true);
toddler.carryBy='player';
assert.equal(chores.DewVats.hasSavedVatWorker(world,'visitor',vatId,day),false);
toddler.carryBy=null;toddler.followPlayer=true;
assert.equal(chores.DewVats.hasSavedVatWorker(world,'visitor',vatId,day),false);
toddler.vatId=null;
world.members.hand.romanceState.family.children.find(c=>c.id==='baby').vatId=vatId;
// Reset age to newborn; the real maturity check rejects basket infants.
world.members.hand.romanceState.family.children.find(c=>c.id==='baby').bornRawDay=day;
assert.equal(chores.DewVats.hasSavedVatWorker(world,'visitor',vatId,day),false);
chores.CreatureGenetics={creatureSizeClass:(_kind,genotype)=>genotype.size};
world.livestock=[{id:'livestock',kind:'cow',genotype:{size:'small'},assignedVatId:vatId,barnId:'barn'}];
assert.equal(chores.DewVats.hasSavedVatWorker(world,'visitor',vatId,day),true);
world.livestock[0].barnId=null;
assert.equal(chores.DewVats.hasSavedVatWorker(world,'visitor',vatId,day),false);
console.log('Inactive vat eligibility: housed Small livestock and available saved children only.');

// Dedicated vat work consumes a real farm dew pile and creates the real two-output
// recipe under a single recoverable receipt with no work-point debit.
day+=1;hour=9;world=state();
world.livestock=[];
world.members.owner.romanceState.family.farmChores={};
world.members.hand.romanceState.family.farmChores={};
world.members.hand.romanceState.family.children.find(c=>c.id==='baby').vatId=null;
const childVatId='processor_squeezer_1_0';
const savedChild=world.members.hand.romanceState.family.children.find(c=>c.id==='toddler');
Object.assign(savedChild,{vatId:childVatId,carryBy:null,followPlayer:false,lastVatWorkDay:day-1});
world.farmhands[0].permissions.storage=false;
raw=JSON.stringify({worlds:[world],characters:[]});
const vatLayout=JSON.parse(extraStorage.get(layoutKey));
vatLayout.furniture=[{key:'squeezer',col:1,row:0,rotYDeg:90}];
vatLayout.tiles=[{c:0,r:0,type:'grass',depth:0,crop:'',dewPile:'yellow',cropAge:0,cropReady:false,fertilized:false}];
extraStorage.set(layoutKey,JSON.stringify(vatLayout));
chores=session('owner',true,true);
assert.equal(chores.DewVats.reservedInactiveVatWorker(childVatId).id,'toddler');
workEdge(chores,9);
assert.equal(station(childVatId).getJob(),null,'active owner cannot lend storage permission to absent resident');
assert.equal(chores.fixtureGrid[0][0].dewPile,'yellow');
world=state();world.farmhands[0].permissions.storage=true;
raw=JSON.stringify({worlds:[world],characters:[]});
chores=session('visitor',true,true);
const beforeEnergy=ledger('hand').energy.toddler;
const beforeChild=()=>state().members.hand.romanceState.family.children.find(c=>c.id==='toddler');
const beforeXp=beforeChild().usefulnessXp || 0;
fail=true;workEdge(chores,9);fail=false;
assert.equal(station(childVatId).getJob(),null);
assert.equal(chores.fixtureGrid[0][0].dewPile,'yellow');
assert.equal(beforeChild().lastVatWorkDay,day-1);
failLayout=true;workEdge(chores,9);failLayout=false;
let vatReceipt=state().pendingInactivePlotJob;
assert.equal(vatReceipt.kind,'vat-dew');
assert.equal(vatReceipt.tiles[0].beforeDewPile,'yellow');
assert.equal(vatReceipt.processors[0].after.familyVatWorkerId,'toddler');
const persistedVatLayout=JSON.parse(extraStorage.get(layoutKey));
assert(chores.FarmEditor.validateInactiveLayoutPatch(persistedVatLayout,vatReceipt));
assert(!chores.FarmEditor.validateInactiveLayoutPatch(persistedVatLayout,{...vatReceipt,tiles:[{...vatReceipt.tiles[0],beforeDewPile:'red'}]}));
assert(!chores.FarmEditor.validateInactiveLayoutPatch(persistedVatLayout,{...vatReceipt,tiles:[{...vatReceipt.tiles[0],vatId:'wrong'}]}));
assert(!chores.FarmEditor.validateInactiveLayoutPatch(persistedVatLayout,{...vatReceipt,kind:'unknown'}));
assert.equal(station(childVatId).getJob().yieldMultiplier,2);
assert.equal(station(childVatId).getJob().outputs.length,2);
assert.equal(chores.fixtureGrid[0][0].dewPile,'');
assert.equal(beforeChild().lastVatWorkDay,day);
assert(beforeChild().usefulnessXp>beforeXp);
assert.equal(ledger('hand').energy.toddler,beforeEnergy);
assert.equal(ledger('hand').log[day].toddler['Squeezed dew at the vat'].count,1);
assert.equal(ledger('hand').log[day].toddler['Squeezed dew at the vat'].points,0);
chores=session('visitor',true,true);
assert(!state().pendingInactivePlotJob);
assert(!chores.fixtureGrid[0][0].dewPile);
assert.equal(station(childVatId).rotYDeg,90);
assert.equal(station(childVatId).getJob().familyVatOwnerId,'hand');
// A second pile may appear on the same day, but must not be consumed again.
chores.fixtureGrid[0][0].dewPile='yellow';chores.FarmEditor.saveFarmLayout();
const milkKey=chores.ItemProcessing.dewMilkKey('yellow'), curdsKey=chores.ItemProcessing.dewCurdsKey('yellow');
const milkBefore=state().storage[milkKey]||0, curdsBefore=state().storage[curdsKey]||0;
failAck=true;workEdge(chores,13);failAck=false;
assert.equal(station(childVatId).getJob(),null);
assert.equal(state().storage[milkKey],milkBefore+2);
assert.equal(state().storage[curdsKey],curdsBefore+2);
assert(state().pendingInactivePlotJob);
chores=session('visitor',true,true);
assert(!state().pendingInactivePlotJob);
workEdge(chores,14);
assert.equal(state().storage[milkKey],milkBefore+2);
assert.equal(state().storage[curdsKey],curdsBefore+2);
assert.equal(chores.fixtureGrid[0][0].dewPile,'yellow');
assert.equal(station(childVatId).getJob(),null);
assert.equal(ledger('hand').log[day].toddler['Squeezed dew at the vat'].count,1);
// A later represented workday may start the next batch, including skipped time.
day++;festival=true;workEdge(chores,9,'skip');festival=false;
assert.equal(station(childVatId).getJob(),null,'festival suspends detached squeezing even on a skipped hour');
assert.equal(chores.fixtureGrid[0][0].dewPile,'yellow');
workEdge(chores,10,'skip');
assert.equal(station(childVatId).getJob().familyVatOwnerId,'hand');
assert.equal(beforeChild().lastVatWorkDay,day);
assert(!chores.fixtureGrid[0][0].dewPile);
console.log('Dedicated inactive vat: reservation, isolated grants, atomic dew/start, recovery, zero-point XP/log, output collection and once-daily replay passed.');

// A paid child worker uses the real child schedule, not the home/play fallback.
world=state();day+=1;hour=9;
world.farmhands[0].permissions={plant:true,storage:true};
world.members.hand.romanceState.family.farmChores={};
const grown=world.members.hand.romanceState.family.children.find(c=>c.id==='grown');
Object.assign(grown,{vatId:null,carryBy:null,followPlayer:false});
world.members.hand.npcFarmPlotState.work.energy.grown=50;
raw=JSON.stringify({worlds:[world],characters:[]});
extraStorage.set(layoutKey,JSON.stringify({version:3,tiles:[],water:[],farmPlots:[
  {id:'child-field',kind:'till',crop:'root',tiles:[[0,0]],workers:['grown']}
]}));
const childSession=session('visitor',true);
workEdge(childSession,9);
const childHousehold=childSession.FarmAccess.otherHouseholdNpc('grown').household;
assert.equal(projected(childSession,'grown').toolKey,'bronzehoe');
childSession.NpcFarmPlots.registerMap('town',[{id:'old-town-field',kind:'till',tiles:[[4,5]],tillers:['grown'],startWorked:false}]);
assert.equal(childSession.NpcFarmPlots.targetFor({id:'grown'}),null,'paid family duty also blocks former town field claims');
assert.equal(childSession.RomanceFamily._test.offlineChildTarget(grown,childHousehold).inactiveFarmwork,true);
assert.equal(projected(childSession,'baby'),null,'unassigned infant never inherits another member’s paid job');
const paid=raw;childSession.NpcFarmPlots.tick();childSession.NpcFarmPlots.tick();
assert.equal(raw,paid,'native farmwork tick cannot consume a visual receipt');
assert.equal(childSession.NpcFarmPlots.snapshot().claims.length,0);
assert.equal(childSession.NpcFarmPlots.snapshot().inactivePresentation.find(entry=>entry.characterId==='hand').task.worker,'grown');
assert.equal(projected(childSession,'grown').activity,'tilling the soil');
childSession.NpcFarmPlots.registerFarmPlots([{id:'child-field',kind:'till',crop:'root',tiles:[[0,0]],workers:[]}]);
assert.equal(projected(childSession,'grown'),null,'reassignment removes the paid worker’s stale route');
childSession.NpcFarmPlots.registerFarmPlots([{id:'child-field',kind:'till',crop:'root',tiles:[[0,0]],workers:['grown']}]);
const taskTarget=projected(childSession,'grown');
assert(taskTarget);
const walker={area:'farm',root:{parent:{},position:{x:taskTarget.c+.5,z:taskTarget.r+.5}},currentScheduleTarget:{id:'meal'}};
childSession.fixtureWalkers=new Map([['grown',walker]]);
const progress=()=>childSession.NpcFarmPlots.snapshot().inactivePresentation.find(entry=>entry.characterId==='hand').presentation;
childSession.fixtureArea='farm';
for(let i=0;i<12;i++)childSession.NpcFarmPlots.tick();
assert.equal(progress().seconds,0,'another chosen schedule cannot advance presentation');
walker.currentScheduleTarget=taskTarget;
childSession.fixtureArea='town';
for(let i=0;i<12;i++)childSession.NpcFarmPlots.tick();
assert.equal(progress().seconds,0,'off-area actors do not rehearse animations');
childSession.fixtureArea='farm';
walker.root.visible=false;
childSession.NpcFarmPlots.tick();
assert.equal(progress().seconds,0,'hidden rigs do not advance observed work');
walker.root.visible=true;
for(let i=0;i<7;i++)childSession.NpcFarmPlots.tick();
assert.equal(progress().done,false,'native four-second till duration, not a full-hour tool loop');
childSession.NpcFarmPlots.tick();
assert.equal(progress().done,true);
assert.equal(projected(childSession,'grown'),null,'worker returns to their ordinary schedule after one visible action');
childSession.FarmAccess.invalidateOtherHouseholds();
assert.equal(projected(childSession,'grown'),null,'cached roster refresh does not repeat a completed animation');
assert.equal(raw,paid,'even observed completion changes no money, points, XP, tile or resource save');
const corrupted={...ledger('hand'),lastInactiveTask:{...ledger('hand').lastInactiveTask,stamp:day*24+10}};
assert.equal(childSession.WorkBudget.paidSavedTask(corrupted),null,'a visual task without matching paid-hour receipt is rejected');

hour=10;
assert.equal(projected(childSession,'grown'),null,'expired receipt cannot make a worker repeat a prior hour');
assert.equal(session('hand',true).FarmAccess.otherHouseholdNpc('grown'),null,'active child follows only the ordinary current household path');
console.log('Inactive job presentation: durable validated receipts, owner/visitor/child schedule, real sites, native tools, no replay or pay, and stale route cleanup passed.');

// Verify the production family schedule, actual paid task, child rig transfer,
// off-map disposal and reappearance all agree on the same household trip.
(async()=>{
  const revised=state(); day++;hour=9;
  const family=revised.members.hand.romanceState.family;
  const infant={id:'trip-baby',name:'Fern',speciesId:'kenkari',gender:'female',bornRawDay:day,otherParentId:'spouseHand',basketId:'trip-cup'};
  family.children=[infant];family.farmChores={};family.pregnancy=null;
  revised.farmhands[0].permissions={plant:true,storage:true};
  revised.members.hand.npcFarmPlotState.work.energy.spouseHand=50;
  raw=JSON.stringify({worlds:[revised],characters:[]});
  extraStorage.set(layoutKey,JSON.stringify({version:3,tiles:[],water:[],farmPlots:[
    {id:'parent-field',kind:'till',crop:'root',tiles:[[0,0]],workers:['spouseHand']}
  ]}));
  const W=session('visitor',true,false,true);
  W.fixtureArea='interior';
  W.fixtureNurseries=[{id:'trip-cup',key:'babyBasket',col:17,row:16,area:'interior'}];
  const parent={rec:{id:'spouseHand'},area:'interior',root:{parent:{},position:{x:16.5,z:16.5}}};
  W.fixtureCareWalkers.push(parent);W.fixtureWalkers=new Map([['spouseHand',parent]]);
  const calls=[], released=[]; // The real carry renderer is separately exercised by test-family-baby-burdens.
  W.FamilyBabyBurdens={spouseCarry(c,b,p,pose,persist,residentOnly){
    assert.equal(residentOnly,true);assert.equal(persist,null);assert.equal(b.area,p.area);
    c.carryBy='spouse';c.carryPose=pose;calls.push({id:c.id,area:p.area,pose});return true;
  },returnToBasket(c,b,residentOnly){assert.equal(residentOnly,true);assert.equal(b.id,'trip-cup');return true;},
  discardResident:id=>released.push(id)};
  const update=()=>W.RomanceFamily._test.updateOfflineChildren();
  const schedule=()=>W.RomanceSystem._test.offlineSpouseTarget(parent.rec);
  const childTarget=()=>W.RomanceFamily._test.offlineChildTarget(infant,W.FarmAccess.otherHouseholdNpc(infant.id).household);
  const find=()=>W.fixtureCareWalkers.find(w=>w.rec.id===infant.id);
  const flush=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();await Promise.resolve();};
  workEdge(W,9);
  assert.equal(W.FarmAccess.otherHouseholdNpc(infant.id).household.lastInactiveTask.worker,'spouseHand','trip derives from a real committed paid task');
  const receipt=raw, writesBefore=writes;
  assert.equal(schedule().activity,'getting the baby ready for work');
  assert.equal(childTarget().c,17);
  update();await flush();
  assert.equal(W.fixtureCareSpawns.length,1);assert.equal(find().area,'interior');
  W.FamilyBabyCare.tickInactive();
  assert.equal(calls.at(-1).pose,'back');
  assert.equal(schedule().inactiveFarmwork,true,'parent now takes the paid route');
  assert.equal(childTarget().residentCarry,true);
  W.fixtureArea='farm';parent.area='farm';parent.root.position={x:1.5,z:.5};
  update();W.FamilyBabyCare.tickInactive();
  assert.equal(find().area,'farm');
  assert.equal(W.fixtureCareTransfers.at(-1).area,'farm');
  assert.equal(calls.at(-1).area,'farm');assert.equal(calls.at(-1).pose,'back');
  // The child source stays one identity. On completed work, the actual
  // choreography ends and the parent temporarily schedules a nursery return.
  const target=schedule();
  parent.root.position={x:target.c+.5,z:target.r+.5};parent.currentScheduleTarget=target;
  for(let i=0;i<8;i++)W.NpcFarmPlots.tick();
  W.FamilyBabyCare.tickInactive();
  assert.equal(calls.at(-1).pose,'arms');
  assert.equal(schedule().activity,'bringing the baby home');
  parent.area='interior';parent.root.position={x:12.5,z:16.5};
  update();W.FamilyBabyCare.tickInactive();
  assert.equal(find(),undefined,'while farm is observed no inactive baby rig survives in the unobserved home');
  assert.equal(W.fixtureCareDespawns.at(-1),infant.id);
  assert.equal(W.FamilyBabyCare.snapshot().find(x=>x.id===infant.id).pose,'unobserved');
  W.fixtureArea='interior';
  update();await flush();W.FamilyBabyCare.tickInactive();
  assert.equal(find().area,'interior');assert.equal(calls.at(-1).pose,'arms');
  parent.root.position={x:17.5,z:16.5};W.FamilyBabyCare.tickInactive();
  assert.equal(W.FamilyBabyCare.snapshot().some(x=>x.id===infant.id),false);
  assert.equal(childTarget().c,17,'after returning, newborn uses its own actual basket again');
  assert.equal(raw,receipt,'rendered nursery trips never mutate the transaction, family save, or household storage');
  assert.equal(writes,writesBefore);
  assert(W.fixtureCareSpawns.every(s=>s.area==='interior'),'no unnecessary off-map child rig builds');
  assert(released.includes(infant.id));
  console.log('Actual paid-work + inactive family route, native area transfer, observed-only rig lifetime and read-only return: PASS');
  // The same parent can fetch the newborn for a non-romantic evening visit.
  // Deterministically choose the existing inn station, with no date surrogate.
  hour=19;
  find().root.position={x:17.5,z:16.5}; // The mock basket-return renderer does not move the real source rig.
  W.SCRATCHBONES_CONFIG.game.romance.family.residentOuting={visitPercent:100};
  W.SpouseSocialLife={destinationFor:kind=>kind==='inn'?{area:'map_i_inn',c:15,r:8,pose:'sit'}:null};
  const household=()=>W.FarmAccess.otherHouseholdNpc(infant.id).household;
  assert(W.FamilyBabyCare.canResidentOuting(household()));
  const legacyRoster=children=>({...household(),romance:{...household().romance,family:{children}}});
  assert(W.FamilyBabyCare.canResidentOuting(legacyRoster([null,infant,{}])),'invalid legacy entries do not become children or stop valid care');
  assert.equal(W.FamilyBabyCare.canResidentOuting(legacyRoster({bad:'record'})),false);
  const nurseryFixtures=W.fixtureNurseries;
  W.fixtureNurseries=[];
  assert.equal(W.FamilyAgenda.residentOuting(household()),null,'unreconciled nursery cannot send a parent on a leisure trip');
  W.fixtureNurseries=nurseryFixtures;
  assert.equal(W.FamilyBabyCare.canResidentOuting({...household(),romance:{...household().romance,family:{children:[infant,{...infant,id:'another-newborn'}]}}}),false);
  assert.equal(W.FamilyAgenda.residentOuting(household()).familyOuting,'inn');
  assert.equal(schedule().activity,'getting the baby ready for an outing');
  update();await flush();W.FamilyBabyCare.tickInactive();
  assert.equal(W.FamilyBabyCare.snapshot().find(x=>x.id===infant.id).outingTrip,true);
  assert.equal(calls.at(-1).pose,'arms');
  assert.equal(schedule().area,'map_i_inn');
  assert.equal(schedule().pose,'stand');
  // The visit is authored on a stool. Nobody can stand on it, so the carrying
  // parent must be sent to open floor beside it or she never leaves the door.
  const pathfinding=W.NpcPathfinding;
  W.NpcPathfinding={...pathfinding,isNpcTileWalkable:(area,c,r)=>!(area==='map_i_inn'&&c===15&&r===8)};
  const beside=schedule();
  assert(beside.c!==15||beside.r!==8,'a carried outing never targets the occupied stool tile');
  assert(Math.max(Math.abs(beside.c-15),Math.abs(beside.r-8))<=2);
  assert.equal(beside.area,'map_i_inn');assert.equal(beside.pose,'stand');
  W.NpcPathfinding=pathfinding;
  // Observe the town transit, then change areas to the authored inn.
  W.fixtureArea='town';parent.area='town';parent.root.position={x:2.5,z:3.5};
  update();W.FamilyBabyCare.tickInactive();
  assert.equal(find().area,'town');assert.equal(calls.at(-1).pose,'arms');
  W.fixtureArea='map_i_inn';parent.area='map_i_inn';parent.root.position={x:15.5,z:8.5};
  update();W.FamilyBabyCare.tickInactive();
  assert.equal(find().area,'map_i_inn');assert.equal(calls.at(-1).area,'map_i_inn');
  // Neither storm/flood nor end of visit leaves the newborn at the inn.
  W.WaterSystem={isTownFloodEmergency:()=>true};
  assert.equal(schedule().activity,'bringing the baby home');
  W.fixtureArea='interior';
  W.fixtureCareWalkers.splice(W.fixtureCareWalkers.indexOf(parent),1);
  update();W.FamilyBabyCare.tickInactive();
  assert.equal(childTarget(),null,'an unavailable carrier does not teleport the baby to a nursery');
  assert.equal(find(),undefined);
  assert.equal(W.FamilyBabyCare.snapshot().find(x=>x.id===infant.id).pose,'unobserved','logical custody survives a missing carrier rig');
  W.fixtureCareWalkers.push(parent);
  W.fixtureArea='farm';parent.area='town';parent.root.position={x:3.5,z:4.5};
  update();W.FamilyBabyCare.tickInactive();
  assert.equal(find(),undefined);
  assert.equal(W.FamilyBabyCare.snapshot().find(x=>x.id===infant.id).pose,'unobserved');
  hour=20;W.WaterSystem=null;
  W.fixtureArea='interior';parent.area='interior';parent.root.position={x:12.5,z:16.5};
  update();await flush();W.FamilyBabyCare.tickInactive();
  assert.equal(calls.at(-1).pose,'arms');
  parent.root.position={x:17.5,z:16.5};W.FamilyBabyCare.tickInactive();
  assert(!W.FamilyBabyCare.snapshot().some(x=>x.id===infant.id&&x.outingTrip));
  assert.equal(childTarget().c,17);
  assert.equal(raw,receipt);assert.equal(writes,writesBefore);
  assert(W.fixtureCareSpawns.every(s=>s.area==='interior'));
  console.log('Resident newborn leisure pickup, town and inn transfer, emergency return, and read-only custody: PASS');

})().catch(error=>{console.error(error);process.exitCode=1;});
