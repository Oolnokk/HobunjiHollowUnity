// NPC dance presentation repair layer.
//
// Two deliberately presentation-only responsibilities live here:
// 1) Dance hands are applied AFTER ProceduralHandFrameDriver's -100000
//    pre-render sync, so the dance pose becomes the final hand pose just like
//    the proven-working player social dance path. The pose intentionally stays
//    on the sockets after the visible draw: outline/depth/material-ID renders
//    may filter invisible sentinels out by layer, so restoring between render()
//    calls can expose the ordinary idle hierarchy to those secondary passes.
//    Repeated sentinel draws are idempotent: each side remembers the latest
//    ordinary-driver baseline and always reapplies the dance from that baseline
//    instead of accumulating dance deltas.
// 2) World-avatar front textures are re-baked with the authored `smile`
//    mouth while an NPC is actually dancing, then restored to the ordinary
//    resting expression when the dance ends. This never mutates dialogue
//    state or the NPC's persisted appearance data.
(function (global) {
  'use strict';

  if (global.NpcDancePresentationRuntime?.installed) return;

  const THREE = global.THREE;
  if (!THREE) return;

  const state = {
    plannerDeps: null,
    sentinels: new Map(), // npcId -> { walker, sentinel, left, right, session, handPoseState }
    smile: new Map(), // npcId -> async expression refresh state
    handApplications: 0,
    handBaseRefreshes: 0, // Counts fresh ordinary-hand baselines captured after the normal hand driver updates a socket.
    handBaseReuses: 0, // Isolated previews; the compositor reports the authoritative game render-pass counters.
    handOverlayConflicts: 0, // Tracks a rejected hand claim when a scripted paired action has priority.
    smileApplications: 0,
    smileRestores: 0,
    smileErrors: 0,
  };

  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, Number(value) || 0));
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  function socialConfig() {
    return global.SCRATCHBONES_CONFIG?.game?.socialActions || {};
  }

  function cfgNumber(key, fallback, lo = -Infinity, hi = Infinity) {
    const value = Number(socialConfig()[key]);
    return Number.isFinite(value) ? Math.max(lo, Math.min(hi, value)) : fallback;
  }

  function chainGlobal(name, patcher) {
    const current = global[name];
    if (current) patcher(current);
    const descriptor = Object.getOwnPropertyDescriptor(global, name);
    if (descriptor && !descriptor.configurable) return;
    let stored = descriptor && Object.prototype.hasOwnProperty.call(descriptor, 'value') ? descriptor.value : current;
    const oldGet = descriptor?.get;
    const oldSet = descriptor?.set;
    try {
      Object.defineProperty(global, name, {
        configurable: true,
        enumerable: descriptor?.enumerable ?? true,
        get() { return oldGet ? oldGet.call(global) : stored; },
        set(value) {
          if (oldSet) oldSet.call(global, value);
          else stored = value;
          const resolved = oldGet ? oldGet.call(global) : stored;
          if (resolved) patcher(resolved);
        },
      });
    } catch (_) {}
  }

  function patchPlanner(api) {
    if (!api?.init || api.init.__npcDancePresentationDepsWrapped) return;
    const originalInit = api.init.bind(api);
    api.init = function npcDancePresentationPlannerInit(injectedDeps) {
      state.plannerDeps = injectedDeps || state.plannerDeps;
      return originalInit(injectedDeps);
    };
    api.init.__npcDancePresentationDepsWrapped = true;
  }

  function arrivedForSocialPose(walker, target) {
    if (!walker?.root || !(target?.socialDance || target?.socialAncestorCeremony)) return false;
    if (walker.state === 'idle') return true;
    if (!Number.isFinite(target.c) || !Number.isFinite(target.r)) return false;
    return Math.hypot(
      walker.root.position.x - (target.c + 0.5),
      walker.root.position.z - (target.r + 0.5),
    ) <= cfgNumber('npcDancePresentationArrivalRadiusTiles', 0.72, 0.05, 3);
  }

  function walkerDimensions(walker) {
    const height = Math.max(0.05, Number(walker?.avatarHeight) || 0.9);
    const width = Math.max(0.05, Number(walker?.avatarWidth) || height * 0.72 || 0.9);
    return { width, height };
  }

  function socketsFor(entry) {
    const rigGroup = entry.walker?.avatarGroup?.userData?.proceduralHandRig?.group; // Current hand generation, not a stale detached avatar.
    const belongs = socket => {
      if (!socket?.parent) return false;
      if (!rigGroup) return true;
      for (let node = socket; node; node = node.parent) if (node === rigGroup) return true;
      return false;
    };
    if (belongs(entry.left) && belongs(entry.right)) return { left: entry.left, right: entry.right };
    if (entry.left || entry.right) releaseHandPose(entry); // Dispose old hand claims before a rebuilt rig takes over.
    let left = null;
    let right = null;
    entry.walker?.root?.traverse?.(node => {
      if (!belongs(node)) return; // A rebuilt avatar can coexist briefly with old sockets under the same NPC root.
      if (node?.name === 'left_hand_socket') left = node;
      else if (node?.name === 'right_hand_socket') right = node;
    });
    entry.left = left;
    entry.right = right;
    return { left, right };
  }

  function socketMatchesAppliedPose(socket, poseState) {
    if (!socket || !poseState?.appliedPos) return false;
    // Position only: the ordinary hand driver rewrites position every update,
    // while ProceduralHandForearmAlignment re-rotates the danced socket after
    // this sentinel. Comparing rotation too made the next (outline) pass take
    // the lifted socket as a new baseline and add the punch a second time.
    return socket.position.distanceToSquared(poseState.appliedPos) <= 1e-12;
  }

  function baselineForSide(entry, side, socket) {
    const previous = entry.handPoseState?.[side] || null; // Last ordinary baseline and final dance pose for this side.
    if (previous && socketMatchesAppliedPose(socket, previous)) {
      state.handBaseReuses++;
      return previous;
    }

    const next = {
      basePos: socket.position.clone(), // Ordinary hand-driver position used as the source for every dance reapplication until that driver changes it.
      baseQuat: (previous?.appliedQuat && socket.quaternion?.dot
        && Math.abs(Math.abs(socket.quaternion.dot(previous.appliedQuat)) - 1) < 1e-7
        ? previous.baseQuat : socket.quaternion).clone(), // A position-only hand refresh must not rebase rotation on our own previous dance twist.
      appliedPos: null,
      appliedQuat: null, // Track the last dance-authored rotation separately from the forearm driver's rotation.
    };
    entry.handPoseState[side] = next;
    state.handBaseRefreshes++;
    return next;
  }

  function rememberAppliedPose(socket, poseState) {
    if (!poseState.appliedPos) poseState.appliedPos = socket.position.clone();
    else poseState.appliedPos.copy(socket.position);
    if (!poseState.appliedQuat) poseState.appliedQuat = socket.quaternion.clone();
    else poseState.appliedQuat.copy(socket.quaternion);
  }

  function overlayOwner(entry, side) {
    return 'npc-dance-hand:' + String(entry.walker?.rec?.id || 'unknown') + ':' + side; // Stable per-socket compositor ownership identifier.
  }

  function releaseHandPose(entry) {
    // Release only the values this late render hook still owns. New hand-grip
    // and forearm writers may have replaced either value independently.
    if (entry.useCompositor && global.ActorRigCompositor?.releasePoseOverlay) {
      for (const side of ['left', 'right']) {
        const socket = entry[side];
        if (socket && global.ActorRigCompositor.releasePoseOverlay(socket, overlayOwner(entry, side))) {
          socket.updateMatrix?.();
          socket.updateMatrixWorld?.(true);
        }
        entry.handPoseState[side] = null; // Compositor—not the old private snapshots—is authoritative in the game.
      }
      entry.useCompositor = false;
      return;
    }
    for (const side of ['left', 'right']) {
      const socket = entry[side], pose = entry.handPoseState?.[side];
      if (!socket || !pose) continue;
      let restored = false;
      if (socketMatchesAppliedPose(socket, pose)) {
        socket.position.copy(pose.basePos);
        restored = true;
      }
      if (pose.appliedQuat && socket.quaternion?.dot
          && Math.abs(Math.abs(socket.quaternion.dot(pose.appliedQuat)) - 1) < 1e-7) {
        socket.quaternion.copy(pose.baseQuat);
        restored = true;
      }
      if (restored) { socket.updateMatrix?.(); socket.updateMatrixWorld?.(true); }
      entry.handPoseState[side] = null;
    }
  }

  function cancelHandPose(entry) {
    releaseHandPose(entry); // Cancel even when the sentinel was not drawn this frame (culled/hidden NPC).
    entry.session = null;
    entry.lastPresentedFrameId = null; // Next animation/render frame must first recompute the new owner's hand baseline.
  }
  function lateHandPose(entry, target) {
    if (!arrivedForSocialPose(entry.walker, target)) { cancelHandPose(entry); return; }
    const participant = global.NpcCharacterState?.participantId?.(entry.walker?.rec?.id)
      || 'npc:' + String(entry.walker?.rec?.id || ''); // Paired kisses and other exclusive pose owners outrank the presentation hand dance.
    if (global.CharacterActionLocks?.isLocked?.(participant, 'pose')) { cancelHandPose(entry); return; }

    const presentation = target.socialDance || target.socialAncestorCeremony;
    const ceremony = !!target.socialAncestorCeremony; // Mourners do not dance or smile.
    const { left, right } = socketsFor(entry);
    if (!left || !right) return;

    const session = `${presentation.stimulusId || 'dance'}:${presentation.style || 'loose-sway'}:${presentation.armStyle || 'overhead-punch'}`;
    if (entry.session !== session) {
      releaseHandPose(entry); // A new dance style must not inherit a prior dance's hand offset.
      entry.session = session;
      entry.handPoseState = { left: null, right: null };
    }

    const beat = Number(global.SocialRhythmClock?.dancerBeatAt?.(
      entry.walker.rec?.id,
      nowMs(),
      session,
    ));
    if (!Number.isFinite(beat)) return;

    const dimensions = walkerDimensions(entry.walker);
    const phase = beat * Math.PI * 2;
    const fourBeatSway = Math.sin(phase * 0.25);
    const beatT = ((beat % 1) + 1) % 1;

    for (const side of ['left', 'right']) {
      const socket = side === 'left' ? left : right;
      const paint = poseState => {
      socket.position.copy(poseState.basePos);
      socket.quaternion.copy(poseState.baseQuat);

      const sign = Math.sign(poseState.basePos.x) || (side === 'left' ? -1 : 1);
      if (ceremony) {
        // A restrained, slowly breathing bow with hands folded in front of the torso, using the real NPC hand sockets.
        const bow = Math.max(0, Math.sin(phase * .125)) * .05;
        socket.position.x = sign * dimensions.width * .095;
        socket.position.y = poseState.basePos.y + dimensions.height * (.02 + bow);
        socket.position.z += dimensions.height * .075;
        socket.rotateX(side === 'left' ? -.32 : .32);
      } else if (presentation.armStyle === 'tpose-jiggle') {
        socket.position.x += sign * dimensions.width * 0.32;
        socket.position.y += dimensions.height * (
          0.08 + 0.035 * Math.sin(phase + (side === 'right' ? Math.PI : 0))
        );
        socket.position.z += fourBeatSway * dimensions.height * 0.035;
        socket.rotateZ(sign * (0.10 + 0.06 * Math.sin(phase * 0.5)));
      } else {
        const sidePhase = side === 'right' ? (beatT + 0.5) % 1 : beatT;
        const punch = Math.pow(Math.max(0, Math.sin(Math.PI * sidePhase)), 0.45);
        const reach = entry.walker.avatarGroup?.userData?.proceduralHandRig?.armLengthForSide?.(side) || dimensions.height * 0.29; // Uses each species' actual wrist-to-shoulder reach instead of its padded portrait height.
        socket.position.x *= 1 - 0.32 * punch;
        socket.position.y += reach * (1.12 + 0.88 * punch);
        socket.position.z += dimensions.height * (0.045 - 0.055 * punch);
        socket.rotateX(-0.35 * punch);
      }
      socket.updateMatrix?.();
      socket.updateMatrixWorld?.(true);
      }; // Same choreography for the shared game compositor and isolated preview fallback.
      if (global.ActorRigCompositor?.applyPoseOverlay) {
        const applied = global.ActorRigCompositor.applyPoseOverlay(socket, overlayOwner(entry, side),
          (node, basePos, baseQuat) => paint({ basePos, baseQuat })); // Central idempotent baseline and paired-action conflict protection.
        if (applied) entry.useCompositor = true;
        else state.handOverlayConflicts++; // Do not seize a hand already held by a newer paired pose.
      } else {
        const poseState = baselineForSide(entry, side, socket);
        paint(poseState);
        rememberAppliedPose(socket, poseState); // Editor preview without compositor preserves the original behavior.
      }
    }

    // Deliberately do NOT restore the sockets after renderer.render(). The player
    // dance path leaves its final hand pose in place too. Secondary outline/depth
    // passes may omit invisible sentinels, so persisting this pose is what keeps
    // every later draw in the frame on the same hierarchy transform.
    state.handApplications++;
  }

  function disposeSentinel(entry) {
    const sentinel = entry?.sentinel;
    if (!sentinel) return;
    cancelHandPose(entry); // Despawn/avatar replacement releases any pose still owned by dance.
    sentinel.parent?.remove?.(sentinel);
    sentinel.geometry?.dispose?.();
    sentinel.material?.dispose?.();
    entry.sentinel = null;
  }

  function makeSentinel(walker) {
    if (!walker?.root || !walker.rec?.id) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,
      0.0001, 0, 0,
      0, 0.0001, 0,
    ], 3));
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false });
    material.colorWrite = false;
    const sentinel = new THREE.Mesh(geometry, material);
    sentinel.name = `${walker.rec.id}_npc_dance_hand_sync`;
    (sentinel.userData ||= {}).hobunjiDrawHookOnly = true; // Hook only: the renderer runs onBeforeRender and skips the draw (js/renderer-backend.js).
    sentinel.frustumCulled = false;
    // ProceduralHandFrameDriver owns -100000. This deliberately follows it,
    // matching the working player-social dance ownership ordering.
    sentinel.renderOrder = cfgNumber('npcDanceHandSyncRenderOrder', -99990, -99999, -1000);
    const entry = {
      walker,
      sentinel,
      left: null,
      right: null,
      session: null, // Current dance session key; a change invalidates remembered ordinary baselines.
      handPoseState: { left: null, right: null }, // Legacy preview fallback; real gameplay uses compositor-owned hand overlays.
      lastPresentedFrameId: null, // A secondary outline pass in the same scheduler frame must retain the FINAL forearm-aligned wrist.
    };
    sentinel.onBeforeRender = (_renderer, renderScene) => {
      const target = walker.currentScheduleTarget;
      if (!arrivedForSocialPose(walker, target)) {
        cancelHandPose(entry); // Leaving the dance location also releases the hands, not only ending the schedule.
        return;
      }
      const frameId = global.RuntimeFrameScheduler?.frameId?.(); // Hand/forearm rendering is memoized by the same real frame ID.
      if (renderScene?.overrideMaterial && frameId != null && entry.lastPresentedFrameId === frameId) {
        return; // Outline/depth passes must KEEP the final forearm-aligned visible quaternion, not reapply pre-forearm dance.
      }
      lateHandPose(entry, target);
      if (entry.useCompositor && frameId != null) entry.lastPresentedFrameId = frameId;
    };
    walker.root.add(sentinel);
    state.sentinels.set(String(walker.rec.id), entry);
    return entry;
  }

  function currentWalkers() {
    if (!state.plannerDeps?.listNpcWalkersInArea) return [];
    const area = state.plannerDeps.getCurrentArea?.();
    return state.plannerDeps.listNpcWalkersInArea(area) || [];
  }

  function syncSentinels() {
    const walkers = currentWalkers();
    const live = new Set();
    for (const walker of walkers) {
      const id = String(walker?.rec?.id || '');
      if (!id || !walker?.root) continue;
      live.add(id);
      const existing = state.sentinels.get(id);
      if (!existing || existing.walker !== walker || existing.sentinel?.parent !== walker.root) {
        if (existing) disposeSentinel(existing);
        makeSentinel(walker);
      } else if (!arrivedForSocialPose(walker, walker.currentScheduleTarget)) {
        cancelHandPose(existing); // Periodic game tick releases offscreen dance poses without requiring render().
      }
    }
    for (const [id, entry] of state.sentinels) {
      if (live.has(id)) continue;
      disposeSentinel(entry);
      state.sentinels.delete(id);
    }
  }

  function profileForWalker(walker) {
    if (walker?.profile) return walker.profile;
    const rec = walker?.rec;
    if (!rec || !global.NpcAvatarPreview?.buildProfileFromNpcExport) return null;
    const profile = global.NpcAvatarPreview.buildProfileFromNpcExport({
      name: rec.name || rec.id || 'npc',
      appearance: rec.appearance || {
        speciesId: undefined,
        gender: rec.gender === 'female' ? 'female' : 'male',
        cosmetics: {},
      },
      equippedCosmetics: rec.equippedCosmetics || [],
      appliedDyes: rec.appliedDyes || {},
    });
    return global.PortraitHeadLayers?.mark(profile, rec) || profile;
  }

  async function renderExpressionScratch(walker, smiling, seatId) {
    const preview = global.NpcAvatarPreview;
    const composer = global.portraitBreathingComposer;
    const source = walker?.avatarFrontCanvas || walker?.avatarGroup?.userData?.sourceCanvas;
    const profile = profileForWalker(walker);
    if (!source?.width || !source?.height || !profile || !preview?.renderProfileToCanvas || !composer) {
      throw new Error('NPC portrait expression renderer is not ready.');
    }

    if (smiling) {
      composer.setExpression?.(seatId, 'smile', cfgNumber('npcDanceSmileExpressionDurationMs', 86400000, 1000, 86400000));
    } else {
      composer.clearExpression?.(seatId);
    }

    const scratch = document.createElement('canvas');
    scratch.width = source.width;
    scratch.height = source.height;
    if (await preview.renderProfileToCanvas(scratch, profile, {
      seatId,
      forceEyesOpen: true,
    }) === false) throw new Error('NPC dance expression renderer declined the draw.');
    return scratch;
  }

  function commitExpressionCanvas(walker, scratch) {
    const target = walker?.avatarFrontCanvas || walker?.avatarGroup?.userData?.sourceCanvas;
    if (!target?.getContext || !scratch) return false;
    const ctx = target.getContext('2d');
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(scratch, 0, 0, target.width, target.height);
    global.PortraitHeadLayers?.copy(target, scratch); // Children's head/body runs travel with the pixels.
    return !!global.PNGPlaneAvatar?.refreshSinglePlaneAvatarModel?.(
      walker.avatarGroup,
      target,
      { backCanvas: walker.avatarBackCanvas || walker.avatarGroup?.userData?.backCanvas || null },
    );
  }

  function ensureSmileRecord(walker) {
    const id = String(walker?.rec?.id || '');
    if (!id) return null;
    let record = state.smile.get(id);
    if (!record) {
      record = {
        id,
        walker,
        desired: false,
        applied: false,
        generation: 0,
        busy: false,
        nextRetryAt: 0,
        lastError: null,
      };
      state.smile.set(id, record);
    }
    record.walker = walker;
    return record;
  }

  async function processSmile(record) {
    if (!record || record.busy || nowMs() < record.nextRetryAt) return;
    record.busy = true;
    try {
      while (record.applied !== record.desired) {
        const desired = record.desired;
        const generation = record.generation;
        const walker = record.walker;
        const profileAtStart = walker?.profile; // Prevent an old smile bake from overwriting a wardrobe refresh.
        const seatId = `world-dance:${record.id}`;
        let scratch;
        try {
          scratch = await renderExpressionScratch(walker, desired, seatId);
        } catch (error) {
          record.lastError = error?.message || String(error);
          record.nextRetryAt = nowMs() + 1200;
          state.smileErrors++;
          return;
        }
        // A dance may have ended/restarted while portrait assets were loading.
        // Never commit an obsolete expression frame to the live texture.
        if (generation !== record.generation || desired !== record.desired || walker !== record.walker
            || walker?.profile !== profileAtStart) continue; // Profile identity changes only after the current outfit was committed.
        if (!commitExpressionCanvas(walker, scratch)) {
          record.lastError = 'PNGPlaneAvatar refresh failed';
          record.nextRetryAt = nowMs() + 1200;
          state.smileErrors++;
          return;
        }
        record.applied = desired;
        record.lastError = null;
        record.nextRetryAt = 0;
        if (desired) state.smileApplications++;
        else state.smileRestores++;
      }
    } finally {
      record.busy = false;
    }
  }

  function requestSmile(walker, desired) {
    const record = ensureSmileRecord(walker);
    if (!record) return;
    const next = !!desired;
    if (record.desired !== next) {
      record.desired = next;
      record.generation++;
    }
    if (record.applied !== record.desired) processSmile(record);
  }

  function syncSmiles() {
    const walkers = currentWalkers();
    const live = new Set();
    for (const walker of walkers) {
      const id = String(walker?.rec?.id || '');
      if (!id) continue;
      live.add(id);
      const target = walker.currentScheduleTarget;
      requestSmile(walker, !!target?.socialDance && arrivedForSocialPose(walker, target));
    }
    // If somebody leaves the current area while smiling, restore the canvas
    // on the retained walker reference so they are not still smiling the next
    // time this already-existing world avatar becomes visible.
    for (const [id, record] of state.smile) {
      if (!live.has(id) && record.walker) requestSmile(record.walker, false);
    }
  }

  function tick() {
    syncSentinels();
    syncSmiles();
  }

  chainGlobal('NpcActivityPlanner', patchPlanner);
  global.setInterval?.(tick, cfgNumber('npcDancePresentationPollMs', 180, 60, 1000));
  global.setTimeout?.(tick, 0);

  global.NpcDancePresentationRuntime = Object.freeze({
    installed: true,
    getDebug(npcId) {
      if (npcId) {
        const id = String(npcId);
        const entry = state.sentinels.get(id);
        const smile = state.smile.get(id);
        return {
          npcId: id,
          hasHandSentinel: !!entry?.sentinel?.parent,
          handSentinelRenderOrder: entry?.sentinel?.renderOrder ?? null,
          handPoseOwnership: 'persist-until-ordinary-hand-sync',
          compositorOwner: entry?.useCompositor ? 'npc-dance-hand' : 'legacy-preview',
          handSession: entry?.session || null,
          dancing: !!entry?.walker?.currentScheduleTarget?.socialDance,
          smileDesired: smile?.desired ?? false,
          smileApplied: smile?.applied ?? false,
          smileBusy: smile?.busy ?? false,
          smileError: smile?.lastError || null,
        };
      }
      return {
        depsCaptured: !!state.plannerDeps,
        handPoseOwnership: 'persist-until-ordinary-hand-sync',
        handOverlayConflicts: state.handOverlayConflicts,
        handSentinels: state.sentinels.size,
        handApplications: state.handApplications,
        handBaseRefreshes: state.handBaseRefreshes,
        handBaseReuses: state.handBaseReuses,
        smileApplications: state.smileApplications,
        smileRestores: state.smileRestores,
        smileErrors: state.smileErrors,
        smilingNpcIds: [...state.smile.values()].filter(record => record.applied).map(record => record.id),
      };
    },
  });
})(window);
