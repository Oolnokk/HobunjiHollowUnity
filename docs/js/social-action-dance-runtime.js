// Social Action gameplay adapter: capability checks plus additive dance-over-walk limbs.
// The SocialActionWheel owns selection/body motion. This file keeps existing locomotion
// authoritative, then applies the selected dance through a scoped compositor
// transaction after the normal hand driver. That lets the player walk while dancing.
(function (global) {
  'use strict';

  if (global.SocialActionDanceRuntime?.installed) return;

  const PLAYER_ID = 'player';
  const DANCE_STIM_ID = 'player-dance';
  const POSE_OWNER = 'player-social-dance'; // Named draw-only limb owner shared by both anatomical solves.
  const WEAPON_IDLE_CHANNEL = 'weapon-idle-stance-body-yaw';
  const STYLE = Object.freeze({
    'side-step': { intensity: 1.00, legAmount: 1.00 },
    'gentle-twirl': { intensity: 1.18, legAmount: 0.82 },
    'loose-sway': { intensity: 0.96, legAmount: 0.48 },
  });

  const state = {
    legHandle: null,
    handRig: null,
    drawScope: null, // Current RenderHooks transaction, including nested render rollback.
    poseConflicts: 0, // Rejected overlapping limb claims.
    poseErrors: 0, // Failed pose samples, visible in mobile diagnostics.
    sentinel: null,
    sentinelParent: null,
    danceKey: null,
    danceStartedAt: 0,
    danceLock: null,
    lastDancing: false,
    toolHolder: null,
    toolHolderVisible: null,
    lastStimAt: 0,
    legApplications: 0,
    handApplications: 0,
    lastLegSpeed: 0,
  };

  const now = () => performance.now();
  const danceInfo = () => global.SocialActionWheel?.getDebug?.()?.dancing || null;
  const dancing = () => global.SocialActionWheel?.isDancing?.() ?? !!danceInfo(); // The ordinary idle render path avoids allocating wheel debug snapshots.
  const clamp01 = v => Math.max(0, Math.min(1, Number(v) || 0));

  function dep(name) {
    for (const bag of [global.ProceduralHandAttachments?.gameDeps, global.Combat?.deps]) {
      if (bag && bag[name] != null) return bag[name];
    }
    return null;
  }

  function currentPlayerMesh() {
    return global.PlayerBodyTransformComposer?.getPlayerMesh?.() || dep('playerMesh') || null;
  }

  function isUnder(node, ancestor) {
    for (let cursor = node; cursor; cursor = cursor.parent) if (cursor === ancestor) return true;
    return false;
  }

  function ownsInstrument() {
    return !!global.MusicMinigame?.getEquippedInstrument?.();
  }

  function chainGlobal(name, install) {
    const existing = global[name];
    if (existing) { install(existing); return; }
    const descriptor = Object.getOwnPropertyDescriptor(global, name);
    if (descriptor && !descriptor.configurable) return;
    let stored = descriptor && Object.prototype.hasOwnProperty.call(descriptor, 'value') ? descriptor.value : undefined;
    const oldGet = descriptor?.get, oldSet = descriptor?.set;
    Object.defineProperty(global, name, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      get() { return oldGet ? oldGet.call(global) : stored; },
      set(value) {
        if (oldSet) oldSet.call(global, value); else stored = value;
        const resolved = oldGet ? oldGet.call(global) : stored;
        if (resolved) install(resolved);
      },
    });
  }

  function grooveScale(groove) {
    const g = Math.max(0, Number(groove) || 0), rate = 52;
    return Math.expm1(g / rate) / Math.expm1(100 / rate);
  }

  function clock(t = now()) {
    const info = danceInfo();
    if (!info) return null;
    const key = `${info.style || ''}|${info.armStyle || ''}`;
    if (!state.danceStartedAt || state.danceKey !== key) {
      state.danceStartedAt = t;
      state.danceKey = key;
    }
    const cfg = global.SCRATCHBONES_CONFIG?.game?.socialActions || {};
    let bpm = Number(cfg.danceBpm) || 104;
    while (bpm > 122) bpm /= 2;
    while (bpm < 58) bpm *= 2;
    const beat = (t - state.danceStartedAt) / (60000 / bpm);
    const phase = beat * Math.PI * 2;
    const style = STYLE[info.style] || STYLE['loose-sway'];
    const intensity = grooveScale(cfg.danceGroove ?? 72) * style.intensity;
    const fourBeatSway = Math.sin(phase * 0.25);
    return { info, style, beat, phase, intensity, fourBeatSway };
  }

  function dimensions() {
    const player = currentPlayerMesh();
    let plane = null;
    player?.traverse?.(node => {
      if (!plane && node?.isMesh && (node.userData?.hobunjiPlaneFace || /_front_plane$/.test(node.name || ''))) plane = node;
    });
    const p = plane?.geometry?.parameters || {};
    const width = Number(player?.userData?.portraitModelWidth) || Number(p.width) || 0.9;
    const height = Number(player?.userData?.portraitModelHeight) || Number(p.height) || width;
    return { width: Math.max(0.05, width), height: Math.max(0.05, height) };
  }

  function captureLegBase(handle) {
    const THREE = global.THREE, bones = global.LegBones, root = handle?.group;
    if (!THREE || !bones?.solveTwoBoneLeg || !root) return null;
    root.updateMatrixWorld(true);
    const out = {};
    for (const side of ['left', 'right']) {
      const hip = root.getObjectByName?.(`${side}_hip`);
      const thigh = root.getObjectByName?.(`${side}_thigh`);
      const calf = root.getObjectByName?.(`${side}_calf`);
      const foot = root.getObjectByName?.(`${side}_foot`);
      if (!hip || !thigh || !calf || !foot) return null;
      const target = root.worldToLocal(foot.getWorldPosition(new THREE.Vector3()));
      const straight = bones.solveTwoBoneLeg(THREE, { hip: hip.position, foot: target });
      const bendQ = straight.thighQuaternion.clone().invert().multiply(thigh.quaternion.clone());
      const bendE = new THREE.Euler().setFromQuaternion(bendQ, 'XYZ');
      out[side] = {
        hip, thigh, calf, foot, target,
        bendX: THREE.MathUtils.radToDeg(bendE.x),
        bendZ: THREE.MathUtils.radToDeg(bendE.z),
        footQuaternion: foot.quaternion.clone(),
      };
    }
    return out;
  }

  function applyLegLayer(c, undo) {
    const THREE = global.THREE, bones = global.LegBones;
    const handle = global.PlayerBodyTransformComposer?.getPlayerLegHandle?.() || state.legHandle;
    if (!THREE || !bones?.solveTwoBoneLeg || !handle?.group || !c || handle.hasExternalFootTargets?.()) return false;
    state.legHandle = handle; // The composer's current handle is authoritative even if it attached before this runtime loaded.
    const base = captureLegBase(handle); // Sample only while dancing, from the current native gait, never from the previous dance pass.
    if (!base) return false;
    const nodes = [base.left.thigh, base.left.calf, base.left.foot, base.right.thigh, base.right.calf, base.right.foot];
    undo.push(() => handle.group.updateMatrixWorld?.(true));
    if (!global.ActorRigCompositor?.captureRenderTransforms(nodes, POSE_OWNER, undo)) { undo.pop(); state.poseConflicts++; return false; }
    const d = dimensions();
    const swingSide = Math.floor(c.beat) % 2 === 0 ? 'left' : 'right';
    const swingT = ((c.beat % 1) + 1) % 1;
    const arc = Math.pow(Math.max(0, Math.sin(Math.PI * swingT)), 1.25);
    const amount = c.style.legAmount * clamp01(c.intensity);
    const alt = Math.sin(c.phase * 0.5);

    for (const side of ['left', 'right']) {
      const b = base[side], target = b.target.clone();
      const sign = side === 'left' ? -1 : 1;
      if (c.info.style === 'side-step' && side === swingSide) {
        target.x += (alt >= 0 ? 1 : -1) * d.width * 0.12 * arc * amount;
        target.y += d.height * 0.055 * arc * amount;
      } else if (c.info.style === 'gentle-twirl' && side === swingSide) {
        target.x += sign * d.width * 0.065 * arc * amount;
        target.z += (alt >= 0 ? 1 : -1) * d.height * 0.035 * arc * amount;
        target.y += d.height * 0.047 * arc * amount;
      } else if (c.info.style === 'loose-sway') {
        target.x += sign * c.fourBeatSway * d.width * 0.055 * amount;
        if (side === swingSide) target.y += d.height * 0.025 * arc * amount;
      }
      const solved = bones.solveTwoBoneLeg(THREE, {
        hip: b.hip.position, foot: target, bendDegX: b.bendX, bendDegZ: b.bendZ,
      });
      b.thigh.quaternion.copy(solved.thighQuaternion);
      b.calf.position.set(0, -solved.thighLength, 0);
      b.calf.quaternion.copy(solved.calfLocalQuaternion);
      b.foot.position.set(0, -solved.calfLength, 0);
      b.foot.quaternion.copy(b.footQuaternion);
    }
    handle.group.updateMatrixWorld(true);
    state.legApplications++;
    return true;
  }

  function applyHandLayer(c, undo) {
    const rig = discoverHandRig();
    if (!c || !rig?.group || rig.getDebug?.()?.poseOwner) return false;
    const left = rig.group.getObjectByName?.('left_hand_socket'), right = rig.group.getObjectByName?.('right_hand_socket');
    if (!left || !right) return false;
    const sockets = { left, right }; // The normal hand driver has already solved these live sockets.
    const leftVisible = left.visible, rightVisible = right.visible; // Visibility is not a transform.
    undo.push(() => {
      left.visible = leftVisible; right.visible = rightVisible;
      rig.group.updateMatrixWorld?.(true);
    });
    if (!global.ActorRigCompositor?.captureRenderTransforms([left, right], POSE_OWNER, undo)) { undo.pop(); state.poseConflicts++; return false; }
    const d = dimensions();
    const beatT = ((c.beat % 1) + 1) % 1;
    for (const side of ['left', 'right']) {
      const socket = sockets[side];
      const sign = Math.sign(socket.position.x) || (side === 'left' ? -1 : 1);
      if (c.info.armStyle === 'tpose-jiggle') {
        socket.position.x += sign * d.width * 0.32;
        socket.position.y += d.height * (0.08 + 0.035 * Math.sin(c.phase + (side === 'right' ? Math.PI : 0)));
        socket.position.z += c.fourBeatSway * d.height * 0.035;
        socket.rotateZ(sign * (0.10 + 0.06 * Math.sin(c.phase * 0.5)));
      } else {
        const sidePhase = side === 'right' ? (beatT + 0.5) % 1 : beatT;
        const punch = Math.pow(Math.max(0, Math.sin(Math.PI * sidePhase)), 0.45);
        const reach = rig.armLengthForSide?.(side) || d.height * 0.29; // Lifts from the resting wrist to the shoulder, then at most one arm length overhead.
        socket.position.x *= 1 - 0.32 * punch;
        socket.position.y += reach * (1.12 + 0.88 * punch);
        socket.position.z += d.height * (0.045 - 0.055 * punch);
        socket.rotateX(-0.35 * punch);
      }
      socket.visible = true;
      socket.updateMatrix?.();
      socket.updateMatrixWorld?.(true);
    }
    state.handApplications++;
    return true;
  }

  function wrapLegHandle(handle) {
    if (!handle || handle.__socialDanceBaseCapture) return handle;
    const originalUpdate = handle.update?.bind(handle);
    if (originalUpdate) handle.update = function socialDanceCaptureWalkingFeet(...args) {
      const result = originalUpdate(...args);
      state.lastLegSpeed = Math.max(0, Number(args[1]) || 0);
      return result; // No inactive-frame IK baseline capture.
    };
    const originalDispose = handle.dispose?.bind(handle);
    if (originalDispose) handle.dispose = function socialDanceDisposeLeg(...args) {
      if (state.legHandle === handle) { state.legHandle = null; }
      return originalDispose(...args);
    };
    Object.defineProperty(handle, '__socialDanceBaseCapture', { value: true, configurable: true });
    return handle;
  }

  function patchLegApi(api) {
    if (!api?.attach || api.attach.__socialDanceRuntimeWrapped) return;
    const original = api.attach.bind(api);
    api.attach = function socialDanceLegAttach(THREE, parent, options = {}) {
      const handle = original(THREE, parent, options);
      if (handle && String(options.name || '').toLowerCase() === PLAYER_ID) state.legHandle = wrapLegHandle(handle);
      return handle;
    };
    api.attach.__socialDanceRuntimeWrapped = true;
  }

  let lastRigSearchPlayer = null, lastRigSearchAt = -Infinity; // Throttles discovery of a missing or rebuilt hand rig.
  function discoverHandRig() {
    const player = currentPlayerMesh();
    if (!player) { state.handRig = null; return null; }
    if (state.handRig && (isUnder(state.handRig.group, player) || isUnder(state.handRig.parent, player))) return state.handRig;
    state.handRig = null;
    const t = now();
    if (player === lastRigSearchPlayer && t - lastRigSearchAt < 500) return null;
    lastRigSearchPlayer = player; lastRigSearchAt = t;
    player.traverse?.(node => {
      if (!state.handRig && node?.userData?.proceduralHandRig) state.handRig = node.userData.proceduralHandRig;
    });
    return state.handRig;
  }

  function restoreDrawScope(scope) {
    if (!scope) return;
    for (let i = scope.undo.length - 1; i >= 0; i--) {
      try { scope.undo[i](); } catch (_) { state.poseErrors++; }
    }
    scope.undo.length = 0;
  }

  function beginDraw() {
    const scope = { previous: state.drawScope, undo: [], applied: false }; // One scope per actual draw, not per simulation update.
    state.drawScope = scope;
    return scope;
  }

  function endDraw(_ctx, scope) {
    restoreDrawScope(scope);
    if (state.drawScope === scope) state.drawScope = scope.previous;
  }

  function ensureSentinel() {
    const THREE = global.THREE, player = currentPlayerMesh();
    if (!THREE || !player) return;
    if (state.sentinel && state.sentinelParent === player) return;
    state.sentinel?.parent?.remove?.(state.sentinel);
    state.sentinel?.geometry?.dispose?.();
    state.sentinel?.material?.dispose?.();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0,0,0, 0.0001,0,0, 0,0.0001,0], 3));
    const material = new THREE.MeshBasicMaterial({ depthTest: false, depthWrite: false });
    material.colorWrite = false;
    const sentinel = new THREE.Mesh(geometry, material);
    sentinel.name = 'player_social_dance_blend_sync';
    (sentinel.userData ||= {}).hobunjiDrawHookOnly = true; // Hook only: the renderer runs onBeforeRender and skips the draw (js/renderer-backend.js).
    sentinel.frustumCulled = false;
    sentinel.renderOrder = -99990; // After the normal hand driver's -100000 sync, before visible hands/feet.
    sentinel.onBeforeRender = () => {
      const scope = state.drawScope;
      if (!scope || scope.applied || scope.previous?.applied || !dancing()
        || global.CharacterActionLocks?.isLocked?.(PLAYER_ID, 'pose')) return;
      scope.applied = true; // Do not accumulate when a renderer repeats the sentinel.
      const c = clock();
      try {
        applyLegLayer(c, scope.undo);
        applyHandLayer(c, scope.undo);
      } catch (error) {
        restoreDrawScope(scope);
        state.poseErrors++;
        state.lastPoseError = String(error?.message || error);
      }
    };
    player.add(sentinel);
    state.sentinel = sentinel;
    state.sentinelParent = player;
  }

  function patchComposer(api) {
    if (!api?.setChannel || api.setChannel.__socialDanceRuntimeWrapped) return;
    const originalSet = api.setChannel.bind(api), originalClear = api.clearChannel?.bind(api);
    api.setChannel = function socialDanceComposerSet(name, contribution) {
      if (name === WEAPON_IDLE_CHANNEL && dancing()) { originalClear?.(WEAPON_IDLE_CHANNEL); return false; }
      return originalSet(name, contribution);
    };
    api.setChannel.__socialDanceRuntimeWrapped = true;
  }

  // Runs every frame from maintainDanceState: look the wheel up by id (it only
  // exists while open) instead of scanning the whole document, and compare
  // before writing so an unchanged wedge queues no attribute mutations.
  function syncInstrumentWedge() {
    const wheel = document.getElementById?.('socialActionWheel');
    const sector = wheel?.querySelector?.('.socialActionSector[data-social-index="0"]');
    if (!sector) return;
    const owned = ownsInstrument();
    if (sector.classList.contains('blocked') === owned) sector.classList.toggle('blocked', !owned);
    const ariaDisabled = owned ? 'false' : 'true';
    if (sector.getAttribute('aria-disabled') !== ariaDisabled) sector.setAttribute('aria-disabled', ariaDisabled);
    const label = sector.querySelector?.('.socialActionLabel');
    const opacity = owned ? '' : '0.34';
    if (label && label.style.opacity !== opacity) label.style.opacity = opacity;
  }

  function beginDanceOwnership() {
    const locks = global.CharacterActionLocks?.getDebug?.() || [];
    const old = locks.find(lock => lock?.owner === 'social-dance');
    if (old?.token) global.CharacterActionLocks?.release?.(old.token);
    state.danceLock = global.CharacterActionLocks?.acquire?.({
      owner: 'social-dance-locomotion-blend',
      reason: 'Dance layer keeps movement available',
      participants: [{ id: PLAYER_ID, channels: ['tools', 'actions'] }],
    }) || null;
    const putAway = dep('putAwayHeldEquipment');
    if (typeof putAway === 'function') putAway();
  }

  function suppressHeldVisual() {
    global.PlayerBodyTransformComposer?.clearChannel?.(WEAPON_IDLE_CHANNEL);
    const holder = dep('toolHolder');
    if (!holder) return;
    if (state.toolHolder !== holder) {
      state.toolHolder = holder;
      state.toolHolderVisible = holder.visible !== false;
    }
    holder.visible = false;
  }

  function endDanceOwnership() {
    state.danceLock?.release?.();
    state.danceLock = null;
    if (state.toolHolder && state.toolHolderVisible != null) state.toolHolder.visible = !!state.toolHolderVisible;
    state.toolHolder = null;
    state.toolHolderVisible = null;
    state.danceKey = null;
    state.danceStartedAt = 0;
    global.NpcSocialStimuli?.clear?.(DANCE_STIM_ID);
  }

  function emitDanceStimulus(t) {
    if (t - state.lastStimAt < 500) return;
    const api = global.NpcSocialStimuli, player = currentPlayerMesh(), THREE = global.THREE;
    const getArea = dep('getCurrentArea');
    const area = typeof getArea === 'function' ? getArea() : null;
    if (!api?.emit || !player || !THREE || !area) return;
    const p = player.getWorldPosition(new THREE.Vector3());
    api.emit({ id: DANCE_STIM_ID, type: 'dance', area, x: p.x, z: p.z, radius: 9, strength: 0.72, durationMs: 1300, sourceIsPlayer: true });
    state.lastStimAt = t;
  }

  function visibleDebug() {
    const output = document.getElementById?.('socialActionWheelDebug');
    if (!output) return;
    const render = global.SocialActionR128RenderBridge?.getDebug?.() || {};
    const base = String(output.textContent || '').replace(/\s*\| Runtime:r128=.*$/, '');
    const text = `${base} | Runtime:r128=${global.SocialActionR128RenderBridge?.installed ? 'yes' : 'no'} dispatch=${render.dispatchCount || 0} move=${state.danceLock ? 'blend' : 'off'} leg=${state.legApplications} hand=${state.handApplications}`;
    if (output.textContent !== text) output.textContent = text; // Unchanged writes would still wake every body-wide MutationObserver.
  }

  function maintainDanceState({ timestamp }) {
    discoverHandRig();
    ensureSentinel();
    const active = dancing();
    if (active && !state.lastDancing) beginDanceOwnership();
    if (active) { suppressHeldVisual(); emitDanceStimulus(timestamp); clock(timestamp); }
    else if (state.lastDancing) endDanceOwnership();
    state.lastDancing = active;
    syncInstrumentWedge();
  }

  chainGlobal('ProceduralLegAnimation', patchLegApi);
  chainGlobal('PlayerBodyTransformComposer', patchComposer);
  global.RenderHooks?.register?.({
    id: 'player-social-dance-limbs', owner: 'social-action-dance-runtime.js',
    order: (global.RenderHooks.ORDER?.PLAYER_BODY_COMPOSER ?? 800) + 1,
    scope: 'render', // Restore before the body composer unwinds its own root/leg pose.
    appliesTo: dancing,
    before: beginDraw, after: endDraw,
  });

  const style = document.createElement('style');
  style.textContent = '.socialActionSector.blocked{filter:grayscale(1)}.socialActionSector.blocked.active{background:rgba(255,255,255,.055)!important}';
  document.head.appendChild(style);
  global.setInterval?.(visibleDebug, 500);

  global.RuntimeFrameScheduler.register('social-action-dance-state', maintainDanceState, {
    owner: 'SocialActionDanceRuntime',
    description: 'Drives dance ownership start/end, leg/hand rig discovery, sentinel maintenance, social stimulus emission, and Kurraya wedge sync. The actual dance-over-walk leg/hand pose application stays in the sentinel\'s own onBeforeRender hook.',
  });

  global.SocialActionDanceRuntime = {
    installed: true,
    ownsInstrument,
    getDebug: () => ({
      dancing: dancing(),
      playerLegCaptured: !!state.legHandle,
      playerHandCaptured: !!state.handRig,
      movementBlend: !!state.danceLock,
      lastLegSpeed: state.lastLegSpeed,
      legApplications: state.legApplications,
      handApplications: state.handApplications,
      hasPreRenderSentinel: !!state.sentinel,
      poseConflicts: state.poseConflicts, poseErrors: state.poseErrors, lastPoseError: state.lastPoseError || null,
      activeDrawUndoEntries: state.drawScope?.undo.length || 0,
    }),
  };
})(window);
