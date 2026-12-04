#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const map=JSON.parse(fs.readFileSync('docs/config/maps/hobunji_hollow_town.map.json','utf8')).layouts.find(x=>x.id==='festival_hachutukara');
const ids=['oddclaw_unumanuk','takua_ao_hakaru','namui_u_hakaru','furunji_funji','sloomi','nashka_khibu','spearhead_unumanuk'];
const walkers=ids.map(id=>({rec:{id,name:id},area:'town',root:{parent:{},position:{x:34.5,z:45.5}}}));
const player={x:34.5*32,y:45.5*32,health:100,maxHealth:100};
let now=0,area='town',active=true,restores=0,loan=false,blocked=false;
const spawned=new Set();
const win={NpcCombatProfiles:{async spawn(id,p){const actor={npcId:id,x:p.c*32,y:p.r*32,health:10000,maxHealth:10000,maxStamina:100,maxFooting:100};spawned.add(actor);return actor;},activate(a,on){a.combatTutorialHostile=on;return true;},release(a){spawned.delete(a);return true;}}};
vm.runInNewContext(fs.readFileSync('docs/js/festival-duels.js','utf8'),{window:win,Math,performance:{now:()=>now}});
const api=win.FestivalDuels;
const cfg={tile:32,now:()=>now,random:()=>0,getArea:()=>area,open:()=>active,blocked:()=>blocked,getLayout:()=>map,getWalkers:()=>walkers,getPlayer:()=>player,getPlayerTile:()=>({c:player.x/32,r:player.y/32}),day:()=>1,canStandAt:()=>true,capturePlayer:()=>({equipmentSlots:{},health:player.health}),preparePlayer(){loan=true;},restorePlayer(original){loan=false;player.health=original.health;restores++;}};
function follow(){for(const w of walkers){const t=api.targetFor(w.rec);if(t){w.root.position.x=t.c+.5;w.root.position.z=t.r+.5;}}}
async function flush(){for(let i=0;i<6;i++)await Promise.resolve();}
(async()=>{
api.init(cfg);assert(!api.canChallenge(walkers[6]),'Spearhead excluded');
assert.equal(api.diagnostics().roster.length,6);
now=9000;api.update();assert.equal(api.diagnostics().phase,'approach');follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');assert.equal(spawned.size,2);
let [a,b]=spawned;assert.equal(a._festivalDuelOpponent,b);assert.equal(b._festivalDuelOpponent,a);
assert(!api.canHit(a,player));assert(!api.canHit(player,a));assert(api.canHit(a,b));
for(let i=0;i<3;i++)assert(api.recordHit(a,b,5,{}));assert(!api.recordHit(b,a,5,{}));api.update();assert.equal(spawned.size,0);assert.equal(api.diagnostics().lastResult.winner,a.npcId);
assert(api.challenge(walkers[0]).ok);follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');assert(loan);assert(api.originalEquipment());[a]=spawned;
assert(api.canHit(a,player));assert(api.canHit(player,a));assert(!api.canHit(a,{health:100}));
assert(api.recordHit(player,a,5,{}));assert(api.defeat(player));api.update();assert.equal(restores,1);assert(!loan);assert.equal(spawned.size,0);
assert(api.challenge(walkers[1]).ok);follow();api.update();await flush();area='farm';api.update();assert.equal(restores,2);assert.equal(spawned.size,0);
area='town';active=false;assert(!api.canChallenge(walkers[0]));api.update();
console.log('Friendly duel roster, opponent isolation, NPC matches, challenge, defeat and cleanup passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
