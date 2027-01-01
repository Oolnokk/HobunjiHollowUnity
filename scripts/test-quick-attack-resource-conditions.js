#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = {
  console,
  performance: { now: () => 1000 },
  CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  dispatchEvent() {},
};
context.window = context;
context.globalThis = context;
context.Combat = {
  abilities: { register() {} },
  animalAttacks: { isStriking: () => false },
};
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/js/combat/resource-system.js', 'utf8'), context);
vm.runInContext(fs.readFileSync('docs/js/combat/combat-quickattacks.js', 'utf8'), context);

const { ResourceSystem, Combat } = context;

function makeTarget() {
  const target = {
    id: 'threshold-target',
    x: 32, y: 0, facing: 0,
    health: 20, maxHealth: 100,
    stamina: 10, maxStamina: 100,
    footing: 100, maxFooting: 100,
    exhaustion: { active: false, blackStamina: 100 },
    afflictions: {},
  };
  ResourceSystem.initEntity(target);
  return target;
}

const deps = { player: { x: 0, y: 0 } };
const plainLow = makeTarget();
let conditions = Combat.getQuickAttackConditions(deps, plainLow);
assert.equal(conditions.exhausted, true, 'genuinely low ordinary Stamina still enables Exhaust Cutter');
assert.equal(conditions.lowHealth, true, 'genuinely low ordinary Health still enables Mercy Spike');

// A zero-based Stamina band applied while the pool was already low extends
// the visible bar past current; a currentBack Health band always sits inside
// current and so adds nothing.
const ordinarilyAfflicted = makeTarget();
ResourceSystem.addAffliction(ordinarilyAfflicted, 'woundedStamina', 40);
ResourceSystem.addAffliction(ordinarilyAfflicted, 'bleedingHealth', 35);
assert.equal(ResourceSystem.getDepletionEquivalentCurrent(ordinarilyAfflicted, 'stamina'), 40, 'a Stamina band extending past current counts as the visible bar end');
assert.equal(ResourceSystem.getDepletionEquivalentCurrent(ordinarilyAfflicted, 'health'), 20, 'a currentBack Health band inside current is not added on top of current');
conditions = Combat.getQuickAttackConditions(deps, ordinarilyAfflicted);
assert.equal(conditions.exhausted, false, 'a visibly 40%-full afflicted Stamina bar does not enable Exhaust Cutter');
assert.equal(conditions.lowHealth, true, 'a 20% Health bar is low whether or not part of it is afflicted');
assert.equal(Combat.quickAttackData.lastConditionCheck.staminaForCondition, 40, 'Quick Attack diagnostics expose adjusted Stamina');
assert.equal(Combat.quickAttackData.lastConditionCheck.healthForCondition, 20, 'Quick Attack diagnostics expose adjusted Health');

// Regression: a band that lives inside current must never be double-counted.
const bandInsideCurrent = makeTarget();
bandInsideCurrent.stamina = 60;
ResourceSystem.addAffliction(bandInsideCurrent, 'woundedStamina', 15);
ResourceSystem.spendStamina(bandInsideCurrent, 42, 'test');
assert.equal(bandInsideCurrent.stamina, 18, 'spend above the band leaves 18 Stamina');
assert.equal(ResourceSystem.getAffliction(bandInsideCurrent, 'woundedStamina'), 15, 'spend above the band leaves it intact');
assert.equal(ResourceSystem.getDepletionEquivalentCurrent(bandInsideCurrent, 'stamina'), 18, 'band inside current adds nothing');
assert.equal(Combat.getQuickAttackConditions(deps, bandInsideCurrent).exhausted, true, 'an 18% Stamina target with an inner band still enables Exhaust Cutter');

