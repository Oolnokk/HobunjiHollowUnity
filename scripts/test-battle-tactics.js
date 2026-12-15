'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const gear={},player={x:0,y:0,angle:0,health:100},fall=[],impacts=[];
let area='farm',key='pole',ready=true,stopped=0,canPlace=true,pendingAttack=false; // Shared input reservation used by tactic activation.
const defs={pole:{shapeKey:'fishingspear'},axe:{shapeKey:'hatchet'},ordinary:{shapeKey:'workhammer'},torch:{shapeKey:'hachutuTorchStaff'},dagger:{shapeKey:'dagger',slots:['weapon','ranged']}};
const learned=new Set();
const window={TechniqueScrolls:{isBattleTacticUnlocked:id=>learned.has(id)},HobunjiHandToolGrips:{isDualWieldWeapon:k=>k==='dagger'},PlayerJump:{
  startVault(height,session){player._freeJump={phase:'air',vault:session,feetY:0,vy:1};session.launchY=0;session.peakY=0;return true;},
  reset(){player._freeJump=null;},
}, ModularWeapons:{
  decode:k=>k==='mixed'?{shaft:'pole',head:'hook'}:k==='reverse'?{shaft:'axe',head:'pole'}:null,
  getConfig:()=>({shafts:{pole:{sourceShape:'bshuakauitl'},axe:{sourceShape:'hatchet'}},heads:{hook:{sourceShape:'grappleFlail'},pole:{sourceShape:'fishingspear'}}})
}};
vm.runInNewContext(fs.readFileSync('docs/js/combat/battle-tactics.js','utf8'),{window});
const B=window.BattleTactics;
B.init({TILE:64,getPlayer:()=>player,getCurrentArea:()=>area,currentWeaponKey:()=>key,getWeaponDefinition:k=>defs[k],getGearInventory:()=>gear,canActivate:()=>ready,canStartTactic:()=>!pendingAttack,getVaultHeight:()=>2,getGroundY:()=>0,getTargetFeetY:target=>target.feetY??0,canPlaceTrap:()=>canPlace,resolveFall:(actor,drop,credit)=>fall.push({actor,drop,credit}),stopTrappedActor:()=>{stopped++;},resolveTrapImpact:(...args)=>impacts.push(args)});
assert.equal(B.eligibility('vault','pole'),true);
assert.equal(B.eligibility('vault','torch'),true);
assert.equal(B.eligibility('vault','mixed'),true);
assert.equal(B.eligibility('vault','reverse'),false);
assert.equal(B.eligibility('hook','mixed'),true);
assert.equal(B.eligibility('hook','reverse'),false);
assert.equal(B.eligibility('hook','axe'),true);
assert.equal(B.assign('quickThrow'),false,'tactics begin locked');
learned.add('quickThrow');learned.add('vault');learned.add('beastTrap');
assert.equal(B.assign('quickThrow'),true);
assert.equal(B.eligibility('quickThrow','dagger'),true);
assert.equal(B.eligibility('quickThrow','pole'),false);
assert.equal(B.assign('hook'),false,'Hook starts locked');
assert.equal(B.assign('vault'),true);
key='ordinary';assert.equal(B.activateSelected(),false);
key='pole';pendingAttack=true;assert.equal(B.activateSelected(),false,'a held or buffered attack keeps ownership');pendingAttack=false;assert.equal(B.activateSelected(),true);
assert.equal(B.activateSelected(),false,'vault cannot restart in the same flight');
const flight=player._freeJump;
flight.vy=-.1;
assert.equal(B.vaultGravity(player,flight,.1),.08);
B.noteVaultHeight(player,3);flight.feetY=2; // Attack after apex uses current height, not 3.
assert.equal(B.takeVaultForLunge(player,-.5).y,2);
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
B.noteVaultHeight(player,2);player._freeJump.feetY=2;
const motion=B.takeVaultForLunge(player,-.7);assert.equal(motion.downward,true,'native lunge precedes stage registration');
const miss={};B.attackStarted(player,miss,0);
B.vaultLanding(player,0);assert.equal(fall.length,1,'landing awaits committed strike');
B.attackFinished(player,miss);assert.equal(fall.length,1,'self impact is deferred until landing has completed');
B.tick(.01,area);assert.equal(fall.length,2);assert.equal(fall[1].actor,player);
// A single committed custom maneuver may have several independently staged impacts.
assert.equal(B.activateSelected(),true);B.noteVaultHeight(player,2);
const comboVault=B.beginComboVault(player);assert.ok(comboVault);player._freeJump.feetY=2;
B.takeVaultForLunge(player,-.7,undefined,undefined,comboVault);
const firstComboStrike={data:{vaultComboCommitment:comboVault}};
B.attackStarted(player,firstComboStrike,-.7);B.attackFinished(player,firstComboStrike);
B.vaultLanding(player,0);B.tick(.01,area);
assert.equal(fall.length,2,'an interior miss cannot punish before the committed combo ends');
const laterComboStrike={data:{vaultComboCommitment:comboVault}};
B.attackStarted(player,laterComboStrike,-.7);B.noteHit(player,victim,{attacker:player});
B.attackFinished(player,laterComboStrike);B.finishComboVault(player,comboVault);B.tick(.01,area);
assert.equal(fall.length,3,'later admitted strike resolves a single vault collision');
assert.equal(fall.at(-1).actor,victim);
assert.equal(B.activateSelected(),true);B.noteVaultHeight(player,2);
const missedComboVault=B.beginComboVault(player);player._freeJump.feetY=2;B.takeVaultForLunge(player,-.7,undefined,undefined,missedComboVault);
const missedComboStrike={data:{vaultComboCommitment:missedComboVault}};
B.attackStarted(player,missedComboStrike,-.7);B.attackFinished(player,missedComboStrike);
B.vaultLanding(player,0);B.tick(.01,area);assert.equal(fall.length,3);
B.finishComboVault(player,missedComboVault);B.finishComboVault(player,missedComboVault);B.tick(.01,area);
assert.equal(fall.length,4,'a wholly missed maneuver punishes exactly once');
assert.equal(fall.at(-1).actor,player);
// A sideways circular attack cannot be turned into a dive by pointing the camera down.
assert.equal(B.activateSelected(),true);B.noteVaultHeight(player,2);
const circleStage={data:{horizontalOnly:true}};B.attackStarted(player,circleStage,-.8);B.noteHit(player,victim,{});B.attackFinished(player,circleStage);
assert.equal(B.vaultLanding(player,0),false);player._freeJump=null;B.tick(.01,area);assert.equal(fall.length,4);
// Only the paid stage (or its own echo) can transfer a dive; unrelated hits cannot steal it.
let currentStrike=null;window.Combat={currentStagedStrike:()=>currentStrike};
assert.equal(B.activateSelected(),true);B.noteVaultHeight(player,2);
const diveToken=B.beginComboVault(player);player._freeJump.feetY=2;B.takeVaultForLunge(player,-.7,undefined,undefined,diveToken);
const diveStage={data:{vaultComboCommitment:diveToken}};B.attackStarted(player,diveStage,-.7);
B.noteHit(player,victim,{});currentStrike={data:{vaultComboCommitment:{}}};B.noteHit(player,victim,{});
assert.equal(B.debugSnapshot().vault.hit,null,'no stage and foreign stage cannot claim the dive');
B.attackFinished(player,diveStage);B.vaultLanding(player,0);
currentStrike={data:{vaultComboCommitment:diveToken,feyHypedReplay:true}};B.noteHit(player,victim,{feyHypedReplay:true});B.attackFinished(player,currentStrike);B.finishComboVault(player,diveToken);B.tick(.01,area);
assert.equal(fall.length,5);assert.equal(fall.at(-1).actor,victim);delete window.Combat;
// A non-pole, non-Vault attack can spend real terrain elevation.
key='ordinary';assert.equal(B.assign('quickThrow'),true);
const naturalStart=fall.length;
assert.equal(B.takeVaultForLunge(player,-.7,3,0).natural,true);
const naturalStage={};B.attackStarted(player,naturalStage,-.7);
B.noteHit(player,victim,{attacker:player});B.noteHit(player,{health:100,x:0,y:0},{attacker:player});
B.attackFinished(player,naturalStage);B.vaultLanding(player,0);B.tick(.01,area);
assert.equal(fall.length,naturalStart+1);assert.equal(fall.at(-1).actor,victim);assert.equal(fall.at(-1).drop,3);
assert.equal(B.takeVaultForLunge(player,-.7,2,0).natural,true);
const naturalMiss={};B.attackStarted(player,naturalMiss,-.7);B.attackFinished(player,naturalMiss);
B.vaultLanding(player,.5);B.tick(.01,area);B.tick(.01,area);
assert.equal(fall.length,naturalStart+2);assert.equal(fall.at(-1).actor,player);assert.equal(fall.at(-1).drop,1.5);
assert.equal(B.takeVaultForLunge(player,-.7,1,1),null,'flat ground cannot manufacture an impact');
assert.equal(B.takeVaultForLunge(player,.2,3,0),null,'upward attacks are not falls');
const naturalToken=B.beginComboVault(player);
assert.equal(B.takeVaultForLunge(player,-.7,4,0,naturalToken).natural,true);
const naturalFirst={data:{vaultComboCommitment:naturalToken}};
B.attackStarted(player,naturalFirst,-.7);B.attackFinished(player,naturalFirst);B.vaultLanding(player,0);B.tick(.01,area);
assert.equal(fall.length,naturalStart+2,'interior combo miss waits for paid commitment');
const naturalSecond={data:{vaultComboCommitment:naturalToken}};
B.noteHit(player,victim,{});B.attackFinished(player,naturalSecond);
assert.equal(B.takeVaultForLunge(player,-.7,2,0,naturalToken),null,'same combo cannot manufacture a second impact');
B.finishComboVault(player,naturalToken);B.tick(.01,area);
assert.equal(fall.length,naturalStart+3);assert.equal(fall.at(-1).actor,victim);assert.equal(fall.at(-1).drop,4);
// A lower perched victim uses actual feet, and same-level contact cannot create an impact.
assert.equal(B.takeVaultForLunge(player,-.7,5,0).natural,true);
const perched={health:100,areaId:area,feetY:3};
const perchedStage={};B.attackStarted(player,perchedStage,-.7);
B.noteHit(player,{health:100,areaId:area,feetY:5},{attacker:player});
assert.equal(B.debugSnapshot().vault.hitDrop,null,'same-height contact does not invent a fall');
B.noteHit(player,perched,{attacker:player});perched.feetY=0;
B.attackFinished(player,perchedStage);
assert.equal(fall.at(-1).actor,perched);assert.equal(fall.at(-1).drop,2,'capture actual target height once');
assert.equal(B.takeVaultForLunge(player,0,3,0),null,'horizontal follow-up retains paid receipt');
assert.ok(B.activeLungeReceipt(player));
const followToken=B.beginComboVault(player);
assert.equal(B.takeVaultForLunge(player,-.7,3,0,followToken).natural,true,'fresh descent consumes only remaining elevation');
const followStage={data:{vaultComboCommitment:followToken}};
B.attackStarted(player,followStage,-.7);B.noteHit(player,victim,{});B.attackFinished(player,followStage);
B.finishComboVault(player,followToken);B.vaultLanding(player,0);B.tick(.01,area);
assert.equal(fall.at(-1).drop,3);
assert.equal(B.takeVaultForLunge(player,-.7,2,0,followToken),null,'completed token is single-use even after landing');
// Unrelated token cannot steal an independently committed descent.
const unrelated=B.beginComboVault(player);
assert.equal(B.takeVaultForLunge(player,-.7,2,0).natural,true);
const independent={};B.attackStarted(player,independent,-.7);
B.finishComboVault(player,unrelated);assert.ok(B.activeLungeReceipt(player));
B.attackFinished(player,independent);B.vaultLanding(player,1);B.tick(.01,area);
assert.equal(fall.at(-1).actor,player);assert.equal(fall.at(-1).drop,1);
// Landing cannot be overwritten by a later stage in an already-landed combo.
const landedToken=B.beginComboVault(player);
B.takeVaultForLunge(player,-.7,4,0,landedToken);
const landedStage={data:{vaultComboCommitment:landedToken}};
B.attackStarted(player,landedStage,-.7);B.attackFinished(player,landedStage);
assert.equal(B.vaultLanding(player,1),true);assert.equal(B.vaultLanding(player,0),false);
B.finishComboVault(player,landedToken);B.tick(.01,area);
assert.equal(fall.at(-1).drop,3);
// A sideways Vault movement has not consumed the descent; its follow-up may spend the remaining height.
key='pole';B.assign('vault');assert.ok(B.activateSelected());player._freeJump.feetY=3;
const sidewaysToken=B.beginComboVault(player);
assert.equal(B.takeVaultForLunge(player,0,undefined,undefined,sidewaysToken).downward,false);
const sidewaysStage={data:{vaultComboCommitment:sidewaysToken}};
B.attackStarted(player,sidewaysStage,0);B.attackFinished(player,sidewaysStage);
assert.equal(B.takeVaultForLunge(player,-.7,2,0,sidewaysToken).natural,true);
const downStage={data:{vaultComboCommitment:sidewaysToken}};B.attackStarted(player,downStage,-.7);
B.noteHit(player,victim,{});B.attackFinished(player,downStage);B.finishComboVault(player,sidewaysToken);
B.vaultLanding(player,0);B.tick(.01,area);assert.equal(fall.at(-1).drop,2);
// An unlunged Vault swing is not a separate exclusive damage mechanic.
key='pole';B.assign('vault');assert.ok(B.activateSelected());player._freeJump.feetY=3;
const stationary={};B.attackStarted(player,stationary,-.8);
B.noteHit(player,victim,{});B.attackFinished(player,stationary);
const beforeStationary=fall.length;assert.equal(B.vaultLanding(player,0),false);player._freeJump=null;B.tick(.01,area);
assert.equal(fall.length,beforeStationary);
assert.equal(B.assign('beastTrap'),true);key='ordinary';
const trapAudio=[],trapAudioTimers=[]; // Capture semantic sound order, exact pitch, position and deferred arming.
window.AudioSystem={
  playObjectSfxKeyAt:(...args)=>trapAudio.push(['impact',...args]),
  playObjectSfxKeyIndependentPitch:(...args)=>trapAudio.push(['mechanism',...args]),
};
window.setTimeout=(callback,delay)=>{assert.equal(delay,90);trapAudioTimers.push(callback);};
assert.equal(B.activateSelected(),true);
player.x=64;assert.equal(B.activateSelected(),true);
player.x=128;assert.equal(B.activateSelected(),true);
assert.equal(B.trapChargeStatus().charges,0);assert.equal(B.trapChargeStatus().active,3);
assert.equal(B.activateSelected(),false,'fourth deployment needs a replenished charge');
assert.equal(trapAudio.length,3,'only accepted placements play the thud immediately');
assert.equal(trapAudio[0][1],'witchBombGroundHit');
assert.equal(trapAudio[0][2],.65);assert.equal(trapAudio[0][3],0);
assert.equal(trapAudio[0][4],area);assert.equal(trapAudio[0][5],0);
assert.equal(trapAudio[0][6].pitch,Math.pow(2,-9/12));
assert.equal(trapAudioTimers.length,3);
trapAudioTimers.splice(0).forEach(callback=>callback());
assert.equal(trapAudio.length,6);
assert.equal(trapAudio[3][1],'beastTrapMechanism');
assert.equal(trapAudio[3][2],Math.pow(2,-4/12));
assert.equal(trapAudio[3][4].x,41.6);assert.equal(trapAudio[3][4].worldY,0);
assert.equal(trapAudio[3][4].areaId,area);
player.x=0;
const trapped={x:41.6,y:40,health:100,areaId:area,id:'trapped'};
assert.equal(B.trapOwnsMovement({...trapped,isCompanion:true},area),false);
assert.equal(B.trapOwnsMovement({...trapped,_festivalDuel:true},area),false,'standing contact honors duel exclusion');
assert.equal(B.trapOwnsMovement({...trapped,combatTutorialTarget:true},area),false,'standing contact honors tutorial exclusion');
assert.equal(B.trapOwnsMovement({...trapped,y:44},area),false,'outside the enlarged 0.68-tile radius');
assert.equal(B.trapOwnsMovement(trapped,area),true);
assert.equal(trapped.x,41.6);assert.equal(trapped.y,0,'capture pulls to the exact center');
assert.equal(stopped,1);assert.equal(B.trapOwnsMovement(trapped,area),true);assert.equal(stopped,1);
assert.equal(trapAudio.length,7,'held actor cannot replay the snap');
assert.equal(trapAudio.at(-1)[1],'beastTrapMechanism');
assert.equal(trapAudio.at(-1)[2],Math.pow(2,5/12));
assert.equal(trapped._battleTrapHeld,true,'trap retains area ownership while captured');
assert.equal(B.preventKnockback(trapped,320,.2,0,0,true),true);
assert.equal(impacts.length,1);assert.equal(impacts[0][1].bladedHazard,true);assert.equal(impacts[0][2],1);
const second={...trapped,x:105.6,id:'second'};
assert.equal(B.trapOwnsMovement(second,area),true,'separate trap holds a different enemy');
assert.equal(B.trapChargeStatus().active,3);
B.tick(1.9,area);assert.equal(B.trapOwnsMovement(trapped,area),true);
B.tick(.11,area);assert.equal(B.trapOwnsMovement(trapped,area),false);assert.equal(trapped._battleTrapHeld,false,'expiry clears movement ownership');
assert.equal(B.preventKnockback(trapped,320,.2,0,0,true),false);
assert.equal(B.trapChargeStatus().active,1);
B.tick(5.99,area);assert.equal(B.trapChargeStatus().charges,1);
player.x=0;assert.equal(B.activateSelected(),true);
assert.equal(B.trapChargeStatus().charges,0);
assert.equal(B.trapChargeStatus().rechargeSeconds,8);
B.tick(8,area);assert.equal(B.activateSelected(),true); // Third live trap.
assert.equal(B.trapChargeStatus().active,3);
B.tick(8,area);assert.equal(B.trapChargeStatus().active,2,'original armed trap expires normally');
B.tick(8,area);assert.equal(B.trapChargeStatus().charges,2);
B.tick(8,area);assert.equal(B.trapChargeStatus().charges,3);
assert.equal(B.trapChargeStatus().active,0);
for(let i=0;i<3;i++){player.x=i*64;assert.equal(B.activateSelected(),true);}
B.tick(8,area);player.x=192;
canPlace=false;assert.equal(B.activateSelected(),false);
assert.equal(B.trapChargeStatus().active,3);assert.equal(B.trapChargeStatus().charges,1);
assert.equal(B.debugSnapshot().traps[0].x,41.6,'rejected placement cannot evict or spend');
canPlace=true;assert.equal(B.activateSelected(),true);
assert.equal(B.trapChargeStatus().active,3);
assert.equal(B.debugSnapshot().traps[0].x,105.6,'fourth placement evicts the oldest only');
assert.equal(B.trapChargeStatus().charges,0);
B.tick(4,area);area='other';B.tick(4,area);
assert.equal(B.trapChargeStatus().active,0,'area switch clears deployables');
assert.equal(B.trapChargeStatus().charges,1,'area switch cannot refill charges');
B.tick(16,area);assert.equal(B.trapChargeStatus().charges,3,'large dt refills sequential charges');
area='farm';player.x=0;
// All swept contacts use the same enlarged circular trigger.
player.x=64;assert.equal(B.activateSelected(),true);player.x=128;assert.equal(B.activateSelected(),true);
const rusher={x:0,y:32,health:100,areaId:area,id:'rusher',_banditLunging:true};
assert.equal(B.trapOwnsMovement(rusher,area),false);
const rush=B.interceptLunge(rusher,256,32,320,256);
assert.equal(trapAudio.at(-2)[2],Math.pow(2,-4/12),'capture before timer flushes pending arm first');
assert.equal(trapAudio.at(-1)[2],Math.pow(2,5/12),'swept capture plays the same snap');
const cueCount=trapAudio.length;
assert.equal(B.interceptLunge(rusher,256,32,320,192),null);
assert.equal(trapAudio.length,cueCount,'repeat swept contact cannot replay the snap');
const chord=Math.sqrt((.68*64)**2-32**2);
assert.ok(Math.abs(rush.fraction-(105.6-chord)/256)<1e-9);assert.equal(rusher.x,105.6);assert.equal(rusher.y,0);
assert.ok(Math.abs(rush.deficitPx-(320-105.6+chord))<1e-9);
assert.ok(Math.abs(impacts.at(-1)[2]-rush.deficitPx/64)<1e-9);assert.equal(impacts.at(-1)[1].footingHazard,undefined);
assert.equal(B.interceptLunge(rusher,256,32,320,192),null,'held actor cannot trigger a second trap');
const missRush={x:0,y:80,health:100,areaId:area};
assert.equal(B.interceptLunge(missRush,256,80,320,256),null);
const reverseRush={x:256,y:32,health:100,areaId:area};
assert.ok(Math.abs(B.interceptLunge(reverseRush,0,32,320,256).fraction-(256-169.6-chord)/256)<1e-9);
assert.equal(reverseRush.x,169.6);assert.equal(reverseRush.y,0);
B.tick(24,area);player.x=0;
const retiredCueCount=trapAudio.length;
trapAudioTimers.splice(0).forEach(callback=>callback());
assert.equal(trapAudio.length,retiredCueCount,'disposed traps cannot emit delayed arming sounds');
// The optional audio backend must never take ownership of a committed trap or its captured actor.
window.AudioSystem.playObjectSfxKeyAt=()=>{throw new Error('impact audio unavailable');};
window.AudioSystem.playObjectSfxKeyIndependentPitch=()=>{throw new Error('mechanism audio unavailable');};
assert.equal(B.activateSelected(),true,'placement survives a synchronous audio failure');
assert.equal(B.trapChargeStatus().charges,2);
assert.equal(B.debugSnapshot().lastTrapAudioError.cue,'placement-impact');
const silentTrapVictim={x:41.6,y:0,health:100,areaId:area,id:'silent-trap-victim'};
const stoppedBeforeAudioFailure=stopped;
assert.equal(B.trapOwnsMovement(silentTrapVictim,area),true);
assert.equal(stopped,stoppedBeforeAudioFailure+1,'capture still stops movement when audio fails');
assert.equal(B.debugSnapshot().lastTrapAudioError.cue,'mechanism:5');
B.tick(24,area);trapAudioTimers.splice(0).forEach(callback=>callback());
delete window.AudioSystem;delete window.setTimeout;
console.log('battle tactic slot, modular traits, vault impact transfer and trap collision tests passed');

 // Exercise the real trap and enemy dodge modules together: no synthetic dodge flag.
 {
   const actor={x:0,y:0,angle:0,health:100},owner={battleTactic:'beastTrap'};
   let clearRoll=true,stopPosition=null;
   const w={TechniqueScrolls:{isBattleTacticUnlocked:()=>true},BanditCombat:{init(){},makeEntity(){},updateCombatAI(){}},
     ResourceSystem:{spendStamina(c,n){c.stamina-=n;}}};
   vm.runInNewContext(fs.readFileSync('docs/js/combat/battle-tactics.js','utf8'),{window:w});
   vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-enemy-dodge.js','utf8'),{window:w,performance:{now:()=>1000}});
   w.BanditCombat.init({TILE:64,sweptMove:(x,y,tx,ty)=>clearRoll?{x:tx,y:ty}:{x,y},canOccupyAt:()=>true});
   const trap=w.BattleTactics,dodge=w.EnemyDodge;
   trap.init({TILE:64,getPlayer:()=>actor,getCurrentArea:()=> 'farm',getGearInventory:()=>owner,currentWeaponKey:()=> 'pole',canActivate:()=>true,canPlaceTrap:()=>true,getGroundY:()=>0,
     tryTrapDodge:(...args)=>dodge.tryTrapDodge(...args),stopTrappedActor:c=>{stopPosition={x:c.x,y:c.y};}});
   assert(trap.activateSelected());
   const enemy={id:'walker',x:-5,y:0,health:100,stamina:100,areaId:'farm',def:{},state:'chase'};
   assert.equal(trap.interceptWalk(enemy,5,0),'dodged');
   assert.equal(enemy._enemyDodge.source,'beast-trap');
   assert.equal(enemy.stamina,82,'native dodge stamina cost');
   assert.equal(trap.trapOwnsMovement(enemy,'farm'),false);
   dodge.update(enemy,.12,actor,false);
   assert.equal(trap.trapOwnsMovement(enemy,'farm'),false,'inside trap while rolling does not trigger');
   dodge.update(enemy,.1,actor,false);
   assert.equal(enemy._enemyDodge,null);
   assert(enemy.x>41.6+.68*64,'native roll cleared the far edge');
   assert.equal(trap.trapOwnsMovement(enemy,'farm'),false);
   assert.equal(trap.debugSnapshot().trap.target,null,'a dodge leaves the trap armed');
   const chargingMoot={id:'moot',x:-5,y:0,health:100,stamina:100,areaId:'farm',_animalAttack:{id:'mootCharge'}}; // A renamed committed charge must retain forced-motion interception.
   assert.equal(trap.trapOwnsMovement({...chargingMoot,x:5},'farm'),false,'committed Moot Charge is not standing contact');
   assert.equal(trap.interceptWalk(chargingMoot,5,0),null,'committed Moot Charge never attempts walking dodge');
   assert.equal(chargingMoot.stamina,100);
   const shunted={id:'shunted',x:-5,y:0,health:100,stamina:100,areaId:'farm',knockbackT:.1};
   assert.equal(trap.interceptWalk(shunted,5,0),null,'forced movement never attempts walking dodge');
   assert.equal(trap.interceptKnockback(shunted,120,0),true,'swept knockback cannot tunnel across the disk');
   assert.ok(Math.abs(stopPosition.x-(41.6-.68*64))<1e-9,'impact measured at entry before the pull');
   assert.equal(shunted.x,41.6);
   assert.equal(shunted.y,0);
   trap.tick(2,'farm');assert.equal(shunted._battleTrapHeld,false);
   actor.x=128;assert(trap.activateSelected());
   clearRoll=false;
   const blocked={id:'blocked',x:120,y:0,health:100,stamina:100,areaId:'farm',def:{}};
   assert.equal(trap.interceptWalk(blocked,135,0),'caught','blocked roll falls back to trap capture');
   assert.equal(blocked.x,169.6);
   assert.equal(blocked.stamina,100,'rejected dodge does not spend stamina');
   trap.tick(2,'farm');
   actor.x=256;assert(trap.activateSelected());
   clearRoll=true;
   const exhausted={id:'exhausted',x:248,y:0,health:100,stamina:0,areaId:'farm',def:{}};
   assert.equal(trap.interceptWalk(exhausted,263,0),'caught','insufficient stamina cannot evade');
   assert.equal(exhausted.x,297.6);
   assert.equal(trap.debugSnapshot().trapHoldSeconds,2);
   assert.equal(trap.debugSnapshot().trapRadiusTiles,.68);
   console.log('Beast Trap swept movement, real directed dodge, rejected roll and forced movement passed');
 }


