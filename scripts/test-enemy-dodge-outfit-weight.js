#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let now = 1000; // Deterministic performance clock used for enemy iframe assertions.
let activeThreat = null; // Current player windup returned to the enemy dodge controller.
let originalInitDeps = null; // Confirms the BanditCombat initialization wrapper preserves dependencies.
let observedMoveSpeed = null; // Captures the weight-adjusted speed seen inside the original enemy AI.
const dodgeVoices = []; // Captures successful enemy dodge vocal triggers.
let staminaSpent = 0; // Captures the real shared ResourceSystem dodge cost.

const player = { x: 0, y: 0, angle: 0, health: 100 }; // Player attacker used by threat cone calculations.
const hostileObjects = new Set(); // Live collection exposed through mobile-friendly dodge diagnostics.
const BanditCombat = {
  init(injected) { originalInitDeps = injected; return 'initialized'; },
  async makeEntity() {
    return {
      id: 'bandit-test', isBandit: true, banditRank: 'captain', health: 100,
      x: 70, y: 0, stamina: 100, maxStamina: 100, facing: Math.PI,
      def: { moveSpeed: 100, chaseSpeed: 200 },
      avatarRef: { group: { rotation: { z: 0 } } },
      rosterRecord: {
        equippedCosmetics: ['tankan_bodywrap', 'fine_hood', 'bandolier1'],
        cosmeticSlots: { tankan_bodywrap: 'overwear', fine_hood: 'hood', bandolier1: 'torso' },
      },
    };
  },
  updateCombatAI(entity) {
    observedMoveSpeed = { move: entity.def.moveSpeed, chase: entity.def.chaseSpeed };
    return { aimAngle: entity.facing, moving: true };
  },
};

function stats(weight) {
  return {
    weightUnits: weight,
    damageTakenMul: Math.max(0.45, 1 - weight * 0.025),
    footingTakenMul: Math.max(0.35, 1 - weight * 0.035),
    dodgeEfficacy: Math.max(0.5, 1 - weight * 0.025),
    combatMoveMul: Math.max(0.65, 1 - weight * 0.018),
  };
}

const ClothingWeavingSystem = {
  outfitItemsFromRoster(roster) { return roster.equippedCosmetics.map(cosmeticId => ({ cosmeticId, slot: roster.cosmeticSlots[cosmeticId] })); },
  totalOutfitWeight(items) { return items.reduce((sum, item) => sum + ({ overwear: 4, hood: 2 }[item.slot] || 0), 0); },
  armorStats: stats,
  armorStatsForEntity(entity) { return stats(entity.outfitWeightUnits || 0); },
};

const Combat = {
  currentPlayerMeleeThreat() { return activeThreat; },
  // Bind the real shared stagger implementation below, retaining this fixture's threat provider.
};

const ResourceSystem = {
  spendStamina(_entity, amount) { staminaSpent += amount; return { spent: amount, excess: 0 }; },
};

const windowStub = { BanditCombat, ClothingWeavingSystem, Combat, ResourceSystem, CombatVocalizations: { playDodge: entity => dodgeVoices.push(entity) } };
const context = vm.createContext({ window: windowStub, performance: { now: () => now }, Date, Math, console });
const coreSource = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8');
const coreContext = vm.createContext({window:windowStub,performance:{now:()=>now},THREE:{MathUtils:{degToRad:d=>d*Math.PI/180}},console});
vm.runInContext(coreSource.slice(0,coreSource.indexOf("\n})();")+6), coreContext); // Load the real combat owner without its later resource extensions.
const realCombat=windowStub.Combat;
realCombat.init({player});
Object.assign(Combat,{isStaggered:realCombat.isStaggered,beginStagger:realCombat.beginStagger,dodgeStaminaCost:realCombat.dodgeStaminaCost,escapeStaggerWithDodge:realCombat.escapeStaggerWithDodge});
windowStub.Combat=Combat;
vm.runInContext(fs.readFileSync('docs/js/combat/combat-enemy-dodge.js', 'utf8'), context, { filename: 'combat-enemy-dodge.js' });

