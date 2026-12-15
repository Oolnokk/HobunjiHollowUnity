'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const bag = {}, gear = {}, defs = {}, items = []; // Actual member and character stores for the transaction.
let saveOK = true, saves = 0;
const window = { Combat: { deps: { getGearInventory: () => gear } }, CharacterMetaSave: { update(fn) { if (!saveOK) return false; fn({}, {}); saves++; return true; } } };
const ctx = vm.createContext({window, console});
for (const file of ['trinket-system','gear-member-transaction']) vm.runInContext(fs.readFileSync('docs/js/'+file+'.js','utf8'),ctx);
const t = window.TrinketSystem;
window.GearMemberTransaction.init({inventory:bag,getGearInventory:()=>gear,captureMemberWorldData:()=>true});
t.bindInventory({inventory:bag,ITEM_DEFS:defs,inventoryItems:items});
assert.equal(t.capacity(),8);
assert.equal(t.maximumCapacity(),11);
for (const [id,cap] of [['wanderersAnklet',11],['glassFang',5],['iconNaoung',3],['harlyaoWarCrown',2],['brawlersRing',3],['fightersBelt',5],['harlyaoTirelessBead',3],['harlyaoBloodPact',5]]) assert.equal(t.collectionLimit(id),cap);
const id = 'glassFang', key = 'trinket_'+id;
assert.equal(defs[key].trinketId,id);
const bundle = {[key]:7,gold:1};
assert.equal(t.claimLoot(bundle).length,1);
assert.equal(bag[key],7);
assert.equal(t.collectionStatus(id).owned,0);
assert.equal(t.usedAttunement(),0);
assert.deepEqual(bundle,{gold:1});
for(let i=0;i<5;i++) assert.equal(t.registerFromPack(id).ok,true);
assert.equal(saves,5);
assert.equal(bag[key],2);
assert.equal(t.registerFromPack(id).reason,'collection-full');
assert.equal(bag[key],2);
assert.equal(t.lootWeight(id),1);
assert.equal(t.lootWeight('wanderersAnklet'),4);
assert.equal(t.pickWeighted([id,'wanderersAnklet'],x=>x,()=>1,()=>.3),'wanderersAnklet');
gear.trinkets.push({uid:'legacy-extra',id});
assert.equal(t.collectionStatus(id).over,1);
assert.equal(t.registerFromPack(id).ok,false);
assert.equal(gear.trinkets.length,6);
t.grant('wanderersAnklet');
saveOK=false;
assert.equal(t.registerFromPack('wanderersAnklet').ok,false);
assert.equal(bag.trinket_wanderersAnklet,1);
assert.equal(t.collectionStatus('wanderersAnklet').owned,0);
saveOK=true;
assert.equal(t.registerFromPack('wanderersAnklet').ok,true);
assert.equal(bag.trinket_wanderersAnklet,undefined);
assert.equal(t.usedAttunement(),0);
// A price increase preserves copies registered under the former cheaper cost.
for (let i=0;i<4;i++) gear.trinkets.push({uid:'legacy-brawler-'+i,id:'brawlersRing'});
assert.equal(t.collectionStatus('brawlersRing').over,1);
bag.trinket_brawlersRing=1;
assert.equal(t.registerFromPack('brawlersRing').reason,'collection-full');
assert.equal(bag.trinket_brawlersRing,1);
assert.equal(gear.trinkets.filter(entry=>entry.id==='brawlersRing').length,4);
assert.equal(defs.trinket_harlyaoWarCrown.desc,t.DEFINITIONS.harlyaoWarCrown.description,'Pack uses the numeric description');
// A future capacity reduction never deletes legacy collection copies or permits extra registration.
window.LichHeartSystem = { HEARTS: {}, count: () => 0 };
assert.equal(t.maximumCapacity(),8);
assert.equal(t.collectionLimit(id),4);
assert.equal(t.collectionStatus(id).over,2);
assert.equal(t.registerFromPack(id).reason,'collection-full');
assert.equal(gear.trinkets.filter(entry=>entry.id===id).length,6);
assert.equal(t.pickWeighted([id,'wanderersAnklet'],x=>x,x=>x===id?0:1,()=>.999999),'wanderersAnklet');
console.log('Trinket Pack, caps, legacy excess, loot bias and rollback passed');

(async () => {
  // Exercise the shipped loot roller, not a duplicate weighted-selection algorithm.
  const missing = 'wanderersAnklet'; // This type has an incomplete collection.
  const incompleteKey = 'trinket_' + missing;
  const config = {pools:{
    exclusiveTest:{kind:'exclusive',entries:[{itemKey:key,weight:1},{itemKey:incompleteKey,weight:1}]},
    independentTest:{entries:[{itemKey:key,chance:.8,min:1,max:1},{itemKey:incompleteKey,chance:.8,min:1,max:1},{itemKey:'gold',chance:.4,min:1,max:1}]},
  }};
  let captured; // Inspect the actual chances handed to the existing condition/roll authority.
  Object.assign(window,{
    LocalDBOverrides:{loadDatabase:async id=>id==='lootPools'?config:{shops:{}}},
    CalendarSystem:{currentWeekdayName:()=> 'test',currentSeason:()=>({name:'test'})},
    GameRandom:{random:()=>0},
    ConditionRegistry:{entryEligible:()=>true,rollIndependentEligible(entries){captured=entries;return [];}},
  });
  vm.runInContext(fs.readFileSync('docs/js/loot-rolling.js','utf8'),ctx);
  window.LootRolling.init({applyLoadedShopStock(){},getCurrentArea:()=> 'test',getPlayerData:()=>({}),calendar:{weather:'sun'}});
  await window.LootRolling.loadLootShopConfig();
  const counts = {}; // Exact stratified 1,000-draw histogram is deterministic.
  for(let i=0;i<1000;i++){
    const reward=window.LootRolling.rollLootPool('exclusiveTest',{random:()=> (i+.5)/1000});
    const rewardKey=Object.keys(reward)[0];
    counts[rewardKey]=(counts[rewardKey]||0)+1;
  }
  assert.deepEqual(counts,{[key]:200,[incompleteKey]:800});
  window.LootRolling.rollLootPool('independentTest');
  assert.ok(Math.abs(captured[0].chance-.6)<1e-12,'chance mass conserved after saturation');
  assert.equal(captured[1].chance,1);
  assert.equal(captured[2].chance,.4,'ordinary loot unaffected');
  bag[incompleteKey]=t.collectionLimit(missing);
  assert.equal(t.lootWeight(missing),1,'unregistered Pack copies also satisfy the loot preference');
  console.log('Exclusive and independent trinket loot weighting passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
