'use strict';
// Run: node scripts/test-skeeri-livestock.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname,'..'); // The tests load the shipped implementation, not copied logic.
const read = file => fs.readFileSync(path.join(root,file),'utf8'); // All source checks target real runtime files.
const store = new Map(); // Models the persistent per-world clutch storage.
const inventory = {}; // The same count-based bag shape used by FarmAnimals and PingdortFlocks.
const stats = {saves:0,genotypes:[],refreshes:0}; // Tracks successful transactions without assuming any UI DOM.
const W = {
  SCRATCHBONES_CONFIG:{game:{livestock:{itemKinds:{},resources:{},animalWidths:{},diet:{}},
    creatureGenetics:{palettes:{default:[{id:'brown',name:'Brown',hex:'#65403d',weight:4},{id:'cream',name:'Cream',hex:'#c7aa77',weight:4},{id:'charcoal',name:'Charcoal',hex:'#55585c',weight:4}]}}}},
  __hobunjiPlayerProfile:{worldId:'world-alpha'},
  InventoryStacks:{MAX_TOTAL:3},
  CreatureGeneticsRender:{SPECIES:{}},
  CreatureGenetics:{makeDefaultGenotype:()=>({base:{color:'#65403d'},sizeClass:'small'})},
  SkeeriRuins:{paletteFor:(theme,id)=>({body:theme==='tothal'?'#497a75':'#854e48',
    pattern:'#5f788d',eyes:'#2b98ff',identity:id})},
  FarmAnimals:{queueItemGenotype:(itemKey,genotype)=>stats.genotypes.push({itemKey,genotype})},
  LivestockItemGenotypePersistence:{
    ruinBroodRemaining:key=>store.get(key)??null,
    acquireNestItem(itemKey,genotype,bag,{liveBirth,remaining,ruinBroodKey,areaId}){
      assert.equal(liveBirth,true);
      if(stats.reject)return false;
      stats.lastArea=areaId;
      if(areaId!=='map_i_dev_random_ruin'){assert.equal(ruinBroodKey,null,'mine nests are per visit: no saved world brood');bag[itemKey]=(bag[itemKey]||0)+1;stats.mine=(stats.mine||0)+1;return true;}
      assert(ruinBroodKey.startsWith('skeeri:ruin-eggs:'+W.__hobunjiPlayerProfile.worldId+':'));
      bag[itemKey]=(bag[itemKey]||0)+1;stats.genotypes.push({itemKey,genotype});
      store.set(ruinBroodKey,remaining);stats.saves++;return true;
    },
  },
};
vm.runInNewContext(read('docs/js/skeeri-livestock-registration.js'),{
  window:W,console,localStorage:{
    getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value),
  },
});
const api=W.SkeeriLivestockRegistration;
assert(api,'domestic registration must install before game.js');
assert.equal(W.SCRATCHBONES_CONFIG.game.livestock.itemKinds.fertileSkeeriEgg,'skeeri');
assert.equal(W.SCRATCHBONES_CONFIG.game.livestock.itemKinds.skeeriEgg,undefined,'ordinary eggs must never hatch');
assert.equal(W.SCRATCHBONES_CONFIG.game.livestock.resources.skeeri,undefined,'live-bearing Skeeri never produce eggs');
assert.equal(W.SCRATCHBONES_CONFIG.game.livestock.diet.skeeri,'predator');
assert.equal(W.SCRATCHBONES_CONFIG.game.creatureGenetics.palettes.skeeri,W.SCRATCHBONES_CONFIG.game.creatureGenetics.palettes.default,'natural Skeeri use the canonical mammalian palette');
assert.equal(W.SCRATCHBONES_CONFIG.game.creatureGenetics.palettes['skeeri-planebent'].length,6);
const db={'gar-wolf':{label:'Gar-wolf'}},defs={},bagItems=[]; // Registration matches WildlifeSpawn's injected registries.
assert(api.register({CREATURE_DB:db,ITEM_DEFS:defs,inventoryItems:bagItems}));
assert.equal(db.skeeri.hostile,false);
assert.equal(db.skeeri.defaultSizeClass,'small');
assert.equal(db.skeeri.isFlyingSpecies,true);
assert.equal(defs.fertileSkeeriEgg.cat,'livestock');
assert.equal(defs.fertileSkeeriEgg.label,'Skeeri Baby');
assert(defs.fertileSkeeriEgg.tags.includes('Baby'));
assert(!defs.fertileSkeeriEgg.tags.includes('Egg'));
assert.equal(defs.skeeriEgg.cat,'ingredient');
assert.equal(bagItems.length,2);
assert.equal(W.CreatureGeneticsRender.SPECIES.skeeri.base.idle,
 'assets/creaturesprites/skeeri_planebent_perched.png');
