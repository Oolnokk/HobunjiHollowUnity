#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/combat/combat-camera-alignment-bridge.js', 'utf8');
const coreSource = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8');
const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Native player lunge/render path must actually apply ordinary hop height, not merely compute it.
const comboSource = fs.readFileSync('docs/js/combat/combat-combo.js', 'utf8'); // Player combo hit-confirm must arm aerial chaining only after a real strike hit.
const quickSource = fs.readFileSync('docs/js/combat/combat-quickattacks.js', 'utf8'); // Quick attacks use the same real-hit aerial chain seam.
const breakerSource = fs.readFileSync('docs/js/combat/combat-charged-breaker.js', 'utf8'); // Charged Breaker uses the same real-hit aerial chain seam.
const indexSource = require('./classic-script-group-index.js').expandClassicScriptGroups(); // Changed lunge/attack runtimes must be cache-busted together.
assert.doesNotMatch(source, /requestAnimationFrame\s*\(|setInterval\s*\(/,
  'reticle/lunge correction must piggyback existing combat ticks instead of adding another loop');
assert.match(source, /rayBoxInterval\(ray, box\)/,
  'transient melee alignment uses an exact center-ray/Box3 test');
assert.match(source, /nearestReticleHostileTarget[\s\S]{0,1800}source: 'screen-reticle-box3'/,
  'lunge start freezes the nearest exact hostile Box3 point under the centered reticle');
assert.match(source, /committedMeleeTarget:/,
  'bridge exposes the frozen endpoint for strike collision to reuse');
assert.match(source, /resolveSweptLungeEntry\(liveDeps\)/,
  'lunge range entry is checked across movement already completed this frame');
assert.match(source, /LUNGE_CANCEL_RANGE_MULTIPLIER = 0\.5/,
  'lunge cancellation range stays explicitly half of the real attack range');
assert.match(coreSource, /upwardPitchFraction = THREE\.MathUtils\.clamp\(pitch \/ \(Math\.PI \/ 2\), 0, 1\)[\s\S]{0,180}upwardDistanceScale = 1 - 0\.5 \* upwardPitchFraction/,
  'upward lunge total distance must be 100% at 0 degrees, 75% at 45 degrees, and 50% at 90 degrees');
assert.match(coreSource, /distancePx: directDistancePx \* straightHorizontalScale[\s\S]{0,220}verticalTravelUnits: directDistanceWorld \* Math\.sin\(pitch\)[\s\S]{0,500}const distanceScaleAtAngle/,
  'forward/upward direct flight must split the angle-scaled total distance into exact reticle-vector XZ/Y components before legacy math');
assert.doesNotMatch(gameSource, /const lungeTarget = \(activeTool === 'weapon'[\s\S]{0,700}LUNGE_HOMING_RATE/,
  'native player lunge update must not home toward an enemy after attack start');
assert.match(gameSource, /aimUsesDirectReticleFlight = aimPitch >= 0[\s\S]{0,520}aimUsesDirectReticleFlight \? 1 : \(hitTest\?\.directFlightStrength \|\| 0\)[\s\S]{0,160}aimUsesDirectReticleFlight,/,
  'native beginCombatLunge must select full direct reticle flight from pitch alone, independent of target detection');
assert(gameSource.includes('const ordinaryLungeHopY = player.lunging && !Number.isFinite(player.lungeFlightWorldY)'),
  'ordinary lunge hop must be promoted from simulation into the player render path');
assert(gameSource.includes(': groundedTargetY + ordinaryLungeHopY;'),
  'ordinary lunge hop must raise the real player mesh/hitbox instead of existing only as simulated lungeHopCurrent');
assert.match(gameSource, /MIDAIR_LUNGE_HIT_WINDOW_MS = 1000/,
  'confirmed melee hits must grant exactly one second of aerial lunge opportunity');
assert.match(gameSource, /MIDAIR_LUNGE_SLOW_FALL_GRAVITY = 1\.6[\s\S]{0,160}MIDAIR_LUNGE_SLOW_FALL_SPEED_CAP = 0\.45/,
  'the hit-confirm second must use deliberately super-slow fall acceleration and a low fall-speed cap');
assert.match(gameSource, /airborneBetweenLunges = !!player\.lungeLandingPending && Number\.isFinite\(player\.lungeFlightWorldY\)[\s\S]{0,320}midairLungeWindowUntilMs[\s\S]{0,180}return false/,
  'a post-lunge airborne player cannot start another movement lunge without an active hit-confirm window');
assert.match(gameSource, /player\.midairLungeWindowUntilMs = 0; \/\/ One confirmed hit buys one aerial follow-up/,
  'starting the aerial follow-up must consume the permission immediately');
assert.match(gameSource, /confirmEnemyHit:[\s\S]{0,650}_lungeHitConfirmEligibleUntilMs[\s\S]{0,600}midairLungeWindowUntilMs = nowMs \+ MIDAIR_LUNGE_HIT_WINDOW_MS/,
  'only a strike associated with a real prior lunge may arm the one-second window');
assert.match(gameSource, /midairChainWindowActive[\s\S]{0,300}MIDAIR_LUNGE_SLOW_FALL_GRAVITY[\s\S]{0,400}MIDAIR_LUNGE_SLOW_FALL_SPEED_CAP/,
  'post-lunge gravity must switch to super-slow fall only while the hit window remains active');
assert.match(gameSource, /lungeFlightWorldY = null;[\s\S]{0,180}midairLungeWindowUntilMs = 0[\s\S]{0,220}lungeLandingPending = false/,
  'landing must clear unused aerial-chain permission');
for (const [name, sourceText] of [['combo', comboSource], ['quick', quickSource], ['breaker', breakerSource]]) {
  assert.match(sourceText, /if \(hits > 0\) \{[\s\S]{0,180}PlayerLunge\?\.confirmEnemyHit\?\.\(\)/,
    `${name} must grant aerial chaining only after its real strike reports at least one enemy hit`);
}
assert.match(indexSource, /js\/combat\/combat-combo\.js\?v=[A-Za-z0-9_-]+/);
assert(/js\/combat\/combat-quickattacks\.js\?v=[A-Za-z0-9_.-]+/.test(indexSource));
assert(/js\/combat\/combat-charged-breaker\.js\?v=[A-Za-z0-9_.-]+/.test(indexSource));
assert.match(indexSource, /game\.js\?v=[A-Za-z0-9_-]+/);

const player = {
  x: 0, y: 0, health: 100, facing: 0,
  lunging: false,
  lungeT: 0, lungeDur: 0,
  lungeStartX: 0, lungeStartY: 0,
  lungeDirX: 0, lungeDirY: 0,
  lungeDistancePx: 0, lungeHopUnits: 0, lungeHopCurrent: 0,
  lungeHeightUnits: 1, lungeAimPitch: 0, lungeHitTest: null,
};
const target = { x: 96, y: 0, health: 100, areaId: 'test' };
let targetBox = {
  min: { x: 5, y: 0, z: -0.5 },
  max: { x: 6, y: 1, z: 0.5 },
};
let baseAlignment = {
  eligible: true,
  aligned: false,
  desiredFacing: 0.2,
  nextFacing: 0,
  deltaRad: 0.2,
  reticleOverTarget: false,
  screenCorrectionRad: 0.2,
  targetHalfAngularWidthRad: 0.1,
  alignmentSource: 'screen-reticle',
};
let nativeUpdateCalls = 0;
let nativeUpdateSawX = null;
let lastProfileResistance = null; // Captures the effective upward-gravity resistance supplied by the camera-authored lunge wrapper.
let lastProfileAirAssist = false; // Captures the pitch-only airborne assist bit passed into the shared lunge profile.
let lastProfileDirect = null; // Confirms forward/upward player attacks use the straight reticle-vector path, not the old ballistic blend.
let perspectivePointY = 0.55; // Mutable shared aim height lets this regression exercise an elevated target without changing camera yaw.
let perspectivePointZ = 0; // Mutable horizon depth exposes shoulder-camera parallax without changing the center-ray direction.
let cameraRayOriginZ = 0; // Mutable camera shoulder offset used by the frozen-reticle lunge regression.
let blockNativeLunge = false; // Simulates game.js refusing movement while the melee strike itself is still allowed to resolve.

const perspectiveTarget = () => ({
  point: { x: 10, y: perspectivePointY, z: perspectivePointZ },
  cameraRay: {
    origin: { x: 0, y: 0.5, z: cameraRayOriginZ },
    direction: { x: 1, y: 0, z: 0 },
  },
});

const deps = {
  TILE: 64,
  player,
  hostileObjects: [target],
  getCurrentArea: () => 'test',
  getActorWorldY: () => 0,
  getPlayerPerspectiveTarget: perspectiveTarget,
  getPlayerInteractionRay: () => perspectiveTarget().cameraRay,
  getPlayerAimRay: () => perspectiveTarget().cameraRay,
  getPlayerMeleeAimDirection: () => ({ x: 1, y: 0, z: 0 }),
  getPlayerMeleeAimPitch: () => 0,
  beginCombatLunge(distancePx, durationS, hopUnits = 0, hitTest = null) {
    if (blockNativeLunge || player.lunging) return false;
    player.lunging = true;
    player.lungeT = durationS;
    player.lungeDur = durationS;
    player.lungeStartX = player.x;
    player.lungeStartY = player.y;
    // Deliberately wrong native direction; the bridge must replace it with the reticle direction.
    player.lungeDirX = 0;
    player.lungeDirY = 1;
    player.lungeDistancePx = distancePx;
    player.lungeHopUnits = hopUnits;
    player.lungeAimPitch = 0;
    player.lungeHitTest = hitTest;
  },
};

const windowStub = {
  __farmLog() {},
  RangedWeapons: {
    init() { return true; },
    actorHitbox(actor) {
      return actor === target ? { box: targetBox } : null;
    },
  },
  Combat: {
    deps: null,
    init(injectedDeps) {
      this.deps = injectedDeps;
      return true;
    },
    attackAlignmentStep() {
      return { ...baseAlignment };
    },
    meleeLungeProfile(distancePx, pitch, hopUnits, lungeHeightUnits, pitchDistanceResistance, directFlightStrength, inRangeAirAssist) {
      lastProfileResistance = pitchDistanceResistance;
      lastProfileAirAssist = !!inRangeAirAssist;
      lastProfileDirect = directFlightStrength;
      if (directFlightStrength >= 0.999 && pitch >= 0) {
        const upwardDistanceScale = 1 - 0.5 * Math.max(0, Math.min(1, pitch / (Math.PI / 2)));
        return {
          distancePx: distancePx * upwardDistanceScale * Math.cos(Math.abs(pitch)),
          pitch,
          hopUnits: 0,
          lungeHeightUnits,
          pitchDistanceResistance,
          directFlightStrength: 1,
          upwardDistanceScale,
          verticalTravelUnits: (distancePx / 64) * upwardDistanceScale * Math.sin(pitch),
          inRangeAirAssist,
        };
      }
      return { distancePx, pitch, hopUnits, lungeHeightUnits, pitchDistanceResistance, directFlightStrength, verticalTravelUnits: 0, inRangeAirAssist };
    },
    meleeColliderVolume(attacker, opts) {
      const pitch = Number(opts.pitch) || 0;
      const yaw = Number(opts.yaw) || 0;
      const rangeWorld = Math.max(0, Number(opts.rangePx) || 0) / 64;
      const horizontal = Math.cos(pitch);
      return {
        origin: { x: attacker.x / 64, y: 0.5, z: attacker.y / 64 },
        direction: { x: Math.cos(yaw) * horizontal, y: Math.sin(pitch), z: Math.sin(yaw) * horizontal },
        yaw,
        pitch,
        rangeWorld,
        horizontalRangeWorld: rangeWorld * horizontal,
        verticalRiseWorld: rangeWorld * Math.sin(pitch),
        halfConeRad: Math.max(0, Number(opts.halfConeRad) || 0),
        halfHeightWorld: 0.5,
      };
    },
    beginStagedAction(options = {}) {
      return {
        options,
        fire() { return options.onStrike?.(this); },
      }; // Minimal core stand-in lets the bridge prove each staged strike owns the reticle snapshot from its immediately preceding lunge request.
    },
    update() {
      nativeUpdateCalls++;
      nativeUpdateSawX = player.x;
    },
  },
};

const context = { window: windowStub, Date, Math, console };
vm.runInNewContext(source, context, { filename: 'combat-camera-alignment-bridge.js' });
windowStub.Combat.init(deps);

let step = windowStub.Combat.attackAlignmentStep(player, target, 0, { facing: 0 });
assert.equal(step.exactReticleHitboxIntersection, true, 'real reticle ray intersection is recognized');
assert.equal(step.reticleOverTarget, true, 'real Box3 intersection counts as reticle-on-target');
assert.equal(step.deltaRad, 0, 'exact Box3 intersection releases aim assist with zero corrective turn');
assert.equal(step.desiredFacing, 0, 'exact hit keeps the existing reticle heading');

// Horizontal-only overlap must no longer be enough. This box sits above the
// actual center ray, while the legacy base step claims the reticle overlaps it.
targetBox = {
  min: { x: 5, y: 2, z: -0.5 },
  max: { x: 6, y: 3, z: 0.5 },
};
baseAlignment = {
  ...baseAlignment,
  reticleOverTarget: true,
  screenCorrectionRad: 0.15,
  deltaRad: 0,
  desiredFacing: 0,
};
step = windowStub.Combat.attackAlignmentStep(player, target, 0, { facing: 0 });
assert.equal(step.exactReticleHitboxIntersection, false, '3D miss is not treated as a reticle hit');
assert.equal(step.reticleOverTarget, false, 'legacy horizontal-overlap approximation cannot release assist');
assert(Math.abs(step.deltaRad - 0.15) < 1e-9, 'screen-side correction continues until the real ray intersects');

baseAlignment = { ...baseAlignment, screenCorrectionRad: 0, deltaRad: 0 };
step = windowStub.Combat.attackAlignmentStep(player, target, 0, { facing: 0 });
assert.equal(step.eligible, false, 'pure vertical miss is not ranked as a fake zero-error autotarget');

// Shoulder-camera parallax: the horizon point and a near enemy can lie on the
// same camera ray but produce different player-origin directions. Freeze the
// exact Box3 entry point at lunge start so movement commits to what the reticle
// actually covered instead of the far 160-tile-style endpoint.
cameraRayOriginZ = 1;
perspectivePointZ = 1;
perspectivePointY = 0.55;
targetBox = {
  min: { x: 2, y: 0, z: 0.8 },
  max: { x: 2.4, y: 1, z: 1.2 },
};
deps.hostileObjects = [target];
player.x = 0;
player.y = 0;
player.lunging = false;
deps.beginCombatLunge(128, 0.4, 0, { rangePx: 64, halfConeRad: 0.25 });
const committed = windowStub.HobunjiCombatCameraAlignment.committedMeleeTarget();
assert(committed, 'lunge captures an exact reticle endpoint when the camera ray intersects a hostile Box3');
assert.equal(committed.source, 'screen-reticle-box3');
assert(Math.abs(committed.point.x - 2) < 1e-9, 'frozen endpoint is the near Box3 entry rather than the far horizon point');
assert(Math.abs(committed.point.z - 1) < 1e-9, 'frozen endpoint stays on the shoulder camera center ray');
assert(player.lungeDirY > 0.35, 'lunge ground direction converges strongly toward the near reticle point from the player origin');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.targetSource, 'screen-reticle-box3');
let firstStrikeTarget = null; // Captured inside the first staged strike to prove later attacks cannot replace its ownership.
const firstStagedAction = windowStub.Combat.beginStagedAction({
  onStrike: () => { firstStrikeTarget = windowStub.HobunjiCombatCameraAlignment.meleeHitTarget(); },
});
const frozenPoint = { ...committed.point };
targetBox = {
  min: { x: 2, y: 0, z: -3.2 },
  max: { x: 2.4, y: 1, z: -2.8 },
};
const committedAfterMove = windowStub.HobunjiCombatCameraAlignment.committedMeleeTarget();
assert(committedAfterMove, 'frozen endpoint remains available through the staged strike window');
for (const axis of ['x', 'y', 'z']) {
  assert(Math.abs(committedAfterMove.point[axis] - frozenPoint[axis]) < 1e-9,
    `moving the enemy after attack start must not move frozen ${axis} or create homing`);
}

// A second attack can be requested while the previous movement lunge is still
// flagged active (different attack modules have independent busy gates). Its
// STRIKE target must refresh, while the old movement lunge keeps its own point.
targetBox = {
  min: { x: 3, y: 0, z: 0.8 },
  max: { x: 3.4, y: 1, z: 1.2 },
};
deps.beginCombatLunge(128, 0.4, 0, { rangePx: 64, halfConeRad: 0.25 });
const secondAttackCommit = windowStub.HobunjiCombatCameraAlignment.committedMeleeTarget();
let secondStrikeTarget = null; // Captured only while the second staged strike executes.
const secondStagedAction = windowStub.Combat.beginStagedAction({
  onStrike: () => { secondStrikeTarget = windowStub.HobunjiCombatCameraAlignment.meleeHitTarget(); },
});
const activeOldLunge = windowStub.HobunjiCombatCameraAlignment.debugSnapshot().activeLungeReticleTarget;
assert(secondAttackCommit && Math.abs(secondAttackCommit.point.x - 3) < 1e-9,
  'a denied second movement lunge still refreshes the new strike endpoint');
assert(activeOldLunge && Math.abs(activeOldLunge.point.x - frozenPoint.x) < 1e-9,
  'refreshing strike aim cannot bend the older lunge that remains in flight');
assert(Math.abs(windowStub.HobunjiCombatCameraAlignment.meleeHitTarget().point.x - frozenPoint.x) < 1e-9,
  'outside a strike, native movement probes still resolve against the older active lunge endpoint');
secondStagedAction.fire();
assert(secondStrikeTarget && Math.abs(secondStrikeTarget.point.x - 3) < 1e-9,
  'second staged strike resolves against its own frozen endpoint despite the older movement lunge');
assert(Math.abs(windowStub.HobunjiCombatCameraAlignment.meleeHitTarget().point.x - frozenPoint.x) < 1e-9,
  'after the second strike callback, movement-probe ownership returns to the older lunge');
firstStagedAction.fire();
assert(firstStrikeTarget && Math.abs(firstStrikeTarget.point.x - frozenPoint.x) < 1e-9,
  'first staged strike retains its original endpoint even after a newer attack committed');

// game.js also refuses a midair movement lunge after a miss/expired chain
// window. The attack still swings, so it must receive fresh reticle aim rather
// than inheriting the previous attack target.
player.lunging = false;
windowStub.Combat.update(0); // Mirrors the real frame boundary that releases the completed movement-lunge snapshot before another attack.
assert.equal(windowStub.HobunjiCombatCameraAlignment.meleeHitTarget(), null,
  'after movement and staged-strike ownership end, live melee aim no longer inherits the latest historical commit');
blockNativeLunge = true;
targetBox = {
  min: { x: 4, y: 0, z: 0.8 },
  max: { x: 4.4, y: 1, z: 1.2 },
};
deps.beginCombatLunge(128, 0.4, 0, { rangePx: 64, halfConeRad: 0.25 });
const deniedMovementCommit = windowStub.HobunjiCombatCameraAlignment.committedMeleeTarget();
let deniedStrikeTarget = null; // Proves denied movement still hands the fresh attack snapshot to its staged strike.
const deniedStagedAction = windowStub.Combat.beginStagedAction({
  onStrike: () => { deniedStrikeTarget = windowStub.HobunjiCombatCameraAlignment.meleeHitTarget(); },
});
assert.equal(player.lunging, false, 'fixture confirms native movement lunge was denied');
assert(deniedMovementCommit && Math.abs(deniedMovementCommit.point.x - 4) < 1e-9,
  'movement denial still commits the current attack reticle point for strike collision');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().activeLungeReticleTarget, null,
  'denied movement does not steal or fabricate an active-lunge endpoint');
deniedStagedAction.fire();
assert(deniedStrikeTarget && Math.abs(deniedStrikeTarget.point.x - 4) < 1e-9,
  'denied movement attack still resolves its staged strike against the fresh reticle endpoint');
blockNativeLunge = false;
cameraRayOriginZ = 0;
perspectivePointZ = 0;

// Grounding is now determined only by pitch: forward/upward aim can leave the
// ground regardless of whether an enemy is already horizontally inside the attack.
perspectivePointY = 2.35; // ~10.2° upward from the player's 0.55 origin: below the old 12° leap threshold.
deps.hostileObjects = []; // Explicitly prove airborne attack setup does not depend on any enemy existing or being in range.
targetBox = {
  min: { x: 5.55, y: 1.55, z: -0.15 },
  max: { x: 5.75, y: 2.25, z: 0.15 },
};
player.x = 0;
player.y = 0;
player.lunging = false;
lastProfileResistance = null;
lastProfileAirAssist = false;
deps.beginCombatLunge(128, 0.4, 0, { rangePx: 64, halfConeRad: 0.25, pitchDistanceResistance: 0 });
assert.equal(lastProfileResistance, 1,
  'any upward aim forces full pitch resistance so gravity cannot pin the lunge to the ground');
assert.equal(lastProfileAirAssist, true,
  'upward aim enables airborne assist without checking enemy range, ledges, or branches');
assert.equal(lastProfileDirect, 1, 'upward aim selects full direct reticle flight');
assert.equal(player.lungeHopUnits, 0, 'upward direct flight must not use the old curved hop');
assert(player.lungeVerticalTravelUnits > 0, 'upward reticle aim must create positive real world-Y travel');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.gravityBypassedForForwardOrUpwardAim, true,
  'debug state exposes the forward/upward pitch grounding bypass');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.inRangeAirAssist, true,
  'debug state exposes the shared airborne-assist flag');