ResourceSystem.addAffliction(ordinarilyAfflicted, 'windedStamina', 85);
ResourceSystem.addAffliction(ordinarilyAfflicted, 'congealedHealth', 85);
ResourceSystem.enforceCaps(ordinarilyAfflicted);
assert.equal(ResourceSystem.getEffectiveMax(ordinarilyAfflicted, 'stamina'), 15, 'Winded Stamina lowers effective maximum Stamina');
assert.equal(ResourceSystem.getEffectiveMax(ordinarilyAfflicted, 'health'), 15, 'Congealed Health lowers effective maximum Health');
assert.equal(ResourceSystem.getDepletionEquivalentCurrent(ordinarilyAfflicted, 'stamina'), 15, 'ordinary affliction add-back cannot exceed a max-reduced Stamina pool');
assert.equal(ResourceSystem.getDepletionEquivalentCurrent(ordinarilyAfflicted, 'health'), 15, 'ordinary affliction add-back cannot exceed a max-reduced Health pool');
conditions = Combat.getQuickAttackConditions(deps, ordinarilyAfflicted);
assert.equal(conditions.exhausted, true, 'explicit effective-max Stamina reduction can enable Exhaust Cutter');
assert.equal(conditions.lowHealth, true, 'explicit effective-max Health reduction can enable Mercy Spike');

const blackStamina = makeTarget();
blackStamina.stamina = 100;
blackStamina.exhaustion.active = true;
conditions = Combat.getQuickAttackConditions(deps, blackStamina);
assert.equal(conditions.exhausted, true, 'true Exhausted state always enables Exhaust Cutter');

console.log('quick attack resource-threshold checks passed');

// Opportunist's wider window is shared by damage and readiness indicators.
const opportunistTarget = makeTarget(); // Probe each real generic telegraph phase at impact time.
for (const [stage, expected] of [['windup', true], ['strike', true], ['recover', false], [null, false]]) {
  opportunistTarget.telegraphState = stage;
  assert.equal(Combat.getQuickAttackConditions(deps, opportunistTarget).enemyStriking, expected, `Opportunist window: ${stage}`);
}
vm.runInContext(fs.readFileSync('docs/js/combat/combat-animal-attacks.js', 'utf8'), context);
const namedAttack = { isWindingUp: state => state.stage === 'windup', isStriking: state => state.stage === 'leap' }; // A modular animal attack participates through its public phase hooks.
for (const [stage, expected] of [['windup', true], ['leap', true], ['recover', false]]) {
  opportunistTarget._animalAttack = { def: namedAttack, state: { stage } };
  assert.equal(Combat.getQuickAttackConditions(deps, opportunistTarget).enemyStriking, expected, `Named animal attack: ${stage}`);
}
Combat.animalAttacks.cancel(opportunistTarget);
assert.equal(Combat.getQuickAttackConditions(deps, opportunistTarget).enemyStriking, false, 'cancelled attacks do not grant the bonus');

// Conditions use the actual attacker/target pair, never a cached cue.
const targetNew = makeTarget(); targetNew.id='new-target'; targetNew.footing=25;
const attackerNew = makeTarget(); attackerNew.id='new-attacker'; attackerNew.x=0; attackerNew.health=25;
const other={id:'friendly-fire-source'}, testDeps={player:attackerNew,TILE:64};
const evaluate=()=>Combat.getQuickAttackConditions(testDeps,targetNew);
assert(evaluate().balanceBreaker); targetNew.footing=26; assert(!evaluate().balanceBreaker); targetNew.footing=100; assert(!evaluate().balanceBreaker); targetNew.footing=25; targetNew.prone=true; assert(!evaluate().balanceBreaker); targetNew.prone=false;
assert(evaluate().bloodiedResolve); attackerNew.health=26; assert(!evaluate().bloodiedResolve);
ResourceSystem.recordCombatImpact(targetNew,{responsibleActor:other},1); assert(evaluate().crossStrike);
ResourceSystem.recordCombatImpact(targetNew,{attacker:attackerNew},1); assert(evaluate().crossStrike);
ResourceSystem.recordCombatImpact(attackerNew,{attacker:targetNew},1); assert(evaluate().retaliator);
targetNew.vx=-160; assert(evaluate().momentumBreaker); targetNew.vx=160; assert(!evaluate().momentumBreaker);
targetNew.knockbackT=.1; assert(evaluate().reelingStrike); targetNew.prone=true; assert(!evaluate().reelingStrike); targetNew.prone=false; targetNew.knockbackT=0;
targetNew.physicalFeetY=8; assert(!evaluate().groundingStrike,'elevated support is not airborne');
targetNew._freeJump={phase:'air'}; assert(evaluate().groundingStrike); targetNew._freeJump={phase:'supported'}; assert(!evaluate().groundingStrike);
targetNew._animalAttack={state:{stage:'leap',airborne:true}}; assert(evaluate().groundingStrike); targetNew._animalAttack=null;
targetNew.def={isFlyingSpecies:true}; targetNew.skeeriFlightPose='flap'; assert(evaluate().groundingStrike); targetNew.skeeriFlightPose='perched'; assert(!evaluate().groundingStrike);
targetNew.tzatzulCapturedBy='bird'; assert(evaluate().groundingStrike); targetNew.tzatzulCapturedBy=null;
for(const id of ["balanceBreaker","crossStrike","groundingStrike","momentumBreaker","retaliator","reelingStrike","crushingCorner","bloodiedResolve"]) assert.equal(Combat.quickAttackData.TECHNIQUES[id].condKey,id);
console.log('expanded Quick Attack condition checks passed');