api.register({CREATURE_DB:db,ITEM_DEFS:defs,inventoryItems:bagItems});
assert.equal(bagItems.length,2,'repeated registration must not duplicate item catalog entries');
// Exercise the actual canonical nest initializer, followed by the production wildlife init order.
vm.runInNewContext(read('docs/js/den-nest-system.js'),{window:W,console,document:{getElementById:()=>null}});
W.DenNestSystem.init({inventory,saveMemberWorldData:()=>stats.saves++,refreshItemScroll:()=>stats.refreshes++,
  buildInventoryGrid(){},refreshActionBar(){}});
api.init({CREATURE_DB:db,ITEM_DEFS:defs}); // Wildlife has no live inventory; must not erase the nest dependency.
assert.equal(api.debugSnapshot().inventoryReady,true);
const nest={seed:145,roomId:'wing-2',count:3,theme:'tothal'}; // The largest collectible brood.
assert.equal(api.remainingBabies(nest),3);
stats.reject=true;
assert.equal(api.collectNestBaby(nest).ok,false,'rejected save leaves the baby and bag untouched');
assert.equal(api.remainingBabies(nest),3);
assert.equal(inventory.fertileSkeeriEgg,undefined);
stats.reject=false;
const first=api.collectNestBaby({...nest,identity:'baby-1'});
assert(first.ok);
assert.equal(first.remaining,2);
assert.equal(inventory.fertileSkeeriEgg,1);
assert.equal(stats.genotypes[0].itemKey,'fertileSkeeriEgg');
assert.equal(stats.genotypes[0].genotype.base.color,'#497a75','eggs retain source-tradition coat color');
assert.equal(stats.genotypes[0].genotype.skeeriEyes,'#2b98ff');
assert.equal(stats.genotypes[0].genotype.sizeClass,'small');
assert.equal(api.remainingBabies(nest),2);
assert(api.collectNestBaby({...nest,identity:'egg-2'}).ok);
assert(api.collectNestBaby({...nest,identity:'egg-3'}).ok);
assert.equal(api.remainingBabies(nest),0);
assert.equal(api.collectNestBaby(nest).ok,false,'exhaustion cannot duplicate eggs');
assert.equal(stats.saves,3);
assert.equal(stats.genotypes.length,3);
assert(stats.genotypes.every(entry=>entry.genotype.base.color===stats.genotypes[0].genotype.base.color&&entry.genotype.secondary.color===stats.genotypes[0].genotype.secondary.color&&entry.genotype.skeeriEyes===stats.genotypes[0].genotype.skeeriEyes),'every egg in the ruin inherits the same three colors');
const nextNest={seed:145,roomId:'wing-3',count:2,theme:'hronal'};
assert.equal(api.collectNestBaby(nextNest).ok,false,'a full inventory must not consume a nest egg');
assert.equal(api.remainingBabies(nextNest),2);
inventory.fertileSkeeriEgg=0; // The existing farm/stable transfer consumes the egg stack.
assert(api.collectNestBaby(nextNest).ok);
assert.equal(api.remainingBabies(nextNest),1);
W.__hobunjiPlayerProfile.worldId='world-beta';
assert.equal(api.remainingBabies(nest),3,'clutch counts must not leak across different worlds');
W.__hobunjiPlayerProfile.worldId='world-alpha';
assert.equal(api.remainingBabies(nest),0,'returning to the first world must recover its exhausted clutch');
assert.equal(api.paletteForGenotype(stats.genotypes[0].genotype,'bird-1').body,'#497a75');
assert.equal(api.debugSnapshot().babiesCollected,4);
assert.equal(api.debugSnapshot().clutchesExhausted,1);
// Town Mine natural nest: bag + genes through the plain pickup path, counted in-session so it cannot repeat.
const mineNest={seed:77,roomId:'map_i_town_mine_f_025:13,11',count:2,theme:'natural',areaId:'map_i_town_mine_f_025',palette:{body:'#7a4a24',pattern:'#245924',eyes:'#333333'}};
assert(api.collectNestBaby({...mineNest,expectedRemaining:2}).ok);
assert.equal(stats.lastArea,'map_i_town_mine_f_025');assert.equal(stats.mine,1);
assert.equal(api.remainingBabies(mineNest),1);
assert.equal(api.collectNestBaby({...mineNest,expectedRemaining:2}).ok,false,'a stale hold cannot take the same baby twice');
assert(api.collectNestBaby({...mineNest,expectedRemaining:1}).ok);
assert.equal(api.remainingBabies(mineNest),0);

