(() => {
  'use strict';
  if (window.AnimalSleepPresentation) return;

  const SLEEP_SCALE_Y = 0.75; // Authoritative visual Y multiplier for every visible sleeping animal.
  const LEGACY_SLEEP_SCALE_Y = 0.5; // Normalizes older barn/wilderness callers that still author their pre-render pose at 50%.
  const DEFAULT_SLEEP_HEAD_DOWN_DEG = 30; // Fallback downward pitch when an animal head rig does not publish its authored max angle.
  const STATIC_SLEEP_PREFIXES = ['barn_sleep_', 'nest_sleep_', 'incubator_sleep_']; // Names emitted by the three existing static sleeper builders.
  const SLEEP_COMPOSE_RETRY_MS = 2000; // Back off before retrying an unavailable closed-eye artwork frame.
  const MAX_CACHED_SLEEP_FRAMES = 96; // LRU bound: scar routing adds an entry per veteran signature, so the cache must not grow for a whole session.

  let farmDeps = null; // Captured from FarmAnimals.init for live outdoor livestock.
  let combatDeps = null; // Captured from Combat.init for live wilderness animals.
  const PRE_RENDER_SCHEDULER_ID = 'animal-sleep-presentation-pre-render'; // Used to prepare all sleep-only render state once after simulation and before the frame's first gameplay render pass.
  const RESTORE_SCHEDULER_ID = 'animal-sleep-presentation-restore'; // Used to restore authored/simulation transforms once after every gameplay render pass has completed.
  let schedulerRegistered = false; // Set by installSchedulerOwnership() and exposed in mobile diagnostics to catch a missing shared-frame hookup.
  let preparedFrames = 0; // Incremented by the pre-render scheduler callback so Pixel Probe/debug copies can verify once-per-frame cadence.
  let restoredFrames = 0; // Incremented by the post-game scheduler callback so stuck temporary transforms are visible in diagnostics.
  let lastPreparedFrameId = 0; // Records the scheduler frame most recently prepared for rendering.
  let lastRestoredFrameId = 0; // Records the scheduler frame most recently restored after rendering.
  let boundsScans = 0; // Cumulative Box3.setFromObject calls used only when a sleeper needs generic ground-preserving rescaling.
  let frameBoundsScans = 0; // Reset at each pre-render checkpoint so one-frame grounding cost is visible without profiling enabled.
  let lastPreparedBoundsScans = 0; // Number of hierarchy bounds scans performed by the most recent sleep preparation frame.
  let groundingCacheHits = 0; // Number of rescale operations that reused a previously measured ground-preserving Y coefficient.
  let groundingCacheMisses = 0; // Number of rescale operations that had to measure exact bounds before caching the coefficient.
  let externalRenderDepth = 0; // Nesting guard for explicit secondary live-scene renders such as Farm layout and Pixel Probe.
  let externalRenderPrepared = false; // True only when the outermost explicit secondary render scope applied temporary sleep transforms itself.
  let externalRenderScopes = 0; // Mobile-visible count of deliberate out-of-band render scopes; ordinary gameplay never increments this.
  let lastExternalContext = null; // Label of the most recent explicit secondary render consumer for mobile diagnostics.
  let run2Redirects = 0; // Mobile-visible count of static sleeper composites redirected to run2.
  let closedEyeComposites = 0; // Mobile-visible count of unique permanent-closed-eye sleep composites requested.
  let headDownApplications = 0; // Mobile-visible count of visible sleepers whose head pose was forced downward.
  let bodyFacingLocks = 0; // Mobile-visible count of outdoor sleeper body-facing corrections applied before draw.
  let liveSleepFrames = 0; // Mobile-visible count of live outdoor/wilderness sleeper render adjustments.
  let lastContext = null; // Mobile-visible label for the most recently corrected sleeper.

  const staticSleepers = new Map(); // group -> { avatarRef, kind }; retains the head controller for barn/nest/incubator sleepers.
  const liveFrameStates = new WeakMap(); // Live entity -> original plane maps and sleep-only body-facing state so waking restores ordinary behavior.
  const externalSleepers = new Map(); // Named-animal NPCs and other non-livestock actors opt into the same sleep presentation through callbacks instead of duplicating pose/eye logic.
  const frameCache = new Map(); // kind|frame|genotype -> successful pairs or retryable failed entries for sleeping presentation.
  let failedSleepComposites = 0; // Mobile-visible counter for async closed-eye texture composition failures.
  let lastSleepComposeError = null; // Last sleep-layer failure shown in getDebug() instead of requiring a desktop console.
  const temporaryTransforms = []; // Compositor rollback stacks per sleeper, restored after all gameplay render passes.
  const activeSleepGroups = new WeakSet(); // Prevent double-flattening when secondary renders reuse a prepared sleeper.
  let sleepTransformConflicts = 0; // Mobile diagnostics for poses owned by another action.
  const groundingScaleCoefficients = new WeakMap(); // group -> parent-local Y correction per unit of group.scale.y; measured once from exact Box3 bounds, then reused.

  let boxBefore = null; // Lazily allocated Box3 used to preserve visible ground contact while rescaling.
  let boxAfter = null; // Paired Box3 for the post-scale bottom measurement.
  let parentScale = null; // Lazily allocated Vector3 used to convert world-bottom corrections into local Y.

  function nowMs() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  }

  function isStaticSleepName(name) {
    const text = String(name || '');
    return STATIC_SLEEP_PREFIXES.some(prefix => text.startsWith(prefix));
  }

  function kindFromOptions(options, name) {
    const explicit = String(options?.creatureId || options?.animalId || '').trim();
    if (explicit) return explicit;
    const text = String(name || '');
    if (text.startsWith('barn_sleep_')) return text.slice('barn_sleep_'.length).split('_')[0] || null;
    return null;
  }

  function frameDescriptor(kind, def = null, sleeping = true) {
    const rendererSpec = window.CreatureGeneticsRender?.SPECIES?.[kind];
    const idle = rendererSpec?.base?.idle || def?.sprites?.idle || null;
    const run2 = rendererSpec?.base?.run2 || def?.sprites?.run?.[1] || null;
    if (sleeping && run2) return { frame: 'run2', url: run2, usesRun2: true };
    return { frame: 'idle', url: idle || run2, usesRun2: false };
  }

  function blinkOverlayFor(kind) {
    return window.CreatureGeneticsRender?.SPECIES?.[kind]?.eyeOverlay?.blink || null;
  }

  function sourceScaleForStatic(group) {
    const name = String(group?.name || '');
    if (name.startsWith('nest_sleep_') || name.startsWith('incubator_sleep_')) {
      const configured = Number(window.BARN_INCUBATOR_CONFIG?.visuals?.sleepScaleY);
      return Number.isFinite(configured) && configured > 0 ? configured : LEGACY_SLEEP_SCALE_Y;
    }
    return LEGACY_SLEEP_SCALE_Y;
  }

  function registerStaticSleeper(group, kind, avatarRef = null) {
    if (!group || !isStaticSleepName(group.name)) return group;
    group.userData ||= {};
    group.userData.animalSleepKind = kind || group.userData.animalSleepKind || null;
    group.userData.animalSleepSourceScaleY = sourceScaleForStatic(group);
    if (avatarRef) group.userData.animalSleepAvatarRef = avatarRef;
    staticSleepers.set(group, {
      avatarRef: avatarRef || group.userData.animalSleepAvatarRef || null,
      kind: kind || group.userData.animalSleepKind || null,
    });
    return group;
  }

  function patchPngAnimalBuilder() {
    const api = window.PNGPlaneAvatar;
    if (!api || api.__animalSleepPresentationBuilderPatched || typeof api.buildAnimalPlaneAvatarModel !== 'function') return false;
    const original = api.buildAnimalPlaneAvatarModel;
    api.buildAnimalPlaneAvatarModel = function sleepAwareAnimalAvatarBuilder(THREE_NS, spriteUrl, options = {}) {
      const avatarRef = original.apply(this, arguments);
      const group = avatarRef?.group;
      if (group && isStaticSleepName(group.name || options?.name)) {
        registerStaticSleeper(group, kindFromOptions(options, group.name || options?.name), avatarRef);
      }
      return avatarRef;
    };
    api.__animalSleepPresentationBuilderPatched = true;
    return true;
  }

  // Static baby/barn builds explicitly provide their avatar; never steal a
  // same-species wild/companion composition merely because a sleeper was created first.
  function composeStaticFrame(group, kind, genotype, eyesClosed = true) {
    const renderer = window.CreatureGeneticsRender;
    if (typeof renderer?.composeFrame !== 'function') return Promise.resolve(null);
    const descriptor = frameDescriptor(kind, window.CREATURE_DB?.[kind], true);
    if (group && isStaticSleepName(group.name)) {
      registerStaticSleeper(group, kind, group.userData?.animalSleepAvatarRef || null);
      group.userData.animalSleepGenotype = genotype || null;
      group.userData.animalSleepFrame = descriptor.frame;
      group.userData.animalSleepBlinkOverlay = blinkOverlayFor(kind);
    }
    if (descriptor.usesRun2) run2Redirects++;
    return renderer.composeFrame(kind, descriptor.frame, genotype, eyesClosed);
  }

  function patchFarmAnimals() {
    const api = window.FarmAnimals;
    if (!api || api.__animalSleepPresentationInitPatched || typeof api.init !== 'function') return false;
    const original = api.init;
    api.init = function sleepPresentationFarmInit(injectedDeps) {
      farmDeps = injectedDeps || farmDeps;
      return original.apply(this, arguments);
    };
    api.__animalSleepPresentationInitPatched = true;
    return true;
  }

  function patchCombat() {
    const api = window.Combat;
    if (!api || api.__animalSleepPresentationInitPatched || typeof api.init !== 'function') return false;
    combatDeps = api.deps || combatDeps;
    const original = api.init;
    api.init = function sleepPresentationCombatInit(injectedDeps) {
      combatDeps = injectedDeps || combatDeps;
      return original.apply(this, arguments);
    };
    api.__animalSleepPresentationInitPatched = true;
    return true;
  }

  function chainFutureGlobal(name, patch) {
    if (window[name]) { patch(); return; }
    const descriptor = Object.getOwnPropertyDescriptor(window, name);
    if (descriptor && descriptor.configurable === false) return;
    if (descriptor && typeof descriptor.set === 'function') {
      const priorGet = descriptor.get;
      const priorSet = descriptor.set;
      Object.defineProperty(window, name, {
        configurable: descriptor.configurable !== false,
        enumerable: descriptor.enumerable !== false,
        get() { return priorGet ? priorGet.call(window) : undefined; },
        set(value) {
          priorSet.call(window, value);
          patch();
        },
      });
      return;
    }
    let value = descriptor?.value;
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: descriptor?.enumerable !== false,
      get() { return value; },
      set(next) { value = next; patch(); },
    });
  }

  function setTextureColorSpace(texture) {
    const THREE_NS = window.THREE || globalThis.THREE;
    if (!texture || !THREE_NS) return texture;
    if ('colorSpace' in texture && THREE_NS.SRGBColorSpace) texture.colorSpace = THREE_NS.SRGBColorSpace;
    else if ('encoding' in texture && THREE_NS.sRGBEncoding !== undefined) texture.encoding = THREE_NS.sRGBEncoding;
    texture.needsUpdate = true;
    return texture;
  }

  function pairFromCanvas(canvas) {
    const THREE_NS = window.THREE || globalThis.THREE;
    if (!THREE_NS?.CanvasTexture || !canvas) return null;
    const front = setTextureColorSpace(new THREE_NS.CanvasTexture(canvas));
    const back = setTextureColorSpace(new THREE_NS.CanvasTexture(canvas));
    if (THREE_NS.RepeatWrapping !== undefined) back.wrapS = THREE_NS.RepeatWrapping;
    back.repeat?.set?.(-1, 1);
    back.offset?.set?.(1, 0);
    return { front, back };
  }

  function renderGenotypeFor(entity, genotype) {
    // Veteran owner: sleep composites must carry scars like ordinary
    // animation, or a sleeping veteran shows colored-but-unscarred all night.
    return window.VeteranWildlife?.renderGenotypeFor?.(entity) ?? genotype ?? null;
  }

  function frameCacheKey(kind, frame, genotype, eyesClosed = true) {
    let signature = '';
    try {
      signature = window.CreatureGeneticsRender?.genotypeSignature?.(kind, genotype) || JSON.stringify(genotype || null);
    } catch (_) { signature = String(genotype?.id || 'plain'); }
    return `${kind}|${frame}|${signature}|sleep-eyes-${eyesClosed ? 'closed' : 'open'}`; // Same sleep body frame can be rendered with open eyes during authored dialogue.
  }

  function sleepTextureEntry(kind, genotype, def = null, eyesClosed = true, frameOverride = null) {
    const descriptor = frameOverride ? { frame: frameOverride } : frameDescriptor(kind, def, true);
    const renderer = window.CreatureGeneticsRender;
    if (!renderer?.composeFrame) return null;
    const key = frameCacheKey(kind, descriptor.frame, genotype, eyesClosed);
    let entry = frameCache.get(key);
    if (entry) {
      if (!entry.retryAt || nowMs() < entry.retryAt) {
        frameCache.delete(key); // Refresh LRU order for frames sleepers actually reuse.
        frameCache.set(key, entry);
        return entry; // Never retry an unavailable texture every render frame.
      }
      frameCache.delete(key);
    }
    entry = { key, descriptor, blinkOverlay: blinkOverlayFor(kind), pair: null, promise: null, retryAt: 0 }; // Failure state expires after a short cooldown.
    if (eyesClosed) closedEyeComposites++;
    entry.promise = (async () => {
      let pair = null;
      try {
        // Closed sleepers use the species' *_blink.png overlay. External named
        // sleepers can deliberately request the same run2/head-down sleep body
        // with awake eyes while an authored conversation is active.
        let canvas = await renderer.composeFrame(kind, descriptor.frame, genotype || null, eyesClosed);
        if (canvas) canvas = window.CreatureTextureCache?.fitGeneratedCanvas?.(canvas) || canvas; // Same display-size bound as awake genotype frames.
        pair = canvas ? pairFromCanvas(canvas) : null;
      } catch (error) {
        lastSleepComposeError = String(error?.message || error); // Includes canvas resize/GPU preparation, not only asset composition.
      }
      entry.pair = pair;
      if (!pair) {
        failedSleepComposites++;
        entry.retryAt = nowMs() + SLEEP_COMPOSE_RETRY_MS;
        lastSleepComposeError ||= `Sleep texture unavailable for ${kind}/${descriptor.frame}`;
        window.__farmLog?.(`[animal-sleep] ${kind}/${descriptor.frame} failed; retrying after cooldown: ${lastSleepComposeError}`, 'warn');
      } else {
        lastSleepComposeError = null;
      }
      return pair;
    })();
    frameCache.set(key, entry);
    while (frameCache.size > MAX_CACHED_SLEEP_FRAMES) {
      const oldestKey = frameCache.keys().next().value;
      const oldest = frameCache.get(oldestKey);
      frameCache.delete(oldestKey);
      // A still-bound evicted pair re-uploads from its canvas on next use;
      // disposing only releases the GPU copy of a frame nobody reuses.
      oldest?.pair?.front?.dispose?.();
      oldest?.pair?.back?.dispose?.();
    }
    return entry;
  }

  function animalPlaneMaterials(group) {
    const out = [];
    group?.traverse?.(child => {
      if (!child?.material) return;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if (!material) continue;
        if (child.name?.endsWith('_front_plane')) out.push({ material, side: 'front' });
        else if (child.name?.endsWith('_back_plane')) out.push({ material, side: 'back' });
      }
    });
    return out;
  }

  function captureOriginalMaps(entity, group) {
    let state = liveFrameStates.get(entity);
    if (state?.group === group) return state;
    const planeMaterials = animalPlaneMaterials(group); // Captured only on sleep entry/group replacement, not for every awake animal in the scene.
    state = {
      group,
      sleeping: false,
      planeMaterials,
      originals: planeMaterials.map(entry => ({ material: entry.material, map: entry.material.map })),
      entry: null,
      sleepBodyYaw: null,
    };
    liveFrameStates.set(entity, state);
    return state;
  }

  // Mirror-capable back cards reuse the front texture (see PNGPlaneAvatar.backMapFor).
  function mapForSide(entry, pair) {
    if (!pair) return null;
    if (entry.side !== 'back') return pair.front;
    return window.PNGPlaneAvatar?.backMapFor?.(entry.material, pair) || pair.back;
  }

  function applyPair(group, pair, cachedMaterials = null) {
    if (!pair || !group) return false;
    let applied = 0;
    const materials = cachedMaterials || animalPlaneMaterials(group); // Static sleepers may not have a live entity state; live sleepers reuse their cached plane list.
    for (const entry of materials) {
      const map = mapForSide(entry, pair);
      if (!map || entry.material.map === map) continue;
      entry.material.map = map;
      entry.material.needsUpdate = true;
      applied++;
    }
    return applied > 0;
  }

  function setLiveFrame(entity, group, kind, genotype, def, sleeping, eyesClosed = true, frameOverride = null) {
    if (!entity || !group || !kind) return;
    let state = liveFrameStates.get(entity);
    if (!sleeping) {
      if (!state?.sleeping) return; // Awake animals that have never slept incur no avatar traversal or texture snapshot at all.
      if (state.group !== group) {
        liveFrameStates.delete(entity); // A replaced awake avatar already owns its correct maps; stale detached-group state is irrelevant.
        return;
      }
      for (let index = 0; index < state.originals.length; index++) {
        const original = state.originals[index];
        if (!original.material) continue;
        const plane = state.planeMaterials[index];
        const sleepMap = state.entry?.pair && plane ? mapForSide(plane, state.entry.pair) : null;
        // Normal farm/wilderness animation runs before this checkpoint. If it
        // already replaced the sleep texture with a fresh awake/blink frame,
        // leave that authoritative map alone instead of resurrecting the
        // snapshot captured when sleep began.
        if (!sleepMap || original.material.map !== sleepMap) continue; // Restore only a sleep texture this presenter actually owns; never clobber a fresh awake map or an unresolved sleep composite.
        original.material.map = original.map;
        original.material.needsUpdate = true;
      }
      state.sleeping = false;
      state.entry = null;
      state.sleepBodyYaw = null;
      return;
    }
    state = captureOriginalMaps(entity, group);
    if (!state.sleeping) state.sleepBodyYaw = null; // A fresh sleep period captures a fresh last-travel heading below.
    state.sleeping = true;
    const entry = sleepTextureEntry(kind, renderGenotypeFor(entity, genotype), def, eyesClosed, frameOverride);
    if (!entry) return;
    if (entry.pair) {
      state.entry = entry; // Keep ownership of the visible sleep maps until the replacement composite is ready.
      applyPair(group, entry.pair, state.planeMaterials);
    } // Reasserted once each pre-render frame after normal blink/animation updates.
  }

  function forceHeadDown(avatarRef, entity = null) {
    if (!avatarRef) return false;
    const authoredMax = Number(avatarRef.headRig?.rig?.maxDeg);
    const targetDeg = Number.isFinite(authoredMax) ? authoredMax : DEFAULT_SLEEP_HEAD_DOWN_DEG;
    let applied = false;
    if (typeof avatarRef.setHeadRotation === 'function') {
      avatarRef.setHeadRotation(targetDeg);
      applied = true;
    } else if (typeof avatarRef.updateHeadRotation === 'function') {
      avatarRef.updateHeadRotation(targetDeg, 999); // Large delta snaps older rigs to the same authored downward limit.
      applied = true;
    }
    if (typeof avatarRef.updateHeadYaw === 'function') {
      avatarRef.updateHeadYaw(0, 999); // Sleeping heads face neutrally forward rather than tracking a nearby player sideways.
    }
    if (entity) entity._lookAtDebug = null; // Prevents debug/interaction rays from implying a sleeping animal is still looking at the player.
    avatarRef.group?.updateMatrixWorld?.(true);
    if (applied) headDownApplications++;
    return applied;
  }

  function lockFarmSleepBody(animal, group) {
    if (!animal || !group?.rotation) return false;
    const state = liveFrameStates.get(animal) || captureOriginalMaps(animal, group);
    if (!state.sleeping) return false;
    if (!Number.isFinite(state.sleepBodyYaw)) {
      const travelYaw = Number(animal.targetRot); // Last authored movement heading stays independent of player-look body facing.
      const logicalYaw = Number(animal.groupRot); // Fallback for older farm entities without targetRot.
      const renderedYaw = Number(group.rotation.y); // Final fallback keeps the existing body pose stable.
      state.sleepBodyYaw = Number.isFinite(travelYaw)
        ? travelYaw
        : (Number.isFinite(logicalYaw) ? logicalYaw : (Number.isFinite(renderedYaw) ? renderedYaw : 0));
    }
    animal.groupRot = state.sleepBodyYaw; // Prevents the next awake-style update from accumulating player-facing drift while sleep continues.
    group.rotation.y = state.sleepBodyYaw;
    group.updateMatrixWorld?.(true);
    bodyFacingLocks++;
    return true;
  }

  function ensureStaticPresentation(group, record) {
    if (!group?.parent || group.visible === false) return;
    const kind = record?.kind || group.userData?.animalSleepKind;
    if (kind) {
      const entry = sleepTextureEntry(kind, group.userData?.animalSleepGenotype, window.CREATURE_DB?.[kind]);
      record.planeMaterials ||= animalPlaneMaterials(group); // Static sleeper hierarchy is stable; cache its two plane materials after first use.
      if (entry?.pair) applyPair(group, entry.pair, record.planeMaterials);
      group.userData.animalSleepBlinkOverlay = entry?.blinkOverlay || blinkOverlayFor(kind);
    }
    forceHeadDown(record?.avatarRef || group.userData?.animalSleepAvatarRef || null);
  }

  function worldBottom(group, box) {
    if (!group || !box?.setFromObject) return NaN;
    try {
      group.updateMatrixWorld?.(true);
      box.setFromObject(group);
      boundsScans++;
      frameBoundsScans++;
      return Number(box.min?.y);
    } catch (_) { return NaN; }
  }

  function claimScaleTransform(group, owner, undo) {
    undo.push(() => group.updateMatrixWorld?.(true)); // Refresh world matrices only after the compositor has restored local transforms.
    if (window.ActorRigCompositor?.captureRenderTransforms([group], owner, undo, false, ['position', 'scale'])) return true;
    undo.pop();
    sleepTransformConflicts++;
    return false;
  }

  function rollbackScaleTransform(undo) {
    for (let i = undo.length - 1; i >= 0; i--) {
      try { undo[i](); } catch (_) { /* Restore other sleeper properties even on a failed matrix refresh. */ }
    }
    undo.length = 0;
  }

  function groundingCorrectionForScale(group, originalScaleY, targetScaleY) {
    const scaleDeltaY = targetScaleY - originalScaleY; // Used by both render-time sleep scaling and camera face projection to reproduce the same ground-preserving shift.
    if (Math.abs(scaleDeltaY) < 1e-8) return 0;
    const cachedGroundingCoefficient = groundingScaleCoefficients.get(group); // Reused by every later frame so face targeting and rendering avoid repeated hierarchy bounds scans.
    if (Number.isFinite(cachedGroundingCoefficient)) {
      groundingCacheHits++;
      return cachedGroundingCoefficient * scaleDeltaY;
    }

    const THREE_NS = window.THREE || globalThis.THREE;
    boxBefore ||= THREE_NS?.Box3 ? new THREE_NS.Box3() : null;
    boxAfter ||= THREE_NS?.Box3 ? new THREE_NS.Box3() : null;
    parentScale ||= THREE_NS?.Vector3 ? new THREE_NS.Vector3(1, 1, 1) : null;
    if (!boxBefore || !boxAfter) return 0;

    const undo = []; // Bounds measurement temporarily changes the same authored scale and must also be scoped.
    if (!claimScaleTransform(group, 'animal-sleep-grounding-probe', undo)) return 0;
    groundingCacheMisses++;
    const originalPositionY = Number(group.position?.y) || 0; // Restored before returning because this helper measures without owning visible render state.
    let correctionY = 0; // Returned to whichever caller is projecting or applying the target scale.
    try {
      group.scale.y = originalScaleY;
      group.position.y = originalPositionY;
      const bottomBefore = worldBottom(group, boxBefore);
      group.scale.y = targetScaleY;
      const bottomAfter = worldBottom(group, boxAfter);
      if (Number.isFinite(bottomBefore) && Number.isFinite(bottomAfter)) {
        let parentScaleY = 1; // Converts the measured world-space bottom delta back into the group's parent-local position units.
        try {
          if (group.parent?.getWorldScale && parentScale) {
            group.parent.getWorldScale(parentScale);
            parentScaleY = Number(parentScale.y) || 1;
          }
        } catch (_) {}
        correctionY = (bottomBefore - bottomAfter) / parentScaleY;
        groundingScaleCoefficients.set(group, correctionY / scaleDeltaY); // Shared by the later pre-render transform and cinematic target projection.
      }
    } finally {
      rollbackScaleTransform(undo);
    }
    return correctionY;
  }

  function projectExternalSleeperWorldPoint(entity, worldPoint) {
    const x = Number(worldPoint?.x), y = Number(worldPoint?.y), z = Number(worldPoint?.z); // Validated inputs are copied so the camera never mutates its raw face sample.
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    const config = externalSleepers.get(entity); // Uses the same external-sleeper registration consumed by the pre-render sleep pass.
    const avatarRef = (typeof config?.avatarRef === 'function' ? config.avatarRef() : config?.avatarRef) || entity?.animalAvatarRef;
    const group = avatarRef?.group || (typeof config?.group === 'function' ? config.group() : config?.group) || entity?.avatarGroup;
    const sleeping = config ? externalSleepingState(entity, config) : entity?._animalSleepRequested === true; // Mirrors the exact body override consumed by the render pass so cinematic face projection cannot target a stale sleeping pose.
    const THREE_NS = window.THREE || globalThis.THREE;
    if (!sleeping || !group?.parent || !group?.scale || !group?.position || !THREE_NS?.Vector3
      || typeof group.worldToLocal !== 'function' || typeof group.localToWorld !== 'function') {
      return new THREE_NS.Vector3(x, y, z);
    }

    if (activeSleepGroups.has(group)) return new THREE_NS.Vector3(x, y, z); // Already drawn in the exact sleep frame; do not flatten it twice.
    group.updateMatrixWorld?.(true);
    const localPoint = group.worldToLocal(new THREE_NS.Vector3(x, y, z)); // Used to replay the face point through the exact temporary group transform applied immediately before rendering.
    const originalScaleY = Number(group.scale.y) || 1; // Restored synchronously after projection; no sleep-only transform leaks into simulation.
    const originalPositionY = Number(group.position.y) || 0; // Restored with scaleY even if matrix projection throws.
    const targetScaleY = originalScaleY * SLEEP_SCALE_Y; // Matches applyExternalSleepers(), which authors named-animal NPCs upright before the common 0.75× sleep flattening.
    const correctionY = groundingCorrectionForScale(group, originalScaleY, targetScaleY); // Predicts the same floor-preserving Y shift that pre-render will apply.
    const undo = []; // The camera projection cannot leave a modified rig behind.
    if (!claimScaleTransform(group, 'animal-sleep-face-projection', undo)) return new THREE_NS.Vector3(x, y, z);
    try {
      group.scale.y = targetScaleY;
      group.position.y = originalPositionY + correctionY;
      group.updateMatrixWorld?.(true);
      return group.localToWorld(localPoint);
    } finally {
      rollbackScaleTransform(undo);
    }
  }

  function applyTemporaryScale(group, ratio, contextLabel) {
    const numericRatio = Number(ratio);
    if (!group?.scale || !group?.position || !Number.isFinite(numericRatio) || numericRatio <= 0 || Math.abs(numericRatio - 1) < 1e-5) return false;

    if (activeSleepGroups.has(group)) return false;
    const originalScaleY = Number(group.scale.y) || 1;
    const originalPositionY = Number(group.position.y) || 0;
    const targetScaleY = originalScaleY * numericRatio;
    const correctionY = groundingCorrectionForScale(group, originalScaleY, targetScaleY); // Shared with cinematic face projection so both see the exact same final sleeping geometry.
    const undo = []; // Stored before mutating so scheduler/external-render failures still roll back.
    if (!claimScaleTransform(group, 'animal-sleep-scale', undo)) return false;
    temporaryTransforms.push({ group, undo });
    activeSleepGroups.add(group);
    group.scale.y = targetScaleY;
    group.position.y = originalPositionY + correctionY;
    group.updateMatrixWorld?.(true);
    lastContext = contextLabel || group.name || 'sleeping animal';
    return true;
  }

  function restoreTemporaryTransforms() {
    for (let index = temporaryTransforms.length - 1; index >= 0; index--) {
      const entry = temporaryTransforms[index];
      rollbackScaleTransform(entry.undo);
      activeSleepGroups.delete(entry.group);
    }
    temporaryTransforms.length = 0;
  }

  function applyStaticSleepers() {
    for (const [group, record] of staticSleepers) {
      if (!group?.parent) { staticSleepers.delete(group); continue; }
      ensureStaticPresentation(group, record);
      const sourceScale = Number(group.userData?.animalSleepSourceScaleY) || LEGACY_SLEEP_SCALE_Y;
      applyTemporaryScale(group, SLEEP_SCALE_Y / sourceScale, group.name);
    }
  }

  function applyFarmSleepers() {
    const animals = farmDeps?.animalObjects;
    if (!animals || typeof animals[Symbol.iterator] !== 'function') return;
    const awakeMin = Number(window.OutdoorLivestockWelfare?.constants?.OUTDOOR_AWAKE_MIN_SCALE_Y) || 0.8;
    for (const animal of animals) {
      const avatarRef = animal?.avatarRef;
      const group = avatarRef?.group;
      if (!group?.parent || group.visible === false) continue;
      const blend = Math.max(0, Math.min(1, Number(animal._outdoorSleepBlend) || 0));
      const sleeping = blend > 0.001;
      const kind = animal.animalKey || animal.creatureKey || null;
      setLiveFrame(animal, group, kind, animal.genotype, farmDeps?.CREATURE_DB?.[kind], sleeping);
      if (!sleeping) continue;

      forceHeadDown(avatarRef, animal); // Runs immediately before draw, so daytime/player look-at updates cannot remain visible at night.
      lockFarmSleepBody(animal, group); // Holds the last travel heading so a sleeping body cannot continue turning toward a nearby player.
      const stress = Math.max(0, Math.min(1, Number(animal._outdoorVisualStress) || 0));
      const awakeScale = 1 - (1 - awakeMin) * stress;
      const desiredSleepScale = 1 - (1 - SLEEP_SCALE_Y) * blend;
      const desiredFinal = awakeScale * desiredSleepScale; // Sleep multiplier first conceptually; neglect remains an independent awake multiplier.
      const currentFinal = Number(animal._outdoorAppliedScaleY) || 1;
      if (applyTemporaryScale(group, desiredFinal / currentFinal, `farm:${animal.livestockId || kind || 'animal'}`)) liveSleepFrames++;
    }
  }

  function wildernessSets() {
    return [combatDeps?.hostileObjects, combatDeps?.visualCompanionObjects || combatDeps?.companionObjects].filter(Boolean);
  }

  function externalSleepingState(entity, config) {
    const presentationOverride = String(entity?._animalSleepPresentationOverride || ''); // Used by dialogue/cutscene presentation to temporarily supersede an external animal's schedule sleep state.
    if (presentationOverride === 'sleep') return true;
    if (presentationOverride === 'awake') return false;
    return typeof config?.isSleeping === 'function' ? config.isSleeping() === true : config?.sleeping === true;
  }

  function registerExternalSleeper(entity, config = {}) {
    if (!entity) return false;
    externalSleepers.set(entity, { ...config }); // Callbacks are evaluated at pre-render time so dialogue/schedule state can change without re-registering.
    return true;
  }

  function unregisterExternalSleeper(entity) {
    if (!entity) return false;
    const state = liveFrameStates.get(entity); // Restore owned sleep textures before releasing a still-live external actor.
    if (state?.group) setLiveFrame(entity, state.group, 'external', null, null, false);
    externalSleepers.delete(entity);
    liveFrameStates.delete(entity);
    return true;
  }

  function applyExternalSleepers() {
    for (const [entity, config] of externalSleepers) {
      const avatarRef = typeof config.avatarRef === 'function' ? config.avatarRef() : config.avatarRef;
      const group = avatarRef?.group || (typeof config.group === 'function' ? config.group() : config.group);
      if (!group?.parent || group.visible === false) continue;
      const sleeping = externalSleepingState(entity, config); // Uses schedule sleep unless a feature-owned presentation override explicitly requests awake/sleep.
      const eyesClosed = typeof config.eyesClosed === 'function' ? config.eyesClosed() !== false : config.eyesClosed !== false;
      const expressionEyesClosed = typeof config.expressionEyesClosed === 'function' && config.expressionEyesClosed() === true; // Used to show authored closed eyes on an awake named animal during dialogue.
      const kind = typeof config.kind === 'function' ? config.kind() : config.kind;
      const genotype = typeof config.genotype === 'function' ? config.genotype() : config.genotype;
      const def = typeof config.def === 'function' ? config.def() : config.def;
      const headPoseOverride = String(entity?._animalHeadPoseOverride || ''); // Used by dialogue/cutscene beats that need the canonical authored neck limit without changing body sleep state.
      setLiveFrame(entity, group, kind, genotype, def, sleeping || expressionEyesClosed, sleeping ? eyesClosed : true, sleeping ? null : 'idle');
      if (!sleeping) {
        if (headPoseOverride === 'max_down') forceHeadDown(avatarRef, entity);
        continue;
      }
      forceHeadDown(avatarRef, entity);
      if (applyTemporaryScale(group, SLEEP_SCALE_Y, `external:${config.id || entity?.rec?.id || kind || 'animal'}`)) liveSleepFrames++; // External actors are authored upright, so apply the canonical sleep ratio directly.
    }
  }

  function applyWildernessSleepers() {
    for (const setLike of wildernessSets()) {
      if (typeof setLike?.[Symbol.iterator] !== 'function') continue;
      for (const creature of setLike) {
        const avatarRef = creature?.avatarRef;
        const group = avatarRef?.group;
        if (!group?.parent || group.visible === false) continue;
        const kind = creature.creatureKey || creature.animalKey || null;
        if (creature.stableRole === 'shoulderPet' && window.PlayerBodyAttachmentBridge?.ownsCreatureFrame?.(creature)) {
          setLiveFrame(creature, group, kind, creature.genotype, creature.def, false); // Release any pre-perch sleeper texture without reviving it.
          continue; // A perched animal's head-warped/split portrait belongs to the shoulder presenter, not the wild sleeper pass.
        }
        const sleeping = creature?._cfDrenkirra?.mode === 'sleeping' || creature?._animalSleeping === true;
        setLiveFrame(creature, group, kind, creature.genotype, creature.def, sleeping);
        if (!sleeping) continue;
        forceHeadDown(avatarRef, creature);
        const authoredScale = Number(creature.scaleY) || 1;
        if (applyTemporaryScale(group, SLEEP_SCALE_Y / authoredScale, `wild:${creature.id || kind || 'animal'}`)) liveSleepFrames++;
      }
    }
  }

  function prepareRenderFrame(frameContext = {}) {
    // post-game always restores after the frame driver, even when gameLoop throws.
    // This recovery guard only handles a broken/externally-invoked frame sequence.
    if (temporaryTransforms.length) restoreTemporaryTransforms();
    const frameId = Number(frameContext.frameId) || 0;
    preparedFrames++;
    lastPreparedFrameId = frameId; // Set before feature work so post-game can recover partially-applied transforms if a later preparation step throws.
    frameBoundsScans = 0;
    try {
      applyStaticSleepers();
      applyFarmSleepers();
      applyWildernessSleepers();
      applyExternalSleepers();
    } finally {
      lastPreparedBoundsScans = frameBoundsScans;
    }
  }

  function restoreRenderFrame(frameContext = {}) {
    const frameId = Number(frameContext.frameId) || 0;
    if (!frameId || frameId !== lastPreparedFrameId || lastRestoredFrameId === frameId) return; // Title/onboarding frames can reach post-game without ever reaching the pre-render checkpoint.
    restoreTemporaryTransforms();
    restoredFrames++;
    lastRestoredFrameId = frameId;
  }

  function beginExternalRenderScope(contextLabel = 'external-render') {
    externalRenderDepth++;
    if (externalRenderDepth > 1) return true;
    externalRenderPrepared = false;
    // If a caller somehow runs synchronously inside an already-prepared gameplay
    // render sequence, reuse that state and let the scheduler remain its owner.
    if (temporaryTransforms.length) return true;
    try {
      applyStaticSleepers();
      applyFarmSleepers();
      applyWildernessSleepers();
      applyExternalSleepers();
      externalRenderPrepared = true;
      externalRenderScopes++;
      lastExternalContext = String(contextLabel || 'external-render');
      return true;
    } catch (error) {
      restoreTemporaryTransforms(); // Never strand a partially-applied scale/position if an on-demand diagnostic render preparation fails.
      externalRenderDepth = 0;
      externalRenderPrepared = false;
      throw error;
    }
  }

  function endExternalRenderScope() {
    if (externalRenderDepth <= 0) return false;
    externalRenderDepth--;
    if (externalRenderDepth > 0) return true;
    if (externalRenderPrepared) restoreTemporaryTransforms();
    externalRenderPrepared = false;
    return true;
  }

  function installSchedulerOwnership() {
    const scheduler = window.RuntimeFrameScheduler;
    if (!scheduler?.register) return false;
    scheduler.register(PRE_RENDER_SCHEDULER_ID, prepareRenderFrame, {
      phase: 'pre-render',
      owner: 'AnimalSleepPresentation',
      description: 'Prepare sleeping-animal textures, poses, and temporary grounding transforms once before gameplay rendering.',
    });
    scheduler.register(RESTORE_SCHEDULER_ID, restoreRenderFrame, {
      phase: 'post-game',
      owner: 'AnimalSleepPresentation',
      description: 'Restore temporary sleeping-animal transforms once after all gameplay render passes complete.',
    });
    schedulerRegistered = true;
    return true;
  }

  function install() {
    patchPngAnimalBuilder();
    patchFarmAnimals();
    patchCombat();
    installSchedulerOwnership();
    return true;
  }

  function debugSnapshot() {
    return {
      mostRecentChange: 'External named animals now support temporary awake/sleep body overrides plus canonical max-neck-down presentation overrides, shared by rendering and cinematic face projection.',
      sleepScaleY: SLEEP_SCALE_Y,
      preferredFrame: 'run2-if-present-else-idle',
      sleepingEyes: 'blink-overlay-closed-only',
      sleepingHead: 'authored-max-down',
      sleepingBody: 'last-travel-heading-locked',
      staticSleepers: [...staticSleepers.keys()].filter(group => !!group?.parent).length,
      externalSleepers: externalSleepers.size,
      cachedSleepFrames: frameCache.size,
      failedSleepComposites,
      lastSleepComposeError,
      run2Redirects,
      closedEyeComposites,
      headDownApplications,
      bodyFacingLocks,
      liveSleepFrames,
      lastContext,
      schedulerRegistered,
      schedulerCadence: 'pre-render-once/post-game-restore',
      preparedFrames,
      restoredFrames,
      lastPreparedFrameId,
      lastRestoredFrameId,
      boundsScans,
      lastPreparedBoundsScans,
      groundingCacheHits,
      groundingCacheMisses,
      externalRenderScopes,
      externalRenderDepth,
      lastExternalContext,
      activeTemporaryTransforms: temporaryTransforms.length,
      sleepTransformConflicts,
      farmDepsReady: !!farmDeps,
      combatDepsReady: !!combatDeps,
    };
  }

  window.AnimalSleepPresentation = Object.freeze({
    SLEEP_SCALE_Y,
    frameDescriptor,
    blinkOverlayFor,
    forceHeadDown,
    projectExternalSleeperWorldPoint,
    registerStaticSleeper,
    composeStaticFrame,
    registerExternalSleeper,
    unregisterExternalSleeper,
    beginExternalRenderScope,
    endExternalRenderScope,
    install,
    getDebug: debugSnapshot,
  });
  window.__animalSleepPresentationDebug = debugSnapshot;

  chainFutureGlobal('PNGPlaneAvatar', patchPngAnimalBuilder);
  chainFutureGlobal('FarmAnimals', patchFarmAnimals);
  chainFutureGlobal('Combat', patchCombat);
  chainFutureGlobal('RuntimeFrameScheduler', installSchedulerOwnership);
  install();
})();