// A resolved strike, unlike a windup, creates an opportunity only if all contacts miss.
assert(!ResourceSystem.hasRecentAttackMiss(targetNew));
ResourceSystem.resolveTrackedStrike(targetNew, () => {});
assert(ResourceSystem.hasRecentAttackMiss(targetNew));
assert(evaluate().opportunistJab);
ResourceSystem.resolveTrackedStrike(targetNew, () => { ResourceSystem.noteStrikeContact(targetNew); });
assert(!evaluate().opportunistJab);
ResourceSystem.resolveTrackedStrike(targetNew, () => {});
assert(!ResourceSystem.hasRecentAttackMiss(targetNew, 1500, context.performance.now()+1501));

// Local-only history remains valid when the co-op gameplay clock is offset.
context.SimClock={now:()=>context.performance.now()+50000};
ResourceSystem.recordCombatImpact(targetNew,{attacker:other},1);
assert(evaluate().crossStrike,'clock offsets must not hide the initial hit');
const pending=ResourceSystem.createAttackOutcome(targetNew);
ResourceSystem.withAttackOutcome(pending,()=>{});
assert(ResourceSystem.hasRecentAttackMiss(targetNew));
ResourceSystem.withAttackOutcome(pending,()=>ResourceSystem.noteStrikeContact(targetNew));
ResourceSystem.finishAttackOutcome(pending);
assert(!evaluate().opportunistJab,'any successful contact clears the completed attack miss');
const cancelled=ResourceSystem.createAttackOutcome(targetNew);
ResourceSystem.finishAttackOutcome(cancelled,true);
assert(!evaluate().opportunistJab,'cancelled attacks are not missed attacks');
const originalDepletion=ResourceSystem.getDepletionEquivalentCurrent;
let extraHealthChecks=0;
ResourceSystem.getDepletionEquivalentCurrent=(entity,key)=>{if(entity===attackerNew&&key==='health')extraHealthChecks++;return originalDepletion(entity,key);};
const selected=Combat.getQuickAttackConditions(testDeps,targetNew,attackerNew,'crossStrike');
assert(selected.crossStrike);assert.equal(extraHealthChecks,0,'unselected Bloodied Resolve must not scan attacker afflictions');
ResourceSystem.getDepletionEquivalentCurrent=originalDepletion;

const rangedSource=fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
const groupStart=rangedSource.indexOf('  function settleProjectileAttack('),groupEnd=rangedSource.indexOf('  function disposeProjectile(',groupStart);
assert(groupStart>=0&&groupEnd>groupStart);
vm.runInContext(rangedSource.slice(groupStart,groupEnd)+'\nwindow.settleProjectileAttack=settleProjectileAttack;',context);
const volley={outcome:ResourceSystem.createAttackOutcome(targetNew),remaining:2,cancelled:false};
const pellet1={attackOutcomeGroup:volley},pellet2={attackOutcomeGroup:volley};
context.settleProjectileAttack(pellet1); assert(!evaluate().opportunistJab,'one missed pellet is not a missed attack');
ResourceSystem.withAttackOutcome(volley.outcome,()=>ResourceSystem.noteStrikeContact(targetNew));
context.settleProjectileAttack(pellet2); assert(!evaluate().opportunistJab,'another pellet landed');
const missedVolley={outcome:ResourceSystem.createAttackOutcome(targetNew),remaining:2,cancelled:false};
const pellet3={attackOutcomeGroup:missedVolley},pellet4={attackOutcomeGroup:missedVolley};
context.settleProjectileAttack(pellet3); context.settleProjectileAttack(pellet3); assert.equal(missedVolley.remaining,1,'settlement is idempotent');
context.settleProjectileAttack(pellet4); assert(evaluate().opportunistJab,'all pellets missed');
const retiredVolley={outcome:ResourceSystem.createAttackOutcome(targetNew),remaining:1,cancelled:false};
ResourceSystem.resolveTrackedStrike(targetNew,()=>ResourceSystem.noteStrikeContact(targetNew));
context.settleProjectileAttack({attackOutcomeGroup:retiredVolley},true); assert(!evaluate().opportunistJab,'retiring a projectile does not invent a miss');

