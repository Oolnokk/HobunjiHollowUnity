// Game-owned Tzatzul flying rig presentation. The existing WildlifeSpawn
// update tick supplies lifecycle; there is no new RAF or scene-wide traversal.
(() => {
  'use strict';
  if (window.TzatzulLiveVisuals) return;
  const SCAN_PERIOD_S = 1.4; // Finds dev-spawned birds without checking every creature on every rendered frame.
  const RETRY_DELAY_MS = 10000; // An absent sprite or GLB cannot initiate a failing fetch every frame.
  const COMPANION_HOP_CYCLE_S = .20; // Includes a planted interval after each .15-second hop arc.
  const HOP_RATE_RAD_S = 21; // Arc speed shared by companion and hatchling hops.
  const HOP_HEIGHT = .13; // Peak lift of the existing folded-wing hop.
  const lateSkeeriPresentation = typeof window.RuntimeFrameScheduler?.register === 'function'; // Shared final pose phase for Tzatzuls and ruin birds.
  const tracked = new Map(); // Live birds and registered lootable corpses; native avatar disposal owns teardown.
  const CARRY_POSE_OWNER = 'tzatzul-carry'; // Shared name in render and mobile pose diagnostics.
  const carryUndo = []; // The wildlife render hook reuses its rollback stack each world frame.
  let deps = null; // WildlifeSpawn's live hostile collection and optional camera dependency.
  let scanT = 0; // Timer for bounded active-area scans rather than per-frame global searches.
  let area = null; // Last map id, used to immediately clear attachments across scene transitions.
  let seconds = 0; // Shared wing flap clock; prevents one Date.now call per bird.
  const debug = { scans: 0, mounts: 0, unmounts: 0, loadFailures: 0, lastError: null,
    lastBird: null, lastPose: null, tintRestores: 0, refreshedPlanes: 0, readySkeeriMounts: 0,
    captivePoseFrames: 0, captivePoseUnavailable: 0, captivePoseConflicts: 0,
    lastCaptivePose: null }; // Available in the mobile Wildlife panel.
  const now = () => typeof performance !== 'undefined' ? performance.now() : Date.now();
  const kind = actor => actor?.creatureKey || actor?.def?.id || actor?.def?.key;
  const isTzatzulActor = actor => !!kind(actor) && (kind(actor) === window.TzatzulRegistration?.KIND || kind(actor) === window.TzatzulRegistration?.HATCHLING_KIND); // Both ages share the identity palette.
  const isSkeeriActor = actor => actor?.isRuinSkeeri === true || (kind(actor) === 'skeeri' && actor?.isCompanion === true); // Shared native wing rig for authored ruin enemies and trained Skeeri.
  function stableIndex(actor) {
    const seed = String(actor.tzatzulNestId || actor.nestTreeKey || actor.id
      || [actor.homeX ?? actor.x, actor.homeY ?? actor.y].map(n => Math.round(Number(n) || 0)).join(':'));
    let hash = 2166136261; // Deterministic individual color fallback for dev/test spawns.
    for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619) >>> 0;
    return hash % 16384;
  }
  function clearOriginal(state) {
    for (const record of state.originals) {
      if (record.node?.parent === state.group || (state.impactPivot && record.node?.parent === state.impactPivot)) record.node.visible = record.visible;
    } // Never restore visibility on disposed or reparented creature planes.
    state.originals.length = 0;
  }
  function release(actor, reason = 'removed') {
    const state = tracked.get(actor);
    if (!state) return false;
    tracked.delete(actor);
    window.AudioSystem?.stopWingflapSfx?.(actor); // Despawn ends an active flap without affecting other birds in the audio pool.
    state.removed = true; // In-flight loads discard their result after actual visual removal.
    clearOriginal(state);
    if (state.rig) {
      try {
        window.CreatureDeath?.releaseFlyingRigScorch?.(actor, state.rig.root); // Area transitions cannot retain disposed rig materials in the corpse.
        state.rig.dispose();
      } catch (error) { debug.lastError = String(error); }
      state.rig = null;
      debug.unmounts++;
    }
    if (state.group?.userData) { delete state.group.userData.tzatzulFlyingRig; delete state.group.userData.skeeriFlyingRig; delete state.group.userData.pingdortFlyingRig; }
    debug.lastBird = String(actor?.id || kind(actor) || 'tzatzul') + ':' + reason;
    return true;
  }
  // The shared impact player reparents the native planes once. The authored
  // wing rig follows that same local pivot, without its own clip or timer.
  function impactPivot(actor, group) {
    const pivot = actor.avatarRef?.impactPivot; // Only the current native plane pair can authorize the visual parent.
    return pivot?.parent === group && actor.avatarRef?.frontPlane?.parent === pivot
      && actor.avatarRef?.backPlane?.parent === pivot ? pivot : null;
  }
  function rigAttached(state) {
    const parent = state.rig?.root?.parent; // Accept the ordinary mount and its existing shared impact child.
    return !!parent && (parent === state.group || (parent === state.impactPivot && parent.parent === state.group));
  }
  function syncImpactPivot(actor, pivot, presentDeath = true) {
    const state = tracked.get(actor); // No scan or rig creation when an untracked animal receives a hit.
    if (!state?.rig || state.group !== actor.avatarRef?.group || impactPivot(actor, state.group) !== pivot) return;
    const root = state.rig.root; // Local transforms are already expressed in the same native card basis.
    if (root.parent !== pivot) {
      if (!root.parent || (root.parent !== state.group && root.parent !== state.impactPivot)) return;
      pivot.add(root);
      state.impactPivot = pivot;
    }
    if (presentDeath && !(actor.health > 0)) {
      // Fold before the first corpse frame, including deaths between wildlife ticks.
      present(actor, state, deps?.getActiveCamera?.() || window.Combat?.deps?.getActiveCamera?.() || deps?.camera || null);
    }
  }
  function appendPortraitPlane(node, group, ref, out) {
    if (node?.parent === group && node?.isMesh
      && (node.userData?.hobunjiPlaneFace === 'front' || node.userData?.hobunjiPlaneFace === 'back'
        || /_(front|back)_plane$/.test(node.name || '') || node === ref?.frontPlane || node === ref?.backPlane)
      && !out.includes(node)) out.push(node);
  }
  function portraitPlanes(actor, group, out = []) {
    out.length = 0;
    const ref = actor.avatarRef;
    appendPortraitPlane(ref?.frontPlane, group, ref, out);
    appendPortraitPlane(ref?.backPlane, group, ref, out);
    for (const node of group.children || []) appendPortraitPlane(node, group, ref, out);
    const pivot = impactPivot(actor, group); // Native sprites remain hidden after the combat owner moves them.
    if (pivot) {
      appendPortraitPlane(ref?.frontPlane, pivot, ref, out);
      appendPortraitPlane(ref?.backPlane, pivot, ref, out);
      for (const node of pivot.children || []) appendPortraitPlane(node, pivot, ref, out);
    }
    return out;
  }
  function nativeGroundPlaneY(actor, state) {
    const authoredPlaneY = actor.avatarRef?.frontPlane?.position?.y
      ?? state.originals?.[0]?.node?.position?.y; // Reuse the opaque-bottom correction already applied to the native idle/perched sprite.
    return Number.isFinite(Number(authoredPlaneY)) ? Number(authoredPlaneY) : 0; // An unscanned or absent plane has the original neutral local offset.
  }
  function cueWingbeat(actor, state, pose) {
    if (pose !== 'flap' || !state.rig || !rigAttached(state) || state.rig.root.visible === false || state.rigPresentationFailed || actor.tzatzulInNest || actor.prone || actor._downed || actor._impactRagdollPlayback || !(actor.health > 0)) {
      if (state.wingflapActive) window.AudioSystem?.stopWingflapSfx?.(actor); // A lingering MP3 tail must not sound during a glide, perch or knockdown.
      state.wingflapActive = false;
      state.nextWingbeatAt = 0; // Re-entering a flap pose starts a fresh beat immediately.
      return;
    }
    state.wingflapActive = true; // Only the currently animated flapping phase is allowed to produce flight footsteps.
    if (seconds < state.nextWingbeatAt) return; // Audio cadence belongs to the beat clock, not the last render pose.
    const hz = Number(state.rig.flapHz); // Reads the same authored frequency used by FlyingAnimalRig.flapAngle, not an invented audio-only timer.
    state.nextWingbeatAt = seconds + 1 / (Number.isFinite(hz) && hz > 0 ? hz : 2.2);
    window.AudioSystem?.playWingflapSfx?.(actor); // One beat per flapping cycle, shared by Tzatzul, Pingdort and Skeeri.
  }

  // Shared owned-bird locomotion. Existing navigation still decides safe horizontal movement;
  // the caller supplies clearance at the actual previous/current footprint.
  function updateCompanionLocomotion(actor, dt, movedPx, flightClear, interrupted = false) {
    if (!actor?.def?.isFlyingSpecies || actor.stableRole !== 'companion') return;
    const state = actor._companionBirdMotion || (actor._companionBirdMotion = { mode: 'perched', lift: 0, phase: 0 }); // Read by native and articulated renderers and Pixel Probe.
    const step = Math.max(0, Math.min(.1, Number(dt) || 0)); // No giant hop or flap after tab resume.
    const moving = Number(movedPx) > .08;
    if (interrupted) {
      state.mode = 'perched'; state.lift = 0; state.phase = 0;
    } else if (moving && flightClear) {
      state.mode = 'flight'; state.phase = 0;
      state.lift = Math.min(.65, state.lift + step * 2.8);
    } else if (moving) {
      state.mode = 'hop';
      state.phase = (state.phase + step) % COMPANION_HOP_CYCLE_S;
      state.lift = Math.max(0, Math.sin(state.phase * HOP_RATE_RAD_S)) * HOP_HEIGHT;
    } else {
      state.lift = state.mode === 'flight' && flightClear ? Math.max(0, state.lift - step * 3.6) : 0;
      state.mode = state.lift > 0 && state.mode === 'flight' ? 'flight' : 'perched';
      state.phase = 0;
    }
    return state;
  }

  function companionLift(actor, mode) {
    const motion = actor._companionBirdMotion; // Physical placement consumes flight; the render hook consumes hops.
    if (motion?.mode !== mode || actor.stableRole !== 'companion' || actor.health <= 0 ||
        actor.prone || actor._downed || actor.knockbackT > 0 || actor._knockbackLedgeFall ||
        actor.onBranch || actor._cliffClimb || actor._cliffRouteTravel || actor.tzatzulCapturedBy) return 0;
    return motion.lift;
  }

  function companionBodyY(actor, targetY, flightLift, blend) {
    const avatar = actor.avatarRef; // Store flight composition on the current visual, so remounts do not inherit it.
    const currentY = avatar.group.position.y;
    const previousLift = currentY === avatar.companionFlightWorldY ? avatar.companionFlightLift : 0; // A relocation or external placement starts with a fresh surface height.
    const supportY = currentY - previousLift;
    const y = supportY + (targetY - flightLift - supportY) * blend + flightLift;
    avatar.companionFlightWorldY = y;
    avatar.companionFlightLift = flightLift;
    return y;
  }

  // Pure movement seam: only a successful clearance check may replace a ground detour.
  function tryCompanionFlightStep(actor, tx, ty, speed, dt, direction, canFly, composeStep) {
    if (!actor?.def?.isFlyingSpecies || actor.stableRole !== 'companion' ||
        ![actor.x, actor.y, tx, ty, speed, dt, direction].every(Number.isFinite) ||
        speed <= 0 || dt <= 0 || typeof canFly !== 'function') return false;
    const dx = tx - actor.x, dy = ty - actor.y, distance = Math.hypot(dx, dy);
    if (distance < 1) return false;
    const stepDt = Math.min(.1, dt); // Bound both displacement and the associated resource transaction.
    const step = Math.min(distance, speed * stepDt);
    const rawX = dx / distance * step * direction, rawY = dy / distance * step * direction;
    const motion = composeStep?.(rawX, rawY, stepDt); // Optional shared compositor supplies the final displacement, never writes coordinates.
    const nx = actor.x + (motion?.x ?? rawX), ny = actor.y + (motion?.y ?? rawY);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return false;
    if (!canFly(actor.x, actor.y, nx, ny)) return false;
    actor.vx = (nx - actor.x) / dt; actor.vy = (ny - actor.y) / dt;
    actor.x = nx; actor.y = ny;
    actor._travelPath = null; actor._travelPathTarget = null; actor._travelStuckT = 0; actor._travelPathFailure = null;
    return true;
  }

  function hideNativePlanes(actor, state) {
    // Ordinary avatar code can re-enable its canonical sprite after a genotype
    // animation or visual promotion. Keep it hidden only while our rig exists.
    const planes = state.planeScratch ||= []; // Reused list; the current avatar's replacement planes are still discovered each frame.
    const known = state.knownPlanes ||= new Set(); // Retain capacity, never stale membership.
    known.clear();
    const pivot = impactPivot(actor, state.group); // Drop references to detached/replaced native cards.
    for (let i = state.originals.length - 1; i >= 0; i--) {
      const record = state.originals[i];
      if (record.node?.parent !== state.group && (!pivot || record.node?.parent !== pivot)) state.originals.splice(i,1);
      else known.add(record.node);
    }
    for (const node of portraitPlanes(actor, state.group, planes)) {
      if (!known.has(node)) {
        state.originals.push({ node, visible: node.visible });
        debug.refreshedPlanes++;
      }
      node.visible = false; // Never let an untinted native replacement draw on top of this bird's individually colored rig.
    }
    planes.length = 0; known.clear(); // Do not retain detached art through scratch storage.
  }
  function repairPalette(actor, state) {
    if (actor._deathScorch) return; // Fire char belongs to CreatureDeath.
    const alive = actor.health > 0;
    const flashing = alive && Number(actor.hitFlashT) > 0;
    if (isTzatzulActor(actor) && state.rig.applyCombatTint) {
      if (state.rig.applyCombatTint(flashing, alive ? actor.telegraphState : null)) debug.tintRestores++;
    } else if (!flashing && state.rig.restoreTint?.(kind(actor)==='pingdort' ? actor.genotype?.base?.color : undefined)) debug.tintRestores++;
  }
  function restoreDeathTint(actor) {
    const state = tracked.get(actor); // Only the current visual generation can supply the corpse palette.
    const rig = state?.group === actor.avatarRef?.group ? state?.rig : null;
    if (isTzatzulActor(actor) && rig?.restoreTint?.()) debug.tintRestores++;
  }
  function present(actor, state, camera, initial = false) {
    if (!state.rig) return;
    const flightPose = isSkeeriActor(actor) ? actor.skeeriFlightPose : kind(actor)==='pingdort' ? actor.pingdortFlightPose : actor.tzatzulFlightPose; // All three flyers use the shared authored wing assembly.
    const hatchling = kind(actor) === window.TzatzulRegistration?.HATCHLING_KIND; // Perched artwork with no adult seated deformation.
    const ownedBird = actor.isCompanion && actor.def?.isFlyingSpecies; // Only tame flyers opt out of the curled wild perch.
    const ownedPose = actor._companionBirdMotion?.mode === 'flight' ? 'flap' : 'perched'; // Hops use folded wings and the native ground pose.
    const collapsed = actor.prone || actor._downed || !(actor.health > 0); // Prone and corpse silhouettes fold their wings.
    const reacting = !!actor._impactRagdollPlayback; // Regular hits suspend flapping without starting a second movement/impact timer.
    const normalPose = hatchling ? 'hatchling' : ownedBird && !actor._animalAttack && !actor._companionBiteTarget && !actor.tzatzulCapturedBy ? ownedPose : flightPose === 'perched' || flightPose === 'glide'
      || flightPose === 'flap' ? flightPose
      : actor.onBranch ? 'perched'
        : actor._animalAttack || ['chase','patrol-chase','fleeing-low-health'].includes(actor.state) ? 'flap' : 'perched';
    const pose = collapsed ? 'perched' : reacting && normalPose === 'flap' ? 'glide' : normalPose;
    const pivot = impactPivot(actor, state.group); // Late asynchronous mounts and native rig replacement reuse the current impact parent.
    if (pivot && state.rig.root.parent !== pivot) syncImpactPivot(actor, pivot, false); // The current solve already owns the folded pose.
    else if (!pivot && state.impactPivot && state.rig.root.parent === state.impactPivot) {
      state.group.add(state.rig.root); // A sprite generation can replace its plane pair between impacts.
      state.impactPivot = null;
    }
    // A head-rigged bird can look around on its undeformed native perch. Keep that
    // rig visible instead of replacing it with the articulated body's flat card.
    if (!collapsed && !reacting && ownedBird && pose === 'perched' && actor.avatarRef?.headRig) {
      clearOriginal(state);
      state.nativePerch = true; // Respect the intentional native head-rig presentation.
      state.rig.root.visible = false;
      cueWingbeat(actor, state, 'perched');
      state.lastPose = 'perched'; state.lastCollapsed = false; state.lastReacting = false; debug.lastPose = 'perched';
      return;
    }
    state.nativePerch = false;
    if (!rigAttached(state)) {
      clearOriginal(state); // Fail open rather than hide the only drawable body if the alternate rig was detached.
      cueWingbeat(actor,state,'perched');
      return;
    }
    hideNativePlanes(actor, state);
    if (rigAttached(state)) {
      state.rig.root.visible = !actor.tzatzulInNest; // Parents inside their cave are absent from the exterior renderer.
      // On a few zone-load paths a creature mounts before an active Camera is
      // injected. Always choose one authored pose, or flying/perched/wing
      // sprites all overlap until the next camera transition.
      const fallback = camera?.getWorldPosition ? camera : (state.fallbackCamera ||= {
        getWorldPosition(vector) {
          const unit = Math.max(1, Number(deps?.TILE) || 64);
          const perspective = deps?.player || actor;
          return vector.set((Number(perspective.x) || 0) / unit,
            (Number(actor.branchSurfaceY) || 0) + 3,
            (Number(perspective.y) || 0) / unit + 2);
        },
      }); // Allocate only when no real camera is available; live actor/deps remain the authority.
      try {
        const bottomRatio = actor.avatarRef?.groundAnchorBottomRatio; // Shared with the native opacity correction, including a late image decode.
        const footY = hatchling && Number.isFinite(bottomRatio) ? .5 - bottomRatio : undefined; // Normalized perched-plane coordinates for the camera pitch hinge.
        state.rig.update(fallback,
          pose, seconds, !collapsed && !!actor.tzatzulCarrying, window.CreatureBlink?.isShut?.(actor) === true, footY, collapsed || reacting);
        state.rigPresentationFailed = false; // A recovered rig may resume sound on its next simulation beat.
        if (!initial && !(actor.isRuinSkeeri && usesLateSkeeriPresentation())) cueWingbeat(actor, state, pose); // SFX stays in lockstep with the actually rendered wing pose.
        repairPalette(actor, state);
        const swoop = !reacting && !collapsed && pose !== 'perched' && !hatchling ? Number(isSkeeriActor(actor) ? actor.skeeriDivePitchRad : kind(actor)==='pingdort' ? actor.pingdortDivePitchRad : actor.tzatzulDivePitchRad) || 0 : 0; // Shared headfirst swoop pitch.
        const compositor = window.ActorRigCompositor;
        if (compositor) compositor.setSolvedEuler(state.rig.root, 0, Math.PI / 2, swoop);
        else state.rig.root.rotation.z = swoop; // Standalone legacy fixtures.
        if (state.rig.root.position) {
          let hopY = 0; // Only mobile hatchlings add hop height above the same native foot anchor used by every perched bird.
          if (hatchling && !collapsed && !reacting) {
            const moved = state.previousHatchlingPosition && Math.hypot(actor.x - state.previousHatchlingPosition.x, actor.y - state.previousHatchlingPosition.y) > .08;
            state.hopPhase = moved ? ((state.hopPhase || 0) + Math.min(.1, state.renderDt || 0) * HOP_RATE_RAD_S) % (2 * Math.PI) : 0; // Bound the existing hop and planted phases.
            hopY = moved ? Math.max(0, Math.sin(state.hopPhase)) * HOP_HEIGHT : 0;
            const previous = state.previousHatchlingPosition ||= { x: 0, y: 0 }; // Persistent per-hatchling motion sample.
            previous.x = actor.x; previous.y = actor.y;
          }
          const groundedY = nativeGroundPlaneY(actor, state) + hopY; // Preserve native opacity-corrected ground anchor.
          if (compositor) compositor.setSolvedVector(state.rig.root, 'position', 0, groundedY, 0);
          else state.rig.root.position.y = groundedY;
        }
      } catch (error) {
        debug.lastError = String(error);
        state.rigPresentationFailed = true; // Do not restart a voice every simulation step while the actual rig is failing.
        cueWingbeat(actor, state, 'perched'); // A failed rig frame cannot leave an earlier flap audible.
      }
    } else cueWingbeat(actor, state, 'perched'); // Detached or hidden rig art has no visible flap and must be silent.
    state.lastPose = pose;
    state.lastCollapsed = !!collapsed; // Detect death or knockdown after the wildlife tick.
    state.lastReacting = reacting;
    debug.lastPose = pose;
  }
  function mount(actor, state) {
    if (state.loading || state.rig || now() < state.retryAt) return;
    const group = actor.avatarRef?.group;
    if (!group?.add || !group.parent || actor._wildlifeVisualsReleased) return;
    state.loading = true;
    const create = isSkeeriActor(actor) ? window.SkeeriRuins?.createRig : kind(actor)==='pingdort' ? window.PingdortRegistration?.createRig : window.TzatzulRegistration?.createRig; // The configured species supplies its own three sprite PNGs.
    if (!create) { state.loading = false; return; }
    const appearance = isSkeeriActor(actor) ? (actor.isRuinSkeeri ? actor : {
      skeeriPalette: window.SkeeriLivestockRegistration?.paletteForGenotype?.(
        actor.genotype ||= window.CreatureGenetics?.makeDefaultGenotype?.('skeeri'), actor.id),
    })
      : kind(actor) === 'pingdort'
        ? (actor.genotype ||= window.CreatureGenetics?.makeDefaultGenotype?.('pingdort'))
        : actor.veteran ? { ...actor.tzatzulIdentity, veteran: actor.veteran } : actor.tzatzulIdentity; // Preserve each species' authored palette source and individual identity; wandering veterans carry their scar record into the rig.
    function finishMount(rig) { // Shared by prewarmed synchronous and ordinary asynchronous mounts.
      if (!rig?.root || !rig?.dispose) throw new Error('Flying rig renderer did not return a disposable root');
      if (state.removed || tracked.get(actor) !== state || (!(actor.health > 0) && !isLootableFlyingCorpse(actor)) || actor.stableRole === 'shoulderPet'
        || actor.avatarRef?.group !== group || !group.parent || actor._wildlifeVisualsReleased) {
        rig.dispose(); // Prevent leaked geometry and detached late-loading meshes.
        return;
      }
      state.group = group; // Pose and visual cleanup use the exact native avatar owner.
      state.rig = rig;
      state.rigPresentationFailed = false; // A newly attached rig must not inherit a previous rig's presentation error.
      if (actor.isCompanion && actor.def?.isFlyingSpecies) rig.setPerchSpline?.(null); // Flatten every owned flying species, preserving its authored palette and wing assembly.
      const nativePerch = actor.isCompanion && actor.def?.isFlyingSpecies && actor.avatarRef?.headRig
        && actor._companionBirdMotion?.mode !== 'flight' && !actor._animalAttack && !actor.prone && !actor._impactRagdollPlayback; // Keep the native head rig visible on the first mounted frame.
      state.originals = nativePerch ? [] : portraitPlanes(actor, group).map(node => ({ node, visible: node.visible }));
      for (const record of state.originals) record.node.visible = false;
      if (nativePerch) rig.root.visible = false;
      const height = Number(actor.avatarRef?.frontPlane?.geometry?.parameters?.height)
        || Number(state.originals[0]?.node?.geometry?.parameters?.height)
        || Number(actor.def?.modelWidth) || 1; // Match the authoritative native portrait height, including large birds.
      if (rig.root.scale?.setScalar) {
        rig.root.scale.setScalar(height);
        if (kind(actor) === window.TzatzulRegistration?.HATCHLING_KIND) {
          const ratios = window.TzatzulRegistration.HATCHLING_SCALE; // Height comes from the native plane; correct only the width for the deformed hatchling body.
          rig.root.scale.x *= ratios.x / ratios.y;
        }
      }
      rig.root.rotation.y = Math.PI / 2; // Flying side sprite inherits the same orientation as the native animal front plane.
      if (rig.root.position) rig.root.position.y = nativeGroundPlaneY(actor, state); // Production Three.Group always has position; tolerate lightweight corpse/rig test stubs.
      const pivot = impactPivot(actor, group); // A hit may have started while the authored rig was loading.
      (pivot || group).add(rig.root);
      state.impactPivot = pivot;
      if (isTzatzulActor(actor) || !(actor.health > 0) || actor.isRuinSkeeri || actor.prone || actor._impactRagdollPlayback) present(actor, state, deps?.getActiveCamera?.() || window.Combat?.deps?.getActiveCamera?.() || deps?.camera || null, true); // The first visible frame must not contain both authored poses and their masks.
      if (!(actor.health > 0)) window.CreatureDeath?.applyFlyingRigScorch?.(actor, rig.root); // Late-mounted fire corpses inherit the existing scorch transaction.
      group.userData ||= {};
      group.userData[isSkeeriActor(actor) ? 'skeeriFlyingRig' : kind(actor)==='pingdort' ? 'pingdortFlyingRig' : 'tzatzulFlyingRig'] = true; // One native avatar owns the corresponding rig.
      debug.mounts++;
      debug.lastBird = String(actor.id || 'tzatzul') + ':mounted';
    }
    function failedMount(error) {
      state.retryAt = now() + RETRY_DELAY_MS;
      debug.loadFailures++;
      debug.lastError = String(error?.message || error);
      window.__farmLog?.('[tzatzul] flying rig unavailable: ' + debug.lastError, 'warn', 'wildlife');
    }
    if (actor.isRuinSkeeri || isTzatzulActor(actor)) {
      try {
        const ready = actor.isRuinSkeeri ? window.SkeeriRuins?.createReadyRig?.(appearance)
          : window.TzatzulRegistration?.createReadyRig?.(appearance, { undeformedPerch: kind(actor) === window.TzatzulRegistration?.HATCHLING_KIND }); // Cached decoded art can mount before the first draw.
        if (ready) {
          finishMount(ready); state.loading = false;
          if (actor.isRuinSkeeri) debug.readySkeeriMounts++;
          return;
        }
      } catch (error) { failedMount(error); state.loading = false; return; }
    }
    Promise.resolve().then(() => kind(actor) === window.TzatzulRegistration?.HATCHLING_KIND
      ? create(appearance, { undeformedPerch: true }) : create(appearance)).then(finishMount).catch(failedMount)
      .finally(() => { state.loading = false; });
  }
  function remember(actor) {
    const state = { rig: null, loading: false, removed: false, originals: [],
      group: null, retryAt: 0, lastPose: null, nextWingbeatAt: 0, wingflapActive: false }; // The same per-actor lifecycle is used by scans and direct ruin spawns.
    tracked.set(actor,state);
    return state;
  }
  function trackRuinSkeeri(actor) {
    if (!actor?.isRuinSkeeri || !(actor.health>0) || actor.areaId!==area || !deps?.hostileObjects?.has(actor)) return false;
    const state=tracked.get(actor)||remember(actor); // Do not duplicate an already tracked actor or async mount.
    mount(actor,state);
    return true;
  }
  function isLootableFlyingCorpse(actor) {
    return !(actor.health>0) && (actor.state==='dying'||actor.state==='corpse')
      && actor.areaId===area && actor.avatarRef?.group?.parent && actor.avatarRef.frontPlane && actor.avatarRef.backPlane
      && !actor.avatarRef.isCorpseMarker && !actor._corpseVisualRetired && !actor._wildlifeVisualsReleased
      && window.CreatureDeath?.getCorpseObjects?.()?.has?.(actor)===true;
  }
  function trackTzatzulCorpse(actor) {
    if (!isTzatzulActor(actor) || !isLootableFlyingCorpse(actor)) return false;
    actor.tzatzulIdentity ||= window.TzatzulRegistration.identityFor(area, stableIndex(actor));
    const state = tracked.get(actor) || remember(actor); // Direct death/promotion path bypasses the periodic discovery delay.
    reconcileGroup(actor,state);
    if (!state.rig) mount(actor,state);
    return true;
  }
  function foldCorpse(actor) {
    if (isSkeeriActor(actor)) { actor.skeeriFlightPose='perched'; actor.skeeriDivePitchRad=0; }
    else if (kind(actor)==='pingdort') { actor.pingdortFlightPose='perched'; actor.pingdortDivePitchRad=0; }
    else { actor.tzatzulFlightPose='perched'; actor.tzatzulDivePitchRad=0; }
  }
  function reconcileGroup(actor,state) {
    if (!state.group || (actor.avatarRef?.group===state.group && !actor._wildlifeVisualsReleased && state.group.parent)) return;
    if (state.wingflapActive) window.AudioSystem?.stopWingflapSfx?.(actor);
    state.wingflapActive=false; state.nextWingbeatAt=0; state.lastPose=null;
    if (state.rig) {
      clearOriginal(state);
      window.CreatureDeath?.releaseFlyingRigScorch?.(actor, state.rig.root);
      state.rig.dispose(); state.rig=null; debug.unmounts++;
    }
    state.group=null; state.impactPivot=null;
  }
  function init(injected = {}) {
    deps = injected; // Uses the same lifetime as WildlifeSpawn, not a private global creature roster.
    for (const actor of [...tracked.keys()]) release(actor, 'reinitialized');
    area = null;
    scanT = 0;
  }
  function usesLateSkeeriPresentation() {
    return lateSkeeriPresentation && !!area && (area==='map_i_dev_random_ruin' || window.SkeeriRuins?.active?.mapId===area); // Keep the ordinary tick as fallback in unrelated maps and standalone preview harnesses.
  }
  function tick(dt, activeArea = deps?.getCurrentArea?.()) {
    if (!deps?.hostileObjects || !activeArea) return 0;
    const step = Math.max(0, Math.min(.25, Number(dt) || 0));
    seconds += step;
    if (area !== activeArea) {
      for (const actor of [...tracked.keys()]) release(actor, 'area transition');
      area = activeArea; scanT = 0;
    }
    scanT -= step;
    if (scanT <= 0) {
      scanT = SCAN_PERIOD_S;
      debug.scans++;
      for (const actor of new Set([...deps.hostileObjects,...(deps.companionObjects||[])])) { // Include player-owned Pingdort companions in the same scan, never a second renderer.
        const isSkeeri = isSkeeriActor(actor) && (kind(actor) === 'skeeri' || Object.values(window.SkeeriRuins?.SPECIES || {}).some(spec => spec.key === kind(actor))); // Stable Skeeri can fly without allowing arbitrary hostile lookalikes to acquire ruin rigs.
        const isPingdort = kind(actor)==='pingdort' && (actor.isWildPingdort || actor.isCompanion); // Wild flocks and active trained companions get wings, not farm pen renderers.
        if (!isSkeeri && !isPingdort && ![window.TzatzulRegistration?.KIND, window.TzatzulRegistration?.HATCHLING_KIND].includes(kind(actor)) || actor.areaId !== area || !(actor.health > 0)) continue;
        if (actor.stableRole === 'shoulderPet') continue; // Native undeformed idle and head rig own the shoulder grip, not the alternate flying card.
        if (tracked.has(actor)) continue;
        if (!isSkeeri && !isPingdort) actor.tzatzulIdentity ||= window.TzatzulRegistration.identityFor(area, stableIndex(actor)); // Tzatzul retain their nest identity; Pingdort genotype tints are supplied on rig mount.
        remember(actor);
      }
      // The existing bounded scan also finds visible corpses after streaming or a death before mount.
      for (const actor of window.CreatureDeath?.getCorpseObjects?.() || []) {
        if (!tracked.has(actor)) trackTzatzulCorpse(actor);
      }
    }
    const camera = deps.getActiveCamera?.() || window.Combat?.deps?.getActiveCamera?.()
      || deps.camera || null; // Real combat camera; no new renderer or global camera mutation.
    const deferSkeeri=usesLateSkeeriPresentation(); // Evaluate map ownership once for this update.
    for (const [actor, state] of tracked) {
      const deferTzatzul = lateSkeeriPresentation && isTzatzulActor(actor); // One full authored solve at the final camera/pose checkpoint.
      if (isLootableFlyingCorpse(actor)) {
        foldCorpse(actor); // The shared corpse player rotates the same pivot used for live hits.
        reconcileGroup(actor,state);
        if (!state.rig) mount(actor,state);
        else if (deferTzatzul || (actor.isRuinSkeeri && deferSkeeri)) cueWingbeat(actor,state,'perched'); // Stop audio even if drawing is skipped.
        else if (actor.state === 'dying' || state.lastPose !== 'perched' || !state.lastCollapsed) present(actor, state, camera);
        continue;
      }
      if (actor.stableRole === 'shoulderPet' || actor.health <= 0 || actor.areaId !== area || (!deps.hostileObjects.has(actor) && !deps.companionObjects?.has?.(actor))) {
        release(actor, 'died, despawned or left area');
        continue;
      }
      reconcileGroup(actor,state);
      state.renderDt = step; // Existing wildlife renderer cadence drives hatchling hops.
      if (!state.rig) mount(actor, state);
      else if (!deferTzatzul && (!actor.isRuinSkeeri || !deferSkeeri)) present(actor, state, camera);
      if (deferTzatzul && (actor.prone || actor._downed || actor._impactRagdollPlayback || actor.tzatzulInNest)) cueWingbeat(actor,state,'perched'); // Interrupt sound even when the frame will not draw.
      if (actor.isRuinSkeeri && deferSkeeri) {
        // Dungeon birds render late; drive their existing wingbeat voice from simulation even when a render is skipped.
        cueWingbeat(actor,state,actor.skeeriFlightPose);
      }
    }
    return tracked.size;
  }
  if (lateSkeeriPresentation) window.RuntimeFrameScheduler.register('ruin-skeeri-presentation', () => {
    const camera = deps?.getActiveCamera?.() || window.Combat?.deps?.getActiveCamera?.() || deps?.camera || null; // Use the final active camera, after native actor updates.
    for (const [actor,state] of tracked) {
      const tzatzul = isTzatzulActor(actor); // Tzatzul need the same final native-write barrier outside ruins.
      if ((!tzatzul && !(actor.isRuinSkeeri && usesLateSkeeriPresentation())) || actor.areaId!==area || state.removed) continue;
      if (isLootableFlyingCorpse(actor)) {
        foldCorpse(actor);
        reconcileGroup(actor,state);
        if (!state.rig) mount(actor,state);
      } else {
        if (!(actor.health>0) || actor.stableRole === 'shoulderPet' || (!deps?.hostileObjects?.has(actor) && !deps?.companionObjects?.has?.(actor))) {
          release(actor,'removed before draw'); // Do not keep stale meshes or sound after a same-frame removal.
          continue;
        }
        reconcileGroup(actor,state); // Native promotion can replace the avatar between the tick and draw.
        if (!state.rig) mount(actor,state);
      }
      if (state.rig && state.group?.parent && !actor._wildlifeVisualsReleased) {
        // Native AI, blink, camera and combat tint all finish after the ordinary wildlife tick.
        // Only settled, already-folded Tzatzuls can skip the full pose solve.
        if (!tzatzul || actor.state !== 'corpse' || !state.lastCollapsed || state.lastPose !== 'perched'
          || state.rig.root.parent !== (impactPivot(actor,state.group) || state.group)) present(actor,state,camera);
        else {
          hideNativePlanes(actor,state);
          repairPalette(actor,state);
        }
      } else cueWingbeat(actor,state,'perched');
    }
  }, {phase:'pre-render',owner:'TzatzulLiveVisuals',when:()=>tracked.size>0 && !!area && (deps?.getCurrentArea?.() ?? area)===area});
  function belongsToScene(node, scene) {
    for (let parent = node; parent; parent = parent.parent) if (parent === scene) return true;
    return false;
  }

  function resolveCarryPlacement(prey, bird, group, scene) {
    if (!prey?.tzatzulCapturedBy || (bird?._tzFlight?.captive !== prey && !bird?.coopCopy) || !(prey.health > 0)
      || !group?.parent || group.visible === false || !belongsToScene(group, scene)) return null;
    const state = tracked.get(bird); // Flight owns the capture record; this map only supplies the carrier's live art.
    const rig = state?.rig;
    if (!rig?.talonCarry || !rig.root?.parent || !rigAttached(state)
      || rig.root.visible === false || !belongsToScene(rig.root, scene)) {
      debug.captivePoseUnavailable++;
      debug.lastCaptivePose = 'waiting for carrier rig';
      return null;
    }
    const THREE = window.THREE, animal = prey !== deps.player && !prey.isBandit; // The live actor, including clothing and genotype, is the payload.
    state.payload ||= { frame: new THREE.Object3D(), object: new THREE.Object3D(),
      worldScale: new THREE.Vector3(), position: new THREE.Vector3(), quaternion: new THREE.Quaternion(),
      decomposedScale: new THREE.Vector3(), inverse: new THREE.Matrix4(), matrix: new THREE.Matrix4() };
    const payload = state.payload; // Scratch transforms are allocated once per bird, rather than per animation frame.
    if (payload.frame.parent !== rig.root) { rig.root.add(payload.frame); payload.frame.add(payload.object); }
    rig.root.getWorldScale(payload.worldScale);
    let source = deps.getTzatzulCarryAnchor?.(prey); // Player and animal anchors come from the live game's canonical resolver.
    if (!source && prey.isBandit) {
      const appearance = prey.rosterRecord?.appearance || prey.avatarRef?.profile || {};
      const profile = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.[appearance.speciesId + '::' + appearance.gender];
      const posterior = profile?.anchors?.posterior;
      const height = Number(prey.avatarRef?.modelHeight) || 1; // Same profile-derived portrait dimensions as the Furniture Editor's humanoid hold preview.
      source = { ...(posterior?.position || {}), y: window.HOBUNJI_ATTACHMENT_RIG_MATH?.characterPosteriorY?.(profile?.posteriorRule, height, prey.avatarRef?.group?.userData?.handAttachY) || 0, rotationDeg:posterior?.rotationDeg };
    }
    source ||= { x:0, y:0, z:0 };
    const anchor = { position: animal ? { x:-(source.z || 0), y:source.y || 0, z:source.x || 0 } : source,
      rotation: source.rotationDeg };
    window.FlyingAnimalRig.placeTalonPayload(payload.frame, payload.object,
      { ...rig.talonCarry, birdScale: Math.max(.01, Math.abs(payload.worldScale.x)) },
      animal ? 'animal' : 'humanoid', anchor);
    if (animal) payload.object.rotateY(-Math.PI / 2); // Same X-normal to Z-normal adapter as the authored animal preview.
    payload.frame.updateWorldMatrix(true, true);
    group.parent.updateWorldMatrix(true, false);
    payload.inverse.copy(group.parent.matrixWorld).invert();
    payload.matrix.multiplyMatrices(payload.inverse, payload.object.matrixWorld);
    // Decompose into scratch, away from the live rig. Its size remains owned by native animation.
    payload.matrix.decompose(payload.position, payload.quaternion, payload.decomposedScale);
    payload.quaternion.normalize();
    return payload;
  }

  function applyCarryPlacement(prey, group, placement, undo) {
    const applied = window.ActorRigCompositor.applyRenderPose(
      group, CARRY_POSE_OWNER, placement.position, placement.quaternion, undo);
    if (applied) debug.captivePoseFrames++;
    else debug.captivePoseConflicts++;
    debug.lastCaptivePose = applied ? (prey === deps.player ? 'player placed' : 'creature placed') : 'root already owned';
    return applied;
  }

  // The player body composer owns this transaction so its other whole-body
  // effects and scene-sibling attachments share the same render and rollback.
  function getPlayerCarryPlacement(group, scene) {
    const prey = deps?.player; // Use the registered gameplay player and the composer's actual root.
    if (!prey?.tzatzulCapturedBy) return null;
    const bird = window.TzatzulFlightRuntime?.carrierOf(prey); // Direct lookup, including consecutive grabs by different birds.
    return resolveCarryPlacement(prey, bird, group, scene);
  }

  function restoreWildlifeCarry() {
    while (carryUndo.length) {
      try { carryUndo.pop()(); }
      catch (error) { debug.lastError = String(error); }
    }
  }

  window.RenderHooks?.register({
    id: 'tzatzul-wildlife-carry',
    owner: 'tzatzul-live-visuals.js',
    order: window.RenderHooks.ORDER.ACTOR_RENDER_PLACEMENT,
    scope: 'frame',
    appliesTo: ctx => ctx.worldScene && !carryUndo.length && !!window.TzatzulFlightRuntime?.hasCaptives(),
    before(ctx) {
      try {
        window.TzatzulFlightRuntime.forEachCaptive((prey, bird) => {
          if (prey === deps?.player) return;
          const group = prey.avatarRef?.group; // Resolve the present rig, including a streamed-in replacement.
          const placement = resolveCarryPlacement(prey, bird, group, ctx.scene); // Reused per-carrier scratch.
          if (placement) applyCarryPlacement(prey, group, placement, carryUndo);
        });
      } catch (error) {
        restoreWildlifeCarry();
        throw error;
      }
    },
    after: restoreWildlifeCarry,
  });

  function ownsRigMesh(actor, mesh) {
    const root = tracked.get(actor)?.rig?.root; // Only materials belonging to this particular live wing rig may be scorched in place.
    if (!root) return false;
    for (let node = mesh; node; node = node.parent) if (node === root) return true;
    return false;
  }
  function snapshot() {
    return { ...debug, activeArea: area, tracked: tracked.size,
      liveRigs: [...tracked.values()].filter(state => !!state.rig).length,
      loading: [...tracked.values()].filter(state => state.loading).length };
  }
  window.TzatzulLiveVisuals = Object.freeze({ init, tick, snapshot, release, syncImpactPivot, ownsRigMesh, restoreDeathTint, trackRuinSkeeri, trackTzatzulCorpse, updateCompanionLocomotion, companionLift, companionBodyY, tryCompanionFlightStep, getPlayerCarryPlacement,
    applyPlayerCarryPlacement: (group, placement, undo) => applyCarryPlacement(deps.player, group, placement, undo) });
})();
