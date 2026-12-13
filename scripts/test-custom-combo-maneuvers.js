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
for(const source of ['corpse','shop','banditChest',undefined])assert.equal(c.rollDiscovery(source,()=>0),null);
for(const source of ['buriedTreasure','gulletFish']){
  assert.equal(c.rollDiscovery(source,()=>0),'comboAdvancingStrike');
  assert.equal(c.rollDiscovery(source,()=>0,id=>id==='comboAdvancingStrike'),'comboBroadStrike');
  assert.equal(c.rollDiscovery(source,()=>0,()=>true),null);
  assert.equal(c.rollDiscovery(source,()=>1),null);
}
console.log('custom combo catalog and source policy OK');