// The actual tactic module drives the same static arch nodes used by game.js.
{
  let mode='weapon', label='Battle tactic or ranged flask', level='', writes=0, domReads=0;
  let owner={battleTactic:'beastTrap'},holsterDodges=0,holsterThrows=0; // Observe the real dispatch and shared HUD.
  const icon={textContent:'⚔️'},fraction={textContent:'',hidden:true},fill={hidden:true,style:{setProperty(_k,v){level=v;writes++;}}};
  const nodes={'.combat-tactic-icon':icon,'.combat-tactic-fraction':fraction,'.combat-tactic-level':fill};
  const button={isConnected:true,querySelector:key=>nodes[key],getAttribute:()=>{domReads++;return label;},setAttribute:(_k,v)=>{label=v;}};
  const hudWindow={TechniqueScrolls:{isBattleTacticUnlocked:()=>true}};
  vm.runInNewContext(fs.readFileSync('docs/js/combat/battle-tactics.js','utf8'),{window:hudWindow,document:{getElementById:()=>button}});
  const hud=hudWindow.BattleTactics;
  hud.init({TILE:64,getPlayer:()=>player,getCurrentArea:()=>area,currentWeaponKey:()=>key,getWeaponDefinition:()=>({}),getGearInventory:()=>owner,canActivate:()=>true,getGroundY:()=>0,canPlaceTrap:()=>true,getCombatInputMode:()=>mode,getRangedFlaskIcon:()=>'🍶',dodgeForFlaskTactic:()=>{holsterDodges++;return true;}});
  hud.tick(0,area);
  assert.equal(icon.textContent,'🪤');assert.equal(fraction.textContent,'3/3');assert.equal(fill.hidden,true);
  assert.equal(hud.activateSelected(),true);assert.equal(fraction.textContent,'2/3');assert.equal(fill.hidden,false);
  hud.tick(4,area);assert.equal(level,'50%');const before=writes,beforeReads=domReads;for(let i=0;i<120;i++)hud.tick(0,area);assert.equal(writes,before);assert.equal(domReads,beforeReads,'unchanged HUD frames never read DOM');
  mode='ranged';hud.tick(0,area);assert.equal(icon.textContent,'🍶');assert.equal(fraction.hidden,true);assert.equal(fill.hidden,true);
  hudWindow.AlchemyFlasks={chargeStatus:()=>({charges:4,maxCharges:6,rechargeProgress:.25})};
  hud.tick(0,area);assert.equal(fraction.textContent,'4/6');assert.equal(fraction.hidden,false);assert.equal(fill.hidden,false);assert.equal(level,'25%');
  hudWindow.AlchemyFlasks.chargeStatus=()=>({charges:6,maxCharges:6,rechargeProgress:1});
  hud.tick(0,area);assert.equal(fraction.textContent,'6/6');assert.equal(fill.hidden,true);
  mode='weapon';hud.tick(4,area);assert.equal(fraction.textContent,'3/3');assert.equal(fill.hidden,true);
  assert.equal(hud.activateSelected(),true);owner={battleTactic:'beastTrap'};hud.tick(0,area);
  assert.equal(hud.trapChargeStatus().charges,3);assert.equal(hud.trapChargeStatus().active,0);
  owner.battleTactic='flaskHolster';hud.tick(0,area);assert.equal(icon.textContent,'🧪');assert.equal(fraction.textContent,'6/6');
  hudWindow.AlchemyFlasks.chargeStatus=()=>({charges:3,maxCharges:6,rechargeProgress:.5});
  hud.tick(0,area);assert.equal(fraction.textContent,'3/6');assert.equal(level,'50%');
  hudWindow.AlchemyFlasks.throwRandomLoadoutFlaskAtFeet=callback=>{holsterThrows++;assert.equal(callback(),true);hudWindow.AlchemyFlasks.chargeStatus=()=>({charges:1,maxCharges:6,rechargeProgress:.5});return true;};
  assert.equal(hud.activateSelected(),true,'equipped Holster reaches the shared flask runtime');
  assert.equal(holsterThrows,1);assert.equal(holsterDodges,1);assert.equal(fraction.textContent,'1/6');
  assert.equal(hud.debugSnapshot().lastEvent.kind,'flask-holster');
  owner.battleTactic='vault';hud.tick(0,area);assert.equal(icon.textContent,'⬆️');assert.equal(fraction.hidden,true);
}