player.lunging = false;
lastProfileResistance = null;
lastProfileAirAssist = false;
perspectivePointY = 0.55; // Exactly forward.
deps.beginCombatLunge(128, 0.4, 0, { rangePx: 64, halfConeRad: 0.25, pitchDistanceResistance: 0 });
assert.equal(lastProfileResistance, 1, 'exactly forward aim is not considered downward/grounded');
assert.equal(lastProfileAirAssist, true, 'exactly forward aim keeps direct-flight authority enabled');
assert.equal(lastProfileDirect, 1, 'exactly forward aim still bypasses the grounded ballistic path');
assert.equal(player.lungeHopUnits, 0, 'direct reticle flight never synthesizes a hop');
assert.equal(player.lungeVerticalTravelUnits, 0, 'exactly horizontal reticle aim has zero Y component by definition');
assert.equal(deps.hostileObjects.length, 0, 'forward/upward direct-flight behavior is verified with no hostile available');
const noHostileLungeTarget = windowStub.HobunjiCombatCameraAlignment.debugSnapshot().activeLungeReticleTarget;
assert(noHostileLungeTarget && noHostileLungeTarget.source === 'shared-perspective-point',
  'a no-hostile lunge still owns its frozen perspective fallback instead of borrowing a future attack target');

player.lunging = false;
lastProfileResistance = null;
lastProfileAirAssist = true;
lastProfileDirect = 1;
perspectivePointY = 0.15; // Below the player's forward origin.
deps.beginCombatLunge(128, 0.4, 0, { rangePx: 64, halfConeRad: 0.25, pitchDistanceResistance: 0 });
assert.equal(lastProfileResistance, 0, 'below-forward aim preserves ordinary grounded gravity behavior');
assert.equal(lastProfileAirAssist, false, 'only below-forward pitch disables airborne assist');
assert.equal(lastProfileDirect, 0, 'below-forward pitch retains the grounded/legacy lunge model');
player.lunging = false;
player.lungeHitTest = null;
perspectivePointY = 0.55;
deps.hostileObjects = [target]; // Restore the target only for the separate swept collision-stop regression below.

