#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const map=JSON.parse(fs.readFileSync('docs/config/maps/hobunji_hollow_town.map.json','utf8')).layouts.find(x=>x.id==='festival_hachutukara');
const ids=['oddclaw_unumanuk','takua_ao_hakaru','namui_u_hakaru','furunji_funji','sloomi','nashka_khibu','spearhead_unumanuk'];
const walkers=ids.map(id=>({rec:{id,name:id},area:'town',root:{parent:{},position:{x:34.5,z:45.5}}}));
const player={x:34.5*32,y:45.5*32,health:100,maxHealth:100};
let now=0,area='town',active=true,restores=0,loan=false,blocked=false,paused=false,canStartPlayer=true,hour=15,date=1,seedCreations=0;
const toasts=[];
let onHour; // Drive the same midnight boundary callback the live calendar calls.
const spawned=new Set();
const win={
  __hobunjiPlayerProfile:{worldId:'duel-test'},
  CalendarSystem:{registerClockHandlers(h){onHour=h.onHour;return ()=>{onHour=null;};}},
  NpcCombatProfiles:{async spawn(id,p){const actor={npcId:id,x:p.c*32,y:p.r*32,health:10000,maxHealth:10000,maxStamina:100,maxFooting:100};spawned.add(actor);return actor;},activate(a,on){a.combatTutorialHostile=on;return true;},release(a){spawned.delete(a);return true;}}};