const captive={id:'captive',x:64,y:0,areaId:area,health:100,isBandit:true,enemyClass:'bandit',banditRank:'grunt'};
const released=[],lunges=[],flights=[],landings=[];let head={x:1.2,y:.8,z:.2},obstacle=null,dev=false,strike=null,cancelThrow=null,hookAim=null; // Committed capture bearing.
B.init({TILE:64,getPlayer:()=>player,getCurrentArea:()=>area,currentWeaponKey:()=>key,getWeaponDefinition:k=>defs[k],getGearInventory:()=>gear,canActivate:()=>true,isDevMode:()=>dev,hookEquipmentActive:()=>true,creatureSize:c=>c.size,startHookLunge:(d,t)=>{lunges.push([d,t]);player.lunging=true;player.lungeDirX=1;player.lungeDirY=0;return true;},findHookTarget:(_reach,eligible,aim)=>{hookAim=aim;return eligible(captive)?captive:null;},captureHookTarget:()=>true,releaseHookTarget:(...args)=>released.push(args),getHookHead:()=>head,safeHookGround:()=>true,presentHookTarget:()=>true,getGroundY:()=>0,
  startHookThrowAction:(_key,onStrike,onCancel)=>{strike=onStrike;cancelThrow=onCancel;return {cancel:onCancel};},
  beginHookFlight:s=>{flights.push(s);return true;},presentHookFlight:()=>true,sweepHookFlight:()=>obstacle,finishHookFlight:(...args)=>landings.push(args)});