const actualGeneticsHost = {
  SCRATCHBONES_CONFIG:W.SCRATCHBONES_CONFIG,
  addEventListener() {},
  __farmLog() {},
  SkeeriLivestockRegistration:api, // Production crossOffspring delegates special eye/marking inheritance here.
}; // Isolated genuine genetics module, so size roles and breeding are checked behaviorally.
vm.runInNewContext(read('docs/js/creature-genetics.js'),{window:actualGeneticsHost,console});
actualGeneticsHost.CreatureGenetics.init({
  CREATURE_DB:db,
  clamp:(value,min,max)=>Math.max(min,Math.min(max,value)),
});
const genetic = actualGeneticsHost.CreatureGenetics; // The exact shipped farm/Stable role implementation.
const colors = new Set(W.SCRATCHBONES_CONFIG.game.creatureGenetics.palettes.skeeri.map(entry=>entry.hex));
for (const sizeClass of ['small','medium','large']) {
  const parentA = genetic.makeDefaultGenotype('skeeri');
  const parentB = genetic.makeDefaultGenotype('skeeri');
  assert(colors.has(parentA.base.color) && colors.has(parentB.base.color),
    'fresh Skeeri coats must use mammalian palette colors');
  assert.equal(parentA.skeeriTradition,'natural');
  assert(colors.has(parentA.secondary.color));
  parentA.sizeClass=sizeClass;
  parentB.sizeClass=sizeClass;
  const offspring = genetic.crossOffspring(parentA,parentB,'skeeri',0);
  assert.equal(offspring.sizeClass,sizeClass,'size must remain inherited when mutation chance is zero');
  assert(colors.has(offspring.base.color),'offspring must retain an allowed Skeeri coat');
  assert(colors.has(offspring.secondary.color));
  assert.equal(offspring.skeeriTradition,'natural');
  assert.equal(offspring.skeeriPattern,offspring.secondary.color);
  const role = sizeClass==='small'?'shoulderPet':'companion';
  assert.equal(genetic.stableEntryRole({kind:'skeeri',genotype:offspring}),role,
    'Stable must obey Pingdort size-to-role limits');
  assert.equal(genetic.creatureSizeTrait('skeeri',offspring).role,role,
    'on-screen traits must agree with actual Stable slot eligibility');
}

