#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/combat/combat-camera-alignment-bridge.js', 'utf8');
const coreSource = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8'); // Confirms direct reticle flight exits before legacy diminished-vertical lunge math.
const loader = fs.readFileSync('docs/js/combat/combat-config-loader.js', 'utf8');
const game = fs.readFileSync('docs/game.js', 'utf8');
const rangedFocus = fs.readFileSync('docs/js/combat/ranged-camera-focus.js', 'utf8');
const rangedWeapons = fs.readFileSync('docs/js/combat/ranged-weapons.js', 'utf8');
const debugHitboxes = fs.readFileSync('docs/js/debug-hitboxes.js', 'utf8'); // Verifies every alignment ray is exposed through the existing interaction-ray overlay.
const pixelProbe = fs.readFileSync('docs/js/pixel-probe.js', 'utf8'); // Verifies the same disagreement is readable on mobile without developer tools.
const bodyComposer = fs.readFileSync('docs/js/player-body-transform-composer.js', 'utf8'); // Verifies the final render boundary cannot re-clamp an exact shared-point head aim.
const targetingConfig = fs.readFileSync('docs/config/scratchbones-config.js', 'utf8'); // Verifies the common endpoint remains horizon-distant rather than visually close to the player.

const focusIndex = loader.indexOf('js/combat/ranged-camera-focus.js?v='); // Cache-bust strings may change independently of this ordering contract.
const alignmentIndex = loader.indexOf('js/combat/combat-camera-alignment-bridge.js?v=');
const dualRoleIndex = loader.indexOf('js/combat/ranged-dual-role-anim-style.js?v=');
assert(focusIndex >= 0 && alignmentIndex > focusIndex && dualRoleIndex > alignmentIndex,
  'camera authority bridge loads after ranged focus and before later ranged adapters');
