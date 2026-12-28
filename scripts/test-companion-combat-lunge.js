#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const TILE = 32; // Fixed world tile for measuring the 2.6-tile opening burst.
const logs = []; // Captures the game's mobile-visible lunge diagnostics.
const damage = []; // Records the one committed signature attack's strike side effects.
const target = { x: TILE * 3, y: 0, health: 50, areaId: 'cliffs' }; // Outside bite reach, inside the extended attack trigger radius.
const actor = {
  id: 'companion-hound', creatureKey: 'dabinggi-hound', isCompanion: true,
  x: 0, y: 0, health: 50, areaId: 'cliffs', facing: 0, stamina: 100,
  attackCooldownT: 0,
  def: { attackRangePx: TILE, attackHalfConeRad: Math.PI / 3, attackCooldownS: 2, attackStaminaCost: 10, attacks: ['testBite'], realAttackEvery: 1, chaseSpeed: 100 },
}; // Generic companion with no special-case Voorg-Ass code.
const sandbox = {
  console, Math, performance: { now: () => 5000 }, window: {
    Combat: {
      deps: { TILE, player: { x: -100, y: 0 }, canOccupyAt: () => true, requestThreatGrowl() {} },
      meleeHit: (_source, _target, options) => { assert.equal(options.debug, false, 'lunge substep must use scratch collision probes'); return true; },
    },
    ResourceSystem: { spendStamina(c, cost) { c.stamina -= cost; } },
    StableAnimalTrainingRefinements: { chooseAttack: () => ({ id: 'testBite' }) },
    __farmLog: (...args) => logs.push(args),
  },
}; // Only public engine dependencies: runs the real modular lunge implementation without Three.js.
vm.createContext(sandbox);
sandbox.window.window = sandbox.window;
const src = fs.readFileSync('docs/js/combat/combat-animal-attacks.js', 'utf8');
vm.runInContext(src, sandbox, { filename: 'combat-animal-attacks.js' });
const attacks = sandbox.window.Combat.animalAttacks; // Production dispatcher shared by wild and companion attacks.
let started = 0, cancelled = 0; // Counts signature handler lifecycle callbacks to detect duplicate or early attack starts.
attacks.register('testBite', {
  start(c, state) { started++; state.started = true; },
  update(c, state) { assert(state.started); damage.push(c.id); return false; },
  cancel() { cancelled++; },
  isStriking: () => true,
});

assert.equal(attacks.companionLungeTuning.durationS, 0.12);
assert.equal(attacks.companionEngagementRangePx(actor, TILE), TILE * 3.6);

// Execute the *actual* game's companion combat decision, not a duplicated implementation.
const game = fs.readFileSync('docs/game.js', 'utf8');
const companionStart = game.indexOf('              const st = c._stage ||', game.indexOf('function updateCompanions(dt)'));
const companionEnd = game.indexOf('\n            }\n          } else if (c.treasureCue)', companionStart); // Extract the active/backing-up block, ending before treasure behavior; rescue executes before combat.
assert(companionStart >= 0 && companionEnd > companionStart, 'find the real active/backing-up companion AI');
let walkCalls = 0; // Counts normal-speed pursuit so the burst cannot be preceded by a slow approach.
Object.assign(sandbox, {
  c: actor, def: actor.def, dt: 1 / 60, dist: Math.hypot(target.x - actor.x, target.y - actor.y),
  target, moving: false, aimAngle: 0, TILE, STAGE_BACKUP_S: 1,
  companionTempo: { stamina: 1, recovery: 1, cooldown: 1 },
  rnd: () => 0, isCreatureSwimming: () => false,
  moveCreatureToward: () => { walkCalls++; return true; },
});
vm.runInContext('{ ' + game.slice(companionStart, companionEnd) + ' }', sandbox);
assert.equal(walkCalls, 0, 'ready companion skips ordinary-speed chase inside burst range');
assert.equal(started, 0, 'special waits until the committed approach finishes');
assert.equal(actor.stamina, 90, 'stamina paid once at commitment');
assert.equal(actor.attackCooldownT, 2, 'cooldown set once at commitment');
assert(attacks.isBusy(actor), 'the charge owns the entity and suppresses normal pursuit');
assert(!attacks.isStriking(actor), 'the opening movement does not count as a weapon strike');