const staleOutcome=ResourceSystem.createAttackOutcome(targetNew);
ResourceSystem.recordCombatImpact(targetNew,{attacker:other},1);
ResourceSystem.initEntity(targetNew);
ResourceSystem.finishAttackOutcome(staleOutcome);
assert(!evaluate().opportunistJab,'an old attack cannot resolve into a reused actor life');
// Feedback shares the exact committed outcome, not the loadout or dodge animation.
const callouts=[];
context.WorldPopupText={showMissCallout:a=>callouts.push(['MISS!',a]),showEvadeCallout:a=>callouts.push(['EVADE!',a])};
ResourceSystem.resolveTrackedStrike(targetNew,()=>{},null,attackerNew);
assert(evaluate().opportunistJab);
assert.deepEqual(callouts,[['MISS!',targetNew],['EVADE!',attackerNew]]);
callouts.length=0;
ResourceSystem.resolveTrackedStrike(attackerNew,()=>{},null,targetNew);
assert.deepEqual(callouts,[['MISS!',attackerNew],['EVADE!',targetNew]],'player and NPC share reciprocal feedback');
callouts.length=0;
const two=ResourceSystem.createAttackOutcome(targetNew,attackerNew);
ResourceSystem.withAttackOutcome(two,()=>ResourceSystem.noteStrikeTarget(attackerNew));
ResourceSystem.withAttackOutcome(two,()=>ResourceSystem.noteStrikeContact(targetNew));
ResourceSystem.finishAttackOutcome(two);
assert.equal(callouts.length,0,'a later connected echo/pellet disqualifies the whole attack');
ResourceSystem.finishAttackOutcome(ResourceSystem.createAttackOutcome(targetNew,attackerNew),true);
assert.equal(callouts.length,0,'cancellation is not a miss');
ResourceSystem.resolveTrackedStrike(targetNew,()=>{});
assert.deepEqual(callouts,[['MISS!',targetNew]],'empty swing without an intended victim does not reward random bystanders');
callouts.length=0;
const deduped=ResourceSystem.createAttackOutcome(targetNew,attackerNew);
ResourceSystem.withAttackOutcome(deduped,()=>ResourceSystem.noteStrikeTarget(attackerNew));
ResourceSystem.finishAttackOutcome(deduped);ResourceSystem.finishAttackOutcome(deduped);
assert.deepEqual(callouts,[['MISS!',targetNew],['EVADE!',attackerNew]],'one callout per actor and committed attack');
ResourceSystem.resolveTrackedStrike(targetNew,()=>ResourceSystem.noteStrikeContact(targetNew));
delete context.WorldPopupText;
assert(!evaluate().crossStrike,'a reused actor cannot inherit prior-life hit history');

