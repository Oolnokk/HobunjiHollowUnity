'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const w={CreatureGenetics:{SPECIES_ALIAS:{mother:'wolf'},sellValueFor:(g,k)=>{assert.equal(k,'wolf');return {tier:g.rarity};}}};
vm.runInNewContext(fs.readFileSync('docs/js/enemy-tier-progression.js','utf8'),{window:w});
const p=w.EnemyTierProgression;
const rarities=['Common','Distinctive','Striking','Rare','Exceptional'];
const levels=rarities.map(rarity=>p.wildlifeTier('mother',{rarity},0,()=>0,0));
assert.deepEqual(levels,[0,1,3,5,7]);
assert(p.wildlifeTier('wolf',{rarity:'Common'},0,()=>.5,12)>p.wildlifeTier('wolf',{rarity:'Common'},0,()=>.5,0));
assert.equal(p.wildlifeMasteryCap(0,true),1);assert.equal(p.wildlifeMasteryCap(7,true),3);
const def={maxHealth:40,maxStamina:30,attackDamage:12,guardChargeDamage:8,attackStaminaCost:10,lootPool:'wolf'};
assert.equal(p.wildlifeDefinition(def,{wildlifeTier:0}),def);
const strong=p.wildlifeDefinition(def,{wildlifeTier:7});assert(strong.maxHealth>40&&strong.attackDamage>12&&strong.guardChargeDamage>8);
const mother=p.wildlifeDefinition(def,{wildlifeTier:0,isDenMother:true});assert.equal(mother.maxHealth,90);assert.equal(mother.maxStamina,59);
const herd=p.wildlifeDefinition(def,{wildlifeTier:7,isHerdMother:true});assert(herd.maxHealth>mother.maxHealth&&herd.maxStamina>mother.maxStamina);
const veteran=p.wildlifeDefinition(def,{wildlifeTier:7,veteran:{rank:1}});assert.equal(veteran.maxHealth,herd.maxHealth*3);assert.equal(veteran.maxStamina,def.maxStamina);assert(veteran.attacks.includes('guardCharge'));
for(let tier=0;tier<=7;tier++){
  const baseline=p.wildlifeDefinition(def,{wildlifeTier:tier,isDenMother:true}).maxHealth;
  let previous=0;
  for(let rank=1;rank<=4;rank++){
    const boss=p.wildlifeDefinition(def,{wildlifeTier:tier,veteran:{rank}});
    assert(boss.maxHealth>=baseline*3*1.4**(rank-1));
    assert(boss.maxHealth>previous);previous=boss.maxHealth;
  }
}
assert.equal(p.wildlifeDefinition(def,{wildlifeTier:7,isCompanion:true}),def);
const wolf={...def,attacks:['pounce'],attackRangePx:50};
const wildWolf=p.wildlifeDefinition(wolf,{wildlifeTier:0});
assert.deepEqual(Array.from(wildWolf.attacks),['pounce','guardCharge']);
assert.deepEqual(wolf.attacks,['pounce'],'species catalog unchanged');
const actor={def:wildWolf,wildlifeTier:0};
assert.equal(p.chooseWildAttack(actor,40,()=>.99),'guardCharge');
assert.equal(p.chooseWildAttack(actor,40,()=>0),'pounce');
assert.equal(p.chooseWildAttack(actor,100,()=>.99),'pounce');
assert.equal(p.chooseWildAttack({...actor,onBranch:{}},40,()=>.99),'pounce');
assert.equal(p.chooseWildAttack({wildlifeTier:0,def:{attacks:['guardCharge'],attackRangePx:50}},100,()=>0),null);
const guardian=p.wildlifeDefinition({...wolf,hostile:false},{isDenMother:true,wildlifeTier:0},50);
assert.equal(guardian.hostile,true);assert(guardian.aggroRangePx>=225);
const herdGuardian=p.wildlifeDefinition({...wolf,hostile:false},{isHerdMother:true,wildlifeTier:0},50);
assert.equal(herdGuardian.hostile,false,'roaming mother retains prey ecology');
assert(herdGuardian.guardChargeDamage>0);
const native=p.wildlifeDefinition({...wolf,attacks:['guardCharge']},{wildlifeTier:4});
assert.deepEqual(Array.from(native.attacks),['guardCharge'],'no duplicate native charge');
const lowNative=p.wildlifeDefinition({...wolf,attacks:['guardCharge'],guardChargeDamage:2},{wildlifeTier:4});
assert.equal(lowNative.guardChargeDamage,3,'authored positive charge damage scales without being overwritten by the generic attack-damage floor');
assert.equal(p.wildlifeDefinition({...wolf,isFlyingSpecies:true},{wildlifeTier:4}).attacks.includes('guardCharge'),false);
assert.equal(def.maxHealth,40);assert.equal(herd.lootPool,'wolf');
console.log('wildlife family danger regression checks passed');