const context={window:win,Math,performance:{now:()=>now}};
win.VegetationCropRendering={mbRng(seed){seedCreations++;return ()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);}};
vm.runInNewContext(fs.readFileSync('docs/js/festival-duels.js','utf8'),context);
const api=win.FestivalDuels;
const cfg={tile:32,now:()=>now,hour:()=>hour,isFestivalDay:()=>active,getArea:()=>area,open:()=>active,blocked:()=>blocked,paused:()=>paused,canStartPlayer:()=>canStartPlayer,getLayout:()=>map,getWalkers:()=>walkers,getPlayer:()=>player,getPlayerTile:()=>({c:player.x/32,r:player.y/32}),day:()=>date,toast:x=>toasts.push(x),canStandAt:()=>true,capturePlayer:()=>({equipmentSlots:{},health:player.health}),preparePlayer(){loan=true;},restorePlayer(original){loan=false;player.health=original.health;restores++;}};
function follow(){for(const w of walkers){const t=api.targetFor(w.rec);if(t){w.area=t.area;w.root.position.x=t.c+.5;w.root.position.z=t.r+.5;}}}
async function flush(){for(let i=0;i<6;i++)await Promise.resolve();}
(async()=>{
api.init(cfg);assert(!api.canInvite(walkers[6]),'Spearhead is an exhibition-only fighter');
assert(!api.canInvite(walkers[3]),'Furunji is an exhibition-only fighter');
assert.equal(api.diagnostics().roster.length,5);
onHour({hour:1});assert.equal(seedCreations,0,'only midnight prepares the program');
onHour({hour:0});onHour({hour:0});assert.equal(seedCreations,1,'prepare once per civil date at midnight');
const program = JSON.stringify(api.diagnostics().schedule);
assert.equal(api.diagnostics().schedule.length,9);
assert.equal(new Set(api.diagnostics().schedule.filter(s=>!s.exhibition).map(s=>[...s.fighters].sort().join('|'))).size,7);
assert.deepEqual(Array.from(api.diagnostics().schedule.filter(s=>s.exhibition),s=>s.minute),[17*60+30,20*60+30]);
for (const s of api.diagnostics().schedule.filter(s=>s.exhibition)) assert.deepEqual(Array.from(s.fighters).sort(),['furunji_funji','spearhead_unumanuk']);
api.clear();api.prepareSchedule();assert.equal(JSON.stringify(api.diagnostics().schedule),program,'reload retains same seeded program');
date++;api.prepareSchedule();assert.notEqual(JSON.stringify(api.diagnostics().schedule),program,'new date reshuffles');date--;
api.prepareSchedule();
api.update();assert.equal(api.diagnostics().phase,'idle','arena waits until the scheduled civil time');
hour=15.25;blocked=true;api.update();assert.equal(api.diagnostics().phase,'idle','arena waits while combat blocks the slot');
blocked=false;
const scheduledIds=JSON.parse(program)[0].fighters;
const traveling=walkers.find(w=>w.rec.id===scheduledIds[0]);
traveling.area='map_i_watchhouse';
api.update();assert.equal(api.diagnostics().phase,'approach');
assert.equal(api.targetFor(traveling.rec).area,'town','scheduled fighters can be called from interiors');
api.update();assert.equal(api.diagnostics().phase,'approach','travel between areas keeps the reservation alive');
follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');assert.equal(spawned.size,2);
let [a,b]=spawned;assert.equal(a._festivalDuelOpponent,b);assert.equal(b._festivalDuelOpponent,a);
assert(!api.canHit(a,player));assert(!api.canHit(player,a));assert(api.canHit(a,b));
assert(api.diagnostics().schedule[0].started);
assert(!api.challenge(walkers[2]).ok && toasts.at(-1).includes('busy'),'an active fight rejects an invitation with feedback');
for(let i=0;i<3;i++)assert(api.recordHit(a,b,5,{}));assert(!api.recordHit(b,a,5,{}));api.update();assert.equal(spawned.size,0);assert.equal(api.diagnostics().lastResult.winner,a.npcId);
assert(api.challenge(walkers[0]).ok);follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');assert(loan);assert(api.originalEquipment());[a]=spawned;
assert(api.canHit(a,player));assert(api.canHit(player,a));assert(!api.canHit(a,{health:100}));
assert(!api.canHit({health:100},player),'outsider cannot hit player in duel');
assert(!api.canHit(player,{health:100}),'player cannot attack outsiders');
assert(api.canHit(null,player,{environmentalImpact:true}),'rail collision is permitted');
assert(api.canHit(null,a,{environmentalImpact:true}),'NPC rail collision is permitted');
assert(!api.canHit(null,player),'anonymous outside attack rejected');
paused=true;api.update();now+=120000;api.update();assert.equal(api.diagnostics().phase,'fighting');paused=false;api.update();assert.equal(api.diagnostics().phase,'fighting');
assert(api.recordHit(player,a,5,{}));assert(api.defeat(player));api.update();assert.equal(restores,1);assert(!loan);assert.equal(spawned.size,0);
assert(api.challenge(walkers[1]).ok);follow();api.update();await flush();area='farm';api.update();assert.equal(restores,2);assert.equal(spawned.size,0);
area='town';canStartPlayer=false;assert(!api.challenge(walkers[0]).ok,'incapacitated player cannot start a match');canStartPlayer=true;active=false;assert(!api.canInvite(walkers[0]));api.update();
// An invitation takes precedence over an approaching scheduled pair and does not consume its slot.
active=true;area='town';now=0;hour=15.25;
api.init(cfg);api.update();assert.equal(api.diagnostics().phase,'approach');
assert(api.challenge(walkers[0]).ok);
assert(api.diagnostics().playerBout);
assert(!api.diagnostics().schedule[0].started);
follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');
hour=16;now+=5000;api.update();
assert(api.diagnostics().playerBout,'the next scheduled slot cannot interrupt an invitation in combat');
assert(!api.diagnostics().schedule[1].started);
api.cancel();now+=5000;api.update();
assert.equal(api.diagnostics().phase,'approach');
assert.deepEqual(Array.from(api.diagnostics().fighters),Array.from(api.diagnostics().schedule[1].fighters));
follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');
api.cancel();now+=5000;api.update();assert.equal(api.diagnostics().phase,'idle','a slot starts only once');
hour=16.75;api.update();assert.equal(api.diagnostics().phase,'approach');
hour=17.5;now+=61000;api.update();assert.equal(api.diagnostics().phase,'approach','an NPC called from an interior has time to reach the ring');
assert(!api.diagnostics().schedule[2].started,'approaches do not consume their slot');
hour=18.25;api.update();assert.equal(api.diagnostics().lastResult.reason,'approach-timeout');
hour=20.5;now+=5000;walkers[6].rec.dead=true;
api.update();assert.equal(api.diagnostics().phase,'idle','unavailable veteran does not trigger a substitute');
hour=21.25;now+=5000;api.update();
assert.equal(api.diagnostics().phase,'approach','unavailable veteran does not stall the next scheduled matchup');
assert(!api.diagnostics().exhibition);
console.log('Seeded Hachutukara program, travel, busy arena, invitations, opponent isolation, defeat and cleanup passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