// Simulate updateMovement covering two tiles in one rendered frame. The real
// attack range is 1 tile, but the lunge-cancel cone is only 0.5 tile long. With
// the target beginning at world X 1.4, first cancel entry is player world X 0.9
// = 57.6 logical pixels, long before the attempted endpoint at 128 px.
targetBox = {
  min: { x: 1.4, y: 0, z: 0.02 },
  max: { x: 1.6, y: 1, z: 0.12 },
};
player.x = 0;
player.y = 0;
player.lunging = false;
perspectivePointY = 0.15; // This cancellation case deliberately aims below forward so it remains a fully grounded lunge.
deps.beginCombatLunge(192, 0.4, 0, { rangePx: 64, halfConeRad: 0.2 });
assert.equal(player.lungeDirX, 1, 'lunge direction is reticle-authored before movement');
assert(Math.abs(player.lungeDirY) < 1e-9, 'reticle-authored lunge has no sideways component');
assert.equal(player.lungeHitTest.rangePx, 32, 'lunge cancellation cone is half the real 64px attack reach');
player.x = 128; // stand-in for the native eased/swept movement completed earlier this frame
windowStub.Combat.update(0.016);
assert.equal(player.lunging, false, 'ordinary lunge ends on first half-range cancellation-volume entry');
assert(player.x > 57 && player.x < 58.5,
  `swept stop clamps near the first half-range cancel entry point (got ${player.x})`);
assert(Math.abs(nativeUpdateSawX - player.x) < 1e-9,
  'staged Combat.update observes the clamped stop point before strike callbacks run');

// The same swept correction must not rewind movement onto an invulnerable
// target simply because its new hitbox intersects the already-travelled segment.
player.x=0;player.y=0;player.lunging=false;target.invulnUntil=Infinity;
deps.beginCombatLunge(192,.4,0,{rangePx:64,halfConeRad:.2});
player.x=128;windowStub.Combat.update(.016);
assert.equal(player.x,128,'invulnerable target cannot rewind an ordinary lunge');
assert.equal(player.lunging,true);
delete target.invulnUntil;

