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
assert.equal(m.typeFor('pingdort', 'guardCharge'), 'biological');
assert.equal(m.typeFor('pingdort', 'flyingCompanionDive'), 'biological');
assert.equal(m.typeFor('pingdort', 'pingdortBoulderBomb'), 'blunt');
assert.equal(m.typeFor('tzatzul', 'flyingCompanionDive'), 'sharp');
assert.equal(m.row('sharp','guardCharge',1)[0].ability,'opportunistJab');
assert.equal(m.row('blunt','guardCharge',5)[0].ability,'opportunistJab');
assert.equal(m.row('sharp','basic',1).length,0);
assert.equal(m.row('sharp','pounce',1)[0].ability,'chargedBreaker');
assert.equal(m.row('sharp','pounce',2)[0].ability,'opportunistJab');
assert.equal(m.validLesson('companion-sharp',2,'learned'),true);
assert.equal(m.validLesson('sharp',2,'learned'),false);
const d={ITEM_DEFS:{},inventoryItems:[]};m.registerItems(d,w.CombatProgression.getTree);assert(Object.keys(d.ITEM_DEFS).some(k=>k.startsWith('companionElixirCask:')));
assert(Object.keys(d.ITEM_DEFS).some(k=>k.startsWith('companionTrainingManual:')));
assert.equal(m.rankFor({level:30}),5);
const a={creatureKey:'wolf',def:{attacks:['pounce'],attackDamage:10},denKey:'a',isDenMother:true};
m.configureWild(a,()=>.99);assert.equal(a._animalMasteryRank,4);
assert.equal(a._animalMasteries.basic,undefined);
const b={...a,veteran:{rank:4,seed:3},veteranMasteryCap:5};m.configureWild(b,()=>.99);assert.equal(b._animalMasteryRank,5);
assert.equal(m.modifyHit(b,10,100,{attacker:b,animalAttackId:'pounce'}).amount,17.5);
assert.equal(m.rollLoot(b,()=>.99).split(':')[2],'5');
const entry = {kind:'dabinggi-hound',level:6,companionMasteries:{basic:{1:'bio_windedStamina'}}};
w.StableAnimalProgression = {findStableEntry:()=>entry};
const dog = {isCompanion:true,stableRole:'companion',stableId:'dog',creatureKey:entry.kind,def:{attackDamage:10}};
const charge = m.modifyHit(dog,0,100,{attacker:dog,animalAttackId:'guardCharge',tag:'biological'});
assert.equal(charge.opts.afflictionBonuses.windedStamina,.9,'compatible preview mastery carries over to Guard Charge');
assert.equal(m.modifyHit(dog,10,0,{attacker:dog,animalAttackId:'basic'}),null,'fallback bites use their ordinary hit');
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
console.log('Animal attack mastery policy passed');
