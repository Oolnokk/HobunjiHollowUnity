'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const modulePath = path.join(__dirname, '..', 'docs', 'js', 'footing-damage-recovery-bridge.js');
const source = fs.readFileSync(modulePath, 'utf8');
const gameSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'game.js'), 'utf8'); // Used below to pin the automatic in-place prone get-up integration that consumes this bridge's faster recovery.

let now = 1000;
let lastTickOptions = null;

const ResourceSystem = {
  spendFooting(entity, amount) {
    if (entity.prone || !(amount > 0)) return 0;
    const before = entity.footing;
    entity.footing = Math.max(0, before - amount);
    return before - entity.footing;
  },
  tick(entity, dt, options = {}) {
    lastTickOptions = options;
    const rate = options.footingRegenPerSec ?? 6;
    entity.footing = Math.min(entity.maxFooting, entity.footing + rate * dt);
    return { ok: true };
  },
};

const player = { footing: 100, maxFooting: 100, prone: false };
const context = {
  console,
  performance: { now: () => now },
  window: {
    ResourceSystem,
    Combat: { deps: { player } },
  },
};
context.globalThis = context.window;
vm.createContext(context);
vm.runInContext(source, context, { filename: modulePath });

// Standing hits still double Footing damage and start the recovery delay.
assert.strictEqual(ResourceSystem.spendFooting(player, 10, 'ordinary hit'), 20);
assert.strictEqual(player.footing, 80);
assert.strictEqual(player.lastFootingDamageAt, 1000);
assert.strictEqual(context.window.HobunjiFootingDamageRecovery.damageMultiplier, 2);

// No Footing regen occurs until 1.5 seconds have passed without another standing hit.
now = 2000;
ResourceSystem.tick(player, 1);
assert.strictEqual(player.footing, 80);
assert.strictEqual(lastTickOptions.footingRegenPerSec, 0);

// A second standing Footing hit restarts the same grace period.
assert.strictEqual(ResourceSystem.spendFooting(player, 5, 'follow-up hit'), 10);
assert.strictEqual(player.footing, 70);
assert.strictEqual(player.lastFootingDamageAt, 2000);

now = 3400;
ResourceSystem.tick(player, 1);
assert.strictEqual(player.footing, 70);
assert.strictEqual(lastTickOptions.footingRegenPerSec, 0);

// Once the delay expires, the baseline rate is maxFooting / 3 per second.
now = 3600;
ResourceSystem.tick(player, 1);
assert.strictEqual(player.footing, 100);
assert.strictEqual(lastTickOptions.footingRegenPerSec, 100 / 3);
assert.strictEqual(context.window.HobunjiFootingDamageRecovery.fullRecoverySeconds, 3);
assert.strictEqual(context.window.HobunjiFootingDamageRecovery.defaultFootingRegenPerSec(player), 100 / 3);

// Explicit encounter-specific rates still override the baseline rate.
player.footing = 70;
ResourceSystem.tick(player, 1, { footingRegenPerSec: 3, staminaRegenPerSec: 9 });
assert.strictEqual(player.footing, 73);
assert.strictEqual(lastTickOptions.footingRegenPerSec, 3);
assert.strictEqual(lastTickOptions.staminaRegenPerSec, 9);

// Prone recovery uses the same authored/override rate at 1.5x standing speed.
player.prone = true;
player.footing = 40;
ResourceSystem.tick(player, 0.5, { footingRegenPerSec: 10 });
assert.strictEqual(player.footing, 47.5);
assert.strictEqual(lastTickOptions.footingRegenPerSec, 15);
player.proneT = 1;
assert.strictEqual(context.window.HobunjiFootingDamageRecovery.proneRecoveryMultiplier, 1.5);

