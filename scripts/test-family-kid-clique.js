#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const W={};
const context=vm.createContext({window:W});
for(const file of ['social-groups','family-kid-clique'])vm.runInContext(fs.readFileSync('docs/js/'+file+'.js','utf8'),context);
let provider,priority,day=1,spouseTarget=null,outing=false,companion=null;
const fam={children:[]};
const walker={rec:{id:'spouse',name:'Sloomi',scheduleHooks:{}},get currentScheduleTarget(){return spouseTarget}};
const bodies=new Map(); let hour=12;
const place=(id,x,area='farm')=>bodies.set(id,{area,root:{position:{x,z:0}}});
const hash=s=>{let h=2166136261;for(const c of s)h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;return h};
W.NpcScheduling={registerTargetOverride:(id,fn,p)=>{provider=fn;priority=p}};
W.RomanceSystem={getSpouse:()=>({npcId:'spouse'}),isSpouseOuting:()=>outing};
W.NpcFollowing={isCompanion:id=>id===companion};
const init=()=>W.FamilyKidClique.init({family:()=>fam,phaseOf:c=>c.stage,helpers:{hashInt:hash,rawDay:()=>day,clockHour:()=>hour,
  farmhouseDoorAnchor:()=>({c:20,r:20}),nearestWalkable:(area,c,r)=>({c,r}),findWalker:id=>id==='spouse'?walker:bodies.get(id)}});
init();
assert(priority>20,'events outrank vat work');
const kid=(id,stage)=>({id,name:id,stage});
const home=()=>null, town=()=>({area:'town',c:5,r:5});
const ask=(town_=home)=>fam.children.map(c=>W.FamilyKidClique.playTarget(c,town_));
const form=(list,town_)=>{init();fam.children=list;list.forEach((c,i)=>place(c.id,i));ask(town_);ask(town_);return W.FamilyKidClique.snapshot()};
const leaders=list=>{const out=new Set();for(day=1;day<120;day++){const g=form(list);assert.equal(g.length,1);out.add(g[0].leader)}day=1;return [...out].sort()};
assert.deepEqual(leaders([kid('a','toddler'),kid('b','child'),kid('c','toddler')]),['b'],'sole child leads');
assert.deepEqual(leaders([kid('a','toddler'),kid('b','toddler')]),['a','b'],'toddlers rotate');
assert.deepEqual(leaders([kid('a','child'),kid('b','child')]),['a','b'],'children rotate');
assert.deepEqual(leaders([kid('a','child'),kid('b','child'),kid('c','toddler')]),['a','b'],'mix rotates among children');
assert.equal(form([kid('a','child'),kid('z','basket')]).length,0,'no group of one, babies excluded');

fam.children=[kid('a','child'),kid('b','child'),kid('c','toddler'),kid('d','toddler')];init();
place('a',0);place('b',1);place('c',40);place('d',41);ask();ask();
assert.equal(W.FamilyKidClique.snapshot().map(g=>[...g.members].sort().join()).sort().join('|'),'a,b|c,d','groups form by proximity');

assert.equal(form([kid('a','child'),kid('t','toddler')])[0].leader,'a');
const [a,t]=fam.children;
assert.equal(W.FamilyKidClique.playTarget(t,home).groupLeaderId,'a');
assert.equal(W.FamilyKidClique.playTarget(a,town).area,'town','the leader picks where to go');
place('a',0,'town');
assert.equal(W.FamilyKidClique.playTarget(t,town),null,'toddlers stay home');
assert.equal(W.FamilyKidClique.snapshot().length,0);

const pair=form([kid('a','child'),kid('b','child')]);
place(pair[0].leader,0,'town');
assert.equal(ask().find(x=>x.groupLeaderId).area,'town','children keep up through doorways');
hour=14.5;assert(ask().every(x=>!x),'groups end');assert.equal(W.FamilyKidClique.snapshot().length,0);
place('a',0);place('b',1);hour=15.2;ask();ask();assert.equal(W.FamilyKidClique.snapshot().length,1,'and reform later');
hour=12;

fam.children=[a,t];
const rec=id=>({id,isChild:true});
spouseTarget={area:'farm',c:1,r:1};assert.equal(provider(rec('t')),null,'ordinary routine');
for(const target of [{area:'map_i_temple',c:8,r:8,communityScheduleId:'shared_temple_service'},{area:'town',c:8,r:8,overrideOwner:'festivals'},{area:'map_i_temple',c:8,r:8}]){
  spouseTarget=target;assert.equal(provider(rec('t')).area,target.area);
}
walker.rec.scheduleHooks.workBuildingId='temple';spouseTarget={area:'map_i_temple',c:8,r:8};assert.equal(provider(rec('t')),null,'temple job is not an event');
outing=true;assert(provider(rec('a')));outing=false;
spouseTarget={area:'town',c:8,r:8,overrideOwner:'festivals'};
t.followPlayer=true;assert.equal(provider(rec('t')),null);t.followPlayer=false;
companion='a';assert.equal(provider(rec('a')),null);
assert.equal(provider({id:'a'}),null);
console.log('Family kid clique groups, leadership and spouse event following passed.');