assert.equal(B.weakHookTarget(captive),true);
for(const banditRank of ['lieutenant','captain'])assert.equal(B.weakHookTarget({...captive,banditRank}),false);
assert.equal(B.weakHookTarget({...captive,isMineGhoul:true}),true);
for(const exclusion of [{isGhoulShadowknight:true},{mineWyrmWitchType:'witch'},{isHarlyaoLich:true},{isDenMother:true},{veteran:true}])assert.equal(B.weakHookTarget({...captive,...exclusion}),false);
for(const size of ['small','medium','large'])assert.equal(B.weakHookTarget({health:100,creatureKey:'wolf',size}),size!=='large');
key='axe';gear.battleTactic='hook';
assert.equal(B.selected(),null,'legacy Hook slot cannot activate before learning');
assert.equal(B.assign('hook'),false);
assert.equal(B.activateSelected(),false);
assert.equal(lunges.length,0);assert.equal(B.hasHook(),false);
dev=true;assert.equal(B.assign('hook'),false,'developer mode does not bypass the permanent unlock');
dev=false;learned.add('hook');assert.equal(B.assign('hook'),true,'learned Hook can be equipped normally');
assert.equal(B.activateSelected(),true);assert.equal(lunges.length,1);assert.equal(B.ownsAttackWindup(),true);player.lungeDirX=0;player.lungeDirY=1;player.lunging=false;B.tick(.24,area);
assert.equal(hookAim.x,1);assert.equal(hookAim.z,0,'capture retains committed bearing when camera changes');assert.equal(B.ownsAttackWindup(),false);
assert.equal(B.hookOwnsAttacks(),true);assert.equal(B.hookOwnsMovement(captive),true);
assert.equal(B.activateSelected(),false,'Q cannot drop captive');
assert.equal(B.startHookThrow(),true);assert.equal(B.startHookThrow(),false);
assert.equal(lunges.length,1,'throw adds no lunge');assert.equal(flights.length,0);
cancelThrow();assert.equal(B.startHookThrow(),true,'cancelled windup can be retried');
strike({distance:256,aim:{x:1,y:0,z:0},radius:.2,afflictionMultiplier:1.5});assert.equal(flights.length,0,'strike waits for actual visual head transform');
head={x:1.5,y:.9,z:.2};B.hookVisualTick();assert.equal(flights.length,1);assert.equal(flights[0].start.x,1.5);
assert.equal(B.hookOwnsAttacks(),false);assert.equal(B.hookOwnsMovement(captive),true);assert.equal(B.activateSelected(),false,'one in-flight victim');
B.tick(.1,area);assert.ok(flights[0].traveled>0);assert.equal(landings.length,0);
const other={id:'other',health:100};obstacle={t:.5,actor:other,descriptor:{kind:'body'}};
B.tick(.1,area);assert.equal(landings.length,1);assert.equal(landings[0][1],'collision');assert.equal(landings[0][2].actor,other);
assert.ok(landings[0][0].distance-landings[0][0].traveled>0);
assert.equal(B.hookOwnsMovement(captive),false);assert.equal(B.hasHook(),false);B.tick(1,area);assert.equal(landings.length,1,'collision resolves once');
obstacle=null;assert.equal(B.activateSelected(),true);player.lunging=false;B.tick(.24,area);assert.equal(B.startHookThrow(),true);
strike({distance:128,aim:{x:1,y:0,z:0},radius:.2});B.hookVisualTick();B.tick(1,area);
assert.equal(landings.length,2);assert.equal(landings[1][1],'landed');assert.ok(Math.abs(landings[1][0].traveled-128)<1e-6);
assert.equal(B.hasHook(),false);
console.log('Hook learned capture, exclusive throw, strike-head release, deficit collision and unobstructed flight tests passed');