const minimumAlignmentVersion = Number(loader.match(/HobunjiCombatCameraAlignment\?\.version\)\s*>=\s*(\d+)/)?.[1]); // Loader must require predictive-pursuit support, and agree with the shipped bridge below.
assert(minimumAlignmentVersion >= 10, 'loader requires the predictive-pursuit camera bridge or newer');
assert.match(pixelProbe, /Melee lunge sweep:[\s\S]{0,500}lastLungeSweepWork/, 'latest sweep and stop evidence are copyable in mobile Pixel Probe');
assert.doesNotMatch(source, /setInterval\s*\(/, 'alignment bridge adds no polling interval');
assert.doesNotMatch(source, /requestAnimationFrame\s*\(/, 'alignment bridge adds no animation-frame loop');
assert.doesNotMatch(source, /\.update\s*=\s*function/, 'alignment bridge does not wrap a per-frame update');

// The backwards 4c2756 camera-to-movement convergence must stay gone. Native
// shoulder movement is already camera-relative, so the rework must not mutate
// the camera to make its reticle obey a pre-existing player-forward line.
assert.doesNotMatch(game, /projectShoulderGroundHitToRootForward/,
  'game no longer projects the reticle onto a player-root-forward line');
assert.doesNotMatch(game, /_shoulderSurfCameraConvergence/,
  'game no longer stores or applies shoulder camera convergence');
assert.match(game,
  /if \(activeCameraMode === SHOULDER_SURF_MODE && \(ix !== 0 \|\| iy !== 0\)\) \{\s*const aim = shoulderPerspectiveFacingAngle\(\);/,
  'ordinary shoulder movement faces the common perspective point');
assert.match(game,
  /function currentPlayerPerspectiveTarget\(\)[\s\S]{0,4200}point:[\s\S]{0,300}cameraRay:/,
  'one finite perspective target is placed directly on the actual center camera ray');
assert.match(targetingConfig, /"perspectivePointDistanceTiles":\s*160/,
  'shared point stays effectively horizon-distant while remaining inside the 200-unit camera far plane');
assert.match(game,
  /const x = Number\(head\?\.x\) \/ TILE;[\s\S]{0,240}const z = Number\(head\?\.z\) \/ TILE;/,
  'raw-pixel head-cache coordinates are converted before perspective-point projection');
assert.match(game,
  /const cameraGuideStartDistance = Math\.max\(0\.11,[\s\S]{0,1800}camera: cameraGuideOrigin/,
  'debug camera guide starts beyond the near plane instead of projecting the camera origin');
assert.match(debugHitboxes,
  /\[p1\.x, p1\.y, p2\.x, p2\.y\]\.every\(Number\.isFinite\)/,
  'ray overlay rejects non-finite projected endpoints before drawing to Canvas2D');
assert.match(game,
  /const shoulderHeadDirection = activeCameraMode === SHOULDER_SURF_MODE[\s\S]{0,200}currentPlayerPerspectiveDirection/,
  'player head derives full yaw and pitch from its own origin to the shared point');
assert.match(game, /playerNeckJoint\.rotation\.order = 'YXZ'/,
  'player neck composes yaw before pitch so its visible 3D ray can meet the point exactly');
assert.match(game, /hobunjiPerspectiveAimLocked/,
  'shoulder aim marks its exact endpoint invariant for the final renderer boundary');
assert.match(bodyComposer, /const renderedYaw = perspectiveAimLocked\s*\? requestedYaw\s*:\s*THREE\.MathUtils\.clamp/,
  'render-time neck limiting preserves exact shared-point aim while retaining limits elsewhere');
assert.match(game,
  /function meleeAttackCurrentlyActive\(\)[\s\S]{0,500}activeTool === 'weapon'/,
  'one shared melee-activity helper owns the weapon windup/lunge definition used by body authority and committed-facing lifetime');
assert.match(game,
  /function shoulderBodyPerspectiveAuthority[\s\S]{0,500}meleeAttackCurrentlyActive\(\)[\s\S]{0,500}isPlayerAttacking[\s\S]{0,900}return 'camera-weapon'[\s\S]{0,500}return 'idle-neck-catchup'[\s\S]{0,300}return 'idle-free'/,
  'body authority distinguishes attacks, camera-owned armed stance, and unarmed free-look');
assert.match(game,
  /const perspectiveAuthority = shoulderBodyPerspectiveAuthority\(cameraFacing\);[\s\S]{0,900}facingAngle = meleeFacingOverride;[\s\S]{0,500}else if \(perspectiveAuthority === 'attack'\)[\s\S]{0,300}facingAngle = shoulderPerspectiveFacingAngle\(\);[\s\S]{0,500}else if \(perspectiveAuthority === 'camera-weapon'\)[\s\S]{0,300}facingAngle = cameraFacing;/,
  'committed melee wins; neutral armed yaw follows stable camera bearing, not movement');
assert.match(game, /setMovementHint\(player\.perpState, activeCameraMode === SHOULDER_SURF_MODE && !dialogueOpen \? rawTargetRotY :/,
  'shoulder strafe velocity cannot select the opposite portrait deadzone edge');
assert.match(game, /if \(activeCameraMode !== SHOULDER_SURF_MODE && !Number\.isFinite\(mobileArchDragAngle\).*targetAimAngle = Math\.atan2\(iy, ix\)/,
  'shoulder locomotion cannot overwrite aim');
const authoritySource = game.slice(game.indexOf('function shoulderBodyPerspectiveAuthority('), game.indexOf('// Mouse-look: on desktop'));
const authority = vm.runInNewContext('(function(){' + authoritySource + ';return shoulderBodyPerspectiveAuthority;})()', {
  activeCameraMode:'shoulderSurf', SHOULDER_SURF_MODE:'shoulderSurf', heldMode:'tool', activeTool:'weapon',
  cameraFacingAngleRad:()=>0, meleeAttackCurrentlyActive:()=>false, window:{}, facingAngle:0,
  angleDiff:(a,b)=>a-b, SHOULDER_SURF_BODY_FREE_LOOK_RAD:Math.PI/3,
});
assert.equal(authority(0),'camera-weapon');
assert.equal(authority(Math.PI/2),'camera-weapon','turning camera never changes armed authority');
assert.doesNotMatch(authoritySource,/inputStrength|movementStrength|player\.v[xy]/,'strafing cannot switch neutral body authority');
assert.match(game,
  /SHOULDER_SURF_BODY_FREE_LOOK_RAD = Math\.PI \/ 3/,
  'idle body preserves the former 60-degree independent neck allowance');
assert.match(game,
  /perspectiveAuthority === 'idle-neck-catchup'[\s\S]{0,1200}SHOULDER_SURF_BODY_CATCHUP_RATE \* dt/,
  'idle body stays independent inside 60 degrees and catches up only after the head exceeds that range');
assert.match(rangedWeapons, /isPlayerAttacking: \(\) => playerAction\?\.kind === 'fire'/,
  'ranged body authority distinguishes a shot from a reload');
assert.match(game, /Nothing in[\s\S]{0,120}writes camera rotation/,
  'idle neck-limit catch-up is explicitly isolated from unrestricted camera rotation');
assert.match(game,
  /getPlayerMovementAlignmentDebug: currentPlayerMovementAlignmentDebug/,
  'raycast debug receives the complete player movement-alignment snapshot');
for (const label of ['camera', 'head → point', 'body/movement → point', 'melee/lunge → point', 'ranged → point', 'shared perspective point']) {
  assert(debugHitboxes.includes(label), `raycast overlay labels ${label}`);
}
assert.match(pixelProbe, /Perspective point:.*cameraRay=.*beyondPlayer=.*bodyRoot=/,
  'mobile Pixel Probe reports the one 3D target, horizon distance, and current body/root authority');
assert.match(debugHitboxes, /body\/movement → point.*bodyPerspectiveAuthority/,
  'raycast overlay labels whether body/root convergence is idle-free, camera-, or attack-driven');
assert.match(pixelProbe, /Point convergence errors: head=.*bodyYaw=.*melee=.*lastLunge=.*lastRanged=/,
  'mobile Pixel Probe reports consumer-to-point errors directly');
assert.doesNotMatch(debugHitboxes, /requestAnimationFrame\s*\(|setInterval\s*\(/,
  'expanded ray debug adds no independent frame loop or polling timer');
assert.match(game, /const aimDirection = currentPlayerMeleeAimDirection\(\);/,
  'player lunge setup has one shared reticle-authored aim-direction boundary');
assert.match(game, /function currentPlayerMeleeAimDirection\(\)[\s\S]{0,900}currentPlayerPerspectiveDirection\(meleeOrigin\)/,
  'native melee aim is computed from the combat-body origin to the shared reticle point');
assert.doesNotMatch(game, /function currentPlayerMeleeAimDirection\(\)[\s\S]{0,1200}focusedHostile\?\./,
  'focused hostile lookup cannot replace melee reticle aim');
assert.doesNotMatch(game, /const lungeTarget = \(activeTool === 'weapon'[\s\S]{0,700}LUNGE_HOMING_RATE/,
  'player lunges cannot home toward an enemy after the reticle vector is committed');
assert.match(game, /aimUsesDirectReticleFlight = aimPitch >= 0[\s\S]{0,550}aimUsesDirectReticleFlight \? 1 : \(hitTest\?\.directFlightStrength \|\| 0\)/,
  'forward/upward native attacks force full direct flight along the reticle vector');
assert.match(coreSource, /MAX_MELEE_AIM_PITCH_RAD = Math\.PI \/ 2/,
  'melee reticle pitch must reach a true 90-degree vertical aim');
assert.match(coreSource, /upwardDistanceScale = 1 - 0\.5 \* upwardPitchFraction/,
  'forward/upward lunge total distance must lerp linearly from 1x at 0 degrees to 0.5x at 90 degrees');
assert.match(coreSource, /if \(direct >= 0\.999 && pitch >= 0\)[\s\S]{0,1000}return[\s\S]{0,900}const distanceScaleAtAngle/,
  'direct reticle flight exits before the legacy diminished-vertical ballistic math starts');

// All combat adapters must accept the same finite point; authored attack range
// limits reach/travel but must not create a second target endpoint.
assert.match(rangedFocus, /function rangedInteractionAimTarget[\s\S]{0,1100}resolveInteractionAimTarget\(rangeTiles, origin/,
  'ranged focus resolves the actual reticle surface before its horizon fallback');
assert.match(rangedFocus, /function meleeInteractionAimTarget[\s\S]{0,900}committedMeleeAimTarget\(origin[\s\S]{0,500}sharedPerspectiveAimTarget\(origin/,
  'melee strike direction prefers the frozen lunge endpoint before the stable perspective fallback');
assert.match(rangedWeapons, /alongMuzzle \+ def\.rangeTiles/,
  'ranged weapon fallback remains available outside shared shoulder aim');
assert.equal((game.match(/getPlayerPerspectiveTarget: currentPlayerPerspectiveTarget/g) || []).length, 2,
  'game injects the same point callback into combat and ranged initialization');

function assertVector(actual, expected, message, epsilon = 1e-9) {
  assert(actual, message);
  for (const axis of ['x', 'y', 'z']) {
    assert(Math.abs(Number(actual[axis]) - Number(expected[axis])) <= epsilon,
      `${message}: ${axis} expected ${expected[axis]}, got ${actual[axis]}`);
  }
}

function normalized(v) {
  const length = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / length, y: v.y / length, z: v.z / length };
}

const logs = [];
const player = {
  x: 128, y: 192,
  lunging: false,
  lungeHeightUnits: 1,
  lungeDirX: 0, lungeDirY: 0,
  lungeDistancePx: 0, lungeHopUnits: 0, lungeAimPitch: 0,
};
const nativeInteractionRay = () => ({
  origin: { x: -4, y: 2.4, z: 3 },
  direction: { x: 4, y: 0, z: 0 }, // deliberately non-normalized; bridge must normalize it.
});
const nativeAimRay = () => ({
  origin: { x: -4, y: 2.4, z: 3 },
  direction: { x: 1, y: 0, z: 0 },
});
const nativePerspectiveTarget = () => ({
  point: { x: 11, y: 2.4, z: 3 },
  cameraRay: nativeInteractionRay(),
  rayDistance: 15,
}); // Shared finite endpoint used by ranged and lunge assertions below.

let focusPrivateInteractionRay = null;
let baseRangedDeps = null;

// Emulates ranged-camera-focus's actual dependency contract. Its compatibility
// dependency is private to the focus resolver; ordinary interaction semantics
// remain untouched. This lightweight stand-in keeps the legacy range fallback,
// while the bridge above it preserves the injected shared-point dependency.
function focusLikeRangedInit(injectedDeps) {
  const capturedAimRay = injectedDeps.getPlayerAimRay;
  focusPrivateInteractionRay = injectedDeps.getMuzzleParallelInteractionRay || injectedDeps.getPlayerInteractionRay;
  const rangeAimRay = () => {
    const cameraRay = focusPrivateInteractionRay?.() || capturedAimRay?.();
    const dir = normalized(cameraRay.direction);
    const muzzle = {
      x: injectedDeps.player.x / injectedDeps.TILE,
      y: injectedDeps.getActorWorldY(injectedDeps.player) + 0.55,
      z: injectedDeps.player.y / injectedDeps.TILE,
    };
    const cameraToMuzzle = {
      x: muzzle.x - cameraRay.origin.x,
      y: muzzle.y - cameraRay.origin.y,
      z: muzzle.z - cameraRay.origin.z,
    };
    const alongToMuzzle = cameraToMuzzle.x * dir.x + cameraToMuzzle.y * dir.y + cameraToMuzzle.z * dir.z;
    const rangeTiles = 9;
    const rayDistance = Math.max(0.5, alongToMuzzle + rangeTiles);
    const point = {
      x: cameraRay.origin.x + dir.x * rayDistance,
      y: cameraRay.origin.y + dir.y * rayDistance,
      z: cameraRay.origin.z + dir.z * rayDistance,
    };
    return {
      origin: muzzle,
      direction: normalized({ x: point.x - muzzle.x, y: point.y - muzzle.y, z: point.z - muzzle.z }),
      point,
      rayDistance,
    };
  };
  baseRangedDeps = {
    ...injectedDeps,
    getPlayerAimRay: rangeAimRay,
  };
  return true;
}

let combatDeps = null;
function focusLikeCombatInit(injectedDeps) {
  combatDeps = injectedDeps;
  windowStub.Combat.deps = injectedDeps;
  // Emulate ranged-camera-focus's post-init replacements. The alignment bridge
  // restores native head/melee callbacks after this initializer returns.
  injectedDeps.getPlayerMeleeAimDirection = () => ({ x: 0, y: 0, z: 1 });
  injectedDeps.getPlayerMeleeAimPitch = () => 0.9;
  return true;
}

const windowStub = {
  __farmLog: message => logs.push(String(message)),
  RangedWeapons: { init: focusLikeRangedInit },
  Combat: {
    init: focusLikeCombatInit,
    deps: null,
    beginStagedAction(options = {}) { return { options }; },
    meleeLungeProfile(distancePx, pitch, hopUnits, lungeHeightUnits, pitchDistanceResistance, directFlightStrength, inRangeAirAssist) {
      windowStub._lastProfile = { distancePx, pitch, hopUnits, lungeHeightUnits, pitchDistanceResistance, directFlightStrength, inRangeAirAssist };
      if (directFlightStrength >= 0.999 && pitch >= 0) {
        const upwardDistanceScale = 1 - 0.5 * Math.max(0, Math.min(1, pitch / (Math.PI / 2)));
        return {
          distancePx: distancePx * upwardDistanceScale * Math.cos(Math.abs(pitch)),
          pitch,
          hopUnits: 0,
          lungeHeightUnits,
          pitchDistanceResistance,
          directFlightStrength: 1,
          inRangeAirAssist,
          upwardDistanceScale,
          verticalTravelUnits: (distancePx / 64) * upwardDistanceScale * Math.sin(pitch),
        };
      }
      return { distancePx, pitch, hopUnits, lungeHeightUnits, pitchDistanceResistance, directFlightStrength, inRangeAirAssist, verticalTravelUnits: 0 };
    },
  },
};

const context = { window: windowStub, Date, Math, console };
vm.runInNewContext(source, context, { filename: 'combat-camera-alignment-bridge.js' });

assert.equal(windowStub.HobunjiCombatCameraAlignment.version, minimumAlignmentVersion,
  'loader minimum matches the shipped camera-alignment bridge version');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().updateMode,
  'initialization-only-no-frame-hook');

const rangedDeps = {
  TILE: 64,
  player,
  getActorWorldY: () => 0.25,
  worldSurfaceY: () => 0,
  getPlayerInteractionRay: nativeInteractionRay,
  getPlayerAimRay: nativeAimRay,
  getPlayerPerspectiveTarget: nativePerspectiveTarget,
};
windowStub.RangedWeapons.init(rangedDeps);
assert.equal(typeof focusPrivateInteractionRay, 'function', 'focus wrapper captured its private camera ray');
assert(baseRangedDeps, 'underlying ranged initializer still receives deps');

const privateRay = focusPrivateInteractionRay();
assertVector(privateRay.origin, { x: -4, y: 2.4, z: 3 },
  'focus-private resolver keeps the TRUE camera origin');
assertVector(privateRay.direction, { x: 1, y: 0, z: 0 },
  'focus-private resolver keeps the normalized camera direction');

const ordinaryInteraction = baseRangedDeps.getPlayerInteractionRay();
assertVector(ordinaryInteraction.origin, { x: -4, y: 2.4, z: 3 },
  'ordinary RangedWeapons interaction ray keeps the real camera origin');
assertVector(ordinaryInteraction.direction, { x: 4, y: 0, z: 0 },
  'ordinary world interaction semantics remain untouched');

const focusAimRay = baseRangedDeps.getPlayerAimRay();
assertVector(focusAimRay.origin, { x: 2, y: 0.8, z: 3 },
  'actual ranged attack ray starts at the muzzle');
assert.equal(focusAimRay.rayDistance, 15,
  'focus stand-in still reports its legacy camera-ray distance');
assertVector(focusAimRay.point, { x: 11, y: 2.4, z: 3 },
  'ranged target point coincides with the injected shared perspective point');
assert(focusAimRay.direction.x > 0.98 && focusAimRay.direction.y > 0,
  'muzzle converges toward that point instead of forcing the camera toward the weapon');

const nativeMeleeDirection = () => ({ x: 0.8, y: 0.1, z: 0.2 });
const nativeMeleePitch = () => 0.1;
const meleeDeps = {
  TILE: 64,
  player,
  getActorWorldY: () => 0.25,
  getPlayerInteractionRay: nativeInteractionRay,
  getPlayerAimRay: nativeAimRay,
  getPlayerPerspectiveTarget: nativePerspectiveTarget,
  getPlayerMeleeAimDirection: nativeMeleeDirection,
  getPlayerMeleeAimPitch: nativeMeleePitch,
  beginCombatLunge(distancePx, durationS, hopUnits) {
    // Simulate the old target-derived result. The wrapper must replace this
    // displacement AFTER the native lunge has initialized its state.
    player.lunging = durationS > 0 && distancePx > 0;
    player.lungeDirX = 0;
    player.lungeDirY = 1;
    player.lungeDistancePx = distancePx;
    player.lungeHopUnits = hopUnits;
    player.lungeAimPitch = 0.9;
  },
};
windowStub.Combat.init(meleeDeps);
assert.equal(combatDeps, meleeDeps, 'underlying Combat.init still receives the original deps object');
assert.strictEqual(windowStub.Combat.deps.getPlayerMeleeAimDirection, nativeMeleeDirection,
  'native camera-derived melee/head direction is restored after focus initialization');
assert.strictEqual(windowStub.Combat.deps.getPlayerMeleeAimPitch, nativeMeleePitch,
  'native camera-derived melee/head pitch is restored after focus initialization');

player.lunging = false;
windowStub.Combat.deps.beginCombatLunge(128, 0.4, 0.3, { rangePx: 96 });
assert.equal(player.lunging, true, 'native lunge still initializes normally');
assert.equal(player.lungeDirX, 1, 'lunge horizontal X follows the centered camera ray');
assert.equal(player.lungeDirY, 0, 'lunge no longer follows a target-derived sideways direction');
assert(Math.abs(player.lungeAimPitch - Math.atan2(1.6, 9)) < 1e-9,
  'lunge pitch uses verticality from its real origin to the shared point');
const expectedPitch = Math.atan2(1.6, 9);
const expectedUpwardDistanceScale = 1 - 0.5 * (expectedPitch / (Math.PI / 2));
assert(Math.abs(player.lungeDistancePx - 128 * expectedUpwardDistanceScale * Math.cos(expectedPitch)) < 1e-9,
  'forward/upward lunge horizontal travel is the XZ component of the angle-scaled 3D attack distance');
assert.equal(player.lungeHopUnits, 0,
  'direct reticle flight removes the old curved-hop contribution entirely');
assert(Math.abs(player.lungeVerticalTravelUnits - 2 * expectedUpwardDistanceScale * Math.sin(expectedPitch)) < 1e-9,
  'forward/upward lunge vertical travel is the Y component of the same angle-scaled 3D vector');
assert.equal(windowStub._lastProfile.directFlightStrength, 1);
assert.equal(player.lungeDirectFlightStrength, 1,
  'forward/upward reticle attacks use full direct-flight authority');
assert.equal(windowStub._lastProfile.pitchDistanceResistance, 1,
  'forward/upward camera-authored lunge bypasses pitch grounding without consulting target/ledge state');
assert.equal(windowStub._lastProfile.directFlightStrength, 1,
  'bridge forces full direct flight rather than the legacy diminished-vertical model');
assert.equal(windowStub._lastProfile.inRangeAirAssist, true,
  'forward/upward camera-authored lunge marks the direct airborne path purely from aim pitch');

const debug = windowStub.HobunjiCombatCameraAlignment.debugSnapshot();
assert.equal(debug.rangedInitWrapped, true);
assert.equal(debug.combatInitWrapped, true);
assert.equal(debug.cameraRayDepsProvided, true, 'bridge handed focus the true camera-ray dependency');
assert.equal(debug.perspectiveTargetDepsProvided, true, 'bridge preserved the shared point dependency');
assert.equal(debug.nativeMeleeDirectionRestored, true);
assert.equal(debug.nativeMeleePitchRestored, true);
assert.equal(debug.lungeAuthorityInstalled, true);
assert.equal(debug.stagedActionCommitInstalled, true, 'staged melee strike ownership is installed once');
assert.equal(debug.lungeAuthorityCount, 1);
assert.equal(debug.movementAuthority, 'native-player-to-perspective-point-walk+frozen-reticle-lunge');
assert.equal(debug.rangedAuthority, 'held-launch-origin-to-reticle-target');
assertVector(debug.lastCameraRay.origin, { x: -4, y: 2.4, z: 3 }, 'debug reports true camera origin');
assertVector(debug.lastLunge.targetPoint, { x: 11, y: 2.4, z: 3 }, 'debug reports the exact shared lunge endpoint');
assert.equal(debug.lastLunge.targetSource, 'shared-perspective-point');
assert.equal(debug.lastError, null);
assert(logs.some(line => line.includes('frozen exact-reticle melee lunges/strikes')),
  'bridge installation is visible in the mobile in-game debug log');

// Resource mobility must survive the camera-authored replacement of the native lunge vector.
for (const mobility of [2, 0.5]) {
  windowStub.ResourceSystem = { movementMultiplier(entity, mode) { assert.equal(entity, player); assert.equal(mode, 'lunge'); return mobility; } };
  player.lunging = false;
  windowStub.Combat.deps.beginCombatLunge(128, 0.4, 0.3, { rangePx: 96 });
  assert.equal(windowStub._lastProfile.distancePx, 128 * mobility, 'shared mobility is applied exactly once');
  assert(Math.abs(player.lungeDistancePx - 128 * mobility * expectedUpwardDistanceScale * Math.cos(expectedPitch)) < 1e-9);
  assert(Math.abs(player.lungeVerticalTravelUnits - 2 * mobility * expectedUpwardDistanceScale * Math.sin(expectedPitch)) < 1e-9);
}
// Native movement's committed ceiling must survive camera projection and mobility.
player._combatLungeDistanceCapPx = 96;
windowStub.ResourceSystem = { movementMultiplier: () => 2 };
player.lunging = false;
windowStub.Combat.deps.beginCombatLunge(400, .4, .3, {rangePx:96,comboPursuit:true,comboPursuitPx:100});
assert.equal(windowStub._lastProfile.distancePx,96,'out of combat: boosted pursuit cannot exceed one base step');
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.outOfCombatCapPx,96);
assert.equal(windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge.appliedPursuitBudgetPx,0);
windowStub.ResourceSystem = {movementMultiplier:()=>.5};
player.lunging=false;
windowStub.Combat.deps.beginCombatLunge(64,.4,0,{rangePx:96});
assert.equal(windowStub._lastProfile.distancePx,32,'shorter lunges and mobility penalties are preserved');
player._combatLungeDistanceCapPx=null;
player.lunging=false;
windowStub.ResourceSystem={movementMultiplier:()=>2};
windowStub.Combat.deps.beginCombatLunge(128,.4,0,{rangePx:96});
assert.equal(windowStub._lastProfile.distancePx,256,'combat still permits boosted lunges');
// The camera ray starts behind the player. An enemy between the camera and the player is under the
// reticle but must not become the lunge's aim point, which threw the player backwards at full distance.
{
  const boxes = new Map();
  const enemyAt = x => { const enemy = { health: 10 }; boxes.set(enemy, { min: { x, y: 2, z: 2.5 }, max: { x: x + 1, y: 3, z: 3.5 } }); return enemy; };
  const previousHitbox = windowStub.RangedWeapons.actorHitbox;
  windowStub.RangedWeapons.actorHitbox = (actor, ...rest) => boxes.has(actor) ? { box: boxes.get(actor) } : previousHitbox?.(actor, ...rest);
  const behind = enemyAt(-1), ahead = enemyAt(5);
  const lungeWith = hostiles => {
    meleeDeps.hostileObjects = hostiles; player.lunging = false;
    windowStub.Combat.deps.beginCombatLunge(128, .4, 0, { rangePx: 96 });
    return windowStub.HobunjiCombatCameraAlignment.debugSnapshot().lastLunge;
  };
  assert.equal(lungeWith([behind]).targetSource, 'shared-perspective-point', 'an enemy behind the player is not an aim point');
  assert(player.lungeDirX > .99, 'the lunge still goes forward past an enemy behind the player');
  assert.equal(lungeWith([behind, ahead]).targetPoint.x, 5, 'the enemy in front is chosen over a nearer one behind');
  assert(player.lungeDirX > .99);
  delete meleeDeps.hostileObjects; windowStub.RangedWeapons.actorHitbox = previousHitbox; player.lunging = false;
}
assert(game.includes('getCombatLungeDistanceCap: (distancePx, hitTest, mobility, horizontalOnly, reticle)'));
assert(game.includes('if (isPlayerInCombat()) return Infinity;'));
console.log('Shared perspective-point movement/combat alignment checks passed.');