// A hit while prone cannot refresh an already-expired recovery timer.
player.prone = true;
now = 5000;
const previousDamageAt = player.lastFootingDamageAt;
assert.strictEqual(ResourceSystem.spendFooting(player, 12, 'prone hit'), 0);
assert.strictEqual(player.lastFootingDamageAt, previousDamageAt);
assert.strictEqual(context.window.HobunjiFootingDamageRecovery.recoveryDelayRemaining(player), 0);

// A prone hit cannot create a new recovery timer either.
delete player.lastFootingDamageAt;
now = 6000;
assert.strictEqual(ResourceSystem.spendFooting(player, 12, 'prone hit without timer'), 0);
assert.strictEqual(player.lastFootingDamageAt, undefined);
assert.strictEqual(context.window.HobunjiFootingDamageRecovery.recoveryDelayRemaining(player), 0);

const debug = context.window.HobunjiFootingDamageRecovery.getDebug(player);
assert.strictEqual(debug.damageMultiplier, 2);
assert.strictEqual(debug.recoveryDelaySeconds, 1.5);
assert.strictEqual(debug.fullRecoverySeconds, 3);
assert.strictEqual(debug.proneRecoveryMultiplier, 1.5);
assert.strictEqual(debug.proneRecoveryDelaySeconds, 1);
assert.strictEqual(debug.proneFullRecoverySeconds, 2);
assert.strictEqual(debug.defaultFootingRegenPerSec, 100 / 3);
assert.strictEqual(debug.lastFootingDamageAt, null);

const proneStateStart = gameSource.indexOf('function updateProneState(dt)');
const proneStateEnd = gameSource.indexOf('const SOMERSAULT_RECOVERY_DUR_S', proneStateStart);
assert.ok(proneStateStart >= 0 && proneStateEnd > proneStateStart, 'game keeps a dedicated prone-state update block');
const proneStateSource = gameSource.slice(proneStateStart, proneStateEnd);
assert.ok(proneStateSource.includes('proneRecoveryReady(player)'), 'restored Footing automatically qualifies the player to get up via the shared recovery policy');
const pronePolicy = gameSource.slice(gameSource.indexOf('function proneRecoveryReady(entity)'), gameSource.indexOf('// Called from updateHostiles once a prone creature', gameSource.indexOf('function proneRecoveryReady(entity)')));
assert.ok(pronePolicy.includes('entity.footing >= proneRecoveryFootingTarget(entity)'), 'genuine zero-Footing prone still demands full unshambled Footing recovery');
assert.ok(pronePolicy.includes("hasTimedDebuff?.(entity, 'knockdown')"), 'active timed Knockdown must prevent premature recovery');
assert.ok(pronePolicy.includes('entity._temporaryKnockdownProne === true'), 'temporary knockdown can recover without a full Footing refill');
assert.ok(proneStateSource.includes('beginSomersaultRecovery();'), 'automatic prone recovery reuses the existing in-place somersault arc');
assert.ok(proneStateSource.includes('!(player.proneThrowT > 0)') && proneStateSource.includes('!player._knockbackLedgeFall'), 'automatic get-up waits for prone throws and ledge falls to finish');

console.log('Footing timing checks passed.');


