#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
let hour=1,weekday='Anan',meal=null,festival=false,service=null,kidEvent=null;
let you='mao-ao',them='engh-sho';
const W={CalendarSystem:{getHour:()=>hour,currentWeekdayName:()=>weekday},RomanceSystem:{getSpouse:()=>({npcId:'s'}),helpers:{playerAppearance:()=>({speciesId:you}),npcAppearance:()=>({speciesId:them})}},
  FamilyMeals:{targetFor:()=>meal},FestivalSystem:{festivalHours:()=>festival},SpouseSocialLife:{destinationFor:()=>({area:'map_i_temple',c:9,r:9})},
  NpcCommunitySchedules:{resolveTarget:()=>service,activeForNpc:()=>service},NpcActivityPlanner:{walkerFor:id=>({rec:{id}})},FamilyKidClique:{eventTarget:()=>kidEvent}};
vm.runInContext(fs.readFileSync('docs/js/family-agenda.js','utf8'),vm.createContext({window:W}));
const A=W.FamilyAgenda;
assert.equal(A.weeklyEvent({id:'s'}).familyEvent,'communion');assert(A.busy('s'));
[you,them]=['engh-sho','mao-ao'];assert.equal(A.weeklyEvent({id:'s'}).familyEvent,'communion');
[you,them]=['mao-ao','kenkari'];assert.equal(A.weeklyEvent({id:'s'}),null);assert(!A.busy('s'));
them='engh-sho';
hour=10;assert.equal(A.weeklyEvent({id:'s'}),null);assert(!A.busy('s'));assert(!A.busy('kid'));
service={communityScheduleId:'x'};assert.equal(A.weeklyEvent({id:'s'}),service);assert(A.busy('s'));service=null;
festival=true;assert.equal(A.weeklyEvent({id:'s'}).festival,true);festival=false;
kidEvent={};assert(A.busy('kid'));kidEvent=null;
meal={};assert(A.busy('s')&&A.busy('kid'));
console.log('Family agenda weekly events and priority passed.');
