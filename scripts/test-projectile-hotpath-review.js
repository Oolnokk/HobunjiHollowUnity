'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const source=fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
const start=source.indexOf('  const projectilePerfOptions ='),end=source.indexOf('  const playerLoaded',start);
assert(start>=0&&end>start);
const owner={};
new Function('window',source.slice(start,end))(owner);
const perf=owner.ProjectilePerformance;
perf.count('flightSteps',100);assert.equal(perf.counters().flightSteps,0);
const stop1=perf.beginMeasurement(),stop2=perf.beginMeasurement();
perf.count('flightSteps',2);stop1();stop1();perf.count('flightSteps',3);
assert.equal(perf.counters().flightSteps,5);
stop2();perf.count('flightSteps',10);assert.equal(perf.counters().flightSteps,5);
const a=source.indexOf("    if (window.ProjectilePerformance?.enabled('retirement')) {");
const b=source.indexOf('\n  }\n\n  // Real vertical aim',a);
assert(a>=0&&b>a);
const retire=new Function('window','projectiles',source.slice(a,b));
function fixture(mask,on) {
  const raw=mask.map((dead,id)=>({dead,id}));
  let writes=0,splices=0;
  const projectiles=new Proxy(raw,{set(target,key,value){writes++;return Reflect.set(target,key,value);}});
  const nativeSplice=raw.splice;
  raw.splice=function(...args){splices++;return nativeSplice.apply(this,args);};
  const counts=[];
  retire({ProjectilePerformance:{enabled:()=>on,count:(k,n=1)=>counts.push(n)}},projectiles);
  return {ids:raw.map(p=>p.id),writes,splices,retired:counts.reduce((a,b)=>a+b,0)};
}
let seed=321;
for(let n=0;n<200;n++){
  const mask=Array.from({length:n},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%5===0;});
  const a=fixture(mask,true),b=fixture(mask,false);
  assert.deepEqual(a.ids,b.ids);assert.equal(a.retired,b.retired);
}
const noDeaths=fixture(Array(100).fill(false),true);
assert.equal(noDeaths.writes,0);assert.equal(noDeaths.splices,0);
const one=fixture([false,true,false,false],true);
assert.equal(one.splices,1);assert.deepEqual(one.ids,[0,2,3]);
const batch=fixture([true,false,true,false,true],true);
assert.equal(batch.splices,0);assert.deepEqual(batch.ids,[1,3]);
console.log('Projectile hot-path audit: zero live-reference writes without retirement, one native splice for single retirement, 200 ordered parity cases, and scoped counter leases passed.');