// Freeze an exact hostile endpoint while it is hittable, then dodge through
// the lunge and regain vulnerability behind its already-travelled position.
player.x=0;player.y=0;player.lunging=false;
targetBox={min:{x:1.4,y:0,z:-.05},max:{x:1.6,y:1,z:.05}};
deps.beginCombatLunge(192,.4,0,{rangePx:64,halfConeRad:.2});
const bridge=windowStub.HobunjiCombatCameraAlignment; // The same production direction solver owns native and swept probes.
const frozen=bridge.activeLungeTarget();
assert.equal(frozen.source,'screen-reticle-box3');
assert(frozen.forwardDirection.x>.99);
target.invulnUntil=Infinity;
player.x=128;windowStub.Combat.update(.016);
assert.equal(player.x,128);
delete target.invulnUntil;
targetBox={min:{x:1.65,y:0,z:-.05},max:{x:1.8,y:1,z:.05}};
const overshotDirection={}; // A strike fired here must keep facing forward.
assert(bridge.resolveCommittedDirection(frozen,{x:2,y:.5,z:0},overshotDirection));
assert(overshotDirection.x>.99);
frozen.forwardDirection.x=-1;
assert(bridge.activeLungeTarget().forwardDirection.x>.99,'diagnostic snapshots cannot mutate the committed bearing');
player.x=144;windowStub.Combat.update(.016);
assert.equal(player.x,144,'a victim recovering behind the overshot reticle cannot rewind the lunge');
assert.equal(player.lunging,true);
targetBox={min:{x:1.4,y:0,z:.02},max:{x:1.6,y:1,z:.12}};
// The combo executor awards the extra travel, but this independent swept
// stop must not cancel it on a victim still moving outside the strike.
player.x = 0;
player.y = 0;
player.lunging = false;
target.knockbackT = .2;
let pursuitChecks = 0;
windowStub.Combat.comboData = {
  knockbackWillLeaveRange(attacker, victim, range, remaining) {
    assert.equal(attacker.x, 64, 'projection uses the candidate contact position');
    assert.equal(victim, target);
    assert.equal(range, 32);
    assert.equal(remaining, .4);
    pursuitChecks++;
    return true;
  }
};
deps.beginCombatLunge(384, .4, 0, { rangePx: 64, halfConeRad: .2, comboPursuit: true });
player.x = 64;
windowStub.Combat.update(.016);
assert.equal(player.lunging, true, 'outgoing knockback cannot prematurely cancel earned pursuit');
assert.equal(player.x, 64, 'the swept stop cannot rewind earned travel');
assert.equal(pursuitChecks, 1, 'project only the intersecting sample, not every sweep sample');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLungeSweepWork.stopped, false);
target.knockbackT = 0;
player.x = 80;
windowStub.Combat.update(.016);
assert.equal(player.lunging, false, 'pursuit still stops once the victim is reachable and no longer departing');
assert.equal(player.x, 64, 'the next sweep stops at its first reachable point');
delete target.knockbackT;
delete windowStub.Combat.comboData;

// Use the production combo projection rather than a stub for a long frame
// whose endpoint is safe but whose earlier geometric entry is not safe.
const projectionWorld = { Combat: { abilities: { register() {} } } };
vm.runInNewContext(comboSource, { window: projectionWorld, console });
windowStub.Combat.comboData = projectionWorld.Combat.comboData;
player.x = 0;
player.y = 0;
player.lunging = false;
target.knockbackT = .2;
target.knockbackVX = 60;
target.knockbackVY = 0;
deps.beginCombatLunge(384, .4, 0, { rangePx: 64, halfConeRad: .2, comboPursuit: true });
player.x = 80;
windowStub.Combat.update(.016);
assert.equal(player.lunging, false, 'safe projected entry can stop pursuit within a long frame');
assert(player.x >= 75.99 && player.x < 76.2,
  'clamp must not rewind to a point from which the departing victim leaves range: ' + player.x);
delete target.knockbackT;
delete target.knockbackVX;
delete target.knockbackVY;

// The real native clock must release movement at the same epsilon as the staged attack clock.
const timerStart=gameSource.indexOf('const travelDt = Math.min(Math.max(0, lungeDt)');
const timerEnd=gameSource.indexOf('const t = 1 - player.lungeT / player.lungeDur;',timerStart);
assert(timerStart>=0 && timerEnd>timerStart,'native lunge timer extraction boundaries');
const tickLungeTimer=vm.runInNewContext('(player,lungeDt)=>{'+gameSource.slice(timerStart,timerEnd)+'return player.lungeT;}');
const timerActor={lungeT:.1+.2};
tickLungeTimer(timerActor,.1);assert.equal(tickLungeTimer(timerActor,.2),0,'floating point residue cannot deny next staged impact movement');
timerActor.lungeT=.25;assert.equal(tickLungeTimer(timerActor,0),.25,'paused frame keeps real remaining travel');
assert(Math.abs(tickLungeTimer(timerActor,.249)-.001)<1e-9,'meaningful remaining travel is not rounded away');

// Exercise the exact native impulse integration statements at different frame sizes.
// An enemy shoved for .18s at 1000px/s must not travel beyond its 180px receipt.
for(const [start,end,actorName,dtName,timer,vx,vy,px,py] of [
  ['const knockbackDt = Math.min(entityDt, c.knockbackT);','const pitStartX=c.x','c','entityDt','knockbackT','knockbackVX','knockbackVY','nkx','nky'],
  ['const knockbackDt = Math.min(dt, c.knockbackT);','const ckSwept =','c','dt','knockbackT','knockbackVX','knockbackVY','nkx','nky'],
  ['const throwDt = Math.min(dt, c.proneThrowT);','const throwVX =','c','dt','proneThrowT','proneThrowVX','proneThrowVY','nextX','nextY'],
  ['const knockbackDt = Math.min(dt, player.knockbackT);','const kbSwept =','player','dt','knockbackT','knockbackVX','knockbackVY','desiredX','desiredY'],
  ['const throwDt = Math.min(dt, player.proneThrowT);','const swept =','player','dt','proneThrowT','proneThrowVX','proneThrowVY','desiredX','desiredY'],
]) {
  const from=gameSource.indexOf(start),to=gameSource.indexOf(end,from);
  assert(from>=0&&to>from,'native shove integration extraction: '+start);
  const advance=vm.runInNewContext('('+actorName+','+dtName+')=>{'+gameSource.slice(from,to)+actorName+'.x='+px+';'+actorName+'.y='+py+';}',{
    window:{GridTileAccessors:{getActiveMinCol:()=>-100,getActiveCols:()=>100,getActiveRows:()=>100},FormatUtils:{clamp:(x,a,b)=>Math.max(a,Math.min(b,x))}},TILE:64,PLAYER_RADIUS:0,
  });
  for(const dt of [1/144,1/60,1/30,.1,.25]) {
    const actor={x:0,y:100,[timer]:.18,[vx]:1000,[vy]:200};
    for(let n=0;actor[timer]>0&&n<100;n++) advance(actor,dt);
    assert(Math.abs(actor.x-180)<1e-8 && Math.abs(actor.y-136)<1e-8,'actual shove equals the receipt at frame delta '+dt+' for '+start);
    assert.equal(actor[timer],0,'impulse completes exactly');
  }
}

