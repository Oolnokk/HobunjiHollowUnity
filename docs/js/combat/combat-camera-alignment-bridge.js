// Initialization-only bridge that makes the actual camera/reticle ray the
// authority for the one finite perspective point beneath the reticle. Walking
// stays in game.js's native point-relative path; this module freezes each attack's
// exact reticle endpoint (hostile Box3 when hit, perspective fallback otherwise), preserves the unmodified camera ray, and
// piggybacks Combat.update for lunge-entry correction without adding a second
// animation loop.
(() => {
  'use strict';

  const VERSION = 6;
  const EPSILON = 1e-8;
  const LUNGE_CANCEL_RANGE_MULTIPLIER = 0.5; // Used only by lunge stop tests; authored strike/hit reach remains full length.
  const MELEE_RETICLE_COMMIT_PAD_MS = 450; // Keeps one frozen reticle endpoint alive through the staged strike without following a moving target.
  let rangedInitWrapped = false; // Exposed in debugSnapshot() to verify the ranged initialization boundary was patched once.
  let combatInitWrapped = false; // Exposed in debugSnapshot() to verify the combat initialization boundary was patched once.
  let cameraRayDepsProvided = false; // Exposed to verify ranged-camera-focus receives the true camera-origin ray through its compatibility dependency.
  let perspectiveTargetDepsProvided = false; // Exposed to verify combat/ranged wrappers receive the shared finite reticle point.
  let nativeMeleeDirectionRestored = false; // Records whether Combat's original camera-derived melee direction callback won after initialization.
  let nativeMeleePitchRestored = false; // Records whether Combat's original camera-derived melee pitch callback won after initialization.
  let lungeAuthorityInstalled = false; // Records whether beginCombatLunge was wrapped so player displacement converges on the perspective point.
  let exactReticleAlignmentInstalled = false; // Records whether player attack alignment now releases only on a real center-ray Box3 intersection.
  let combatUpdateSweepInstalled = false; // Records whether the existing Combat.update tick carries the lunge-entry sweep.
  let lungeAuthorityCount = 0; // Mobile-readable count of lunges corrected toward their frozen reticle endpoint.
  let reticleBoxHitCount = 0; // Mobile-readable count of exact target Box3 intersections accepted by transient melee alignment.
  let lungeEarlyStopCount = 0; // Mobile-readable count of lunges clamped to the first attack-volume entry point.
  let committedMeleeReticleTarget = null; // Frozen exact Box3 or perspective-fallback endpoint most recently committed by a lunge-backed attack.
  let activeLungeReticleTarget = null; // Frozen endpoint owned by the movement lunge that actually started, so a later denied lunge cannot retarget an older lunge in flight.
  let pendingStagedMeleeCommit = null; // One same-stack handoff from beginCombatLunge to the staged player attack created immediately afterward.
  let stagedStrikeContextActive = false; // True only while a staged player attack's onStrike callback is executing.
  let activeStrikeReticleTarget = null; // Frozen endpoint owned by the staged strike currently resolving; null is a valid no-exact-target commit.
  let stagedActionCommitInstalled = false; // Diagnostics prove staged strike ownership was installed exactly once.
  let lastCameraRay = null; // Mobile-readable snapshot of the true centered camera ray handed to ranged-camera-focus.
  let lastLunge = null; // Mobile-readable snapshot of the latest camera-authored lunge direction/profile.
  let lastLungeSweep = null; // Mobile-readable snapshot of the latest swept lunge range-entry correction.
  let lungeSweepOwner = null; // Serial and area of the native lunge; final-frame sweeping must not follow unrelated movement.
  let lungeSweepAnchor = null; // Previous post-movement player position used only while a combat lunge is active.
  let activePlayerAerial = null; // One player-lunge travel record reused by the normal Combat.update tick; no extra world scan.
  let playerAerialWallImpacts = 0; // Mobile diagnostics for confirmed stalled upward/airborne lunges.
  let lastPlayerAerialImpact = null; // Plain numbers only, never a live player or renderer reference.
  let lastError = null; // Mobile-readable initialization/runtime error without putting failures into an independent frame loop.

  function recordError(stage, error) {
    lastError = {
      at: Date.now(),
      stage,
      detail: String(error?.stack || error?.message || error || 'unknown error'),
    };
    window.__farmLog?.(`[combat-camera-alignment] ${stage}: ${lastError.detail}`, 'warn', 'combat');
  }

  function normalizedRay(raw) {
    const ox = Number(raw?.origin?.x), oy = Number(raw?.origin?.y), oz = Number(raw?.origin?.z);
    const x = Number(raw?.direction?.x), y = Number(raw?.direction?.y), z = Number(raw?.direction?.z);
    if (![ox, oy, oz, x, y, z].every(Number.isFinite)) return null;
    const length = Math.hypot(x, y, z);
    if (!(length > EPSILON)) return null;
    return {
      origin: { x: ox, y: oy, z: oz },
      direction: { x: x / length, y: y / length, z: z / length },
    };
  }

  function centeredCameraRay(rawInteractionRay, rawAimRay) {
    let raw = null;
    try { raw = rawInteractionRay?.() || rawAimRay?.() || null; }
    catch (error) { recordError('camera-ray', error); }
    const ray = normalizedRay(raw);
    if (!ray) return raw || null;
    lastCameraRay = {
      origin: { ...ray.origin },
      direction: { ...ray.direction },
    };
    return ray;
  }

  function perspectivePoint(liveDeps) {
    try {
      const target = liveDeps?.getPlayerPerspectiveTarget?.(); // Game-owned shared endpoint used by every player aim consumer.
      const x = Number(target?.point?.x ?? target?.x); // Perspective point X validated for lunge convergence.
      const y = Number(target?.point?.y ?? target?.y); // Perspective point Y carrying lunge verticality.
      const z = Number(target?.point?.z ?? target?.z); // Perspective point Z validated for lunge convergence.
      if ([x, y, z].every(Number.isFinite)) return { x, y, z };
    } catch (error) {
      recordError('perspective-point', error);
    }
    return null;
  }

  function finiteBox(box) {
    return ['x', 'y', 'z'].every(axis => Number.isFinite(box?.min?.[axis]) && Number.isFinite(box?.max?.[axis]));
  }

  function rayBoxInterval(ray, box) {
    if (!ray || !finiteBox(box)) return null;
    let enter = 0;
    let exit = Infinity;
    for (const axis of ['x', 'y', 'z']) {
      const origin = Number(ray.origin[axis]);
      const direction = Number(ray.direction[axis]);
      const min = Number(box.min[axis]);
      const max = Number(box.max[axis]);
      if (Math.abs(direction) <= EPSILON) {
        if (origin < min || origin > max) return null;
        continue;
      }
      let a = (min - origin) / direction;
      let b = (max - origin) / direction;
      if (a > b) [a, b] = [b, a];
      enter = Math.max(enter, a);
      exit = Math.min(exit, b);
      if (exit < enter) return null;
    }
    return exit >= 0 ? { enter: Math.max(0, enter), exit } : null;
  }

  function exactReticleRay(liveDeps, rawInteractionRay, rawAimRay) {
    try {
      const shared = normalizedRay(liveDeps?.getPlayerPerspectiveTarget?.()?.cameraRay);
      if (shared) return shared;
    } catch (error) {
      recordError('reticle-ray', error);
    }
    return normalizedRay(centeredCameraRay(rawInteractionRay, rawAimRay));
  }

  function pointOnRay(ray, distance) {
    const t = Math.max(0, Number(distance) || 0); // Used by exact Box3 targeting to convert the camera-ray entry distance into one frozen world-space endpoint.
    return {
      x: ray.origin.x + ray.direction.x * t,
      y: ray.origin.y + ray.direction.y * t,
      z: ray.origin.z + ray.direction.z * t,
    };
  }

  function nearestReticleHostileTarget(liveDeps, rawInteractionRay, rawAimRay) {
    const ray = exactReticleRay(liveDeps, rawInteractionRay, rawAimRay);
    if (!ray) return null;
    const currentArea = liveDeps?.getCurrentArea?.();
    let best = null;
    for (const target of liveDeps?.hostileObjects || []) {
      if (!target || target.health <= 0 || target.areaId !== currentArea || target._denHidden) continue;
      const box = window.RangedWeapons?.actorHitbox?.(target)?.box;
      const interval = rayBoxInterval(ray, box);
      if (!interval || (best && interval.enter >= best.rayDistance)) continue;
      best = {
        point: pointOnRay(ray, interval.enter),
        rayDistance: interval.enter,
        source: 'screen-reticle-box3',
        targetId: target.id ?? target.creatureKey ?? target.def?.label ?? null,
      }; // Nearest exact hostile Box3 on the centered camera ray wins; no angular approximation or actor-center homing is introduced.
    }
    return best;
  }

  function activeCommittedMeleeTarget() {
    const target = committedMeleeReticleTarget;
    if (!target) return null;
    if (Date.now() <= target.expiresAt) return target;
    committedMeleeReticleTarget = null;
    return null;
  }

  function committedMeleeTargetSnapshot() {
    const target = activeCommittedMeleeTarget(); // Reads expiry once so a debug snapshot cannot cross the expiry boundary between object fields.
    return target ? { ...target, point: { ...target.point } } : null;
  }

  function activeLungeTarget() {
    return activeLungeReticleTarget; // Movement lifetime, not wall-clock time, owns this snapshot; pausing mid-lunge must never make its aim silently expire.
  }

  function activeLungeTargetSnapshot() {
    const target = activeLungeTarget(); // Keeps movement diagnostics separate from the newest attack's strike endpoint.
    return target ? { ...target, point: { ...target.point } } : null;
  }

  function cloneReticleTarget(target) {
    return target ? { ...target, point: { ...target.point } } : null;
  }

  function meleeHitTargetSnapshot() {
    if (stagedStrikeContextActive) return cloneReticleTarget(activeStrikeReticleTarget); // A staged strike owns its attack-start snapshot, even if another movement lunge exists.
    const lungeTarget = activeLungeTargetSnapshot();
    if (lungeTarget) return lungeTarget; // Outside a strike, native per-frame lunge-stop probes stay tied to the movement lunge that actually started.
    return null; // The latest commit is diagnostic only once its movement/strike owners are gone; live idle aim immediately returns to the current reticle.
  }

  function queuePendingCommitExpiry(pending) {
    const clear = () => {
      if (pendingStagedMeleeCommit === pending) pendingStagedMeleeCommit = null;
    }; // The three lunge-backed player attacks create their staged action synchronously; anything left after this JS turn is stale.
    if (typeof queueMicrotask === 'function') queueMicrotask(clear);
    else Promise.resolve().then(clear);
  }

  function installStagedActionCommit() {
    const combat = window.Combat;
    const previousBegin = combat?.beginStagedAction;
    if (!combat || typeof previousBegin !== 'function') return false;
    if (previousBegin.__hobunjiMeleeReticleStagedCommit) {
      stagedActionCommitInstalled = true;
      return true;
    }

    function reticleCommittedStagedAction(options = {}) {
      const pending = pendingStagedMeleeCommit;
      pendingStagedMeleeCommit = null; // Exactly one staged action can claim the immediately preceding player lunge request.
      if (!pending) return previousBegin.apply(this, arguments);

      const rawStrike = options?.onStrike;
      const strikeTarget = cloneReticleTarget(pending.target); // Captured now, never re-read from a moving enemy or a later attack.
      const wrappedOptions = {
        ...options,
        onStrike: typeof rawStrike === 'function' ? function reticleCommittedStrike(...args) {
          const previousContext = stagedStrikeContextActive;
          const previousTarget = activeStrikeReticleTarget;
          stagedStrikeContextActive = true;
          activeStrikeReticleTarget = cloneReticleTarget(strikeTarget);
          try {
            return rawStrike.apply(this, args);
          } finally {
            activeStrikeReticleTarget = previousTarget;
            stagedStrikeContextActive = previousContext;
          }
        } : rawStrike,
      };
      return previousBegin.call(this, wrappedOptions);
    }

    reticleCommittedStagedAction.__hobunjiMeleeReticleStagedCommit = true;
    reticleCommittedStagedAction.__hobunjiPreviousBegin = previousBegin;
    combat.beginStagedAction = reticleCommittedStagedAction;
    stagedActionCommitInstalled = true;
    return true;
  }

  function installExactReticleAlignment(liveDeps, rawInteractionRay, rawAimRay) {
    const combat = window.Combat;
    const previousStep = combat?.attackAlignmentStep;
    if (!combat || typeof previousStep !== 'function') return false;
    if (previousStep.__hobunjiExactReticleBoxAlignment) {
      exactReticleAlignmentInstalled = true;
      return true;
    }

    function exactReticleAttackAlignmentStep(attacker, target, dt, options = {}) {
      const base = previousStep.apply(this, arguments);
      if (attacker !== liveDeps?.player || !target) return base;
      const box = window.RangedWeapons?.actorHitbox?.(target)?.box;
      const ray = exactReticleRay(liveDeps, rawInteractionRay, rawAimRay);
      if (!ray || !finiteBox(box)) return base;

      const exactInterval = rayBoxInterval(ray, box);
      const exactHit = !!exactInterval;
      const exactPoint = exactInterval ? pointOnRay(ray, exactInterval.enter) : null; // Returned for diagnostics and proves the accepted reticle hit has a concrete 3D endpoint.
      if (!base?.eligible) {
        return { ...base, exactReticleHitboxIntersection: exactHit, exactReticlePoint: exactPoint };
      }
      const facing = Number(options?.facing ?? attacker?.facing) || 0;
      if (exactHit) {
        reticleBoxHitCount++;
        return {
          ...base,
          aligned: true,
          desiredFacing: facing,
          nextFacing: facing,
          deltaRad: 0,
          reticleOverTarget: true,
          exactReticleHitboxIntersection: true,
          exactReticlePoint: exactPoint,
          alignmentSource: 'screen-reticle-box3',
        };
      }

      // combat-core's legacy overlap check is deliberately generous: it uses
      // a horizontal angular extent. If that approximation says "on target"
      // while the real 3D center ray misses the Box3, keep rotating by the
      // already-computed screen-side correction instead of releasing assist.
      const correction = Number(base?.screenCorrectionRad);
      if (base?.reticleOverTarget && Number.isFinite(correction) && Math.abs(correction) > EPSILON) {
        return {
          ...base,
          aligned: false,
          desiredFacing: facing + correction,
          nextFacing: facing,
          deltaRad: correction,
          reticleOverTarget: false,
          exactReticleHitboxIntersection: false,
          alignmentSource: 'screen-reticle-box3',
        };
      }

      // A purely vertical miss cannot be corrected by the existing transient
      // yaw assist. Do not falsely rank it as a zero-error target; ordinary
      // manual reticle aim remains authoritative instead.
      if (base?.reticleOverTarget) {
        return {
          ...base,
          eligible: false,
          aligned: false,
          reticleOverTarget: false,
          exactReticleHitboxIntersection: false,
          alignmentSource: 'screen-reticle-box3',
        };
      }
      return { ...base, exactReticleHitboxIntersection: false };
    }

    exactReticleAttackAlignmentStep.__hobunjiExactReticleBoxAlignment = true;
    exactReticleAttackAlignmentStep.__hobunjiPreviousStep = previousStep;
    combat.attackAlignmentStep = exactReticleAttackAlignmentStep;
    exactReticleAlignmentInstalled = true;
    return true;
  }

  function installRangedInitBridge() {
    const ranged = window.RangedWeapons;
    const previousInit = ranged?.init;
    if (!ranged || typeof previousInit !== 'function') return false;
    if (previousInit.__hobunjiCombatCameraAlignmentBridge) {
      rangedInitWrapped = true;
      return true;
    }

    function cameraAlignedRangedInit(injectedDeps = {}) {
      const rawInteractionRay = injectedDeps?.getPlayerInteractionRay;
      const rawAimRay = injectedDeps?.getPlayerAimRay;
      const bridgedDeps = {
        ...injectedDeps,
        // ranged-camera-focus historically calls this compatibility slot
        // "muzzle parallel". For camera-authoritative aiming it must now carry
        // the TRUE centered camera ray, including its camera origin. Focus uses
        // that for compatibility/surface fallbacks, while the explicit shared
        // perspective dependency remains the primary finite aim endpoint.
        getMuzzleParallelInteractionRay: () => centeredCameraRay(rawInteractionRay, rawAimRay),
      };
      cameraRayDepsProvided = true;
      perspectiveTargetDepsProvided = typeof injectedDeps?.getPlayerPerspectiveTarget === 'function';
      return previousInit.call(this, bridgedDeps);
    }

    cameraAlignedRangedInit.__hobunjiCombatCameraAlignmentBridge = true;
    cameraAlignedRangedInit.__hobunjiPreviousInit = previousInit;
    ranged.init = cameraAlignedRangedInit;
    rangedInitWrapped = true;
    return true;
  }

  function installCameraAuthoredLunge(liveDeps, rawInteractionRay, rawAimRay) {
    const rawLunge = liveDeps?.beginCombatLunge;
    if (typeof rawLunge !== 'function') return false;
    if (rawLunge.__hobunjiCameraAuthoredLunge) {
      lungeAuthorityInstalled = true;
      return true;
    }

    function cameraAuthoredLunge(distancePx, durationS, hopUnits = 0, hitTest = null) {
      const player = liveDeps?.player;
      const wasLunging = !!player?.lunging;
      const exactReticleTarget = player
        ? nearestReticleHostileTarget(liveDeps, rawInteractionRay, rawAimRay)
        : null; // Exact hostile Box3 point wins whenever the center reticle ray actually intersects one.
      const fallbackPoint = exactReticleTarget ? null : perspectivePoint(liveDeps); // No-target attacks still freeze the same stable horizon point the old melee path used.
      const pendingReticleTarget = exactReticleTarget || (fallbackPoint ? {
        point: { ...fallbackPoint },
        rayDistance: 0,
        source: 'shared-perspective-point',
        targetId: null,
      } : null); // Every lunge-backed attack owns one frozen endpoint, so overlapping attacks can never lend their aim to each other.
      const committedAt = Date.now(); // Shared timestamp keeps the strike target lifetime deterministic for this attack attempt.
      committedMeleeReticleTarget = pendingReticleTarget ? {
        ...pendingReticleTarget,
        committedAt,
        expiresAt: committedAt + Math.max(650, Math.max(0, Number(durationS) || 0) * 1000 + MELEE_RETICLE_COMMIT_PAD_MS),
      } : null; // Always overwrite/clear the prior attack endpoint so denied lunges can never reuse stale aim.
      const stagedCommit = {
        target: cloneReticleTarget(committedMeleeReticleTarget),
        committedAt,
      }; // Handed to the staged strike created immediately after this lunge request, whether native movement starts or is denied.
      pendingStagedMeleeCommit = stagedCommit;
      queuePendingCommitExpiry(stagedCommit);
      const result = rawLunge.apply(this, arguments);
      if (!wasLunging) activePlayerAerial = null; // A denied lunge cannot borrow a previous attack's wall-impact record.
      if (!player || wasLunging || !player.lunging) return result;

      try {
        activeLungeReticleTarget = committedMeleeReticleTarget
          ? { ...committedMeleeReticleTarget, point: { ...committedMeleeReticleTarget.point } }
          : null; // Movement owns its own frozen copy; later attacks may refresh strike aim without bending this lunge.
        const committedTarget = activeLungeTarget();
        const point = committedTarget?.point || perspectivePoint(liveDeps); // Exact reticle/Box3 point wins; the stable horizon remains the no-target fallback.
        const tile = Number(liveDeps?.TILE) || 64; // Converts the player's logical pixel coordinates into the point's world units.
        const baseY = Number(liveDeps?.getActorWorldY?.(player)); // Used only as a fallback before the player's combat portrait Box3 exists.
        const combatCenter = window.RangedWeapons?.actorHitbox?.(player)?.center; // Matches combat-core's melee collider origin when the live hitbox is available.
        const origin = [combatCenter?.x, combatCenter?.y, combatCenter?.z].every(Number.isFinite)
          ? { x: combatCenter.x, y: combatCenter.y, z: combatCenter.z }
          : {
              x: (Number(player.x) || 0) / tile,
              y: (Number.isFinite(baseY) ? baseY : 0) + 0.55,
              z: (Number(player.y) || 0) / tile,
            }; // The reticle vector must be computed from the same body origin the melee collider uses, never from the head.
        const ray = point ? null : centeredCameraRay(rawInteractionRay, rawAimRay); // Compatibility fallback for older callers without the point dependency.
        const dx = point ? point.x - origin.x : Number(ray?.direction?.x);
        const dy = point ? point.y - origin.y : Number(ray?.direction?.y);
        const dz = point ? point.z - origin.z : Number(ray?.direction?.z);
        if (![dx, dy, dz].every(Number.isFinite)) return result;
        const vectorLength = Math.hypot(dx, dy, dz); // Normalizes the complete 3D origin-to-point ray before splitting travel/pitch.
        if (!(vectorLength > EPSILON)) return result;
        const nx = dx / vectorLength; // Normalized X used for ground travel and debug.
        const ny = dy / vectorLength; // Normalized Y used by vertical lunge profile logic.
        const nz = dz / vectorLength; // Normalized Z used for ground travel and debug.
        const horizontal = Math.hypot(nx, nz);
        if (!(horizontal > EPSILON)) return result;

        // Lunges are movement, so their ground-plane travel uses the point's
        // player-relative bearing. Pitch comes from that same origin-to-point
        // vector so upward/downward attacks keep their verticality.
        const dirX = nx / horizontal;
        const dirY = nz / horizontal;
        const pitch = Math.asin(Math.max(-1, Math.min(1, ny)));
        const yaw = Math.atan2(dirY, dirX); // Same ground-plane heading the triggered attack volume uses.
        const ungroundedByAim = pitch >= 0; // Forward/upward attacks use the committed 3D reticle ray itself; only below-forward aim keeps the old grounded/ballistic model.
        const effectivePitchDistanceResistance = ungroundedByAim
          ? 1
          : (hitTest?.pitchDistanceResistance || 0);
        const effectiveDirectFlightStrength = ungroundedByAim
          ? 1
          : (hitTest?.directFlightStrength || 0); // Direct=1 completely bypasses the old diminished-vertical/hop blend for ordinary forward/upward player attacks.
        const mobility = window.ResourceSystem?.movementMultiplier?.(player, 'lunge') ?? 1; // The reticle reconstruction replaces native travel, so reapply the shared mobility scalar once to the original budget.
        const effectiveDistancePx = distancePx * mobility; // Both horizontal and vertical projection must retain Weightless/Leadbound and timed mobility effects.
        const profile = window.Combat?.meleeLungeProfile?.(
          effectiveDistancePx,
          pitch,
          hopUnits,
          player.lungeHeightUnits,
          effectivePitchDistanceResistance,
          effectiveDirectFlightStrength,
          ungroundedByAim,
        ) || { distancePx: effectiveDistancePx, hopUnits, pitch, verticalTravelUnits: 0, directFlightStrength: 0 };

        player.lungeDirX = dirX;
        player.lungeDirY = dirY;
        player.lungeDistancePx = Math.max(0, Number(profile.distancePx) || 0);
        player.lungeHopUnits = Math.max(0, Number(profile.hopUnits) || 0);
        player.lungeAimPitch = Number.isFinite(Number(profile.pitch)) ? Number(profile.pitch) : pitch;
        player.lungeDirectFlightStrength = Math.max(0, Math.min(1, Number(profile.directFlightStrength) || 0));
        player.lungeVerticalTravelUnits = Number(profile.verticalTravelUnits) || 0;
        player.lungeFlightStartWorldY = Number(liveDeps?.getActorWorldY?.(player)) || player.lungeFlightStartWorldY || 0;
        player.lungeFlightWorldY = player.lungeDirectFlightStrength > 0 ? player.lungeFlightStartWorldY : null;
        player.lungeFallSpeedUnits = 0;
        if (player.lungeHitTest && Number.isFinite(Number(hitTest?.rangePx))) {
          player.lungeHitTest = {
            ...player.lungeHitTest,
            rangePx: Math.max(0, Number(hitTest.rangePx) || 0) * LUNGE_CANCEL_RANGE_MULTIPLIER,
          };
        }
        lungeSweepAnchor = { x: Number(player.x) || 0, y: Number(player.y) || 0 };
        lungeSweepOwner = { player, serial: player._lungeSerial, area: liveDeps?.getCurrentArea?.() };
        if ((pitch > 0.03 || player.lungeHopUnits > 0.01) && player.lungeDistancePx > 0) {
          activePlayerAerial = {
            player, x: Number(player.x) || 0, y: Number(player.y) || 0,
            plannedPx: player.lungeDistancePx, blockedFrames: 0,
          }; // Pitch alone makes a forward/upward lunge airborne; a flat ground dash must never take self-impact.
        }
        lungeAuthorityCount++;
        lastLunge = {
          direction: { x: nx, y: ny, z: nz },
          targetPoint: point ? { ...point } : null,
          targetSource: committedTarget?.source || (point ? 'shared-perspective-point' : 'camera-ray-fallback'),
          targetId: committedTarget?.targetId ?? null,
          pointErrorDeg: 0,
          pitchRad: player.lungeAimPitch,
          distancePx: player.lungeDistancePx,
          verticalTravelUnits: player.lungeVerticalTravelUnits,
          directFlightStrength: player.lungeDirectFlightStrength,
          gravityBypassedForForwardOrUpwardAim: ungroundedByAim, // Mobile diagnostics expose the new pitch-only grounding rule directly.
          effectivePitchDistanceResistance,
          effectiveDirectFlightStrength,
          inRangeAirAssist: !!profile.inRangeAirAssist,
          attackRangePx: Number(hitTest?.rangePx) || null,
          cancelRangePx: Number(player.lungeHitTest?.rangePx) || null,
        };
      } catch (error) {
        recordError('lunge-ray', error);
      }
      return result;
    }

    cameraAuthoredLunge.__hobunjiCameraAuthoredLunge = true;
    cameraAuthoredLunge.__hobunjiPreviousLunge = rawLunge;
    liveDeps.beginCombatLunge = cameraAuthoredLunge;
    lungeAuthorityInstalled = true;
    return true;
  }

  function boxSamplePoints(box, origin) {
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


  function lungeSweepCandidates(liveDeps, hitTest, start, current) {
    const tile = Number(liveDeps?.TILE) || 64; // Convert exact rendered Box3 bounds to logical pixels once for the entire movement segment.
    const range = Math.max(0, Number(hitTest?.rangePx) || 0); // Conservative square enclosing the cone's horizontal projection.
    const minX = Math.min(start.x, current.x) - range, maxX = Math.max(start.x, current.x) + range;
    const minY = Math.min(start.y, current.y) - range, maxY = Math.max(start.y, current.y) + range;
    const area = liveDeps?.getCurrentArea?.();
    const candidates = []; // Only actors intersecting the expanded sweep bounds can enter a sample's attack volume.
    for (const target of liveDeps?.hostileObjects || []) {
      if (!target || target.health <= 0 || target.areaId !== area || target._denHidden) continue;
      const box = window.RangedWeapons?.actorHitbox?.(target)?.box;
      const exact = finiteBox(box);
      const x0 = exact ? box.min.x * tile : Number(target.x) || 0;
      const x1 = exact ? box.max.x * tile : x0;
      const y0 = exact ? box.min.z * tile : Number(target.y) || 0;
      const y1 = exact ? box.max.z * tile : y0;
      if (x1 < minX || x0 > maxX || y1 < minY || y0 > maxY) continue;
      candidates.push({ box: exact ? box : null, x0, x1, y0, y1 });
    }
    return candidates;
  }

  function hostileInsideLungeAt(liveDeps, player, hitTest, sampleX, sampleY, candidates) {
    const range = Math.max(0, Number(hitTest?.rangePx) || 0);
    let collider = null; // Construct the re-rooted volume only for samples near an actual candidate.
    for (const candidate of candidates) {
      if (candidate.x1 < sampleX - range || candidate.x0 > sampleX + range ||
          candidate.y1 < sampleY - range || candidate.y0 > sampleY + range) continue;
      collider ||= lungeColliderAt(liveDeps, player, hitTest, sampleX, sampleY);
      if (!collider) return false;
      if (candidate.box) {
        if (colliderIntersectsBox(collider, candidate.box)) return true;
        continue;
      }
      const dx = candidate.x0 - sampleX, dz = candidate.y0 - sampleY;
      const distancePx = Math.hypot(dx, dz);
      const pointYaw = Math.atan2(dz, dx);
      const yawDelta = Math.abs(Math.atan2(Math.sin(pointYaw - collider.yaw), Math.cos(pointYaw - collider.yaw)));
      if (distancePx <= range && yawDelta <= collider.halfConeRad) return true;
    }
    return false;
  }

  function stopLungeAtCurrentPosition(liveDeps, player) {
    if ((Number(player.lungeDirectFlightStrength) || 0) > 0.01) {
      // A direct-flight lunge has already entered its attack volume. Freeze
      // the entire 3D line here until impact instead of letting the vertical
      // leg continue past the target while horizontal travel stops.
      player.lungeHitTest = null;
      player.lungeStartX = player.x;
      player.lungeStartY = player.y;
      player.lungeDistancePx = 0;
      player.lungeFlightStartWorldY = Number(player.lungeFlightWorldY) || Number(liveDeps?.getActorWorldY?.(player)) || 0;
      player.lungeVerticalTravelUnits = 0;
      player.lungeHopUnits = 0;
      player.lungeHopCurrent = 0;
      return;
    }
    if ((Number(player.lungeHopUnits) || 0) > 0.01) {
      // Match game.js's existing elevated-target behavior: horizontal travel
      // freezes here, while the authored vertical arc is allowed to finish.
      player.lungeHitTest = null;
      player.lungeStartX = player.x;
      player.lungeStartY = player.y;
      player.lungeDistancePx = 0;
      return;
    }
    player.lunging = false;
    player.lungeHopCurrent = 0;
    activeLungeReticleTarget = null; // Fully stopped ground lunges no longer own movement aim.
    const area = liveDeps?.getCurrentArea?.();
    window.AudioSystem?.playHeavyLandingSfx?.(
      area,
      window.AudioSystem?.footstepTileAt?.(area, player.x, player.y, window.GridTileAccessors?.getActiveGrid?.()),
    );
  }

  function resolveSweptLungeEntry(liveDeps) {
    const player = liveDeps?.player;
    const sameLunge = !!player && lungeSweepOwner?.player === player && lungeSweepOwner.serial === player._lungeSerial &&
      lungeSweepOwner.area === liveDeps?.getCurrentArea?.();
    const finishedThisFrame = sameLunge && !!lungeSweepAnchor && !player.lunging && player.lungeT === 0 && !!player.lungeHitTest &&
      !player.prone && !player.dodging && !(player.knockbackT > 0); // Native movement clears lunging before Combat.update on the last elapsed frame.
    if (!sameLunge || (!player.lunging && !finishedThisFrame)) {
      lungeSweepOwner = null;
      lungeSweepAnchor = null;
      activeLungeReticleTarget = null; // Release only movement's frozen endpoint, not the staged strike target.
      return false;
    }
    const clearCompletedSweep = () => { // A completed segment is consumed exactly once, even when there is no target.
      if (!finishedThisFrame) return;
      lungeSweepOwner = null;
      lungeSweepAnchor = null;
      activeLungeReticleTarget = null;
    };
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
      clearCompletedSweep();
      return false;
    }
    const candidates = lungeSweepCandidates(liveDeps, hitTest, start, current);
    if (!candidates.length) { lungeSweepAnchor = current; clearCompletedSweep(); return false; }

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
      if (!hostileInsideLungeAt(liveDeps, player, hitTest, sampleX, sampleY, candidates)) {
        previousAlpha = alpha;
        continue;
      }

      let low = step === 0 ? 0 : previousAlpha;
      let high = alpha;
      for (let i = 0; i < 8 && high - low > 1e-4; i++) {
        const mid = (low + high) * 0.5;
        const midX = start.x + segmentX * mid;
        const midY = start.y + segmentY * mid;
        if (hostileInsideLungeAt(liveDeps, player, hitTest, midX, midY, candidates)) high = mid;
        else low = mid;
      }
      player.x = start.x + segmentX * high;
      player.y = start.y + segmentY * high;
      if (finishedThisFrame) { player.lungeHitTest = null; player.lungeDistancePx = 0; } // Do not restart a completed flight or overwrite its landing state.
      else stopLungeAtCurrentPosition(liveDeps, player);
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
      clearCompletedSweep();
      return true;
    }

    lungeSweepAnchor = current;
    clearCompletedSweep();
    return false;
  }

  // Movement already swept solid tiles before Combat.update runs. Compare
  // actual committed displacement with the native eased travel curve for
  // two consecutive frames; only an airborne lunge stalled against terrain
  // incurs the remaining-travel collision cost. An attack-volume stop, denied
  // lunge, or normal elapsed completion never counts as a wall impact.
  function checkPlayerAerialWall(liveDeps, enteredTargetVolume) {
    const player = liveDeps?.player, state = activePlayerAerial;
    if (!state || !player || state.player !== player) return false;
    if (enteredTargetVolume || player.lungeDistancePx <= 0 || !player.lunging) {
      activePlayerAerial = null;
      return false;
    }
    const duration = Number(player.lungeDur);
    const remaining = Number(player.lungeT);
    if (!(duration > 0) || !Number.isFinite(remaining)) return false;
    const progress = Math.max(0, Math.min(1, 1 - remaining / duration));
    const expectedPx = state.plannedPx * (1 - Math.pow(1 - progress, 3));
    const traveledPx = Math.hypot((Number(player.x) || 0) - state.x, (Number(player.y) || 0) - state.y);
    const shortfall = expectedPx - traveledPx;
    const threshold = Math.max((Number(liveDeps.TILE) || 64) * 0.18, state.plannedPx * 0.07);
    state.blockedFrames = progress > 0.06 && shortfall > threshold ? state.blockedFrames + 1 : 0;
    if (state.blockedFrames < 2) return false; // Ignores single-frame camera/position corrections, without granting invulnerability at a wall.

    const measurement = { airborne: true, lungeMaxDistancePx: state.plannedPx, lungeTraveledPx: traveledPx };
    const impact = window.KnockbackCollisionImpact?.resolveAerialLunge?.(
      player, measurement, { kind: 'stone', label: 'Airborne player lunge into terrain' },
      Number(liveDeps.TILE) || 64, {
        dealHealthDamage(target, amount) {
          const before = Math.max(0, Number(target.health) || 0);
          if (typeof liveDeps.damagePlayer === 'function') liveDeps.damagePlayer(amount, target.x, target.y, 0,
            { tag: 'blunt', environmentalImpact: true });
          else window.ResourceSystem?.applyDamage?.(target, amount, { tag: 'blunt', source: 'aerial wall impact' });
          const after = Math.max(0, Number(target.health) || 0);
          return { applied: Math.min(before, Math.max(0, before - after) || amount),
            lethal: before > 0 && (amount >= before || after <= 0) };
        },
      },
    );
    activePlayerAerial = null;
    if (!impact) return false;
    player.lunging = false; // Stop this committed flight; never repeatedly strike the same wall.
    player.lungeHopCurrent = 0;
    player.lungeVerticalTravelUnits = 0;
    player.lungeFlightWorldY = null;
    activeLungeReticleTarget = null;
    lungeSweepAnchor = null;
    playerAerialWallImpacts++;
    lastPlayerAerialImpact = { at: Date.now(), progress, intendedPx: state.plannedPx,
      traveledPx, shortfall, deficitTiles: impact.deficitTiles };
    return true;
  }

  function installCombatUpdateSweep(liveDeps) {
    const combat = window.Combat;
    const previousUpdate = combat?.update;
    if (!combat || typeof previousUpdate !== 'function') return false;
    if (previousUpdate.__hobunjiSweptLungeEntry) {
      combatUpdateSweepInstalled = true;
      return true;
    }

    function cameraAlignedCombatUpdate() {
      try {
        // Main-loop ordering is updateMovement -> world/hostiles -> Combat.update.
        // Clamp a lunge that crossed into its real attack volume before staged
        // strike callbacks run, so the impact resolves from the stop point.
        const enteredTargetVolume = resolveSweptLungeEntry(liveDeps);
        checkPlayerAerialWall(liveDeps, enteredTargetVolume);
      } catch (error) {
        recordError('lunge-sweep', error);
      }
      return previousUpdate.apply(this, arguments);
    }

    cameraAlignedCombatUpdate.__hobunjiSweptLungeEntry = true;
    cameraAlignedCombatUpdate.__hobunjiPreviousUpdate = previousUpdate;
    combat.update = cameraAlignedCombatUpdate;
    combatUpdateSweepInstalled = true;
    return true;
  }

  // ranged-camera-focus decorates melee direction/pitch after the underlying
  // Combat.init returns. The game already supplies the perspective-point
  // callbacks used by head/body/reticle facing, so restore those callbacks.
  // Separately wrap beginCombatLunge so its horizontal and vertical components
  // converge on the same point instead of a focused actor or parallel ray.
  function installCombatInitBridge() {
    const combat = window.Combat;
    const previousInit = combat?.init;
    if (!combat || typeof previousInit !== 'function') return false;
    if (previousInit.__hobunjiCombatCameraAlignmentBridge) {
      combatInitWrapped = true;
      return true;
    }

    function cameraAlignedCombatInit(injectedDeps, ...rest) {
      const nativeDirection = injectedDeps?.getPlayerMeleeAimDirection;
      const nativePitch = injectedDeps?.getPlayerMeleeAimPitch;
      const rawInteractionRay = injectedDeps?.getPlayerInteractionRay;
      const rawAimRay = injectedDeps?.getPlayerAimRay;
      const result = previousInit.call(this, injectedDeps, ...rest);
      const liveDeps = window.Combat?.deps || injectedDeps;
      if (liveDeps && typeof nativeDirection === 'function') {
        liveDeps.getPlayerMeleeAimDirection = nativeDirection;
        nativeMeleeDirectionRestored = true;
      }
      if (liveDeps && typeof nativePitch === 'function') {
        liveDeps.getPlayerMeleeAimPitch = nativePitch;
        nativeMeleePitchRestored = true;
      }
      installCameraAuthoredLunge(liveDeps, rawInteractionRay, rawAimRay);
      installStagedActionCommit();
      installExactReticleAlignment(liveDeps, rawInteractionRay, rawAimRay);
      installCombatUpdateSweep(liveDeps);
      return result;
    }

    cameraAlignedCombatInit.__hobunjiCombatCameraAlignmentBridge = true;
    cameraAlignedCombatInit.__hobunjiPreviousInit = previousInit;
    combat.init = cameraAlignedCombatInit;
    combatInitWrapped = true;
    return true;
  }

  function install() {
    const rangedOk = installRangedInitBridge();
    const combatOk = installCombatInitBridge();
    if (rangedOk && combatOk) {
      window.__farmLog?.('[combat-camera-alignment] shared camera authority installed for ranged reticle targeting and frozen exact-reticle melee lunges/strikes.', 'combat');
    }
    return rangedOk && combatOk;
  }

  window.HobunjiCombatCameraAlignment = {
    version: VERSION,
    install,
    committedMeleeTarget: committedMeleeTargetSnapshot,
    activeLungeTarget: activeLungeTargetSnapshot,
    meleeHitTarget: meleeHitTargetSnapshot,
    debugSnapshot: () => ({
      version: VERSION,
      rangedInitWrapped,
      combatInitWrapped,
      cameraRayDepsProvided,
      perspectiveTargetDepsProvided,
      nativeMeleeDirectionRestored,
      nativeMeleePitchRestored,
      lungeAuthorityInstalled,
      stagedActionCommitInstalled,
      exactReticleAlignmentInstalled,
      combatUpdateSweepInstalled,
      lungeAuthorityCount,
      reticleBoxHitCount,
      lungeEarlyStopCount,
      playerAerialWallImpacts,
      lastPlayerAerialImpact: lastPlayerAerialImpact ? { ...lastPlayerAerialImpact } : null,
      playerAerialWallActive: !!activePlayerAerial,
      lastCameraRay: lastCameraRay ? {
        origin: { ...lastCameraRay.origin },
        direction: { ...lastCameraRay.direction },
      } : null,
      lastLunge: lastLunge ? {
        ...lastLunge,
        direction: { ...lastLunge.direction },
        targetPoint: lastLunge.targetPoint ? { ...lastLunge.targetPoint } : null,
      } : null,
      lastLungeSweep: lastLungeSweep ? {
        ...lastLungeSweep,
        from: { ...lastLungeSweep.from },
        attempted: { ...lastLungeSweep.attempted },
        stopped: { ...lastLungeSweep.stopped },
      } : null,
      lastError: lastError ? { ...lastError } : null,
      committedMeleeReticleTarget: committedMeleeTargetSnapshot(),
      activeLungeReticleTarget: activeLungeTargetSnapshot(),
      stagedStrikeContextActive,
      activeStrikeReticleTarget: stagedStrikeContextActive ? cloneReticleTarget(activeStrikeReticleTarget) : null,
      movementAuthority: 'native-player-to-perspective-point-walk+frozen-reticle-lunge',
      rangedAuthority: 'held-launch-origin-to-reticle-target',
      updateMode: 'initialization-only-no-frame-hook',
      lungeSweepMode: 'piggyback-existing-combat-update-no-independent-loop',
    }),
  };
  window.__combatCameraAlignmentDebug = window.HobunjiCombatCameraAlignment;

  install();
})();