// Real ResourceSystem plus the live recovery bridge: continuous wind must
// pay the same amount at every frame rate, even with armor-like resistance
// and 3:1 enhanced Footing. The test intentionally uses both shield types.
{
  const live = { GameRandom: { random: () => 0 }, Combat: { deps: {} }, dispatchEvent() {} };
  const liveContext = vm.createContext({ window: live, performance: { now: () => now }, console });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'combat', 'resource-system.js'), 'utf8'), liveContext);
  vm.runInContext(source, liveContext);
  live.GameRandom.random = () => 0; // ResourceSystem installs the canonical seeded generator at load time.
  const rs = live.ResourceSystem;
  rs.registerStatModifierProvider((_entity, key) => key === 'incomingFootingDamage' ? .4 : 1); // A strong resistance which formerly rounded individual 0.1 charges to zero.
  const run = (fps, enhanced = false) => {
    const actor = rs.initEntity({ health:100, maxHealth:100, stamina:100, maxStamina:100, footing:100, maxFooting:100 });
    rs.addAffliction(actor, 'windblownStamina', 100);
    if (enhanced) {
      rs.addEnhancedResource(actor, 'temperedFooting', 2);
      rs.addEnhancedResource(actor, 'resoluteFooting', 1);
    }
    for(let i=0;i<fps;i++) {
      const motion = rs.composeMovement(actor, 100/fps, 0, { reference:100/fps, dt:1/fps });
      rs.commitMovement(actor, motion, 1);
    }
    return actor;
  };
  for (const fps of [20,60,144,240]) {
    const ordinary = run(fps);
    assert.strictEqual(ordinary.footing, 68, '32 effective damage after shared 2x and .4 resistance at '+fps+' FPS');
    assert.strictEqual(ordinary.lastFootingDamageAt, now, 'wind loss starts the ordinary recovery delay');
    const shielded = run(fps, true);
    assert.strictEqual(shielded.footing, 73, 'enhanced pools absorb 5 effective damage before ordinary loss');
    assert.strictEqual(rs.getAffliction(shielded,'temperedFooting'),0);
    assert.strictEqual(rs.getAffliction(shielded,'resoluteFooting'),0);
  }
  const actor = run(60);
  const halted = rs.composeMovement(actor, 0, 0, { mode:'lunge', reference:0, dt:.2 });
  assert.strictEqual(halted.x, 0, 'explicit zero budget cannot restart a cone-halted lunge');
  assert.strictEqual(halted.footingCost, 0);
  const victim = run(60); // A real depleted Windblown movement lease is distinct from ordinary knockdown.
  victim.footing = 1;
  rs.commitMovement(victim, rs.composeMovement(victim, 100, 0, { reference: 100, dt: 1 }), 1, a => { a.prone = true; });
  const gust = {};
  assert.equal(rs.isWindblownProne(victim), true);
  assert.equal(rs.sampleWindblownProne(victim, gust), true);
  assert.equal(gust.x, 1);
  rs.removeAffliction(victim, 'windblownStamina', 100);
  assert.equal(rs.sampleWindblownProne(victim, gust), true, 'last gust remains until the normal prone refill');
  victim.footing = rs.getProneRecoveryFootingTarget(victim);
  assert.equal(rs.isWindblownProne(victim), false, 'full Footing ends wind-prone travel');
  rs.clearWindblownProne(victim);
  victim.footing = 0;
  assert.equal(rs.isWindblownProne(victim), false, 'ordinary prone cannot inherit a retired gust');

  // Exercise the actual shared game entry, rather than a second implementation
  // of the Windblown condition. Both actors use the same resource lease.
  const entryStart = gameSource.indexOf('function enterPronePose(');
  const entryEnd = gameSource.indexOf('function enterProneIfFootingDepleted(', entryStart);
  assert(entryStart >= 0 && entryEnd > entryStart);
  const makeActor = () => rs.initEntity({ health:100, maxHealth:100, stamina:100, maxStamina:100, footing:100, maxFooting:100 });
  for (const isPlayer of [true, false]) {
    const knocked = makeActor();
    const enter = new Function('window', 'player', 'beginProneAirFall',
      gameSource.slice(entryStart, entryEnd) + '\nreturn enterPronePose;')(live, knocked, () => false);
    rs.addAffliction(knocked, 'windblownStamina', 50);
    knocked.footing = 0; // An ordinary weapon hit, not the wind movement callback.
    assert.equal(enter(knocked, isPlayer, 'front', false), true);
    assert.equal(rs.sampleWindblownProne(knocked, gust), true, 'external Footing break starts spin');
    assert.equal(gust.amount, 50);
    assert.equal(gust.x, 1);
    assert.equal(rs.beginWindblownProne(knocked), true, 'duplicate notification is idempotent');
    knocked.footing = rs.getProneRecoveryFootingTarget(knocked);
    assert.equal(rs.isWindblownProne(knocked), false, 'normal refill still ends spin');
    knocked.prone = false;
    rs.removeAffliction(knocked, 'windblownStamina', 100);
    knocked.footing = 0;
    assert.equal(enter(knocked, isPlayer, 'front', false), true);
    assert.equal(rs.isWindblownProne(knocked), false, 'new windless knockdown cannot inherit an old gust');

    knocked.prone = false;
    knocked.footing = knocked.maxFooting;
    rs.addAffliction(knocked, 'windblownStamina', 50);
    rs.applyTimedDebuff(knocked, 'knockdown', 2);
    assert.equal(enter(knocked, isPlayer, 'front', true), true);
    assert.equal(rs.isWindblownProne(knocked), true, 'timed knockdown spins at full Footing');
    assert.equal(knocked.footing, knocked.maxFooting, 'spin does not drain Footing for timed knockdown');
    rs.removeAffliction(knocked, 'windblownStamina', 100);
    assert.equal(rs.sampleWindblownProne(knocked, gust), true, 'active spin retains the last gust');
    rs.clearTimedDebuff(knocked, 'knockdown');
    assert.equal(rs.isWindblownProne(knocked), false, 'timed recovery ends spin without requiring a Footing refill');
    knocked.somersaultRecovering = true;
    assert.equal(rs.beginWindblownProne(knocked), false, 'get-up must not restart spin');
  }
}
console.log('Real wind Footing resistance, shield conversion and recovery gate checks passed.');