let elapsed = 0; // Sums fixed simulation frames to enforce the near-instant approach budget.
for (let step = 0; step < 15 && started === 0; step++) {
  attacks.update(actor, 1 / 60);
  elapsed += 1 / 60;
}
assert.equal(started, 1, 'signature attack starts exactly once after the burst');
assert(elapsed <= 0.15, 'fast approach completes inside the weapon-lunge timing budget');
assert(actor.x >= target.x - actor.def.attackRangePx - 0.01, 'charge closes into normal bite reach');
assert.equal(attacks.isStriking(actor), true, 'signature strike state becomes available after approach');
attacks.update(actor, 1 / 60);
assert.deepEqual(damage, ['companion-hound']);
assert.equal(actor.stamina, 90, 'no second attack payment after approach');
assert(logs.some(entry => entry[0].includes('companion-lunge') && entry[0].includes('stopped: target')), 'mobile log includes opening-lunge result');

// Cancel before reaching the target: must not call an attack-specific cancel() on uninitialized state.
const interrupted = { ...actor, x: 0, _animalAttack: null };
attacks.start(interrupted, 'testBite', { target });
attacks.cancel(interrupted);
assert.equal(cancelled, 0, 'pre-lunge cancellation never invokes an unstarted signature handler');
assert(!attacks.isBusy(interrupted));

// Terrain still blocks the 0.12-second burst despite the high speed.
sandbox.window.Combat.deps.canOccupyAt = x => x <= TILE * 0.5;
const blocked = { ...actor, x: 0, _animalAttack: null };
attacks.start(blocked, 'testBite', { target });
for (let step = 0; step < 15 && blocked._animalAttack?.approach; step++) attacks.update(blocked, 1 / 60);
assert(blocked.x <= TILE * 0.5, 'movement respects substepped wall collision');
assert(logs.some(entry => entry[0].includes('stopped: blocked')), 'obstruction appears in the in-game log');
assert.equal(started, 2, 'blocked lunge still commits to its selected attack, which may miss');

// Inside normal reach, and for wild creatures, attacks keep their pre-existing startup timeline.
sandbox.window.Combat.deps.canOccupyAt = () => true;
const near = { ...actor, x: target.x - TILE * 0.5, _animalAttack: null };
attacks.start(near, 'testBite', { target });
assert(!near._animalAttack.approach && started === 3, 'no double lunge inside normal attack reach');
assert.equal(attacks.start(near, 'testBite', { target }), false, 'a duplicate request cannot overwrite an active strike');
assert.equal(started, 3, 'duplicate request cannot invoke a second signature startup');

const wild = { ...actor, isCompanion: false, x: 0, _animalAttack: null };
attacks.start(wild, 'testBite', { target });
assert(!wild._animalAttack.approach && started === 4, 'wild creature AI is not changed');
// Pounce and Guard Charge have their OWN movement: selecting either from the outer
// engagement band must not prepend a generic 2.6-tile charge.
const nativeHits = []; // Collects real Guard Charge damage routing while testing its original collision-aware lunge.
Object.assign(sandbox.window.Combat.deps, {
  hostileObjects: [target], companionObjects: [],
  damageCreature(...args) { nativeHits.push(args); },
  playCreatureClawHit() {},
  canOccupyAt: () => true,
});
sandbox.window.ResourceSystem.afflictionBonusesForTag = () => ({});
const charge = { ...actor, x: 0, y: 0, _animalAttack: null }; // Separate character allows inspecting the native Guard Charge state.
attacks.start(charge, 'guardCharge', { target });
assert.equal(charge._animalAttack.approach, null, 'Guard Charge does not get a second, generic burst');
const chargeState = charge._animalAttack.state; // The one native charge should cover the companion engagement distance.
assert(chargeState.lungeMaxDistancePx <= TILE * 2.6 + 0.01, 'Guard Charge retains the common maximum 2.6-tile lunge');
assert(chargeState.lungeMaxDistancePx > TILE * 1.9, 'Guard Charge covers the target gap from the outer engagement band');
for (let step = 0; step < 15 && attacks.isBusy(charge); step++) attacks.update(charge, 1 / 60);
assert(!attacks.isBusy(charge), 'native Guard Charge resolves in one fast charge');
assert(nativeHits.length === 1, 'Guard Charge reaches and connects with its intended target without an extra burst');
const offsetMaster = { x: 0, y: -TILE * 4 }; // Makes the old master-away steering visibly different from direct target bearing.
const aimedCharge = { ...actor, x: 0, y: 0, master: offsetMaster, _animalAttack: null }; // Checks that closing a distant gap heads straight at the chosen opponent.
attacks.start(aimedCharge, 'guardCharge', { target });
assert(Math.abs(aimedCharge._animalAttack.state.lungeAngle) < 0.0001,
  'extended companion Guard Charge targets the enemy, not a blended direction away from the master');