const planarColors = new Set(W.SCRATCHBONES_CONFIG.game.creatureGenetics.palettes['skeeri-planebent'].map(entry=>entry.hex));
const sire=genetic.makeDefaultGenotype('skeeri');
const dam=genetic.makeDefaultGenotype('skeeri');
Object.assign(sire,{skeeriTradition:'hronal',secondary:{...sire.secondary,color:'#967d55'},skeeriPattern:'#967d55',skeeriEyes:'#ff8027'});
Object.assign(dam,{skeeriTradition:'tothal',secondary:{...dam.secondary,color:'#5f788d'},skeeriPattern:'#5f788d',skeeriEyes:'#2b98ff'});
for(let n=0;n<25;n++){
  const chick=genetic.crossOffspring(sire,dam,'skeeri',0);
  const parent=[sire,dam].find(candidate=>candidate.skeeriTradition===chick.skeeriTradition);
  assert(parent,'a domesticated offspring must inherit one real parent tradition');
  assert.equal(chick.skeeriPattern,chick.secondary.color,'marking colors follow inherited body color B');
  assert(planarColors.has(chick.secondary.color),'planebent inherited B uses the preserved planar coat palette');
  assert(planarColors.has(chick.base.color));
  assert.equal(api.paletteForGenotype(chick).pattern,chick.secondary.color,'flying rig reads the shared B gene');
  assert.equal(chick.skeeriEyes,parent.skeeriEyes,'glowing eyes must follow the same parent');
}
// Exercise the real natural wild palette and crossbreeding without touching the renderer.
const wildHost = {SCRATCHBONES_CONFIG:W.SCRATCHBONES_CONFIG};
vm.runInNewContext(read('docs/js/skeeri-ruins.js'),{window:wildHost,console});
for(let i=0;i<40;i++){
  const a=wildHost.SkeeriRuins.paletteFor('natural','mine:'+i);
  const b=wildHost.SkeeriRuins.paletteFor('natural','mine:'+i);
  assert.deepEqual(a,b,'natural wild colors are deterministic');
  assert(colors.has(a.body)&&colors.has(a.pattern),'both wild pigments use the mammalian palette');
  assert.notEqual(a.body,a.pattern);
  assert.equal(a.theme,'natural');
  const natural=genetic.makeDefaultGenotype('skeeri');
  const mixed=genetic.crossOffspring(natural,sire,'skeeri',1);
  const allowed=mixed.skeeriTradition==='natural'?colors:planarColors;
  assert(allowed.has(mixed.base.color)&&allowed.has(mixed.secondary.color),'mixed offspring and mutations use the inherited tradition palette');
}
// Old saves may lack a tradition; they still render and breed as planebent.
const legacyParent={base:{color:'#854e48'},secondary:{color:'#967d55'},sizeClass:'small',skeeriEyes:'#ff8027'};
const legacyChild=genetic.crossOffspring(legacyParent,legacyParent,'skeeri',0);
assert.equal(legacyChild.skeeriTradition,'hronal');
assert.equal(legacyChild.skeeriEyes,legacyParent.skeeriEyes);
assert(planarColors.has(legacyChild.base.color)&&planarColors.has(legacyChild.secondary.color));
const naturalWithOldDye={...genetic.makeDefaultGenotype('skeeri'),skeeriEyes:'#ff8027'};
const naturalChild=genetic.crossOffspring(naturalWithOldDye,naturalWithOldDye,'skeeri',0);
assert.equal(naturalChild.skeeriTradition,'natural');
assert.equal(naturalChild.skeeriEyes,undefined,'natural offspring never inherit stale glowing eye dye');
const partialHost={SCRATCHBONES_CONFIG:{game:{creatureGenetics:{},livestock:{}}}};
vm.runInNewContext(read('docs/js/skeeri-livestock-registration.js'),{window:partialHost,console});
assert(!Object.hasOwn(partialHost.SCRATCHBONES_CONFIG.game.creatureGenetics.palettes,'skeeri'),'partial editor config must not register undefined colors');
const geneticsSource=read('docs/js/creature-genetics.js');
assert(geneticsSource.includes('skeeri: []'),'normal livestock genotype inheritance is required');
assert(geneticsSource.includes("kind === 'skeeri'") && geneticsSource.includes("entry?.kind==='skeeri'"),
  'both trait and Stable role paths must forbid Large Skeeri mounts');
const farmSource=read('docs/js/farm-animals.js');
assert(farmSource.includes('skeeri: makeSkeeriAnimal'),'farm assignment and world-load factory must exist');
const nestSource=read('docs/js/ruin-hidden-secrets.js');
assert(nestSource.includes('registerExternalNest?.(rec.nest)')&&nestSource.includes('livestock?.collectNestBaby'),
  'a Skeeri baby uses the shared individual nest hold and atomic pickup');
assert(nestSource.includes('babiesRemaining:rec.nest?.remaining'),
  'mobile diagnostics must expose the remaining live babies');
const visuals=read('docs/js/tzatzul-live-visuals.js');
assert(visuals.includes("kind(actor) === 'skeeri' && actor?.isCompanion === true"),
  'trained domestic birds must receive their real authored flying rig');
const vocalizations=read('docs/js/animal-vocalizations.js');
assert(vocalizations.includes("raw === 'skeeri' || /^skeeri-(?:small|medium|large)$/.test(raw)"),
  'farm and Stable Skeeri must reuse the native planebent Skeeri vocalizations');
