#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
function fixture(enabled) {
  const zone='map_western_slope';
  const window={location:{search:enabled?'?activityGatedWildlife=1':''}, GameRandom:{random:()=>.25},
    WildlifeVisualLod:{combatReleaseRadius:()=>32}, ActorRegistry:{areaOf:p=>p.areaId}};
  const sandbox=vm.createContext({window,URLSearchParams,performance:{now:()=>100},console});
  for(const name of ['veteran-wildlife','wildlife-food-web'])vm.runInContext(fs.readFileSync('docs/js/'+name+'.js','utf8'),sandbox);
  const ctx={zoneId:zone,tile:10,ambientHuntGate:enabled,companions:new Set()};
  const player={x:0,y:0,areaId:zone,health:100};
  function actor(kind,x=600){return {creatureKey:kind,x,y:0,homeX:x,homeY:0,health:100,maxHealth:100,
    areaId:zone,state:'idle',streamVisuals:true,_wildlifeVisualsReleased:true,_wildlifeVisualLodHidden:true,def:{}};}
  return {window,ctx,player,actor,api:window.WildlifeFoodWeb,V:window.VeteranWildlife};
}
{
  const {api,actor,player,ctx,window}=fixture(false), a=actor('nelk'),b=actor('puktuk',610);
  window.ActorRegistry.areaOf=()=>{throw Error('legacy path inspected observers');};
  api.updateThreats(a,1,[a,b],[player],[],ctx);
  assert.equal(a.targetCreature,b,'default preserves legacy ambient hunting');
  assert.equal(api.getDebug().ambientHuntGate.food,0);
}
{
  const {api,actor,player,ctx,window}=fixture(true),a=actor('nelk'),b=actor('puktuk',610);
  const originalArea=window.ActorRegistry.areaOf;
  window.ActorRegistry.areaOf=()=>{throw Error('empty scan inspected observers');};
  api.updateThreats(a,1,[a],[player],[],ctx);
  assert.equal(api.getDebug().ambientHuntGate.food,0);
  window.ActorRegistry.areaOf=originalArea;
  a.state='patrolling'; // Real production patrol state.
  api.updateThreats(a,1,[a,b],[player],[],ctx);
  assert.equal(a.state,'patrolling');assert.equal(api.getDebug().ambientHuntGate.food,1);
  player.x=150; // Exactly 32+13 tiles from hunter; the hunt must remain active.
  api.updateThreats(a,1,[a,b],[player],[],ctx);
  assert.equal(a.targetCreature,b);
  player.x=0;api.updateThreats(a,1,[a,b],[player],[],ctx);
  assert.equal(a.targetCreature,b,'committed hunt is never canceled by gate');
}
{
  const {api,actor,player,ctx,window}=fixture(true),a=actor('nelk'),b=actor('puktuk',610);
  const can=(p=[player])=>api.canStartAmbientHunt(a,b,p,ctx,13,'grazing');
  assert.equal(can(),false);
  assert.equal(can([player,{x:599,y:0,areaId:ctx.zoneId}]),true,'guest keeps encounter active');
  assert.equal(can([player,{x:599,y:0,areaId:'elsewhere'}]),false);
  assert.equal(can([player,{x:599,y:0}]),true,'unknown area fails open');
  ctx.companions.add({areaId:ctx.zoneId,x:599,y:0});assert.equal(can(),true,'companion keeps encounter active');
  ctx.companions.clear();assert.equal(can([]),true);
  for(const entity of [a,b]){
    for(const [key,value] of [['_wildlifeVisualsReleased',false],['isBandit',true],['isDenMother',true],
      ['_nestDefense',{}],['prone',true],['_enemyDodge',{}],['_knockbackLedgeFall',true],['_inCutscene',true],
      ['_attachment',{}],['state','searching'],['targetCreature',{}],['_animalSleeping',true]]){
      const old=entity[key];entity[key]=value;assert.equal(can(),true,key+' must fail open');entity[key]=old;
    }
  }
  b.x=900;assert.equal(can(),true,'target outside certified range');b.x=610;
  b.areaId='elsewhere';assert.equal(can(),true);b.areaId=ctx.zoneId;
  window.WildlifeVisualLod.combatReleaseRadius=()=>70;assert.equal(can(),true,'live settings honored');
  window.WildlifeVisualLod.combatReleaseRadius=()=>32;
  ctx.ambientHuntGate=false;assert.equal(can(),true,'remote/unowned scope fails open');
}
{
  const {V,api,actor,player,ctx}=fixture(true),a=actor('wolf'),b=actor('puktuk',610);
  a.veteran={rank:1,seed:1};
  const bandit={...actor('bandit',620),isBandit:true};
  V.updateThreat(a,1,[a,b,bandit],[player],[],ctx,()=>null);
  assert.equal(a.targetCreature,undefined,'never redirect to second-best target');assert.equal(api.getDebug().ambientHuntGate.veteran,1);
  V.updateThreat(a,1,[a,bandit],[player],[],ctx,()=>null);
  assert.equal(a.targetCreature,bandit,'veteran faction targets remain available when natively selected');
  a.state='idle';a.targetCreature=null;a._veteranScanS=0;player.x=601;
  V.updateThreat(a,1,[a,b],[player],[],ctx,()=>null);
  assert.equal(a.targetPlayer,player,'nearby player remains targetable');
}
{
  // Execute the actual production grazing-acquisition block, not a duplicate policy.
  const {window,api,actor,player,ctx}=fixture(true),a=actor('wolf'),b=actor('puktuk',610);
  const game=fs.readFileSync('docs/game.js','utf8');
  const start=game.indexOf('          const predatorAvailable =');
  const end=game.indexOf('          // Leaving chase mid-windup',start);
  assert(start>=0&&end>start);
  const block=game.slice(start,end);
  const run=(roster)=>vm.runInNewContext(block,{window,c:a,def:a.def,onFleeCooldown:false,entityDt:1,
    rnd:()=>0,PREDATOR_SIGHT_INTERVAL_S:.2,PATROL_SIGHT_RANGE_PX:35,TILE:10,
    foodWebCtx:ctx,simPlayers:[player],grazingPreyByPatchFrame:{get(){return roster;}},EMPTY_GRAZING_PREY:[]});
  run([]);assert.equal(api.getDebug().ambientHuntGate.grazing,0,'no selected target, no deferral');
  a.state='patrolling';run([b,{...actor('special',620),isDenMother:true}]);
  assert.equal(a.state,'patrolling');assert.equal(api.getDebug().ambientHuntGate.grazing,1);
  b.isDenMother=true;run([b]);assert.equal(a.targetCreature,b,'special target is not deferred');
  a.state='patrolling';a.targetCreature=null;b.isDenMother=false;player.x=590;run([b]);assert.equal(a.targetCreature,b);
  assert(game.includes('!!EXTERIOR_ZONES[currentArea] && !window.Spyglass?.isAiming?.()'),'production scope excludes unregistered maps and spyglass aim');
}
console.log('Activity-gated wildlife: native selection, actual encounter starts, boundary, guest/pet, special targets and default path passed');