const deps = {
  TILE: 64,
  hostileObjects,
  rnd: () => 0,
  canOccupyAt: () => true,
  sweptMove(_x, _y, desiredX, desiredY) { return { x: desiredX, y: desiredY }; },
  tickCreatureFootsteps() {},
}; // Minimal real BanditCombat dependency surface consumed by the decoupled controller.
assert.equal(windowStub.BanditCombat.init(deps), 'initialized');
assert.equal(originalInitDeps, deps, 'enemy dodge wrapper preserves BanditCombat.init arguments and return value');

(async () => {
  const enemy = await windowStub.BanditCombat.makeEntity(); // Entity receives immutable spawn-time outfit profiling.
  hostileObjects.add(enemy);
  assert.equal(enemy.outfitWeightUnits, 6, 'bandolier is ignored while bodywrap and hood total six units');
  assert.equal(enemy._usesOutfitWeight, true, 'enemy is opted into the same ResourceSystem armor hooks as the player');
  assert.equal(enemy.outfitArmorStats.dodgeEfficacy, 0.85);

  const dodge = windowStub.EnemyDodge;
  assert.equal(dodge.dodgeChance(enemy, player), .35, 'captain frontal chance is halved');
  enemy.facing = Math.PI / 2;
  assert(Math.abs(dodge.dodgeChance(enemy, player) - .0875) < 1e-12, 'side attack has one quarter of the frontal chance');
  enemy.facing = 0;
  assert.equal(dodge.dodgeChance(enemy, player), 0, 'rear attack cannot be anticipated');
  enemy.facing = Math.PI;
  windowStub.VeteranWildlife = {valid: v => v};
  assert.equal(dodge.dodgeChance({ ...enemy, veteran: {rank:1}}, player), .275);
  delete windowStub.VeteranWildlife;

  windowStub.EnemyDodge.applyConfig({
    chanceByRank: { grunt: 1, lieutenant: 1, captain: 1 },
    reactionDelayS: 0,
    reactionSByRank: { grunt: 0, flasker: 0, lieutenant: 0, captain: 0 }, // Warning-time gating is covered by test-attack-commit.js.
    fullWindowS: 0.01,
    windowChanceMul: 1,
    maxChance: 1,
    cooldownS: 1,
    staminaCost: 18,
    speedPxS: 100,
    durationS: 0.2,
    iframeMs: 400,
    lungeThreatFraction: 1,
    reachPaddingTiles: 0,
  });
  activeThreat = {
    id: 1, attacker: player, rangePx: 100, halfConeRad: Math.PI / 4,
    lungePx: 0, yaw: 0, timeToImpactS: 0.2, source: 'Forehand Swing',
  }; // A genuine player windup whose cone currently contains this enemy.

  Combat.beginStagger(enemy, 'front', .075);
  enemy.knockbackT=.05;enemy.knockbackVX=20;enemy.knockbackVY=0;
  const start = windowStub.BanditCombat.updateCombatAI(enemy, .016, player, 70);
  assert.equal(Combat.isStaggered(enemy),false,'an accepted roll clears a standing stagger before natural recovery');
  assert.equal(enemy.knockbackT,0,'accepted escape relinquishes standing shove movement');
  assert.equal(dodge.debugSnapshot().lastEvent.escapedStagger,true);
  assert.equal(dodge.debugSnapshot().lastEvent.threat,'stagger-escape');
  assert.equal(start.moving, true);
  assert.equal(enemy.dodging, true);
  assert.deepEqual(dodgeVoices, [enemy], 'successful enemy dodge vocalizes exactly once');
  assert.equal(staminaSpent, 36, 'escaping stagger spends twice the configured dodge cost');
  assert.equal(dodge.debugSnapshot().lastEvent.dodgeCost,36);
  assert(Math.abs(enemy.dodgeT - 0.17) < 1e-12, 'six weight units reduce enemy dodge duration/travel to 85%');
  assert.equal(enemy.invulnUntil, now + 340, 'enemy iframe duration uses the same 85% outfit efficacy');

  const before = { x: enemy.x, y: enemy.y }; // Starting position used to verify the next frame travels laterally.
  windowStub.BanditCombat.updateCombatAI(enemy, 0.1, player, 70);
  assert(Math.abs(enemy.x - before.x) < 1e-9, 'enemy dodge is perpendicular rather than retreating straight backward when a side lane is clear');
  assert(Math.abs(enemy.y - before.y) > 9.9, 'enemy dodge performs real swept movement');

  while (enemy.dodging) windowStub.BanditCombat.updateCombatAI(enemy, 0.1, player, 70);
  assert(Math.abs(Math.hypot(enemy.x-before.x, enemy.y-before.y)-17)<1e-9, 'the final partial frame must not extend a dodge beyond its authored duration');
  assert.equal(dodgeVoices.length, 1, 'continued enemy dodge movement does not repeat its utterance');
  assert.equal(enemy.avatarRef.group.rotation.z, 0, 'roll presentation resets exactly when dodge movement ends');
  activeThreat = null;
  enemy._enemyDodgeCooldownT = 0;
  windowStub.BanditCombat.updateCombatAI(enemy, 0.016, player, 70);
  assert(Math.abs(observedMoveSpeed.move - 89.2) < 1e-9, 'original melee AI sees outfit-weighted combat movement speed');
  assert(Math.abs(observedMoveSpeed.chase - 178.4) < 1e-9, 'original ranged/chase AI sees outfit-weighted chase speed');
  assert.equal(enemy.def.moveSpeed, 100, 'authored movement speed is restored after the wrapped frame');
  assert.equal(enemy.def.chaseSpeed, 200, 'authored chase speed cannot compound across frames');

  // Ordinary NPC dodge still costs 18; a staggered NPC with only 18 cannot escape.
  const ordinary=await windowStub.BanditCombat.makeEntity();
  activeThreat={id:90,attacker:player,rangePx:100,halfConeRad:Math.PI/4,yaw:0,timeToImpactS:.2};
  const beforeOrdinary=staminaSpent; // Compare one accepted normal roll against the doubled escape payment.
  assert(dodge.update(ordinary,.016,player).handled);
  assert.equal(staminaSpent-beforeOrdinary,18);
  dodge.cancel(ordinary);
  const short=await windowStub.BanditCombat.makeEntity();
  short.stamina=35;
  Combat.beginStagger(short,'front',.075);
  const beforeShort=staminaSpent; // Failed affordability must not spend any stamina or clear the stagger.
  assert.equal(dodge.update(short,.016,player),null);
  assert(Combat.isStaggered(short));
  assert.equal(staminaSpent,beforeShort);
  short.stamina=36;
  assert(dodge.update(short,.016,player).handled);
  assert.equal(staminaSpent-beforeShort,36);
  dodge.cancel(short);
  activeThreat=null;

  // A standing player uses the same settlement path, but downed/prone or
  // ledge-falling actors cannot use it to cancel physical recovery.
  Combat.beginStagger(player,'front',.075);player.knockbackT=.1;
  assert.equal(Combat.dodgeStaminaCost(player,18),36);
  assert(Combat.escapeStaggerWithDodge(player));assert(!Combat.isStaggered(player));assert.equal(player.knockbackT,0);
  Combat.beginStagger(player,'front',.075);player.prone=true;
  assert.equal(Combat.dodgeStaminaCost(player,18),18);
  assert.equal(Combat.escapeStaggerWithDodge(player),false);player.prone=false;
  player._knockbackLedgeFall=true;assert.equal(Combat.escapeStaggerWithDodge(player),false);delete player._knockbackLedgeFall;
  const priorDodgeVoices = dodgeVoices.length; // Held-charge preparation is an active melee pose, not a new opportunity for a dodge roll.
  const priorStaminaSpent = staminaSpent;
  enemy._banditPreparedCharge = { target: player, t: 0.25, duration: 0.6, action: { windupS: 0.6 } };
  activeThreat = { id: 100, attacker: player, rangePx: 500, halfConeRad: Math.PI, lungePx: 0, yaw: 0, timeToImpactS: 0.2, source: 'charged-preview-test' };
  windowStub.BanditCombat.updateCombatAI(enemy, 0.016, player, 70);
  assert.equal(enemy.dodging, false, 'a readied heavy attack cannot be interrupted by an unrelated new dodge');
  assert(enemy._enemyDodgePending == null, 'holding a charge cannot queue a delayed dodge that fires upon release'); // Null and undefined both mean no pending dodge.
  assert.equal(dodgeVoices.length, priorDodgeVoices, 'preparation did not trigger another evasion vocal');
  assert.equal(staminaSpent, priorStaminaSpent, 'preparation cannot secretly spend dodge stamina');
  enemy._banditPreparedCharge = null;
  activeThreat = null;

  // Actual compositor owns the world-space dodge intent. A 90-degree
  // hallucination turns the normal lateral escape into a horizontal one.
  vm.runInContext(fs.readFileSync('docs/js/combat/resource-system.js', 'utf8'), context);
  windowStub.FeyIllusions = { movementRotationRad: () => Math.PI/2 };
  const confused = await windowStub.BanditCombat.makeEntity();
  Object.assign(confused, { maxHealth:100, footing:100, maxFooting:100 });
  windowStub.ResourceSystem.initEntity(confused);
  activeThreat = { id: 1, attacker: player, rangePx: 100, halfConeRad: Math.PI/4, yaw: 0, timeToImpactS:.2 };
  windowStub.BanditCombat.updateCombatAI(confused, .016, player, 70);
  assert.equal(confused.dodging, true);
  assert(Math.abs(confused.dodgeDirY)<1e-9 && Math.abs(confused.dodgeDirX)>0.99, 'Demented rotates the committed enemy dodge direction exactly once');
  const confusedStart = { x:confused.x, y:confused.y };
  windowStub.BanditCombat.updateCombatAI(confused, .1, player, 70);
  assert(Math.abs(confused.y-confusedStart.y)<1e-9 && Math.abs(confused.x-confusedStart.x)>9.9, 'actual dodge follows the same rotated direction as its preview');
  windowStub.EnemyDodge.cancel(confused);
  activeThreat = null;
  delete windowStub.FeyIllusions;

  const noEscape=await windowStub.BanditCombat.makeEntity();
  windowStub.EnemyDodge.applyConfig({chanceByRank:{captain:0}});
  Combat.beginStagger(noEscape,'front',.075);
  assert.equal(dodge.update(noEscape,.016,player),null);
  windowStub.EnemyDodge.applyConfig({chanceByRank:{captain:1}});
  assert.equal(dodge.update(noEscape,.016,player),null,'declined escape does not reroll every frame');
  Combat.beginStagger(noEscape,'front',.075);noEscape.prone=true;
  assert.equal(dodge.update(noEscape,.016,player),null,'prone cannot escape by moving dodge');
  noEscape.prone=false;noEscape._knockbackLedgeFall=true;
  assert.equal(dodge.update(noEscape,.016,player),null,'ledge falls cannot escape');
  const offAxis = windowStub.EnemyDodge.threatStatus(enemy, { id: 2, attacker: player, rangePx: 200, halfConeRad: 0.2, yaw: Math.PI, lungePx: 0 }); // Opposite-facing attack must not trigger psychic evasion.
  assert.equal(offAxis.exposed, false);
  assert.equal(windowStub.EnemyDodge.debugSnapshot().enemies[0].weightUnits, 6, 'mobile diagnostic exposes each enemy outfit and armor result');

  // Ground animal rolls must restore their own Euler order and survive zero-delta frames.
  const animal={id:'wolf',health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100,x:70,y:0,facing:Math.PI,avatarRef:{group:{rotation:{x:0,z:0,order:'XYZ'}}}};
  windowStub.ResourceSystem.initEntity(animal);
  activeThreat={id:200,attacker:player,rangePx:100,halfConeRad:1,yaw:0,timeToImpactS:0.2};
  assert(windowStub.EnemyDodge.update(animal,.016,player).handled);
  assert.equal(animal.avatarRef.group.rotation.order,'YXZ');
  assert(!animal._usesOutfitWeight);
  windowStub.EnemyDodge.update(animal,0,player);
  assert(animal.dodging,'zero-delta frames cannot prematurely finish a roll');
  windowStub.EnemyDodge.update(animal,.05,player);
  assert(animal.avatarRef.group.rotation.x>0);
  animal.prone=true;
  windowStub.EnemyDodge.update(animal,.01,player);
  assert(!animal.dodging);
  assert.equal(animal.avatarRef.group.rotation.x,0);
  assert.equal(animal.avatarRef.group.rotation.order,'XYZ');
  activeThreat=null;

  // A burning combatant rolls with no attacker at all, off the burning ground, and sheds the fire.
  let burning = 20;
  windowStub.ResourceSystem.getAffliction = (_entity, id) => id === 'burningHealth' ? burning : 0;
  windowStub.KnockbackCollisionImpact = { coolBurningOnDodge() { burning -= 12; } };
  windowStub.PersistentGroundFire = { intersects: (_area, x) => x >= 70 / 64 - 1e-9 }; // Only ground to the west is clear.
  const alight = { id: 'burning-wolf', health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100, x: 70, y: 0, facing: 0 };
  windowStub.ResourceSystem.initEntity(alight);
  windowStub.EnemyDodge.applyConfig({ reactionSByRank: { grunt: 0.3 } });
  assert.equal(windowStub.EnemyDodge.update(alight, 0.1, null, false), null, 'catching fire is not answered instantly');
  assert(windowStub.EnemyDodge.update(alight, 0.25, null, false)?.handled, 'fire alone starts a roll');
  assert(alight.dodgeDirX < 0, 'the roll leaves the burning ground');
  assert.equal(burning, 8);
  windowStub.EnemyDodge.cancel(alight);
  burning = 4;
  alight._enemyDodgeCooldownT = 0;
  assert.equal(windowStub.EnemyDodge.update(alight, 1, null, false), null, 'a small burn is ignored');
  burning = 20; alight.stamina = 0;
  assert.equal(windowStub.EnemyDodge.update(alight, 1, null, false), null, 'no Stamina, no roll');

  const core = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8'); // Verifies the shared active-windup registry remains the authority.
  assert.match(core, /currentPlayerMeleeThreat/);
  for (const file of ['combat-combo.js', 'combat-quickattacks.js', 'combat-flurry.js', 'combat-charged-breaker.js', 'combat-counter-shield.js']) {
    const source = fs.readFileSync(`docs/js/combat/${file}`, 'utf8'); // Every damaging player melee family must publish threat geometry.
    assert.match(source, /playerMeleeThreat\(/, `${file} publishes its real cone and range to enemy dodge AI`);
  }
  const game = fs.readFileSync('docs/game.js', 'utf8'); // Direct hit rejection must happen before all damage/Footing/affliction effects.
  assert.match(game, /invulnUntil[\s\S]{0,180}ignoreDodge[\s\S]{0,180}return false/);
  const combatLog = fs.readFileSync('docs/js/bandit-combat-log.js', 'utf8'); // In-page Testing Arena copy log is the mobile-friendly validation surface.
  for (const field of ['weight=', 'defMul=', 'footMul=', 'moveMul=', 'dodgeEff=', 'dodging=', 'dodgeT=', 'dodgeCdT=']) {
    assert.match(combatLog, new RegExp(field), `combat log exposes ${field} for device testing`);
  }

  console.log('enemy dodge and shared outfit-weight combat checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