// Flaskers and projectile/summon liches cannot produce an opening just by releasing a cast.
const coreSource=fs.readFileSync('docs/js/combat/combat-core.js','utf8');
const coreStart=coreSource.indexOf('  function fireStagedStrike('),coreEnd=coreSource.indexOf('  function finishStagedAction(',coreStart);
assert(coreStart>=0&&coreEnd>coreStart);
context.deps={player:attackerNew};
vm.runInContext('let currentStagedStrike = null;\n'+coreSource.slice(coreStart,coreEnd)+'\nwindow.testFireStagedStrike=fireStagedStrike;',context);
for(const data of [{isBandit:true,attacker:targetNew,flasker:true},{isBandit:true,attacker:targetNew,lichCast:true}]){
  context.testFireStagedStrike({data,onStrike(){}});
  assert(!evaluate().opportunistJab,'release-only staged action must not manufacture a melee miss');
}
context.testFireStagedStrike({data:{isBandit:true,attacker:targetNew},onStrike(){}});
assert(evaluate().opportunistJab,'actual resolved melee whiff qualifies');
ResourceSystem.resolveTrackedStrike(targetNew,()=>ResourceSystem.noteStrikeContact(targetNew));
const flaskSource=fs.readFileSync('docs/js/alchemy-flasks.js','utf8');
const flaskStart=flaskSource.indexOf('  function impact('),flaskEnd=flaskSource.indexOf('  function makePointCloud(',flaskStart); // Locate the production handler without coupling the test to optional landing parameters.
assert(flaskStart>=0&&flaskEnd>flaskStart);
let splashTargets=[];
context.deps={TILE:64,getSplashEntities:()=>splashTargets};
context.splashRadius=()=>1.6;context.spawnImpactEffect=()=>{};context.emitSfx=()=>{};context.disposeLandingShadow=()=>{};
context.AlchemySystem={potencyMultiplier:()=>1,applyRecipeToEntity(_id,_factor,victim,opts){ResourceSystem.recordCombatImpact(victim,opts,2);return {ok:true};}};
context.lastImpact=null;
vm.runInContext(flaskSource.slice(flaskStart,flaskEnd)+'\nwindow.testFlaskImpact=impact;window.testFlaskDispose=disposeProjectile;',context);
const thrown=()=>({definition:{id:'harmful',application:'affliction'},payload:{potencyTier:0},target:{x:0,y:0,z:0},sourceEntity:targetNew,playerOwned:false,attackOutcome:ResourceSystem.createAttackOutcome(targetNew)});
const airborneFlask=thrown();assert(!evaluate().opportunistJab);context.testFlaskDispose(airborneFlask);assert(!evaluate().opportunistJab,'off-map disposal is not a miss');
context.testFlaskImpact(thrown());assert(evaluate().opportunistJab,'empty initial splash resolves a miss');
splashTargets=[attackerNew];context.testFlaskImpact(thrown());assert(!evaluate().opportunistJab,'initial splash that actually applies a harmful effect resolves contact');

// Grounding must follow the physical movement owner, not absolute height or a stale wing pose.
const airborneCase=makeTarget();airborneCase.def={isFlyingSpecies:true};airborneCase.skeeriFlightPose='flap';
const grounding=()=>Combat.getQuickAttackConditions(testDeps,airborneCase,attackerNew,'groundingStrike').groundingStrike;
airborneCase.onPerch={dimension:0,worldY:12};assert(!grounding(),'a high point perch is not airborne');
airborneCase.onPerch={dimension:1,sourceBranch:{}};assert(!grounding(),'a branch is a solid support');
airborneCase.onPerch={dimension:1};assert(grounding(),'a native airborne flight leg borrows a line support');
airborneCase.onPerch=null;airborneCase.skeeriFlightPose='perched';airborneCase._companionBirdMotion={mode:'flight',lift:.4};assert(grounding(),'physical companion flight qualifies');
airborneCase._companionBirdMotion={mode:'hop',lift:.1};assert(!grounding(),'render-only hopping is not physical flight');
airborneCase._companionBirdMotion=null;airborneCase._banditLunging=true;airborneCase._banditLungeAirborne=true;airborneCase._banditLungeHopCurrent=0;assert(grounding(),'direct aerial lunge need not use a sinusoidal hop');
airborneCase._banditLunging=false;airborneCase._banditLungeAirborne=false;airborneCase.isHarlyaoLich=true;airborneCase._lichHoverOffsetWorld=.5;assert(grounding(),'actual lich hover qualifies');
airborneCase.prone=true;assert(!grounding(),'grounded knocked-down lich cannot qualify from stale hover');
airborneCase.prone=false;airborneCase._lichHoverOffsetWorld=0;assert(!grounding());
airborneCase._freeJump={phase:'air'};assert(grounding());airborneCase._freeJump={phase:'supported'};assert(!grounding());

ResourceSystem.resolveTrackedStrike(targetNew,()=>ResourceSystem.noteStrikeContact(targetNew));
ResourceSystem.resolveTrackedStrike(targetNew,()=>{},()=>true);assert(!evaluate().opportunistJab,'a strike callback that cancels itself is not a whiff');
context.deps={player:attackerNew};context.testFireStagedStrike({data:{isBandit:true,attacker:targetNew,deferredAttackOutcome:true},onStrike(){}});
assert(!evaluate().opportunistJab,'deferred hostile spell release cannot manufacture a miss');

