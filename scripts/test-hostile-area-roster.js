#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync('docs/js/actor-registry.js', 'utf8');
function fixture(on = true) {
  const window = { location: { search: on ? '?hostileAreaIndex=1' : '' } };
  vm.runInNewContext(source, { window, URLSearchParams, console });
  const registry = window.ActorRegistry, roster = registry.createHostileRoster(), control = registry.hostileAreaIndex;
  let area = 'a';
  function actor(id, areaId, owned = true, extra = {}) {
    const value = { id, areaId, health: 10, ...extra };
    if (owned) registry.markHostileAreaIndexable(value);
    roster.add(value);
    return value;
  }
  for (let n = 0; n < 320; n++) actor('far'+n, 'b');
  const collect = () => Array.from(roster.candidatesForArea(() => area), x => x.id);
  return { registry, roster, control, actor, collect, getArea: () => area, setArea: next => { area = next; } };
}
{
  const f = fixture(false), x = f.actor('x','a');
  assert.equal(f.roster.candidatesForArea(f.getArea), f.roster);
  assert.equal(Object.getOwnPropertyDescriptor(x,'areaId').value,'a');
  assert.equal(f.control.setEnabled(true), true);
  const head = f.actor('head','b',false,{maskboundTroop:'headtaker'});
  const y = f.actor('y','a');
  assert.deepEqual(f.collect(), ['x','head','y']);
  const initial = f.control.snapshot();
  assert.deepEqual(Object.getOwnPropertyDescriptor(x,'areaId'),{value:'a',writable:true,enumerable:true,configurable:true},'ordinary property while index enabled');
  assert.equal(initial.tracked,322);assert.equal(initial.uncertain,1);assert.equal(initial.initialExcluded,320);
  f.collect();assert.equal(f.control.snapshot().rebuilds, initial.rebuilds, 'stable frames reuse candidates');
  const unrelated=f.actor('unrelated','b');
  f.registry.setActorArea(unrelated,'c');f.roster.delete(unrelated);
  assert.deepEqual(f.collect(), ['x','head','y']);
  assert.equal(f.control.snapshot().rebuilds,initial.rebuilds,'unrelated bucket churn does not rebuild selected cache');
  assert.equal(f.control.snapshot().stableExcluded,960,'completed stable passes count omitted candidates');
  assert.equal(JSON.parse(JSON.stringify(x)).areaId,'a');
  assert.equal(f.roster.size,323);assert.equal([...f.roster].length,323,'full native iteration remains unchanged');
  assert.equal(f.roster.add(x),f.roster);assert.equal(f.roster.size,323);
  f.registry.setActorArea(x,'b');assert.deepEqual(f.collect(), ['head','y']);
  f.registry.setActorArea(x,'a');assert.deepEqual(f.collect(), ['x','head','y'], 'transfer retains global order');
  f.registry.setActorArea(x,'b');assert.deepEqual(f.collect(), ['head','y']);
  const clone=Object.create(x);clone.areaId='a';assert.equal(x.areaId,'b');assert.equal(clone.areaId,'a');
  f.roster.delete(x);assert.equal(Object.getOwnPropertyDescriptor(x,'areaId').value,'b');
  f.roster.add(x);f.registry.setActorArea(x,'a');assert.deepEqual(f.collect(), ['head','y','x'], 're-add goes to end');
  assert.equal(f.control.audit().ok,true);
  f.control.setEnabled(false);assert.equal(Object.getOwnPropertyDescriptor(x,'areaId').value,'a');
  assert.equal(f.roster.candidatesForArea(f.getArea), f.roster);
  assert.equal(f.roster.has(head),true);
}
{
  const f=fixture(), first=f.actor('first','a'), removed=f.actor('removed','a'), tail=f.actor('tail','a');
  const far=[...f.roster][10], seen=[];
  for(const x of f.roster.candidatesForArea(f.getArea)){
    seen.push(x.id);
    if(x===first){
      f.roster.delete(removed);f.registry.setActorArea(far,'a'); // Earlier global insertion position already passed.
      f.registry.setActorArea(tail,'b');f.actor('new','a');f.roster.add(removed);
    }
  }
  assert.deepEqual(seen,['first','new','removed']);
  assert.equal(f.control.snapshot().mutationFallbacks,1,'one native continuation despite multiple mutations');
  assert.equal(f.control.snapshot().stableExcluded,0,'mutating traversal is not claimed as stable savings');
  assert.equal(f.control.audit().ok,true);
}
{
  const f=fixture();f.actor('first','a');f.actor('last','a');const seen=[];
  for(const x of f.roster.candidatesForArea(f.getArea)){
    seen.push(x.id);if(x.id==='first'){f.roster.clear();f.actor('after-clear','a');}
  }
  assert.deepEqual(seen,['first','after-clear']);assert.equal(f.roster.size,1);
}
{
  const f=fixture();f.actor('first','a');f.actor('second','a');
  const it=f.roster.candidatesForArea(f.getArea)[Symbol.iterator]();
  assert.equal(it.next().value.id,'first');assert.equal(f.control.setEnabled(false),true,'toggle waits for active iterator');
  it.return();assert.equal(f.control.isEnabled(),false);
}
{
  const f=fixture();f.actor('first','a');
  const lazy=f.roster.candidatesForArea(f.getArea);
  f.control.setEnabled(false);
  assert.equal([...lazy].length,f.roster.size,'unstarted iterable survives disable');
  f.control.setEnabled(true);
  const stale=f.roster.candidatesForArea(f.getArea);
  f.control.setEnabled(false);f.control.setEnabled(true);
  assert.equal([...stale].length,f.roster.size,'unstarted iterable cannot use stale epoch');
}
{
  const f=fixture();const x=f.actor('first','a'),y=f.actor('second','b');
  const seen=[];
  for(const actor of f.roster.candidatesForArea(f.getArea)){
    seen.push(actor.id);
    if(actor===x)f.setArea('b');
  }
  assert.deepEqual(seen,['first','second'],'area switch resumes native order, not prior ordinals');
  assert.equal(f.control.snapshot().mutationFallbacks,1);
}
{
  const f=fixture(), x=f.actor('x','a'), weird={id:'readonly'};
  Object.defineProperty(weird,'areaId',{value:'b',enumerable:true,writable:false});
  f.registry.markHostileAreaIndexable(weird);f.roster.add(weird);
  assert.deepEqual(f.collect(),['x','readonly']); // Unknown descriptor never omitted.
  x.areaId='b'; // Deliberate authority bypass must be detected by explicit audit.
  assert.equal(f.control.audit().ok,false);assert.equal(f.control.isEnabled(),false);
  assert.equal(x.areaId,'b','audit does not overwrite an external write');
  assert.equal(f.control.setEnabled(true),false,'detected authority violation locks experimental mode off');
}
{
  const f=fixture();f.setArea('b');
  assert.equal(f.roster.candidatesForArea(f.getArea),f.roster,'local-heavy roster uses native iterator');
}
{
  const f=fixture(), x=f.actor('first','a'), tail=f.actor('tail','a');
  f.actor('other','c');
  const seen=[];
  for(const actor of f.roster.candidatesForArea(f.getArea)){
    seen.push(actor.id);
    if(actor===x){
      // A nested indexed request in a different area must not overwrite the outer cache.
      assert.equal([...f.roster.candidatesForArea(()=> 'c')].length,f.roster.size);
      f.registry.setActorArea(tail,'b');f.actor('later','a');
    }
  }
  assert.deepEqual(seen,['first','later']);
  assert.equal(f.control.snapshot().mutationFallbacks,1);
}
{
  const f=fixture(), x=f.actor('x','a');
  const before=f.control.snapshot().areaTransfers;
  f.registry.setActorArea(x,'a');assert.equal(f.control.snapshot().areaTransfers,before);
  f.registry.setActorArea(x,undefined);assert(f.collect().includes('x'),'unknown area falls back to uncertain traversal');
  f.registry.setActorArea(x,'b');assert(f.collect().includes('x'),'uncertain actor stays conservative until re-enable');
  assert.equal(f.control.audit().ok,true);
  f.control.setEnabled(false);f.registry.setActorArea(x,'a');f.control.setEnabled(true);
  assert.deepEqual(f.collect(),['x'],'re-enable rebuilds from actual ordinary property');
}
{
  const f=fixture();for(const c of [...f.roster].slice(160))f.roster.delete(c);
  f.actor('local','a');
  assert.equal(f.roster.candidatesForArea(f.getArea),f.roster,'low omitted count stays on native traversal');
}
{
  const f=fixture(), actor=f.actor('converted','b');
  actor.isCompanion=true;
  f.registry.setActorArea(actor,'b'); // Conversion must demote even on a same-area transfer.
  assert(f.collect().includes('converted'),'converted companion stays on conservative traversal');
  assert.equal(f.control.audit().ok,true);
}
{
  const f=fixture(), actor=f.actor('converted','b');
  actor.combatTutorialTarget=true;
  assert.equal(f.control.audit().ok,false,'audit detects all ownership changes, not only headtakers');
  assert.equal(f.control.snapshot().auditFailures,1);
}
{
  const f=fixture(), local=f.actor('local','a'), later=f.actor('later','b');
  const seen=[];
  for(const actor of f.roster.candidatesForArea(f.getArea)){
    if(actor.areaId==='a')seen.push(actor.id);
    if(actor===local){
      later.areaId='a'; // Deliberately violate the contract within an active iteration.
      assert.equal(f.control.audit().ok,false);
      assert.equal(f.roster.candidatesForArea(f.getArea),f.roster,'new requests immediately fail open');
    }
  }
  assert.deepEqual(seen,['local','later'],'failed audit cannot filter remaining records using stale area data');
  assert.equal(f.control.isEnabled(),false);
}
// Execute actual production roster pass with death repair, cross-area cleanup and grazing order.
function runProduction(on, remote=false, march=false){
  const f=fixture(on);
  f.actor('dead','a',true,{health:0,x:1,y:2});
  f.actor('grazing1','a',true,{def:{diet:'herbivore'},state:'at-station-grazing',grazingPatchId:'p'});
  f.actor('head','b',false,{maskboundTroop:'headtaker'});
  f.actor('grazing2','a',true,{def:{diet:'herbivore'},state:'at-station-grazing',grazingPatchId:'p'});
  f.actor('march','a',false,{isHarlyaoArmyMember:true});
  const game=fs.readFileSync('docs/game.js','utf8');
  const start=game.indexOf('        const roster = _areaScopeDepth === 0 ? hostileObjects.candidatesForArea(');
  const end=game.indexOf('        const devEnemiesFrozen',start);
  assert(start>=0&&end>start);
  const currentHostilesFrame=[], grazingPreyByPatchFrame=new Map(), events=[];
  const window={MaskboundHeadtaker:{isActive:()=>true,cancel:c=>events.push('cancel:'+c.id)}};
  const context={window,hostileObjects:f.roster,hostileRosterArea:f.getArea,_areaScopeDepth:remote?1:0,currentArea:'a',marchSuppressesArea:march,currentHostilesFrame,grazingPreyByPatchFrame,
    transitionCreatureToDeath:c=>{events.push('death:'+c.id);f.roster.delete(c);f.actor('spawned','a');}};
  vm.runInNewContext(game.slice(start,end),context);
  if(remote)assert.equal(f.control.snapshot().indexedPasses,0);
  return {events,actors:currentHostilesFrame.map(c=>c.id),prey:(grazingPreyByPatchFrame.get('p')||[]).map(c=>c.id)};
}
for(const remote of [false,true])for(const march of [false,true])
  assert.equal(JSON.stringify(runProduction(true,remote,march)),JSON.stringify(runProduction(false,remote,march)));
// Deterministic lifecycle churn: compare exact filtered native order across 400 transitions.
{
  const f=fixture(), actors=[...f.roster];let seed=17;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
  for(let n=0;n<400;n++){
    const actor=actors[random()%actors.length], action=random()%5;
    if(action===0)f.registry.setActorArea(actor,'a');else if(action===1)f.registry.setActorArea(actor,'b');else if(action===2)f.registry.setActorArea(actor,'c');
    else if(action===3)f.roster.delete(actor);else f.roster.add(actor);
    const expected=[...f.roster].filter(x=>x.areaId==='a').map(x=>x.id);
    const actual=[...f.roster.candidatesForArea(f.getArea)].filter(x=>x.areaId==='a').map(x=>x.id);
    assert.deepEqual(actual,expected);
  }
  assert.equal(f.control.audit().ok,true);
}
console.log('Hostile area roster: native order, transfer, lifecycle, live mutation, fallback, and production pass parity passed');
