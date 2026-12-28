'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const rows=Array.from({length:5},(_,i)=>[{effectId:'first'},{effectId:'second'},{effectId:'learned',stat:{damageMul:.15}}]);
const w={CombatProgression:{getTree:(ability)=>rows.map(r=>r.map(o=>({...o,ability}))),hasEffectUnlock:()=>true},TownMine:{getTownValue:()=>8}};
vm.runInNewContext(fs.readFileSync('docs/js/animal-attack-mastery.js','utf8'),{window:w,performance:{now:()=>5000}});
const m=w.AnimalAttackMastery;
assert.equal(m.typeFor('dabinggi-hound','guardCharge'),'biological');
assert.equal(m.typeFor('dabinggi-hound','pounce'),'sharp');
assert.equal(m.typeFor('grehlr','grehlrStink'),'biological');
assert.equal(m.typeFor('drenkirra','causticPellet'),'biological');
assert.equal(m.typeFor('grehlr', 'grehlrBurrow', { attackTag: 'blunt' }), 'sharp');
for (const attack of ['guardCharge', 'pounce']) {
  for (const species of ['uumkaoii', "Uumkao'ii", 'Uumkao’ii', 'nazgraku', 'nelk']) {
    assert.equal(m.typeFor(species, attack, { attackTag: 'sharp' }), 'blunt');
  }
  for (const species of ['grehlr', 'moot', 'gar-wolf']) {
    assert.equal(m.typeFor(species, attack, { attackTag: 'blunt' }), 'sharp');
  }
}
assert.equal(m.typeFor('moot','mootCharge'),'blunt');
assert.equal(m.typeFor('moot-herd-mother','mootCharge'),'blunt');
const oldMoot={creatureKey:'moot',def:{attacks:['mootCharge']},_animalMasteryRank:2,_animalMasteries:{guardCharge:{1:'learned',2:'old-incompatible'}}};
m.migrateRestoredMoot(oldMoot);
assert.equal(oldMoot._animalMasteries.guardCharge,undefined);
assert.equal(oldMoot._animalMasteries.mootCharge[1],'learned');
assert.equal(oldMoot._animalMasteries.mootCharge[2],'first');
assert.equal(oldMoot._animalMasteryRank,2);
assert.equal(m.typeFor('pingdort', 'guardCharge'), 'biological');
assert.equal(m.typeFor('pingdort', 'flyingCompanionDive'), 'biological');
assert.equal(m.typeFor('pingdort', 'pingdortBoulderBomb'), 'blunt');
assert.equal(m.typeFor('tzatzul', 'flyingCompanionDive'), 'sharp');
for(const type of ['sharp','blunt'])for(let rank=1;rank<=5;rank++){
  assert.equal(m.row(type,'guardCharge',rank)[0].ability,'chargedBreaker');
  assert.equal(m.row(type,'pounce',rank)[0].ability,rank%2?'chargedBreaker':'opportunistJab');
  assert.equal(m.row(type,'mootCharge',rank)[0].ability,rank%2?'chargedBreaker':'opportunistJab');
}
assert.equal(m.row('sharp','basic',1)[0].ability,'chargedBreaker');
assert.ok(m.row('sharp','basic',2).length,'basic attacks have rank-2 choices');
assert.equal(m.row('sharp','pounce',1)[0].ability,'chargedBreaker');
assert.equal(m.row('sharp','pounce',2)[0].ability,'opportunistJab');
assert.equal(m.validLesson('companion-sharp',2,'learned'),true);
assert.equal(m.validLesson('sharp',2,'learned'),false);
const d={ITEM_DEFS:{},inventoryItems:[]};m.registerItems(d,w.CombatProgression.getTree);assert(Object.keys(d.ITEM_DEFS).some(k=>k.startsWith('companionElixirCask:')));
assert(Object.keys(d.ITEM_DEFS).some(k=>k.startsWith('companionTrainingManual:')));
assert.equal(m.rankFor({level:30}),5);
const a={creatureKey:'wolf',def:{attacks:['pounce','guardCharge'],attackDamage:10},denKey:'a',isDenMother:true};
m.configureWild(a,()=>.99);assert.equal(a._animalMasteryRank,1);
assert.equal(m.rollLootItems(a,()=>.99).length,1,'low-tier mother drops its actual teachable mastery');
assert.ok(a._animalMasteries.basic[1],'the basic attack carries its own mastery');
const elite={...a,isDenMother:false,isHerdMother:true,wildlifeTier:7};m.configureWild(elite,()=>0);assert.equal(elite._animalMasteryRank,3);
const eliteLoot=m.rollLootItems(elite,()=>.99);assert.equal(eliteLoot.length,3);assert.equal(new Set(eliteLoot).size,3);assert(eliteLoot.every(key=>key.endsWith(':learned')));
const b={...a,veteran:{rank:4,seed:3},veteranMasteryCap:5};m.configureWild(b,()=>.99);assert.equal(b._animalMasteryRank,5);
assert.equal(m.modifyHit(b,10,100,{attacker:b,animalAttackId:'pounce'}).amount,17.5);
assert.equal(m.rollLoot(b,()=>.99).split(':')[2],'5');
const veteranLoot=m.rollLootItems(b,()=>.99);
assert.equal(veteranLoot.length,2,'rank-five veteran drops both distinct advanced lessons when rolled');
assert.deepEqual(Array.from(veteranLoot,key=>Number(key.split(':')[2])).sort(),[4,5]);
assert(veteranLoot.every(key=>key.endsWith(':learned')&&d.ITEM_DEFS[key]));
const scarred={...a,isDenMother:false,veteran:{rank:1,seed:7},veteranMasteryCap:4};m.configureWild(scarred,()=>0);
assert.equal(scarred._animalMasteryRank,4);
assert.equal(m.rollLootItems(scarred,()=>.99).length,1);
assert.equal(m.rollLootItems(scarred,()=>.99)[0].split(':')[2],'4');
assert.equal(m.rollLootItems({...scarred,_animalMasteries:{guardCharge:{4:'first'},pounce:{4:'second'}}},()=>.99).length,0,'never invent lessons not used by the defeated veteran');
const nonexistent={creatureKey:'wolf',def:{attacks:['pounce']},veteran:{rank:4,seed:4},veteranMasteryCap:5};
m.configureWild(nonexistent,()=>.99);
assert.equal(nonexistent._animalMasteries.guardCharge,undefined,'no phantom charge mastery for a creature without the attack');
assert.equal(m.rollLootItems({...scarred,_animalMasteries:{pounce:{1:'first',2:'missing',3:'first',4:'learned'}}},()=>.99).length,0,'inactive ranks behind an invalid selection cannot drop');
const entry = {kind:'dabinggi-hound',level:6,companionMasteries:{basic:{1:'bio_windedStamina'}}};
w.StableAnimalProgression = {findStableEntry:()=>entry};
const dog = {isCompanion:true,stableRole:'companion',stableId:'dog',creatureKey:entry.kind,def:{attackDamage:10}};
const charge = m.modifyHit(dog,0,100,{attacker:dog,animalAttackId:'guardCharge',tag:'biological'});
assert.equal(charge.opts.afflictionBonuses.windedStamina,.9,'compatible preview mastery carries over to Guard Charge');
const bite = m.modifyHit({...dog,def:{attackDamage:10,attackTag:'poison'}},10,0,{attacker:dog,animalAttackId:'basic'});
assert.equal(bite.opts.afflictionBonuses.windedStamina,.9,'the basic bite carries its own mastery build');
// Verify the shared editor writes the attack-local saved build, enforces rank gates and immediately affects combat.
class Element {
  constructor(tag) { this.tag=tag; this.children=[]; this.value=''; this.disabled=false; this.listeners={}; this.style={}; this.textContent=''; }
  append(...children) { for(const child of children){child.parentNode=this;this.children.push(child);} }
  setAttribute() {}
  addEventListener(name,fn) { this.listeners[name]=fn; }
  get nextSibling(){return this.parentNode?.children[this.parentNode.children.indexOf(this)+1]||null;}
  remove(){const parent=this.parentNode;if(parent){parent.children.splice(parent.children.indexOf(this),1);this.parentNode=null;}}
  insertBefore(child,next){child.remove();child.parentNode=this;this.children.splice(this.children.indexOf(next),0,child);}
}
const editorWindow={...w,StableAnimalProgression:{findStableEntry:()=>entry}};
vm.runInNewContext(fs.readFileSync('docs/js/animal-attack-mastery.js','utf8'),{window:editorWindow,document:{createElement:tag=>new Element(tag)},performance:{now:()=>5000}});
const editor=editorWindow.AnimalAttackMastery, panel=new Element('div'), tail=new Element('button');
panel.id='stableTrainingDetail_dog';
let saves=0;
const progress={saveStable:()=>saves++};
editor.appendUI(panel,entry,[{id:'guardCharge',label:'Guard Charge'}],progress,{});
panel.append(tail);
let controls=panel.children[0].children.filter(el=>el.tag==='select');
assert.equal(controls[0].disabled,false);
assert.equal(controls[1].disabled,true,'level six only enables rank one');
controls[0].value='bio_poisonedHealth';controls[0].listeners.change();
assert.equal(saves,1);
assert.equal(entry.companionMasteries.guardCharge[1],'bio_poisonedHealth');
assert.equal(panel.children[1],tail,'editing keeps subsequent controls in their original place');
assert.equal(panel.children[0].children.filter(el=>el.tag==='select')[0],controls[0],'editing does not replace the focused control');
controls[0].value='';controls[0].listeners.change();
assert.equal(controls[0].value,'bio_poisonedHealth','invalid empty selection restores the saved choice');
assert.equal(saves,1,'invalid selection does not save');
controls[0].listeners.change();assert.equal(saves,1,'unchanged selection does not save');
assert.equal(editor.modifyHit(dog,0,100,{attacker:dog,animalAttackId:'guardCharge'}).opts.afflictionBonuses.poisonedHealth,.42);
const scaledMastery=editor.modifyHit(dog,5,100,{attacker:dog,animalAttackId:'guardCharge',afflictionBonuses:{poisonedHealth:.3},companionOffense:{affliction:1.5},feyHypedShare:.5});
assert(Math.abs(scaledMastery.opts.afflictionBonuses.poisonedHealth-(.3+.42*1.5*.5))<1e-12,'mastery coefficient scales once without rescaling already-scaled base afflictions');
entry.level=12;
const secondPanel=new Element('div');secondPanel.id='combatLoadoutPane';editor.appendUI(secondPanel,entry,[{id:'guardCharge',label:'Guard Charge'}],progress,{});
controls=secondPanel.children[0].children.filter(el=>el.tag==='select');
assert.equal(controls[0].value,'bio_poisonedHealth','another menu reads the same saved selection');
assert(controls[0].id!==panel.children[0].children.filter(el=>el.tag==='select')[0].id,'both menu panes can coexist without duplicate DOM ids');
assert.equal(controls[1].disabled,false,'rank two becomes editable once rank one is selected and level twelve is reached');
controls[1].value='bio_infectedStamina';controls[1].listeners.change();
assert.equal(entry.companionMasteries.guardCharge[1],'bio_poisonedHealth','second rank preserves the first');
assert.equal(entry.companionMasteries.guardCharge[2],'bio_infectedStamina');
assert.equal(saves,2);
const copied=JSON.parse(JSON.stringify(entry)); // Simulate serialized Stable save and restore with a new object identity.
editorWindow.StableAnimalProgression.findStableEntry=()=>copied;
assert.equal(editor.modifyHit(dog,0,100,{attacker:dog,animalAttackId:'guardCharge'}).opts.afflictionBonuses.infectedStamina,.6);
const baby={...entry,lifeStage:'baby'},babyPanel=new Element('div');
editor.appendUI(babyPanel,baby,[{id:'guardCharge',label:'Guard Charge'}],progress,{});
assert(babyPanel.children[0].children.filter(el=>el.tag==='select').every(el=>el.disabled),'babies cannot edit attack masteries');
const locked={id:'locked',kind:'dabinggi-hound',level:12},lockedPanel=new Element('div');
editorWindow.CombatProgression={...w.CombatProgression,hasEffectUnlock:()=>false};
editor.appendUI(lockedPanel,locked,[{id:'guardCharge',label:'Guard Charge'}],progress,{});
const lockedControls=lockedPanel.children[0].children.filter(el=>el.tag==='select');
assert.equal(lockedControls[0].children.length,3,'two default choices plus a placeholder; locked lessons are absent');
assert.equal(lockedControls[1].disabled,true,'cannot skip rank one');
lockedControls[0].value='bio_burningHealth';lockedControls[0].listeners.change();
assert.equal(saves,2,'unlearned effect cannot be applied');
lockedControls[0].value='bio_windedStamina';lockedControls[0].listeners.change();
assert.equal(lockedControls[1].disabled,false,'next rank unlocks without rebuilding focused controls');
const loadoutSource=fs.readFileSync('docs/js/combat/combat-loadout-ui.js','utf8');
assert.match(loadoutSource,/\['companion','Companion'\]/);
assert.match(loadoutSource,/appendAttackMasteries\?\.\(pane, entry\)/);
assert.match(loadoutSource,/activeEntryForRole\?\.\('companion'\)/);
// Exercise the actual accepted-hit source without involving rendering or a saved build.
const appliedStacks=[];
w.ResourceSystem={applyTimedDebuff(_target,id,durationS,options){appliedStacks.push({id,durationS,stacks:options.stacks});}};
const victim={health:100}, attack={attacker:a,animalMasteryId:'pounce',animalMasteryEffects:{afflictions:{},quick:{},debuffs:[{id:'exposed',durationS:12}],instant:[]}};
m.applyAccepted(victim,attack,10);
m.applyAccepted(victim,attack,10); // Same target and attack are still on cooldown.
assert.deepEqual(appliedStacks,[{id:'exposed',durationS:12,stacks:8}]);
appliedStacks.length=0;
const appliedBuildup=[], appliedInstant=[];
w.ResourceSystem.addAffliction=(_target,id,amount)=>appliedBuildup.push([id,amount]);
w.ResourceSystem.bleedOut=(_target,amount)=>appliedInstant.push(amount);
const basic={...attack,animalMasteryId:'basic',animalMasteryEffects:{afflictions:{},quick:{bleedingHealth:.2},debuffs:[{id:'exposed',durationS:12,stacks:2}],instant:[{id:'bleedout',amount:1.9}]}};
m.applyAccepted(victim,basic,10);
m.applyAccepted(victim,basic,10);
assert.deepEqual(appliedStacks,Array(2).fill({id:'exposed',durationS:12,stacks:2}),'basic bites build stacks for both hits even with an instant mastery');
assert.deepEqual(appliedBuildup,Array(2).fill(['bleedingHealth',2]));
assert.deepEqual(appliedInstant,[1.9,1.9],'basic bites convert capped Bleeding Health on every accepted contact');
const signature={...attack,animalMasteryEffects:{afflictions:{},quick:{},debuffs:[],instant:[{id:'bleedout',amount:6}]}};
const signatureVictim={health:100};
m.applyAccepted(signatureVictim,signature,10);
m.applyAccepted(signatureVictim,signature,10);
assert.deepEqual(appliedInstant,[1.9,1.9,6],'the signature attack cooldown remains intact');
const scaledBasic={...basic,companionOffense:{affliction:1.5},animalMasteryEffects:{afflictions:{bleedingHealth:.4},quick:{bleedingHealth:.2},debuffs:[],instant:[]}};
m.applyAccepted(victim,scaledBasic,0);
assert.deepEqual(appliedBuildup.slice(-2),[['bleedingHealth',6],['bleedingHealth',3]],'zero-damage contact and mastery burst both use sampled companion buildup');
m.applyAccepted({...victim,health:0},basic,10);
assert.equal(appliedStacks.length,2,'dead targets cannot build stacks');

