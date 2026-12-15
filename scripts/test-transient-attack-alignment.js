'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = path => fs.readFileSync(path, 'utf8');
const game = read('docs/game.js');
const core = read('docs/js/combat/combat-core.js');
const enemySearch = read('docs/js/combat/enemy-search-ai.js'); // Enemy sight/search AI extracted from game.js.
const loader = read('docs/js/combat/combat-config-loader.js');
const input = read('docs/js/combat/combat-input.js');
const bandit = read('docs/js/combat/combat-bandit.js');
const indicator = read('docs/js/combat/quick-attack-bonus-indicator.js');
const html = read('docs/index.html');
const style = read('docs/style.css');
const bindings = read('docs/js/input-bindings.js');
const config = read('docs/config/scratchbones-config.js');
const attackValues = read('docs/config/combat/attack-values.json'); // Authored targeting policy validated separately from input configuration.

for (const path of [
  'docs/game.js',
  'docs/js/combat/combat-core.js',
  'docs/js/combat/combat-input.js',
  'docs/js/combat/combat-bandit.js',
  'docs/js/combat/quick-attack-bonus-indicator.js',
  'docs/js/input-bindings.js',
  'docs/js/arch-button-labels.js',
  'docs/js/action-arch-icons.js',
]) {
  new vm.Script(read(path), { filename: path });
}

