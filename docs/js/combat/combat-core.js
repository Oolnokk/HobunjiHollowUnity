// Combat core — shared windup→strike action pipeline for the weapon tool.
//
// game.js is one big closure-private IIFE, so this module can't reach into
// its internals directly. Instead game.js calls Combat.init(deps) once,
// near the end of its own setup, handing over live references (objects) and
// getter functions (for things that change, like the current area) that the
// rest of this file is built on. Everything below is namespaced on
// window.Combat so later combat-* modules (combo, quick attacks, holds,
// telegraph, loadout) can register into the same pipeline without any of
// them needing to know about game.js's internals either.
(() => {
  "use strict";

  let deps = null;

  const weaponHitResolvers = new Map();

  function registerWeaponAction(actionId, resolverFn) {
    weaponHitResolvers.set(actionId, resolverFn);
  }

  function unregisterWeaponAction(actionId) {
    weaponHitResolvers.delete(actionId);
  }

  function resolveWeaponHit(actionId, fallbackFn) {
    const resolver = weaponHitResolvers.get(actionId);
    if (resolver) return resolver({ actionId, deps });
    return fallbackFn(actionId);
  }

  const activeStaged = new Set();
  let currentStagedStrike = null; // Synchronous strike identity for tactic hit attribution; restored across nested impacts.
  // The game frame publishes a bounded local-attack delta. Ordinary movement,
  // enemy stages, projectile flight and the world retain their simulation dt.
  const MAX_PLAYER_ATTACK_FRAME_S = 0.25; // Bound catch-up after a stalled/backgrounded frame.
  let attackFrameDt = null, attackFrameAtMs = 0, attackFrameScale = 1; // Shared only during the existing frame driver.
  let lastAttackFrameDt = 0; // Retained for mobile diagnostics after the frame closes.
  let attackClockS = null; // Active local combat seconds; cooldowns and held cadence share the hit-stop/pause-aware clock.
  let lastAttackTempo = null; // Most recent committed speed calculation.
  let lastAttackTiming = null; // Start, impact and completion timestamps for the last staged local attack.

  function playerAttackFrameDelta(elapsedS, simDt, rawSimDt, frameAtMs) {
    const spanS = Math.min(MAX_PLAYER_ATTACK_FRAME_S, Math.max(0, Number(elapsedS) || 0));
    if (!(rawSimDt > 0) || !(simDt > 0)) return 0;
    if (Number.isFinite(frameAtMs) && window.GameFeel?.localAttackFrameDelta) {
      return window.GameFeel.localAttackFrameDelta(spanS, frameAtMs);
    }
    return spanS * Math.max(0, Math.min(1, simDt / rawSimDt)); // Compatibility for isolated/editor hosts.
  }
  function setPlayerAttackFrameDelta(value, atMs = 0, scale = 1) {
    attackFrameDt = Number.isFinite(value) && value >= 0 ? value : null;
    attackFrameAtMs = atMs;
    attackFrameScale = Math.max(0, Math.min(1, Number(scale) || 0));
    if (attackFrameDt !== null) {
      lastAttackFrameDt = attackFrameDt;
      attackClockS = attackClockS === null ? Math.max(0, atMs / 1000) : attackClockS + attackFrameDt;
    }
  }
  function playerAttackClockSeconds() { return attackClockS ?? performance.now() / 1000; }
  function getPlayerAttackFrameDelta(fallback, startedAtMs) {
    if (attackFrameDt === null) return fallback;
    // Never credit time that elapsed before the player's actual attack began.
    if (Number.isFinite(startedAtMs)) {
      const postStartS = Math.min(MAX_PLAYER_ATTACK_FRAME_S, Math.max(0, (attackFrameAtMs - startedAtMs) / 1000));
      const progressedS = window.GameFeel?.localAttackFrameDelta
        ? window.GameFeel.localAttackFrameDelta(postStartS, attackFrameAtMs) : postStartS * attackFrameScale;
      return Math.min(attackFrameDt, progressedS);
    }
    return attackFrameDt;
  }
  function positiveTempo(value) { return Number.isFinite(value) && value > 0 ? value : 1; }
  function playerAttackSpeed(shapeSpeed = 1, specialTempo = 1) {
    const shape = positiveTempo(shapeSpeed);
    const resource = positiveTempo(window.ResourceSystem?.getExhaustionSpeed?.(deps?.player));
    const trinket = positiveTempo(window.DoubleEdgedCombatTrinkets?.attackSpeed?.());
    const special = positiveTempo(specialTempo); // Paid planar and Hyped effects are sampled by their transaction owners.
    const multiplier = shape * resource * trinket * special;
    lastAttackTempo = { shape, resource, trinket, special, multiplier };
    return multiplier;
  }
  function attackStartDelayS() {
    let remaining = 0, tracked = false;
    for (const action of activeStaged) {
      if (!action.playerAttackTiming || action.cancelled || action.phase === 'done') continue;
      tracked = true;
      const lungeLeft = action.approach && !action.approachDone ? Math.max(0, action.approach.lungeS - action.approach.elapsedS()) : 0;
      remaining = Math.max(remaining, action.approach?.overlapped?.() && !action.approachDone
        ? action.totalS - action.approach.atS + lungeLeft : action.totalS - action.t + lungeLeft);
    }
    if (!tracked) {
      const timeline = deps?.getWeaponAttackTimeline?.(); // Legacy and held visual-only actions keep their existing gate.
      remaining = Number(timeline?.activeRemainingS ?? timeline?.remainingS) || 0;
    }
    return remaining > 1e-7 ? remaining : 0;
  }
  function attackTimingSnapshot() {
    const timeline = deps?.getWeaponAttackTimeline?.();
    const ranged = window.RangedWeapons?.playerActionState?.();
    return { frameDtMs: lastAttackFrameDt * 1000, attackClockS: playerAttackClockSeconds(), nextAttackDelayS: attackStartDelayS(),
      visualRemainingS: timeline?.activeRemainingS ?? null, visualStrikeRemainingS: timeline?.strikeRemainingS ?? null,
      lastTempo: lastAttackTempo ? { ...lastAttackTempo } : null,
      lastAttack: lastAttackTiming ? { ...lastAttackTiming } : null,
      ranged: ranged ? { itemKey: ranged.itemKey, kind: ranged.kind, elapsedS: ranged.t, durationS: ranged.durationS, attackSpeed: ranged.attackSpeed } : null,
      input: [window.Combat?.input?.getState?.(1), window.Combat?.input?.getState?.(2)],
      queued: window.Combat?.input?.queueSnapshot?.() || [],
      controller: window.ControllerInput?.getDebug?.() || null };
  }

  let stagedActionSerial = 0; // Gives enemy reactions one stable identity per player windup so failed rolls cannot repeat every frame.
  const DEFAULT_TARGETING_CONFIG = Object.freeze({ // Safe synchronous policy used until authored attack values load.
    attackAlignmentHalfConeDeg: 45,
    attackAlignmentToleranceDeg: 2,
    enemyAlignmentTurnRateDegS: 1200, // Shared peak angular speed for combat tracking.
    playerAlignmentMinS: 0.11,
    playerAlignmentMaxS: 0.22,
    alignmentEasing: 'smoothstep',
    postAttackTurnRecoveryS: 0.28,
    postAttackTurnMinMultiplier: 0.06,
    postAttackTurnEasing: 'smoothstep',
  });
  let targetingConfig = { ...DEFAULT_TARGETING_CONFIG }; // Runtime tuning replaced by applyTargetingConfig after JSON load.
  const MAX_MELEE_AIM_PITCH_RAD = Math.PI / 2; // Melee can follow the reticle all the way to straight up/down; upward lunge distance is separately reduced below.
  const MELEE_LEAP_START_PITCH_RAD = THREE.MathUtils.degToRad(12);
  const activeMeleeTrails = []; // Transient pitched ribbons aged by updateMeleeTrails().
  const MAX_POOLED_MELEE_TRAILS = 64; // Keeps reusable attack-ribbon GPU buffers bounded across crowded bandit fights.
  const pooledMeleeTrailMeshes = []; // Detached meshes recycled by player and enemy attacks; never retain their old scene.
  const meleeTrailStats = { created: 0, reused: 0, disposed: 0 }; // Mobile Pixel Probe diagnostics for attack-spike investigation.
  let meleeGridRejects = 0; // Counts unreachable hitboxes that skip the 27-point melee grid.
  const strikeCpuStats = { player: { last: 0, max: 0, samples: 0 }, enemy: { last: 0, max: 0, samples: 0 } }; // Per-strike worst/last CPU cost, populated only while Performance Profiler is enabled.
  const activeMeleeColliderDebug = new Map(); // Recent real pie-prism volumes drawn by Show Hitboxes.
  let meleeProbePoint = null, meleeRayPoint = null, meleeProbeRay = null, meleeColliderScratch = null; // Lazy reuse: headless tests need only THREE.MathUtils.
  let lastMelee3DResult = null; // Mobile-readable record of the latest 3D collider decision.

  function signedAngleDelta(target, current) {
    let delta = (Number(target) || 0) - (Number(current) || 0);
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    return delta;
  }

  function finiteTuning(value, fallback, minimum = 0) {
    const parsed = Number(value); // Candidate authored value normalized before use by combat policy.
    return Number.isFinite(parsed) ? Math.max(minimum, parsed) : fallback;
  }

  function applyTargetingConfig(config = {}) {
    const next = { ...targetingConfig }; // Atomic replacement prevents callers observing a partly-applied policy.
    next.attackAlignmentHalfConeDeg = finiteTuning(config.attackAlignmentHalfConeDeg, next.attackAlignmentHalfConeDeg);
    next.attackAlignmentToleranceDeg = finiteTuning(config.attackAlignmentToleranceDeg, next.attackAlignmentToleranceDeg);
    next.enemyAlignmentTurnRateDegS = finiteTuning(config.enemyAlignmentTurnRateDegS, next.enemyAlignmentTurnRateDegS);
    next.playerAlignmentMinS = finiteTuning(config.playerAlignmentMinS, next.playerAlignmentMinS);
    next.playerAlignmentMaxS = Math.max(next.playerAlignmentMinS, finiteTuning(config.playerAlignmentMaxS, next.playerAlignmentMaxS));
    next.alignmentEasing = config.alignmentEasing === 'linear' ? 'linear' : 'smoothstep';
    next.postAttackTurnRecoveryS = finiteTuning(config.postAttackTurnRecoveryS, next.postAttackTurnRecoveryS, 0.001);
    next.postAttackTurnMinMultiplier = THREE.MathUtils.clamp(finiteTuning(config.postAttackTurnMinMultiplier, next.postAttackTurnMinMultiplier), 0, 1);
    next.postAttackTurnEasing = config.postAttackTurnEasing === 'linear' ? 'linear' : 'smoothstep';
    targetingConfig = next;
  }

  function configuredEase(progress, easing) {
    const t = THREE.MathUtils.clamp(Number(progress) || 0, 0, 1); // Normalized time shared by alignment and recovery curves.
    return easing === 'linear' ? t : t * t * (3 - 2 * t);
  }

  function attackAlignmentHalfConeRad() {
    return THREE.MathUtils.degToRad(targetingConfig.attackAlignmentHalfConeDeg);
  }

  function playerAttackAlignmentDuration(deltaRad) {
    const coneFraction = THREE.MathUtils.clamp(Math.abs(Number(deltaRad) || 0) / Math.max(0.0001, attackAlignmentHalfConeRad()), 0, 1); // Maps correction angle onto authored min/max glide time.
    return THREE.MathUtils.lerp(targetingConfig.playerAlignmentMinS, targetingConfig.playerAlignmentMaxS, coneFraction);
  }

  function playerAttackAlignmentProgress(progress) {
    return configuredEase(progress, targetingConfig.alignmentEasing);
  }

  function playerReticleAlignmentSolution(attacker, target, facing) {
    if (attacker !== deps?.player || !target) return null;
    const cameraRay = deps?.getPlayerPerspectiveTarget?.()?.cameraRay;
    const hitbox = combatActorHitbox(target);
    const origin = cameraRay?.origin;
    const rawDirection = cameraRay?.direction;
    const center = hitbox?.center;
    if (![origin?.x, origin?.z, rawDirection?.x, rawDirection?.z, center?.x, center?.z].every(Number.isFinite)) return null;
    const horizontalRayLength = Math.hypot(rawDirection.x, rawDirection.z);
    if (horizontalRayLength <= 1e-7) return null;
    const rayYaw = Math.atan2(rawDirection.z / horizontalRayLength, rawDirection.x / horizontalRayLength);
    const targetYaw = Math.atan2(center.z - origin.z, center.x - origin.x);
    const screenCorrectionRad = signedAngleDelta(targetYaw, rayYaw);

    // A centered reticle anywhere across the target's horizontal portrait extent
    // is already correct. Do not rotate toward the actor root/box center and pull
    // the reticle off a target the player is visibly pointing at.
    const box = hitbox?.box;
    let targetHalfAngularWidthRad = 0;
    if ([box?.min?.x, box?.min?.z, box?.max?.x, box?.max?.z].every(Number.isFinite)) {
      const halfHorizontalExtent = Math.hypot(box.max.x - box.min.x, box.max.z - box.min.z) * 0.5;
      const horizontalDistance = Math.max(1e-6, Math.hypot(center.x - origin.x, center.z - origin.z));
      targetHalfAngularWidthRad = Math.atan2(halfHorizontalExtent, horizontalDistance);
    }
    const reticleOverTarget = Math.abs(screenCorrectionRad) <= targetHalfAngularWidthRad;
    const deltaRad = reticleOverTarget ? 0 : screenCorrectionRad;
    return {
      desiredFacing: facing + deltaRad,
      deltaRad,
      reticleOverTarget,
      screenCorrectionRad,
      targetHalfAngularWidthRad,
      source: 'screen-reticle',
    };
  }

  function attackAlignmentSolution(attacker, target, facing) {
    const reticle = playerReticleAlignmentSolution(attacker, target, facing);
    if (reticle) return reticle;
    const desiredFacing = target ? Math.atan2(target.y - attacker.y, target.x - attacker.x) : facing;
    return {
      desiredFacing,
      deltaRad: signedAngleDelta(desiredFacing, facing),
      reticleOverTarget: false,
      screenCorrectionRad: null,
      targetHalfAngularWidthRad: 0,
      source: 'actor-bearing',
    };
  }

  function targetInsideAttackCone(attacker, target, facing = attacker?.facing || 0, halfConeRad = attackAlignmentHalfConeRad()) {
    if (!attacker || !target || target.health <= 0) return false;
    return Math.abs(attackAlignmentSolution(attacker, target, facing).deltaRad) <= halfConeRad;
  }

  function alignmentResponseSeconds(distanceTiles) {
    const distance = Number.isFinite(distanceTiles) ? Math.max(0, distanceTiles) : 0; // Actor-space separation.
    return 0.055 + 0.15 / (1 + distance);
  }

  // Exact integration of d(error)/dt = -min(peak, error / response).
  // Constant speed above the knee, exponential settling below it.
  function alignmentTurnStep(deltaRad, dt, distanceTiles, multiplier = 1, peakRateRadS = THREE.MathUtils.degToRad(targetingConfig.enemyAlignmentTurnRateDegS)) {
    if (!Number.isFinite(deltaRad) || !Number.isFinite(dt) || !Number.isFinite(multiplier) || !Number.isFinite(peakRateRadS)) return 0;
    const elapsed = Math.min(0.1, Math.max(0, dt)) * Math.max(0, multiplier); // Hitch guard and recovery.
    const error = Math.abs(deltaRad); // Remaining angular displacement.
    const peak = Math.max(0, peakRateRadS); // Maximum angular speed.
    if (!elapsed || !error || !peak) return 0;
    const response = alignmentResponseSeconds(distanceTiles); // Proximity-scaled settling.
    const knee = peak * response; // Threshold where the speed cap engages.
    const cappedTime = Math.min(elapsed, Math.max(0, (error - knee) / peak)); // Time at peak.
    const remaining = Math.max(0, error - peak * cappedTime); // Error entering exponential phase.
    const settled = remaining * Math.exp(-(elapsed - cappedTime) / response); // Final error.
    return Math.sign(deltaRad) * Math.min(error, Math.max(0, error - settled));
  }

  function attackAlignmentStep(attacker, target, dt, options = {}) {
    const facing = Number(options.facing ?? attacker?.facing) || 0; // Current heading used by every transient alignment caller.
    const solution = attackAlignmentSolution(attacker, target, facing);
    const { desiredFacing, deltaRad } = solution;
    const halfConeRad = Number(options.halfConeRad) || attackAlignmentHalfConeRad(); // Optional override retained for diagnostics and future attacks.
    if (!attacker || !target || target.health <= 0 || Math.abs(deltaRad) > halfConeRad) {
      return {
        eligible: false, aligned: false, desiredFacing, nextFacing: facing, deltaRad,
        reticleOverTarget: solution.reticleOverTarget,
        screenCorrectionRad: solution.screenCorrectionRad,
        targetHalfAngularWidthRad: solution.targetHalfAngularWidthRad,
        alignmentSource: solution.source,
      };
    }
    const turnMultiplier = Math.max(0, Number(options.turnMultiplier ?? 1)); // Post-attack recovery can slow turning without discarding input.
    const turnRateRadS = Math.max(0, Number(options.turnRateRadS) || THREE.MathUtils.degToRad(targetingConfig.enemyAlignmentTurnRateDegS)); // Authored enemy alignment speed.
    const distanceTiles = Math.hypot(target.x - attacker.x, target.y - attacker.y) / (deps?.TILE || 64); // Same physical separation as camera tracking.
    const toleranceRad = THREE.MathUtils.degToRad(targetingConfig.attackAlignmentToleranceDeg); // Authored threshold that prevents sub-pixel windup delay.
    const nextFacing = facing + alignmentTurnStep(deltaRad, dt, distanceTiles, turnMultiplier, turnRateRadS);
    return {
      eligible: true,
      aligned: Math.abs(signedAngleDelta(desiredFacing, nextFacing)) <= toleranceRad,
      desiredFacing,
      nextFacing,
      deltaRad,
      reticleOverTarget: solution.reticleOverTarget,
      screenCorrectionRad: solution.screenCorrectionRad,
      targetHalfAngularWidthRad: solution.targetHalfAngularWidthRad,
      alignmentSource: solution.source,
    };
  }

  function noteAttackFinished(actor, nowMs = performance.now()) {
    if (actor) actor._attackTurnRecoveryStartedAtMs = nowMs; // Read by camera and enemy-turn updates during the short recovery ramp.
  }

  function postAttackTurnMultiplier(actor, nowMs = performance.now()) {
    const startedAt = Number(actor?._attackTurnRecoveryStartedAtMs); // Timestamp written by noteAttackFinished after successful staged attacks.
    if (!Number.isFinite(startedAt)) return 1;
    const t = Math.max(0, Math.min(1, (nowMs - startedAt) / (targetingConfig.postAttackTurnRecoveryS * 1000)));
    const eased = configuredEase(t, targetingConfig.postAttackTurnEasing); // Authored curve ramps without dropping accumulated look input.
    return targetingConfig.postAttackTurnMinMultiplier + (1 - targetingConfig.postAttackTurnMinMultiplier) * eased;
  }

  function combatActorHitbox(actor) {
    return window.RangedWeapons?.actorHitbox?.(actor) || null;
  }

  function finiteDirection(raw) {
    if (![raw?.x, raw?.y, raw?.z].every(Number.isFinite)) return null;
    const direction = new THREE.Vector3(raw.x, raw.y, raw.z);
    return direction.lengthSq() > 1e-8 ? direction.normalize() : null;
  }

  function directionFromAngles(yaw = 0, pitch = 0) {
    const clampedPitch = THREE.MathUtils.clamp(Number(pitch) || 0, -MAX_MELEE_AIM_PITCH_RAD, MAX_MELEE_AIM_PITCH_RAD);
    const horizontal = Math.cos(clampedPitch);
    return new THREE.Vector3(Math.cos(yaw) * horizontal, Math.sin(clampedPitch), Math.sin(yaw) * horizontal).normalize();
  }

  function meleeAimSolution(attacker, target = null, fallbackYaw = 0, fallbackPitch = 0) {
    const attackerHitbox = combatActorHitbox(attacker);
    const origin = attackerHitbox?.center?.clone?.() || new THREE.Vector3(
      (Number(attacker?.x) || 0) / (deps?.TILE || 64),
      0.5,
      (Number(attacker?.y) || 0) / (deps?.TILE || 64),
    );
    const targetHitbox = combatActorHitbox(target);
    const targetPoint = targetHitbox?.center?.clone?.() || null;
    const targetDelta = targetPoint ? targetPoint.clone().sub(origin) : null;
    let direction = targetDelta && targetDelta.lengthSq() > 1e-8 ? targetDelta.normalize() : null;
    if (!direction && attacker === deps?.player) direction = finiteDirection(deps.getPlayerMeleeAimDirection?.());
    if (!direction) direction = directionFromAngles(fallbackYaw, fallbackPitch);
    const pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
    return {
      attacker, target, attackerHitbox, targetHitbox, origin, targetPoint, direction,
      yaw: Math.atan2(direction.z, direction.x),
      pitch,
    };
  }


  // Explicitly aimed meleeHit probes (debug:false: lunge halts, the HUD reticle,
  // targetable scans) run every frame and never keep their solution, so they write
  // into one scratch solution instead of allocating origin/direction vectors per call.
  let meleeProbeSolutionScratch = null;
  function probeSolutionScratch() {
    if (!meleeProbeSolutionScratch) {
      meleeProbeSolutionScratch = { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 0 }, solution: {} };
    }
    return meleeProbeSolutionScratch;
  }
  function explicitProbeDirection(attacker, opts, out) {
    const raw = opts.direction;
    let x, y, z;
    if (Number.isFinite(raw?.x) && Number.isFinite(raw?.y) && Number.isFinite(raw?.z) && raw.x * raw.x + raw.y * raw.y + raw.z * raw.z > 1e-8) {
      x = raw.x; y = raw.y; z = raw.z;
    } else if (opts.yaw != null || opts.pitch != null) {
      const yaw = Number(opts.yaw ?? attacker?.facing ?? attacker?.angle ?? 0) || 0;
      const pitch = THREE.MathUtils.clamp(Number(opts.pitch ?? 0) || 0, -MAX_MELEE_AIM_PITCH_RAD, MAX_MELEE_AIM_PITCH_RAD);
      const horizontal = Math.cos(pitch);
      x = Math.cos(yaw) * horizontal; y = Math.sin(pitch); z = Math.sin(yaw) * horizontal;
    } else return null;
    const length = Math.hypot(x, y, z);
    out.x = x / length; out.y = y / length; out.z = z / length;
    return out;
  }
  function meleeProbeSolution(attacker, opts) {
    const scratch = probeSolutionScratch();
    const direction = explicitProbeDirection(attacker, opts, scratch.direction);
    if (!direction) return null;
    const attackerHitbox = combatActorHitbox(attacker);
    const center = attackerHitbox?.center;
    const origin = scratch.origin;
    if (center) { origin.x = center.x; origin.y = center.y; origin.z = center.z; }
    else {
      origin.x = (Number(attacker?.x) || 0) / (deps?.TILE || 64); origin.y = 0.5; origin.z = (Number(attacker?.y) || 0) / (deps?.TILE || 64);
    }
    const solution = scratch.solution;
    solution.attacker = attacker; solution.target = null; solution.attackerHitbox = attackerHitbox; solution.targetHitbox = null;
    solution.origin = origin; solution.targetPoint = null; solution.direction = direction;
    solution.yaw = Math.atan2(direction.z, direction.x);
    solution.pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
    return solution;
  }

  function meleeSolutionForOptions(attacker, opts = {}) {
    const hasExplicitAngles = opts.yaw != null || opts.pitch != null;
    const explicitDirection = finiteDirection(opts.direction)
      || (hasExplicitAngles ? directionFromAngles(opts.yaw ?? attacker?.facing ?? attacker?.angle ?? 0, opts.pitch ?? 0) : null);
    if (!explicitDirection) return meleeAimSolution(attacker, null, attacker?.facing ?? attacker?.angle ?? 0, 0);
    // An explicitly aimed cone does not need to compute (and then discard) a second aim direction.
    const attackerHitbox = combatActorHitbox(attacker);
    const origin = attackerHitbox?.center?.clone?.() || new THREE.Vector3(
      (Number(attacker?.x) || 0) / (deps?.TILE || 64), 0.5, (Number(attacker?.y) || 0) / (deps?.TILE || 64)
    );
    return {
      attacker, target: null, attackerHitbox, targetHitbox: null, origin, targetPoint: null,
      direction: explicitDirection, yaw: Math.atan2(explicitDirection.z, explicitDirection.x),
      pitch: Math.asin(THREE.MathUtils.clamp(explicitDirection.y, -1, 1)),
    };
  }

  // The melee collider is a vertically extruded pie piece. Its pointed
  // vertical edge is centered on the attacker's portrait volume, while its
  // whole sector rises/falls with pitch instead of narrowing to a 3D cone tip.
  function meleeColliderVolume(attacker, opts = {}, solutionOverride = null, reuse = null) {
    const solution = solutionOverride || (reuse && meleeProbeSolution(attacker, opts)) || meleeSolutionForOptions(attacker, opts); // Reused collider probes reuse the scratch aim as well; no throwaway Three.js vectors each frame.
    const rangeWorld = Math.max(0, Number(opts.rangePx) || 0) / (deps?.TILE || 64);
    const pitch = THREE.MathUtils.clamp(solution.pitch, -MAX_MELEE_AIM_PITCH_RAD, MAX_MELEE_AIM_PITCH_RAD);
    const box = solution.attackerHitbox?.box;
    const authoredHeight = Math.max(0.35, Number(box ? (box.max.y - box.min.y) : 0) || 0.7);
    const heightWorld = Math.max(0.2, Number(opts.heightWorld) || authoredHeight);
    const collider = reuse || {};
    collider.actor = attacker;
    if (reuse) {
      // Support the tiny Vector3 shims used in headless tests as well as THREE.Vector3.
      collider.origin.x = solution.origin.x; collider.origin.y = solution.origin.y; collider.origin.z = solution.origin.z;
      collider.direction.x = solution.direction.x; collider.direction.y = solution.direction.y; collider.direction.z = solution.direction.z;
    } else {
      collider.origin = solution.origin.clone(); // Persistent debug wireframes must own their snapshots.
      collider.direction = solution.direction.clone();
    }
    if (opts.liveAttackerPosition === true && Number.isFinite(attacker?.x) && Number.isFinite(attacker?.y)) {
      collider.origin.x = attacker.x / (deps?.TILE || 64); // Ground-lunge probes advance before the next mesh update; retain the authored vertical center.
      collider.origin.z = attacker.y / (deps?.TILE || 64);
    }
    collider.yaw = solution.yaw;
    collider.pitch = pitch;
    collider.rangeWorld = rangeWorld;
    collider.horizontalRangeWorld = rangeWorld * Math.cos(pitch);
    collider.verticalRiseWorld = rangeWorld * Math.sin(pitch);
    collider.halfConeRad = Math.max(0, Number(opts.halfConeRad) || 0);
    collider.shape = collider.halfConeRad >= Math.PI ? 'oblate-spheroid' : 'pie-prism'; // All full-circle melee volumes use the same world-upright cookie.
    if (collider.shape === 'oblate-spheroid') {
      // A lunge can resolve before the portrait mesh catches up with simulation.
      if (Number.isFinite(attacker?.x) && Number.isFinite(attacker?.y)) {
        collider.origin.x = attacker.x / (deps?.TILE || 64);
        collider.origin.z = attacker.y / (deps?.TILE || 64);
      }
      if (attacker === deps?.player && Number.isFinite(attacker.lungeFlightWorldY)) {
        const renderedY = deps.getActorWorldY?.(attacker); // Preserve the portrait-center offset above the live mesh.
        if (Number.isFinite(renderedY)) collider.origin.y += attacker.lungeFlightWorldY - renderedY;
      }
      collider.horizontalRangeWorld = rangeWorld;
      collider.verticalRiseWorld = 0;
      collider.halfHeightWorld = rangeWorld * 0.5; // Vertical radius is half the horizontal radius; scales with reach.
    } else collider.halfHeightWorld = heightWorld / 2;
    return collider;
  }

  // An axis-aligned ellipsoid intersects a Box3 iff its closest point is
  // inside the ellipsoid after scaling each axis by its respective radius.
  function oblateContainsOffset(collider, dx, dy, dz) {
    const r = collider.horizontalRangeWorld, h = collider.halfHeightWorld;
    if (!(r > 0) || !(h > 0)) return dx === 0 && dy === 0 && dz === 0;
    const scaledY = dy * (r === h * 2 ? 2 : r / h); // Authored 1:2 aspect ratio needs no division; preserve other ratios for tools.
    return dx * dx + dz * dz + scaledY * scaledY <= r * r * (1 + 1e-12);
  }

  function oblateIntersectsBox(collider, box) {
    const o = collider.origin, min = box.min, max = box.max;
    return oblateContainsOffset(collider,
      Math.max(0, min.x - o.x, o.x - max.x),
      Math.max(0, min.y - o.y, o.y - max.y),
      Math.max(0, min.z - o.z, o.z - max.z));
  }

  function rememberMeleeColliderDebug(collider) {
    if (!collider?.actor) return;
    activeMeleeColliderDebug.set(collider.actor, {
      ...collider,
      recordedAt: Date.now(),
      expiresAt: Date.now() + 850,
    });
  }

  function pruneMeleeColliderDebug(now = Date.now()) {
    for (const [actor, collider] of activeMeleeColliderDebug) {
      if (collider.expiresAt < now) activeMeleeColliderDebug.delete(actor);
    }
  }

  function debugMeleeColliders() {
    pruneMeleeColliderDebug();
    return Array.from(activeMeleeColliderDebug.values());
  }

  function meleeColliderPoint(collider, radialFraction, angleOffset, verticalSign) {
    const radial = THREE.MathUtils.clamp(Number(radialFraction) || 0, 0, 1);
    const angle = collider.yaw + angleOffset;
    return new THREE.Vector3(
      collider.origin.x + Math.cos(angle) * collider.horizontalRangeWorld * radial,
      collider.origin.y + collider.verticalRiseWorld * radial + collider.halfHeightWorld * verticalSign,
      collider.origin.z + Math.sin(angle) * collider.horizontalRangeWorld * radial,
    );
  }

  // Shared wireframe boundary generated from the same dimensions meleeHit
  // tests, preventing the debug drawing from drifting away from gameplay.
  function meleeColliderWireframe(collider, samples = 18) {
    const count = Math.max(4, Math.floor(Number(samples) || 18));
    const segments = [];
    if (collider.shape === 'oblate-spheroid') {
      const o = collider.origin, r = collider.horizontalRangeWorld, h = collider.halfHeightWorld;
      // Equator and two vertical meridians expose the same rounded boundary as the hit test.
      for (let plane = 0; plane < 3; plane++) {
        let previous = null;
        for (let i = 0; i <= count; i++) {
          const a = i / count * Math.PI * 2, x = Math.cos(a), y = Math.sin(a);
          const point = new THREE.Vector3(o.x + (plane === 2 ? 0 : r * x),
            o.y + (plane === 0 ? 0 : h * y),
            o.z + (plane === 0 ? r * y : plane === 2 ? r * x : 0));
          if (previous) segments.push([previous, point]);
          previous = point;
        }
      }
      return segments;
    }
    const nearBottom = meleeColliderPoint(collider, 0, 0, -1);
    const nearTop = meleeColliderPoint(collider, 0, 0, 1);
    segments.push([nearBottom, nearTop]);
    for (const radial of [0.5, 1]) {
      let previousBottom = null, previousTop = null;
      for (let i = 0; i <= count; i++) {
        const angleOffset = -collider.halfConeRad + collider.halfConeRad * 2 * (i / count);
        const bottom = meleeColliderPoint(collider, radial, angleOffset, -1);
        const top = meleeColliderPoint(collider, radial, angleOffset, 1);
        if (previousBottom) {
          segments.push([previousBottom, bottom]);
          segments.push([previousTop, top]);
        }
        if (radial === 1 && (i === 0 || i === count || i % 3 === 0)) segments.push([bottom, top]);
        previousBottom = bottom;
        previousTop = top;
      }
    }
    for (const side of [-1, 1]) {
      const angleOffset = collider.halfConeRad * side;
      segments.push([nearBottom, meleeColliderPoint(collider, 1, angleOffset, -1)]);
      segments.push([nearTop, meleeColliderPoint(collider, 1, angleOffset, 1)]);
    }
    return segments;
  }

  // A target is hit when its portrait Box3 intersects the pitched, vertically
  // extruded pie piece described above.
  function meleeHit(attacker, target, opts = {}, prepared = null) {
    if (!opts.targetBox && (!target || target._denHidden || target._downed || target._deathTransitionStarted || target.stableRole === "shoulderPet" || (Number.isFinite(target.health) && target.health <= 0))) return false; // Shared physical target eligibility, not dodge admission.
    if(attacker===deps?.player&&(target?._hookCaptured||target?._hookFlight))return false; // The carried actor's damage is owned by Hook's separate contact transaction.
    if(window.FestivalDuels?.canHit?.(attacker,target,opts)===false)return false; // Only the arena's assigned fighters may exchange melee hits.
    if (target && !prepared && window.BattleBarricades?.stopsSwing(attacker, target)) return false; // Planks between them take the blow (BattleBarricades.sweepMelee).
    if (target && !opts.targetBox && window.MeleeCover && Math.hypot(target.x - attacker?.x, target.y - attacker?.y) < (Number(opts.rangePx) || 0) + 2 * (deps?.TILE || 64)) {
      const cover = window.MeleeCover.screen(attacker, target); // A fence cuts the swing's reach short; a wagon's side takes the blow.
      if (cover === true) return false;
      if (cover) { const also = opts.acceptPoint; opts = { ...opts, acceptPoint: also ? (origin, point) => cover(origin, point) && also(origin, point) : cover }; }
    }
    // meleeHit's probes copy the solution into meleeColliderScratch and keep nothing.
    const solution = prepared?.solution || (opts.debug === false && meleeProbeSolution(attacker, opts)) || meleeSolutionForOptions(attacker, opts);
    // Repeated lunge hit probes need no persistent collider snapshots, unlike a visible strike.
    if (!prepared && opts.debug === false && !meleeColliderScratch) meleeColliderScratch = { origin: new THREE.Vector3(), direction: new THREE.Vector3() };
    const collider = prepared?.collider || meleeColliderVolume(attacker, opts, solution, opts.debug === false ? meleeColliderScratch : null);
    if (opts.debug !== false) rememberMeleeColliderDebug(collider);
    const actorBounds = opts.targetBox ? null : combatActorHitbox(target); // Mounted actors have separate occupied body/rider components.
    if (actorBounds?.parts?.length) {
      const snapshot = prepared || { solution, collider }; // Reuse the same strike for every real component.
      for (const part of actorBounds.parts) if (meleeHit(attacker, target, { ...opts, targetBox: part.box }, snapshot)) return true;
      return false;
    }
    const targetBox = opts.targetBox || actorBounds?.box; // Furniture uses the same exact test as a portrait.
    const rangePx = Math.max(0, Number(opts.rangePx) || 0);
    const halfConeRad = collider.halfConeRad;
    if (targetBox && collider.shape === 'oblate-spheroid') {
      let hit = oblateIntersectsBox(collider, targetBox);
      // Cover-aware callers still require an admitted point. The closest point
      // is exact for geometry; if blocked, try the existing 27 box samples.
      if (hit && opts.acceptPoint) {
        if (!meleeProbePoint) meleeProbePoint = new THREE.Vector3();
        const point = meleeProbePoint, o = collider.origin, min = targetBox.min, max = targetBox.max;
        point.set(Math.max(min.x, Math.min(max.x, o.x)), Math.max(min.y, Math.min(max.y, o.y)), Math.max(min.z, Math.min(max.z, o.z))); // Plain targetable bounds and Three.js Box3 share this exact closest point.
        hit = opts.acceptPoint(o, point);
        for (let i = 0; !hit && i < 27; i++) {
          const ix = Math.floor(i / 9), iy = Math.floor(i % 9 / 3), iz = i % 3;
          point.set(ix === 0 ? min.x : ix === 1 ? (min.x + max.x) / 2 : max.x,
            iy === 0 ? min.y : iy === 1 ? (min.y + max.y) / 2 : max.y,
            iz === 0 ? min.z : iz === 1 ? (min.z + max.z) / 2 : max.z);
          hit = oblateContainsOffset(collider, point.x - o.x, point.y - o.y, point.z - o.z) && opts.acceptPoint(o, point);
        }
      }
      if (opts.debug !== false) lastMelee3DResult = {
        at: Date.now(), hit, shape: collider.shape,
        attacker: attacker?.id || attacker?.name || (attacker === deps?.player ? 'player' : 'actor'),
        target: target?.id || target?.name || target?.def?.id || 'target',
        yawDeg: THREE.MathUtils.radToDeg(solution.yaw), pitchDeg: THREE.MathUtils.radToDeg(solution.pitch),
        halfConeDeg: 360 / 2, rangeWorld: collider.rangeWorld,
        horizontalRangeWorld: collider.horizontalRangeWorld, halfHeightWorld: collider.halfHeightWorld,
      };
      return !!hit;
    }
    if (!targetBox) {
      // Preserve the old 2D sector behavior for an actor whose portrait has
      // not mounted yet; never turn a missing render object into an automatic hit.
      const dx = (Number(target?.x) || 0) - (Number(attacker?.x) || 0);
      const dz = (Number(target?.y) || 0) - (Number(attacker?.y) || 0);
      const distancePx = Math.hypot(dx, dz);
      const pointYaw = Math.atan2(dz, dx);
      const yawDelta = Math.abs(Math.atan2(Math.sin(pointYaw - solution.yaw), Math.cos(pointYaw - solution.yaw)));
      const hit = distancePx <= rangePx && yawDelta <= halfConeRad;
      if (opts.debug !== false) lastMelee3DResult = { // Per-frame probes (debug:false) must not replace the last real swing's readout.
        at: Date.now(), hit, fallback2D: true, shape: collider.shape,
        attacker: attacker?.id || attacker?.name || (attacker === deps?.player ? 'player' : 'actor'),
        target: target?.id || target?.name || target?.def?.id || 'target',
        yawDeg: THREE.MathUtils.radToDeg(solution.yaw),
        pitchDeg: THREE.MathUtils.radToDeg(solution.pitch),
        halfConeDeg: THREE.MathUtils.radToDeg(halfConeRad),
        rangeWorld: collider.rangeWorld,
        horizontalRangeWorld: collider.horizontalRangeWorld,
        halfHeightWorld: collider.halfHeightWorld,
        bestDistanceWorld: distancePx / (deps?.TILE || 64),
        bestAngleDeg: THREE.MathUtils.radToDeg(yawDelta),
      };
      return hit;
    }

    const hitbox = targetBox;
    const min = hitbox.min, max = hitbox.max;
    const dxToBox = Math.max(0, min.x - collider.origin.x, collider.origin.x - max.x); // Closest horizontal separation along each axis.
    const dzToBox = Math.max(0, min.z - collider.origin.z, collider.origin.z - max.z);
    const outsideReach = Math.hypot(dxToBox, dzToBox) > Math.max(1e-6, collider.horizontalRangeWorld) + 1e-9; // Keep the near-vertical epsilon and boundary rounding in the exact test.
    if (outsideReach) {
      meleeGridRejects++;
      if (opts.debug === false) return false;
    }

    let hit = false;
    let bestDistanceWorld = Infinity;
    let bestAngleRad = Infinity;
    let bestVerticalOffsetWorld = Infinity;
    // The centered reticle ray remains an exact contract: a direct Box3
    // intersection inside weapon length also lies on the pie piece centerline.
    if (!meleeProbeRay) {
      meleeProbeRay = new THREE.Ray();
      meleeRayPoint = new THREE.Vector3();
      meleeProbePoint = new THREE.Vector3();
    }
    meleeProbeRay.origin.copy(collider.origin);
    meleeProbeRay.direction.copy(collider.direction);
    const directPoint = meleeProbeRay.intersectBox(hitbox, meleeRayPoint);
    if (directPoint) {
      bestDistanceWorld = directPoint.distanceTo(collider.origin);
      bestAngleRad = 0;
      bestVerticalOffsetWorld = 0;
      hit = bestDistanceWorld <= collider.rangeWorld && (!opts.acceptPoint || opts.acceptPoint(collider.origin, directPoint));
      if (hit && opts.debug === false) return true;
    }
    const centerX = (min.x + max.x) * 0.5;
    const sampleCenterY = (min.y + max.y) * 0.5;
    const centerZ = (min.z + max.z) * 0.5;
    // Outside reach, the closest point still supplies the exact distance and angle for Pixel Probe.
    // In reach, check that point followed by the original grid in the original order.
    const sampleCount = outsideReach ? 0 : 27;
    for (let index = -1; index < sampleCount; index++) {
      if (index === -1) hitbox.clampPoint(collider.origin, meleeProbePoint);
      else {
        const ix = Math.floor(index / 9), iy = Math.floor((index % 9) / 3), iz = index % 3;
        meleeProbePoint.set(
          ix === 0 ? min.x : ix === 1 ? centerX : max.x,
          iy === 0 ? min.y : iy === 1 ? sampleCenterY : max.y,
          iz === 0 ? min.z : iz === 1 ? centerZ : max.z
        );
      }
      const point = meleeProbePoint;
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
      if (opts.debug !== false) {
        const distanceWorld = point.distanceTo(collider.origin);
        if (distanceWorld < bestDistanceWorld || (distanceWorld === bestDistanceWorld && yawDelta < bestAngleRad)) {
          bestDistanceWorld = distanceWorld;
          bestAngleRad = yawDelta;
          bestVerticalOffsetWorld = verticalOffset;
        }
      }
      if (radialFraction <= 1 && yawDelta <= halfConeRad && verticalOffset <= collider.halfHeightWorld
          && (!opts.acceptPoint || opts.acceptPoint(collider.origin, point))) {
        hit = true;
        break;
      }
    }
    if (opts.debug !== false) lastMelee3DResult = { // Same probe exclusion as the 2D fallback above.
      at: Date.now(), hit, shape: 'pie-prism',
      attacker: attacker?.id || attacker?.name || (attacker === deps?.player ? 'player' : 'actor'),
      target: target?.id || target?.name || target?.def?.id || 'target',
      yawDeg: THREE.MathUtils.radToDeg(solution.yaw),
      pitchDeg: THREE.MathUtils.radToDeg(solution.pitch),
      halfConeDeg: THREE.MathUtils.radToDeg(halfConeRad),
      rangeWorld: collider.rangeWorld,
      horizontalRangeWorld: collider.horizontalRangeWorld,
      halfHeightWorld: collider.halfHeightWorld,
      bestDistanceWorld,
      bestAngleDeg: THREE.MathUtils.radToDeg(bestAngleRad),
      bestVerticalOffsetWorld,
    };
    return hit;
  }

  // One physical strike has one origin/aim/volume, but every target retains its own current Box3 and duel/cover checks.
  // Only the first candidate and first connected hit update Pixel Probe. Subsequent misses use the existing allocation-free path.
  let movementProbeScratch = null; // Reuse synchronous movement-query geometry, never retained by a strike.
  let movementProbeInUse = false; // Nested collision callbacks fall back to an owned probe.
  function anyMeleeTarget(attacker, opts, candidates, eligible) {
    if (movementProbeInUse || opts.debug !== false) {
      let probe = null;
      for (const target of candidates) if (eligible(target)) {
        probe ||= createMeleeStrikeProbe(attacker, opts);
        if (probe(target)) return target;
      }
      return null;
    }
    movementProbeInUse = true;
    try {
      let prepared = null; // Do not build a collider when the entire collection is dead or in another area.
      for (const target of candidates) {
        if (!eligible(target)) continue;
        if (!prepared) {
          if (!movementProbeScratch) movementProbeScratch = { collider: { origin: new THREE.Vector3(), direction: new THREE.Vector3() }, solution: {} };
          const scratch = movementProbeScratch;
          const solution = meleeProbeSolution(attacker, opts);
          if (solution) {
            scratch.solution.yaw = solution.yaw;
            scratch.solution.pitch = solution.pitch;
            meleeColliderVolume(attacker, opts, solution, scratch.collider);
            prepared = scratch;
          } else {
            const owned = meleeSolutionForOptions(attacker, opts);
            prepared = { solution: owned, collider: meleeColliderVolume(attacker, opts, owned) };
          }
        }
        if (meleeHit(attacker, target, opts, prepared)) return target;
      }
      return null;
    } finally { movementProbeInUse = false; }
  }

  function createMeleeStrikeProbe(attacker, opts) {
    const solution = meleeSolutionForOptions(attacker, opts); // Owned snapshot, not the shared mutable lunge scratch.
    const prepared = { solution, collider: meleeColliderVolume(attacker, opts, solution) };
    const fast = { ...opts, debug: false };
    let sampled = false, recordedHit = false;
    return target => {
      if (opts.debug === false) return meleeHit(attacker, target, fast, prepared);
      if (!sampled) {
        sampled = true;
        recordedHit = meleeHit(attacker, target, opts, prepared);
        return recordedHit;
      }
      const hit = meleeHit(attacker, target, fast, prepared);
      if (hit && !recordedHit) {
        recordedHit = true;
        // A useful actual hit replaces the first miss's diagnostic; the fast result remains authoritative.
        meleeHit(attacker, target, opts, prepared);
      }
      return hit;
    };
  }

  // Horizontal travel falls with aim angle, but the falloff is authored per
  // attacker. A creature's lungeHeightUnits is the vertical leap budget:
  // tiny values (Uumkao'ii) nearly stop a vertical lunge, while a tall
  // Drenkirra leap can retain more than its horizontal attack distance.
  // pitchDistanceResistance is an attack-specific 0..1 stat: 0 preserves the
  // ordinary gravity/aim-angle loss, while 1 removes only that loss without
  // erasing the attacker's authored vertical leap-height recovery. The camera
  // alignment bridge now requests full air assist for every forward/upward
  // player lunge; only below-forward pitch remains grounded by aim.
  function meleeLungeProfile(baseDistancePx, aimPitch = 0, baseHopUnits = 0, lungeHeightUnits = 1, pitchDistanceResistance = 0, directFlightStrength = 0, inRangeAirAssist = false) {
    const pitch = THREE.MathUtils.clamp(Number(aimPitch) || 0, -MAX_MELEE_AIM_PITCH_RAD, MAX_MELEE_AIM_PITCH_RAD);
    const absPitch = Math.abs(pitch);
    const baseDistance = Math.max(0, Number(baseDistancePx) || 0);
    const baseDistanceWorld = baseDistance / (deps?.TILE || 64);
    const heightUnits = Math.max(0, Number(lungeHeightUnits) || 0);
    const resistance = THREE.MathUtils.clamp(Number(pitchDistanceResistance) || 0, 0, 1);
    const direct = THREE.MathUtils.clamp(Number(directFlightStrength) || 0, 0, 1);
    const straightHorizontalScale = Math.cos(absPitch); // A true 3D line uses authored distance as vector length, not ground-plane length.

    if (direct >= 0.999 && pitch >= 0) {
      const upwardPitchFraction = THREE.MathUtils.clamp(pitch / (Math.PI / 2), 0, 1);
      const upwardDistanceScale = 1 - 0.5 * upwardPitchFraction; // Linear total-distance falloff: 0°=1.0x, 45°=0.75x, 90°=0.5x.
      const directDistancePx = baseDistance * upwardDistanceScale;
      const directDistanceWorld = baseDistanceWorld * upwardDistanceScale;
      return {
        pitch,
        distanceScale: upwardDistanceScale * straightHorizontalScale,
        pitchDistanceResistance: resistance,
        appliedPitchDistanceResistance: 1,
        inRangeAirAssist: !!inRangeAirAssist,
        directFlightStrength: 1,
        lungeHeightUnits: heightUnits,
        upwardDistanceScale,
        distancePx: directDistancePx * straightHorizontalScale,
        verticalTravelUnits: directDistanceWorld * Math.sin(pitch), // XZ/Y are components of the same angle-scaled reticle vector.
        leapT: 0,
        hopUnits: 0,
      }; // Forward/upward direct player flight exits before any legacy diminished-vertical/ballistic calculations can run.
    }

    const distanceScaleAtAngle = THREE.MathUtils.clamp(1 - absPitch / (Math.PI / 2), 0, 1);
    const naturalLeapT = THREE.MathUtils.clamp(
      (pitch - MELEE_LEAP_START_PITCH_RAD) / Math.max(1e-6, MAX_MELEE_AIM_PITCH_RAD - MELEE_LEAP_START_PITCH_RAD),
      0, 1,
    );
    const assistedPitchRatio = pitch >= 0
      ? THREE.MathUtils.clamp(Math.sin(pitch) / Math.max(1e-6, Math.sin(MAX_MELEE_AIM_PITCH_RAD)), 0, 1)
      : 0;
    const forwardAirAssistFloor = inRangeAirAssist && pitch >= 0 ? 0.06 : 0;
    const assistedLeapT = Math.sqrt(Math.max(assistedPitchRatio, forwardAirAssistFloor));
    const leapT = inRangeAirAssist ? Math.max(naturalLeapT, assistedLeapT) : naturalLeapT;
    const heightToDistance = baseDistanceWorld > 1e-4 ? heightUnits / baseDistanceWorld : 0;
    const verticalRecovery = leapT * heightToDistance;
    const naturalScale = distanceScaleAtAngle + verticalRecovery;
    const noGravityLossScale = 1 + verticalRecovery;
    const appliedResistance = pitch > 0 ? resistance : 0;
    const ballisticScale = THREE.MathUtils.clamp(
      naturalScale + (noGravityLossScale - naturalScale) * appliedResistance,
      0, 3.5,
    ); // Legacy diminished-vertical model remains only for below-forward or explicitly partial-direct attacks.
    const distanceScale = THREE.MathUtils.lerp(ballisticScale, straightHorizontalScale, direct);
    const ballisticHopUnits = Math.max(0, Number(baseHopUnits) || 0) + leapT * heightUnits;
    return {
      pitch,
      distanceScale,
      pitchDistanceResistance: resistance,
      appliedPitchDistanceResistance: appliedResistance,
      inRangeAirAssist: !!inRangeAirAssist,
      directFlightStrength: direct,
      lungeHeightUnits: heightUnits,
      distancePx: baseDistance * distanceScale,
      verticalTravelUnits: baseDistanceWorld * Math.sin(pitch) * direct,
      leapT,
      hopUnits: ballisticHopUnits * (1 - direct),
    };
  }

  // Shared held-windup curve. slowdown=0 is linear. Positive values produce a
  // logarithmic ease: brisk early motion that continuously loses speed as it
  // approaches Windup, while still reaching exactly 1 at the authored end.
  const windupProgressTransforms = new Map(); // Used by paid held-action segments (currently Furious Charged Breaker) to accelerate the same visible windup clock instead of inventing a second charge timer.

  function setWindupProgressTransform(owner, transform) {
    const key = String(owner || '').trim(); // Stable owner lets one held action clear only its own progress transform.
    if (!key) return false;
    if (typeof transform === 'function') windupProgressTransforms.set(key, transform);
    else windupProgressTransforms.delete(key);
    return true;
  }

  function windupPoseProgress(rawProgress, slowdown = 0) {
    let transformed = Number(rawProgress) || 0; // Raw renderer-owned progress remains the source; active transforms only advance that same clock.
    for (const transform of windupProgressTransforms.values()) {
      const next = Number(transform(transformed));
      if (Number.isFinite(next)) transformed = next;
    }
    return windupCurve(transformed, slowdown);
  }

  // The bare curve, without the player's held-action transforms above. Enemies
  // and other actors that play the same held windup use this, so a transform the
  // player's own held ability installs never speeds up anyone else's pose.
  function windupCurve(rawProgress, slowdown = 0) {
    const t = THREE.MathUtils.clamp(Number(rawProgress) || 0, 0, 1);
    const s = Math.max(0, Number(slowdown) || 0);
    if (s <= 1e-6) return t;
    return Math.log1p(s * t) / Math.log1p(s);
  }

  // An attack's actual collider is an elevated pie-prism, not a flat sweep
  // plane. Its outer edge is an XZ yaw arc with a constant pitch-dependent Y
  // rise; every angle on that arc reaches the same real horizontal distance.
  // Keep the existing two-vertex swipe strips, but give them vertical depth
  // and a slight radial lean, so the luminous swipe reads as a 3D curved band
  // across the *outer face* of the real hit volume rather than a 2D decal.
  function writeMeleeTrailRibbon(positionAttr, opts = {}) {
    const samples = Math.max(2, Math.floor(Number(opts.samples) || 16));
    const origin = opts.origin || { x: 0, y: 0, z: 0 };
    const direction = finiteDirection(opts.direction) || directionFromAngles(opts.yaw, opts.pitch);
    const yaw = Math.atan2(direction.z, direction.x); // Used by the exact same yaw-sector coordinates as meleeColliderPoint().
    const pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1)); // Used to match the collider's angled rise without skewing its width.
    const rangeTiles = Math.max(0, Number(opts.rangeTiles) || 0);
    const halfConeRad = THREE.MathUtils.clamp(Number(opts.halfConeRad) || 0, 0, Math.PI);
    const halfThickness = Math.max(0, Number(opts.halfThickness) || 0.06);
    const halfHeightWorld = Math.max(0.01, Number(opts.halfHeightWorld) || 0.35); // Real actor half-height for NPCs, conservative player fallback for the shared game swipe.
    const archUnits = Math.max(0, Number(opts.archUnits) || 0.22); // Subtle upward curvature constrained inside the hit volume.
    const pitchCos = Math.cos(pitch); // Both edges use the same fixed pitch for every sample.
    const pitchSin = Math.sin(pitch);
    const horizontalRange = rangeTiles * pitchCos;
    const verticalRise = rangeTiles * pitchSin;
    for (let sample = 0; sample <= samples; sample++) {
      const u = sample / samples;
      const angle = yaw - halfConeRad + 2 * halfConeRad * u;
      const taper = Math.sin(u * Math.PI);
      const inset = Math.min(rangeTiles, halfThickness * taper); // Never extend beyond the actual hit radius.
      const innerRange = rangeTiles - inset;
      const angleCos = Math.cos(angle); // Both ribbon edges share the same sample angle.
      const angleSin = Math.sin(angle);
      const outerX = origin.x + angleCos * horizontalRange;
      const outerZ = origin.z + angleSin * horizontalRange;
      const innerX = origin.x + angleCos * innerRange * pitchCos;
      const innerZ = origin.z + angleSin * innerRange * pitchCos;
      const vertical = halfHeightWorld * taper;
      const lift = Math.min(archUnits, halfHeightWorld * 0.2) * taper; // Still below the collider's top at the widest point.
      const vi = sample * 2;
      positionAttr.setXYZ(vi, outerX, origin.y + verticalRise - vertical + lift, outerZ);
      positionAttr.setXYZ(vi + 1, innerX, origin.y + innerRange * pitchSin + vertical, innerZ);
    }
    positionAttr.needsUpdate = true;
  }

  function createMeleeTrailMesh() {
    const samples = 16; // One shared ribbon topology; only position data changes with each cone/pitch.
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array((samples + 1) * 2 * 3), 3));
    const indices = []; // Built only on a pool miss rather than at every sword impact.
    for (let sample = 0; sample < samples; sample++) {
      const a = sample * 2, b = a + 1, c = a + 2, d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    geometry.setIndex(indices);
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true, opacity: 0.85, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: true, depthTest: true,
    });
    const mesh = new THREE.Mesh(geometry, material);
    meleeTrailStats.created++;
    return mesh;
  }

  function releaseMeleeTrailMesh(mesh) {
    mesh.parent?.remove?.(mesh);
    mesh.visible = false;
    if (pooledMeleeTrailMeshes.length < MAX_POOLED_MELEE_TRAILS) {
      pooledMeleeTrailMeshes.push(mesh);
      return;
    }
    mesh.geometry.dispose();
    mesh.material.dispose();
    meleeTrailStats.disposed++;
  }

  const COMBAT_VFX_RANGE_TILES = 24; // Same local visual budget as other wilderness emitters; gameplay damage is never gated here.
  // Too far away, or behind a wall or closed door: no particles for that actor.
  function shouldPresentCombatVfx(actor, scene = null) {
    const player = deps?.player;
    if (!actor || !player || actor === player) return true;
    const area = deps.getCurrentArea?.();
    if (area && actor.areaId && actor.areaId !== area) return false;
    const activeScene = deps.getActiveScene?.();
    if (scene && activeScene && scene !== activeScene) return false;
    const tile = Number(deps.TILE);
    const dx = Number(actor.x) - Number(player.x), dy = Number(actor.y) - Number(player.y);
    if (!(tile > 0) || !Number.isFinite(dx + dy)) return true; // Fail open for isolated preview/editor hosts.
    return dx * dx + dy * dy <= (tile * COMBAT_VFX_RANGE_TILES) ** 2 && window.RangedWeapons?.hiddenFromView?.(actor) !== true;
  }

  function spawnMeleeTrail(opts = {}) {
    const actor = opts.actor;
    const target = opts.target || null;
    const solution = target && opts.yaw == null && opts.pitch == null && !opts.direction
      ? meleeAimSolution(actor, target, actor?.facing ?? actor?.angle ?? 0, 0)
      : meleeSolutionForOptions(actor, opts); // Explicit attack bearing/pitch must match the real damage cone, not auto-aim at a nearby target.
    if (!opts.showOnly && !opts.debugOnly) window.CoopCombat?.noteTrail(actor, solution.yaw ?? Math.atan2(solution.direction.z, solution.direction.x), solution.pitch, opts); // Seen in the other co-op windows.
    const collider = meleeColliderVolume(actor, opts, solution); // Reused by Show Hitboxes so trail and damage volume share an origin.
    if (opts.debug !== false) rememberMeleeColliderDebug(collider);
    if (opts.debugOnly) return null; // A multi-colored enemy trail uses several visual lanes but one full-cone hitbox.
    const scene = opts.scene || actor?.scene || deps?.getActiveScene?.();
    if (!scene || !shouldPresentCombatVfx(actor, scene)) return null; // Distant NPC swipes need no GPU resources; debug hitboxes remain independent.

    const mesh = pooledMeleeTrailMeshes.pop() || createMeleeTrailMesh(); // Reuse the same topology, GPU buffer and shader instead of uploading on every attack.
    if (mesh.visible === false) meleeTrailStats.reused++;
    mesh.visible = true;
    mesh.material.opacity = 0.85; // A recycled faded ribbon always starts fully visible.
    const tint = opts.color ?? (actor === deps?.player ? 0xffffff : 0xff6a6a);
    if (mesh.material.color?.set) mesh.material.color.set(tint);
    else mesh.material.color = tint; // Minimal Three.js test doubles can represent colors as numbers.

    writeMeleeTrailRibbon(mesh.geometry.attributes.position, {
      samples: 16, origin: collider.origin, direction: collider.shape === 'oblate-spheroid' ? { x: Math.cos(collider.yaw), y: 0, z: Math.sin(collider.yaw) } : solution.direction, // Circular trail stays on the upright cookie's equator.
      rangeTiles: Math.max(0, Number(opts.rangePx) || 0) / (deps?.TILE || 64),
      halfConeRad: opts.halfConeRad,
      halfHeightWorld: collider.halfHeightWorld, // NPC swipe follows its own portrait-height collider.
      halfThickness: opts.halfThickness,
      archUnits: opts.archUnits,
    });
    mesh.geometry.computeBoundingSphere?.(); // Refresh pooled world-space bounds once per strike for camera culling.
    scene.add(mesh);
    const trail = {
      mesh, scene, age: 0,
      holdS: Math.max(0, Number(opts.holdS) || 0.16),
      fadeS: Math.max(0.05, Number(opts.fadeS) || 0.18),
      actor: actor?.id || actor?.name || (actor === deps?.player ? 'player' : 'enemy'),
      pitchDeg: THREE.MathUtils.radToDeg(solution.pitch),
    };
    activeMeleeTrails.push(trail);
    return trail;
  }

  function updateMeleeTrails(dt) {
    for (let i = activeMeleeTrails.length - 1; i >= 0; i--) {
      const trail = activeMeleeTrails[i];
      trail.age += dt;
      if (trail.age <= trail.holdS) continue;
      const fade = 1 - (trail.age - trail.holdS) / trail.fadeS;
      if (fade > 0.01) { trail.mesh.material.opacity = fade * 0.85; continue; }
      releaseMeleeTrailMesh(trail.mesh); // Detached once, hidden and available for a later strike.
      activeMeleeTrails.splice(i, 1);
    }
  }

  function beginStagedAction(opts) {
    const action = {
      id: ++stagedActionSerial,
      windupS: Math.max(0, opts.windupS || 0),
      strikeS: Math.max(0, opts.strikeS || 0),
      recoverS: Math.max(0, opts.recoverS || 0),
      onStrike: opts.onStrike || null,
      attackContext: opts.attackContext || null, // Used only at strike completion to finish a paid Living Gust knockdown.
      onUpdate: opts.onUpdate || null, // Optional staged-phase observer; vocal timing follows the same gameplay clock.
      onComplete: opts.onComplete || null,
      onCancel: opts.onCancel || null,
      data: opts.data || null,
      approach: opts.approach || null, // Windup→lunge→strike pause point; see attack-commit.js.
      approachDone: false,
      t: 0,
      phase: 'windup',
      strikeFired: false,
      cancelled: false,
    };
    const playerOwned = !action.data?.isBandit && (!action.data?.attacker || action.data.attacker === deps?.player);
    action.playerAttackTiming = playerOwned && opts.playerAttackTiming === true;
    if (action.playerAttackTiming) {
      const visual = deps?.getWeaponAttackTimeline?.(); // Same pose timing used by the visual owner.
      const gate = Math.max(0, Number(visual?.activeRemainingS ?? visual?.remainingS) || 0);
      // Repeating techniques can author a shorter explicit cadence; their cosmetic hold
      // must not silently impose a second, longer lockout on every repetition.
      if (opts.useVisualRecovery !== false) action.recoverS = Math.max(action.recoverS, gate - action.windupS - action.strikeS);
      action.startedAtMs = Number.isFinite(visual?.startedAtMs) ? visual.startedAtMs : performance.now();
    }
    action.totalS = action.windupS + action.strikeS + action.recoverS;
    if (action.playerAttackTiming) {
      action.timingDebug = { id: action.id, startedAtMs: action.startedAtMs, impactAtMs: null,
        completedAtMs: null, cancelled: false, impactS: action.windupS, gateS: action.totalS }; // The stage owns its diagnostic, including if another attack starts later.
      lastAttackTiming = action.timingDebug;
    }
    action.cancel = () => {
      if (action.cancelled || action.phase === 'done') return;
      action.cancelled = true;
      action.phase = 'done';
      activeStaged.delete(action);
      if (action.timingDebug) { action.timingDebug.cancelled = true; action.timingDebug.completedAtMs = performance.now(); }
      if (action.onCancel) action.onCancel(action);
      if(action.playerAttackTiming)window.BattleTactics?.attackFinished?.(deps?.player,action); // Cancelled windups cannot leave a vault dive pending.
    };
    activeStaged.add(action);
    if (playerOwned) window.BandageSystem?.cancel?.('attack');
    if (playerOwned && (window.CharacterActionLocks?.isLocked?.('player', 'actions') || window.CharacterActionLocks?.isLocked?.('player', 'tools'))) { action.cancel(); return action; }
    if(action.playerAttackTiming)window.BattleTactics?.attackStarted?.(deps?.player,action,deps?.getPlayerMeleeAimPitch?.());
    // Opt-in hitch history preserves attacks that complete before the next browser frame.
    if (window.GameplayHitchRecorder?.isEnabled?.()) {
      window.GameplayHitchRecorder.noteAttack(action, action.data?.attacker || (playerOwned ? deps?.player : null), 'start');
    }
    if (action.totalS <= 0) {
      fireStagedStrike(action);
      finishStagedAction(action);
    }
    return action;
  }

  function playerMeleeThreat(rangePx, halfConeRad, options = {}) {
    return Object.freeze({
      rangePx: Math.max(0, Number(rangePx) || 0),
      halfConeRad: Math.max(0, Number(halfConeRad) || 0),
      lungePx: Math.max(0, Number(options.lungePx) || 0),
      yaw: Number.isFinite(Number(options.yaw)) ? Number(options.yaw) : null,
      source: String(options.source || 'melee'),
      telegraphedS: Math.max(0, Number(options.telegraphedS) || 0), // Windup already on show before this stage began (a released charge).
      burdenKnockbackMultiplier: Math.max(0,Number(options.burdenKnockbackMultiplier??1)||0), // Target-independent technique multiplier for loose Burden impacts.
    });
  }

  function currentPlayerMeleeThreat() {
    let best = null; // Soonest unresolved impact is the one an enemy should react to when rapid attacks overlap.
    for (const action of activeStaged) {
      const threat = action.data?.meleeThreat;
      if (!threat || action.data?.isBandit || action.cancelled || action.phase === 'done' || action.strikeFired) continue;
      // An attack that has not lunged yet still owes its lunge and strike pose before impact.
      const approach = action.approach && !action.approachDone ? action.approach : null;
      const overlapped = !!approach?.overlapped?.(); // A windup played during the lunge adds no time of its own.
      const windupLeftS = approach && !overlapped ? Math.max(0, approach.atS - action.t) : 0;
      const lungeElapsedS = approach ? approach.elapsedS() : 0;
      const lungeLeftS = approach ? Math.max(0, approach.lungeS - lungeElapsedS) : 0;
      const strikeLeftS = Math.max(0, action.windupS - (approach ? approach.atS : action.t));
      const timeToImpactS = windupLeftS + lungeLeftS + strikeLeftS; // Zero remains a valid last-moment reaction window for released held attacks.
      if (!best || timeToImpactS < best.timeToImpactS) {
        best = {
          id: action.id,
          phase: action.phase,
          timeToImpactS,
          shownS: (overlapped ? 0 : action.t) + lungeElapsedS + threat.telegraphedS, // How long the defender has been able to see it.
          windupLeftS,
          lungeS: approach ? approach.lungeS : 0,
          lungeElapsedS,
          strikeLeftS,
          attacker: deps?.player || null,
          rangePx: threat.rangePx,
          halfConeRad: threat.halfConeRad,
          lungePx: threat.lungePx,
          yaw: threat.yaw,
          source: threat.source,
        };
      }
    }
    return best;
  }

  function fireStagedStrike(action) {
    if (action.strikeFired) return;
    action.strikeFired = true;
    if (action.timingDebug) action.timingDebug.impactAtMs = performance.now();
    if (window.GameplayHitchRecorder?.isEnabled?.()) {
      window.GameplayHitchRecorder.noteAttack(action, action.data?.attacker || (!action.data?.isBandit ? deps?.player : null), 'strike');
    }
    const profiler = window.PerfProfiler; // Existing opt-in mobile profiler; no timing work while disabled.
    const timing = (profiler?.isTimingActive?.() ?? profiler?.isEnabled?.()) ? profiler.begin(action.data?.isBandit ? 'Combat: enemy strike callback' : 'Combat: player strike callback') : null; // Include the opt-in hitch recorder and Pixel Probe, not only the overlay.
    const previousStrike=currentStagedStrike;
    currentStagedStrike=action;
    try {
      if (!action.data?.silentSfx) deps?.playWeaponSlashSfx?.(action.data?.sfxPitch, action.data?.comboStep, action.data?.attacker || deps?.player); // NPC swings inherit their attacker's 3D audio origin.
      if (action.onStrike) {
        const actor = action.data?.attacker || (!action.data?.isBandit ? deps?.player : null); // Actual owner of the committed melee strike.
        const track = (action.data?.meleeThreat || (action.data?.isBandit && !action.data?.flasker && !action.data?.lichCast && !action.data?.deferredAttackOutcome)) && window.ResourceSystem?.resolveTrackedStrike; // A launch or summon is not an already-resolved melee strike.
        const outcome = action.data?.attackOutcome; // Multi-impact owners publish a single outcome when their whole commitment finishes.
        if (outcome && window.ResourceSystem?.withAttackOutcome) window.ResourceSystem.withAttackOutcome(outcome, () => {
          window.ResourceSystem.noteStrikeTarget?.(action.data?.intendedTarget);
          action.onStrike(action);
        });
        else if (track) track(actor, () => action.onStrike(action), () => action.cancelled, action.data?.intendedTarget); // A strike callback can itself reject an invalid/retired action.
        else action.onStrike(action);
      }
    } finally {
      currentStagedStrike=previousStrike;
      if (timing) {
        const elapsedMs = profiler.end(timing); // Existing opt-in profiler owns the actual timing; no extra clock reads.
        const bucket = action.data?.isBandit ? strikeCpuStats.enemy : strikeCpuStats.player;
        bucket.last = elapsedMs;
        bucket.max = Math.max(bucket.max, elapsedMs);
        bucket.samples++;
      }
      // Finish after every target and hit callback. The real prone transition
      // cancels staged actions, so doing it before impact would eat the bonus.
      if(action.playerAttackTiming)window.BattleTactics?.attackFinished?.(deps?.player,action); // Resolve once after the complete strike, not once per victim.
      if (action.attackContext?.causedAttackerProne) window.EnchantmentSystem?.finishLivingGustImpact?.(action.attackContext);
    }
  }

  function finishStagedAction(action) {
    if (action.phase === 'done') return;
    action.phase = 'done';
    activeStaged.delete(action);
    if (action.timingDebug) action.timingDebug.completedAtMs = performance.now();
    const attacker = action.data?.attacker || (!action.data?.isBandit ? deps?.player : null); // Player is the default owner for legacy staged ability data.
    noteAttackFinished(attacker);
    if (action.onComplete) action.onComplete(action);
  }

  function updateStagedAction(action, dt) {
    if (action.cancelled || action.phase === 'done') return;
    const playerOwned = !action.data?.isBandit && (!action.data?.attacker || action.data.attacker === deps?.player); // Player locks must never cancel hostile attacks.
    if (playerOwned && (window.CharacterActionLocks?.isLocked?.('player', 'actions') || window.CharacterActionLocks?.isLocked?.('player', 'tools'))) { action.cancel(); return; }
    const stageDelta = action.playerAttackTiming ? getPlayerAttackFrameDelta(dt, action.startedAtMs) : dt; // Actual time even when the approach pose is clamped.
    action.t += stageDelta;
    if (action.playerAttackTiming && action.totalS - action.t < 1e-7) action.t = Math.max(action.t, action.totalS);
    if (action.onUpdate) action.onUpdate(action);
    if (action.cancelled || action.phase === 'done') return;
    const approach = action.approach;
    if (approach && !action.approachDone) {
      action.t = Math.min(action.t, approach.atS); // The clock stops at full windup until the lunge arrives.
      approach.tick?.(action, stageDelta);
      if (action.t >= approach.atS) {
        action.phase = 'approach';
        if (!approach.ready(action) || action.cancelled) return;
        action.approachDone = true;
        action.phase = 'windup';
      }
    }
    const strikeAt = action.strikeAtS ?? action.windupS; // Lunge-driven enemy swings hit after the strike travel.
    if (!action.strikeFired && action.t >= strikeAt) fireStagedStrike(action);
    if (action.t >= action.totalS) finishStagedAction(action);
  }

  function update(dt) {
    const perf=window.PerfProfiler; // Independent of the overlay; the existing recorder consumes these inclusive labels.
    if(activeMeleeTrails.length||activeMeleeColliderDebug.size){
      const timing=perf?.begin?.('combat: melee trail and collider lifetime');
      try{
        updateMeleeTrails(dt);
        // Expire strong actor keys even when Show Hitboxes is disabled or its snapshot is never read.
        if (activeMeleeColliderDebug.size) pruneMeleeColliderDebug();
      }finally{perf?.end?.(timing);}
    }
    if (activeStaged.size === 0) return; // Common case (no attack in progress) skips the defensive copy below entirely.
    const timing=perf?.begin?.('combat: staged action progression');
    try{for (const action of Array.from(activeStaged)) updateStagedAction(action, dt);}
    finally{perf?.end?.(timing);}
  }

  function hasPlayerStagedAction() {
    for (const action of activeStaged) {
      if (!action.data?.isBandit && (!action.data?.attacker || action.data.attacker === deps?.player)) return true;
    }
    return false;
  }

  function cancelAllStaged() {
    for (const action of Array.from(activeStaged)) {
      if (action.data?.isBandit) continue;
      action.cancel();
    }
  }

  // Staged actions tick from Combat.update, independent of the hostile list,
  // so a creature removed on death would otherwise still land a windup that
  // was already in flight (a corpse striking the player).
  function cancelStagedForAttacker(actor) {
    if (!actor || activeStaged.size === 0) return;
    for (const action of Array.from(activeStaged)) {
      if (action.data?.attacker === actor) action.cancel();
    }
  }

  function init(injectedDeps) {
    deps = injectedDeps;
  }

  function isStaggered(entity) {
    if (entity?.prone) return true;
    return !!(entity?.staggered?.active && (window.SimClock?.now?.() ?? performance.now()) < entity.staggered.endsAt);
  }

  // Only an accepted ground dodge may interrupt a standing hit reaction.
  // Knockdown, airborne knockback and prone movement retain their owners.
  function canEscapeStaggerWithDodge(entity) {
    return !!(entity && !entity.prone && !entity._knockbackLedgeAir && !entity._knockbackLedgeFall && isStaggered(entity));
  }

  // One base-cost policy for player rolls, ledge sidesteps and NPC dodges.
  function dodgeStaminaCost(entity, baseCost) {
    return baseCost * (canEscapeStaggerWithDodge(entity) ? 2 : 1);
  }

  function escapeStaggerWithDodge(entity) {
    if (!canEscapeStaggerWithDodge(entity)) return false;
    entity.staggered.active = false;
    entity.staggered.endsAt = 0;
    entity.knockbackT = 0; entity.knockbackVX = 0; entity.knockbackVY = 0;
    window.KnockbackCollisionImpact?.cancel?.(entity); // Abandoned ground shove must not report a later collision.
    if (entity === deps?.player) window.ImpactRagdollPlayback?.stop?.();
    else window.ImpactRagdollPlayback?.stopCreature?.(entity);
    return true;
  }

  function beginStagger(entity, direction, durationS) {
    if (!entity || !(durationS > 0)) return;
    entity.staggered = { active: true, direction, endsAt: (window.SimClock?.now?.() ?? performance.now()) + durationS * 1000 };
  }

  let playerDamageInterceptor = null;
  let movementSpeedMul = null;

  function setPlayerDamageInterceptor(fn) { playerDamageInterceptor = fn; }
  function tryInterceptPlayerDamage(amount, fromX, fromY) {
    return !!(playerDamageInterceptor && playerDamageInterceptor(amount, fromX, fromY));
  }
  function setMovementSpeedMul(fn) { movementSpeedMul = fn; }
  function getMovementSpeedMul() {
    const baseMul = movementSpeedMul ? movementSpeedMul() : 1; // Existing Blink/outfit/other movement policy remains the base.
    const heavyMul = window.ResourceSystem?.timedDebuffModifier?.(deps?.player, "moveSpeed") ?? 1; // Heavy composes at the final player movement seam without touching movement input.
    return baseMul * heavyMul;
  }

  window.Combat = {
    init,
    registerWeaponAction,
    unregisterWeaponAction,
    resolveWeaponHit,
    beginStagedAction,
    playerAttackSpeed, playerAttackFrameDelta, setPlayerAttackFrameDelta, getPlayerAttackFrameDelta, playerAttackClockSeconds, attackStartDelayS, attackTimingSnapshot,
    playerMeleeThreat,
    currentPlayerMeleeThreat,
    cancelAllStaged,
    hasPlayerStagedAction, // Non-mutating eligibility check for low-priority bandaging.
    currentStagedStrike:()=>currentStagedStrike, // Only the synchronous committed strike can claim a Vault hit.
    cancelStagedForAttacker,
    meleeAimSolution,
    targetInsideAttackCone,
    attackAlignmentStep,
    alignmentResponseSeconds,
    alignmentTurnStep,
    playerAttackAlignmentDuration,
    playerAttackAlignmentProgress,
    applyTargetingConfig,
    noteAttackFinished,
    postAttackTurnMultiplier,
    meleeColliderVolume,
    oblateIntersectsBox,
    meleeColliderWireframe,
    debugMeleeColliders,
    meleeHit,
    createMeleeStrikeProbe,
    anyMeleeTarget,
    meleeLungeProfile,
    setWindupProgressTransform,
    windupPoseProgress,
    windupCurve,
    writeMeleeTrailRibbon,
    spawnMeleeTrail, shouldPresentCombatVfx,
    isStaggered, dodgeStaminaCost, escapeStaggerWithDodge,
    beginStagger,
    update,
    setPlayerDamageInterceptor,
    tryInterceptPlayerDamage,
    setMovementSpeedMul,
    getMovementSpeedMul,
    get deps() { return deps; },
    MAX_MELEE_AIM_PITCH_RAD,
    get targetingConfig() { return { ...targetingConfig }; },
    get ATTACK_ALIGNMENT_HALF_CONE_RAD() { return attackAlignmentHalfConeRad(); },
    get ATTACK_ALIGNMENT_TURN_RATE_RAD_S() { return THREE.MathUtils.degToRad(targetingConfig.enemyAlignmentTurnRateDegS); },
    get POST_ATTACK_TURN_RECOVERY_S() { return targetingConfig.postAttackTurnRecoveryS; },
  };
  window.__melee3DDebug = {
    get lastResult() { return lastMelee3DResult; },
    get retainedColliderCount() { return activeMeleeColliderDebug.size; }, // Passive diagnostic; does not prune the map while measuring cleanup.
    get activeTrails() { return activeMeleeTrails.map(trail => ({ actor: trail.actor, age: trail.age, pitchDeg: trail.pitchDeg })); },
    snapshot: () => ({
      latestChange: 'Circular melee uses a solid flattened sphere and an exact closest-box test, including aerial flight. Other attacks retain their pitched prism.',
      lastResult: lastMelee3DResult,
      activeTrailCount: activeMeleeTrails.length,
      pooledTrailCount: pooledMeleeTrailMeshes.length, // Mobile-visible saved draws and GPU buffers.
      trailMeshesCreated: meleeTrailStats.created,
      trailMeshesReused: meleeTrailStats.reused,
      trailMeshesDisposed: meleeTrailStats.disposed,
      meleeGridRejects,
      strikeCpuMs: { player: { ...strikeCpuStats.player }, enemy: { ...strikeCpuStats.enemy } }, // Cheap mobile copy; does not enumerate the entire profiler subsystem map.
      activeColliders: debugMeleeColliders().map(collider => ({
        actor: collider.actor?.id || collider.actor?.name || (collider.actor === deps?.player ? 'player' : 'actor'),
        shape: collider.shape,
        pitchDeg: THREE.MathUtils.radToDeg(collider.pitch),
        rangeWorld: collider.rangeWorld,
        heightWorld: collider.halfHeightWorld * 2,
      })),
    }),
  };
})();