const html=read('docs/index.html');
assert(html.indexOf('js/skeeri-livestock-registration.js')>html.indexOf('js/pingdort-registration.js'));
assert(html.indexOf('js/skeeri-livestock-registration.js')<html.indexOf('js/creature-genetics.js'),
  'Skeeri palette and egg item mapping must be ready before genetics/game snapshots');

const farmWindow = {
  SCRATCHBONES_CONFIG:W.SCRATCHBONES_CONFIG,
  CreatureGenetics:genetic,
}; // FarmAnimals and its texture cache share the same genuine production runtime.
const farmRuntime = {window:farmWindow,performance:{now:()=>1000},console}; // Loads production modules without browser-only rendering paths.
vm.runInNewContext(read('docs/js/creature-texture-cache.js'),farmRuntime);
assert.equal(typeof farmWindow.CreatureTextureCache.create,'function',
  'the actual farm texture-cache dependency must load before FarmAnimals');
vm.runInNewContext(read('docs/js/farm-animals.js'),farmRuntime);
const realFarm=farmWindow.FarmAnimals;
const farms=[],personalStable=[]; // World-shared vs individual animal ownership is asserted separately.
const farmBag={fertileSkeeriEgg:2,skeeriEgg:1}; // Ordinary food eggs must remain inedible as livestock.
const roleSelections=[];
realFarm.init({
  LIVESTOCK_ITEM_KINDS:W.SCRATCHBONES_CONFIG.game.livestock.itemKinds,
  LIVESTOCK_RESOURCE_DEFS:W.SCRATCHBONES_CONFIG.game.livestock.resources,
  inventory:farmBag,hasFarmPermission:()=>true,clampInventoryStack() {},
  loadWorldLivestock:()=>farms,saveWorldLivestock() {},
  getStable:()=>personalStable,saveStable() {},
  companionAiTypeForKind:()=> 'companion',
  _autoAssignStableRole:entry=>roleSelections.push(genetic.stableEntryRole(entry)),
});
const bloodline=stats.genotypes[0].genotype; // Actual collected egg genotype from the production nest grant above.
const farmResult=realFarm.addFromItem('fertileSkeeriEgg',{carriedGenotype:bloodline});
assert(farmResult.ok,'a fertile Skeeri egg must be raisable through the real FarmAnimals API');
assert.equal(farms.length,1);
assert.equal(farms[0].kind,'skeeri');
assert.equal(farms[0].barnId,null,'new livestock waits in stasis until housed');
assert.deepEqual(JSON.parse(JSON.stringify(farms[0].genotype)),JSON.parse(JSON.stringify(bloodline)));
assert.equal(farmBag.fertileSkeeriEgg,1);
realFarm.tickResources();
assert.equal(farms[0].daysUntilResource,null,'live-bearing Skeeri have no egg cooldown');
farms[0].barnId='test_barn'; // Simulates existing farm menu barn assignment, not a second housing implementation.
realFarm.tickResources();
assert.equal(farms[0].daysUntilResource,null);
realFarm.tickResources();
assert.equal(farms[0].resourceReady,false,'housed Skeeri never produce eggs');
const stableResult=realFarm.addToStable('fertileSkeeriEgg',{carriedGenotype:bloodline});
assert(stableResult.ok,'fertile Skeeri eggs must also enter a personal Stable');
assert.equal(personalStable.length,1);
assert.equal(personalStable[0].kind,'skeeri');
assert.deepEqual(JSON.parse(JSON.stringify(personalStable[0].genotype)),JSON.parse(JSON.stringify(bloodline)));
assert.equal(roleSelections[0],'shoulderPet','wild small Skeeri start in the shoulder pet role');
assert.equal(farmBag.fertileSkeeriEgg,0);
assert.equal(realFarm.addFromItem('skeeriEgg').ok,false,'ordinary farm eggs may never hatch');
assert.equal(realFarm.addToStable('skeeriEgg').ok,false,'ordinary farm eggs may never enter the Stable');
assert.equal(farmBag.skeeriEgg,1);

console.log('Skeeri inventory, nest persistence, genetics, Nursery/Stable and flying rig contracts: OK');
