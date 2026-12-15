'use strict';

// Regression coverage for the 2026-09-26 combat review:
//   - a creature killed mid-windup can no longer land its staged strike
//   - player projectiles hit hostiles that have no id
//   - EnemySearchAI (extracted from game.js) keeps its search sweep behavior
//   - the melee reticle skips collider tests for out-of-reach hostiles

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = path => fs.readFileSync(path, 'utf8');
const game = read('docs/game.js');
const core = read('docs/js/combat/combat-core.js');
const ranged = read('docs/js/combat/ranged-weapons.js');
const nv = read('docs/js/nearby-volume-collision.js');
const reticle = read('docs/js/combat/melee-hud-reticle.js');
const dodge = read('docs/js/combat/combat-enemy-dodge.js');
const enemySearch = read('docs/js/combat/enemy-search-ai.js');
const html = require('./classic-script-group-index.js').expandClassicScriptGroups();

const MathUtils = {
  degToRad: degrees => degrees * Math.PI / 180,
  radToDeg: radians => radians * 180 / Math.PI,
  clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
  lerp: (from, to, amount) => from + (to - from) * amount,
};

// ── Staged strikes are cancelled per attacker ─────────────────────────
const coreRuntime = { window: {}, performance: { now: () => 1000 }, THREE: { MathUtils } };
vm.runInNewContext(core, coreRuntime);
const Combat = coreRuntime.window.Combat;
Combat.init({ player: {} });
const bandit = { id: 'bandit' };
const other = { id: 'other' };
let banditStrikes = 0, otherStrikes = 0, banditCancels = 0;
Combat.beginStagedAction({ windupS: 0.2, strikeS: 0.1, data: { isBandit: true, attacker: bandit }, onStrike: () => { banditStrikes++; }, onCancel: () => { banditCancels++; } });
Combat.beginStagedAction({ windupS: 0.2, strikeS: 0.1, data: { isBandit: true, attacker: bandit }, onStrike: () => { banditStrikes++; } }); // Riposte-style action not stored on the bandit.
Combat.beginStagedAction({ windupS: 0.2, strikeS: 0.1, data: { isBandit: true, attacker: other }, onStrike: () => { otherStrikes++; } });
Combat.cancelStagedForAttacker(bandit);
Combat.update(0.5);
assert.equal(banditStrikes, 0, 'a dead attacker never fires its in-flight staged strikes');
assert.equal(banditCancels, 1, 'cancelled staged actions still run their own cleanup');
assert.equal(otherStrikes, 1, 'other attackers keep their staged strikes');

const deathFn = game.slice(game.indexOf('function transitionCreatureToDeath('), game.indexOf('function damageCreature('));
assert.match(deathFn, /cancelStagedForAttacker\?\.\(c\)/, 'death cancels staged bandit actions and ripostes');
assert.match(deathFn, /telegraph\?\.cancel\?\.\(c\)/, 'death cancels the generic bite telegraph');
assert.match(deathFn, /animalAttacks\?\.cancel\?\.\(c\)/, 'death cancels named animal attacks');
assert.match(deathFn, /EnemyDodge\?\.cancel\?\.\(c\)/, 'death ends any in-flight dodge roll');