// Actual flight support and missed/landed outcomes use the same real module as wildlife.
context.PerchSupport={line:(id,from,to)=>({id,dimension:1,from,to}),attach:(actor,perch)=>{actor.onPerch=perch;return true;},constrain:()=>true};
vm.runInContext(fs.readFileSync('docs/js/flying-animal-flight.js','utf8'),context);
const flightAuthority=context.FlyingAnimalFlight;
const bird=makeTarget();bird.def={isFlyingSpecies:true};bird.skeeriFlightPose='perched';
const launch=()=>flightAuthority.start(bird,'test-dive',{x:0,y:0,worldY:2},{x:64,y:0,worldY:1},{unit:64,speed:5,minDuration:.2,poseKey:'skeeriFlightPose',pitchKey:'skeeriDivePitchRad',dive:true});
let dive=launch();assert(dive.attackOutcome);assert(!ResourceSystem.hasRecentAttackMiss(bird));
assert(flightAuthority.isAirborne(bird));flightAuthority.finishAttack(dive);assert(ResourceSystem.hasRecentAttackMiss(bird));
dive=launch();flightAuthority.resolveAttackContact(dive,()=>ResourceSystem.noteStrikeContact(bird));assert(!ResourceSystem.hasRecentAttackMiss(bird));
dive=launch();bird.onPerch=null;assert(!flightAuthority.move(bird,dive,.4));assert(!ResourceSystem.hasRecentAttackMiss(bird),'knockback replacing a support cancels the pending dive');
bird.skeeriFlightPose='flap';assert(!Combat.getQuickAttackConditions(testDeps,bird,attackerNew,'groundingStrike').groundingStrike,'stale flap pose without live flight support does not qualify');
bird.onPerch={dimension:0};bird.skeeriFlightPose='flap';assert(!flightAuthority.isAirborne(bird));flightAuthority.markHover(bird);assert(flightAuthority.isAirborne(bird));
assert(Combat.getQuickAttackConditions(testDeps,bird,attackerNew,'groundingStrike').groundingStrike,'synthetic hover support qualifies');
bird.skeeriFlightPose='perched';assert(!flightAuthority.isAirborne(bird));assert(!Combat.getQuickAttackConditions(testDeps,bird,attackerNew,'groundingStrike').groundingStrike);
context.Mounts={isMountedActor:actor=>actor===bird};assert(Combat.getQuickAttackConditions(testDeps,bird,attackerNew,'groundingStrike').groundingStrike,'mounted actor is queried from the mount authority regardless of attacker identity');


// Real cone-lunge movement zeroes ordinary velocity. Momentum Breaker must
// qualify the active travel, not windup, a departing target or a finished leg.
context.Mounts=null;
let conditionClock=20000; // Monotonic test clock for exact opportunity boundaries.
context.performance.now=()=>conditionClock;
const runner=makeTarget();runner.x=256;runner.health=100;runner.stamina=100;
const runnerCondition=()=>Combat.getQuickAttackConditions(testDeps,runner,attackerNew,'momentumBreaker').momentumBreaker;
const attacks=Combat.animalAttacks;
const lungeState={stage:'windup',airborne:true};
runner._animalAttack={id:'pounce',state:lungeState};
attacks.beginConeLunge(runner,lungeState,{target:attackerNew},testDeps,{rangePx:20,halfConeRad:1,maxDistancePx:192,speedPxS:400});
assert.equal(runner.vx,0);assert(!runnerCondition(),'authored windup is not actual approach');
lungeState.stage='leap';
assert(runnerCondition(),'real Pounce motion qualifies despite zero ordinary velocity');
const oldX=runner.x;
attacks.advanceConeLunge(runner,lungeState,.05,testDeps);
assert(runner.x<oldX,'the actual cone lunge advanced');
assert(runnerCondition(),'live movement remains eligible after physical travel');
lungeState.lungeAngle=0;assert(!runnerCondition(),'away-moving leap does not qualify');
lungeState.lungeAngle=Math.PI;lungeState.lungeContact=attackerNew;assert(!runnerCondition(),'contact stops the movement owner');
lungeState.lungeContact=null;lungeState.stage='recover';assert(!runnerCondition(),'finished leap cannot lend stale motion');
runner._animalAttack={id:'guardCharge',state:{}};
attacks.beginConeLunge(runner,runner._animalAttack.state,{target:attackerNew},testDeps,{rangePx:20,halfConeRad:1,maxDistancePx:192,speedPxS:400});
assert(runnerCondition(),'Guard Charge has no stage field but is already moving');
runner._animalAttack=null;
runner._freeJump={phase:'air',vx:-3,vz:0};assert(runnerCondition(),'ballistic X/Z tile velocity is converted to pixels');
runner._freeJump.motionVxPxS=0;runner._freeJump.motionVyPxS=0;assert(!runnerCondition(),'measured obstruction takes precedence over nominal jump velocity');
runner._freeJump=null;
context.Mounts={isMountedActor:a=>a===runner,rideEntity:{vx:-200,vy:0}};assert(runnerCondition(),'rider reads actual carrier speed');
context.Mounts=null;
runner.isBandit=true;runner.avatarRef={riderMount:{}};
assert(Combat.getQuickAttackConditions(testDeps,runner,attackerNew,'groundingStrike').groundingStrike,'compound mounted humanoid qualifies independently of the player mount');
runner.avatarRef={};assert(!Combat.getQuickAttackConditions(testDeps,runner,attackerNew,'groundingStrike').groundingStrike,'ordinary humanoid is not mounted');
runner.isBandit=false;