attacks.cancel(aimedCharge);

const pounce = { ...actor, x: 0, y: 0, _animalAttack: null }; // Exercises the production crouch-and-leap startup.
attacks.start(pounce, 'pounce', { target });
assert.equal(pounce._animalAttack.approach, null, 'Pounce starts its own authored windup rather than stacking lunges');
assert.equal(pounce._animalAttack.state.stage, 'windup', 'Pounce retains its existing crouch telegraph');
assert(pounce._animalAttack.state.lungeSpeedPxS >=
  pounce._animalAttack.state.lungeMaxDistancePx / 0.12,
  'companion leap movement completes at weapon-burst speed once the crouch ends');
const companionPounceSpeed = pounce._animalAttack.state.lungeSpeedPxS; // Preserve the observed speed before cancellation clears the active attack object.
attacks.cancel(pounce);
const wildPounce = { ...actor, isCompanion: false, x: 0, y: 0, _animalAttack: null }; // Wild animal pace remains authored.
sandbox.window.Combat.deps.players = [target];
attacks.start(wildPounce, 'pounce', { target });
assert.equal(wildPounce._animalAttack.approach, null, 'wild Pounce never gets a companion-only pre-lunge');
assert(wildPounce._animalAttack.state.lungeSpeedPxS <=
  companionPounceSpeed,
  'wild Pounce does not inherit the companion-specific speed boost');
attacks.cancel(wildPounce);

// Extra-cost specials must fall back cleanly when the base action already used all available Stamina.
let costlyStarts = 0; // Detects accidental special starts despite insufficient remaining resources.
attacks.register('costlySpecial', {
  additionalStaminaCost: () => 12,
  start() { costlyStarts++; },
  update() { return false; },
});
const tired = { ...actor, x: target.x, stamina: 7, _animalAttack: null }; // Ordinary attack payment has already been made by the companion decision.
assert.equal(attacks.start(tired, 'costlySpecial', { target }), false, 'unaﬀordable extra-cost move should be rejected');
assert.equal(tired.stamina, 7, 'failed special must not drain Stamina or trigger Exhausted');
assert.equal(costlyStarts, 0);
const rested = { ...tired, stamina: 18 };
assert.equal(attacks.start(rested, 'costlySpecial', { target }), true, 'affordable named special starts normally');
assert.equal(rested.stamina, 6, 'only the additional special cost is spent here');
attacks.cancel(rested);
assert.equal(attacks.start({ ...tired, health: 0 }, 'costlySpecial', { target }), false, 'dead companion cannot restart an attack');
const wildTired = { ...tired, isCompanion: false, stamina: 7, _animalAttack: null }; // Wild animals keep their legacy Exhaustion/resource transaction rather than a player-pet-only fallback.
assert.equal(attacks.start(wildTired, 'costlySpecial', { target }), true, 'pet Stamina restriction must not disable wild signature attacks');
attacks.cancel(wildTired);


// Moot uses the same dispatcher, but separates the engagement radius from the contact cone.
sandbox.window.Combat.meleeHit = (c, t, opts) => Math.hypot(t.x - c.x, t.y - c.y) <= opts.rangePx;
const moot = { ...actor, creatureKey: 'moot', x: 0, y: 0, isCompanion: false, _animalAttack: null,
  def: { ...actor.def, attackRangePx: TILE * 1.4, chargeEngageRangePx: TILE * 6.4, acceleratingCharge: true, guardChargeDamage: 18 } };