// Real resource + bridge: a fresh Footing break waits one second then fills
// in two seconds at the unmodified in-combat baseline, even at high FPS.
// The player's existing get-up animation is separate.
{
  const live = {Combat:{deps:{}},dispatchEvent(){},SCRATCHBONES_CONFIG:{game:{combat:{resourceSystem:{proneRecoveryDelayS:1,quietSeconds:999}}}}};
  const ctx = vm.createContext({window:live,performance:{now:()=>now},console});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','docs','js','combat','resource-system.js'),'utf8'),ctx);
  vm.runInContext(source,ctx);
  const rs=live.ResourceSystem;
  for(const fps of [20,60,144,240]){
    now=1000;
    const actor=rs.initEntity({health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100});
    rs.spendFooting(actor,100,'hit');
    actor.prone=true;actor.proneT=0;actor.lastAttackReceivedAt=now;
    let time=0;
    while(time<4 && actor.footing<100){
      time+=1/fps;now=1000+time*1000;
      rs.tick(actor,1/fps,{healthRecoveryBlocked:true});
      if(time<1-1e-8)assert.strictEqual(actor.footing,0,'prone delay at '+fps+' FPS');
      if(time<1.5&&time>1.1)assert.ok(actor.footing>0,'standing hit delay cannot also block prone refill');
    }
    assert.equal(actor.footing,100);
    assert.ok(Math.abs(time-3)<=1/fps+1e-7,'one-second delay plus two-second refill at '+fps+' FPS: '+time);
  }
}
console.log('Prone recovery timing passed.');