bird.x=128;bird.y=0;
const inbound=flightAuthority.start(bird,'inbound',{x:128,y:0,worldY:2},{x:0,y:0,worldY:2},{unit:64,speed:8,minDuration:.2,poseKey:'skeeriFlightPose',pitchKey:'skeeriDivePitchRad'});
assert(inbound);assert(Combat.getQuickAttackConditions(testDeps,bird,attackerNew,'momentumBreaker').momentumBreaker,'real bird flight leg publishes horizontal velocity');
flightAuthority.progress(inbound,inbound.duration);assert(!Combat.getQuickAttackConditions(testDeps,bird,attackerNew,'momentumBreaker').momentumBreaker,'arrived bird cannot qualify from old flight');
flightAuthority.markHover(bird);assert.equal(flightAuthority.getVelocity(bird).x,0,'hover has no travel velocity');
bird.onPerch=null;assert.equal(flightAuthority.getVelocity(bird),null,'lost support invalidates flight velocity');

// Expanded history windows are inclusive at their boundary and expire on the next millisecond.
const history=makeTarget(), actor=makeTarget(), bystander={id:'window-source'};
history.id='history';actor.id='window-attacker';actor.x=0;
const historyCondition=key=>Combat.getQuickAttackConditions({player:actor,TILE:64},history,actor,key)[key];
ResourceSystem.resolveTrackedStrike(history,()=>{});
ResourceSystem.recordCombatImpact(history,{attacker:bystander},1);
ResourceSystem.recordCombatImpact(actor,{attacker:history},1);
conditionClock=22000;
assert(historyCondition('opportunistJab'));assert(historyCondition('crossStrike'));assert(historyCondition('retaliator'));
conditionClock=22001;assert(!historyCondition('opportunistJab'));assert(!historyCondition('crossStrike'));assert(historyCondition('retaliator'));
conditionClock=23000;assert(historyCondition('retaliator'));conditionClock=23001;assert(!historyCondition('retaliator'));

vm.runInContext(fs.readFileSync('docs/js/combat/knockback-collision-impact.js','utf8'),context);
const collisions=context.KnockbackCollisionImpact; // Exercise actual horizontal collision, even with capped resource effects.
const realSpend=ResourceSystem.spendFooting, realAdd=ResourceSystem.addAffliction;
ResourceSystem.spendFooting=()=>0;ResourceSystem.addAffliction=()=>0;
collisions.begin(history,128,.5);
const collision=collisions.resolve(history,{kind:'stone'},64,{dealHealthDamage:()=>({applied:0})});
assert.equal(Object.keys(collision.appliedEffects).length,0);assert(historyCondition('crushingCorner'),'physical collision qualifies without a secondary damage transaction');
conditionClock=25501;assert(historyCondition('crushingCorner'));
conditionClock=25502;assert(!historyCondition('crushingCorner'));
collisions.resolveStrength(history,{kind:'stone'},1,64,{}, {mode:'aerial-lunge'});
assert(!historyCondition('crushingCorner'),'self-inflicted aerial collision is not horizontal knockback');
collisions.begin(history,128,.5);collisions.resolve(history,{kind:'stone'},64,{dealHealthDamage:()=>({applied:0})});
assert(historyCondition('crushingCorner'));
ResourceSystem.spendFooting=realSpend;ResourceSystem.addAffliction=realAdd;
ResourceSystem.initEntity(history);
assert(!historyCondition('crushingCorner'),'actor life reset clears old obstacle history');