const mootHits = []; // Capture health damage, knockback, and blunt tag from the real native dispatcher.
sandbox.window.Combat.deps.damagePlayer = (...args) => mootHits.push(args);
assert.equal(attacks.companionEngagementRangePx(moot, TILE), TILE * 6.4);
function runMoot(distance, frameS, wallX = Infinity) {
  const victim = { ...target, x: distance, y: 0 };
  const runner = { ...moot, x: 0, _animalAttack: null };
  sandbox.window.Combat.deps.players = [victim];
  sandbox.window.Combat.deps.canOccupyAt = x => x <= wallX;
  assert(attacks.start(runner, 'mootCharge', { target: victim }));
  const firstX = runner.x;
  attacks.update(runner, frameS);
  const firstStep = runner.x - firstX;
  const secondX = runner.x;
  if (attacks.isBusy(runner)) attacks.update(runner, frameS);
  const secondStep = runner.x - secondX;
  for (let step = 0; step < 240 && attacks.isBusy(runner); step++) attacks.update(runner, frameS);
  assert(!attacks.isBusy(runner), 'running charge finishes within its finite travel budget');
  return { runner, firstStep, secondStep };
}
runMoot(TILE, 1/60);
assert.equal(mootHits[0][0], 18, 'close contact uses base damage');
assert.equal(mootHits[0][3], 450, 'close contact uses base knockback');
assert.equal(mootHits[0][4].tag, 'blunt');
assert.equal(mootHits[0][4].animalAttackId, 'mootCharge', 'contact uses Running Charge mastery identity');
const farCharge = runMoot(TILE * 6, 1/60);
assert(farCharge.secondStep > farCharge.firstStep, 'running charge accelerates');
assert(mootHits[1][0] > mootHits[0][0] && mootHits[1][3] > mootHits[0][3], 'longer travel increases damage and knockback');
assert(mootHits[1][0] <= 54 && mootHits[1][3] <= 1125);
const slowerFrames = runMoot(TILE * 6, 1/30);
assert(Math.abs(slowerFrames.runner.x - farCharge.runner.x) <= TILE * .21, 'frame rate changes travel only within the bounded contact substep');
assert(Math.abs(mootHits[2][0] - mootHits[1][0]) < 1.5, 'damage remains stable across frame rates');
const wallCharge = runMoot(TILE * 6, 1/60, TILE);
assert(wallCharge.runner.x <= TILE);
assert.equal(mootHits.length, 3, 'blocked charge cannot damage a distant target');
sandbox.window.Combat.deps.canOccupyAt = () => true;

// Actual herd charge: a closer player and herd mate must not intercept the committed strike.
const herdVictim = { ...target, x:TILE*5, y:0, health:60, herdKey:'opposing' };
const herdMoot = { ...moot, x:0, y:0, stamina:100, health:100, herdKey:'moot', attackCooldownT:0, _animalAttack:null, def:{...moot.def,attacks:['mootCharge']} };
const friendly = { ...herdVictim, x:TILE, herdKey:'moot' };
const unrelatedPlayer = { ...target, x:TILE, isPlayer:true };
const factionHits = [];
sandbox.window.SharedHerdCombat = { fighting: c => c === herdMoot };
sandbox.window.Combat.deps.players = [unrelatedPlayer];
sandbox.window.Combat.deps.hostileObjects = new Set([herdMoot,herdVictim,friendly]);
sandbox.window.Combat.deps.companionObjects = [];
sandbox.window.Combat.deps.damageCreature = (...args) => factionHits.push(args);
assert(!attacks.tryWildlifeCharge(herdMoot,friendly,TILE),'cannot charge its own herd');
assert(attacks.tryWildlifeCharge(herdMoot,herdVictim,TILE*5),'commits at extended range');
assert.equal(herdMoot.stamina,90,'native cost paid once');
assert.equal(herdMoot._animalAttack.id,'mootCharge');
for(let i=0;i<240&&attacks.isBusy(herdMoot);i++)attacks.update(herdMoot,1/60);
assert.equal(factionHits.length,1);
assert.equal(factionHits[0][0],herdVictim);
assert.equal(factionHits[0][5].factionCombat,true);
assert.equal(factionHits[0][5].friendlyFire,true);
assert.equal(mootHits.length,3,'unrelated player never receives faction charge');
herdMoot.x=0;herdMoot.attackCooldownT=0;herdMoot.stamina=0;
assert(!attacks.tryWildlifeCharge(herdMoot,herdVictim,TILE*5),'unaffordable charge never commits');
herdMoot.stamina=100;
assert(attacks.tryWildlifeCharge(herdMoot,herdVictim,TILE*5));
herdVictim.areaId='other';
assert.equal(attacks.update(herdMoot,1/60),false,'cross-area target cancels charge');
assert(!attacks.isBusy(herdMoot));
assert.equal(factionHits.length,1);
assert(game.includes('tryWildlifeCharge?.(c,prey,pdist)'),'hostile AI starts the named attack');
assert(game.includes('c._voorgRearKickThreat || c._animalAttack?.ctx?.wildlifeTarget'),'patrol-chase preserves committed strikes');
// Native wildlife Pounce commits to an actual creature, not the unrelated player in its leap path.
const wildVictim = {...target, x:TILE*2, health:50, herdKey:'rival'};
const wildHunter = {...actor, isCompanion:false, creatureKey:'gar-wolf', x:0, y:0, stamina:100, maxStamina:100, herdKey:'pack', attackCooldownT:0, _animalAttack:null,
  def:{...actor.def, attacks:['pounce'], attackDamage:12}};
