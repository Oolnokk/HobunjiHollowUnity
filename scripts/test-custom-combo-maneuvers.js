#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const window={};
vm.runInNewContext(fs.readFileSync('docs/js/combat/combo-maneuvers.js','utf8'),{window});
const c=window.ComboManeuvers;
assert.equal(c.list().length,14);
assert.equal(c.list().filter(d=>!d.isDefault).length,11);
assert.deepEqual(Array.from(c.roles,r=>c.list(r).length),[4,5,5]);
assert.deepEqual(Array.from(c.normalize(null)),Array.from(c.defaults));
assert.deepEqual(Array.from(c.normalize(['comboWhirl','comboWhirl','comboCyclone'],()=>true)),['comboStandardOpener','comboWhirl','comboCyclone']);
assert.equal(c.canSelect('comboWhirl','followUp'),false);
assert.equal(c.canSelect('comboWhirl','followUp',()=>true),true);
for(const d of c.list()){
  assert.equal(d.forms.length,2);
  assert.ok(Object.isFrozen(d)&&Object.isFrozen(d.impacts));
  assert.ok(d.impacts.reduce((s,h)=>s+h.effect,0)<=1.000001);
  if(d.impacts.length>1)for(let i=1;i<d.impacts.length;i++)assert.ok(d.impacts[i].lunge>d.impacts[i-1].lunge);
}
// Compare all alternatives against their actual current standard stage in both weapon forms.
const base=JSON.parse(fs.readFileSync('docs/config/combat/attack-values.json','utf8')).combo;
const near=(a,b)=>Math.abs(a-b)<1e-8;
const totals=d=>({damage:d.impacts.reduce((s,h)=>s+h.damage,0),lunge:d.impacts.reduce((s,h)=>s+h.lunge,0),knockback:d.impacts.reduce((s,h)=>s+h.knockback,0),cadence:d.impacts.length*d.cadenceScale});
for(const d of c.list()){
  assert.ok(d.benefit&&d.drawback,'player-visible tradeoff '+d.id);
  const v=totals(d);
  for(const form of ['swingCombo','pokeCombo']){
    const standard=base[form][c.roles.indexOf(d.role)];
    const impacts=d.impacts.map((_,i)=>c.impactStep(standard,d,i));
    assert.ok(near(impacts.reduce((s,x)=>s+x.damageMul,0),standard.damageMul*v.damage));
    assert.ok(near(impacts.reduce((s,x)=>s+x.lungeMul,0),standard.lungeMul*v.lunge));
    assert.ok(near(impacts.reduce((s,x)=>s+x.windupS+x.strikeS,0),(standard.windupS+standard.strikeS)*v.cadence));
    assert.ok(near(impacts[0].staminaCost,standard.staminaCost*d.staminaScale));
    assert.equal(impacts.filter(x=>x.heavy).length,standard.heavy?1:0);
    if(d.impacts.length>1){
      assert.ok(d.staminaScale>1,'multi-hit cost premium');
      assert.ok(d.cadenceScale<1,'each individual impact quicker');
      assert.ok(near(d.impacts.reduce((s,h)=>s+h.effect,0),1),'fixed effect budget is conserved');
      assert.ok(impacts.slice(0,-1).every(x=>!x.holdS&&!x.returnS),'no decorative recovery between strikes');
    }
  }
  if(!d.isDefault){
    assert.ok(v.damage>1||v.lunge>1||v.knockback>1||d.coneScale>1||d.rangeScale>1||d.geometry==='circle'||v.cadence<1||d.footingScale>1,'material benefit '+d.id);
    assert.ok(v.damage<1||v.lunge<1||d.coneScale<1||d.rangeScale<1||v.cadence>1||d.staminaScale>1,'material cost '+d.id);
  }
}
const rapid=totals(c.get('comboRapidOpener')),double=totals(c.get('comboDoubleStrike')),triple=totals(c.get('comboTripleStrike')),barrage=totals(c.get('comboFinalBarrage'));
assert.ok(rapid.cadence<1&&rapid.damage<1);
assert.ok(double.damage>1&&double.cadence>1);
assert.ok(triple.lunge>1.5&&triple.damage<1&&triple.cadence>1);
assert.ok(barrage.damage>1.2&&barrage.cadence>1.9&&barrage.knockback<1);
const ground=c.get('comboGroundbreaker');assert.ok(totals(ground).damage<1&&totals(ground).damage*ground.footingScale>1.3);
for(const source of ['corpse','shop','dungeonChest',undefined])assert.equal(c.rollDiscovery(source,()=>0),null);
for(const source of ['buriedTreasure','gulletFish','banditChest']){
  assert.equal(c.rollDiscovery(source,()=>0),'comboAdvancingStrike');
  assert.equal(c.rollDiscovery(source,()=>0,id=>id==='comboAdvancingStrike'),'comboBroadStrike');
  assert.equal(c.rollDiscovery(source,()=>0,()=>true),null);
  assert.equal(c.rollDiscovery(source,()=>1),null);
}
console.log('custom combo catalog and source policy OK');