const quickThrows=[];let accepted=false,visualRefresh=0,throwReady=true;
B.init({TILE:64,getPlayer:()=>player,getCurrentArea:()=>area,currentWeaponKey:()=>key,getWeaponDefinition:k=>defs[k],getGearInventory:()=>gear,canActivate:()=>throwReady,launchQuickThrow:k=>{quickThrows.push(k);assert.equal(B.quickThrowGesture().to,'strike');assert.equal(B.quickThrowGesture().t,1);return accepted;},refreshQuickThrowVisual:()=>{visualRefresh++;}});
key='dagger';assert.equal(B.assign('quickThrow'),true);
assert.equal(B.activateSelected(),true);assert.equal(B.ownsAttackWindup(),true);assert.equal(B.activateSelected(),false,'no duplicate windups');
assert.equal(B.meleeDamageMultiplier(player),1);assert.equal(B.quickThrowOffhandMissing(),false);
B.tick(.11,area);assert.equal(B.quickThrowGesture().from,'neutral');assert.equal(B.quickThrowGesture().t,.5);assert.equal(quickThrows.length,0);
B.tick(.21,area);assert.equal(quickThrows.length,1);assert.equal(B.meleeDamageMultiplier(player),1,'failed launch does not penalize melee');
assert.equal(B.quickThrowOffhandMissing(),false);
accepted=true;assert.equal(B.activateSelected(),true);B.tick(.22,area);
assert.equal(B.quickThrowGesture().from,'windup');assert.equal(B.quickThrowGesture().to,'strike');assert.equal(B.quickThrowOffhandMissing(),false);
B.tick(.10,area);
assert.equal(B.quickThrowOffhandMissing(),true);assert.equal(B.ownsAttackWindup(),false);assert.equal(B.meleeDamageMultiplier(player),.5);
assert.equal(B.quickThrowGesture().from,'strike');
assert.equal(B.meleeDamageMultiplier({}),1);assert.equal(B.activateSelected(),false,'cannot throw a missing offhand');
B.tick(.2,area);assert.equal(B.quickThrowGesture(),null,'no pose work during ordinary recovery');
key='ordinary';assert.equal(B.quickThrowOffhandMissing(),false);
assert.equal(B.meleeDamageMultiplier(player),.5,'equipment switch cannot clear the penalty');
area='town';B.tick(9.7,area);assert.equal(B.meleeDamageMultiplier(player),.5);
key='dagger';B.tick(.1,area);assert.equal(B.meleeDamageMultiplier(player),1);
assert.equal(B.quickThrowOffhandMissing(),false);assert.equal(visualRefresh,3);
assert.equal(B.activateSelected(),true);throwReady=false;B.tick(.11,area);throwReady=true;
assert.equal(quickThrows.length,2,'interrupted windup cannot launch');
assert.equal(B.meleeDamageMultiplier(player),1);
assert.equal(B.activateSelected(),true);B.tick(.32,area);B.tick(9.8,area);
assert.equal(B.quickThrowGesture().to,'windup','retrieval begins by reaching back');
B.tick(.1,area);assert.equal(B.quickThrowGesture().to,'neutral','retrieval returns to neutral before replacement');
throwReady=false;assert.equal(B.quickThrowGesture(),null,'recovery gesture never overrides another action');throwReady=true;
player.health=0;B.tick(.1,area);
assert.equal(B.quickThrowOffhandMissing(),false);assert.equal(B.meleeDamageMultiplier(player),1);
player.health=100;
const rangedSource=fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
const powerStart=rangedSource.indexOf('  function impactPower('),powerEnd=rangedSource.indexOf('  function actorDebugHitbox(',powerStart);
assert(powerStart>=0&&powerEnd>powerStart);
const impactPower=new Function('headshotForImpact','let lastHeadshot=null; const HEADSHOT_MULTIPLIER=2;\n'+rangedSource.slice(powerStart,powerEnd)+'\nreturn impactPower;')(()=>false);
assert.equal(impactPower({itemKey:'dagger',forceHeadshot:true},null,null,null,0).multiplier,2);
assert.equal(impactPower({itemKey:'dagger'},null,null,null,0).multiplier,1);
assert.equal(impactPower({itemKey:'torch',forceHeadshot:true},null,null,null,0).multiplier,1);
console.log('Quick-throw eligibility, failed launch, bounded recovery, swap persistence and native headshot power tests passed');

// Execute the real launch routine with native-projectile spies; classification alone is not sufficient.
class ShotVec {
  constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}
  clone(){return new ShotVec(this.x,this.y,this.z);}
  sub(v){this.x-=v.x;this.y-=v.y;this.z-=v.z;return this;}
  distanceToSquared(v){return (this.x-v.x)**2+(this.y-v.y)**2+(this.z-v.z)**2;}
  distanceTo(v){return Math.sqrt(this.distanceToSquared(v));}
  normalize(){const len=Math.hypot(this.x,this.y,this.z)||1;this.x/=len;this.y/=len;this.z/=len;return this;}
}
const sourceStart=rangedSource.indexOf('  function launchQuickThrow(');
const sourceStop=rangedSource.indexOf('  function headshotForImpact(',sourceStart);
assert(sourceStart>=0&&sourceStop>sourceStart);
const archer={x:0,y:0,health:100}, makeTarget=(x,z,blocked=false)=>({x:x*64,y:z*64,health:100,areaId:'farm',center:new ShotVec(x,1,z),blocked});
const hidden=makeTarget(2,0,true), aligned=makeTarget(3,.2), side=makeTarget(1,2), distant=makeTarget(100,0);
let samples=0,charges=0,spawnOK=true;const launches=[];
const shotDeps={TILE:64,player:archer,getCurrentArea:()=> 'farm',getPlayerAimAngle:()=>0,hostileObjects:[hidden,side,distant,aligned]};
const offhand={geometry:{parameters:{width:.5,height:.6}},material:{map:'heldTexture'},getWorldPosition:v=>Object.assign(v,{x:0,y:1,z:0})};
const shotAPI=new Function('window','THREE','deps','defFor','headshotZone','actorHitbox','hasLineOfSight','playerAmmoPayload','spawnVolley','consumeSpecialAmmo','playRangedActionSfx',
  'let playerAction=null,lastEvent=null;const AIM_EPSILON=1e-6;\n'+rangedSource.slice(sourceStart,sourceStop)+'\nreturn launchQuickThrow;')(
  {},{Vector3:ShotVec,MathUtils:{clamp:(x,a,b)=>Math.max(a,Math.min(b,x))}},shotDeps,k=>k==='dagger'?{rangedType:'thrown',rangeTiles:6}:null,
  target=>{samples++;return {center:target.center};},()=>null,(_owner,target)=>!target.blocked,()=>({ammoId:'basic'}),
  (...args)=>{launches.push(args);return spawnOK?[{}]:[];},()=>{charges++;},()=>{});