const wildlifeHits = []; // Capture the native skirmish authority, including named hit details.
sandbox.window.WildlifeSpawn = {applyWildlifeSkirmishDamage(...args){wildlifeHits.push(args);}};
sandbox.window.Combat.deps.players = [unrelatedPlayer];
assert(!attacks.tryWildlifePounce(wildHunter,{...wildVictim,herdKey:'pack'},TILE*2,TILE*3),'same herd cannot be targeted');
assert(!attacks.tryWildlifePounce(wildHunter,wildVictim,TILE*4,TILE*3),'outside authored reach cannot commit');
wildHunter.stamina=0;
assert(!attacks.tryWildlifePounce(wildHunter,wildVictim,TILE*2,TILE*3),'cannot commit without full stamina payment');
wildHunter.stamina=100;
assert(attacks.tryWildlifePounce(wildHunter,wildVictim,TILE*2,TILE*3));
assert.equal(wildHunter._animalAttack.state.targets.length,1);
assert.equal(wildHunter._animalAttack.state.targets[0].ref,wildVictim);
assert(wildHunter.stamina<90,'native extra pounce cost is funded as well as base');
for(let i=0;i<240&&attacks.isBusy(wildHunter);i++)attacks.update(wildHunter,1/60);
assert.equal(wildlifeHits.length,1);
assert.equal(wildlifeHits[0][1],wildVictim);
assert.equal(wildlifeHits[0][2],12);
assert.equal(wildlifeHits[0][3].options.tag,'sharp');
assert.equal(mootHits.length,3,'wildlife Pounce never damages an unrelated player');
wildHunter.x=0;wildHunter.attackCooldownT=0;wildHunter.stamina=100;
assert(attacks.tryWildlifePounce(wildHunter,wildVictim,TILE*2,TILE*3));
wildVictim.areaId='other';
assert.equal(attacks.update(wildHunter,1/60),false,'cross-area Pounce cancels');
assert.equal(wildlifeHits.length,1);
assert(game.includes('tryWildlifePounce?.(c,prey,pdist,creatureAimColliderReachPx(c))'),'actual patrol-chase invokes native Pounce');
// Native non-Moot Guard Charge also uses the intended wildlife damage owner.
const ordinaryCharge={...wildHunter,x:0,y:0,stamina:100,attackCooldownT:0,_animalAttack:null,def:{...wildHunter.def,attacks:['guardCharge'],guardChargeDamage:7}};
const chargeVictim={...wildVictim,areaId:'cliffs',x:TILE*.7};
assert(attacks.tryWildlifeCharge(ordinaryCharge,chargeVictim,TILE*.7));
for(let i=0;i<60&&attacks.isBusy(ordinaryCharge);i++)attacks.update(ordinaryCharge,1/60);
assert.equal(wildlifeHits.length,2);
assert.equal(wildlifeHits[1][1],chargeVictim);
assert.equal(wildlifeHits[1][2],7);
const signed={...wildHunter,x:0,y:0,stamina:100,attackCooldownT:0,_animalAttack:null,def:{...wildHunter.def,attacks:['causticPellet']}};
let selected=null; // Verify selection, committed context and native cost without loading browser-only particle modules here.
attacks.register('causticPellet',{start(c,state,ctx){selected=ctx;},update(){return false;}});
assert(attacks.tryWildlifeSignature(signed,chargeVictim,TILE*6,TILE));
assert.equal(selected.target,chargeVictim);assert.equal(selected.wildlifeTarget,true);assert.equal(signed.stamina,90);
attacks.cancel(signed);
signed.attackCooldownT=0;
assert(!attacks.tryWildlifeSignature(signed,chargeVictim,TILE*8,TILE));
assert(game.includes('tryWildlifeSignature?.(c,prey,pdist,creatureAimColliderReachPx(c))'));