// Grounded downward camera aim must not scale away a paid horizontal pursuit bonus.
const savedGroundProfile = windowStub.Combat.meleeLungeProfile;
const savedGroundRoster = deps.hostileObjects;
const profileStart=coreSource.indexOf('  function meleeLungeProfile(');
const profileEnd=coreSource.indexOf('  // Shared held-windup curve.',profileStart);
assert(profileStart>=0 && profileEnd>profileStart,'real lunge profile extraction boundaries');
windowStub.Combat.meleeLungeProfile=vm.runInNewContext(coreSource.slice(profileStart,profileEnd)+'\nmeleeLungeProfile',{
  THREE:{MathUtils:{clamp:(n,a,b)=>Math.max(a,Math.min(b,n)),lerp:(a,b,t)=>a+(b-a)*t}},
  deps:{TILE:64},MAX_MELEE_AIM_PITCH_RAD:Math.PI/2,MELEE_LEAP_START_PITCH_RAD:12*Math.PI/180,
});
deps.hostileObjects = [];
player.x = 0; player.y = 0; player.lunging = false;
player.lungeLandingPending = false; player.lungeFlightWorldY = null;
perspectivePointY = -9.45; // From the .55 body origin to x=10: -45 degrees.
deps.beginCombatLunge(384, .4, 0, {rangePx:64, halfConeRad:Math.PI, comboPursuit:true, comboPursuitPx:320});
assert(Math.abs(player.lungeDistancePx - 352) < 1e-6, 'only authored 64px is halved; all 320px earned travel survives');
assert(Math.abs(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.restoredGroundPursuitPx - 160) < 1e-6);
player.lunging = false;
player.lungeLandingPending=true;player.lungeFlightWorldY=2;
deps.beginCombatLunge(384,.4,0,{rangePx:64,halfConeRad:.2,comboPursuit:true,comboPursuitPx:320});
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.restoredGroundPursuitPx,0,'existing aerial chain must not receive ground-only correction');
player.lunging=false;player.lungeLandingPending=false;player.lungeFlightWorldY=null;
player._freeJump={phase:'air'};
deps.beginCombatLunge(384,.4,0,{rangePx:64,halfConeRad:.2,comboPursuit:true,comboPursuitPx:320});
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.restoredGroundPursuitPx,0,'native free jump is not grounded');
player.lunging=false;delete player._freeJump;
// A native descending receipt must survive camera reprojection for narrow cones.
const descentReceipt={downward:true};
windowStub.BattleTactics={activeLungeReceipt:()=>descentReceipt,hasTransferredVault:()=>true};
player.lungeFlightStartWorldY=3;
perspectivePointY=-6.45; // Physical origin 3.55 to x=10: -45 degrees.
deps.beginCombatLunge(128,.4,0,{rangePx:64,halfConeRad:.2});
assert.equal(player.lungeDirectFlightStrength,1,'narrow descending lunges retain full direct flight');
assert.equal(player.lungeFlightWorldY,3,'camera bridge preserves native physical takeoff');
assert(Math.abs(player.lungeVerticalTravelUnits+Math.SQRT2)<1e-6,'downward component follows the 3D vector');
assert(Math.abs(player.lungeDistancePx-128/Math.SQRT2)<1e-6,'horizontal component follows the same vector');
delete windowStub.BattleTactics;
player.lunging=false;player.lungeFlightWorldY=null;player.lungeLandingPending=false;
perspectivePointY=-9.45;
windowStub.ResourceSystem={movementMultiplier:()=>.5};
deps.beginCombatLunge(384,.4,0,{rangePx:64,halfConeRad:Math.PI,comboPursuit:true,comboPursuitPx:320});
assert(Math.abs(player.lungeDistancePx-336)<1e-6,'mobility scales only the authored component, never the 320px earned credit');
player.lunging=false;
windowStub.ResourceSystem={movementMultiplier:()=>4};
deps.beginCombatLunge(384,.4,0,{rangePx:64,halfConeRad:Math.PI,comboPursuit:true,comboPursuitPx:320});
assert(Math.abs(player.lungeDistancePx-448)<1e-6,'large mobility cannot magnify already-earned displacement');
player.lunging=false;
// Predict the fixed endpoint from a real prior victim, not the full historical credit.
const predictedVictim={x:100,y:0,health:100,areaId:'test',knockbackT:.2,knockbackVX:75,knockbackVY:0};
deps.hostileObjects=[predictedVictim];
const predictionHitTest={rangePx:64,halfConeRad:Math.PI,comboPursuit:true,comboPursuitPx:320,comboPursuitContacts:new Map([[predictedVictim,320]])};
deps.beginCombatLunge(384,.4,0,predictionHitTest);
assert(Math.abs(player.lungeDistancePx-83)<1e-6,'fixed endpoint uses remaining 15px knockback and 32px stop margin');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.predictiveCapPx,83);
player.lunging=false;
predictedVictim.knockbackT=0;
deps.beginCombatLunge(384,.4,0,predictionHitTest);
assert(Math.abs(player.lungeDistancePx-68)<1e-6,'already-completed knockback is not added again');
player.lunging=false;
predictedVictim.y=200;
deps.beginCombatLunge(384,.4,0,predictionHitTest);
assert(Math.abs(player.lungeDistancePx-128)<1e-6,'off-axis receipt cannot fund pursuit toward empty space');
player.lunging=false;
predictedVictim.y=0;deps.hostileObjects=[];
deps.beginCombatLunge(384,.4,0,predictionHitTest);
assert(Math.abs(player.lungeDistancePx-128)<1e-6,'despawned prior victim cannot fund a new lunge');
assert(!('comboPursuitContacts' in player.lungeHitTest),'movement state never retains actor receipt maps');
player.lunging=false;
const farVictim={...predictedVictim,x:500};
deps.hostileObjects=[predictedVictim,farVictim];
predictedVictim.x=400;
const perTargetTest={...predictionHitTest,comboPursuitContacts:new Map([[predictedVictim,10],[farVictim,320]])};
deps.beginCombatLunge(384,.4,0,perTargetTest);
assert(Math.abs(player.lungeDistancePx-138)<1e-6,'nearer victim cannot borrow the farther victim’s receipt');
player.lunging=false;deps.hostileObjects=[];
delete windowStub.ResourceSystem;
player.lunging=false;
deps.beginCombatLunge(384, .4, 0, {rangePx:64, halfConeRad:Math.PI});
assert(Math.abs(player.lungeDistancePx - 192) < 1e-6, 'unearned downward travel retains the old profile');
player.lunging = false; perspectivePointY = 10.55;
deps.beginCombatLunge(384, .4, 0, {rangePx:64, halfConeRad:Math.PI, comboPursuit:true, comboPursuitPx:320});
assert(Math.abs(player.lungeDistancePx - 384*.75*Math.cos(Math.PI/4)) < 1e-6, 'upward pursuit retains its real 3D budget');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.restoredGroundPursuitPx,0);
player.lunging=false;player.lungeFlightWorldY=null;
const savedPredictBox=targetBox, savedPredictX=target.x, savedPredictY=target.y;
target.x=192;target.y=0;deps.hostileObjects=[target];
targetBox={min:{x:2.9,y:3.45,z:-.1},max:{x:3.1,y:3.65,z:.1}};
const aerialReceipt={rangePx:64,halfConeRad:Math.PI,comboPursuit:true,comboPursuitPx:320,comboPursuitContacts:new Map([[target,320]])};
deps.beginCombatLunge(384,.4,0,aerialReceipt);
const aerialCap=192-32/Math.sqrt(2);
assert(Math.abs(player.lungeDistancePx-aerialCap)<1e-6,'upward pursuit caps the horizontal component against the predicted 3D position');
assert(Math.abs(player.lungeVerticalTravelUnits-aerialCap/64)<1e-6,'upward pursuit also caps vertical movement by the same fraction');
player.lunging=false;player.lungeFlightWorldY=null;
target.x=112;targetBox={min:{x:1.5,y:0,z:-.5},max:{x:2,y:1,z:.5}};
target.knockbackT=.2;target.knockbackVX=100;target.knockbackVY=0;
perspectivePointY=.55;
deps.beginCombatLunge(384,.4,0,{...aerialReceipt,halfConeRad:.2});
const committedPrediction=windowStub.HobunjiCombatCameraAlignment.committedMeleeTarget();
assert(Math.abs(committedPrediction.point.x-1.8125)<1e-6,'exact reticle endpoint freezes at the predicted victim position');
assert(!('actor' in committedPrediction),'public reticle snapshot must not retain actor references');
delete target.knockbackT;delete target.knockbackVX;delete target.knockbackVY;
target.x=savedPredictX;target.y=savedPredictY;targetBox=savedPredictBox;
player.lunging = false; player.lungeFlightWorldY = null; player._cookieAirborne = false;
deps.hostileObjects = savedGroundRoster;
windowStub.Combat.meleeLungeProfile = savedGroundProfile;

// Circular pursuit stays flat even with an elevated camera target. Neither
// the travel reconstruction nor a swept sample may pitch the attack upward.
const savedPursuitBox = targetBox;
targetBox = { min: { x: 1.4, y: 2, z: -.1 }, max: { x: 1.6, y: 3, z: .1 } };
perspectivePointY = 3;
player.x = 0;
player.y = 0;
player.lunging = false;
deps.beginCombatLunge(384, .4, 0, { rangePx: 64, halfConeRad: Math.PI, horizontalOnly: true, comboPursuit: true });
assert.equal(player.lungeAimPitch, 0, 'horizontal circle keeps zero pitch despite elevated reticle');
assert.equal(player.lungeVerticalTravelUnits, 0, 'horizontal circle has no upward displacement');
assert.equal(player.lungeDistancePx, 384, 'horizontal circle retains the full earned travel budget');
player.x = 64;
windowStub.Combat.update(.016);
assert.equal(player.lungeDistancePx, 384, 'elevated box cannot stop a flat circle');
targetBox = savedPursuitBox;
player.x = 80;
windowStub.Combat.update(.016);
assert.equal(player.lungeDistancePx, 0, 'reachable ground-level box still stops a flat circle');
delete windowStub.Combat.comboData;