// Grace belongs to one actual strike and victim, not the reticle or a replacement actor.
const qa=Combat.quickAttackData;
runner._freeJump={phase:'air'};runner.knockbackT=.1;
const reserved=qa.captureTransientConditions(testDeps,runner,attackerNew,'groundingStrike','reelingStrike',conditionClock);
assert(reserved);runner._freeJump=null;runner.knockbackT=0;
const live=()=>Combat.getQuickAttackConditions(testDeps,runner,attackerNew,'groundingStrike','reelingStrike');
assert(!live().groundingStrike&&!live().reelingStrike,'uncaptured HUD evaluation is still live');
assert(qa.applyCommittedConditions(live(),reserved,runner,attackerNew,conditionClock+500).groundingStrike);
assert(qa.applyCommittedConditions(live(),reserved,runner,attackerNew,conditionClock+500).reelingStrike);
assert(!qa.applyCommittedConditions(live(),reserved,runner,attackerNew,conditionClock+501).groundingStrike);
assert(!qa.applyCommittedConditions(live(),reserved,history,attackerNew,conditionClock+100).groundingStrike);
assert(!qa.applyCommittedConditions(live(),reserved,runner,actor,conditionClock+100).groundingStrike);
runner.prone=true;assert(!qa.applyCommittedConditions(live(),reserved,runner,attackerNew,conditionClock+100).reelingStrike);
runner.prone=false;runner.dodging=true;assert(!qa.applyCommittedConditions(live(),reserved,runner,attackerNew,conditionClock+100).groundingStrike);
runner.dodging=false;runner.areaId='moved';assert(!qa.applyCommittedConditions(live(),reserved,runner,attackerNew,conditionClock+100).groundingStrike);
runner.areaId=reserved.areaId;ResourceSystem.initEntity(runner);
assert(!qa.applyCommittedConditions(live(),reserved,runner,attackerNew,conditionClock+100).groundingStrike,'pooled victim cannot inherit an old reservation');
qa.beginBonusEffectCooldown(runner,qa.TECHNIQUES.groundingStrike,conditionClock);
assert(!qa.isBonusEffectReady(runner,conditionClock));
ResourceSystem.initEntity(runner);
assert(qa.isBonusEffectReady(runner,conditionClock),'new actor life cannot inherit old bonus cooldown');
runner._freeJump={phase:'air'};
const newReservation=qa.captureTransientConditions(testDeps,runner,attackerNew,'groundingStrike',null,conditionClock);
runner._freeJump=null;ResourceSystem.initEntity(attackerNew);
assert(!qa.applyCommittedConditions(live(),newReservation,runner,attackerNew,conditionClock+100).groundingStrike,'a new attacker life cannot inherit an old reservation');
console.log('Native motion owners, history boundaries, collision life reset and bounded commitment grace passed.');

// Base Footing is at least 100, before capacity-reducing statuses.
{
  const grunt = ResourceSystem.initEntity({health:100,maxHealth:100,stamina:100,maxStamina:100});
  assert.equal(grunt.maxFooting,100);
  assert.equal(grunt.footing,100);
  const low = ResourceSystem.initEntity({health:100,maxHealth:100,stamina:100,maxStamina:100,maxFooting:40,footing:10});
  assert.equal(low.maxFooting,100);
  assert.equal(low.footing,10,'initialization does not heal existing Footing loss');
  ResourceSystem.setImmutableAffliction(low,'shamblingFooting',40);
  assert.equal(ResourceSystem.getEffectiveMax(low,'footing'),60,'Shambling still reduces effective capacity below the base minimum');
  const elite = ResourceSystem.initEntity({health:100,maxHealth:100,stamina:100,maxStamina:100,maxFooting:150});
  assert.equal(elite.maxFooting,150);
  assert.equal(elite.footing,150);
  const pet = {stableRole:'shoulderPet'};
  ResourceSystem.initEntity(pet);
  assert.equal(pet.maxFooting,undefined,'presentation-only pets remain without combat pools');
}