// Execute the actual game eligibility/get-up functions and the actual playback
// recovery arc, with only rendering adapters stubbed. The 0.5s arc is separate
// from the one-second delay and two-second baseline Footing refill.
{
  const playbackSource=fs.readFileSync(path.join(__dirname,'..','docs','js','combat','impact-ragdoll-playback.js'),'utf8');
  const slice=(s,start,end)=>{const a=s.indexOf(start),b=s.indexOf(end,a+start.length);assert(a>=0&&b>a,start);return s.slice(a,b);};
  const resourceSource=fs.readFileSync(path.join(__dirname,'..','docs','js','combat','resource-system.js'),'utf8');
  const gameFunctions=[
    slice(gameSource,'function proneRecoveryFootingTarget(entity)','// A prone actor must keep its existing descent authority.'),
    slice(gameSource,'function proneRecoveryReady(entity)','// Called from updateHostiles once a prone creature'),
    slice(gameSource,'function updateProneState(dt)','function performDodge(backwardWhenIdle = false)'),
  ].join('\n');
  const arcFunctions=[
    slice(playbackSource,'function beginRecoveryArc(durationS','function updateTumble('),
    slice(playbackSource,'function updateRecoveryArc(dt)','function update(dt)'),
  ].join('\n');
  function run(fps, options={}){
    now=1000;
    const live={Combat:{deps:{}},dispatchEvent(){},SCRATCHBONES_CONFIG:{game:{combat:{resourceSystem:{proneRecoveryDelayS:1,quietSeconds:999}}}}};
    const ctx=vm.createContext({window:live,performance:{now:()=>now},console});
    vm.runInContext(resourceSource,ctx);vm.runInContext(source,ctx);
    const rs=live.ResourceSystem;
    const actor=rs.initEntity({health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100});
    live.Combat.deps.player=actor;
    rs.spendFooting(actor,100,'hit');
    actor.prone=true;actor.proneT=0;actor.lastAttackReceivedAt=options.rested?-1e9:now;
    actor.lastAttackAttemptAt=-1e9;
    if(options.rateMultiplier)rs.registerStatModifierProvider((_entity,key)=>key==='footingRegen'?options.rateMultiplier:1);
    const game=vm.runInContext('(function(player){const showToast=()=>{};const advancePlayerProneThrow=()=>{};'+gameFunctions+';return {updateProneState,proneRecoveryReady,beginSomersaultRecovery};})',ctx)(actor);
    const arc=vm.runInContext('(function(){const playback={};const playerLegsRef=null,recoveryAxis={};const THREE={Quaternion:class{setFromAxisAngle(){return this;}}};const publishBodyPose=()=>{},setRecoveryDirectionBlend=()=>{},stop=()=>{playback.active=false;};'+arcFunctions+';return {beginRecoveryArc,updateRecoveryArc,playback};})()',ctx);
    let starts=0,startTime=null,time=0,fullTime=null;
    live.ImpactRagdollPlayback={beginRecoveryArc(...args){starts++;startTime=time;arc.beginRecoveryArc(...args);}};
    const expectedFull=1+2/(options.rested?2:options.rateMultiplier||1);
    while(time<7&&actor.prone){
      time+=1/fps;now=1000+time*1000;
      rs.tick(actor,1/fps,{healthRecoveryBlocked:true});
      if(actor.footing>=100&&fullTime===null)fullTime=time;
      // Advance an already-started arc before the next eligibility check.
      if(arc.playback.active)arc.updateRecoveryArc(1/fps);
      actor._knockbackLedgeFall=!!options.fallUntil&&time<options.fallUntil;
      if(actor.prone)game.updateProneState(1/fps);
      if(time<1-1e-8)assert.equal(actor.footing,0);
      if(actor.footing<100)assert.equal(starts,0,'cannot recover before full Footing');
      if(actor._knockbackLedgeFall)assert.equal(starts,0,'cannot recover before landing');
    }
    assert.equal(actor.prone,false,'animation callback actually clears prone');
    assert.equal(actor.somersaultRecovering,false);
    assert.equal(starts,1,'one recovery arc, not a new arc each tick');
    assert(Math.abs(fullTime-expectedFull)<=1/fps+1e-7,'refill timing '+fullTime);
    assert(Math.abs(startTime-Math.max(fullTime,options.fallUntil||0))<=1/fps+1e-7,'get-up eligibility timing '+startTime);
    assert(Math.abs(time-startTime-.5)<=1/fps+1e-7,'actual get-up arc lasts half a second');
  }
  for(const fps of [20,60,144,240])run(fps);
  run(60,{rested:true});
  run(60,{rateMultiplier:.6});
  run(60,{fallUntil:3.5});
}
console.log('Integrated Footing and player get-up timing passed.');
