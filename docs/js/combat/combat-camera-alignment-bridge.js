// Initialization-only bridge that makes the actual camera/reticle ray the
// authority for the one finite perspective point beneath the reticle. Walking
// stays in game.js's native point-relative path; this module freezes each attack's
// exact reticle endpoint (hostile Box3 when hit, perspective fallback otherwise), preserves the unmodified camera ray, and
// piggybacks Combat.update for lunge-entry correction without adding a second
// animation loop.
(() => {
  'use strict';

  const VERSION = 10;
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
  let lastLungeSweepWork = null; // Mobile-readable work counts for the most recent nonzero movement sweep.
  let lungeSweepAnchor = null; // Previous post-movement player position used only while a combat lunge is active.
  const KNOCKBACK_DURATION_S = 0.18; // Matches game.js KNOCKBACK_DUR_S; translates unused pixels into the ordinary shove's velocity.
  let activeLungeMomentum = null; // Only equipped, accepted movement lunges own a transferable travel budget.
  let activeStrikeMomentum = null; // Scoped to the staged strike that owns that exact movement.
  let lastLungeMomentum = null; // Mobile diagnostics record the actual transfer without retaining an actor.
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
    // The ray starts at the camera, behind the player. An enemy standing between the two is under the reticle
    // but not in front of the player: aiming at its box would launch the lunge backwards.
    const player = liveDeps?.player;
    const tile = Number(liveDeps?.TILE) || 64;
    const playerDepth = (Number(player?.x) / tile - ray.origin.x) * ray.direction.x
      + (Number(player?.y) / tile - ray.origin.z) * ray.direction.z; // Ground-plane comparison: a pitched ray must not discard a target above or below.
    const groundSq = ray.direction.x ** 2 + ray.direction.z ** 2;
    let best = null;
    for (const target of liveDeps?.hostileObjects || []) {
      if (!target || target.health <= 0 || target.areaId !== currentArea || target._denHidden) continue;
      const box = window.RangedWeapons?.actorHitbox?.(target)?.box;
      const interval = rayBoxInterval(ray, box);
      if (!interval || (best && interval.enter >= best.rayDistance)) continue;
      if (groundSq > EPSILON && interval.enter * groundSq <= playerDepth) continue; // NaN (no player position) keeps the target.
      best = {
        point: pointOnRay(ray, interval.enter),
        rayDistance: interval.enter,
        source: 'screen-reticle-box3',
        targetId: target.id ?? target.creatureKey ?? target.def?.label ?? null,
        actor: target, // Private identity, stripped from the published snapshot.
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
    return cloneReticleTarget(target);
  }

  function activeLungeTarget() {
    return activeLungeReticleTarget; // Movement lifetime, not wall-clock time, owns this snapshot; pausing mid-lunge must never make its aim silently expire.
  }

  function activeLungeTargetSnapshot() {
    const target = activeLungeTarget(); // Keeps movement diagnostics separate from the newest attack's strike endpoint.
    return cloneReticleTarget(target);
  }

  function cloneReticleTarget(target) {
    return target ? { ...target, point: { ...target.point }, ...(target.forwardDirection ? { forwardDirection: { ...target.forwardDirection } } : {}) } : null;
  }

  // A committed strike may converge on its fixed point while approaching it.
  // Once past that point the cone must never turn back into travelled space.
  // Both the movement sweep and physical strike use this same allocation-free solve.
  function resolveCommittedDirection(target, origin, out) {
    if (!target?.point || !origin || !out) return false;
    let dx = target.point.x - origin.x, dy = target.point.y - origin.y, dz = target.point.z - origin.z;
    const forward = target.forwardDirection; // Unit vector captured at lunge commitment.
    if (forward && dx * forward.x + dy * forward.y + dz * forward.z <= EPSILON) {
      dx = forward.x; dy = forward.y; dz = forward.z;
    }
    const length = Math.hypot(dx, dy, dz);
    if (!(length > EPSILON)) return false;
    out.x = dx / length; out.y = dy / length; out.z = dz / length;
    return true;
  }

  function activeLungeDirection(player) {
    const target = activeLungeTarget();
    if (!target?.forwardDirection) return null;
    const center = window.RangedWeapons?.actorHitbox?.(player)?.center;
    if (!Number.isFinite(center?.y)) return null; // Preserve existing compatibility fallback for missing rigs.
    const tile = Number(window.Combat?.deps?.TILE) || 64;
    const origin = { x: player.x / tile, y: center.y, z: player.y / tile }; // Logical movement position may be newer than the portrait.
    const direction = {};
    return resolveCommittedDirection(target, origin, direction) ? direction : null;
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

  function lungeEffect(key) {
    const value = Number(window.TrinketSystem?.combatMultiplier?.(key)); // Reject corrupt/nonfinite gear values rather than emitting an infinite shove.
    return Number.isFinite(value) ? Math.max(0, value - 1) : 0;
  }

  function noteHostileLungeStop(player, target) {
    const record = activeLungeMomentum; // Native pre-move and swept entry share one immutable attack budget.
    if (!record || record.player !== player || record.closed || record.target || !target || !(target.health > 0)
      || target.areaId !== record.area || window.Combat?.deps?.getCurrentArea?.() !== record.area) return;
    const traveledPx = Math.hypot(player.x - record.x, player.y - record.y); // Actual stop position, before any lunge fields are zeroed.
    record.remainingPx = Math.max(0, record.plannedPx - traveledPx);
    record.target = target;
  }

  function takeLungeMomentumKnockback(target) {
    const record = activeStrikeMomentum; // A denied, unrelated or later attack cannot borrow a previous lunge.
    if (!record || record.closed || record.target !== target || record.consumed || !(record.remainingPx > 0) || !(target.health > 0)
      || target.areaId !== record.area || target.isCompanion || window.Combat?.deps?.getCurrentArea?.() !== record.area
      || !(record.player.health > 0) || window.PlayerDowned?.isDowned?.()) return 0;
    record.consumed = true; // One transfer to the actual stopping enemy, not every bystander in a wide cone.
    const bonusPxS = record.remainingPx * record.efficacy / KNOCKBACK_DURATION_S;
    lastLungeMomentum = { at: Date.now(), target: String(target.id || target.creatureKey || 'enemy'),
      unusedPx: record.remainingPx, efficacy: record.efficacy, bonusPxS };
    return bonusPxS;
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
      // A hostile/NPC stage started synchronously by another wrapper cannot steal a player's pending lunge.
      const actor = options.attackContext?.attacker || options.data?.attacker; // Explicit staged attack ownership where available.
      if (options.data?.isBandit || (actor && actor !== window.Combat?.deps?.player)) return previousBegin.apply(this, arguments);
      // An `approach` attack (attack-commit.js) requests its lunge after its windup, not before this call,
      // so its commit is claimed there; every other attack claims the lunge requested just before it.
      let commit = pendingStagedMeleeCommit, strikeTarget = null;
      pendingStagedMeleeCommit = null; // Exactly one staged action can claim the immediately preceding player lunge request.
      if (options.approach) commit = null;
      else if (!commit) return previousBegin.apply(this, arguments);
      const claim = next => {
        commit = next;
        strikeTarget = cloneReticleTarget(next?.target); // Captured now, never re-read from a moving enemy or a later attack.
      };
      claim(commit);

      const rawStrike = options.onStrike;
      const rawCancel = options.onCancel;
      const closeMomentum = () => {
        if (!commit?.momentum) return;
        commit.momentum.closed = true; // A canceled or completed strike cannot later record or spend movement from its old lunge.
        if (activeLungeMomentum === commit.momentum) activeLungeMomentum = null;
      };
      const wrappedOptions = {
        ...options,
        onCancel: function reticleCommittedCancel(...args) {
          closeMomentum();
          return rawCancel?.apply(this, args);
        },
        onStrike: typeof rawStrike === 'function' ? function reticleCommittedStrike(...args) {
          if (!commit) return rawStrike.apply(this, args);
          const previousContext = stagedStrikeContextActive;
          const previousTarget = activeStrikeReticleTarget;
          const previousMomentum = activeStrikeMomentum; // Nested strike callbacks must restore the outer attack's ownership.
          activeStrikeMomentum = commit.momentum || null;
          stagedStrikeContextActive = true;
          activeStrikeReticleTarget = cloneReticleTarget(strikeTarget);
          try {
            window.ResourceSystem?.noteStrikeTarget?.(commit.targetActor); // Exact committed reticle target, even when it has since moved away.
            return rawStrike.apply(this, args);
          } finally {
            activeStrikeReticleTarget = previousTarget;
            activeStrikeMomentum = previousMomentum;
            closeMomentum();
            stagedStrikeContextActive = previousContext;
          }
        } : rawStrike,
      };
      if (options.approach) {
        wrappedOptions.approach = {
          ...options.approach,
          ready(action) {
            const ready = options.approach.ready(action);
            if (pendingStagedMeleeCommit) {
              claim(pendingStagedMeleeCommit);
              pendingStagedMeleeCommit = null;
            }
            return ready;
          },
        };
      }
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

  // Predict once per commitment. Each previous victim can fund only its own receipt.
  function predictPursuit(contacts, liveDeps, player, direction, origin, durationS, hitTest, exactActor, exactPoint, rawEarnedPx, directFlight) {
    const area = liveDeps.getCurrentArea?.();
    const roster = liveDeps.hostileObjects;
    const tile = Number(liveDeps.TILE) || 64;
    const reach = Math.max(0, Number(hitTest.rangePx) || 0) * LUNGE_CANCEL_RANGE_MULTIPLIER;
    const sharedPx = Math.max(0, Number(hitTest.comboPursuitBasePx) || 0); // Shared one-use opener allowance.
    const {x:dirX,y:dirY,z:dirZ} = direction;
    let best = null;
    for (const [target, receiptPx] of contacts) {
      if (!target || !(target.health > 0) || target.areaId !== area || target._downed || target._deathTransitionStarted || target._denHidden || target._inCutscene
        || (typeof roster?.has === 'function' ? !roster.has(target) : typeof roster?.includes === 'function' && !roster.includes(target))
        || window.BattleTactics?.hookOwnsMovement?.(target)) continue;
      if (exactActor && hitTest.halfConeRad < Math.PI && target !== exactActor) continue;
      const prone = target.prone && target.proneThrowT > 0;
      const remaining = Math.max(0, Number(prone ? target.proneThrowT : target.knockbackT) || 0);
      const dt = Math.min(remaining, Math.max(0, Number(durationS) || 0));
      const offsetX = (Number(prone ? target.proneThrowVX : target.knockbackVX) || 0) * dt;
      const offsetZ = (Number(prone ? target.proneThrowVY : target.knockbackVY) || 0) * dt;
      let x = target.x-player.x+offsetX, z = target.y-player.y+offsetZ, y = 0;
      if (target === exactActor && exactPoint && [exactPoint.x,exactPoint.y,exactPoint.z].every(Number.isFinite)) {
        x=(exactPoint.x-origin.x)*tile+offsetX; z=(exactPoint.z-origin.z)*tile+offsetZ;
        if(directFlight)y=(exactPoint.y-origin.y)*tile;
      } else if (directFlight) {
        const hitbox = window.RangedWeapons?.actorHitbox?.(target);
        const box = hitbox?.box;
        const center = hitbox?.center || (finiteBox(box) ? {x:(box.min.x+box.max.x)/2,y:(box.min.y+box.max.y)/2,z:(box.min.z+box.max.z)/2} : null);
        if (!center || ![center.x,center.y,center.z].every(Number.isFinite)) continue;
        x = (center.x-origin.x)*tile+offsetX; y = (center.y-origin.y)*tile; z = (center.z-origin.z)*tile+offsetZ;
      }
      if (![x,y,z].every(Number.isFinite)) continue;
      const along = x*dirX+y*dirY+z*dirZ;
      const lateralSq = Math.max(0,x*x+y*y+z*z-along*along);
      if (lateralSq > reach*reach || along < -reach || (along < 0 && x*x+y*y+z*z > reach*reach)) continue;
      const capPx = Math.max(0,along-Math.sqrt(Math.max(0,reach*reach-lateralSq)));
      const earnedPx = Math.min(rawEarnedPx,sharedPx+Math.max(0,Number(receiptPx)||0));
      if (!best || (target===exactActor && best.target!==exactActor) || (best.target!==exactActor && capPx<best.capPx)) best={capPx,earnedPx,target,offsetX,offsetZ};
    }
    return best;
  }

  function installCameraAuthoredLunge(liveDeps, rawInteractionRay, rawAimRay) {
    const rawLunge = liveDeps?.beginCombatLunge;
    if (typeof rawLunge !== 'function') return false;
    if (rawLunge.__hobunjiCameraAuthoredLunge) {
      lungeAuthorityInstalled = true;
      return true;
    }

    function cameraAuthoredLunge(distancePx, durationS, hopUnits = 0, hitTest = null, horizontalOnly = false) {
      const player = liveDeps?.player;
      const wasLunging = !!player?.lunging;
      const wasAirborne = (!!player?.lungeLandingPending && Number.isFinite(player.lungeFlightWorldY)) || player?._freeJump?.phase === 'air'; // Preserve true 3D pursuit when chaining in the air.
      const cookie = hitTest?.halfConeRad >= Math.PI; // Full-circle geometry has independent vertical travel.
      const inheritedFlightY = cookie && player?.lungeLandingPending && Number.isFinite(player.lungeFlightWorldY) ? player.lungeFlightWorldY : null;
      const exactMatch = player ? nearestReticleHostileTarget(liveDeps, rawInteractionRay, rawAimRay) : null;
      const {actor: exactActor, ...exactSnapshot} = exactMatch || {}; // Do not expose actor references through aim diagnostics.
      const exactReticleTarget = exactMatch ? exactSnapshot : null; // Exact hostile Box3 point wins whenever the center reticle ray actually intersects one.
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
        targetActor: exactActor || null, // Private committed target identity for the miss/evade receipt.
        committedAt,
      }; // Handed to the staged strike created immediately after this lunge request, whether native movement starts or is denied.
      pendingStagedMeleeCommit = stagedCommit;
      queuePendingCommitExpiry(stagedCommit);
      const {comboPursuitContacts: pursuitContacts, ...nativeHitTest} = hitTest || {}; // Receipts are commit-only, not persistent movement state.
      const result = rawLunge.call(this, distancePx, durationS, hopUnits, hitTest ? nativeHitTest : null, horizontalOnly, {actor:exactActor,point:exactReticleTarget?.point,pursuitContacts});
      if (!wasLunging) {
        activePlayerAerial = null; // A denied lunge cannot borrow a previous attack's wall-impact record.
        activeLungeMomentum = null;
      }
      if (!player || wasLunging || !player.lunging) return result;
      window.GameplayHitchRecorder?.notePlayerLunge?.(player); // Accepted native movement only; physical edge is journaled by the input owner.
      const efficacy = lungeEffect('lungeMomentumKnockback'); // Snapshot once per accepted lunge, never per movement frame.
      if (efficacy > 0) {
        activeLungeMomentum = stagedCommit.momentum = {
          player, area: liveDeps.getCurrentArea?.(), x: player.x, y: player.y,
          plannedPx: Math.max(0, Number(player.lungeDistancePx) || 0), efficacy,
          target: null, remainingPx: 0, consumed: false, closed: false,
        };
      }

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
        const descentReceipt = window.BattleTactics?.activeLungeReceipt?.(player); // Native lunge owns the real physical takeoff, regardless of attack cone.
        const vault = !!descentReceipt || (cookie && window.BattleTactics?.hasTransferredVault?.(player));
        const flightStart = vault ? player.lungeFlightStartWorldY : inheritedFlightY;
        if (cookie || descentReceipt) {
          origin.x = player.x / tile; origin.z = player.y / tile;
          if (Number.isFinite(flightStart) && Number.isFinite(baseY)) origin.y += flightStart - baseY;
        }
        const ray = point ? null : centeredCameraRay(rawInteractionRay, rawAimRay); // Compatibility fallback for older callers without the point dependency.
        const dx = point ? point.x - origin.x : Number(ray?.direction?.x);
        const dy = horizontalOnly || hitTest?.horizontalOnly ? 0 : (point ? point.y - origin.y : Number(ray?.direction?.y)); // Explicitly flat techniques such as Hook retain their native rule.
        const dz = point ? point.z - origin.z : Number(ray?.direction?.z);
        if (![dx, dy, dz].every(Number.isFinite)) return result;
        const vectorLength = Math.hypot(dx, dy, dz); // Normalizes the complete 3D origin-to-point ray before splitting travel/pitch.
        if (!(vectorLength > EPSILON)) return result;
        const nx = dx / vectorLength; // Normalized X used for ground travel and debug.
        const ny = dy / vectorLength; // Normalized Y used by vertical lunge profile logic.
        const nz = dz / vectorLength; // Normalized Z used for ground travel and debug.
        if (activeLungeReticleTarget) {
          const forwardDirection = { x: nx, y: ny, z: nz }; // Frozen initial 3D bearing, independent of later camera and target movement.
          activeLungeReticleTarget.forwardDirection = forwardDirection;
          committedMeleeReticleTarget.forwardDirection = { ...forwardDirection };
          stagedCommit.target = cloneReticleTarget(committedMeleeReticleTarget);
        }
        const horizontal = Math.hypot(nx, nz);
        if (!(horizontal > EPSILON) && !cookie) return result;

        // Lunges are movement, so their ground-plane travel uses the point's
        // player-relative bearing. Pitch comes from that same origin-to-point
        // vector so upward/downward attacks keep their verticality.
        const dirX = horizontal > EPSILON ? nx / horizontal : Math.cos(player.angle || 0);
        const dirY = horizontal > EPSILON ? nz / horizontal : Math.sin(player.angle || 0);
        const pitch = Math.asin(Math.max(-1, Math.min(1, ny)));
        const yaw = Math.atan2(dirY, dirX); // Same ground-plane heading the triggered attack volume uses.
        const ungroundedByAim = pitch >= 0; // Forward/upward attacks use the committed 3D reticle ray itself; only below-forward aim keeps the old grounded/ballistic model.
        const effectivePitchDistanceResistance = ungroundedByAim
          ? 1
          : (hitTest?.pitchDistanceResistance || 0);
        const effectiveDirectFlightStrength = ungroundedByAim || vault || (cookie && Number.isFinite(inheritedFlightY))
          ? 1
          : (hitTest?.directFlightStrength || 0); // Direct=1 completely bypasses the old diminished-vertical/hop blend for ordinary forward/upward player attacks.
        const mobility = window.ResourceSystem?.movementMultiplier?.(player, 'lunge') ?? 1; // Apply the shared scalar exactly once, to authored travel only.
        const rawEarnedPx = hitTest?.comboPursuit === true ? Math.min(Math.max(0, Number(hitTest.comboPursuitPx) || 0), Math.max(0, Number(distancePx) || 0)) : 0;
        const distanceCapPx = Number.isFinite(player._combatLungeDistanceCapPx) ? player._combatLungeDistanceCapPx : Infinity; // Native commit captured combat state before any camera projection.
        const authoredScaledPx = Math.min(distanceCapPx, Math.max(0, distancePx - rawEarnedPx) * mobility); // Positive mobility bonuses cannot bypass the out-of-combat ceiling.
        const directPrediction = pitch > 0 || (wasAirborne && pitch >= 0); // True direct flight uses all three axes; ground travel uses XZ.
        const predict = !Number.isFinite(distanceCapPx) && rawEarnedPx > 0 && !window.BattleTactics?.hasTransferredVault?.(player) && typeof pursuitContacts?.entries === 'function' && (!wasAirborne || directPrediction);
        const predictionDirection = directPrediction ? {x:nx,y:ny,z:nz} : {x:dirX,y:0,z:dirY};
        const prediction = predict ? predictPursuit(pursuitContacts, liveDeps, player, predictionDirection, origin, durationS, hitTest, exactActor, exactReticleTarget?.point, rawEarnedPx, directPrediction) : null;
        const predictiveCapPx = prediction ? prediction.capPx * (directPrediction ? horizontal : 1) : null;
        const earnedPx = Number.isFinite(distanceCapPx) ? 0 : (predict ? (prediction?.earnedPx ?? 0) : rawEarnedPx); // Pursuit displacement cannot extend an out-of-combat lunge.
        const effectiveDistancePx = authoredScaledPx + earnedPx; // Earned world pixels are additive after all attacker mobility multipliers.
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
        const projectedPx = Math.max(0, Number(profile.distancePx) || 0); // Ordinary authored travel retains its existing pitch profile.
        const earnedGroundPx = earnedPx > 0 && effectiveDistancePx > 0 && pitch < 0 && !wasAirborne && !window.BattleTactics?.hasTransferredVault?.(player) && !(profile.directFlightStrength > 0)
          ? earnedPx * Math.max(0, 1 - projectedPx / effectiveDistancePx) : 0; // Restore only pitch loss on horizontal pursuit, not a second mobility multiplier.
        const plannedPx = projectedPx + earnedGroundPx; // Preserve ordinary and aerial projection when no ground prediction is applicable.
        player.lungeDistancePx = predictiveCapPx === null ? plannedPx : Math.min(plannedPx, predictiveCapPx);
        if (stagedCommit.momentum) stagedCommit.momentum.plannedPx = player.lungeDistancePx; // Match the final camera/mobility-adjusted horizontal budget.
        player.lungeHopUnits = Math.max(0, Number(profile.hopUnits) || 0);
        player.lungeAimPitch = Number.isFinite(Number(profile.pitch)) ? Number(profile.pitch) : pitch;
        player.lungeDirectFlightStrength = Math.max(0, Math.min(1, Number(profile.directFlightStrength) || 0));
        const pathScale = prediction && directPrediction && projectedPx > EPSILON ? Math.min(1,player.lungeDistancePx/projectedPx) : prediction && directPrediction && horizontal <= EPSILON ? Math.min(1,prediction.capPx/Math.max(EPSILON,Math.abs(Number(profile.verticalTravelUnits)||0)*tile)) : 1; // Cap both components of the direct flight.
        player.lungeVerticalTravelUnits = (Number(profile.verticalTravelUnits) || 0) * pathScale;
        if (prediction?.target === exactActor && exactActor && activeLungeReticleTarget?.point) {
          const predictedPoint = {...activeLungeReticleTarget.point,x:activeLungeReticleTarget.point.x+prediction.offsetX/tile,z:activeLungeReticleTarget.point.z+prediction.offsetZ/tile}; // Freeze predicted aim once; never track the victim during movement.
          activeLungeReticleTarget.point=predictedPoint;
          committedMeleeReticleTarget.point={...predictedPoint};
          stagedCommit.target=cloneReticleTarget(committedMeleeReticleTarget);
        }
        player.lungeFlightStartWorldY = Number.isFinite(flightStart) ? flightStart
          : player._lungeFromSupport ? player.lungeFlightStartWorldY : (Number.isFinite(baseY) ? baseY : (player.lungeFlightStartWorldY || 0));
        player.lungeFlightWorldY = player.lungeDirectFlightStrength > 0 || player._lungeFromSupport ? player.lungeFlightStartWorldY : null; // Roof lunges keep their height at any pitch, or the body drops through the roof.
        if (cookie) player._cookieAirborne = Number.isFinite(inheritedFlightY) || !!vault || Math.abs(player.lungeVerticalTravelUnits) > .01;
        player.lungeFallSpeedUnits = 0;
        if (player.lungeHitTest && Number.isFinite(Number(hitTest?.rangePx))) {
          player.lungeHitTest = {
            ...player.lungeHitTest,
            rangePx: Math.max(0, Number(hitTest.rangePx) || 0) * LUNGE_CANCEL_RANGE_MULTIPLIER,
          };
        }
        lungeSweepAnchor = { x: Number(player.x) || 0, y: Number(player.y) || 0, ...(hitTest?.halfConeRad >= Math.PI && Number.isFinite(player.lungeFlightWorldY) ? { flightY: player.lungeFlightWorldY } : {}) };
        if (!descentReceipt?.downward && (pitch > 0.03 || player.lungeHopUnits > 0.01) && player.lungeDistancePx > 0) {
          activePlayerAerial = {
            player, area: liveDeps.getCurrentArea?.(), x: Number(player.x) || 0, y: Number(player.y) || 0,
            plannedPx: player.lungeDistancePx, blockedFrames: 0,
            collisionEfficacy: lungeEffect('lungeMomentumCollision'), // Zero by default, one additional full penalty per equipped copy.
          }; // Pitch alone makes a forward/upward lunge airborne; a flat ground dash must never take self-impact.
        }
        lungeAuthorityCount++;
        lastLunge = {
          direction: { x: nx, y: ny, z: nz },
          targetPoint: activeLungeReticleTarget?.point ? {...activeLungeReticleTarget.point} : point ? {...point} : null,
          targetSource: committedTarget?.source || (point ? 'shared-perspective-point' : 'camera-ray-fallback'),
          targetId: committedTarget?.targetId ?? null,
          pointErrorDeg: 0,
          pitchRad: player.lungeAimPitch,
          distancePx: player.lungeDistancePx,
          requestedDistancePx: distancePx, // Diagnostics distinguish credit, pitch loss and later collision stops.
          outOfCombatCapPx: Number.isFinite(distanceCapPx) ? distanceCapPx : null,
          earnedPursuitPx: rawEarnedPx,
          authoredScaledPx, appliedPursuitBudgetPx: earnedPx, predictiveCapPx, // Mobile capture distinguishes raw credit, multiplied base and fixed prediction.
          restoredGroundPursuitPx: earnedGroundPx,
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

  // All three heights share the same horizontal distance, angle and pitched
  // center. Keep the original 28 sample points (closest + 3x3x3 grid),
  // but compute their horizontal geometry once per column, without arrays.
  function boxColumnIntersectsCollider(collider, x, z, y0, y1, y2) {
    const dx = x - collider.origin.x;
    const dz = z - collider.origin.z;
    const horizontalDistance = Math.hypot(dx, dz);
    const radialFraction = collider.horizontalRangeWorld > 1e-6
      ? horizontalDistance / collider.horizontalRangeWorld
      : (horizontalDistance <= 1e-6 ? 0 : Infinity);
    if (!(radialFraction <= 1)) return false;
    const pointYaw = horizontalDistance > 1e-6 ? Math.atan2(dz, dx) : collider.yaw;
    const yawDelta = Math.abs(Math.atan2(Math.sin(pointYaw - collider.yaw), Math.cos(pointYaw - collider.yaw)));
    if (!(yawDelta <= collider.halfConeRad)) return false;
    const centerY = collider.origin.y + collider.verticalRiseWorld * radialFraction;
    return Math.abs(y0 - centerY) <= collider.halfHeightWorld ||
      Math.abs(y1 - centerY) <= collider.halfHeightWorld ||
      Math.abs(y2 - centerY) <= collider.halfHeightWorld;
  }

  function colliderIntersectsBox(collider, box) {
    if (!collider || !finiteBox(box)) return false;
    if (collider.shape === 'oblate-spheroid') return window.Combat.oblateIntersectsBox(collider, box); // Exactly the same geometry as the real strike.
    const direct = rayBoxInterval({ origin: collider.origin, direction: collider.direction }, box);
    if (direct && direct.enter <= collider.rangeWorld) return true;

    const closestX = Math.max(box.min.x, Math.min(box.max.x, collider.origin.x));
    const closestY = Math.max(box.min.y, Math.min(box.max.y, collider.origin.y));
    const closestZ = Math.max(box.min.z, Math.min(box.max.z, collider.origin.z));
    if (boxColumnIntersectsCollider(collider, closestX, closestZ, closestY, closestY, closestY)) return true;
    const centerX = (box.min.x + box.max.x) * 0.5;
    const centerY = (box.min.y + box.max.y) * 0.5;
    const centerZ = (box.min.z + box.max.z) * 0.5;
    for (let ix = 0; ix < 3; ix++) {
      const x = ix === 0 ? box.min.x : ix === 1 ? centerX : box.max.x;
      for (let iz = 0; iz < 3; iz++) {
        const z = iz === 0 ? box.min.z : iz === 1 ? centerZ : box.max.z;
        if (boxColumnIntersectsCollider(collider, x, z, box.min.y, centerY, box.max.y)) return true;
      }
    }
    return false;
  }

  function createLungeSweep(liveDeps, player, hitTest) {
    const combat = window.Combat;
    if (typeof combat?.meleeColliderVolume !== 'function') return null;
    const yaw = Math.atan2(Number(player.lungeDirY) || 0, Number(player.lungeDirX) || 0);
    const pitch = hitTest?.horizontalOnly ? 0 : (Number(player.lungeAimPitch) || 0);
    // The real player doesn't move during the synchronous sweep/bisection.
    // Retain the original non-scratch core solution (including its rounding).
    const base = combat.meleeColliderVolume(player, {
      rangePx: hitTest?.rangePx,
      halfConeRad: hitTest?.halfConeRad,
      yaw,
      pitch,
    });
    if (!base?.origin || !base?.direction) return null;
    const currentArea = liveDeps?.getCurrentArea?.();
    const candidates = []; // Eligible roster only; no coordinate/range culling.
    const pursuit = hitTest?.comboPursuit === true; // Match native lunge-targeting eligibility before any expensive swept box probes.
    const strikeNow = typeof performance !== 'undefined' ? performance.now() : 0; // A dodge is not a valid early halt, even for a standard attack.
    const willLeave = pursuit ? combat.comboData?.knockbackWillLeaveRange : null;
    const hookActive = window.BattleTactics?.hasHook?.() === true;
    for (const target of liveDeps?.hostileObjects || []) {
      if (!target || !(target.health > 0) || target.areaId !== currentArea || target._denHidden) continue;
      if (hookActive && window.BattleTactics.hookOwnsMovement(target)) continue;
      if (target._downed || target._deathTransitionStarted || target._inCutscene
        || target.stableRole === 'shoulderPet' || Number(target.invulnUntil) > strikeNow) continue;
      const moving = !!willLeave && (target.knockbackT > 0 || target.proneThrowT > 0); // Only moving pursuit candidates need projection.
      candidates.push({ target, moving, box: undefined, customHitbox: typeof target.__targetableHitbox === 'function' }); // Ordinary actor boxes are stable within a synchronous sweep; custom providers have no such contract.
    }
    const work = { candidates: candidates.length, baseColliderBuilds: 1, samples: 0, hitboxLookups: 0, boxTests: 0, stopped: false };
    return {
      base, yaw, pitch, candidates, work,
      tile: Number(liveDeps?.TILE) || 64,
      rangePx: Math.max(0, Number(hitTest?.rangePx) || 0),
      committedTarget: hitTest?.horizontalOnly || base.shape === 'oblate-spheroid' ? null : activeLungeTarget(), // A cookie's shape does not rotate toward the frozen reticle.
      willLeave, remainingS: player.lungeT, sampleAttacker: willLeave ? { x: 0, y: 0 } : null, // Recheck only geometrically intersecting moving targets at the actual clamp position.
      collider: { ...base, origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 0 } },
    }; // Owned by this one synchronous sweep, never reused across movement frames.
  }

  function lungeColliderAt(sweep, sampleX, sampleY) {
    const { base, collider, tile, committedTarget } = sweep;
    const { origin, direction } = collider;
    origin.x = (Number(sampleX) || 0) / tile;
    origin.y = Number(base.origin.y) || 0;
    origin.z = (Number(sampleY) || 0) / tile;
    direction.x = Number(base.direction.x) || 0;
    direction.y = Number(base.direction.y) || 0;
    direction.z = Number(base.direction.z) || 0;
    let resolvedYaw = Number(base.yaw) || sweep.yaw;
    let resolvedPitch = Number(base.pitch) || sweep.pitch;
    if (resolveCommittedDirection(committedTarget, origin, direction)) {
      resolvedYaw = Math.atan2(direction.z, direction.x);
      resolvedPitch = Math.asin(Math.max(-1, Math.min(1, direction.y)));
    }
    collider.yaw = resolvedYaw;
    collider.pitch = resolvedPitch;
    if (base.shape !== 'oblate-spheroid') {
      collider.horizontalRangeWorld = (Number(base.rangeWorld) || 0) * Math.cos(resolvedPitch);
      collider.verticalRiseWorld = (Number(base.rangeWorld) || 0) * Math.sin(resolvedPitch);
    }
    return collider; // Re-root while approaching, never reverse after overrunning the committed point.
  }

  function hostileInsideLungeAt(sweep, sampleX, sampleY, alpha = 1) {
    const collider = lungeColliderAt(sweep, sampleX, sampleY);
    if (collider.shape === 'oblate-spheroid' && Number.isFinite(sweep.flightDelta)) collider.origin.y -= sweep.flightDelta * (1 - alpha); // Interpolate the actual 3D flight center, not the reticle pitch.
    sweep.work.samples++;
    if (sweep.sampleAttacker) { sweep.sampleAttacker.x = sampleX; sweep.sampleAttacker.y = sampleY; }
    for (const candidate of sweep.candidates) {
      const { target } = candidate;
      let box = candidate.box; // Used immediately, never retain a custom provider's possibly shared scratch box.
      if (box === undefined || candidate.customHitbox) {
        const liveBox = window.RangedWeapons?.actorHitbox?.(target)?.box;
        box = finiteBox(liveBox) ? liveBox : null;
        if (!candidate.customHitbox) candidate.box = box;
        sweep.work.hitboxLookups++;
      }
      if (box) {
        sweep.work.boxTests++;
        if (colliderIntersectsBox(collider, box) && (!candidate.moving || !sweep.willLeave(sweep.sampleAttacker, target, sweep.rangePx, sweep.remainingS))) { sweep.contactTarget = target; return true; }
        continue;
      }
      // Same compatibility fallback as combat-core.meleeHit when an actor's
      // portrait has not mounted yet. Retain exact pixel-space geometry.
      const dx = (Number(target.x) || 0) - (Number(sampleX) || 0);
      const dz = (Number(target.y) || 0) - (Number(sampleY) || 0);
      const distancePx = Math.hypot(dx, dz);
      const pointYaw = Math.atan2(dz, dx);
      const yawDelta = Math.abs(Math.atan2(Math.sin(pointYaw - collider.yaw), Math.cos(pointYaw - collider.yaw)));
      if (distancePx <= sweep.rangePx && yawDelta <= collider.halfConeRad
        && (!candidate.moving || !sweep.willLeave(sweep.sampleAttacker, target, sweep.rangePx, sweep.remainingS))) { sweep.contactTarget = target; return true; }
    }
    return false;
  }

  function stopLungeAtCurrentPosition(liveDeps, player) {
    player._lungeContact = true; // Every stop here is an attack-volume contact; attack-commit.js reads it to skip ahead.
    if ((Number(player.lungeDirectFlightStrength) || 0) > 0.01) {
      // A direct-flight lunge has already entered its attack volume. Freeze
      // the entire 3D line here until impact instead of letting the vertical
      // leg continue past the target while horizontal travel stops.
      player.lungeHitTest = null;
      player.lungeStartX = player.x;
      player.lungeStartY = player.y;
      player.lungeDistancePx = 0;
      player.lungeFlightStartWorldY = Number.isFinite(player.lungeFlightWorldY) ? player.lungeFlightWorldY : (Number(liveDeps?.getActorWorldY?.(player)) || 0);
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
    window.SupportLunge?.settle(player);
    activeLungeReticleTarget = null; // Fully stopped ground lunges no longer own movement aim.
    const area = liveDeps?.getCurrentArea?.();
    window.AudioSystem?.playHeavyLandingSfx?.(
      area,
      window.AudioSystem?.footstepTileAt?.(area, player.x, player.y, window.GridTileAccessors?.getActiveGrid?.()),
    );
  }

  function resolveSweptLungeEntry(liveDeps) {
    const player = liveDeps?.player;
    const finalCookieSweep = player?._cookieFinalSweep === true && player.lungeHitTest?.halfConeRad >= Math.PI && !player.prone; // Only the explicit native final-frame receipt permits a completed sweep.
    const finalPursuitSweep = player?._comboPursuitFinalSweep === true && player.lungeHitTest?.comboPursuit === true && !player.prone; // Only a native completed grounded pursuit may sweep after movement ends.
    if (!player?.lunging && !finalCookieSweep && !finalPursuitSweep) {
      lungeSweepAnchor = null;
      activeLungeReticleTarget = null; // Natural lunge completion releases movement's frozen endpoint without touching the newest attack's strike target.
      activeLungeMomentum = null; // The staged action retains its own recorded contact until its strike.
      return false;
    }
    const current = { x: Number(player.x) || 0, y: Number(player.y) || 0 };
    const hitTest = player.lungeHitTest;
    if (hitTest?.halfConeRad >= Math.PI && Number.isFinite(player.lungeFlightWorldY)) current.flightY = player.lungeFlightWorldY;
    if (!hitTest) {
      lungeSweepAnchor = current;
      return false;
    }
    const start = lungeSweepAnchor || current;
    const segmentX = current.x - start.x;
    const segmentY = current.y - start.y;
    const flightDelta = Number.isFinite(current.flightY) && Number.isFinite(start.flightY) ? current.flightY - start.flightY : 0; // Only cookies sweep real vertical flight; ordinary attacks retain their existing path.
    const segmentLength = Math.hypot(segmentX, segmentY, flightDelta * (Number(liveDeps?.TILE) || 64));
    if (!(segmentLength > EPSILON)) {
      lungeSweepAnchor = current;
      return false;
    }

    // Reuse the movement sweep's quarter-tile spatial resolution, then bisect
    // the first entering interval. This runs only while a combat lunge is
    // active and uses Combat's already-existing once-per-frame tick.
    const sweep = createLungeSweep(liveDeps, player, hitTest);
    lastLungeSweepWork = sweep?.work || null;
    if (!sweep) { lungeSweepAnchor = current; return false; }
    sweep.flightDelta = flightDelta;
    sweep.work.segmentLengthPx = segmentLength; // Distinguish a recent miss from a previous successful clamp in the mobile report.
    if (!sweep.candidates.length) { lungeSweepAnchor = current; return false; }
    const maxStepPx = Math.max(1, (Number(liveDeps?.TILE) || 64) * 0.25);
    const steps = Math.max(1, Math.ceil(segmentLength / maxStepPx));
    let previousAlpha = 0;
    for (let step = 0; step <= steps; step++) {
      const alpha = step / steps;
      const sampleX = start.x + segmentX * alpha;
      const sampleY = start.y + segmentY * alpha;
      if (!hostileInsideLungeAt(sweep, sampleX, sampleY, alpha)) {
        previousAlpha = alpha;
        continue;
      }

      let low = step === 0 ? 0 : previousAlpha;
      let high = alpha;
      for (let i = 0; i < 8 && high - low > 1e-4; i++) {
        const mid = (low + high) * 0.5;
        const midX = start.x + segmentX * mid;
        const midY = start.y + segmentY * mid;
        if (hostileInsideLungeAt(sweep, midX, midY, mid)) high = mid;
        else low = mid;
      }
      player.x = start.x + segmentX * high;
      player.y = start.y + segmentY * high;
      if (Number.isFinite(current.flightY) && Number.isFinite(start.flightY)) player.lungeFlightWorldY = start.flightY + flightDelta * high;
      noteHostileLungeStop(player, sweep.contactTarget); // Last successful bisection sample is the final contact.
      stopLungeAtCurrentPosition(liveDeps, player);
      sweep.work.stopped = true;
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

  // Movement already swept solid tiles before Combat.update runs. Compare
  // actual committed displacement with the native eased travel curve for
  // two consecutive frames; only an airborne lunge stalled against terrain
  // incurs the remaining-travel collision cost. An attack-volume stop, denied
  // lunge, or normal elapsed completion never counts as a wall impact.
  function checkPlayerAerialWall(liveDeps, enteredTargetVolume) {
    const player = liveDeps?.player, state = activePlayerAerial;
    if (!state || !player || state.player !== player) return false;
    if (enteredTargetVolume || player.lungeDistancePx <= 0 || !player.lunging || state.area !== liveDeps.getCurrentArea?.()) {
      activePlayerAerial = null;
      return false;
    }
    if (player._lungeRailed) { activePlayerAerial = null; return false; } // Held back by a railing, not dashed against a wall.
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

    const deficitPx = Math.max(0, state.plannedPx - traveledPx); // Preserve the physical stop even when self-impact damage is disabled.
    activePlayerAerial = null;
    activeLungeMomentum = null; // Obstruction is not an enemy contact and cannot transfer its lost travel.
    if (!(deficitPx > 0.001)) return false;
    // End the old movement before a lethal Health impact can synchronously respawn the player.
    player.lunging = false;
    player.lungeHopCurrent = 0;
    player.lungeVerticalTravelUnits = 0;
    if (!window.SupportLunge?.settle(player)) player.lungeFlightWorldY = null; // Up on a roof it still has to land there, not in the building.
    activeLungeReticleTarget = null;
    lungeSweepAnchor = null;
    const measurement = { airborne: true, lungeMaxDistancePx: state.plannedPx, lungeTraveledPx: traveledPx };
    const impact = state.collisionEfficacy > 0 ? window.KnockbackCollisionImpact?.resolveAerialLunge?.(
      player, measurement, { kind: 'stone', label: 'Airborne player lunge into terrain' },
      Number(liveDeps.TILE) || 64, {
        dealHealthDamage(target, amount) {
          const before = Math.max(0, Number(target.health) || 0);
          const result = typeof liveDeps.damagePlayer === 'function'
            ? liveDeps.damagePlayer(amount, target.x, target.y, 0, { tag: 'blunt', environmentalImpact: true })
            : window.ResourceSystem?.applyDamage?.(target, amount, { tag: 'blunt', source: 'aerial wall impact' });
          // Production damagePlayer returns the actual applied loss and lethal flag, including synchronous respawn.
          if (result && typeof result === 'object' && Number.isFinite(result.applied))
            return { applied: Math.max(0, result.applied), lethal: result.lethal === true };
          const after = Math.max(0, Number(target.health) || 0); // Legacy/test hooks may return nothing; never invent unapplied damage.
          return { applied: Math.max(0, before - after), lethal: before > 0 && after <= 0 };
        },
      },
      state.collisionEfficacy,
    ) : null;
    if (impact?.lethal) window.Combat?.cancelAllStaged?.(); // Never let the old attack land from the respawn point.
    if (impact) playerAerialWallImpacts++;
    lastPlayerAerialImpact = { at: Date.now(), progress, intendedPx: state.plannedPx,
      traveledPx, shortfall, deficitTiles: deficitPx / (Number(liveDeps.TILE) || 64),
      collisionEfficacy: state.collisionEfficacy, applied: !!impact };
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
      } finally {
        if (liveDeps?.player?._cookieFinalSweep) liveDeps.player._cookieFinalSweep = false; // Consume the one-frame receipt before the staged strike.
        if (liveDeps?.player?._comboPursuitFinalSweep) liveDeps.player._comboPursuitFinalSweep = false;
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
    resolveCommittedDirection, activeLungeDirection,
    noteHostileLungeStop,
    takeLungeMomentumKnockback,
    debugSnapshot: () => ({
      attackReach: window.Combat?.playerAttackReach?.debugSnapshot?.(), // Mobile-readable cache rebuild count and latest lunge eligibility.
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
      lastLungeSweepWork: lastLungeSweepWork ? { ...lastLungeSweepWork } : null,
      playerAerialWallImpacts,
      lastLungeMomentum: lastLungeMomentum ? { ...lastLungeMomentum } : null,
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