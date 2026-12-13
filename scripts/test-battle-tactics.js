'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const gear={},player={x:0,y:0,angle:0,health:100},fall=[],impacts=[];
let area='farm',key='pole',ready=true,stopped=0;
const defs={pole:{shapeKey:'fishingspear'},axe:{shapeKey:'hatchet'},ordinary:{shapeKey:'workhammer'},torch:{shapeKey:'hachutuTorchStaff'}};
const window={PlayerJump:{
  startVault(height,session){player._freeJump={phase:'air',vault:session,feetY:0,vy:1};session.launchY=0;session.peakY=0;return true;},
  reset(){player._freeJump=null;},
}, ModularWeapons:{
  decode:k=>k==='mixed'?{shaft:'pole',head:'hook'}:k==='reverse'?{shaft:'axe',head:'pole'}:null,
  getConfig:()=>({shafts:{pole:{sourceShape:'bshuakauitl'},axe:{sourceShape:'hatchet'}},heads:{hook:{sourceShape:'grappleFlail'},pole:{sourceShape:'fishingspear'}}})
}};
vm.runInNewContext(fs.readFileSync('docs/js/combat/battle-tactics.js','utf8'),{window});
const B=window.BattleTactics;
B.init({TILE:64,getPlayer:()=>player,getCurrentArea:()=>area,currentWeaponKey:()=>key,getWeaponDefinition:k=>defs[k],getGearInventory:()=>gear,canActivate:()=>ready,getVaultHeight:()=>2,getGroundY:()=>0,canPlaceTrap:()=>true,resolveFall:(actor,drop,credit)=>fall.push({actor,drop,credit}),stopTrappedActor:()=>{stopped++;},resolveTrapImpact:(...args)=>impacts.push(args)});
assert.equal(B.eligibility('vault','pole'),true);
assert.equal(B.eligibility('vault','torch'),true);
assert.equal(B.eligibility('vault','mixed'),true);
assert.equal(B.eligibility('vault','reverse'),false);
assert.equal(B.eligibility('hook','mixed'),true);
assert.equal(B.eligibility('hook','reverse'),false);
assert.equal(B.eligibility('hook','axe'),true);
assert.equal(B.assign('hook'),false,'unfinished tactics cannot be equipped');
assert.equal(B.assign('vault'),true);
key='ordinary';assert.equal(B.activateSelected(),false);
key='pole';assert.equal(B.activateSelected(),true);
assert.equal(B.activateSelected(),false,'vault cannot restart in the same flight');
const flight=player._freeJump;
flight.vy=-.1;
assert.equal(B.vaultGravity(player,flight,.1),.08);
B.noteVaultHeight(player,2);
const stage={};B.attackStarted(player,stage,-.5);
assert.equal(B.vaultGravity(player,flight,.1),1);
const victim={health:100,areaId:area,id:'enemy',x:0,y:0};
B.noteHit(player,victim,{attacker:player});
B.noteHit(player,{health:100,areaId:area},{});
B.attackFinished(player,stage);
assert.equal(fall.length,1);assert.equal(fall[0].actor,victim);assert.equal(fall[0].drop,2);
assert.equal(B.vaultLanding(player,0),true);
player._freeJump=null;B.tick(.01,area);
assert.equal(fall.length,1,'successful dive does not also punish player');
assert.equal(B.activateSelected(),true);
B.noteVaultHeight(player,2);
const motion=B.takeVaultForLunge(player,-.7);assert.equal(motion.downward,true,'native lunge precedes stage registration');
const miss={};B.attackStarted(player,miss,0);
B.vaultLanding(player,0);assert.equal(fall.length,1,'landing awaits committed strike');
B.attackFinished(player,miss);assert.equal(fall.length,1,'self impact is deferred until landing has completed');
B.tick(.01,area);assert.equal(fall.length,2);assert.equal(fall[1].actor,player);
assert.equal(B.assign('beastTrap'),true);key='ordinary';
assert.equal(B.activateSelected(),true);assert.equal(B.activateSelected(),false,'only one deployed trap');
const trapped={x:41.6,y:0,health:100,areaId:area,id:'trapped'};
assert.equal(B.trapOwnsMovement({...trapped,isCompanion:true},area),false);
assert.equal(B.trapOwnsMovement(trapped,area),true);
assert.equal(stopped,1);assert.equal(B.trapOwnsMovement(trapped,area),true);assert.equal(stopped,1);
assert.equal(B.preventKnockback(trapped,320,.2,0,0,true),true);
assert.equal(impacts.length,1);assert.equal(impacts[0][1].bladedHazard,true);assert.equal(impacts[0][2],1);
B.tick(5.1,area);assert.equal(B.trapOwnsMovement(trapped,area),false);
assert.equal(B.preventKnockback(trapped,320,.2,0,0,true),false);
console.log('battle tactic slot, modular traits, vault impact transfer and trap collision tests passed');