// Run the actual hostile pursuit adapter: ordinary movement must not consume the native charge or glue the animal to the target.
const pursuitStart = game.indexOf('      function runningChargeCanCommit(');
const pursuitEnd = game.indexOf('      function moveCreatureToward(', pursuitStart);
assert(pursuitStart >= 0 && pursuitEnd > pursuitStart);
const moves = []; // Record actual destinations and distinguish local retreat from ordinary navigation.
const pursue = (c,x,y,speed,dt,opts) => { moves.push({x,y,speed,opts}); return true; };
Object.assign(sandbox, {moveCreatureToward:pursue,travelCreatureToward:pursue});
vm.runInContext(game.slice(pursuitStart,pursuitEnd),sandbox);
const pursuer = {...moot, facing:0, stamina:100, attackCooldownT:0, def:{...moot.def, moveSpeed:100}};
const chase = (distance, cooldown, stamina=100, travel=false) => {
  pursuer.attackCooldownT=cooldown; pursuer.stamina=stamina; moves.length=0;
  return sandbox.moveRunningChargePursuit(pursuer,{x:distance,y:0},Math.abs(distance),1/60,travel);
};
assert.equal(chase(TILE*6,0),false,'in-range charge must commit without ordinary approach');
assert.equal(moves.length,0);
assert.equal(chase(TILE*8,0),true,'out-of-range target gets a separated approach point');
assert.equal(moves[0].x,TILE*4);
assert.equal(chase(TILE*.5,1),true,'cooldown retreats instead of following the player');
assert(moves[0].x<0);
assert.equal(chase(TILE*.5,0,0,true),true,'exhausted herd fighter also backs away');
assert(moves[0].x<0);
assert.equal(chase(0,0),true,'coincident centers have a deterministic escape');
assert(Number.isFinite(moves[0].x)&&moves[0].x<0);
assert.equal(sandbox.runningChargeCanCommit(pursuer,0),false,'cannot commit while stacked');
assert.equal(sandbox.runningChargeCanCommit(pursuer,TILE),true);
pursuer._mootChargeNeedsSpace=true;
assert.equal(sandbox.runningChargeCanCommit(pursuer,TILE),false,'recovery latch prevents immediate repeat charge after an interruption');
assert.equal(chase(TILE,0),true,'expired cooldown still backs away for a fresh run-up');
assert(moves[0].x<0);
assert.equal(sandbox.runningChargeCanCommit(pursuer,TILE*3),true,'sufficient separation permits another charge');
pursuer._mootChargeNeedsSpace=false;
sandbox.window.ResourceSystem.timedDebuffModifier=()=>2;
assert.equal(chase(TILE,0,15),true,'taxed charge must leave room until it can afford the actual cost');
delete sandbox.window.ResourceSystem.timedDebuffModifier;
pursuer.def.chaseSpeed=0;
assert.equal(chase(TILE*.5,0),false,'territorial warning remains stationary');
assert.equal(moves.length,0);
assert.equal(sandbox.moveRunningChargePursuit(actor,target,TILE*3,1/60),true,'ordinary creatures retain exact pursuit');
assert.equal(moves[0].x,target.x);
assert(game.includes('runningChargeCanCommit(c,pdist)&&window.Combat?.animalAttacks?.tryWildlifeCharge'));
assert(game.includes('runningChargeCanCommit(c, distToPlayer) && c.attackCooldownT'));
assert(game.includes('!def.acceleratingCharge && pdist <= triggerRangePx'),'Moot never substitutes a center-seeking basic skirmish strike while recovering');
assert(logs.some(e=>e[0].includes('[moot-charge]')&&e[0].includes('stopped: target')));
assert(logs.some(e=>e[0].includes('[moot-charge]')&&e[0].includes('stopped: blocked')));
assert.equal(farCharge.runner._mootChargeNeedsSpace,true,'successful charge requires new run-up');
assert.equal(wallCharge.runner._mootChargeNeedsSpace,true,'wall impact requires new run-up');
const dodger = {...target,x:TILE*5,y:0};
const dodged = {...moot, x:0,y:0, _animalAttack:null};
sandbox.window.Combat.deps.players=[dodger];
sandbox.window.Combat.deps.canOccupyAt=()=>true;
sandbox.window.Combat.meleeHit=(c,t,opts)=>Math.hypot(t.x-c.x,t.y-c.y)<=opts.rangePx;
const beforeDodgeHits=mootHits.length;
assert(attacks.start(dodged,'mootCharge',{target:dodger}));
attacks.update(dodged,1/60);
dodger.y=TILE*8;
for(let i=0;i<240&&attacks.isBusy(dodged);i++)attacks.update(dodged,1/60);
assert(!attacks.isBusy(dodged),'dodged charge finishes');
assert(Math.abs(dodged.x-TILE*5)<.001&&Math.abs(dodged.y)<.001,'dodged charge keeps its locked bearing');
assert.equal(mootHits.length,beforeDodgeHits,'dodging out of the trajectory avoids damage');
assert.equal(dodged._mootChargeNeedsSpace,true);
assert(attacks.start(dodged,'mootCharge',{target:dodger}));
attacks.cancel(dodged);
assert.equal(dodged._mootChargeNeedsSpace,true,'cancelled charge still needs separation');
const immobile={...moot, x:0,y:0,_animalAttack:null};
sandbox.window.Combat.deps.combatBurstSpeedScale=0;
assert(attacks.start(immobile,'mootCharge',{target:dodger}));
assert.equal(attacks.update(immobile,1/60),false,'zero burst speed cannot strand an active charge');
assert(!attacks.isBusy(immobile));
delete sandbox.window.Combat.deps.combatBurstSpeedScale;