// The production core's cookie test must also own vertical-only swept
// lunge stops. Use the real intersection functions with this test's collider shim.
const cookieGeometryStart=coreSource.indexOf('  function oblateContainsOffset(');
const cookieGeometryEnd=coreSource.indexOf('  function rememberMeleeColliderDebug(',cookieGeometryStart);
assert(cookieGeometryStart>=0 && cookieGeometryEnd>cookieGeometryStart);
const cookieGeometry=vm.runInNewContext(coreSource.slice(cookieGeometryStart,cookieGeometryEnd)+'\noblateIntersectsBox');
const originalVolume=windowStub.Combat.meleeColliderVolume;
windowStub.Combat.oblateIntersectsBox=cookieGeometry;
windowStub.Combat.meleeColliderVolume=function(actor,opts) {
  const volume=originalVolume.call(this,actor,opts);
  if(opts.halfConeRad>=Math.PI){
    volume.shape='oblate-spheroid';
    volume.horizontalRangeWorld=volume.rangeWorld;
    volume.halfHeightWorld=volume.rangeWorld*.5;
    volume.verticalRiseWorld=0;
    volume.origin.y=actor.lungeFlightWorldY+.5;
  }
  return volume;
};
player.x=0;
player.y=0;
player.lunging=false;
perspectivePointY=4;
targetBox={min:{x:-.1,y:1.5,z:-.1},max:{x:.1,y:1.6,z:.1}};
deps.beginCombatLunge(384,.4,0,{rangePx:64,halfConeRad:Math.PI,comboPursuit:true});
assert(player.lungeVerticalTravelUnits>0,'circular attack may lunge upward');
player.lungeFlightWorldY=2; // Simulate a slow frame passing the target vertically.
windowStub.Combat.update(.016);
assert.equal(player.lungeDistancePx,0,'vertical-only cookie sweep stops on the elevated target');
assert(Math.abs(player.lungeFlightWorldY-.75)<.01,'clamp follows first 3D cookie entry: '+player.lungeFlightWorldY);
assert.equal(player.lungeVerticalTravelUnits,0,'contact freezes further vertical displacement');
// A final low-FPS frame can pass the target before the staged strike fires.
player.x=0;
player.y=0;
player.lunging=false;
deps.beginCombatLunge(384,.4,0,{rangePx:64,halfConeRad:Math.PI});
player.lungeFlightWorldY=2;
player.lunging=false;
player.lungeT=0;
player._cookieFinalSweep=true;
windowStub.Combat.update(.016);
assert(Math.abs(player.lungeFlightWorldY-.75)<.01,'final-frame sweep clamps before strike');
assert.equal(player._cookieFinalSweep,false,'completion receipt consumed once');
assert.equal(player.lunging,false,'clamping the final frame never restarts movement');
windowStub.Combat.meleeColliderVolume=originalVolume;
delete windowStub.Combat.oblateIntersectsBox;
targetBox=savedPursuitBox;
player.lungeLandingPending=false;
player._cookieAirborne=false;

// Charged/elevated lunges freeze only horizontal travel and retain their arc.
perspectivePointY = 0.55; // Forward aim is airborne under the new pitch-only rule.
player.x = 0;
player.y = 0;
player.lunging = false;
deps.beginCombatLunge(192, 0.4, 0.6, { rangePx: 64, halfConeRad: 0.2 });
assert.equal(player.lungeHitTest.rangePx, 32, 'hop lunge uses the same half-length cancellation cone');
player.x = 128;
windowStub.Combat.update(0.016);
assert.equal(player.lunging, true, 'hop lunge keeps its vertical arc alive after range entry');
assert.equal(player.lungeDistancePx, 0, 'hop lunge freezes horizontal travel at range entry');
assert.equal(player.lungeHitTest, null, 'hop lunge stops re-testing once its horizontal endpoint is fixed');
assert(nativeUpdateCalls >= 2, 'native Combat.update continues to run through the bridge');

// Grounded earned cone travel owns the same explicit final-frame handoff as cookies.
player.x=0;player.y=0;player.lunging=false;player.lungeLandingPending=false;player.lungeFlightWorldY=null;
perspectivePointY=.15;
deps.beginCombatLunge(640,.1,0,{rangePx:64,halfConeRad:.2,comboPursuit:true,comboPursuitPx:320});
player.x=320;player.lungeT=0;player.lunging=false;
player._comboPursuitFinalSweep=true;
windowStub.Combat.update(.1);
assert(player.x>57&&player.x<58.5,'final earned cone frame clamps at first reachable contact');
assert.equal(player._comboPursuitFinalSweep,false,'earned final receipt is consumed exactly once');
assert.equal(player.lunging,false,'final cone sweep never restarts travel');
const earnedStopX=player.x;
windowStub.Combat.update(.1);
assert.equal(player.x,earnedStopX,'no repeated post-completion rewind');
assert.match(gameSource,/player\._comboPursuitFinalSweep = !airborne && player\.lungeHitTest\?\.comboPursuit === true/,'native movement publishes only grounded pursuit completion');

// Restore the pre-#2334 lifetime: ordinary completed movement is no longer eligible for a post-hoc sweep.
player.x = 0;
player.y = 0;
player.lunging = false;
perspectivePointY = 0.15;
deps.beginCombatLunge(640, 0.1, 0, { rangePx: 64, halfConeRad: 0.2 });
player.x = 320;
player.lungeT = 0;
player.lunging = false;
const completedStopCount = windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lungeEarlyStopCount;
windowStub.Combat.update(0.1);
assert.equal(player.x, 320, 'completed lunge is not rewound by an extra sweep');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lungeEarlyStopCount, completedStopCount);
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().activeLungeReticleTarget, null);
player.x += 150;
windowStub.Combat.update(0.016);
assert.equal(player.x, 470, 'unrelated later movement is not swept');
const debug = windowStub.HobunjiCombatCameraAlignment.debugSnapshot();
assert.equal(debug.stagedActionCommitInstalled, true, 'staged strike ownership wrapper is installed');
assert.equal(debug.exactReticleAlignmentInstalled, true);
assert.equal(debug.combatUpdateSweepInstalled, true);
assert(debug.reticleBoxHitCount >= 1);
assert(debug.lungeEarlyStopCount >= 2);
assert.equal(debug.lastLunge.attackRangePx, 64, 'debug keeps the true strike range visible');
assert.equal(debug.lastLunge.cancelRangePx, 32, 'debug exposes the half-length lunge-cancel range separately');
assert.equal(debug.lungeSweepMode, 'piggyback-existing-combat-update-no-independent-loop');
console.log('exact reticle hitbox + half-range swept lunge-stop regression passed');