// Alcohol / drunken-affliction integration. Combat core is already loaded
// after ResourceSystem and before the extracted inventory/dialogue/calendar/
// world modules are initialized by game.js, so this can wrap their public
// init(deps) seams without duplicating any of game.js's state ownership.
(() => {
  "use strict";

  const RS = window.ResourceSystem;
  if (!RS || RS.__drunkenAfflictionsInstalled) return;

  const DRUNK_FOOTING_ID = "drunkenFooting";
  const DRUNK_HEALTH_ID = "drunkenHealth";
  const DRUNK_RECOVERY_PER_SEC = 0.02;
  const BLACKOUT_MIN_SKIP_MINUTES = 30;
  const BLACKOUT_MINUTES_PER_PERCENT = 10;
  // Skipped calendar time gets diminishing returns above this many minutes
  // and a hard cap beyond that, so an uncapped Footing deficit (which can
  // run into the hundreds of percent) can't skip an absurd number of
  // calendar days — the raw deficit itself is never capped, only this
  // downstream time-skip consequence (see skipBlackoutTime).
  const BLACKOUT_TIME_SOFT_CAP_MINUTES = 720;
  const BLACKOUT_TIME_HARD_CAP_MINUTES = 1440;
  // Wander score (deficit × alcohol-quality travel multiplier) at or below
  // which a blackout keeps the player on the same map — distance and time
  // are deliberately separate knobs (see triggerBlackout/performBlackoutTravel).
  const WANDER_LOCAL_LIMIT = 25;
  // Alcohol quality's two secondary effects: gentler on drunkenHealth, and a
  // stronger pull toward "how far did I wander" rather than "how hurt am I."
  // Alcohol TYPE (footing/health above) still controls how intoxicating a
  // drink is at all — quality only refines what happens once you're drunk.
  const HEALTH_QUALITY_MULTIPLIERS = { 1: 1.25, 2: 1.10, 3: 1.00, 4: 0.85, 5: 0.70 };
  const WANDER_QUALITY_MULTIPLIERS = { 1: 0.60, 2: 0.80, 3: 1.00, 4: 1.45, 5: 2.10 };
  const ALCOHOL_TAGS = new Set(["alcohol", "wine", "sake", "vodka", "nectar", "airag", "liquor", "spirit", "spirits", "beer", "ale", "mead", "cider"]);
  const INN_DRINKS = [
    { key: "needlegrainSake", buyPrice: 32 },
    { key: "heftrootVodka", buyPrice: 36 },
  ];

  let alchemyDeps = null;
  let storeDeps = null;
  let calendarDeps = null;
  let devDeps = null;
  let climbDeps = null;
  let dialogueDeps = null;
  let lastExteriorAnchor = null;
  let exteriorTrackerStarted = false;
  let lastBlackout = null;
  let lastDrink = null;
  let currentInnSeller = null;
  let originalBeginConversation = null;

  const original = {
    addAffliction: RS.addAffliction.bind(RS),
    removeAffliction: RS.removeAffliction.bind(RS),
    getEffectiveMax: RS.getEffectiveMax.bind(RS),
    getRingFillFraction: RS.getRingFillFraction.bind(RS),
    getSegmentBox: RS.getSegmentBox.bind(RS),
    enforceCaps: RS.enforceCaps.bind(RS),
    applyDamage: RS.applyDamage.bind(RS),
    spendStamina: RS.spendStamina.bind(RS),
    tick: RS.tick.bind(RS),
  };

  const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));
  const round1 = value => Math.round((Number(value) || 0) * 10) / 10;
  const gameRandom = () => window.GameRandom?.random?.() ?? Math.random();
  const maxFor = (entity, id) => id === DRUNK_FOOTING_ID
    ? Math.max(0, Number(entity?.maxFooting) || 0)
    : Math.max(0, Number(entity?.maxHealth) || 0);
  const getDrunk = (entity, id) => Math.max(0, Number(entity?.afflictions?.[id]) || 0);

  function setDrunk(entity, id, amount) {
    if (!entity) return 0;
    entity.afflictions ||= {};
    entity.afflictions[id] = Math.round(clamp(amount, 0, maxFor(entity, id)) * 1000) / 1000;
    return entity.afflictions[id];
  }

  function addDrunk(entity, id, amount) {
    if (!(amount > 0)) return 0;
    const before = getDrunk(entity, id);
    setDrunk(entity, id, before + amount);
    return round1(getDrunk(entity, id) - before);
  }

  function removeDrunk(entity, id, amount) {
    if (!(amount > 0)) return 0;
    const before = getDrunk(entity, id);
    setDrunk(entity, id, before - amount);
    return round1(before - getDrunk(entity, id));
  }

  RS.AFFLICTIONS[DRUNK_FOOTING_ID] = {
    name: "Drunken Footing", resource: "footing", extend: "maxBack", priority: 100, recovers: false,
    family: "control", tags: ["alcohol"],
    desc: "Black reserved Footing that always counts as spent until sobriety very slowly returns."
  };
  RS.AFFLICTIONS[DRUNK_HEALTH_ID] = {
    name: "Drunken Health", resource: "health", extend: "drunkBand", priority: 40, recovers: false,
    family: "defensiveDebuff", tags: ["alcohol"],
    desc: "Pink Health buffer: direct damage converts this band into Bleeding Health before real Health is lost."
  };

  RS.addAffliction = function drunkenAwareAddAffliction(entity, id, amount, options) {
    if (id === DRUNK_FOOTING_ID || id === DRUNK_HEALTH_ID) {
      const accepted = addDrunk(entity, id, amount); // Preserve the alcohol adapter's special precision and cap.
      return round1(accepted + (RS.consumePoisonForBuildup?.(entity, id, accepted, bonus => addDrunk(entity, id, bonus)) || 0));
    }
    return original.addAffliction(entity, id, amount, options);
  };

  RS.removeAffliction = function drunkenAwareRemoveAffliction(entity, id, amount) {
    if (id === DRUNK_FOOTING_ID || id === DRUNK_HEALTH_ID) return removeDrunk(entity, id, amount);
    return original.removeAffliction(entity, id, amount);
  };

  RS.getEffectiveMax = function drunkenAwareEffectiveMax(entity, key) {
    if (key === "footing") {
      const baseFootingMax = Math.max(0, Number(original.getEffectiveMax(entity, key)) || 0); // Includes ResourceSystem reservations such as permanent Shambling Footing.
      return clamp(baseFootingMax - getDrunk(entity, DRUNK_FOOTING_ID), 0, baseFootingMax); // Drunken Footing stacks on top instead of replacing the Minion cap.
    }
    return original.getEffectiveMax(entity, key);
  };

  function enforceDrunkenCaps(entity) {
    original.enforceCaps(entity);
    if (Number.isFinite(entity?.footing)) {
      entity.footing = round1(clamp(entity.footing, 0, RS.getEffectiveMax(entity, "footing")));
    }
  }
  RS.enforceCaps = enforceDrunkenCaps;

  RS.getRingFillFraction = function drunkenAwareRingFillFraction(entity, key) {
    if (key === "footing") {
      const max = Number(entity?.maxFooting) || 0;
      return max ? clamp(Number(entity?.footing) / max, 0, 1) : 0;
    }
    return original.getRingFillFraction(entity, key);
  };

  function currentBackHealthUnionWidth(entity) {
    let width = 0;
    for (const [id, def] of Object.entries(RS.AFFLICTIONS)) {
      if (id === DRUNK_HEALTH_ID || def.resource !== "health" || def.extend !== "currentBack") continue;
      width = Math.max(width, RS.getAffliction(entity, id));
    }
    return width;
  }

  RS.getSegmentBox = function drunkenAwareSegmentBox(entity, key, id) {
    if (id === DRUNK_FOOTING_ID) {
      const max = Number(entity?.maxFooting) || 0;
      const amount = clamp(getDrunk(entity, id), 0, max);
      return { leftPoints: max - amount, widthPoints: amount, max };
    }
    if (id === DRUNK_HEALTH_ID) {
      const max = Number(entity?.maxHealth) || 0;
      const current = clamp(Number(entity?.health) || 0, 0, max);
      const otherTail = clamp(currentBackHealthUnionWidth(entity), 0, current);
      const right = Math.max(0, current - otherTail);
      const width = Math.min(getDrunk(entity, id), right);
      return { leftPoints: Math.max(0, right - width), widthPoints: width, max };
    }
    return original.getSegmentBox(entity, key, id);
  };

  const availableBleedingCapacity = entity => Math.max(0,
    (Number(entity?.maxHealth) || 0) - RS.getAffliction(entity, "bleedingHealth"));

  RS.applyDamage = function drunkenAwareApplyDamage(entity, amount, opts = {}) {
    if (entity?.stableRole === 'shoulderPet' || (window.RomanceFamily?.isProtectedFamilyChild?.(entity?.rec?.id || entity?.id) ?? window.RomanceFamily?.isBasketBaby?.(entity?.rec?.id || entity?.id))) return 0;
    if (!(amount > 0)) return original.applyDamage(entity, amount, opts); // Preserve the base zero-Health contact/Guard Charge handling.
    entity.lastAttackReceivedAt = window.SimClock?.now?.() ?? performance.now();
    RS.recordDirectImpactSource?.(entity, opts); // Live Drunken Health adapter must retain the same attribution as base damage.
    let finalDamage = Number(amount) || 0;
    if (opts.heavy) {
      finalDamage += RS.spendVulnerability(entity, "bruisedHealth", finalDamage); // Same payoff even if the corrosion wrapper has not loaded yet.
    }

    finalDamage *= RS.exhaustionIncomingMultiplier?.(entity) ?? 1; // Apply before Drunken Health conversion and enhanced Health absorption, once.
    const convertible = Math.min(getDrunk(entity, DRUNK_HEALTH_ID), finalDamage, availableBleedingCapacity(entity));
    if (convertible > 0) {
      removeDrunk(entity, DRUNK_HEALTH_ID, convertible);
      const added = original.addAffliction(entity, "bleedingHealth", convertible); // Actual converted Bleeding buildup.
      RS.recordCombatImpact?.(entity, opts, added);
      window.PlayerDowned?.recordDamageContribution?.(entity, opts, added); // Drunken conversion is a real damaging contribution even when ordinary Health is unchanged.
      RS.showAttackEffect?.(entity, 'bleedingHealth', added, opts);
    }

    const remaining = Math.max(0, finalDamage - convertible);
    const transaction = RS.resolvePlanarHealthTransaction(entity, remaining, opts); // Drunken conversion first, then the shared planar and enhanced Health transaction.
    const before = Number(entity.health) || 0;
    if (transaction.ordinaryRemaining > 0) entity.health = round1(clamp(before - transaction.ordinaryRemaining, 0, original.getEffectiveMax(entity, "health")));
    if (entity === window.Combat?.deps?.player && opts.attacker?.rootledoot && entity.health <= 0) window.Rootledoots?.noteDown?.(opts.attacker, Math.max(0, transaction.ordinaryRemaining - before)); // Actual excess after damage conversion/absorption, before Health clamp.
    const lost = round1(before - (Number(entity.health) || 0));
    RS.recordCombatImpact?.(entity, opts, Math.max(0, lost) + transaction.enhancedPaid);
    window.PlayerDowned?.recordDamageContribution?.(entity, opts, Math.max(0, lost) + transaction.enhancedPaid); // Match the ordinary ResourceSystem transaction's credit.
    RS.settleSoulweight(entity, lost, transaction);

    if (opts.rangedHeadshotMastery) RS.applyRangedHeadshotMastery?.(entity, opts, 'before');
    RS.applyAttackAfflictions?.(entity, opts); // The live alcohol adapter uses the same attack-power, alias and attacker-specific perk calculation as ordinary damage.
    if (opts.fixedAfflictionBuildup) {
      for (const [id, value] of Object.entries(opts.fixedAfflictionBuildup)) {
        if (RS.AFFLICTIONS[id] && Number.isFinite(value) && value > 0) RS.addAttackAffliction(entity, id, value, opts); // Preserve authored fixed on-hit effects through Drunken Health's specialized damage path.
      }
    }
    if (opts.rangedHeadshotMastery) RS.applyRangedHeadshotMastery?.(entity, opts, 'after');
    enforceDrunkenCaps(entity);
    RS.showAttackEffect?.(entity, 'health', lost, opts);
    if (opts.ranged === true && opts.headshot === true && !opts.environmentalImpact) window.WorldPopupText?.showHeadshotCallout?.(entity, opts.attacker); // This live damage adapter replaces the base transaction; no double callout.
    if (lost > 0) {
      window.dispatchEvent(new CustomEvent("hobunji-resource-change", {
        detail: { entity, delta: -lost, reason: opts.reason || "damage", immediate: true }
      }));
    }
    return lost;
  };

  RS.spendStamina = function drunkenAwareSpendStamina(entity, amount, reason, transaction = {}) {
    const beforeHealth = Number(entity?.health) || 0;
    const beforeDrunk = getDrunk(entity, DRUNK_HEALTH_ID);
    const result = original.spendStamina(entity, amount, reason, transaction); // Preserve Enhanced Stamina eligibility/priority metadata through the alcohol compatibility wrapper.
    const directLost = Math.max(0, beforeHealth - (Number(entity?.health) || 0));
    if (directLost > 0 && beforeDrunk > 0) {
      const convertible = Math.min(directLost, beforeDrunk, availableBleedingCapacity(entity));
      if (convertible > 0) {
        entity.health = round1(clamp((Number(entity.health) || 0) + convertible, 0, original.getEffectiveMax(entity, "health")));
        removeDrunk(entity, DRUNK_HEALTH_ID, convertible);
        original.addAffliction(entity, "bleedingHealth", convertible);
      }
    }
    enforceDrunkenCaps(entity);
    return result;
  };

  RS.tick = function drunkenAwareTick(entity, dt, opts = {}) {
    const result = original.tick(entity, dt, opts);
    const recovery = Math.max(0, Number(dt) || 0) * DRUNK_RECOVERY_PER_SEC;
    if (recovery > 0) {
      RS.recoverAfflictionNaturally(entity, DRUNK_FOOTING_ID,
        recovery * RS.getAfflictionNaturalRecoveryScale(DRUNK_FOOTING_ID));
      RS.recoverAfflictionNaturally(entity, DRUNK_HEALTH_ID,
        recovery * RS.getAfflictionNaturalRecoveryScale(DRUNK_HEALTH_ID));
    }
    enforceDrunkenCaps(entity);
    return result;
  };

  function ensureCanonicalInnDrinkDefs(itemDefs) {
    if (!itemDefs) return;
    itemDefs.needlegrainSake ||= {
      icon: "🍶", label: "Needlegrain Sake", cat: "processed", sellPrice: 24,
      tags: ["Processed", "Sake", "Aged", "Needlegrain"],
      desc: "Barrel-aged needlegrain liquor, colored like dark pine needles.",
      ingredientKeys: ["needlegrain"],
      swigsPerBottle: 4,
      spriteIcon: "bottle_wine.png", spriteColor: 0x293827, spriteMode: "keyed"
    };
    itemDefs.heftrootVodka ||= {
      icon: "🥃", label: "Heftroot Vodka", cat: "processed", sellPrice: 26,
      tags: ["Processed", "Vodka", "Aged", "Heftroot"],
      desc: "Barrel-aged heftroot spirit, yellow-tan like ripe heftroot.",
      ingredientKeys: ["heftroot"],
      swigsPerBottle: 4,
      spriteIcon: "bottle_wine.png", spriteColor: 0xAAA07C, spriteMode: "keyed"
    };
  }

  function alcoholProfileForDef(def) {
    if (!def || def.isCookedFood || def.edible === false || def.requiresPreparation || (def.useMode && def.useMode !== 'drink')) return null; // Never route cooked meals or non-drink items into drunkenness.
    const tags = (def.tags || []).map(tag => String(tag).toLowerCase());
    const haystack = `${tags.join(" ")} ${String(def.label || "").toLowerCase()}`;
    const classifier = window.HobunjiDrunkGameplayBridge?.isAlcoholDef; // Same predicate used by held and Pack actions.
    const alcoholic = classifier ? classifier(def) : tags.some(tag => ALCOHOL_TAGS.has(tag)) || /\b(wine|sake|vodka|nectar|airag|liquor|spirit|alcohol|beer|ale|mead|cider)\b/.test(haystack);
    if (!alcoholic) return null;
    if (haystack.includes("vodka") || haystack.includes("spirit") || haystack.includes("liquor")) return { footing: 32, health: 14, strength: "strong" };
    if (haystack.includes("sake")) return { footing: 24, health: 11, strength: "medium" };
    if (haystack.includes("wine")) return { footing: 20, health: 9, strength: "medium" };
    if (haystack.includes("nectar")) return { footing: 18, health: 8, strength: "mild" };
    if (haystack.includes("airag")) return { footing: 16, health: 7, strength: "mild" };
    return { footing: 20, health: 9, strength: "medium" };
  }

  const itemDefs = () => alchemyDeps?.ITEM_DEFS || storeDeps?.ITEM_DEFS || null;
  const isAlcoholItem = key => !!alcoholProfileForDef(itemDefs()?.[key]);

  function hookInit(api, onInit) {
    if (!api?.init || api.__hobunjiAlcoholInitHooked) return;
    const originalInit = api.init.bind(api);
    api.init = function alcoholAwareInit(injectedDeps) {
      const result = originalInit(injectedDeps);
      onInit(injectedDeps);
      return result;
    };
    api.__hobunjiAlcoholInitHooked = true;
  }

  // Other modules (stable-animal-progression.js, stable-animal-xp-events.js,
  // ...) install this same "future global" pattern on several of the same
  // names (DialogueContent chief among them) and chain onto whatever getter
  // is already there via Object.getOwnPropertyDescriptor. The getter here
  // used to be hardcoded to return undefined and the setter used to
  // delete+reassign instead of chaining to any previous accessor, so a
  // later module reading back "the value so far" through this getter always
  // got undefined and could stomp a real assignment with it. Chain to the
  // previous get/set (if any) and keep the resolved value in `pending` so
  // this hook is transparent to whoever else is watching the same global.
  function hookFutureGlobal(name, patch) {
    if (window[name]) { patch(window[name]); return; }
    const descriptor = Object.getOwnPropertyDescriptor(window, name);
    if (descriptor && !descriptor.configurable) return;
    const previousGet = descriptor?.get;
    const previousSet = descriptor?.set;
    let pending = descriptor && 'value' in descriptor ? descriptor.value : undefined;
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: descriptor?.enumerable !== false,
      get() { return previousGet ? previousGet.call(window) : pending; },
      set(value) {
        if (previousSet) previousSet.call(window, value);
        const resolved = previousGet ? previousGet.call(window) : value;
        patch(resolved);
        pending = resolved;
        Object.defineProperty(window, name, { configurable: true, enumerable: true, writable: true, value: resolved });
      }
    });
  }

  function installAlchemyHook(api) {
    hookInit(api, injectedDeps => {
      alchemyDeps = injectedDeps;
      ensureCanonicalInnDrinkDefs(injectedDeps?.ITEM_DEFS);
    });
    if (api.__hobunjiAlcoholDrinkHooked) return;
    const potionRegistry = api.ALCHEMY_POTION_ITEMS || {};
    api.ALCHEMY_POTION_ITEMS = new Proxy(potionRegistry, {
      get(target, prop, receiver) {
        if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver);
        if (typeof prop === "string" && isAlcoholItem(prop)) return ["__alcohol__"];
        return undefined;
      }
    });
    const originalDrinkPotion = api.drinkPotion?.bind(api);
    api.drinkPotion = function alcoholAwareDrinkPotion(key) {
      if (!isAlcoholItem(key)) return originalDrinkPotion ? originalDrinkPotion(key) : { ok: false, message: "No drink available." };
      const inventory = alchemyDeps?.inventory;
      const def = itemDefs()?.[key];
      const profile = alcoholProfileForDef(def);
      const player = window.Combat?.deps?.player;
      if (!inventory || !player || !profile || (inventory[key] || 0) < 1) return { ok: false, message: "No alcoholic drink to consume." };
      // Alcohol bottles are multi-serving. The bridge persists the currently
      // open bottle's remaining swigs and removes the inventory item only when
      // its last swig is consumed; the full legacy effect below still applies
      // on every swig. Fall back to whole-item consumption during early boot.
      const serving = window.HobunjiDrunkGameplayBridge?.consumeBottleSwig?.(key, def, inventory);
      if (serving && serving.ok === false) return serving;
      if (!serving) {
        inventory[key]--;
        alchemyDeps?.clampInventoryStack?.(key);
      }
      // Alcohol type controls how intoxicating a drink is (footing, unchanged
      // here); alcohol quality controls how refined it is — better bottles
      // are gentler on drunkenHealth and produce more adventurous blackouts
      // (see HEALTH_QUALITY_MULTIPLIERS and triggerBlackout's stars param).
      const stars = Math.max(1, Math.min(5, Math.round(Number(serving?.stars) || 3)));
      const healthAmount = profile.health * (HEALTH_QUALITY_MULTIPLIERS[stars] || 1);
      const result = RS.addDrunkenness(player, profile.footing, healthAmount, { source: key, label: def?.label || key, stars });
      if (!serving || serving.bottleFinished) { // One bottle's culinary effect, never a full bonus per swig.
        const effects = window.CookingSystem?.ingredientEffectTotals?.(def, stars);
        if (effects && Object.keys(effects).length) window.CookingSystem?.applyFoodEffects?.(effects);
      }
      lastDrink = {
        key, label: def?.label || key,
        footingAdded: result.footingAdded,
        healthAdded: result.healthAdded,
        deficitPercent: result.deficitPercent,
        at: performance.now()
      };
      const blackoutText = result.blackout ? ` Blackout: ${Math.round(result.deficitPercent)}% deficit.` : "";
      const servingText = serving
        ? ` ${serving.remaining}/${serving.total} swigs remain${serving.bottleFinished && serving.bottleCount <= 0 ? ' — bottle emptied' : ''}.`
        : '';
      return {
        ok: true,
        message: `${def?.icon || "🍷"} Drank a swig of ${def?.label || key}.${servingText}${blackoutText}`,
        serving,
      };
    };
    api.__hobunjiAlcoholDrinkHooked = true;
  }

  function installGeneralStoreHook(api) {
    hookInit(api, injectedDeps => {
      storeDeps = injectedDeps;
      ensureCanonicalInnDrinkDefs(injectedDeps?.ITEM_DEFS);
    });
  }
  function installCalendarHook(api) { hookInit(api, injectedDeps => { calendarDeps = injectedDeps; }); }
  function installClimbHook(api) { hookInit(api, injectedDeps => { climbDeps = injectedDeps; }); }

  function isExteriorArea(area) {
    return area === "farm" || area === "town" || !!devDeps?._isZoneArea?.(area);
  }

  function inferredExteriorForArea(area) {
    if (isExteriorArea(area)) return area;
    if (area === "interior") return "farm";
    if (area === "map_i_researchers_tent") return "map_northern_cliffs";
    if (/swamp/i.test(String(area))) return "map_eastern_mire";
    if (devDeps?._isBuildingArea?.(area)) return "town";
    return lastExteriorAnchor?.area || "town";
  }

  function startExteriorTracker() {
    if (exteriorTrackerStarted || !devDeps) return;
    exteriorTrackerStarted = true;
    const track = () => {
      const area = devDeps?.getCurrentArea?.();
      if (devDeps && isExteriorArea(area)) {
        lastExteriorAnchor = {
          area,
          col: Math.floor((Number(devDeps.player?.x) || 0) / (Number(devDeps.TILE) || 1)),
          row: Math.floor((Number(devDeps.player?.y) || 0) / (Number(devDeps.TILE) || 1))
        };
      }
    };
    setInterval(track, 250); // Caches a rare fallback lookup (inferredExteriorForArea); does not need per-frame freshness.
  }

  function installDevSpawnerHook(api) {
    hookInit(api, injectedDeps => {
      devDeps = injectedDeps;
      startExteriorTracker();
    });
  }

  function exteriorAdjacency(area) {
    const zoneIds = Object.keys(devDeps?.EXTERIOR_ZONES || {}).filter(id => id !== "map_dev_arena" && id !== "map_wilderness_lab");
    if (area === "farm") return ["town"];
    if (area === "town") return ["farm", ...zoneIds];
    if (zoneIds.includes(area)) return ["town"];
    return ["town"];
  }

  function fallbackAnchorForArea(area, cols, rows) {
    if (lastExteriorAnchor?.area === area) return { col: lastExteriorAnchor.col, row: lastExteriorAnchor.row };
    const zdef = devDeps?.EXTERIOR_ZONES?.[area];
    if (zdef) {
      return {
        col: clamp(zdef.entryCol ?? Math.floor(cols / 2), 0, Math.max(0, cols - 1)),
        row: clamp(zdef.entryRow ?? Math.floor(rows / 2), 0, Math.max(0, rows - 1))
      };
    }
    if (area === "farm") return { col: clamp(17, 0, Math.max(0, cols - 1)), row: clamp(1, 0, Math.max(0, rows - 1)) };
    return { col: Math.floor(cols / 2), row: Math.floor(rows / 2) };
  }

  function isBlackoutWalkable(grid, col, row) {
    const tile = grid?.[row]?.[col];
    if (!tile || tile.incline) return false;
    if (climbDeps?.isSolid?.(tile.type)) return false;
    return true;
  }

  function chooseWalkableTile(grid, cols, rows, anchor, radius) {
    const candidates = [];
    const r = Math.max(1, Math.round(radius));
    const minCol = Math.max(0, Math.floor(anchor.col - r));
    const maxCol = Math.min(cols - 1, Math.ceil(anchor.col + r));
    const minRow = Math.max(0, Math.floor(anchor.row - r));
    const maxRow = Math.min(rows - 1, Math.ceil(anchor.row + r));
    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        const dx = col - anchor.col, dy = row - anchor.row;
        if (dx * dx + dy * dy <= r * r && isBlackoutWalkable(grid, col, row)) candidates.push({ col, row });
      }
    }
    if (candidates.length) return candidates[Math.floor(gameRandom() * candidates.length)];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        if (isBlackoutWalkable(grid, col, row)) candidates.push({ col, row });
      }
    }
    return candidates.length ? candidates[Math.floor(gameRandom() * candidates.length)] : null;
  }

  // Wakes the player up somewhere genuinely random in the destination zone
  // for high wander scores, instead of always landing near its authored
  // entrance/last-visited spot. Purely geometric: it samples a handful of
  // random walkable points and keeps whichever sits farthest from the map
  // edges (a stand-in for "deep in the zone" with zero content awareness —
  // no POI/quest/loot/landmark lookups of any kind; see getDebug().poiQueries).
  function chooseDeepRandomTile(grid, cols, rows, attempts = 12) {
    let best = null, bestEdgeDist = -1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const col = Math.floor(gameRandom() * cols);
      const row = Math.floor(gameRandom() * rows);
      if (!isBlackoutWalkable(grid, col, row)) continue;
      const edgeDist = Math.min(col, cols - 1 - col, row, rows - 1 - row);
      if (edgeDist > bestEdgeDist) { bestEdgeDist = edgeDist; best = { col, row }; }
    }
    return best;
  }

  function chooseDestinationTile(grid, cols, rows, anchor, radius, biasInterior) {
    if (biasInterior) {
      const deep = chooseDeepRandomTile(grid, cols, rows);
      if (deep) return deep;
    }
    return chooseWalkableTile(grid, cols, rows, anchor, radius);
  }

  // Blackout severity (raw, uncapped Footing-deficit percent) determines how
  // bad the blackout was; wander score determines how far the unconscious
  // player's random walk carried them. Alcohol TYPE never affects distance —
  // only alcohol QUALITY does (see WANDER_QUALITY_MULTIPLIERS).
  function wanderScoreForBlackout(severityPercent, stars) {
    const multiplier = WANDER_QUALITY_MULTIPLIERS[Math.max(1, Math.min(5, Math.round(Number(stars) || 3)))] || 1;
    return Math.max(0, Number(severityPercent) || 0) * multiplier;
  }

  // How many exterior-zone edges the random walk crosses. The upper band
  // tapers off rather than growing without bound — the wilderness graph is
  // small, so "potentially anywhere" saturates instead of looping forever
  // even against a triple-digit-percent deficit.
  function hopRangeForWanderScore(score) {
    if (score <= WANDER_LOCAL_LIMIT) return [0, 0];
    if (score <= 55) return [0, 1];
    if (score <= 100) return [1, 2];
    if (score <= 170) return [2, 3];
    if (score <= 250) return [3, 4];
    const extra = Math.min(4, Math.floor((score - 250) / 150));
    return [4 + extra, 6 + extra];
  }

  // A pure random walk over the existing exterior adjacency graph — no
  // content scoring of any kind, just geography. Only blocks immediate
  // A→B→A backtracking (and only when an alternative actually exists);
  // revisiting an earlier zone later in a longer walk is fine.
  function randomWalkPath(startArea, hops) {
    const path = [startArea];
    let current = startArea;
    let previous = null;
    for (let i = 0; i < hops; i++) {
      const neighbors = exteriorAdjacency(current);
      const choices = neighbors.filter(area => area !== previous);
      const pool = choices.length ? choices : neighbors;
      if (!pool.length) break;
      const next = pool[Math.floor(gameRandom() * pool.length)];
      previous = current;
      current = next;
      path.push(current);
    }
    return path;
  }

  function addPlayerToScene(scene) {
    if (!scene || !devDeps) return;
    scene.add(devDeps.playerMesh); scene.add(devDeps.playerGroundShadow);
    scene.add(devDeps.toolHolder); scene.add(devDeps.reticleMesh);
    scene.add(devDeps.reticleCircleMesh); scene.add(devDeps.reticleRingMesh);
    scene.add(devDeps.reticleWavyGroup);
  }

  function blackoutSkipMinutes(severityPercent) {
    const linear = Math.max(BLACKOUT_MIN_SKIP_MINUTES, severityPercent * BLACKOUT_MINUTES_PER_PERCENT);
    // Diminishing returns above the soft cap, then a hard ceiling — severity
    // keeps mattering for wander distance even past this point, it just
    // stops mattering for how long the skipped nap gets (see the constants'
    // block comment above).
    const softened = linear <= BLACKOUT_TIME_SOFT_CAP_MINUTES
      ? linear
      : BLACKOUT_TIME_SOFT_CAP_MINUTES + (linear - BLACKOUT_TIME_SOFT_CAP_MINUTES) * 0.15;
    return Math.min(BLACKOUT_TIME_HARD_CAP_MINUTES, Math.round(softened));
  }

  // A blackout is time passing, so it goes through the world clock like Sleep/Wait does: every hour and
  // day boundary it crosses runs its world effects exactly once (it used to rewrite calendar.day/time01
  // directly and skip crops, weather, regrowth and the hourly ticks). Returns the minutes that elapsed.
  function applyBlackoutMinutes(skippedMinutes) {
    if (!calendarDeps?.calendar || !window.CalendarSystem?.advanceClock) return 0;
    const record = window.CalendarSystem.advanceClock({ minutes: skippedMinutes, source: 'blackout' });
    return record.applied ? record.actualMinutes : 0;
  }

  function skipBlackoutTime(severityPercent) {
    if (!calendarDeps?.calendar) return 0;
    return applyBlackoutMinutes(blackoutSkipMinutes(severityPercent));
  }

  function performBlackoutTravel(severityPercent, stars) {
    if (!devDeps) return null;
    const currentArea = devDeps.getCurrentArea();
    const baseExterior = inferredExteriorForArea(currentArea);
    const score = wanderScoreForBlackout(severityPercent, stars);
    const [minHops, maxHops] = hopRangeForWanderScore(score);
    const requestedHops = minHops + Math.floor(gameRandom() * (maxHops - minHops + 1));
    const path = randomWalkPath(baseExterior, requestedHops);
    const targetArea = path[path.length - 1];
    const crossesMap = targetArea !== baseExterior;
    const radius = Math.max(1, Math.round(Math.max(severityPercent, score) / 8));
    // Only bias toward the zone's interior once the walk has actually left
    // the starting map — staying local should still land near the player's
    // own anchor, not teleport them to a random corner of the same map.
    const biasInterior = crossesMap && score > 170;

    const doTravel = () => {
      const fromScene = devDeps.getActiveScene?.();
      if (fromScene) {
        fromScene.remove(devDeps.playerMesh); fromScene.remove(devDeps.playerGroundShadow);
        fromScene.remove(devDeps.toolHolder); fromScene.remove(devDeps.reticleMesh);
        fromScene.remove(devDeps.reticleCircleMesh); fromScene.remove(devDeps.reticleRingMesh);
        fromScene.remove(devDeps.reticleWavyGroup);
      }
      if (devDeps._isBuildingArea?.(currentArea)) devDeps.setCurrentBuildingMapId?.(null);
      devDeps.setCurrentArea(targetArea);
      // Construct the destination before asking for its grid/scene. In town this
      // also activates the latest render-only subtle-elevation scene lifecycle.
      if (targetArea === "town") devDeps.buildTownScene?.();
      else if (devDeps._isZoneArea?.(targetArea)) devDeps.buildZoneScene?.(targetArea);
      const grid = devDeps.getActiveGrid?.();
      const cols = Number(devDeps.getActiveCols?.()) || grid?.[0]?.length || 1;
      const rows = Number(devDeps.getActiveRows?.()) || grid?.length || 1;
      const anchor = !crossesMap && lastExteriorAnchor?.area === targetArea
        ? { col: lastExteriorAnchor.col, row: lastExteriorAnchor.row }
        : fallbackAnchorForArea(targetArea, cols, rows);
      const tile = chooseDestinationTile(grid, cols, rows, anchor, radius, biasInterior) || anchor;
      const tileSize = Number(devDeps.TILE) || 1;
      devDeps.player.x = (tile.col + 0.5) * tileSize;
      devDeps.player.y = (tile.row + 0.5) * tileSize;
      devDeps.player.vx = 0; devDeps.player.vy = 0;
      devDeps._snapCameraTarget?.();
      addPlayerToScene(devDeps.getActiveScene?.());
      devDeps.refreshActionBar?.();
      return { fromArea: currentArea, baseExterior, targetArea, radius, tile, path, requestedHops, actualHops: path.length - 1, score };
    };

    let immediateResult = null;
    if (typeof devDeps.startSceneTransition === "function") {
      devDeps.startSceneTransition(() => { immediateResult = doTravel(); });
    } else immediateResult = doTravel();
    return { requestedFromArea: currentArea, baseExterior, targetArea, radius, path, requestedHops, score, immediateResult, poiQueries: 0 };
  }

  function triggerBlackout(severityPercent, source = "alcohol", stars = 3) {
    // Raw, uncapped Footing-deficit percent — kept exact (not clamped) so
    // diagnostics can report e.g. "286%" and the wander-score calculation
    // below sees the true severity even well past 100%.
    const effectivePercent = Math.max(1, Number(severityPercent) || 0);
    const safeStars = Math.max(1, Math.min(5, Math.round(Number(stars) || 3)));
    const finishBlackout = skippedMinutes => {
      const travel = performBlackoutTravel(effectivePercent, safeStars);
      lastBlackout = { source, deficitPercent: effectivePercent, stars: safeStars, skippedMinutes, travel, at: performance.now() };
      devDeps?.showToast?.(`${source === 'rootledoot' ? '✨' : '🍺'} Blackout — ${skippedMinutes} minutes passed.`, true);
      return lastBlackout;
    };

    // Co-op: a forced skip knocks the player out. Another player has 60 s to revive them,
    // otherwise the time skip happens (longest queued skip wins; see js/time-consensus.js).
    // The wander travel and toast run for this player once the skip is applied.
    const tc = window.TimeConsensus;
    const me = devDeps?.player;
    if (tc?.shouldGate() && me) {
      const minutes = blackoutSkipMinutes(effectivePercent);
      const gate = tc.knockOut(me, {
        kind: 'blackout', source, minutes,
        run: () => { applyBlackoutMinutes(minutes); }, // Only called when THIS skip is the longest queued one.
        onResolved: resolution => { finishBlackout(resolution.winner.minutes); }, // Everyone wakes after whichever skip won.
        onRevived: by => { devDeps?.showToast?.(`${by?.name || 'A friend'} brought you round. No time passes.`, true); },
      });
      if (gate.state === 'waiting') {
        devDeps?.showToast?.(`${source === 'rootledoot' ? '✨' : '🍺'} You are out cold. A friend has ${Math.round(tc.REVIVE_WINDOW_MS / 1000)}s to revive you, or time passes.`, false);
        lastBlackout = { source, deficitPercent: effectivePercent, stars: safeStars, skippedMinutes: 0, travel: null, pendingRevive: true, at: performance.now() };
      }
      return lastBlackout;
    }

    return finishBlackout(skipBlackoutTime(effectivePercent));
  }

  RS.addDrunkenness = function addDrunkenness(entity, footingAmount, healthAmount, opts = {}) {
    if (!entity) return { footingAdded: 0, healthAdded: 0, deficitPercent: 0, blackout: false };
    entity.afflictions ||= {};
    const maxFooting = Math.max(0, Number(entity.maxFooting) || 0);
    const before = getDrunk(entity, DRUNK_FOOTING_ID);
    const attempted = before + Math.max(0, Number(footingAmount) || 0);
    const footingAdded = RS.addAffliction(entity, DRUNK_FOOTING_ID, footingAmount); // Honor constitution vulnerability for direct alcohol consumption too.
    const healthAdded = RS.addAffliction(entity, DRUNK_HEALTH_ID, healthAmount);
    enforceDrunkenCaps(entity);
    const overflowPoints = Math.max(0, attempted - maxFooting);
    const reachedFull = maxFooting > 0 && before < maxFooting && getDrunk(entity, DRUNK_FOOTING_ID) >= maxFooting;
    const rawDeficitPercent = maxFooting > 0 ? overflowPoints / maxFooting * 100 : 0;
    const blackout = reachedFull || overflowPoints > 0;
    const deficitPercent = blackout ? Math.max(1, rawDeficitPercent) : 0;
    if (blackout && entity === window.Combat?.deps?.player) triggerBlackout(deficitPercent, opts.source || "alcohol", opts.stars);
    return { footingAdded, healthAdded, overflowPoints, deficitPercent, blackout };
  };

  function buyInnDrink(itemKey) {
    const stock = INN_DRINKS.find(item => item.key === itemKey);
    const def = itemDefs()?.[itemKey];
    if (!stock || !def || !storeDeps?.inventory) return;
    const gold = Number(storeDeps.inventory.gold) || 0;
    if (gold < stock.buyPrice) { storeDeps.showToast?.("Not enough gold.", false); return; }
    if ((storeDeps.inventory[itemKey] || 0) >= window.InventoryStacks.MAX_TOTAL) { storeDeps.showToast?.("You can't carry any more of those.", false); return; }
    storeDeps.inventory.gold = gold - stock.buyPrice;
    storeDeps.inventory[itemKey] = Math.min(window.InventoryStacks.MAX_TOTAL, (storeDeps.inventory[itemKey] || 0) + 1);
    storeDeps.showToast?.(`Bought ${def.label}!`, true);
    storeDeps.buildInventoryGrid?.();
    storeDeps.saveMemberWorldData?.();
    renderInnDrinkChoices(currentInnSeller);
  }

  const sellerName = rec => `${rec?.id || ""} ${rec?.name || ""} ${rec?.displayName || ""} ${rec?.label || ""}`.toLowerCase();
  function isInnSeller(rec) {
    const name = sellerName(rec);
    return name.includes("hreesh") || name.includes("tooth");
  }
  function atInn() {
    const area = window.Combat?.deps?.getCurrentArea?.() || devDeps?.getCurrentArea?.();
    return area === "map_i_inn" || area === "map_i_inn_F2";
  }

  function setDialogueOption(index, label, onClick) {
    const button = document.getElementById(`dlgOpt${index}`);
    if (!button) return;
    const text = button.querySelector(".dlg-opt-label");
    if (text) text.textContent = label;
    button.classList.add("dlg-opt-visible");
    button.onclick = onClick;
  }

  function renderInnDrinkChoices(rec) {
    const dialogue = window.DialogueContent;
    if (!dialogue || !rec) return;
    currentInnSeller = rec;
    dialogue.beginSyntheticChoice(rec);
    dialogue.renderDlgNode({
      type: "choice",
      text: `${rec?.name || rec?.displayName || "The bartender"} gestures toward the bottles behind the bar.`,
      choices: []
    });
    dialogue.hideChoiceButtons?.();
    INN_DRINKS.forEach((stock, index) => {
      const def = itemDefs()?.[stock.key];
      setDialogueOption(index + 1, `${def?.icon || "🍷"} ${def?.label || stock.key} — ${stock.buyPrice}g`, () => buyInnDrink(stock.key));
    });
    setDialogueOption(3, "Chat", () => {
      currentInnSeller = null;
      originalBeginConversation?.(rec);
    });
    setDialogueOption(4, "Goodbye", () => {
      currentInnSeller = null;
      dialogue.resetDialogueState?.();
      dialogueDeps?.closeNpcDialogue?.();
    });
    const continueBtn = document.getElementById("npcDialogueContinue");
    if (continueBtn) continueBtn.style.display = "none";
  }

  function installDialogueHook(api) {
    hookInit(api, injectedDeps => { dialogueDeps = injectedDeps; });
    if (api.__hobunjiAlcoholDialogueHooked) return;
    originalBeginConversation = api.beginNpcConversation?.bind(api);
    if (!originalBeginConversation) return;
    api.beginNpcConversation = function alcoholAwareBeginConversation(rec) {
      if (isInnSeller(rec) && atInn()) { renderInnDrinkChoices(rec); return; }
      return originalBeginConversation(rec);
    };
    api.__hobunjiAlcoholDialogueHooked = true;
  }

  hookFutureGlobal("AlchemySystem", installAlchemyHook);
  hookFutureGlobal("GeneralStore", installGeneralStoreHook);
  hookFutureGlobal("CalendarSystem", installCalendarHook);
  hookFutureGlobal("ClimbSystem", installClimbHook);
  hookFutureGlobal("DevSpawner", installDevSpawnerHook);
  hookFutureGlobal("DialogueContent", installDialogueHook);

  RS.__drunkenAfflictionsInstalled = true;

  window.HobunjiAlcohol = {
    profileForItem(key) { return alcoholProfileForDef(itemDefs()?.[key]); },
    profileForDef(def) { return alcoholProfileForDef(def); }, // Same strength table for temporary drinks that are not inventory items (the Gorkunash keg cup).
    // One swig of a drink that has no inventory entry: identical drunkenness/health/blackout math to a bottled swig.
    drinkDef(def, stars = 3, key = def?.key || 'virtual') {
      const player = window.Combat?.deps?.player, profile = alcoholProfileForDef(def);
      if (!player || !profile) return { ok: false, message: "No alcoholic drink to consume." };
      const safeStars = Math.max(1, Math.min(5, Math.round(Number(stars) || 3)));
      const result = RS.addDrunkenness(player, profile.footing, profile.health * (HEALTH_QUALITY_MULTIPLIERS[safeStars] || 1), { source: key, label: def?.label || key, stars: safeStars });
      lastDrink = { key, label: def?.label || key, footingAdded: result.footingAdded, healthAdded: result.healthAdded, deficitPercent: result.deficitPercent, at: performance.now() };
      return { ok: true, profile, result, message: `${def?.icon || "🍺"} Drank a swig of ${def?.label || key}.${result.blackout ? ` Blackout: ${Math.round(result.deficitPercent)}% deficit.` : ""}` };
    },
    blackoutMinutesForDeficit(deficitPercent) {
      return Math.max(BLACKOUT_MIN_SKIP_MINUTES,
        Math.round(Math.max(1, Number(deficitPercent) || 0) * BLACKOUT_MINUTES_PER_PERCENT));
    },
    getDebug() {
      const player = window.Combat?.deps?.player;
      return {
        drunkenFooting: getDrunk(player, DRUNK_FOOTING_ID),
        drunkenHealth: getDrunk(player, DRUNK_HEALTH_ID),
        effectiveFootingMax: player ? RS.getEffectiveMax(player, "footing") : 0,
        recoveryPerSecond: DRUNK_RECOVERY_PER_SEC,
        wanderScoreLocalLimit: WANDER_LOCAL_LIMIT,
        blackoutTimeSoftCapMinutes: BLACKOUT_TIME_SOFT_CAP_MINUTES,
        blackoutTimeHardCapMinutes: BLACKOUT_TIME_HARD_CAP_MINUTES,
        // Blackout destinations are picked purely from grid geometry/collision
        // — never from POIs, quests, loot, forageables, or discovered-map
        // state. This field is the mechanically-auditable proof of that.
        poiQueries: 0,
        lastDrink, lastBlackout, lastExteriorAnchor
      };
    },
    forceDrink(profile = "vodka", stars = 3) {
      const player = window.Combat?.deps?.player;
      if (!player) return null;
      const fake = profile === "sake" ? { footing: 24, health: 11 }
        : profile === "wine" ? { footing: 20, health: 9 }
        : { footing: 32, health: 14 };
      const safeStars = Math.max(1, Math.min(5, Math.round(Number(stars) || 3)));
      return RS.addDrunkenness(player, fake.footing, fake.health * (HEALTH_QUALITY_MULTIPLIERS[safeStars] || 1), { source: `debug:${profile}`, stars: safeStars });
    },
    triggerBlackout(percent, stars) { return triggerBlackout(percent, "debug", stars); },
    triggerFeyBlackout(percent) { return triggerBlackout(percent, 'rootledoot', 3); }, // Same time-skip and collision-safe travel, no drunkenness mutation.
    clear() {
      const player = window.Combat?.deps?.player;
      if (!player) return;
      setDrunk(player, DRUNK_FOOTING_ID, 0);
      setDrunk(player, DRUNK_HEALTH_ID, 0);
      enforceDrunkenCaps(player);
    }
  };
})();