assert.equal(shotAPI('dagger',offhand,hidden),true,'blocked lock falls back to visible candidate');
assert.equal(launches.length,1);assert.equal(launches[0][0],'dagger');
assert.equal(launches[0][4],'player');assert.equal(launches[0][5],archer);
assert.equal(launches[0][8].forceHeadshot,true);assert.equal(launches[0][8].textureSource,'heldTexture');
assert.ok(Math.abs(launches[0][3]-Math.atan2(.2,3))<1e-6,'automatic shot favors aimed-at visible enemy');
assert.equal(charges,1);assert.equal(samples,4,'distant target does not sample skinned head');
assert.equal(shotAPI('dagger',offhand,side),true,'valid explicit lock overrides aim ranking');
assert.ok(Math.abs(launches[1][3]-Math.atan2(2,1))<1e-6);
spawnOK=false;assert.equal(shotAPI('dagger',offhand,side),false);assert.equal(charges,2,'failed spawn cannot debit ammo');
shotDeps.hostileObjects=[hidden,distant];assert.equal(shotAPI('dagger',offhand,null),false);
assert.equal(launches.length,3,'no target means no projectile');
assert.equal(shotAPI('ordinary',offhand,aligned),false);
console.log('Quick-throw native projectile launch, cover fallback, target ranking, ammo and range tests passed');

const trapAsset=JSON.parse(fs.readFileSync('docs/config/furniture-authored/beastTrap.json','utf8'));
assert.equal(trapAsset.key,'beastTrap');assert.equal(trapAsset.puzzle.blocksMovement,false);
assert.ok(trapAsset.parts.every(p=>p.materialTexture==='carved_smooth.png'&&p.materialFillEnabled&&p.materialFillColor==='#CD7F32'&&p.color==='#CD7F32'));
assert.equal(trapAsset.parts.find(p=>p.id==='base').transform.sx,.54);
assert.ok(trapAsset.parts.every(p=>p.materialTextureColorSpace==='srgb'),'bronze shade-fill canvas is interpreted as sRGB');
for(const state of ['off','on'])assert.deepEqual(trapAsset.puzzle.motion[state].scale,{x:.5,y:1,z:.5},'root scale preserves the full jaw animation height');
assert.equal(trapAsset.puzzle.motion.parts.left_jaw.off.x,-.2325);
assert.equal(trapAsset.puzzle.motion.parts.left_jaw.on.rz,-78);
assert.ok(Object.values(trapAsset.puzzle.motion.parts).some(p=>p.off.rz!==p.on.rz));
assert.equal(B.UNLOCK_ITEMS.hook.source,'Gullet Fish');
const gameSource=fs.readFileSync('docs/game.js','utf8'); // Inspect the live Hook animation adapter rather than the dependency stub above.

 // Run the live game sweep adapter: a trap before a ledge must prevent the ledge transition.
 {
   const source=gameSource.slice(gameSource.indexOf('function stopKnockbackAtTrap('),gameSource.indexOf('function beginKnockbackLedgeFall('));
   let contacts=0,ledges=0,armed=true,fire=false,blocked=true;
   const w={BattleTactics:{hasTrap:()=>armed,interceptKnockback(c,x,y){contacts++;if(x<40)return false;c.x=42;c.y=0;return true;}},
     BurningEntityHazards:{resolveSweptImpact(_c,_x,_y,_r,_t,_world,sweep){return fire?{...sweep,x:20,knockbackDescriptorOverride:{fireHazard:true}}:sweep;}}};
   const fn=vm.runInNewContext(source+'\n sweepKnockbackMotion;',{
     window:w,TILE:64,currentArea:'farm',player:{},hostileObjects:[],companionObjects:[],animalObjects:[],corpseObjects:[],
     sweptMove:()=>({x:80,y:0,blockedX:blocked}),tryStartKnockbackLedgeTransit:()=>{ledges++;return false;}
   });
   const c={x:0,y:0,health:100};
   assert.equal(fn(c,100,0,20,500,0,()=>true,true).trapCaptured,true);
   assert.equal(c.x,42);assert.equal(contacts,1);assert.equal(ledges,0,'earlier trap beats later cliff');
   c.x=0;fire=true;
   assert.equal(fn(c,100,0,20,500,0,()=>true,true).knockbackDescriptorOverride.fireHazard,true);
   assert.equal(c.x,0);assert.equal(ledges,0,'earlier fire collision beats trap');
   fire=false;blocked=false;armed=false;const before=contacts;
   assert.equal(fn(c,100,0,20,500,0,()=>true,true).x,80);
   assert.equal(contacts,before,'inactive trap never probes a collision');
   armed=true;assert.equal(fn(c,100,0,20,500,0,()=>true,false).x,80);
   assert.equal(contacts,before,'ordinary player/companion sweep does not opt in');
 }

const hookAdapter=gameSource.slice(gameSource.indexOf('function startHookThrowAction('),gameSource.indexOf('function beginHookFlight('));
assert.match(hookAdapter,/comboData\?\.swingCombo\?\.\[0\]/);
assert.match(hookAdapter,/comboStepPose\?\.\('swingCombo',step\)/);
assert.doesNotMatch(hookAdapter,/HobunjiRangedWeaponArchetypes/);
assert.match(hookAdapter,/strikeFrac:impactAtS\/duration/);
assert.match(hookAdapter,/windupS:impactAtS,strikeS:0/);
assert.match(hookAdapter,/lungePx:0/);
// Execute the native Hook release adapter; stamina precedes prepare, and Living Gust changes the actual throw budget.
{
  const order=[],actor={health:100},context={damage:10,knockbackPxS:100,modifiers:{damage:1,knockback:1,affliction:1},afflictionBonuses:{bleedingHealth:2}};
  let staged=null,release=null;
  const fakeWindow={Combat:{loadout:{getSlot:()=> 'swingCombo'},comboData:{swingCombo:[{pose:{},windupS:.2,strikeS:.1,returnS:.2}]},playerAttackSpeed:(_base,tempo)=>tempo,beginStagedAction:opts=>{staged=opts;return opts;},deps:{triggerWeaponSwingVisual(){}}},ResourceSystem:{spendStamina(){order.push('pay');}},FeyHypedAttacks:{speedMultiplierForNextAction(){order.push('tempo');return 2;},clearCredit(){order.push('clear');}},CombatAttackEvents:{prepare(){order.push('prepare');return context;}},EnchantmentSystem:{beginLivingGustImpact(ctx){order.push('gust');ctx.modifiers.damage=3;ctx.modifiers.knockback=3;ctx.modifiers.affliction=3;},finishLivingGustImpact(){order.push('finish');}}};
  const start=new Function('window','player','weaponAbility','TILE','KNOCKBACK_DUR_S','currentPlayerMeleeAimDirection',hookAdapter+'\nreturn startHookThrowAction;')(fakeWindow,actor,()=>({damage:10,knockbackPxS:100}),64,.2,()=>({x:1,z:0}));
  start('axe',stats=>{release=stats;return true;},()=>{});
  assert.deepEqual(order,['pay','tempo','clear','prepare']);assert.ok(Math.abs(staged.windupS-.15)<1e-9);
  staged.onStrike();assert.equal(release.distance,64+300*.2+30*64/10);assert.equal(release.afflictionMultiplier,3);assert.deepEqual(order,['pay','tempo','clear','prepare','gust']);assert.equal(release.attackContext,context,'self-knockdown waits for head-transform handoff');
}