// Golden reference: the restored v7 collision implementation, retained in
// the regression only. It must not track future optimized implementations.
const legacyGeometry = String.raw`  function boxSamplePoints(box, origin) {
    const center = {
      x: (box.min.x + box.max.x) * 0.5,
      y: (box.min.y + box.max.y) * 0.5,
      z: (box.min.z + box.max.z) * 0.5,
    };
    const closest = {
      x: Math.max(box.min.x, Math.min(box.max.x, origin.x)),
      y: Math.max(box.min.y, Math.min(box.max.y, origin.y)),
      z: Math.max(box.min.z, Math.min(box.max.z, origin.z)),
    };
    const points = [closest];
    for (const x of [box.min.x, center.x, box.max.x]) {
      for (const y of [box.min.y, center.y, box.max.y]) {
        for (const z of [box.min.z, center.z, box.max.z]) points.push({ x, y, z });
      }
    }
    return points;
  }

  function colliderIntersectsBox(collider, box) {
    if (!collider || !finiteBox(box)) return false;
    const direct = rayBoxInterval({ origin: collider.origin, direction: collider.direction }, box);
    if (direct && direct.enter <= collider.rangeWorld) return true;

    for (const point of boxSamplePoints(box, collider.origin)) {
      const dx = point.x - collider.origin.x;
      const dz = point.z - collider.origin.z;
      const horizontalDistance = Math.hypot(dx, dz);
      const pointYaw = horizontalDistance > 1e-6 ? Math.atan2(dz, dx) : collider.yaw;
      const yawDelta = Math.abs(Math.atan2(Math.sin(pointYaw - collider.yaw), Math.cos(pointYaw - collider.yaw)));
      const radialFraction = collider.horizontalRangeWorld > 1e-6
        ? horizontalDistance / collider.horizontalRangeWorld
        : (horizontalDistance <= 1e-6 ? 0 : Infinity);
      const centerY = collider.origin.y + collider.verticalRiseWorld * radialFraction;
      const verticalOffset = Math.abs(point.y - centerY);
      if (radialFraction <= 1 && yawDelta <= collider.halfConeRad && verticalOffset <= collider.halfHeightWorld) return true;
    }
    return false;
  }

  function lungeColliderAt(liveDeps, player, hitTest, sampleX, sampleY) {
    const combat = window.Combat;
    if (typeof combat?.meleeColliderVolume !== 'function') return null;
    const yaw = Math.atan2(Number(player.lungeDirY) || 0, Number(player.lungeDirX) || 0);
    const pitch = Number(player.lungeAimPitch) || 0;
    const base = combat.meleeColliderVolume(player, {
      rangePx: hitTest?.rangePx,
      halfConeRad: hitTest?.halfConeRad,
      yaw,
      pitch,
    });
    if (!base?.origin || !base?.direction) return null;
    const tile = Number(liveDeps?.TILE) || 64;
    const origin = {
      x: (Number(sampleX) || 0) / tile,
      y: Number(base.origin.y) || 0,
      z: (Number(sampleY) || 0) / tile,
    }; // Logical lunge position replaces the render-frame-cached player X/Z.
    const committedTarget = activeLungeTarget();
    let direction = {
      x: Number(base.direction.x) || 0,
      y: Number(base.direction.y) || 0,
      z: Number(base.direction.z) || 0,
    };
    let resolvedYaw = Number(base.yaw) || yaw;
    let resolvedPitch = Number(base.pitch) || pitch;
    if (committedTarget?.point) {
      const dx = committedTarget.point.x - origin.x;
      const dy = committedTarget.point.y - origin.y;
      const dz = committedTarget.point.z - origin.z;
      const length = Math.hypot(dx, dy, dz);
      if (length > EPSILON) {
        direction = { x: dx / length, y: dy / length, z: dz / length };
        resolvedYaw = Math.atan2(direction.z, direction.x);
        resolvedPitch = Math.asin(Math.max(-1, Math.min(1, direction.y)));
      }
    }
    return {
      ...base,
      origin,
      direction,
      yaw: resolvedYaw,
      pitch: resolvedPitch,
      horizontalRangeWorld: (Number(base.rangeWorld) || 0) * Math.cos(resolvedPitch),
      verticalRiseWorld: (Number(base.rangeWorld) || 0) * Math.sin(resolvedPitch),
    }; // Every sweep sample re-roots toward the frozen endpoint instead of drifting back to the old horizon direction.
  }


  function hostileInsideLungeAt(liveDeps, player, hitTest, sampleX, sampleY) {
    const collider = lungeColliderAt(liveDeps, player, hitTest, sampleX, sampleY);
    if (!collider) return false;
    const currentArea = liveDeps?.getCurrentArea?.();
    for (const target of liveDeps?.hostileObjects || []) {
      if (!target || target.health <= 0 || target.areaId !== currentArea || target._denHidden) continue;
      const box = window.RangedWeapons?.actorHitbox?.(target)?.box;
      if (finiteBox(box)) {
        if (colliderIntersectsBox(collider, box)) return true;
        continue;
      }
      // Same compatibility fallback as combat-core.meleeHit when an actor's
      // portrait has not mounted yet.
      const dx = (Number(target.x) || 0) - (Number(sampleX) || 0);
      const dz = (Number(target.y) || 0) - (Number(sampleY) || 0);
      const distancePx = Math.hypot(dx, dz);
      const pointYaw = Math.atan2(dz, dx);
      const yawDelta = Math.abs(Math.atan2(Math.sin(pointYaw - collider.yaw), Math.cos(pointYaw - collider.yaw)));
      if (distancePx <= Math.max(0, Number(hitTest?.rangePx) || 0) && yawDelta <= collider.halfConeRad) return true;
    }
    return false;
  }

`;
const legacySweep = String.raw`  function resolveSweptLungeEntry(liveDeps) {
    const player = liveDeps?.player;
    if (!player?.lunging) {
      lungeSweepAnchor = null;
      activeLungeReticleTarget = null; // Natural lunge completion releases movement's frozen endpoint without touching the newest attack's strike target.
      return false;
    }
    const current = { x: Number(player.x) || 0, y: Number(player.y) || 0 };
    const hitTest = player.lungeHitTest;
    if (!hitTest) {
      lungeSweepAnchor = current;
      return false;
    }
    const start = lungeSweepAnchor || current;
    const segmentX = current.x - start.x;
    const segmentY = current.y - start.y;
    const segmentLength = Math.hypot(segmentX, segmentY);
    if (!(segmentLength > EPSILON)) {
      lungeSweepAnchor = current;
      return false;
    }

    // Reuse the movement sweep's quarter-tile spatial resolution, then bisect
    // the first entering interval. This runs only while a combat lunge is
    // active and uses Combat's already-existing once-per-frame tick.
    const maxStepPx = Math.max(1, (Number(liveDeps?.TILE) || 64) * 0.25);
    const steps = Math.max(1, Math.ceil(segmentLength / maxStepPx));
    let previousAlpha = 0;
    for (let step = 0; step <= steps; step++) {
      const alpha = step / steps;
      const sampleX = start.x + segmentX * alpha;
      const sampleY = start.y + segmentY * alpha;
      if (!hostileInsideLungeAt(liveDeps, player, hitTest, sampleX, sampleY)) {
        previousAlpha = alpha;
        continue;
      }

      let low = step === 0 ? 0 : previousAlpha;
      let high = alpha;
      for (let i = 0; i < 8 && high - low > 1e-4; i++) {
        const mid = (low + high) * 0.5;
        const midX = start.x + segmentX * mid;
        const midY = start.y + segmentY * mid;
        if (hostileInsideLungeAt(liveDeps, player, hitTest, midX, midY)) high = mid;
        else low = mid;
      }
      player.x = start.x + segmentX * high;
      player.y = start.y + segmentY * high;
      stopLungeAtCurrentPosition(liveDeps, player);
      lungeSweepAnchor = { x: player.x, y: player.y };
      lungeEarlyStopCount++;
      lastLungeSweep = {
        at: Date.now(),
        from: { ...start },
        attempted: { ...current },
        stopped: { x: player.x, y: player.y },
        segmentLengthPx: segmentLength,
        cancelRangePx: Number(hitTest?.rangePx) || 0,
        halfConeRad: Number(hitTest?.halfConeRad) || 0,
      };
      return true;
    }

    lungeSweepAnchor = current;
    return false;
  }

`;
const replaceSection = (text, start, end, replacement) => {
  const from = text.indexOf(start), to = text.indexOf(end, from);
  assert(from >= 0 && to > from, 'reference injection boundaries are present');
  return text.slice(0, from) + replacement + text.slice(to);
};
let referenceSource = replaceSection(source, '  // All three heights share', '  function stopLungeAtCurrentPosition(', legacyGeometry);
referenceSource = replaceSection(referenceSource, '  function resolveSweptLungeEntry(', '  // Movement already swept solid tiles', legacySweep);
function parityWorld(text) {
  const counts = { base: 0, hitbox: 0 };
  const world = {
    RangedWeapons: { actorHitbox(actor) { counts.hitbox++; return actor.__targetableHitbox ? actor.__targetableHitbox() : actor.box ? { box: actor.box } : null; } },
    Combat: {
      meleeColliderVolume(actor, opts) {
        counts.base++;
        const { yaw, pitch } = opts, rangeWorld = opts.rangePx / 64;
        return {
          origin: { x: actor.x / 64, y: actor.height, z: actor.y / 64 },
          direction: { x: Math.cos(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: Math.sin(yaw) * Math.cos(pitch) },
          yaw, pitch, rangeWorld, horizontalRangeWorld: rangeWorld * Math.cos(pitch),
          verticalRiseWorld: rangeWorld * Math.sin(pitch), halfConeRad: opts.halfConeRad,
          halfHeightWorld: actor.halfHeight,
        };
      },
    },
  };
  const exposed = text.replace('  install();\n})();', `  window.parity = {
    colliderIntersectsBox, resolveSweptLungeEntry,
    setAnchor: p => { lungeSweepAnchor = p; },
    setTarget: p => { activeLungeReticleTarget = p; },
  };\n})();`);
  assert.notEqual(exposed, text);
  vm.runInNewContext(exposed, { window: world, Date, Math, console });
  return { ...world.parity, counts, debug: world.HobunjiCombatCameraAlignment.debugSnapshot };
}
const before = parityWorld(referenceSource), after = parityWorld(source);
let paritySeed = 0x6c756e67;
const random = (a, b) => {
  paritySeed = (Math.imul(paritySeed, 1664525) + 1013904223) >>> 0;
  return a + (b - a) * paritySeed / 4294967296;
};
const parityBox = (x, y, z, w, h, d) => ({
  min: { x: x - w, y: y - h, z: z - d },
  max: { x: x + w, y: y + h, z: z + d },
});
let boxHits = 0;
for (let i = 0; i < 22000; i++) {
  const yaw = random(-Math.PI, Math.PI), pitch = random(-Math.PI / 2, Math.PI / 2), range = random(0, 6);
  const collider = {
    origin: { x: random(-2, 2), y: random(0, 3), z: random(-2, 2) },
    direction: { x: Math.cos(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: Math.sin(yaw) * Math.cos(pitch) },
    yaw, pitch, rangeWorld: range, horizontalRangeWorld: range * Math.cos(pitch), verticalRiseWorld: range * Math.sin(pitch),
    halfConeRad: random(0, Math.PI), halfHeightWorld: random(0.1, 2),
  };
  const box = parityBox(random(-5, 5), random(-2, 6), random(-5, 5), random(0, 2), random(0, 2), random(0, 2));
  const expected = before.colliderIntersectsBox(collider, box);
  assert.equal(after.colliderIntersectsBox(collider, box), expected, 'box parity case ' + i);
  boxHits += Number(expected);
}
assert(boxHits > 1000, 'random fixture exercises positive as well as negative contacts');
let sweepStops = 0;
for (let i = 0; i < 1600; i++) {
  const yaw = random(-Math.PI, Math.PI), pitch = random(-1.57, 1.57), length = random(0.01, 640);
  const start = { x: random(-128, 128), y: random(-128, 128) };
  const p = {
    x: start.x + Math.cos(yaw) * length, y: start.y + Math.sin(yaw) * length,
    height: random(-1, 4), halfHeight: random(.1, 1.5), lunging: i % 13 !== 0,
    lungeAimPitch: pitch, lungeDirX: Math.cos(yaw), lungeDirY: Math.sin(yaw),
    lungeHitTest: { rangePx: random(0, 320), halfConeRad: random(0, Math.PI) },
    lungeHopUnits: i % 3 === 0 ? .6 : 0, lungeDirectFlightStrength: i % 4 === 0 ? 1 : 0,
    lungeDistancePx: length, lungeHopCurrent: .1,
  };
  const targets = Array.from({ length: i % 15 }, (_, j) => {
    const along = random(-80, length + 100);
    const x = start.x + Math.cos(yaw) * along + random(-120, 120);
    const y = start.y + Math.sin(yaw) * along + random(-120, 120);
    return {
      x, y, health: j % 7 === 6 ? 0 : 100, areaId: j % 9 === 8 ? 'other' : 'a', _denHidden: j % 11 === 10,
      box: j % 5 === 4 ? null : parityBox(x / 64, random(-2, 5), y / 64, random(.02, 1.4), random(.02, 2), random(.02, 1.4)),
    };
  });
  const aim = i % 4 ? { point: {
    x: (start.x + Math.cos(yaw) * length * 1.1) / 64,
    y: random(-1, 6), z: (start.y + Math.sin(yaw) * length * 1.1) / 64,
  } } : null;
  const run = (implementation) => {
    const actor = { ...p, lungeHitTest: { ...p.lungeHitTest } };
    implementation.setAnchor({ ...start });
    implementation.setTarget(aim);
    const result = implementation.resolveSweptLungeEntry({
      TILE: 64, player: actor, hostileObjects: targets, getCurrentArea: () => 'a', getActorWorldY: () => 0,
    });
    return { result, actor };
  };
  const expected = run(before), actual = run(after);
  // Both implementations mutate the same kind of host object, including
  // stopping position, hop/flight fields, and retained/cancelled hit test.
  assert.deepEqual(actual, expected, 'whole sweep parity case ' + i);
  sweepStops += Number(expected.result);
}
assert(sweepStops > 500 && sweepStops < 1600, 'fixture includes both stops and misses');
assert(after.counts.base < before.counts.base / 2, 'base collider work falls substantially');
assert(after.counts.hitbox < before.counts.hitbox / 2, 'repeated hitbox work falls substantially');
console.log('lunge parity: 22000 box cases, 1600 sweeps; work counts', before.counts, after.counts);


// The actual game uses a Set. A sweep must never retain an actor's box,
// missing-box fallback, health/area/den eligibility, or the player's base
// height across frames. Exercise a single continuous lunge with no re-anchoring.
function sequenceFixture(implementation) {
  const actor = { x: 0, y: 0, height: .5, halfHeight: .5, lunging: true,
    lungeAimPitch: 0, lungeDirX: 1, lungeDirY: 0, lungeHitTest: { rangePx: 32, halfConeRad: .3 },
    lungeHopUnits: 0, lungeDistancePx: 200 };
  const target = { x: 200, y: 0, health: 100, areaId: 'a', box: null };
  const removed = { x: 20, y: 0, health: 0, areaId: 'a', box: parityBox(.3, .5, 0, .2, .4, .1) };
  const roster = new Set([removed, target]);
  const deps = { TILE: 64, player: actor, hostileObjects: roster, getCurrentArea: () => 'a' };
  implementation.setAnchor({ x: 0, y: 0 });
  implementation.setTarget(null);
  const frames = [];
  const step = (x) => {
    actor.x = x;
    const result = implementation.resolveSweptLungeEntry(deps);
    frames.push({ result, x: actor.x, lunging: actor.lunging });
  };
  step(16); // No rendered box; the far logical position must miss.
  target.box = parityBox(.6, 2.5, 0, .05, .1, .1);
  actor.height = .5;
  step(32); // New box horizontally nearby but vertically unreachable.
  target.box = parityBox(.95, 2.5, 0, .05, .1, .1);
  target._denHidden = true;
  actor.height = 2.5;
  roster.delete(removed);
  step(48); // Now reachable in 3D, but hidden.
  target._denHidden = false;
  target.areaId = 'other';
  step(64); // Other area cannot halt the lunge.
  target.areaId = 'a';
  target.box = parityBox(1.75, 2.5, 0, .05, .1, .1); // Moved between frames.
  step(96);
  step(110); // Completed movement cannot rewind an unrelated move.
  return frames;
}
const referenceFrames = sequenceFixture(before);
const optimizedFrames = sequenceFixture(after);
assert.deepEqual(optimizedFrames, referenceFrames);
assert.deepEqual(optimizedFrames.map(f => f.result), [false, false, false, false, true, false]);
assert(Math.abs(optimizedFrames[4].x - 76.8) < .1, 'latest box and new player elevation determine contact');
assert.equal(optimizedFrames[5].x, 110);

// A custom hitbox provider may return a different box or a shared scratch
// object on repeated reads. Retain the original per-sample behavior for it.
function customFixture(implementation) {
  const actor = { x: 128, y: 0, height: .5, halfHeight: .5, lunging: true,
    lungeAimPitch: 0, lungeDirX: 1, lungeDirY: 0,
    lungeHitTest: { rangePx: 32, halfConeRad: .2 }, lungeHopUnits: 0, lungeDistancePx: 128 };
  let reads = 0;
  const target = { x: 200, y: 0, health: 100, areaId: 'a',
    __targetableHitbox() {
      reads++;
      return { box: reads < 2 ? parityBox(20, .5, 0, .1, .2, .1) : parityBox(.7, .5, 0, .1, .2, .1) };
    } };
  implementation.setAnchor({ x: 0, y: 0 });
  implementation.setTarget(null);
  const result = implementation.resolveSweptLungeEntry({ TILE: 64, player: actor,
    hostileObjects: new Set([target]), getCurrentArea: () => 'a' });
  return { result, reads, x: actor.x };
}
const customBefore = customFixture(before), customAfter = customFixture(after);
assert.deepEqual(customAfter, customBefore);
assert(customAfter.result && customAfter.reads > 1, 'custom hitbox changes are not cached');
assert.equal(after.debug().lastLungeSweepWork.stopped, true);
assert.equal(after.debug().lastLungeSweepWork.hitboxLookups, customAfter.reads);
assert.equal(after.debug().lastLungeSweepWork.baseColliderBuilds, 1);
assert.equal(after.debug().lastLungeSweepWork.segmentLengthPx, 128);

// Exact contact boundaries, degenerate boxes, the vertical-axis epsilon and
// zero range are poorly represented by continuous random input.
let boundaryCases = 0;
for (const pitch of [-Math.PI / 2, -Math.PI / 2 + 1e-7, 0, Math.PI / 2 - 1e-7, Math.PI / 2]) {
  for (const range of [0, 1e-7, 1, 4]) {
    for (const halfConeRad of [0, 1e-7, .2, Math.PI]) {
      const collider = { origin: { x: 0, y: .5, z: 0 },
        direction: { x: Math.cos(pitch), y: Math.sin(pitch), z: 0 },
        yaw: 0, pitch, rangeWorld: range, horizontalRangeWorld: range * Math.cos(pitch),
        verticalRiseWorld: range * Math.sin(pitch), halfConeRad, halfHeightWorld: .5 };
      for (const radial of [0, 1e-6, .5, 1, 1 + 1e-12]) {
        for (const heightOffset of [-.5 - 1e-12, -.5, 0, .5, .5 + 1e-12]) {
          const distance = collider.horizontalRangeWorld * radial;
          const box = parityBox(Math.cos(halfConeRad) * distance,
            .5 + collider.verticalRiseWorld * radial + heightOffset,
            Math.sin(halfConeRad) * distance, 0, 0, 0);
          assert.equal(after.colliderIntersectsBox(collider, box), before.colliderIntersectsBox(collider, box),
            'exact degenerate contact boundary ' + boundaryCases++);
        }
      }
    }
  }
}
assert.equal(boundaryCases, 2000);
console.log('lunge audit: multi-frame Set roster, custom provider, and 2000 exact boundary cases passed');
