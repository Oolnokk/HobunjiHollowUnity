'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const rows=Array.from({length:5},(_,i)=>[{effectId:'first'},{effectId:'second'},{effectId:'learned',stat:{damageMul:.15}}]);
const w={CombatProgression:{getTree:(ability)=>rows.map(r=>r.map(o=>({...o,ability}))),hasEffectUnlock:()=>true},TownMine:{getTownValue:()=>8}};
vm.runInNewContext(fs.readFileSync('docs/js/animal-attack-mastery.js','utf8'),{window:w,performance:{now:()=>5000}});
const m=w.AnimalAttackMastery;
assert.equal(m.typeFor('dabinggi-hound','basic'),'biological');
assert.equal(m.typeFor('grehlr','grehlrStink'),'biological');
assert.equal(m.typeFor('drenkirra','causticPellet'),'biological');
assert.equal(m.typeFor('grehlr', 'grehlrBurrow', { attackTag: 'blunt' }), 'sharp');
for (const attack of ['guardCharge', 'pounce']) {
  for (const species of ['uumkaoii', "Uumkao'ii", 'Uumkao’ii', 'nazgraku', 'nelk']) {
    assert.equal(m.typeFor(species, attack, { attackTag: 'sharp' }), 'blunt');
  }
  for (const species of ['dabinggi-hound', 'grehlr', 'moot', 'gar-wolf']) {
    assert.equal(m.typeFor(species, attack, { attackTag: 'blunt' }), 'sharp');
  }
}
assert.equal(m.typeFor('pingdort', 'guardCharge'), 'biological');
assert.equal(m.typeFor('pingdort', 'flyingCompanionDive'), 'biological');
assert.equal(m.typeFor('pingdort', 'pingdortBoulderBomb'), 'blunt');
assert.equal(m.typeFor('tzatzul', 'flyingCompanionDive'), 'sharp');
assert.equal(m.row('sharp','pounce',1)[0].ability,'chargedBreaker');
assert.equal(m.row('sharp','pounce',2)[0].ability,'opportunistJab');
assert.equal(m.validLesson('companion-sharp',2,'learned'),true);
assert.equal(m.validLesson('sharp',2,'learned'),false);
const d={ITEM_DEFS:{},inventoryItems:[]};m.registerItems(d,w.CombatProgression.getTree);assert(Object.keys(d.ITEM_DEFS).some(k=>k.startsWith('companionElixirCask:')));
assert(Object.keys(d.ITEM_DEFS).some(k=>k.startsWith('companionTrainingManual:')));
assert.equal(m.rankFor({level:30}),5);
const a={creatureKey:'wolf',def:{attacks:['pounce'],attackDamage:10},denKey:'a',isDenMother:true};
m.configureWild(a,()=>.99);assert.equal(a._animalMasteryRank,4);
const b={...a,veteran:{rank:4,seed:3},veteranMasteryCap:5};m.configureWild(b,()=>.99);assert.equal(b._animalMasteryRank,5);
assert.equal(m.modifyHit(b,10,100,{attacker:b,animalAttackId:'pounce'}).amount,17.5);
assert.equal(m.rollLoot(b,()=>.99).split(':')[2],'5');
console.log('Animal attack mastery policy passed');