console.log('Animal attack mastery policy passed');

// Use the real mastery catalog and a serialized pre-retirement Stable build.
// The retired rank is inert, later ranks still work, and replacement is free.
{
  const live={Combat:{deps:{}},StableAnimalProgression:{},dispatchEvent(){}};
  const context=vm.createContext({window:live,document:{createElement:tag=>new Element(tag),addEventListener(){}},performance:{now:()=>5000}});
  vm.runInContext(fs.readFileSync('docs/js/animal-attack-mastery.js','utf8'),context);
  vm.runInContext(fs.readFileSync('docs/js/combat/combat-progression.js','utf8'),context);
  const mastery=live.AnimalAttackMastery, progression=live.CombatProgression;
  const retiredId='debuff_durationS_1_id_knockdown'; // Persisted legacy effect identity.
  const rows=Array.from({length:5},(_,i)=>mastery.row('blunt','guardCharge',i+1));
  const choices=rows.map(row=>row[0]); // Always available without a learned lesson.
  const saved=JSON.parse(JSON.stringify({kind:'uumkaoii',level:30,companionMasteries:{guardCharge:{1:retiredId,2:choices[1].effectId,3:retiredId,4:choices[3].effectId,5:choices[4].effectId}}}));
  live.StableAnimalProgression.findStableEntry=()=>saved;
  const actor={creatureKey:saved.kind,stableId:'legacy',stableRole:'companion',isCompanion:true,def:{attackDamage:10}};
  const effectSnapshot=()=>JSON.parse(JSON.stringify(mastery.effects(actor,'guardCharge')));
  const expected={stats:{},afflictions:{},quick:{},debuffs:[],instant:[]};
  function addChoice(option){
    for(const [field,values] of [['stats',option.stat],['afflictions',option.afflictions],['quick',option.quickBonusAfflictions]])
      for(const [key,value] of Object.entries(values||{}))expected[field][key]=(expected[field][key]||0)+value;
    if(option.quickBonusDebuff)expected.debuffs.push(JSON.parse(JSON.stringify(option.quickBonusDebuff)));
    if(option.quickBonusInstantEffect)expected.instant.push(JSON.parse(JSON.stringify(option.quickBonusInstantEffect)));
  }
  [choices[1],choices[3],choices[4]].forEach(addChoice);
  assert.deepEqual(effectSnapshot(),expected,'retired ranks do not grant Knockdown or erase later ranks');
  assert(rows.every(row=>row.every(o=>o.effectId!==retiredId)));
  for(const type of ['sharp','blunt'])for(const id of ['guardCharge','pounce'])for(let rank=1;rank<=5;rank++){
    const row=mastery.row(type,id,rank);
    assert(row.every(o=>!/(?:condition-bonus|condition-weighted|ordinary Quick Attack|qualified third)/i.test(o.desc||'')),'animal UI does not claim a weapon condition is required');
    const burst=row.find(o=>o.quickBonusAfflictions);
    if(burst)assert.match(burst.desc,/4 seconds/);
    const bleedout=row.find(o=>o.quickBonusInstantEffect?.id==='bleedout');
    if(bleedout){assert.equal(bleedout.quickBonusInstantEffect.amount,6);assert.match(bleedout.desc,/6 existing/);}
  }
  for(const type of ['sharp','blunt','biological'])for(const rank of [2,4]){
    const basics=mastery.row(type,'basic',rank);
    for(const choice of basics){
      if(choice.quickBonusAfflictions||choice.quickBonusDebuff)assert.doesNotMatch(choice.desc,/4 seconds/);
      if(choice.quickBonusInstantEffect)assert.doesNotMatch(choice.desc,/4 seconds/);
    }
  }
  assert.match(progression.getTree('opportunistJab','sharp')[0][0].desc,/condition-bonus/,'weapon conditional wording remains intact');
  for(const type of ['sharp','blunt'])for(let rank=1;rank<=5;rank++){
    const ordinary=mastery.row(type,'guardCharge',rank);
    assert.deepEqual(Array.from(ordinary,o=>o.effectId),Array.from(progression.getTree('chargedBreaker',type)[rank-1].filter(o=>!o.quickBonusAfflictions&&!o.quickBonusDebuff&&!o.quickBonusInstantEffect),o=>o.effectId),'Guard Charge uses the standard catalog at every rank');
    assert(ordinary.every(o=>!o.quickBonusAfflictions&&!o.quickBonusDebuff&&!o.quickBonusInstantEffect),'Guard Charge has no Quick payloads');
    assert(mastery.row(type,'pounce',rank).some(o=>o.quickBonusAfflictions)===(rank%2===0),'signature attacks retain their alternating rows');
  }
  const oldQuick=progression.getTree('opportunistJab','blunt')[0].find(o=>o.quickBonusDebuff?.id==='exposed').effectId;
  const migrated={kind:'uumkaoii',level:12,companionMasteries:{guardCharge:{1:oldQuick,2:choices[1].effectId}}};
  live.StableAnimalProgression.findStableEntry=()=>migrated;
  const migratedEffects=mastery.effects(actor,'guardCharge');
  assert.equal(migratedEffects.debuffs.length,0,'obsolete Quick mastery is inert');
  assert.deepEqual(JSON.parse(JSON.stringify(migratedEffects.afflictions)),JSON.parse(JSON.stringify(choices[1].afflictions||{})),'later standard rank is retained');
  const migrationPanel=new Element('div');
  mastery.appendUI(migrationPanel,migrated,[{id:'guardCharge',label:'Guard Charge'}],{}, {});
  const migratedControls=migrationPanel.children[0].children.filter(el=>el.tag==='select');
  assert.equal(migratedControls[0].value,'');
  assert.equal(migratedControls[1].disabled,false,'obsolete guard selection does not lock later ranks');
  assert(migrationPanel.children[0].children.some(el=>el.textContent==='Guard Charge now uses standard masteries — choose a replacement.'));
  assert.equal(mastery.validLesson('companion-blunt',1,oldQuick),false);
  assert.equal(mastery.validLesson('companion-blunt',2,oldQuick),true);
  const chargeEntry={kind:'uumkaoii',level:6,companionMasteries:{guardCharge:{1:choices[0].effectId}}};
  live.StableAnimalProgression.findStableEntry=()=>chargeEntry;
  const contact=mastery.modifyHit(actor,0,100,{attacker:actor,animalAttackId:'guardCharge'});
  const buildup=[];
  live.ResourceSystem={addAffliction(_target,id,value){buildup.push([id,value]);}};
  const guardTarget={health:100};
  mastery.applyAccepted(guardTarget,contact.opts,0);
  mastery.applyAccepted(guardTarget,contact.opts,0);
  assert.equal(buildup.length,2,'ordinary charge masteries apply on each accepted contact without a Quick cooldown or Furious requirement');
  live.StableAnimalProgression.findStableEntry=()=>saved;
  const inventory={ITEM_DEFS:{},inventoryItems:[]};
  progression.registerItems(inventory);
  const obsoleteManual=inventory.ITEM_DEFS['companionTrainingManual:companion-blunt:1:'+oldQuick];
  assert.ok(obsoleteManual.sellPrice>0);
  assert.equal(obsoleteManual.masteryUnlock,undefined);
  assert.equal(inventory.ITEM_DEFS['companionTrainingManual:companion-blunt:2:'+oldQuick].masteryUnlock.effectId,oldQuick);
  for(let rank=1;rank<=5;rank++){
    const key='companionTrainingManual:companion-blunt:'+rank+':'+retiredId;
    assert.equal(mastery.validLesson('companion-blunt',rank,retiredId),false);
    assert.equal(inventory.ITEM_DEFS[key].masteryUnlock,undefined);
    assert.ok(inventory.ITEM_DEFS[key].sellPrice>0);
  }
  const panel=new Element('div');panel.id='legacyCompanion';
  let saves=0;
  mastery.appendUI(panel,saved,[{id:'guardCharge',label:'Guard Charge'}],{saveStable(){saves++;}},{});
  const controls=panel.children[0].children.filter(el=>el.tag==='select');
  assert(controls.every(el=>!el.disabled),'retired ranks do not lock later purchased ranks');
  assert.equal(controls[0].value,'');
  assert.equal(controls[2].value,'');
  assert(panel.children[0].children.some(el=>el.textContent==='Retired mastery — choose a replacement.'));
  controls[0].value=choices[0].effectId;controls[0].listeners.change();
  controls[2].value=choices[2].effectId;controls[2].listeners.change();
  assert.equal(saves,2);
  assert.deepEqual(Object.values(saved.companionMasteries.guardCharge),choices.map(o=>o.effectId),'replacement preserves all later selections');
  // Compare against a separately saved complete build so additive ordering is identical.
  const complete=effectSnapshot();
  assert(!complete.debuffs.some(d=>d.id==='knockdown'));
  live.StableAnimalProgression.findStableEntry=()=>JSON.parse(JSON.stringify(saved));
  assert.deepEqual(effectSnapshot(),complete,'reloading the repaired build preserves effects');
}
console.log('Retired companion mastery migration passed.');