// Ordinary Moot Guard Charge is still a distinct short knockback-only move.
const guardMoot={...moot,isCompanion:false,x:0,y:0,_animalAttack:null};
const guardVictim={...target,x:TILE,y:0};
sandbox.window.Combat.deps.players=[guardVictim];
assert(attacks.start(guardMoot,'guardCharge',{target:guardVictim}));
assert.equal(guardMoot._animalAttack.state.acceleratingCharge,false);
attacks.update(guardMoot,1/60);
assert.equal(mootHits.at(-1)[0],0,'ordinary Moot guard charge is knockback-only');
assert.equal(mootHits.at(-1)[4].animalAttackId,'guardCharge');
attacks.cancel(guardMoot);
assert(!attacks.start(actor,'mootCharge',{target}),'other species cannot start the Moot signature');
const owner=sandbox.window.Combat.deps.player;
const furiousMoot={...moot,isCompanion:true,stableRole:'companion',master:owner,x:0,y:0,stamina:0,attackCooldownT:3,afflictions:{furiousStamina:10},_animalAttack:null,def:{...moot.def,attacks:['mootCharge']}};
sandbox.window.ResourceSystem.removeAffliction=(c,id,cost)=>{const paid=Math.min(c.afflictions[id]||0,cost);c.afflictions[id]-=paid;return paid;};
assert.equal(attacks.mostExpensiveCompanionSpecial(furiousMoot,{target:guardVictim}).id,'mootCharge');
assert(attacks.startFuriousSpecial(furiousMoot,{target:guardVictim}));
assert.equal(furiousMoot._animalAttack.id,'mootCharge');
assert.equal(furiousMoot._animalAttack.state.acceleratingCharge,true);
assert.equal(furiousMoot.stamina,0);
assert(furiousMoot.afflictions.furiousStamina<10&&furiousMoot.afflictions.furiousStamina>0,'each Furious point pays three Stamina of the special');
attacks.cancel(furiousMoot);
assert.equal(furiousMoot.attackCooldownT,3);
console.log('Shared companion weapon-speed engagement, attack lifecycle, mobile debug and collision passed.');