// ── Enemy dodge cancel ────────────────────────────────────────────────
assert.match(dodge, /function cancel\(entity\)[\s\S]{0,200}finishDodge\(entity\)/, 'EnemyDodge.cancel finishes an active roll');
assert.match(dodge, /threatStatus, cancel, debugSnapshot/, 'EnemyDodge exposes cancel');
// Exercise the live routing seam: an active roll leaves chase without freezing.
const routeStart = game.indexOf('const dodgeInFlight =');
const routeEnd = game.indexOf('if (dodgeResult?.handled)', routeStart);
assert(routeStart >= 0 && routeEnd > routeStart);
const routeDodge = vm.runInNewContext(`(c, window, landing) => {
  const jugEscape = landing, entityDt = .05, targetPlayer = {}, distToPlayer = 100, TILE = 64, visuallyLodSleeping = false;
  ${game.slice(routeStart, routeEnd)}
  return dodgeResult;
}`);
const dodgeActor = {isBandit:true,state:'patrol',_enemyDodge:{}};
let dodgeUpdates = 0, dodgeCancels = 0;
const routingWindow = { EnemyDodge: {
  update(actor, dt, target, allowNewThreat) {
    assert.equal(actor,dodgeActor);
    assert.equal(allowNewThreat,false,'patrol may finish a committed roll, not begin a threat dodge');
    dodgeUpdates++;
    return {handled:true};
  },
  cancel(actor) { assert.equal(actor,dodgeActor); dodgeCancels++; },
} };
assert.equal(routeDodge(dodgeActor,routingWindow,false).handled,true);
assert.equal(routeDodge(dodgeActor,routingWindow,true),null,'a forced escape must own movement');
assert.equal(dodgeUpdates,1,'a committed dodge continues immediately after chase ends');
assert.equal(dodgeCancels,1,'a forced movement takeover still cancels the active roll');

// ── Projectile exclusion no longer drops id-less hostiles ─────────────
assert.doesNotMatch(ranged, /c\.id === exclude\?\.id/, 'a null exclude no longer matches every hostile without an id');
assert.match(ranged, /exclude && c\.id != null && c\.id === exclude\.id/, 'owner exclusion still matches by id');

