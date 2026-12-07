// Player bandaging: a free, interruptible eight-second heal triggered by a quick
// Potion Select tap. Time and vulnerability are the cost; no inventory item is consumed.
(function (global) {
  'use strict';

  if (global.BandageSystem?.installed) return;

  const PLAYER_ID = 'player';
  const POSE_OWNER = 'bandaging'; // Shared hand-overlay owner, released on every action exit.
  const DURATION_MS = 8000; // Used by the accelerating heal curve and completion check.
  const REFERENCE_START_FRACTION = 0.01; // Used to author the requested 1% -> 20% midpoint timing.
  const REFERENCE_MID_FRACTION = 0.20; // Used to solve the curve exponent at exactly four seconds.
  const CURVE_EXPONENT = Math.log((REFERENCE_MID_FRACTION - REFERENCE_START_FRACTION) / (1 - REFERENCE_START_FRACTION)) / Math.log(0.5); // Used by every bandage heal sample.
  const ARM_ROLL_HZ = 1.35; // Used by the pre-render hand layer while bandaging.
  const SENTINEL_RENDER_ORDER = -99980; // Runs after normal hand sync (-100000) and social-dance blending (-99990).
  const BANDAGE_START_SFX_KEY = 'bandageStart'; // Resolves the authored one-shot start cue through the shared combat-SFX config.
  const BANDAGE_LOOP_SFX_KEY = 'bandageLoop'; // Resolves the authored rolling loop through the shared combat-SFX config.
  const DEFAULT_LOOP_OVERLAP_MS = 120; // Starts each loop slightly early so adjacent recordings cross over instead of hard-seaming.
  const AFFLICTION_CLEANSE_RATIO = 0.2; // Bandages remove ordinary affliction buildup at one fifth of their Health-heal output; full-Health cleansing uses the same curve as virtual healing.
  const BANDAGE_AFFLICTION_EXCLUSIONS = new Set(['drunkenHealth', 'drunkenFooting']); // Keeps both alcohol-specific buildup bands untouched while ordinary afflictions are cleansed.

  const state = {
    active: false,
    player: null,
    elapsedMs: 0, // Advances only by gameLoop's simulation delta; used by healing, hand motion, and diagnostics.
    paused: false, // Stops audio while gameplay is paused and restarts the loop on resume.
    startHealth: 0,
    startMaxHealth: 0,
    lastAttackReceivedAt: -Infinity,
    handRig: null,
    sentinel: null,
    sentinelParent: null,
    handClaims: new Map(), // Socket visibility metadata; transform baselines live exclusively in the compositor.
    poseConflicts: 0, // Mobile diagnostics for competing hand owners.
    lastEnd: null,
    lastError: null,
    healEvents: 0,
    cleanseRemainder: 0, // Carries sub-0.1 cleanse credit forward so the 1/5 ratio is preserved despite tenth-point affliction storage.
    afflictionCleanseEvents: 0,
    afflictionCleansed: 0,
    cleanseOnly: false, // True when bandaging begins at full Health solely to clear eligible affliction buildup.
    poseApplications: 0,
    audioGeneration: 0,
    audioTimer: null,
    audioVoices: new Set(), // Tracks currently audible bandage voices so interruption/completion can stop them immediately.
    audioStartPlays: 0,
    audioLoopPlays: 0,
    audioOverlapMs: DEFAULT_LOOP_OVERLAP_MS,
    audioLastError: null,
  };

  const now = () => performance.now();
  const clamp01 = value => Math.max(0, Math.min(1, Number(value) || 0));
  const round1 = value => Math.round((Number(value) || 0) * 10) / 10;

  function dep(name) {
    for (const bag of [global.ProceduralHandAttachments?.gameDeps, global.Combat?.deps]) {
      if (bag && bag[name] != null) return bag[name];
    }
    return null;
  }

  function currentPlayer() {
    return global.Combat?.deps?.player || dep('player') || null;
  }

  function currentPlayerMesh() {
    return global.PlayerBodyTransformComposer?.getPlayerMesh?.() || dep('playerMesh') || null;
  }

  function effectiveMaxHealth(player) {
    return Math.max(0, Number(global.ResourceSystem?.getEffectiveMax?.(player, 'health')) || Number(player?.maxHealth) || 0);
  }

  function curveProgress(elapsedMs) {
    return Math.pow(clamp01(elapsedMs / DURATION_MS), CURVE_EXPONENT);
  }

  function sampleCurve(elapsedMs, startFraction = REFERENCE_START_FRACTION) {
    const start = clamp01(startFraction);
    return start + (1 - start) * curveProgress(elapsedMs);
  }

  function targetHealth(elapsedMs, maxHealth = state.startMaxHealth) {
    const max = Math.max(0, Number(maxHealth) || 0);
    const start = Math.min(max, Math.max(0, Number(state.startHealth) || 0));
    return start + (max - start) * curveProgress(elapsedMs);
  }

  function isCleansableAffliction(resourceSystem, player, id) {
    // The shared table also stores beneficial resource reserves; never spend cleanse credit on them.
    return !BANDAGE_AFFLICTION_EXCLUSIONS.has(id) &&
      !resourceSystem?.AFFLICTIONS?.[id]?.enhanced &&
      (Number(resourceSystem?.getAffliction?.(player, id)) || 0) > 0;
  }

  function hasCleansableAfflictions(player) {
    const resourceSystem = global.ResourceSystem;
    return Object.keys(resourceSystem?.AFFLICTIONS || {}).some(id =>
      isCleansableAffliction(resourceSystem, player, id)
    );
  }

  function cleanseAfflictionsForHeal(player, healedAmount) {
    const healed = Math.max(0, Number(healedAmount) || 0); // Used to derive this update's cleanse credit from actual Health restored, not elapsed time.
    if (!(healed > 0)) return 0;
    state.cleanseRemainder += healed * AFFLICTION_CLEANSE_RATIO;
    const spendable = Math.floor((state.cleanseRemainder + 1e-9) * 10) / 10; // Resource afflictions are stored to tenths, so defer smaller fractions instead of rounding them away.
    if (!(spendable >= 0.1)) return 0;
    state.cleanseRemainder = Math.max(0, state.cleanseRemainder - spendable);

    const resourceSystem = global.ResourceSystem;
    const definitions = resourceSystem?.AFFLICTIONS || {};
    const ids = Object.keys(definitions)
      .filter(id => isCleansableAffliction(resourceSystem, player, id))
      .sort((a, b) => (Number(definitions[b]?.priority) || 0) - (Number(definitions[a]?.priority) || 0));
    let remaining = spendable;
    let removed = 0;
    for (const id of ids) {
      if (!(remaining > 0)) break;
      const delta = Math.max(0, Number(resourceSystem?.removeAffliction?.(player, id, remaining)) || 0);
      remaining = Math.max(0, remaining - delta);
      removed += delta;
    }
    resourceSystem?.enforceCaps?.(player);
    removed = round1(removed);
    if (removed > 0) {
      state.afflictionCleanseEvents++;
      state.afflictionCleansed = round1(state.afflictionCleansed + removed);
    }
    return removed;
  }

  function emit(type, detail = {}) {
    global.dispatchEvent?.(new CustomEvent('hobunji-bandage-change', { detail:{ type, ...detail } }));
  }

  function isUnder(node, ancestor) {
    for (let cursor = node; cursor; cursor = cursor.parent) if (cursor === ancestor) return true;
    return false;
  }

  function discoverHandRig() {
    const playerMesh = currentPlayerMesh();
    if (!playerMesh) { releaseArmRoll(); state.handRig = null; return null; }
    if (state.handRig && (isUnder(state.handRig.group, playerMesh) || isUnder(state.handRig.parent, playerMesh))) return state.handRig;
    let found = playerMesh.userData?.proceduralHandRig || null;
    playerMesh.traverse?.(node => {
      if (!found && node?.userData?.proceduralHandRig) found = node.userData.proceduralHandRig;
    });
    if (state.handRig !== found) releaseArmRoll();
    state.handRig = found;
    return found;
  }

  function playerDimensions() {
    const playerMesh = currentPlayerMesh();
    let plane = null;
    playerMesh?.traverse?.(node => {
      if (!plane && node?.isMesh && (node.userData?.hobunjiPlaneFace || /_front_plane$/.test(node.name || ''))) plane = node;
    });
    const params = plane?.geometry?.parameters || {};
    const width = Number(playerMesh?.userData?.portraitModelWidth) || Number(params.width) || 0.9;
    const height = Number(playerMesh?.userData?.portraitModelHeight) || Number(params.height) || width;
    return { width:Math.max(0.05, width), height:Math.max(0.05, height) };
  }

  function releaseHand(side) {
    const record = state.handClaims.get(side); // Only release this action's claim and visibility.
    if (!record) return;
    global.ActorRigCompositor?.releasePoseOverlay(record.socket, POSE_OWNER);
    if (record.socket.parent === record.parent && record.socket.visible === true) record.socket.visible = record.visible;
    record.socket.updateMatrixWorld?.(true);
    state.handClaims.delete(side);
  }

  function releaseArmRoll() {
    releaseHand('left');
    releaseHand('right');
  }

  function applyArmRoll() {
    if (!state.active) return false;
    const rig = discoverHandRig();
    const compositor = global.ActorRigCompositor; // Authoritative compositor, not a per-frame pose cache.
    const owner = rig?.getDebug?.()?.poseOwner;
    if (!rig || !compositor?.applyPoseOverlay || (owner && owner !== POSE_OWNER)) {
      releaseArmRoll();
      return false;
    }
    const dimensions = playerDimensions();
    const phase = state.elapsedMs * 0.001 * Math.PI * 2 * ARM_ROLL_HZ;
    let applied = false; // Count only actual compositor writes in diagnostics.
    for (const side of ['left', 'right']) {
      const socket = rig.group?.getObjectByName?.(side + '_hand_socket');
      let record = state.handClaims.get(side);
      if (record && (record.socket !== socket || record.parent !== socket?.parent)) {
        releaseHand(side);
        record = null;
      }
      if (!socket) continue;
      const wasVisible = record && socket.visible === true ? record.visible : socket.visible;
      const sign = side === 'left' ? -1 : 1;
      const sidePhase = phase + (side === 'right' ? Math.PI : 0);
      const posed = compositor.applyPoseOverlay(socket, POSE_OWNER, node => {
        node.position.x *= 0.44;
        node.position.y += dimensions.height * (0.105 + 0.057 * Math.sin(sidePhase));
        node.position.z += dimensions.height * (0.055 + 0.045 * Math.cos(sidePhase));
        node.rotateX(-0.42 + 0.16 * Math.cos(sidePhase));
        node.rotateY(sign * 0.16 * Math.sin(sidePhase));
        node.rotateZ(sign * (0.58 + 0.22 * Math.cos(sidePhase)));
      });
      if (!posed) { releaseHand(side); state.poseConflicts++; continue; }
      if (!record) state.handClaims.set(side, { socket, parent: socket.parent, visible: wasVisible });
      else record.visible = wasVisible;
      socket.visible = true;
      socket.updateMatrix?.();
      socket.updateMatrixWorld?.(true);
      applied = true;
    }
    if (applied) state.poseApplications++;
    return applied;
  }

  function disposeSentinel() {
    const sentinel = state.sentinel;
    if (!sentinel) return;
    sentinel.parent?.remove?.(sentinel);
    sentinel.geometry?.dispose?.();
    sentinel.material?.dispose?.();
    state.sentinel = null;
    state.sentinelParent = null;
  }

  function ensureSentinel() {
    const THREE = global.THREE;
    const playerMesh = currentPlayerMesh();
    if (!THREE || !playerMesh) return false;
    if (state.sentinel && state.sentinelParent === playerMesh) return true;
    disposeSentinel();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0,0,0, 0.0001,0,0, 0,0.0001,0], 3));
    const material = new THREE.MeshBasicMaterial({ depthTest:false, depthWrite:false });
    material.colorWrite = false;
    const sentinel = new THREE.Mesh(geometry, material);
    sentinel.name = 'player_bandage_arm_roll_sync';
    (sentinel.userData ||= {}).hobunjiDrawHookOnly = true; // Hook only: the renderer runs onBeforeRender and skips the draw (js/renderer-backend.js).
    sentinel.frustumCulled = false;
    sentinel.renderOrder = SENTINEL_RENDER_ORDER;
    sentinel.onBeforeRender = () => { if (state.active) applyArmRoll(); };
    playerMesh.add(sentinel);
    state.sentinel = sentinel;
    state.sentinelParent = playerMesh;
    return true;
  }

  function combatSfxEntry(key) {
    return global.AudioSystem?.combatSfxConfig?.()?.[key] || null;
  }

  function stopBandageAudio() {
    state.audioGeneration++;
    if (state.audioTimer != null) {
      clearTimeout(state.audioTimer);
      state.audioTimer = null;
    }
    for (const voice of state.audioVoices) {
      try {
        voice.pause?.();
        if (Number.isFinite(Number(voice.currentTime))) voice.currentTime = 0;
      } catch (_) {}
    }
    state.audioVoices.clear();
  }

  function trackBandageVoice(voice) {
    if (!voice) return null;
    state.audioVoices.add(voice);
    const forget = () => state.audioVoices.delete(voice);
    voice.addEventListener?.('ended', forget, { once:true });
    voice.addEventListener?.('error', forget, { once:true });
    return voice;
  }

  function scheduleBandageContinuation(voice, generation, next) {
    const loopCfg = combatSfxEntry(BANDAGE_LOOP_SFX_KEY) || {};
    const overlapMs = Math.max(0, Number(loopCfg.overlapMs) || DEFAULT_LOOP_OVERLAP_MS);
    state.audioOverlapMs = overlapMs;
    const requestedAt = now();
    let scheduled = false;
    const schedule = () => {
      if (scheduled || !state.active || state.audioGeneration !== generation) return;
      const durationS = Number(voice?.duration);
      const playbackRate = Math.max(0.01, Number(voice?.playbackRate) || 1);
      if (!(durationS > 0) || !Number.isFinite(durationS)) return;
      scheduled = true;
      const elapsedMs = Math.max(0, now() - requestedAt);
      const delayMs = Math.max(0, (durationS * 1000 / playbackRate) - overlapMs - elapsedMs);
      state.audioTimer = setTimeout(() => {
        state.audioTimer = null;
        if (!state.active || state.audioGeneration !== generation) return;
        next();
      }, delayMs);
    };
    schedule();
    if (!scheduled) {
      voice?.addEventListener?.('loadedmetadata', schedule, { once:true });
      voice?.addEventListener?.('durationchange', schedule, { once:true });
    }
  }

  function playBandageLoop(generation) {
    if (!state.active || state.audioGeneration !== generation) return false;
    const voice = trackBandageVoice(global.AudioSystem?.playCombatSfxKey?.(BANDAGE_LOOP_SFX_KEY));
    if (!voice) {
      state.audioLastError = 'bandage-loop-unavailable';
      return false;
    }
    state.audioLoopPlays++;
    scheduleBandageContinuation(voice, generation, () => playBandageLoop(generation));
    return true;
  }

  function startBandageAudio() {
    stopBandageAudio();
    const generation = state.audioGeneration;
    state.audioLastError = null;
    const voice = trackBandageVoice(global.AudioSystem?.playCombatSfxKey?.(BANDAGE_START_SFX_KEY));
    if (!voice) {
      state.audioLastError = 'bandage-start-unavailable';
      return playBandageLoop(generation);
    }
    state.audioStartPlays++;
    scheduleBandageContinuation(voice, generation, () => playBandageLoop(generation));
    return true;
  }

  function finish(reason, extra = {}) {
    if (!state.active) return false;
    state.active = false;
    stopBandageAudio();
    releaseArmRoll();
    state.lastEnd = { reason, at:Date.now(), elapsedMs:state.elapsedMs, ...extra };
    emit(reason === 'complete' ? 'complete' : 'cancel', { reason, ...extra });
    global.ProceduralHandFrameDriver?.syncNow?.();
    return true;
  }

  function cancel(reason = 'cancelled', extra = {}) {
    return finish(reason, extra);
  }

  function suspendHeldVisuals(tool, item) {
    if (!state.active) return null;
    const toolVisible = tool?.visible; // Restored after the world draw; never changes gameplay eligibility.
    const itemVisible = item?.visible;
    if (tool) tool.visible = false;
    if (item) item.visible = false;
    return () => {
      if (tool) tool.visible = toolVisible;
      if (item) item.visible = itemVisible;
    };
  }

  function blockReason(player, starting = false) {
    const nativeReason = global.Combat?.deps?.getBandageBlockReason?.(); // Reuses native action/pose state without taking ownership.
    if (nativeReason) return nativeReason;
    if (player.prone || player.dodging || player.climbing || player.lunging || player._freeJump
        || global.Combat?.isStaggered?.(player)) return 'incompatible-state';
    const ride = global.Mounts?.rideState; // Mount transitions own the pose, not ordinary mounted locomotion.
    if (ride === 'mountingUp' || ride === 'mountingDown' || ride === 'climbLeap') return 'mount-transition';
    if (global.AdventuringJug?.isGestureActive?.() || global.AdventuringTools?.isThrowSequenceActive?.()) return 'action-in-progress';
    if (!starting) return null; // New locks and attack commits interrupt synchronously at their existing entry points.
    const locks = global.CharacterActionLocks;
    if (locks?.isLocked?.(PLAYER_ID, 'actions') || locks?.isLocked?.(PLAYER_ID, 'tools')
        || locks?.isLocked?.(PLAYER_ID, 'movement') || locks?.isLocked?.(PLAYER_ID, 'pose')) return 'player-action-lock';
    if (global.Combat?.hasPlayerStagedAction?.() || global.RangedWeapons?.playerActionState?.()
        || global.HobunjiRangedWeaponArchetypes?.ownsThrownInput?.() || global.AlchemyFlasks?.aiming
        || global.HeldItemActionInput?.isActive?.()) return 'action-in-progress';
    for (const slot of [1, 2]) {
      const input = global.Combat?.input?.getState?.(slot); // Only sampled at start; normal attack presses already cancel bandages.
      if (input?.down || input?.holding || input?.alignmentPending || input?.releaseQueued || input?.attackQueued) return 'action-in-progress';
    }
    return null;
  }

  function start(options = {}) {
    if (state.active) return false;
    const player = currentPlayer();
    const maxHealth = effectiveMaxHealth(player);
    const health = Math.max(0, Number(player?.health) || 0);
    if (!player || !(maxHealth > 0)) {
      state.lastError = 'player-health-unavailable';
      return false;
    }
    if (!(health > 0)) {
      state.lastError = 'player-down';
      return false;
    }
    const cleanseOnly = health >= maxHealth - 0.05; // Used to let full-Health bandaging proceed only when there is eligible affliction buildup to treat.
    if (cleanseOnly && !hasCleansableAfflictions(player)) {
      state.lastError = 'full-health';
      state.lastEnd = { reason:'full-health', at:Date.now(), elapsedMs:0 };
      return false;
    }
    const blocked = blockReason(player, true);
    if (blocked) {
      state.lastError = blocked;
      return false;
    }
    state.active = true;
    state.player = player;
    state.elapsedMs = 0;
    state.paused = false;
    state.startHealth = health;
    state.startMaxHealth = maxHealth;
    state.cleanseRemainder = 0;
    state.afflictionCleanseEvents = 0;
    state.afflictionCleansed = 0;
    state.cleanseOnly = cleanseOnly;
    state.lastAttackReceivedAt = Number(player.lastAttackReceivedAt) || -Infinity;
    releaseArmRoll();
    state.lastError = null;
    state.lastEnd = null;
    ensureSentinel();
    discoverHandRig();
    startBandageAudio();
    emit('start', { source:String(options.source || 'potion-select-tap'), health, maxHealth, cleanseOnly });
    return true;
  }

  function update(dt, paused = false) {
    if (!state.active) return false;
    if (paused) {
      if (!state.paused) stopBandageAudio();
      state.paused = true;
      return true;
    }
    if (state.paused) {
      state.paused = false;
      playBandageLoop(state.audioGeneration);
    }
    const player = currentPlayer();
    if (!player || player !== state.player) return cancel('player-changed');
    if (!(Number(player.health) > 0)) return cancel('player-down');
    const receivedAt = Number(player.lastAttackReceivedAt) || -Infinity;
    if (receivedAt > state.lastAttackReceivedAt) return cancel('hit', { damageReason:'attack-timestamp' });

    const blocked = blockReason(player);
    if (blocked) return cancel(blocked);

    ensureSentinel();
    const maxHealth = effectiveMaxHealth(player);
    if (!(maxHealth > 0)) return cancel('health-unavailable');

    const deltaSeconds = Number(dt); // Rejects malformed deltas instead of poisoning the active healing clock.
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) return false;
    const previousElapsedMs = state.elapsedMs; // Used by full-Health cleansing to convert this frame's curve advance into virtual healing output.
    state.elapsedMs = Math.min(DURATION_MS, state.elapsedMs + deltaSeconds * 1000);
    const elapsedMs = state.elapsedMs;

    if (state.cleanseOnly) {
      const virtualHeal = state.startMaxHealth * Math.max(0, curveProgress(elapsedMs) - curveProgress(previousElapsedMs)); // Mirrors the ordinary bandage curve even though Health itself has no missing points.
      cleanseAfflictionsForHeal(player, virtualHeal);
      if (!hasCleansableAfflictions(player) || elapsedMs >= DURATION_MS) return finish('complete');
      return true;
    }

    if (player.health >= maxHealth - 0.05) return finish('complete');
    const desired = Math.min(maxHealth, targetHealth(elapsedMs, maxHealth));
    const before = Number(player.health) || 0;
    if (desired > before) {
      player.health = round1(desired);
      global.ResourceSystem?.enforceCaps?.(player);
      const delta = round1((Number(player.health) || 0) - before);
      if (delta > 0) {
        state.healEvents++;
        cleanseAfflictionsForHeal(player, delta);
        global.dispatchEvent?.(new CustomEvent('hobunji-resource-change', {
          detail:{ entity:player, delta, reason:'bandage', immediate:false },
        }));
      }
    }
    if (elapsedMs >= DURATION_MS || player.health >= maxHealth - 0.05) {
      player.health = maxHealth;
      global.ResourceSystem?.enforceCaps?.(player);
      return finish('complete');
    }
    return true;
  }

  function onResourceChange(event) {
    if (!state.active) return;
    const detail = event?.detail || {};
    if (detail.entity !== state.player || !(Number(detail.delta) < 0) || detail.immediate !== true) return;
    cancel('hit', { damageReason:String(detail.reason || 'damage') });
  }

  // Gameplay healing belongs to gameLoop; the render sentinel only applies the current hand pose.
  global.addEventListener?.('hobunji-resource-change', onResourceChange);

  global.BandageSystem = Object.freeze({
    installed: true,
    start,
    cancel,
    update,
    sampleCurve,
    suspendHeldVisuals, // World render scope: hide held props without suppressing gameplay.
    get active() { return state.active; },
    debugSnapshot() {
      const elapsedMs = state.active ? state.elapsedMs : state.lastEnd?.elapsedMs || 0;
      const maxHealth = state.active && state.player ? effectiveMaxHealth(state.player) : state.startMaxHealth;
      return {
        active: state.active,
        paused: state.active && state.paused,
        clock: 'gameplay-delta',
        latestChange: 'Bandaging yields to other actions; held props are hidden only during rendering.',
        cost: 'time-and-interruption-only',
        durationMs: DURATION_MS,
        midpointMs: DURATION_MS / 2,
        curveExponent: CURVE_EXPONENT,
        reference: { startFraction:REFERENCE_START_FRACTION, midpointFraction:REFERENCE_MID_FRACTION, endFraction:1 },
        elapsedMs,
        curveProgress: curveProgress(elapsedMs),
        startHealth: state.startHealth,
        startMaxHealth: state.startMaxHealth,
        currentHealth: state.player ? Number(state.player.health) || 0 : null,
        currentMaxHealth: maxHealth || null,
        actionLocked: false, // Bandaging never owns blocking gameplay channels.
        playerHandCaptured: !!state.handRig,
        hasPreRenderSentinel: !!state.sentinel,
        poseApplications: state.poseApplications,
        activeHandClaims: state.handClaims.size,
        poseConflicts: state.poseConflicts,
        healEvents: state.healEvents,
        afflictionCleanse: {
          ratio: AFFLICTION_CLEANSE_RATIO,
          cleanseOnly: state.cleanseOnly,
          excluded: Array.from(BANDAGE_AFFLICTION_EXCLUSIONS),
          excludesEnhanced: true,
          events: state.afflictionCleanseEvents,
          totalRemoved: state.afflictionCleansed,
          remainder: state.cleanseRemainder,
        },
        audio: {
          activeVoices: state.audioVoices.size,
          startPlays: state.audioStartPlays,
          loopPlays: state.audioLoopPlays,
          overlapMs: state.audioOverlapMs,
          lastError: state.audioLastError,
        },
        lastEnd: state.lastEnd && { ...state.lastEnd },
        lastError: state.lastError,
      };
    },
  });
})(window);