// The actual shared furniture texture factory must separate legacy and sRGB
// cache entries and preserve the RGB fill even when the PNG loads asynchronously.
{
  const src=fs.readFileSync('docs/js/procedural-furniture.js','utf8');
  const textureSource=src.slice(src.indexOf('  const _texLoader ='),src.indexOf('  function buildFurnitureGroup('));
  let onLoad,loads=0;const fills=[];
  class Tex {
    constructor(){this.image={raw:true};this.source={};this.center={set(){}};this.repeat={set(){}};this.userData={};}
    clone(){return new Tex();}
  }
  const THREE={TextureLoader:class{load(_url,cb){loads++;onLoad=cb;return new Tex();}},RepeatWrapping:1,SRGBColorSpace:'srgb',Source:class{constructor(data){this.data=data;}}};
  const textureWindow={getShadeFillCanvas:(_image,_key,tint)=>{fills.push(tint.rgb.join(','));return {filled:true};},getPortraitTintingConfig:()=>({})};
  const apply=new Function('THREE','window','DEG',textureSource+'\nreturn applyPartTexture;')(THREE,textureWindow,Math.PI/180);
  const makeMaterial=()=>({color:{set(v){this.value=v;}}});
  const a=makeMaterial(),b=makeMaterial(),legacy=makeMaterial();
  apply(a,trapAsset.parts[0]);apply(b,trapAsset.parts[1]);
  assert.equal(a.map,b.map);assert.equal(loads,1);assert.equal(a.map.colorSpace,'srgb');assert.equal(a.color.value,0xffffff);
  onLoad();assert.equal(fills[0],'205,127,50');assert.equal(a.map.source.data.filled,true);assert.equal(a.map.colorSpace,'srgb');
  const oldPart={...trapAsset.parts[0]};delete oldPart.materialTextureColorSpace;apply(legacy,oldPart);
  assert.notEqual(legacy.map,a.map);assert.equal(legacy.map.colorSpace,undefined);assert.equal(loads,1);
}
console.log('Authored bronze trap, A/B root scale and texture cache tests passed');
{
  const src=fs.readFileSync('docs/js/procedural-furniture.js','utf8');
  const recolorWindow={};
  vm.runInNewContext(fs.readFileSync('docs/js/color-fill.js','utf8'),{window:recolorWindow,console});
  vm.runInNewContext(fs.readFileSync('docs/js/tool-metal-recolor.js','utf8'),{window:recolorWindow,console});
  const width=32,height=32,original=new Uint8ClampedArray(width*height*4);
  for(let i=0;i<original.length;i+=4)original.set([205,127,50,i===0?0:255],i);
  const image={width,height,pixels:original};let rasters=0;
  const document={createElement(){rasters++;const canvas={};let data;
    canvas.getContext=()=>({drawImage(src){data=new Uint8ClampedArray(src.pixels);},getImageData(){return {data};},putImageData(p){canvas.pixels=p.data;}});
    return canvas;}};
  const patinaSource=src.slice(src.indexOf('  const verdigrisCoverage ='),src.indexOf('  function finishPartTexture('));
  const apply=new Function('window','document',patinaSource+'\nreturn applyVerdigrisCanvas;')(recolorWindow,document);
  assert.ok(trapAsset.parts.every(p=>p.materialVerdigrisMastery===3));
  assert.equal(apply(image,0),image);
  const rank3=apply(image,3);
  assert.notEqual(rank3,image);
  assert.equal(apply(image,3),rank3);
  assert.equal(rasters,1,'identical mastery texture must not rerasterize');
  let green=0;
  for(let i=0;i<rank3.pixels.length;i+=4){assert.equal(rank3.pixels[i+3],original[i+3]);if(rank3.pixels[i+1]>rank3.pixels[i]&&rank3.pixels[i+1]>rank3.pixels[i+2])green++;}
  assert.equal(green,Math.round((width*height-1)*.5),'real oxidation mask covers half the opaque bronze pixels');
  assert.notEqual(apply(image,5),rank3);
  assert.equal(rasters,2);
  assert.equal(original[4],205,'original pixels are not altered');
  const editor=fs.readFileSync('docs/tools/furniture-avatar-author/index.html','utf8');
  assert.match(editor,/id="partVerdigrisMastery"/);
  assert.match(editor,/part\.materialVerdigrisMastery=rank/);
  console.log('Real verdigris coverage, alpha preservation, cache reuse and whole-piece authoring checks passed');
}

const collisionWindow={ResourceSystem:{spendFooting:(_actor,amount)=>amount,addAffliction:(_actor,_id,amount)=>amount}};
vm.runInNewContext(fs.readFileSync('docs/js/combat/knockback-collision-impact.js','utf8'),{window:collisionWindow});
const collision=collisionWindow.KnockbackCollisionImpact;
const body={health:100,name:'body'};
const damageHooks={dealHealthDamage:(_actor,amount)=>({applied:amount,lethal:false})};
const ordinary=collision.resolveStrength(body,{kind:'body'},2,64,damageHooks,{mode:'hook-throw'});
assert.equal(ordinary.effects.health,8);assert.equal(ordinary.effects.footing,14);assert.equal(ordinary.effects.bruisedHealth,8);
const modified=collision.resolveStrength(body,{kind:'body'},2,64,damageHooks,{mode:'hook-throw',afflictionMultiplier:1.5,afflictionBonuses:{bruisedHealth:.5,bleedingHealth:2}});
assert.equal(modified.effects.health,8);assert.equal(modified.effects.footing,14);assert.equal(modified.effects.bruisedHealth,18);
assert.equal(modified.effects.bleedingHealth,undefined,'boost does not invent a status absent from the collision profile');
const trapHit=collision.resolveStrength(body,{kind:'metal',bladedHazard:true,label:'Beast Trap'},2,64,damageHooks,{mode:'beast-trap'});
assert.deepEqual(trapHit.effects,collision.resolveStrength(body,{kind:'stone',bladedHazard:true},2,64,damageHooks).effects,'exact ordinary sharp collision profile');
assert.equal(collision.resolveStrength(body,{bladedHazard:true},2,64,damageHooks).effects.footing,undefined,'non-trap blades retain the old profile');
const blade=collision.resolveStrength(body,{bladedHazard:true,kind:'metal'},2,64,damageHooks,{mode:'hook-throw',afflictionBonuses:{bleedingHealth:.5}});
assert.equal(blade.effects.health,20);assert.equal(blade.effects.bleedingHealth,33);
console.log('Hook collision deficit, body profile, and surface-specific affliction bonuses passed');

 // Exercise the real loadout renderer with a minimal DOM, including controller-style button confirmation.
 {
   class Element {
     constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.style={setProperty(){}};this.classList={toggle(){}};this.listeners={};this.attributes={};this.scrollTop=0;}
     append(...nodes){this.children.push(...nodes);}
     appendChild(node){this.append(node);return node;}
     set innerHTML(_){this.children=[];}
     setAttribute(key,value){this.attributes[key]=value;}
     addEventListener(key,fn){this.listeners[key]=fn;}
     click(){if(!this.disabled)this.listeners.click?.();}
     focus(){doc.activeElement=this;}
     contains(node){return this===node||this.children.some(child=>child.contains(node));}
     querySelector(selector){return this.children.find(child=>child.className?.split(' ').includes(selector.slice(1)))||this.children.map(child=>child.querySelector(selector)).find(Boolean)||null;}
     scrollIntoView(){}
   }
   const pane=new Element('div');
   const lookup=(node,id)=>node.id===id?node:node.children.map(child=>lookup(child,id)).find(Boolean);
   const doc={createElement:tag=>new Element(tag),getElementById:id=>id==='combatLoadoutPane'?pane:lookup(pane,id)||null,querySelector:()=>null,addEventListener(){}};
   const unlocked=new Set(['hook']);
   let equipped=null, weapon='axe', glyph='RB', assigned=0;
   const tacticModel={TACTICS:B.TACTICS,UNLOCK_ITEMS:B.UNLOCK_ITEMS,isUnlocked:id=>unlocked.has(id),selected:()=>unlocked.has(equipped)?equipped:null,
     eligibility:(id,key)=>id==='beastTrap'||key==='axe'&&id==='hook',
     assign:id=>{if(id!==null&&!unlocked.has(id))return false;equipped=id;assigned++;return true;}};
   const uiWindow={BattleTactics:tacticModel,ActionPromptUI:{getLastInputDevice:()=> 'controller',actionPromptGlyph:input=>input==='combatInput'?glyph:'RT'},
     Combat:{loadout:{getSlot:id=>{assert.notEqual(id,'battleTactic','character tactic must not use weapon slots');return null;},isMounted:()=>false},
       deps:{currentWeaponKey:()=>weapon,currentWeaponLabel:()=>weapon},abilities:{get:()=>null}},
     LivestockItemGenotypePersistence:{install(){}},CompendiumUI:{install(){}}};
   vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-loadout-ui.js','utf8'),{window:uiWindow,document:doc,console});
   const ui=uiWindow.CombatLoadoutUI, get=id=>doc.getElementById(id);
   ui.render();
   const tileId='combatLoadoutTile_battleTactic';
   assert.equal(get(tileId).style.gridColumn,'1 / -1');
   assert.equal(get(tileId).querySelector('.loadout-glyph').textContent,'RB');
   get(tileId).click();
   const picker=get('combatLoadoutBattleTactic');
   assert.deepEqual(picker.children.map(option=>option.value),['','hook'],'unlearned tactics and sources are not exposed');
   assert.equal(assigned,0);
   get('combatLoadoutBattleTactic-next').click();
   assert.equal(equipped,'hook');assert.equal(assigned,1);
   assert.equal(doc.activeElement.id,'combatLoadoutBattleTactic-next');
   assert.equal(get(tileId).querySelector('.loadout-tile-name').textContent,'Hook');
   weapon='ordinary';glyph='X';ui.render();
   assert.equal(get(tileId).querySelector('.loadout-glyph').textContent,'X');
   assert.match(get(tileId).querySelector('.loadout-slot-combo-note').textContent,/Incompatible/);
   get('combatLoadoutMode_mounted').click();assert.equal(get(tileId),null);assert.equal(ui.getSelectedSlot(),null);
   get('combatLoadoutMode_foot').click();assert.equal(get(tileId).querySelector('.loadout-tile-name').textContent,'Hook');
   get(tileId).click();get('combatLoadoutBattleTactic-prev').click();assert.equal(equipped,null);
   get('loadoutPage_stats').click();assert.equal(get(tileId),null);assert.ok(pane.querySelector('.loadout-stats'));
   get('loadoutPage_abilities').click();assert.ok(get(tileId));
   glyph='';ui.render();assert.equal(get(tileId).querySelector('.loadout-glyph').textContent,'Unbound');
   console.log('Battle tactic tile, discovered-only dropdown, controller focus, remapping, compatibility, mounted context and Stats page tests passed');
 }