// Authored companion stats are independent of their owner and preserve wild definitions.
{
  vm.runInNewContext(fs.readFileSync('docs/js/combat/companion-offense.js','utf8'),{window:w});
  const base={maxHealth:50,maxStamina:40,maxFooting:140,attackDamage:10};
  const owner={maxHealth:100,maxStamina:100,maxFooting:100};
  const opts={isCompanion:true,stableRole:'companion',master:owner};
  const api=w.CompanionOffense;
  const authored=api.authoredDefinition('dabinggi-hound',base,opts);
  assert.equal(authored.maxHealth,50);
  assert.equal(authored.maxStamina,50);
  assert.equal(authored.maxFooting,140);
  assert.equal(authored.attackDamage,5);
  assert.equal(authored.attackPower,6);
  assert.equal(base.attackDamage,10);
  assert.equal(api.authoredDefinition('dabinggi-hound',base,{}),base);
  assert.equal(api.authoredDefinition('dabinggi-hound',base,{...opts,stableRole:'shoulderPet'}),base);
  assert.equal(api.authoredDefinition('dabinggi-hound',base,{...opts,banditCompanion:true}),base);
  assert.deepEqual(api.authoredDefinition('dabinggi-hound',base,{...opts,master:{maxHealth:500,maxStamina:20,def:{attackDamage:80}}}),authored);
  assert.equal(api.authoredDefinition('grehlr',base,opts).stinkWindedAmount,12);
  assert.equal(api.authoredDefinition('pingdort',base,opts).boulderDamage,9);
  const pet={...dog,master:owner,def:authored};
  assert.equal(m.modifyHit(pet,5,100,{attacker:pet,animalAttackId:'basic'}),null,'base strikes already carry authored damage');
  const trained={...pet,creatureKey:'wolf',_animalMasteryRank:1,_animalMasteries:{pounce:{1:'learned'}}};
  w.StableAnimalProgression.findStableEntry=()=>null;
  const hit=m.modifyHit(trained,5,100,{attacker:trained,animalAttackId:'pounce'});
  assert.equal(hit.amount,5*1.15);
  assert.equal(m.modifyHit(trained,hit.amount,hit.knockback,hit.opts),null);
  const directEffects=[];
  w.ResourceSystem={addAffliction(_target,id,amount){directEffects.push({id,amount});}};
  const sprayer={...pet,creatureKey:'grehlr',_animalMasteryRank:1,_animalMasteries:{grehlrStink:{1:'bio_windedStamina'}}};
  m.applyDirect(sprayer,{health:100},'grehlrStink',12);
  m.applyDirect(sprayer,{health:100},'grehlrStink',6);
  m.applyDirect(sprayer,{health:100},'grehlrStink',0);
  m.applyDirect(sprayer,{health:100},'grehlrStink',6,.5,1.5);
  assert.deepEqual(directEffects,[{id:'windedStamina',amount:12*.9},{id:'windedStamina',amount:6*.9},{id:'windedStamina',amount:6*.9*1.5}]);
}
console.log('Authored companion baseline passed.');
