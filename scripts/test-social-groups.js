#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
let now=0;
const W={}, context=vm.createContext({window:W,console,performance:{now:()=>now}});
for(const file of ['social-groups','den-pack-groups'])vm.runInContext(fs.readFileSync('docs/js/'+file+'.js','utf8'),context);
const S=W.SocialGroups, events=[];
S.subscribe(e=>events.push(e.type));
assert.equal(S.sync('g',{kind:'hunt',members:['a','b','c']}).leaderId,'a');
assert.equal(S.sync('g',{kind:'hunt',members:['c','a','b']}).leaderId,'a','leader stays while present');
assert.equal(S.sync('g',{kind:'hunt',members:['c','b']}).leaderId,'c','succession');
assert.deepEqual(events,['formed','members','leader']);
assert.equal(S.of('hunt','b').id,'g');assert.equal(S.of('hunt','a'),null);assert.equal(S.of('other','b'),null,'ids are per kind');
assert.equal(S.sync('g',{kind:'hunt',members:[]}),null);assert.equal(S.list().length,0);

const beast=(id,creatureKey,maxHealth,x)=>({id,creatureKey,maxHealth,health:maxHealth,denKey:'z:1',areaId:'z',x,y:0,def:{}});
const alpha=beast('al','gar-wolf-alpha',50,100), big=beast('big','gar-wolf',90,0), small=beast('sm','gar-wolf',40,0);
const pack=new Set([big,alpha,small]);
const point=c=>W.DenPackGroups.followPoint(c,pack,64);
assert.equal(point(alpha),null,'the alpha leads');
const a=point(big),b=point(small);
assert.equal(a.leaderId,'al');assert(a.x!==b.x||a.y!==b.y,'followers spread out');
alpha.health=0;now=1000;
assert.equal(point(big),null,'sturdiest takes over');assert.equal(point(small).leaderId,'big');
assert.equal(W.DenPackGroups.followPoint({...small,id:'g',creatureKey:'grehlr'},pack,64),null,'grehlr stay solitary');
assert.equal(point({...small,def:{diet:'herbivore'}}),null);
// A group left over from an earlier outing must not make its members rest now.
let hour=13;
const bodies={a:{area:'x',root:{position:{x:0,z:0}}},b:{area:'x',root:{position:{x:1,z:0}}}};
const near=S.create({walker:id=>bodies[id],leaderOf:ids=>ids[0],gameHour:()=>hour,hash:()=>0});
const meet=()=>{near.groupOf('a',['a','b']);return near.groupOf('b',['a','b']);};
assert(meet(),'forms');
hour=14.2;assert.equal(meet(),null,'rests just after running out');
hour=15;assert(meet(),'reforms');
hour=200;assert(meet(),'a stale group does not block the next outing');
hour=9;assert(meet(),'nor does a clock set backwards');
// One shared temporary-group controller may represent multiple families.
// Even when two children are very close, join and refresh respect ownership.
const owners={a:'owner',b:'hand'};
const scoped=S.create({kind:'scoped',walker:id=>bodies[id],leaderOf:ids=>ids[0],gameHour:()=>hour,hash:()=>0,scope:id=>owners[id]});
scoped.groupOf('a',['a','b']);assert.equal(scoped.groupOf('b',['a','b']),null,'different households cannot share a sibling clique');
owners.b='owner';
scoped.groupOf('a',['a','b']);assert(scoped.groupOf('b',['a','b']));
owners.b='hand';scoped.prune();assert.equal(scoped.snapshot().length,0,'ownership change releases stale groups');
owners.b='owner';scoped.groupOf('a',['a','b']);assert(scoped.groupOf('b',['a','b']));
scoped.leave('b');assert.equal(scoped.snapshot().length,0,'higher-priority agenda releases a group immediately');
console.log('Social group registry, succession and den packs passed.');