// Repeated deployments use at most three actual furniture groups and restore the open A endpoint.
{
  const actor={x:0,y:0,angle:0,health:100};
  let gearRecord={battleTactic:'beastTrap'},builds=0,disposed=0;
  const visible=new Set(),asset={};
  const scene={add(group){visible.add(group);group.parent=this;},remove(group){visible.delete(group);group.parent=null;}};
  const vector=()=>({x:0,y:0,z:0,set(x,y,z){Object.assign(this,{x,y,z});return this;},clone(){return {...this};}});
  const localWindow={TechniqueScrolls:{isBattleTacticUnlocked:()=>true},
    AuthoredFurniture:{peek:()=>asset,buildGroup(){builds++;return {position:vector(),scale:vector(),quaternion:{identity(){},clone(){return {};}},userData:{furniturePuzzle:{motion:{durationSeconds:.12}},meshById:new Map()},traverse(cb){cb({geometry:{dispose(){disposed++;}}});}};}},
    FurniturePuzzleRuntime:{applyMechanism(group,progress){group.progress=progress;}}};
  vm.runInNewContext(fs.readFileSync('docs/js/combat/battle-tactics.js','utf8'),{window:localWindow});
  const tactics=localWindow.BattleTactics;
  tactics.init({TILE:64,getPlayer:()=>actor,getGearInventory:()=>gearRecord,getCurrentArea:()=> 'farm',currentWeaponKey:()=> 'ordinary',getActiveScene:()=>scene,getGroundY:()=>0,canPlaceTrap:()=>true,canActivate:()=>true});
  for(let i=0;i<3;i++){actor.x=i*64;assert(tactics.activateSelected());}
  assert.equal(builds,3);assert.equal(visible.size,3);
  tactics.tick(8,'farm');actor.x=192;assert(tactics.activateSelected());
  assert.equal(builds,3,'fourth placement recycles rather than creates geometry');assert.equal(visible.size,3);
  tactics.tick(48,'farm');assert.equal(visible.size,0);assert.equal(disposed,0);
  assert(tactics.activateSelected());assert.equal(builds,3);assert.equal([...visible][0].progress,0,'recycled jaws begin open');
  gearRecord={battleTactic:'beastTrap'};tactics.tick(0,'farm');assert.equal(visible.size,0);assert.equal(tactics.trapChargeStatus().charges,3);
  console.log('Trap art pool cap, reuse and character cleanup tests passed');
}

 // Exercise the real extracted Hook sweep: collision ordering, live actor movement,
 // overlap deduplication, ordinary-tile caching and non-cacheable cliff queries.
 {
  class V {set(x,y,z){Object.assign(this,{x,y,z});return this;}}
  const w={};vm.runInNewContext(fs.readFileSync('docs/js/combat/hook-flight-collision.js','utf8'),{window:w});
  const field=Array.from({length:10},()=>Array.from({length:30},()=>({ordinary:true})));
  let blockAt=Infinity,volumeT=Infinity,nativeChecks=0,actorChecks=0;
  const sweep=w.HookFlightCollision.create({THREE:{Vector3:V},TILE:64,player:{},getGrid:()=>field,getMinCol:()=>0,getCols:()=>30,isOrdinaryTile:t=>t?.ordinary===true,
    volumeHit:()=>volumeT===Infinity?null:{t:volumeT},describeBlock:()=>({kind:'stone'}),
    actorInterval:(_a,_b,c)=>{actorChecks++;return Number.isFinite(c.hit)?{enter:c.hit}:null;},
    tileSpeedAt:(_x,_y,height)=>{nativeChecks++;return height<0?null:1;},
    canOccupy:(x,y,r,h,probe)=>x/64<blockAt&&probe(x-r,y-r,h,'projectile',true,null)!==null&&probe(x+r,y-r,h,'projectile',true,null)!==null&&probe(x-r,y+r,h,'projectile',true,null)!==null&&probe(x+r,y+r,h,'projectile',true,null)!==null});
  const session={area:'farm',target:{},stats:{radius:.2},dirX:1,dirY:0},from={x:1,y:1,z:2},to={x:11,y:1,z:2};
  const far=Array.from({length:100},(_,i)=>({x:5000+i,y:5000,health:100,areaId:'farm',hit:0}));
  const victim={x:3*64,y:2*64,health:100,areaId:'farm',hit:.2};
  assert.equal(sweep.sweep(session,from,to,[...far,victim],[victim]).actor,victim);
  let d=sweep.debugSnapshot().last;
  assert.equal(actorChecks,1,'far actors are rejected and shared roster entries tested once');
  assert.ok(d.occupancySamples<=21,'nearest actor clips expensive terrain probes');
  assert.ok(d.tileCacheHits>d.tileChecks,'ordinary ground reuses native tile tests inside one sweep');
  blockAt=2.55;assert.equal(sweep.sweep(session,from,to,[victim],[]).descriptor.kind,'stone','terrain before a body wins');
  blockAt=3.05;assert.equal(sweep.sweep(session,from,to,[victim],[]).descriptor.kind,'stone','previous-clear sample ties retain terrain priority');
  blockAt=Infinity;volumeT=.2;assert.equal(sweep.sweep(session,from,to,[victim],[]).descriptor.kind,'stone','cover wins an equal fraction');
  volumeT=Infinity;victim.x=9999;assert.equal(sweep.sweep(session,from,to,[victim],[]),null);
  victim.x=3*64;assert.equal(sweep.sweep(session,from,to,[victim],[]).actor,victim,'movement into the path is seen immediately');
  const allClear=sweep.sweep(session,from,to,far,[]);assert.equal(allClear,null);
  d=sweep.debugSnapshot().last;
  assert.equal(d.occupancySamples,100,'clear throws keep the original continuous sample spacing');
  assert.ok(d.tileChecks<50&&d.tileCacheHits>350,'four-corner ordinary checks are memoized');
  field[1][1].ordinary=false;field[2][1].ordinary=false;
  const before=nativeChecks;sweep.sweep(session,from,{x:1.5,y:.5,z:2},[],[]);
  assert.ok(nativeChecks-before>4,'height-dependent tiles are not memoized');
  const oldCount=nativeChecks;sweep.sweep(session,from,{x:1.5,y:.5,z:2},[],[]);
  assert.ok(nativeChecks>oldCount,'no cached clearance survives another sweep');
  // Compare with the previous sample/actor/cover ordering over a deterministic matrix of contacts.
  for(const wall of [1.05,2.55,3.05,7.35,10.95,Infinity]){
    for(const bodyT of [0,.05,.2,.5,.95,1]){
      for(const cover of [.1,.2,.5,Infinity]){
        blockAt=wall;volumeT=cover;victim.hit=bodyT;victim.x=(1+10*bodyT)*64;
        let expected=Number.isFinite(cover)?{t:cover,kind:'stone'}:null;
        for(let n=1;n<=100;n++){
          const t=n/100;if(expected&&t>=expected.t)break;
          if(1+10*t>=wall){expected={t:(n-1)/100,kind:'stone'};break;}
        }
        if(!expected||bodyT<expected.t)expected={t:bodyT,kind:'body'};
        const actual=sweep.sweep(session,from,to,[victim],[victim]);
        assert.equal(actual.t,expected.t);assert.equal(actual.descriptor.kind,expected.kind);
      }
    }
  }
  console.log('Hook swept-body collision, live candidates, terrain ordering and bounded tile probes passed');
 }