assert.match(attackValues, /"attackAlignmentHalfConeDeg": 45/, 'shared attack/sight cone is configurable and defaults to ±45 degrees');
assert.match(attackValues, /"postAttackTurnMinMultiplier": 0\.06/, 'post-attack minimum turn speed is configurable');
assert.match(attackValues, /"playerAlignmentMinS": 0\.11[\s\S]*"playerAlignmentMaxS": 0\.22/, 'player alignment glide range is authored in combat config');
assert.match(core, /function applyTargetingConfig\(/, 'combat core owns targeting configuration');
assert.match(loader, /applyTargetingConfig\?\.\(config\.targeting\)/, 'combat config loader applies authored targeting policy');
assert.match(core, /function attackAlignmentStep\(/, 'shared alignment helper exists');
assert.match(core, /function postAttackTurnMultiplier\(/, 'shared recovery ramp exists');

assert.match(input, /runAfterAttackAlignment\(\(\) =>/, 'tap attacks wait for transient alignment when auto-target is enabled');
assert.match(input, /ability\?\.category === 'offensiveHold'/, 'offensive holds align before their windup when auto-target is enabled');
assert.match(input, /releaseQueued/, 'release input survives an alignment that spans multiple frames');
assert.match(input, /const startAttackOnce = \(\) =>/, 'windup startup is idempotent across deferred alignment release');
assert.match(input, /startAttackOnce\(\);[\s\S]{0,260}requestAnimationFrame\(\(\) => \{[\s\S]{0,360}finishAlignment\(\)/, 'windup starts before transient alignment releases on the next frame');
assert.match(input, /const AUTO_TARGET_STORAGE_KEY = 'hobunjiMobileAutoTargetEnabled'/, 'combat input owns one persisted auto-target preference');
// Manual activation and session defaults are executed in test-mobile-autotarget.js.
assert.match(input, /if \(!isAutoTargetEnabled\(\)\) \{[\s\S]{0,320}callback\(\);[\s\S]{0,80}return null;/, 'disabled auto-target bypasses target acquisition and starts the attack directly');
assert.match(input, /id="settingMeleeAutoTarget"/, 'Settings receives a player-facing Auto-target checkbox');
assert.match(input, /autoTargetSettingsSnapshot/, 'combat input exposes mobile-readable auto-target diagnostics');
assert.doesNotMatch(input, /blockedBySwimming|Can't fight while swimming|isPlayerSwimming/, 'combat input does not block attacks or holds while swimming');

assert.match(game, /function requestMeleeAttackAlignment\(/, 'game owns a transient melee alignment request');
const requestContext = { mobileArchCombatAim:null, currentMeleeAimAngle:()=>0.9, meleeAttackFacingCommit:{angle:1}, commitMeleeAttackFacing(angle){requestContext.meleeAttackFacingCommit={angle};} }; // Runs the real player handoff without any target lookup or alignment timer.
vm.createContext(requestContext);
const requestStart = game.indexOf('      function requestMeleeAttackAlignment('); // Production player attacks immediately inherit the current reticle.
vm.runInContext(game.slice(requestStart, game.indexOf('\n      function ',requestStart+20)), requestContext);
let immediateAttacks=0; // Verifies attacks fire immediately rather than waiting for reticle convergence.
assert.equal(requestContext.requestMeleeAttackAlignment(()=>immediateAttacks++),null);
assert.equal(immediateAttacks,1);
assert.equal(requestContext.meleeAttackFacingCommit,null);
requestContext.mobileArchCombatAim={angle:0.7};
requestContext.requestMeleeAttackAlignment(()=>immediateAttacks++);
assert.equal(immediateAttacks,2);
assert.equal(requestContext.meleeAttackFacingCommit.angle,0.9,'manual heavy drag releases toward the current camera aim, not its older sample');
assert.doesNotMatch(game,/function updateMeleeAttackAlignment\(/,'player has no target-facing alignment simulation');
assert.match(core, /configuredEase\(progress, targetingConfig\.alignmentEasing\)/, 'player alignment easing is configurable');
assert.match(core, /configuredEase\(t, targetingConfig\.postAttackTurnEasing\)/, 'post-attack recovery easing is configurable');
const sightStart = enemySearch.indexOf('  function enemyCanSeeTarget('); // Inspect the actual sight function, not an arbitrary character window.
const sightEnd = enemySearch.indexOf('\n  function ', sightStart + 1);
assert(sightStart >= 0 && sightEnd > sightStart, 'the shared sight function exists');
const sightBody = enemySearch.slice(sightStart, sightEnd);
assert.match(sightBody, /targetInsideAttackCone\?\.\(c, target, c\.facing \|\| 0\)/, 'ordinary enemy sight uses the same shared cone');
assert.match(sightBody, /c\.ruinWaveAwareness === true \|\|/, 'only explicitly opted-in wave guards bypass facing');
assert.match(sightBody, /hasLineOfSight\?\.\(c, target, true\)/, 'all observers still use shared geometry visibility');
assert.match(enemySearch, /state = 'searching'/, 'enemies search after losing sight');
assert.match(enemySearch, /function updateEnemySearch\(/, 'enemy scanning can reacquire the player');
assert.match(game, /postAttackTurnMultiplier\?\.\(player\)/, 'player look inputs are rate-scaled after attacks');
assert.match(enemySearch, /postAttackTurnMultiplier\?\.\(c\)/, 'enemy turning is rate-scaled after attacks');
assert.doesNotMatch(game, /meleeAutoTargetOn|cycleMeleeAutoTarget|tryAutoEngageMeleeTarget/, 'persistent melee lock code is gone');

const runtime = { window: {}, performance: { now: () => 1000 } }; // Minimal browser surface used to prove targeting overrides change runtime behavior.
runtime.THREE = { MathUtils: {
  degToRad: degrees => degrees * Math.PI / 180,
  radToDeg: radians => radians * 180 / Math.PI,
  clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
  lerp: (from, to, amount) => from + (to - from) * amount,
} };
vm.runInNewContext(core, runtime);
runtime.window.Combat.applyTargetingConfig({
  attackAlignmentHalfConeDeg: 30,
  playerAlignmentMinS: 0.2,
  playerAlignmentMaxS: 0.4,
  alignmentEasing: 'linear',
  postAttackTurnRecoveryS: 0.5,
  postAttackTurnMinMultiplier: 0.2,
  postAttackTurnEasing: 'linear',
});
assert(Math.abs(runtime.window.Combat.ATTACK_ALIGNMENT_HALF_CONE_RAD - Math.PI / 6) < 1e-9, 'authored cone updates the shared runtime getter');
assert(Math.abs(runtime.window.Combat.playerAttackAlignmentDuration(Math.PI / 12) - 0.3) < 1e-9, 'authored glide range controls player alignment duration');
assert.equal(runtime.window.Combat.playerAttackAlignmentProgress(0.25), 0.25, 'authored alignment easing changes the live curve');
const tracking = runtime.window.Combat; // Executes the production angular integrator.
const rad = d => d * Math.PI / 180;
const small = tracking.alignmentTurnStep(rad(5), 1/60, 4);
const large = tracking.alignmentTurnStep(rad(175), 1/60, 4);
assert(large > small * 8 && large > rad(520/60), 'large errors exceed the old peak');
assert(large <= rad(1200/60) + 1e-10, 'new peak is bounded');
assert(tracking.alignmentTurnStep(rad(15), 1/60, 8) > tracking.alignmentTurnStep(rad(15), 1/60, 0.5), 'close target is more evasive');
assert.equal(tracking.alignmentTurnStep(rad(15),0,4),0);
assert.equal(tracking.alignmentTurnStep(rad(15),1/60,4,0),0);
assert(Math.abs(tracking.alignmentTurnStep(-rad(175),1/60,4)+large)<1e-10);
function remaining(hz) { let e=rad(175); for(let i=0;i<hz;i++) e-=tracking.alignmentTurnStep(e,1/hz,4); return e; }
assert(Math.abs(remaining(30)-remaining(60))<1e-10, 'capped and uncapped portions agree across FPS');
// Execute the real ranged AI fire/release branch against a moving opponent.
const rangedSource = read('docs/js/combat/ranged-weapons.js'); // Shipping ranged AI, not a parallel simulator.
const rangedStart = rangedSource.indexOf('  function updateBanditAI(');
const rangedEnd = rangedSource.indexOf('  function updateBanditVisual(', rangedStart);
assert(rangedStart >= 0 && rangedEnd > rangedStart);
function rangedFixture(mounted, finalDt = 0.15) {
  const shots = []; // Records the actual yaw and pitch passed to projectile creation.
  const actor = { x:0, y:0, facing:0, def:{rangedWeaponKey:'bow'}, _rangedAimAngle:0, _rangedAimPitch:0,
    _rangedAction:{kind:'fire',t:0,durationS:1,releaseAtS:0.2,chargeDurationS:0,fired:false},
    rosterRecord:mounted ? {mountSpecies:'nazgraku'} : {} };
  const target = {x:0,y:100,health:100}; // Target has moved 90 degrees since commitment.
  const sandbox = {window:{Combat:tracking},deps:{TILE:10},defFor:()=>({rangedType:'crossbow'}),
    banditAimPitch:()=>0.4,setLoaded(){},playRangedActionSfx(){},spawnVolley(...args){shots.push({yaw:args[3],pitch:args[7]});}};
  const update = vm.runInNewContext(rangedSource.slice(rangedStart,rangedEnd)+'\nupdateBanditAI;',sandbox);
  update(actor,0.05,target,100);
  const pre = actor._rangedAimAngle; // Pre-release tracking.
  update(actor,finalDt,target,100);
  const fired = actor._rangedAimAngle; // Committed projectile direction.
  target.x=-100;
  update(actor,0.05,target,100);
  assert.equal(shots.length,1,'one projectile release');
  assert.equal(actor._rangedAimAngle,fired,'release freezes aim through follow-through');
  assert.equal(shots[0].yaw,fired,'visual/shot yaw agree');
  return {pre,fired,pitch:shots[0].pitch};
}
const onFoot = rangedFixture(false); // Foot archers cannot retarget during the windup.
assert.equal(onFoot.fired,0); assert.equal(onFoot.pitch,0);
const mounted = rangedFixture(true); // Mounted archers retain finite tracking rather than instant aim.
assert(mounted.pre>0 && mounted.fired>mounted.pre && mounted.fired<Math.PI/2);
assert(mounted.pitch>0 && mounted.pitch<0.4);
const lateFrame = rangedFixture(true, 0.35); // A frame crossing release cannot track into follow-through.
assert(Math.abs(lateFrame.fired-mounted.fired)<1e-10);
assert(Math.abs(lateFrame.pitch-mounted.pitch)<1e-10);
assert.match(game,/actor: c, target: targetPlayer, direction: committedBiteDirection,/,'bite trail uses the committed damage bearing');
const recoveringActor = {}; // Actor timestamp verifies authored post-attack duration, floor, and easing together.
runtime.window.Combat.noteAttackFinished(recoveringActor, 1000);
assert.equal(runtime.window.Combat.postAttackTurnMultiplier(recoveringActor, 1000), 0.2, 'authored recovery floor applies immediately');
assert(Math.abs(runtime.window.Combat.postAttackTurnMultiplier(recoveringActor, 1250) - 0.6) < 1e-9, 'authored recovery duration and easing control the midpoint');

let alignmentRequests = 0; // Counts calls into the real game-owned transient target/alignment request from the input gate.
let legacyActions = 0; // Counts attacks that actually begin so both disabled and enabled paths prove they still fire.
let holdStarts = 0; // Counts held combat actions that start while the fixture reports the player is swimming.
let holdUpdates = 0; // Counts live held-action updates after the swimming hold crosses its input threshold.
let holdEnds = 0; // Counts held combat actions that release normally while swimming or clean up when prone interrupts them.
let pendingHoldStarts = 0; // Counts offensive holds that actually start after their transient alignment handoff resolves.
let deferInputAlignment = false; // Used to leave an offensive hold pending long enough to knock the player prone before its windup starts.
let pendingInputAlignment = null; // Stores the deferred alignment callback so the test can prove a late completion cannot resurrect canceled prone input.
let inputAlignmentCancels = 0; // Counts pending alignment requests canceled when prone disarms their physical combat press.
let inputNowMs = 1000; // Mutable clock used to cross the real combat-input hold threshold deterministically.
const inputRuntime = { // Minimal DOM/browser shell used to execute combat-input.js and verify the default-off behavior.
  window: {
    Combat: {
      loadout: { getSlot: slotId => slotId === 'hold1' ? 'swimHold' : slotId === 'hold2' ? 'pendingHold' : null },
      abilities: { get: abilityId => abilityId === 'swimHold' ? {
        category: 'defensiveHold',
        onHoldStart: () => { holdStarts++; },
        onHoldUpdate: () => { holdUpdates++; },
        onHoldEnd: () => { holdEnds++; },
      } : abilityId === 'pendingHold' ? {
        category: 'offensiveHold',
        onHoldStart: () => { pendingHoldStarts++; },
        onHoldUpdate: () => {},
        onHoldEnd: () => {},
      } : null },
      deps: {
        player: {},
        fireLegacyWeaponAction: () => { legacyActions++; },
        isPlayerSwimming: () => true,
        requestMeleeAttackAlignment: callback => {
          alignmentRequests++;
          if (!deferInputAlignment) { callback(); return null; }
          pendingInputAlignment = callback;
          return { runAttack: () => callback(), cancel: () => { inputAlignmentCancels++; } };
        },
      },
      isStaggered: () => false,
      update: () => {},
    },
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    dispatchEvent: () => {},
  },
  document: {
    readyState: 'loading',
    hidden: false,
    addEventListener: () => {},
    getElementById: () => null,
    querySelector: () => null,
  },
  localStorage: {
    getItem: () => null,
    setItem: () => {},
  },
  performance: { now: () => inputNowMs },
  requestAnimationFrame: callback => callback(),
  CustomEvent: function CustomEvent() {},
  console,
};
vm.runInNewContext(input.replace('const MOBILE_AUTO_TARGET_AVAILABLE = false;', 'const MOBILE_AUTO_TARGET_AVAILABLE = true;'), inputRuntime); // Exercise retained opt-in alignment code in isolation.
const holdCrossingMs = inputRuntime.window.Combat.input.HOLD_THRESHOLD_S * 1000 + 10; // Advances synthetic hold presses just past the real threshold.
assert.equal(inputRuntime.window.Combat.input.isAutoTargetEnabled(), false, 'mobile defaults off');
inputRuntime.window.Combat.input.setAutoTargetEnabled(false, { persist: false });
inputRuntime.window.Combat.input.fireTap(1);
assert.equal(alignmentRequests, 0, 'default-off auto-target never asks game.js to select or align a target');
assert.equal(legacyActions, 1, 'manual/default-off attacks still begin immediately while swimming');
assert.equal(inputRuntime.window.Combat.input.alignmentHandoffSnapshot().phase, 'disabled-bypass', 'diagnostics report the manual bypass path');
assert.equal(inputRuntime.window.Combat.input.autoTargetSettingsSnapshot().defaultEnabled, false, 'debug snapshot advertises mobile default-off');
inputRuntime.window.Combat.input.setAutoTargetEnabled(true, { persist: false });
inputRuntime.window.Combat.input.fireTap(1);
assert.equal(alignmentRequests, 1, 'enabling auto-target restores the existing transient target/alignment request');
assert.equal(legacyActions, 2, 'enabled auto-target hands off into the same attack path after alignment');
inputRuntime.window.Combat.input.pressStart(1);
inputNowMs += holdCrossingMs;
inputRuntime.window.Combat.update(holdCrossingMs / 1000);
assert.equal(holdStarts, 1, 'crossing the real hold threshold starts a held combat action while swimming');
assert.equal(inputRuntime.window.Combat.input.getState(1).holding, true, 'swimming hold remains owned by the combat input state machine');
inputRuntime.window.Combat.update(0.016);
assert.equal(holdUpdates, 1, 'a swimming held combat action continues updating after startup');
inputRuntime.window.Combat.input.pressEnd(1);
assert.equal(holdEnds, 1, 'releasing a swimming held combat action reaches its normal hold-end hook');

inputRuntime.window.Combat.input.pressStart(1);
inputNowMs += holdCrossingMs;
inputRuntime.window.Combat.update(holdCrossingMs / 1000);
assert.equal(holdStarts, 2, 'a second hold starts normally before the prone interruption');
inputRuntime.window.Combat.deps.player.prone = true;
inputRuntime.window.Combat.update(0.016);
assert.equal(holdUpdates, 1, 'becoming prone ends an existing held action before another hold update can run');
assert.equal(holdEnds, 2, 'becoming prone runs the held ability cleanup hook exactly once');
inputRuntime.window.Combat.input.pressEnd(1);
assert.equal(holdEnds, 2, 'releasing the still-held physical input after prone interruption does not double-end the ability');
inputRuntime.window.Combat.deps.player.prone = false;

deferInputAlignment = true;
inputRuntime.window.Combat.input.pressStart(2);
inputNowMs += holdCrossingMs;
inputRuntime.window.Combat.update(holdCrossingMs / 1000);
assert.equal(pendingHoldStarts, 0, 'offensive hold remains pending while transient alignment has not released it');
assert.equal(inputRuntime.window.Combat.input.getState(2).holding, true, 'pending offensive hold still owns its physical press before knockdown');
inputRuntime.window.Combat.deps.player.prone = true;
inputRuntime.window.Combat.update(0.016);
assert.equal(inputAlignmentCancels, 1, 'prone cancels a pending offensive-hold alignment request');
assert.equal(inputRuntime.window.Combat.input.getState(2).down, false, 'prone disarms the pending physical combat press');
pendingInputAlignment?.();
assert.equal(pendingHoldStarts, 0, 'a late alignment completion cannot resurrect a combat hold canceled by prone');
inputRuntime.window.Combat.deps.player.prone = false;
deferInputAlignment = false;

assert.match(bandit, /attackAlignmentStep\?\.\(c, targetPlayer, dt/, 'bandits align before attack windup');
assert.doesNotMatch(bandit, /readyToStrike[\s\S]{0,260}isCreatureSwimming/, 'hostile strike readiness is not disabled by swimming');
assert.doesNotMatch(bandit, /BANDIT_LUNGE_HOMING_RATE/, 'bandits do not home after committing an attack');
assert.match(bandit, /data: \{ isBandit: true, attacker: c/, 'bandit staged actions identify their attacker for recovery');

assert.match(indicator, /Object\.entries\(rawAfflictions \|\| \{\}\)/, 'opportunity effects accept progression maps without crashing');
assert.match(indicator, /WorldPopupText\.avatarCentroidWorld\(root\)/, 'overlay samples the live target transform (avatarCentroidWorld refreshes the ancestor matrices)');
assert.match(indicator, /try \{\s*\n\s*syncReadyTargets\(nowMs\);/, 'one renderer exception cannot strand a visible overlay (the scheduler itself now guarantees the next frame is scheduled regardless of subscriber outcome)');
assert.match(indicator, /if \(sight\.popStartedMs === null && sight\.frame !== frameSerial\) releaseSight\(target, sight\)/, 'unreferenced cues detach immediately except active impact bursts; cooldown cues remain referenced until recharge ends (behavior: test-quick-attack-bonus-indicator-scheduler.js)');
assert.match(html, /quick-attack-bonus-indicator\.js/, 'opportunity indicator is loaded by the game page');

for (const [name, source] of Object.entries({ html, style, bindings, config })) {
  assert.doesNotMatch(source, /btnMeleeAutoTarget|meleeAutoTargetToggle|meleeTargetPrev|meleeTargetNext/, name + ' has no removed toggle/cycle surface');
}

console.log('transient attack alignment regression checks passed');