// ── Melee reticle out-of-reach prefilter ──────────────────────────────
assert.match(reticle, /const outOfReach = Math\.hypot\(closest\.x - origin\.x, closest\.z - origin\.z\) > maxReachWorld;/, 'reticle computes horizontal reach before collider tests');
assert.match(reticle, /if \(outOfReach \|\| !profile\.attackId/, 'out-of-reach hostiles skip meleeHit');

// ── EnemySearchAI extraction ──────────────────────────────────────────
assert.match(game, /= window\.EnemySearchAI;/, 'game.js consumes the extracted enemy search module');
assert.match(game, /lineOfSightBlocker: c\._enemyVisibilityLosDebug[\s\S]{0,180}kind: c\._enemyVisibilityLosDebug\.kind/, 'mobile combat diagnostics identify the obstacle that blocked sight');
assert.match(ranged, /losTerrainStepTiles: 0\.25/, 'NPC sight samples terrain finely enough to catch narrow wall crossings');
assert.match(ranged, /InteriorDoorTiles\?\.blocksBox\?\.\(deps\.getCurrentArea\(\)/, 'closed interior doors block NPC line of sight even though they are separate from terrain tiles');
assert.match(ranged, /function engagementRangePx\(itemKey\)[\s\S]{0,220}RANGE_FALLOFF_DISTANCE_MULTIPLIER/, "ranged engagement radius follows the projectile's actual maximum travel distance");
assert.match(ranged, /function rangedAttackRadiusPx\(entity\)[\s\S]{0,260}rangedAttackRadiusPx/, 'an enemy definition may reduce its ranged attack radius without exceeding projectile reach');
assert.match(ranged, /const ordinaryBandit = c\.enemyLoadoutKind\?\.startsWith\('bandit:'\) === true/, 'only ordinary bandits opt into the new ranged pursuit behavior');
assert.match(ranged, /if \(distToPlayer > maxRange\) \{\s*if \(!ordinaryBandit\) return \{ aimAngle, moving: false, handled: true, holdingRange: true \};\s*const moving = deps\.moveCreatureToward\(c, targetPlayer\.x, targetPlayer\.y, c\.def\.chaseSpeed, dt\)/, 'ordinary ranged bandits chase out-of-range enemies, while special ranged encounters retain their authored stand-ground behavior');
assert.match(ranged, /const result = computeBanditLos\(observer, target, \{ projectileRadiusPx: 0, losTerrainStepTiles: 0\.25 \}\)/, 'NPC perception uses the real terrain and cover segment test');
assert.match(ranged, /NearbyVolumeCollision\?\.segmentSightHit/, 'NPC sight uses the setting-independent semantic-cover query');
assert.match(nv, /function ensureCandidates\(forSight = false\)[\s\S]{0,260}if \(!deps \|\| \(!forSight && \(!options\.enabled \|\| !options\.projectiles\)\)\)/, 'sight candidate indexing bypasses projectile-only settings while ordinary projectile checks still respect them');
assert.match(ranged, /sceneGeometrySightBlock\(segment\)/, "NPC perception raycasts the active area's real opaque scene geometry");
assert.match(game, /getSightOccluders: enemySightOccluders/, 'game supplies cached active-area wall and building meshes to NPC sight');
assert.match(enemySearch, /_enemyLastSeenX = target\.x[\s\S]{0,1400}_enemySearchLastKnownX = freshSighting \? c\._enemyLastSeenX/, 'search begins from a recently confirmed visible position (behavior covered by test-enemy-search-last-seen.js)');
assert.match(ranged, /hasLineOfSight,/, 'ranged collision exposes the shared geometric LOS check');
assert.doesNotMatch(game, /distToPlayer > def\.leashRangePx/, 'player distance alone cannot immediately break combat');
assert.match(game, /lastKnownDistance > TILE \* 0\.45[\s\S]{0,180}moveCreatureToward\(c, lastKnownX, lastKnownY, def\.chaseSpeed, entityDt\)/, 'searching hostiles navigate toward their last-known player position');
assert.doesNotMatch(game, /function (enemyCanSeeTarget|beginEnemySearch|updateEnemySearch|enemyAttackAlignment|enemyAttackBusy)\(/, 'no duplicate enemy search implementation remains in game.js');
const coreTag = html.indexOf('js/combat/combat-core.js?v=');
const searchTag = html.indexOf('js/combat/enemy-search-ai.js?v=');
const gameTag = html.indexOf('game.js?v=');
assert(coreTag > 0 && searchTag > coreTag && searchTag < gameTag, 'enemy-search-ai.js loads after combat-core.js and before game.js');

let inCone = false;
let lineOfSightClear = true;
let sightNow = 1000; // Drives real perception samples instead of assuming one geometry query per render frame.
const searchRuntime = {
  THREE: { MathUtils },
  performance: { now: () => sightNow },
  window: {
    FormatUtils: { clamp: MathUtils.clamp },
    Combat: { targetInsideAttackCone: () => inCone, postAttackTurnMultiplier: () => 1 },
    RangedWeapons: { hasLineOfSight: () => lineOfSightClear, rangedAttackRadiusPx: entity => entity.def.rangedWeaponKey ? 900 : 0 },
  },
};
vm.runInNewContext(enemySearch, searchRuntime);
const AI = searchRuntime.window.EnemySearchAI;
const hostile = { x: 0, y: 0, facing: 0, state: 'chase', def: { aggroRangePx: 500 } };
const target = { x: 0, y: -100, health: 50 };
inCone = true;
assert.equal(AI.enemyCanSeeTarget(hostile, target, 500), true, 'clear sight records the target position as last seen');
const rangedGuard = { x: 0, y: 0, facing: 0, def: { aggroRangePx: 500, rangedWeaponKey: 'crossbow' } };
const distantTarget = { x: 0, y: 700, health: 50 };
assert.equal(AI.enemyCanSeeTarget(rangedGuard, distantTarget, 500), true, 'ranged enemies acquire targets within weapon reach even beyond ordinary aggro range');
const meleeGuard = { x: 0, y: 0, facing: 0, def: { aggroRangePx: 500 } };
assert.equal(AI.enemyCanSeeTarget(meleeGuard, distantTarget, 500), false, 'melee enemies retain their ordinary aggro radius');
target.x = 25;
target.y = 100; // The player moves around the NPC to the opposite side after disappearing.
lineOfSightClear = false;
sightNow += 101; // The next 10 Hz geometry decision must observe the wall.
assert.equal(AI.enemyCanSeeTarget(hostile, target, 500), false, 'a wall blocks the next sight sample');
AI.beginEnemySearch(hostile, target);
assert.equal(hostile.state, 'searching');
assert.equal(hostile._enemySearchDirection, -1, 'first sweep follows the last visible side, not the hidden current side');
assert.equal(hostile._enemySearchLastKnownX, 0, 'search uses the last visible X, not the hidden live player X');
assert.equal(hostile._enemySearchLastKnownY, -100, 'search uses the last visible Y, not the hidden live player Y');
assert.equal(AI.ENEMY_SEARCH_DURATION_S, 8, 'search lasts long enough to pursue and investigate the last-known position');
target.x = 40;
AI.updateEnemySearch(hostile, 0.1, target);
assert.equal(hostile._enemySearchLastKnownX, 0, 'unseen player movement does not update the last-known position');
AI.updateEnemySearch(hostile, 0.1, target);
assert(hostile.facing < 0, 'search sweep rotates toward the last-seen side');
inCone = true;
lineOfSightClear = false;
AI.updateEnemySearch(hostile, 0.1, target);
assert.equal(hostile.state, 'searching', 'a wall still blocks reacquisition inside the facing cone');
lineOfSightClear = true;
sightNow += 101; // Reacquisition follows a fresh geometry sample.
AI.updateEnemySearch(hostile, 0.1, target);
assert.equal(hostile.state, 'chase', 'regaining geometric line of sight resumes the chase');
inCone = false;
AI.beginEnemySearch(hostile, target);
AI.updateEnemySearch(hostile, AI.ENEMY_SEARCH_DURATION_S + 0.01, target);
assert.equal(hostile.state, 'return', 'search gives up after its duration');
assert.equal(AI.enemyAttackBusy({ _banditLunging: true }), true);
assert.equal(AI.enemyAttackBusy({}), false);

console.log('combat review fixes: all checks passed');

let actionLocked = false; // Models bandaging starting during a player windup.
let lockedPlayerStrikes = 0; // Counts actual callbacks rather than source patterns.
coreRuntime.window.CharacterActionLocks = { isLocked: () => actionLocked };
Combat.beginStagedAction({ windupS:0.2, onStrike:()=>lockedPlayerStrikes++ });
actionLocked = true;
Combat.update(0.3);
assert.equal(lockedPlayerStrikes, 0, 'player windup cancels if bandaging acquires the action lock');
Combat.beginStagedAction({ windupS:0, onStrike:()=>lockedPlayerStrikes++ });
assert.equal(lockedPlayerStrikes, 0, 'zero-duration player actions also respect locks');
Combat.beginStagedAction({ windupS:0, data:{isBandit:true,attacker:bandit}, onStrike:()=>lockedPlayerStrikes++ });
assert.equal(lockedPlayerStrikes, 1, 'player bandaging never suppresses hostile attacks');

coreRuntime.window.BandageSystem = {cancel(reason){assert.equal(reason,'attack');actionLocked=false;}};
Combat.beginStagedAction({windupS:0,onStrike:()=>lockedPlayerStrikes++});
assert.equal(lockedPlayerStrikes,2,'a direct player attack interrupts bandaging and executes');

const rangedInterrupt = {window:{BandageSystem:{cancel(reason){assert.equal(reason,'attack');rangedInterrupt.locked=false;}},CharacterActionLocks:{isLocked:()=>rangedInterrupt.locked}},locked:true,defFor:()=>({label:'Crossbow',fireDurationS:.3,fireAtFrac:.5}),playerAction:null,isLoaded:()=>true,poseForAction:()=>({}),deps:{player:{},refreshActionBar(){}},lastEvent:null}; // Executes the real ranged start owner with its ordinary animation suppressed.
vm.createContext(rangedInterrupt);
vm.runInContext(ranged.slice(ranged.indexOf('  function startPlayerAction('),ranged.indexOf('  function restoreHeldThrownWeapon(')),rangedInterrupt);
assert.equal(rangedInterrupt.startPlayerAction('crossbow',{suppressVisual:true}),true,'ranged fire stops bandaging before checking action locks');
assert.equal(rangedInterrupt.playerAction.kind,'fire');
