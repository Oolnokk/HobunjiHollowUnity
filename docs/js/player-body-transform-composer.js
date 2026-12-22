// Central composition point for the local player's rendered body transform.
//
// Gameplay-facing state (player.angle, aim cones, movement direction, mount
// steering, etc.) deliberately stays outside this module. game.js can continue
// resolving its existing base playerMesh transform (dead-zone facing, authored
// attack/tool body yaw, movement bob, and other legacy base-pose writers); this
// composer owns only the FINAL visual-layer delta applied after those systems
// have finished.
//
// New systems should contribute named channels instead of writing shared body
// rotations directly. Channels are ordered by priority and can be additive or
// overriding. External body-bound visuals (tool holder, shoulder pets, future
// attachments) register providers rather than reaching into this renderer.
(() => {
  'use strict';

  const THREE = window.THREE;
  const legApi = window.ProceduralLegAnimation;
  if (!THREE || !legApi?.attach || window.PlayerBodyTransformComposer) return;

  const channels = window.ActorRigCompositor?.channelStore?.('player-body') || new Map(); // Shares the canonical actor-pose ownership registry with all named rig layers.
  const externalRootProviders = new Map();
  const PLAYER_HEAD_MAX_YAW_DEG = 65; // Shared body-relative neck limit used by ordinary aim, animation-composed body yaw, and seated camera look.
  const PLAYER_HEAD_MAX_YAW_RAD = THREE.MathUtils.degToRad(PLAYER_HEAD_MAX_YAW_DEG); // Used by applyPlayerNeckYawLimit for range checks and the final hard clamp.
  let playerMesh = null;
  let playerLegRoot = null;
  let playerLegHandle = null; // The live ProceduralLegAnimation handle, so body-lowering channels can ask the legs to fold.
  let playerPosteriorY = 0;
  let playerNeckJointCache = null; // Cached current player neck bone; invalidated when the rig/avatar is replaced so rebuilds retarget automatically.
  let renderSequence = 0; // Incremented for Pixel Probe correlation across real render calls.
  let unrelatedSceneSkips = 0; // Counts editor/preview render passes whose scenes do not contain the live player rig.
  let lastRenderDebug = null; // Read by getDebug() so mobile reports can inspect temporary render state after restoration.
  const headAimTarget = new THREE.Vector3(); // Copied from gameplay's shared interaction/fishing target before render.
  const headAimOrigin = new THREE.Vector3(); // Reused for the neck's position after all body lean has been composed.
  const headAimDirection = new THREE.Vector3(); // Reused to resolve the target in the final neck-parent orientation.
  const headAimParentQuaternion = new THREE.Quaternion(); // Inverts final body yaw/pitch/roll without treating mirrored scale as rotation.
  let headAimEnabled = false; // Cutscene, inspection, and ragdoll owners clear this target.
  let headAimSource = null; // Exposed through existing mobile render diagnostics.
  let headAimFaces = null; // Optional dialogue-only live origin and target providers, cleared with the ordinary aim target.
  let headAimMaxYaw = Math.PI, headAimMaxPitch = Math.PI; // Optional physical range for staged eye contact.
  let pendingCapture = null; // One-shot callback fired mid-render, after the temporary delta lands but before it's undone — see captureNextRenderTransforms().

  // Windblown is an additive visual consumer of ResourceSystem's shared motion
  // state, not another movement or facing solver. Draw it in this existing
  // frame transaction so main/depth/replay passes see the same pose.
  const WINDBLOWN_CHANNEL = 'windblown-tilt'; // Player world-space channel and non-player draw owner.
  const WINDBLOWN_MAX_TILT_RAD = Math.PI / 4; // 100 Windblown points = 45 degrees; matches movement's 100-point severity cap.
  const windPoseSample = { x: 0, y: 0, amount: 0 }; // Reused for every affected actor, no per-actor sample allocation.
  const windWorldQuaternion = new THREE.Quaternion(); // World-space downwind lean, independent of facing.
  const windParentQuaternion = new THREE.Quaternion(); // Parent orientation used to convert the same wind to each actor's local frame.
  const windLocalQuaternion = new THREE.Quaternion(); // Temporary additive local rotation for non-player rigs.

  function readWindblownTilt(entity, target) {
    if (!entity || entity.prone || entity.health <= 0 || entity._impactRagdollPlayback ||
        entity.state === 'alcohol-blackout' ||
        !window.ResourceSystem?.sampleWindblown?.(entity, windPoseSample)) return 0;
    const angle = windPoseSample.amount * WINDBLOWN_MAX_TILT_RAD / 100;
    const halfSin = Math.sin(angle * 0.5);
    // Gameplay X/Y is world X/Z. The axis (windZ, 0, -windX)
    // rotates world up toward the actual direction of displacement.
    target.set(windPoseSample.y * halfSin, 0, -windPoseSample.x * halfSin, Math.cos(angle * 0.5));
    return angle;
  }

  function syncPlayerWindblownChannel(suppressed, renderDebug) {
    const player = window.Combat?.deps?.player;
    const angle = suppressed || window.ImpactRagdollPlayback?.isActive?.() ? 0 : readWindblownTilt(player, windWorldQuaternion);
    renderDebug.windblownPlayerTiltDeg = angle * 180 / Math.PI;
    if (!angle) { if (channels.has(WINDBLOWN_CHANNEL)) clearChannel(WINDBLOWN_CHANNEL); return; }
    const prior = channels.get(WINDBLOWN_CHANNEL)?.quaternion; // Renew unchanged wind without replacing its channel record.
    if (prior && prior.x === windWorldQuaternion.x && prior.y === windWorldQuaternion.y &&
        prior.z === windWorldQuaternion.z && prior.w === windWorldQuaternion.w &&
        touchChannel(WINDBLOWN_CHANNEL)) return;
    setChannel(WINDBLOWN_CHANNEL, {
      priority: 90, mode: 'additive', space: 'world', leaseMs: 500,
      excludeExternalProviders: ['equippedTool', 'heldItem'], // Same attachment policy as ordinary movement lean.
      quaternion: windWorldQuaternion,
    });
  }

  function composeOtherWindblownTilts(scene, undo, renderDebug) {
    const visuals = window.CharacterVisuals;
    const ledger = window.ActorRigCompositor;
    renderDebug.windblownOtherActors = 0;
    renderDebug.windblownOtherSkipped = 0;
    const area = window.GridTileAccessors?.getCurrentArea?.();
    if (!playerMesh || !scene?.isScene || area == null || !visuals?.forEachCharacter ||
        !ledger?.captureRenderTransforms || !window.ResourceSystem?.sampleWindblown ||
        window.ResourceSystem.hasOtherWindblown?.(area) === false) return;
    const kinds = visuals.KINDS;
    let applied = 0, skipped = 0; // Existing mobile compositor report records coverage and ownership conflicts.
    visuals.forEachCharacter(area, (kind, root, entity) => {
      if (kind === kinds.PLAYER || kind === kinds.CORPSE || kind === kinds.SHOULDER_PET ||
          !readWindblownTilt(entity, windWorldQuaternion)) return;
      // Civilian NPCs have a dedicated torso lean pivot; combat avatars and
      // creatures already expose a common visual root including both faces.
      const target = kind === kinds.NPC ? (entity._npcRunLeanPivot || entity.avatarGroup || root) : root;
      if (!target?.isObject3D || target === playerMesh || target.matrixAutoUpdate === false ||
          !isDescendantOf(target, scene) || ledger.renderPoseOwner?.(target) ||
          (entity.rec?.id && window.CharacterActionLocks?.isLocked?.(`npc:${entity.rec.id}`, 'pose')) ||
          ledger.absoluteOwner?.(entity.avatarRef?.impactPivot, 'quaternion') ||
          ledger.absoluteOwner?.(entity._cinematicPosePivot, 'quaternion')) { skipped++; return; }
      // Respect explicit pose/placement ownership anywhere above the portrait.
      for (let node = target; node && node !== scene; node = node.parent) {
        if (node.visible === false || ledger.absoluteOwner?.(node, 'quaternion')) { skipped++; return; }
      }
      // The existing ledger owns the exact authored Euler/quaternion rollback,
      // including run lean, drunken sway, attack poses and later layer writes.
      // Matrix restoration must also happen for manual-matrix render passes.
      undo.push(() => target.updateWorldMatrix?.(true, true));
      if (!ledger.captureRenderTransforms([target], WINDBLOWN_CHANNEL, undo, false, ['quaternion'])) {
        undo.pop(); skipped++; return;
      }
      hierarchyWorldQuaternion(target.parent, windParentQuaternion);
      windLocalQuaternion.copy(windParentQuaternion).invert().multiply(windWorldQuaternion).multiply(windParentQuaternion);
      target.quaternion.premultiply(windLocalQuaternion);
      target.updateWorldMatrix?.(true, true);
      applied++;
    });
    renderDebug.windblownOtherActors = applied;
    renderDebug.windblownOtherSkipped = skipped;
  }

  function finite(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  // Compose orientation strictly from the quaternion hierarchy. Three.js's
  // getWorldQuaternion() decomposes matrixWorld; when any ancestor has a
  // negative scale (the PNG-facing mirror), that reflection can be folded into
  // the returned quaternion as a spurious 180-degree turn. Position conversion
  // should still use matrixWorld so mirrored offsets remain correct, but facing
  // and body-channel rotation must never derive from scale.
  function hierarchyWorldQuaternion(node, target = new THREE.Quaternion()) {
    const chain = []; // Used below to apply local quaternions parent-first.
    let cursor = node; // Walks from the requested node to the scene root.
    while (cursor?.isObject3D) {
      chain.push(cursor);
      cursor = cursor.parent;
    }
    target.identity();
    for (let i = chain.length - 1; i >= 0; i--) target.multiply(chain[i].quaternion);
    return target.normalize();
  }

  function quaternionEulerDegrees(quaternion) {
    const euler = new THREE.Euler().setFromQuaternion(quaternion, 'YXZ'); // Converted below for compact probe output.
    const degrees = 180 / Math.PI; // Used for all three reported composer axes.
    return { pitch: euler.x * degrees, yaw: euler.y * degrees, roll: euler.z * degrees };
  }

  function hasRenderableDescendant(root) {
    if (!root?.isObject3D) return false;
    if (root.isMesh || root.isSprite || root.isLine || root.isPoints) return true;
    let found = false;
    root.traverse?.(obj => {
      if (!found && obj !== root && (obj.isMesh || obj.isSprite || obj.isLine || obj.isPoints)) found = true;
    });
    return found;
  }

  function isAvatarBodyRoot(child) {
    if (!child?.isObject3D) return false;
    const name = String(child.name || '').toLowerCase();
    const role = String(child.userData?.modelRole || '').toLowerCase();
    const pipeline = String(child.userData?.pngPipelineMode || '').toLowerCase();
    return role === 'temporary-npc-demo-model'
      || role === 'player'
      || role === 'player-avatar'
      || (pipeline === 'single' && role.includes('demo-model'))
      || name.includes('player_avatar')
      || name.includes('player_portrait')
      || name.includes('temporary_npc_portrait_model')
      || name.includes('hat_xray')
      || name.includes('occlusion_ghost');
  }

  function isDescendantOf(node, ancestor) {
    if (!node?.isObject3D || !ancestor?.isObject3D) return false;
    let cursor = node.parent;
    while (cursor) {
      if (cursor === ancestor) return true;
      cursor = cursor.parent;
    }
    return false;
  }

  function wrapSignedAngle(angle) {
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  }

  function currentPlayerNeckJoint() {
    if (playerNeckJointCache?.isBone && isDescendantOf(playerNeckJointCache, playerMesh)) return playerNeckJointCache;
    playerNeckJointCache = null;
    playerMesh?.traverse?.(object => {
      if (playerNeckJointCache) return;
      const rig = object?.userData?.neckRig; // Used here to find the current rebuilt player portrait without depending on generated bone names.
      if (rig?.available && rig.neckJoint?.isBone) playerNeckJointCache = rig.neckJoint;
    });
    return playerNeckJointCache;
  }

  // game.js authors the player's local neck yaw before render, already
  // subtracting PlayerBodyTransformComposer's pending body-yaw channels. That
  // makes this renderer boundary the one place where the REAL body-relative
  // result can be physically limited after ordinary aiming, combat/idle body
  // animation, and seated free-look have all contributed.
  //
  // Seated free-look is special: game.js's raw yaw points the head TOWARD the
  // camera because the camera sits at activeCameraAzimuthRad(). Once that
  // direction is outside the neck range, adding PI reverses it to the
  // direction the camera itself is FACING. The same ±65° hard limit is then
  // applied to that fallback as well.
  //
  // CAVEAT: shoulder-surf sets hobunjiPerspectiveAimLocked and bypasses the
  // limit entirely so the head stays exactly on the shared perspective point.
  // In steady state game.js's idle body catch-up keeps the residual inside 60°,
  // but that catch-up is rate-limited (SHOULDER_SURF_BODY_CATCHUP_RATE), so a
  // fast idle camera flick CAN show the head past 65° for a few frames before
  // the body squares up. If that transient ever reads as an overtwist on
  // screen, clamp the locked branch here rather than reintroducing a second
  // aim authority upstream.
  function applyPlayerNeckYawLimit(renderDebug, camera, undo) {
    if(window.CharacterActionLocks?.isLocked?.('player','head'))return; // A scoped authored/procedural gaze keeps its own anatomical limits.
    const neckJoint = currentPlayerNeckJoint();
    if (!neckJoint) return;
    if (neckJoint.userData?.maskboundHeadtakerNeckControlled) return; // Grappled player keeps moving, but independent gaze may not overwrite scripted head pitch.
    if (headAimEnabled && headAimSource === 'fishing-water') {
      renderDebug.neckYaw = { source: 'fishing-water', renderedDeg: THREE.MathUtils.radToDeg(neckJoint.rotation.y), waterTargetLocked: true };
      return; // Fishing's authored torso twist and side camera must not override the solved water gaze.
    }
    if (renderDebug.headAim?.source === 'npc-dialogue') {
      renderDebug.neckYaw = { source: 'npc-dialogue', renderedDeg: THREE.MathUtils.radToDeg(neckJoint.rotation.y) };
      return; // The final dialogue solve shares horizontal excess with the body and preserves gaze.
    }
    const rawYaw = finite(neckJoint.rotation.y); // Game-authored local neck yaw inspected below before the visual physical limit is applied.
    const sitState = window.__hobunjiFurnitureDebug?.sitInteraction; // Used only to distinguish the seated camera-look fallback from normal aim clamping.
    const seated = sitState?.phase === 'active';
    const outsideLookRange = seated && Math.abs(rawYaw) > PLAYER_HEAD_MAX_YAW_RAD; // Used below to switch from looking at the camera to following its facing direction.
    const requestedYaw = outsideLookRange ? wrapSignedAngle(rawYaw + Math.PI) : rawYaw; // Seated out-of-range target is the camera-facing direction, not the camera position.
    const perspectiveAimLocked = neckJoint.userData?.hobunjiPerspectiveAimLocked === true; // Shoulder aim keeps its shared logical endpoint; the rendered head additionally obeys the camera deadzone.
    const renderedYaw = perspectiveAimLocked
      ? requestedYaw
      : THREE.MathUtils.clamp(requestedYaw, -PLAYER_HEAD_MAX_YAW_RAD, PLAYER_HEAD_MAX_YAW_RAD); // Other head-turn sources retain the ordinary physical limit.
    const clampedYaw = window.PerpRotation?.clampedNeckYaw?.(neckJoint, playerMesh?.position, renderedYaw, perspectiveAimLocked ? Math.PI : PLAYER_HEAD_MAX_YAW_RAD, camera?.position) ?? renderedYaw;
    const compositor = window.ActorRigCompositor;
    if (Math.abs(clampedYaw - rawYaw) > 1e-9) {
      if (compositor && (!undo || !compositor.captureRenderTransforms([neckJoint], 'player-neck-render', undo, false, ['quaternion'], true))) return;
      if (!compositor && undo) { const oldYaw = neckJoint.rotation.y; undo.push(() => { neckJoint.rotation.y = oldYaw; }); }
      neckJoint.rotation.y = clampedYaw;
    }
    renderDebug.neckYaw = {
      cameraDeadzone: neckJoint.userData?.cameraDeadzone?.pixelProbeDebug || null, // Mobile probe can compare the independent head clamp with body facing.
      rawDeg: THREE.MathUtils.radToDeg(rawYaw),
      requestedDeg: THREE.MathUtils.radToDeg(requestedYaw),
      renderedDeg: THREE.MathUtils.radToDeg(neckJoint.rotation.y),
      maxDeg: PLAYER_HEAD_MAX_YAW_DEG,
      seated,
      perspectiveAimLocked,
      usedCameraFacingFallback: outsideLookRange,
    };
  }

  function setHeadAimTarget(point, source = 'interaction-ray', maxYawDeg = 180, maxPitchDeg = 180, faces = null) {
    headAimEnabled = !!point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
    headAimSource = headAimEnabled ? source : null;
    headAimFaces = headAimEnabled && source === 'npc-dialogue' ? faces : null;
    if (headAimEnabled) {
      headAimTarget.copy(point);
      headAimMaxYaw = THREE.MathUtils.degToRad(maxYawDeg);
      headAimMaxPitch = THREE.MathUtils.degToRad(maxPitchDeg);
    }
    return headAimEnabled;
  }

  // Head-anchored attachments (blowgun, held drink) sample the head AFTER the render-time head aim and neck limits, so a tool follows the
  // head that is actually drawn rather than the pre-clamp gameplay head. Each hook may push undo steps for what it moves.
  const postHeadAimHooks = new Set();
  function addPostHeadAimHook(hook) {
    if (typeof hook !== 'function') return () => {};
    postHeadAimHooks.add(hook);
    return () => postHeadAimHooks.delete(hook);
  }

  // A dialogue neck budget is a body-turn threshold, not a gaze clamp.
  // Begin sharing yaw at 60% of the budget; transfer at least all excess.
  function dialogueYawTransfer(yaw, maxYaw) {
    if (!Number.isFinite(yaw) || !Number.isFinite(maxYaw) || maxYaw <= 0) return 0;
    const magnitude = Math.abs(yaw); // Signed excess calculated independently of turn direction.
    return Math.sign(yaw) * Math.max(0, (magnitude - maxYaw * .6) * .5, magnitude - maxYaw);
  }

  function dialogueLocalDirection(neck, origin, target) {
    return new THREE.Vector3().copy(target).sub(origin).applyQuaternion(hierarchyWorldQuaternion(neck.parent).invert());
  }

  function transferPlayerDialogueYaw(yaw, undo) {
    if (!playerMesh?.isObject3D || playerMesh.visible === false || window.CharacterActionLocks?.isLocked?.('player','pose')
        || window.CharacterActionLocks?.isLocked?.('player','facing')) return false;
    renderFacingRotation.setFromAxisAngle(renderFacingUp, yaw);
    const pivot = playerMesh.localToWorld(renderFacingPivot.set(0, playerPosteriorY, 0)); // Rotate the same body and visual roots as the existing facing composer.
    if (applyWorldDelta(playerMesh, pivot, renderFacingRotation, renderFacingTranslation, undo) === false) return false;
    for (const {root} of currentOwnedRootEntries()) {
      if (root !== playerMesh) applyWorldDelta(root, pivot, renderFacingRotation, renderFacingTranslation, undo);
    }
    return true;
  }

  function transferNpcDialogueYaw(root, neck, origin, target, maxYawDeg, undo) {
    if (!root?.isObject3D || root.visible === false || !neck?.parent) return 0;
    const direction = dialogueLocalDirection(neck, origin, target); // Use the same orientation convention as the exact dialogue neck solve.
    if (!Number.isFinite(direction.x) || !Number.isFinite(direction.z) || Math.hypot(direction.x, direction.z) < 1e-8) return 0;
    const yaw = dialogueYawTransfer(Math.atan2(direction.x, direction.z), THREE.MathUtils.degToRad(maxYawDeg)); // Only horizontal overflow turns the rest of the NPC.
    if (Math.abs(yaw) < 1e-6) return 0;
    const compositor = window.ActorRigCompositor;
    if (compositor) {
      if (!compositor.captureRenderTransforms([root], 'npc-dialogue-body-render', undo, false, ['quaternion'], true)) return 0;
    } else {
      const previous = root.rotation.clone(); // Restore the simulation pose in isolated renderers.
      undo.push(() => root.rotation.copy(previous));
    }
    const parentWorld = hierarchyWorldQuaternion(root.parent); // Convert world-up yaw into the actual parent frame.
    const turn = new THREE.Quaternion().setFromAxisAngle(renderFacingUp, yaw);
    root.quaternion.premultiply(parentWorld.clone().invert().multiply(turn).multiply(parentWorld));
    root.updateWorldMatrix(true, true);
    return yaw;
  }

  function applyPlayerHeadAim(undo, renderDebug) {
    if (!headAimEnabled || window.CharacterActionLocks?.isLocked?.('player','head')) return;
    const neck = currentPlayerNeckJoint(); // Uses the current rebuilt rig rather than a second head registry.
    if (!neck?.parent || neck.userData?.maskboundHeadtakerNeckControlled) return;
    neck.updateWorldMatrix(true, false);
    neck.getWorldPosition(headAimOrigin);
    let target = headAimTarget; // Non-dialogue sources retain their existing neck-pivot aim.
    if (headAimFaces) {
      const liveTarget = headAimFaces.target?.();
      if (!liveTarget || !Number.isFinite(liveTarget.x) || !Number.isFinite(liveTarget.y) || !Number.isFinite(liveTarget.z)) return;
      target = liveTarget;
      const liveOrigin = headAimFaces.origin?.();
      if (liveOrigin && Number.isFinite(liveOrigin.x) && Number.isFinite(liveOrigin.y) && Number.isFinite(liveOrigin.z)) headAimOrigin.copy(liveOrigin);
    }
    headAimDirection.copy(target).sub(headAimOrigin);
    if (headAimDirection.lengthSq() < 1e-12) return;
    hierarchyWorldQuaternion(neck.parent, headAimParentQuaternion).invert();
    headAimDirection.applyQuaternion(headAimParentQuaternion);
    const compositor = window.ActorRigCompositor;
    if (compositor) {
      if (!compositor.captureRenderTransforms([neck], 'player-neck-render', undo, false, ['quaternion'], true)) return;
    } else {
      const previousRotation = neck.rotation.clone(); // Isolated tools without the shared ledger.
      undo.push(() => { neck.rotation.copy(previousRotation); });
    }
    const dialogue = headAimSource === 'npc-dialogue'; // Other sources keep existing aim behavior.
    let bodyYaw = 0; // Accumulated horizontal transfer reported by Pixel Probe.
    if (dialogue) {
      for (let i = 0; i < 2; i++) {
        if (Math.hypot(headAimDirection.x, headAimDirection.z) < 1e-8) break;
        const transfer = dialogueYawTransfer(Math.atan2(headAimDirection.x, headAimDirection.z), headAimMaxYaw); // Re-solve after the body moves the face.
        if (Math.abs(transfer) < 1e-6 || !transferPlayerDialogueYaw(transfer, undo)) break;
        bodyYaw += transfer;
        neck.updateWorldMatrix(true, false);
        neck.getWorldPosition(headAimOrigin);
        const liveOrigin = headAimFaces?.origin?.(); // Actual skinned face after the body turn.
        if (liveOrigin && Number.isFinite(liveOrigin.x) && Number.isFinite(liveOrigin.y) && Number.isFinite(liveOrigin.z)) headAimOrigin.copy(liveOrigin);
        headAimDirection.copy(target).sub(headAimOrigin);
        hierarchyWorldQuaternion(neck.parent, headAimParentQuaternion).invert();
        headAimDirection.applyQuaternion(headAimParentQuaternion);
      }
    }
    const pitch = -Math.atan2(headAimDirection.y, Math.hypot(headAimDirection.x, headAimDirection.z));
    const yaw = Math.atan2(headAimDirection.x, headAimDirection.z);
    // A locked body may leave more residual yaw, but must never stop exact gaze.
    neck.rotation.set(dialogue ? pitch : THREE.MathUtils.clamp(pitch, -headAimMaxPitch, headAimMaxPitch),
      dialogue ? yaw : THREE.MathUtils.clamp(yaw, -headAimMaxYaw, headAimMaxYaw), 0, 'YXZ');
    renderDebug.headAim = {
      source: headAimSource, target: { x: target.x, y: target.y, z: target.z },
      origin: { x: headAimOrigin.x, y: headAimOrigin.y, z: headAimOrigin.z },
      pitchDeg: THREE.MathUtils.radToDeg(neck.rotation.x),
      yawDeg: THREE.MathUtils.radToDeg(neck.rotation.y),
      bodyYawTransferDeg: THREE.MathUtils.radToDeg(bodyYaw),
    }; // Mobile Pixel Probe can verify both the selected water point and the counter-lean pitch.
  }

  // Diagnostics only. Runtime composition deliberately does not depend on
  // successfully identifying the current PNG child anymore: the player rig
  // root is the same transform that already carries the game's ordinary walk
  // bob/facing, so a render-only delta on that root necessarily reaches the
  // current body PNG, procedural legs, and any in-rig held visuals together.
  function discoverAvatarBodyRoots() {
    if (!playerMesh?.isObject3D) return [];
    const candidates = [];
    playerMesh.traverse?.(obj => {
      if (!obj?.isObject3D || obj === playerMesh || obj === playerLegRoot) return;
      if (playerLegRoot && isDescendantOf(obj, playerLegRoot)) return;
      if (isAvatarBodyRoot(obj) && hasRenderableDescendant(obj)) candidates.push(obj);
    });

    return candidates.filter(candidate => !candidates.some(other =>
      other !== candidate && isDescendantOf(candidate, other)));
  }

  function isHeldVisualRoot(child) {
    if (!child?.isObject3D || child === playerLegRoot || isAvatarBodyRoot(child)) return false;
    return child.type === 'Group'
      && child.userData?.isPngPlane === true // game.js tags the unnamed heldItemHolder via _markPngPlane; do not counter-tilt unrelated rig groups.
      && child.visible !== false
      && !String(child.name || '').trim()
      && hasRenderableDescendant(child);
  }

  // The whole player rig is now the primary owned root. Previously the composer
  // tried to rediscover and rotate individual PNG/leg children. That made the
  // procedural feet visibly react while a rebuilt or differently-named body PNG
  // could remain rigid. Applying the channel to playerMesh itself at the final
  // renderer boundary removes that fragile child-identification dependency.
  //
  // Providers are still needed for visuals that intentionally live OUTSIDE the
  // player rig (for example a shoulder-pet root parented directly to the scene).
  // Descendants of playerMesh are skipped because they already inherit its delta.
  function currentOwnedRootEntries() {
    const entries = [];
    const add = (root, kind = 'external', providerName = null) => {
      if (!root?.isObject3D || root.visible === false || entries.some(entry => entry.root === root)) return;
      if (root !== playerMesh && isDescendantOf(root, playerMesh)) return;
      if (entries.some(existing => isDescendantOf(root, existing.root))) return;
      for (let i = entries.length - 1; i >= 0; i--) {
        if (isDescendantOf(entries[i].root, root)) entries.splice(i, 1);
      }
      entries.push({ root, kind, providerName });
    };

    add(playerMesh, 'player', 'player');
    for (const [providerName, provider] of externalRootProviders) {
      let supplied = null;
      try { supplied = provider?.(); } catch (_) { supplied = null; }
      const list = Array.isArray(supplied) || supplied instanceof Set ? Array.from(supplied) : [supplied];
      for (const root of list) add(root, 'external', providerName);
    }
    return entries;
  }

  function currentOwnedRoots() {
    return currentOwnedRootEntries().map(entry => entry.root);
  }

  function channelQuaternion(channel) {
    if (channel?.quaternion?.isQuaternion) return channel.quaternion.clone();
    const rotation = channel?.rotation || {};
    return new THREE.Quaternion().setFromEuler(new THREE.Euler(
      finite(rotation.pitch ?? rotation.x),
      finite(rotation.yaw ?? rotation.y),
      finite(rotation.roll ?? rotation.z),
      channel?.order || 'YXZ'
    ));
  }

  function resolveDelta(targetKind = 'all', space = 'local', providerName = null) {
    const ordered = Array.from(channels.entries())
      .filter(([, channel]) => {
        if (!channel || channel.enabled === false || channel.space !== space) return false;
        if (targetKind === 'player' && channel.includePlayer === false) return false;
        if (targetKind === 'external' && channel.includeExternal === false) return false;
        if (targetKind === 'external' && providerName && channel.excludeExternalProviders?.includes(providerName)) return false; // Exclude individual attachments without dropping shoulder pets.
        return true;
      })
      .sort((a, b) => finite(a[1].priority) - finite(b[1].priority) || a[0].localeCompare(b[0]));

    const rotation = new THREE.Quaternion();
    const translation = new THREE.Vector3();
    const applied = [];
    let absoluteYaw = null;
    let freeSpinPitch = null; // An authored prone pitch spin bypasses billboard/gaze correction.

    for (const [name, channel] of ordered) {
      if (Number.isFinite(channel.absoluteYaw)) absoluteYaw = channel.absoluteYaw;
      if (Number.isFinite(channel.freeSpinPitch)) freeSpinPitch = channel.freeSpinPitch;
      const q = channelQuaternion(channel);
      const t = channel.translation || channel.position || null;
      if (channel.mode === 'override') rotation.copy(q);
      else rotation.multiply(q);

      if (t) {
        const next = new THREE.Vector3(finite(t.x), finite(t.y), finite(t.z));
        if (channel.translationMode === 'override') translation.copy(next);
        else translation.add(next);
      }
      applied.push(name);
    }
    return { rotation, translation, applied, absoluteYaw, freeSpinPitch };
  }

  let absoluteYawScratch = null; // Allocated on first use: { euler, axis, quaternion }.
  // Turns an `absoluteYaw` channel into a plain yaw delta for this render by
  // comparing it with the body's actual base yaw, then prepends it to the
  // channel rotation (yaw first, then any lean/roll about the new forward axis).
  function applyAbsoluteYaw(delta, baseWorldQuaternion) {
    if (!Number.isFinite(delta?.absoluteYaw)) return false;
    absoluteYawScratch ||= { euler: new THREE.Euler(0, 0, 0, 'YXZ'), axis: new THREE.Vector3(0, 1, 0), quaternion: new THREE.Quaternion() };
    absoluteYawScratch.euler.setFromQuaternion(baseWorldQuaternion, 'YXZ');
    const yawDelta = wrapSignedAngle(delta.absoluteYaw - absoluteYawScratch.euler.y);
    delta.rotation.premultiply(absoluteYawScratch.quaternion.setFromAxisAngle(absoluteYawScratch.axis, yawDelta));
    return true;
  }

  // Recorded ragdoll/impact leg poses are authored in avatar-local space: the
  // thigh/calf rotations already describe the final limb directions while the
  // hips drop with the body. The legs are children of playerMesh, so a channel
  // that also TILTS the body would rotate them a second time and leave the feet
  // pointing into the air. While any enabled player channel is flagged
  // `absoluteLegs`, the leg group keeps its pre-delta world orientation and
  // takes only the summed TRANSLATION of every channel (body lowering, terrain
  // elevation). Returns null when no such channel is active.
  function resolveAbsoluteLegsTranslation() {
    let active = false, lift = 0;
    for (const channel of channels.values()) {
      if (channel && channel.enabled !== false && channel.space === 'local' && channel.includePlayer !== false && channel.absoluteLegs) { active = true; lift += channel.absoluteLegsLiftY || 0; }
    }
    return active ? resolveDelta('player').translation.add(new THREE.Vector3(0, lift, 0)) : null;
  }

  function hasResolvedDelta(delta) {
    return !!delta && (
      Math.abs(delta.rotation.x) + Math.abs(delta.rotation.y) + Math.abs(delta.rotation.z) > 1e-8
      || delta.translation.lengthSq() > 1e-12
    );
  }

  const worldDeltaPosition = new THREE.Vector3(); // Placement scratch reused for each body root.
  const worldDeltaQuaternion = new THREE.Quaternion(); // Local result after the world delta and parent conversion.
  const worldDeltaParent = new THREE.Quaternion(); // Parent orientation for that conversion.
  const carryPosition = new THREE.Vector3(); // Native player pivot used to place its scene-sibling followers.
  const carryTranslation = new THREE.Vector3(); // Native-to-talon world displacement.
  const carryBaseQuaternion = new THREE.Quaternion(); // Native hub orientation used to derive the followers' rotation.
  const carryRotation = new THREE.Quaternion(); // Native-to-talon world rotation.

  function applyWorldDelta(root, pivotWorld, worldRotation, worldTranslation, undo, renderOwner) {
    if (!root?.isObject3D || root.visible === false) return;
    root.updateWorldMatrix?.(true, false);

    root.getWorldPosition(worldDeltaPosition).sub(pivotWorld).applyQuaternion(worldRotation)
      .add(pivotWorld).add(worldTranslation);
    hierarchyWorldQuaternion(root, worldDeltaQuaternion).premultiply(worldRotation);
    if (root.parent?.isObject3D) {
      root.parent.worldToLocal(worldDeltaPosition);
      worldDeltaQuaternion.premultiply(hierarchyWorldQuaternion(root.parent, worldDeltaParent).invert());
    }

    if (renderOwner) {
      window.ActorRigCompositor.applyRenderPose(root, renderOwner, worldDeltaPosition, worldDeltaQuaternion, undo);
      return;
    }
    const compositor = window.ActorRigCompositor;
    if (compositor) {
      if (!compositor.captureRenderTransforms([root], 'player-body-compose', undo, false, ['position','quaternion'], true)) return false;
    } else {
      const oldPosition = root.position.clone(); // Standalone legacy renderer only.
      const oldRotation = root.rotation.clone();
      undo.push(() => { root.position.copy(oldPosition); root.rotation.copy(oldRotation); });
    }
    root.position.copy(worldDeltaPosition);
    root.quaternion.copy(worldDeltaQuaternion);
  }

  function setChannel(name, contribution = {}) {
    if (!name) return false;
    const leaseMs = Number.isFinite(contribution.leaseMs) && contribution.leaseMs > 0
      ? Math.min(contribution.leaseMs, 5000) : 0; // Continuously refreshed animation channels expire if their owner disappears.
    const stored = {
      priority: finite(contribution.priority),
      leaseMs, // A missing animation tick cannot leave a temporary tilt permanently active.
      expiresAtMs: leaseMs ? performance.now() + leaseMs : null, // The render compositor discards expired leases before solving the frame.
      space: contribution.space === 'world' ? 'world' : 'local', // Movement lean is applied after portrait yaw and its camera clamp.
      mode: contribution.mode === 'override' ? 'override' : 'additive',
      translationMode: contribution.translationMode === 'override' ? 'override' : 'additive',
      enabled: contribution.enabled !== false,
      persistent: contribution.persistent === true,
      absoluteYaw: Number.isFinite(contribution.absoluteYaw) ? contribution.absoluteYaw : undefined, // Final world yaw (rotation.y convention) of the body; the composer derives the delta from the live base yaw each render.
      freeSpinPitch: Number.isFinite(contribution.freeSpinPitch) ? contribution.freeSpinPitch : undefined, // Additional local pitch for already-authored absolute leg poses.
      absoluteLegs: contribution.absoluteLegs === true, // Recorded/authored leg poses are avatar-local: the leg group ignores this channel's rotation and keeps only its translation (see resolveAbsoluteLegsTranslation).
      absoluteLegsLiftY: finite(contribution.absoluteLegsLiftY), // Raises the legs relative to the body so authored foot centres do not sink the soles into the floor.
      includePlayer: contribution.includePlayer !== false,
      includeExternal: contribution.includeExternal !== false,
      excludeExternalProviders: Array.isArray(contribution.excludeExternalProviders) ? contribution.excludeExternalProviders.filter(name => typeof name === 'string') : [], // Checked for each scene-sibling attachment during render.
      order: contribution.order || 'YXZ',
      rotation: contribution.rotation ? { ...contribution.rotation } : undefined,
      quaternion: contribution.quaternion?.isQuaternion ? contribution.quaternion.clone() : undefined,
      translation: contribution.translation ? { ...contribution.translation } : contribution.position ? { ...contribution.position } : undefined,
    };
    channels.set(String(name), stored);
    return true;
  }

  function clearChannel(name) {
    return channels.delete(String(name));
  }

  function clearAllChannels() {
    channels.clear();
  }

  // Map changes drop every frame-authored channel; its owner republishes. `persistent` marks set-once channels.
  function clearTransientChannels() {
    for (const [name, channel] of channels) if (!channel.persistent) channels.delete(name);
  }

  const leaseRecovery = { expired: 0, lastExpired: null }; // Visible in the existing mobile composer debug snapshot.
  function touchChannel(name) {
    const channel = channels.get(String(name));
    if (!channel) return false;
    const nowMs = performance.now(); // An expired owner must republish its actual current pose, not silently revive stale values.
    if (channel.expiresAtMs != null && nowMs >= channel.expiresAtMs) {
      channels.delete(String(name));
      leaseRecovery.expired++;
      leaseRecovery.lastExpired = String(name);
      return false;
    }
    if (channel.leaseMs) channel.expiresAtMs = nowMs + channel.leaseMs;
    return true; // An unchanged live stance renews ownership without rebuilding its stored pose.
  }

  function expireStaleChannels(nowMs = performance.now()) {
    let expired = 0; // Count recovered animation channels on this render; persistent channels are deliberately exempt.
    for (const [name, channel] of channels) {
      if (channel.expiresAtMs == null || nowMs < channel.expiresAtMs) continue;
      channels.delete(name);
      leaseRecovery.expired++;
      leaseRecovery.lastExpired = name;
      expired++;
    }
    return expired;
  }

  function registerExternalRootProvider(name, provider) {
    if (!name || typeof provider !== 'function') return () => {};
    externalRootProviders.set(String(name), provider);
    return () => externalRootProviders.delete(String(name));
  }

  let renderFacingState = {}; // Final-facing deadzone uses the composed body yaw, with stable logical heading as its fallback side hint.
  const renderFacingForward = new THREE.Vector3(); // Reused by final quaternion-to-yaw conversion.
  const renderFacingUp = new THREE.Vector3(0, 1, 0); // World yaw axis for body and owned held visuals.
  const renderFacingTranslation = new THREE.Vector3(); // Zero translation shared by the final yaw correction.
  const renderFacingPivot = new THREE.Vector3(); // Reused posterior pivot for final facing correction.
  const renderFacingRotation = new THREE.Quaternion(); // Reused collision-free billboard yaw delta.
  // The camera's portrait-facing adjustment is a visual rotation of the entire character, including its legs.
  // Counter-rotating only the leg root made knees face backward relative to the torso at sharp turns.
  function applyRenderedFacingDeadzone(camera, undo, renderDebug) {
    if(window.CharacterActionLocks?.isLocked?.('player','facing'))return; // Paired inward-facing choreography must not be counter-rotated by the ordinary billboard clamp.
    const api = window.PerpRotation; // Shared hysteresis/clamp authority; unavailable in isolated editor fixtures.
    if (!api?.perpClamp || !camera?.position || playerMesh?.visible === false) return;
    const perps = api.cameraRelativePerpsAtWorldPosition(playerMesh.position, camera.position);
    if (!perps) return;
    renderFacingForward.set(0, 0, 1).applyQuaternion(hierarchyWorldQuaternion(playerMesh));
    const composedYaw = Math.atan2(renderFacingForward.x, renderFacingForward.z); // Used only to diagnose the composed stance/body orientation.
    // The actual composed yaw MUST be clamped: adding the default -40° Light
    // Weapon stance after a 40° deadzone clamp can leave the PNG exactly
    // edge-on. The logical gameplay facing is only a directional fallback for
    // choosing a stable edge when the stance passes through the deadzone.
    // Mirror the GAMEPLAY deadzone's real direction hints. game.js authors
    // player.perpState using movement/headtrack priority before this render;
    // feeding a second private clamp invented movement state can select the
    // opposite edge on a fast turn. Never mutate the gameplay's own state:
    // secondary depth renders must not change next frame's facing decisions.
    const gameplayFacing = !renderDebug.authoredAbsoluteYaw
      ? window.Combat?.deps?.player?.perpState : null; // The live player's prior simulation-frame deadzone authority.
    renderFacingState.movementYaw = Number.isFinite(gameplayFacing?.movementYaw)
      ? gameplayFacing.movementYaw : null;
    renderFacingState.headtrackYaw = Number.isFinite(gameplayFacing?.headtrackYaw)
      ? gameplayFacing.headtrackYaw : null;
    renderFacingState.headtrackAtMs = renderFacingState.headtrackYaw !== null
      ? gameplayFacing.headtrackAtMs : null;
    renderFacingState.lastMovementYaw = Number.isFinite(gameplayFacing?.lastMovementYaw)
      ? gameplayFacing.lastMovementYaw
      : Number.isFinite(renderDebug.baseFacingYaw) && !renderDebug.authoredAbsoluteYaw
        ? renderDebug.baseFacingYaw : null; // Standalone editors retain a stable non-velocity fallback.
    const rawYaw = composedYaw;
    const solved = api.perpClamp(renderFacingState, rawYaw, perps);
    const correction = wrapSignedAngle(solved.effectiveTarget - composedYaw);
    renderDebug.bodyDeadzone = {
      rawYaw, baseYaw: renderDebug.baseFacingYaw, composedYaw,
      renderedYaw: solved.effectiveTarget, correction,
      logicalHeadingFallback: renderFacingState.lastMovementYaw,
      gameplayFacingHints: !!gameplayFacing,
      correctiveSource: renderFacingState.pixelProbeDebug?.correctiveSource || 'nearest-edge',
      latestChange: 'Final composed yaw stays out of the camera deadzone; actual gameplay movement hints select the side.',
    };
    if (Math.abs(correction) < 1e-8) return;
    renderFacingRotation.setFromAxisAngle(renderFacingUp, correction);
    const pivot = playerMesh.localToWorld(renderFacingPivot.set(0, playerPosteriorY, 0)); // Same posterior pivot used by all composer-owned attachments.
    for (const entry of currentOwnedRootEntries()) applyWorldDelta(entry.root, pivot, renderFacingRotation, renderFacingTranslation, undo);
    renderDebug.bodyDeadzone.legFacing = 'follows-body'; // The real IK legs share the final portrait facing rather than acquiring its inverse.
    const neck = currentPlayerNeckJoint(); // Counter the body correction so physical neck limits operate on the original logical gaze.
    if (neck && !neck.userData?.maskboundHeadtakerNeckControlled && !window.CharacterActionLocks?.isLocked?.('player','head')) {
      const compositor = window.ActorRigCompositor;
      if (compositor) {
        if (!compositor.captureRenderTransforms([neck], 'player-neck-render', undo, false, ['quaternion'], true)) return;
      } else {
        const yaw = neck.rotation.y; undo.push(() => { neck.rotation.y = yaw; });
      }
      neck.rotation.y -= correction;
    }
  }

  const freeSpinLegsQuaternion = new THREE.Quaternion(); // Reused for the added pitch of the absolute leg pose.
  const freeSpinLegsBasisInverse = new THREE.Quaternion(); // Reused to convert actor-local pitch to world space.
  function absoluteLegsPitchSpin(pitch, baseWorldQuaternion) {
    const half = pitch * .5; // Half-angle for the local X-axis quaternion.
    return freeSpinLegsQuaternion.set(Math.sin(half), 0, 0, Math.cos(half))
      .premultiply(baseWorldQuaternion).multiply(freeSpinLegsBasisInverse.copy(baseWorldQuaternion).invert());
  }
  const absoluteLegsParentQuaternion = new THREE.Quaternion(); // Reused by restoreAbsoluteLegs.
  function restoreAbsoluteLegs(base, undo, renderDebug) {
    if (!playerLegRoot?.parent) return;
    const compositor = window.ActorRigCompositor;
    if (compositor) {
      if (!compositor.captureRenderTransforms([playerLegRoot], 'player-body-compose', undo, false, ['position','quaternion'], true)) return;
    } else {
      const oldPosition = playerLegRoot.position.clone();
      const oldQuaternion = playerLegRoot.quaternion.clone();
      undo.push(() => { playerLegRoot.position.copy(oldPosition); playerLegRoot.quaternion.copy(oldQuaternion); });
    }
    playerLegRoot.parent.updateWorldMatrix?.(true, false);
    const worldPosition = base.position.clone().add(base.translation);
    playerLegRoot.position.copy(playerLegRoot.parent.worldToLocal(worldPosition));
    hierarchyWorldQuaternion(playerLegRoot.parent, absoluteLegsParentQuaternion).invert();
    playerLegRoot.quaternion.copy(absoluteLegsParentQuaternion.multiply(base.quaternion));
    renderDebug.absoluteLegs = true;
  }

  const worldChannelPivot = new THREE.Vector3(); // Reused posterior pivot for movement-space contributions at each render.
  function applyWorldChannels(undo, renderDebug) {
    if (!playerMesh) return;
    const bodyDelta = resolveDelta('player', 'world'); // World-aligned movement tilt must survive stance yaw and the final portrait clamp.
    const externalDelta = resolveDelta('external', 'world'); // Early check for any world-space external contributions.
    if (!hasResolvedDelta(bodyDelta) && !hasResolvedDelta(externalDelta)) return;
    const pivot = playerMesh.localToWorld(worldChannelPivot.set(0, playerPosteriorY, 0)); // Uses the final pose's posterior before leaning the whole character.
    const appliedChannels = new Set(); // Records only channels actually rendered on the player or a registered attachment.
    for (const entry of currentOwnedRootEntries()) {
      const delta = entry.kind === 'player' ? bodyDelta : resolveDelta('external', 'world', entry.providerName); // Tools may opt out of movement lean while shoulder pets keep it.
      if (!hasResolvedDelta(delta)) continue;
      applyWorldDelta(entry.root, pivot, delta.rotation, delta.translation, undo);
      for (const name of delta.applied) appliedChannels.add(name);
    }
    // Bag items (including the Kurraya) are children of playerMesh, unlike scene-sibling
    // toolHolder. They inherit the player's lean even when no external provider selected
    // that channel. Counter only the inherited channels excluded for 'heldItem', retaining
    // any world effects explicitly shared with scene-level attachments.
    const heldDelta = resolveDelta('external', 'world', 'heldItem'); // The desired world transform for held inventory items, excluding run-lean.
    const heldCorrectionRotation = heldDelta.rotation.clone().multiply(bodyDelta.rotation.clone().invert()); // Converts the already-inherited body delta to the held-item-specific delta.
    const heldCorrectionTranslation = heldDelta.translation.clone()
      .sub(bodyDelta.translation.clone().applyQuaternion(heldCorrectionRotation)); // Reverses the inherited translation while preserving allowed world-channel offsets.
    let compensatedHeldItems = 0; // Exposed in mobile diagnostics to confirm the in-rig correction ran.
    if (hasResolvedDelta({ rotation: heldCorrectionRotation, translation: heldCorrectionTranslation })) {
      for (const heldRoot of playerMesh.children.filter(isHeldVisualRoot)) {
        applyWorldDelta(heldRoot, pivot, heldCorrectionRotation, heldCorrectionTranslation, undo);
        compensatedHeldItems++;
      }
    }
    renderDebug.heldItemLeanCompensated = compensatedHeldItems;
    renderDebug.appliedOrder.push(...appliedChannels);
    renderDebug.composedWorldEulerDeg = quaternionEulerDegrees(hierarchyWorldQuaternion(playerMesh));
  }

  function registerPlayerRig(parent, handle) {
    playerMesh = parent?.isObject3D ? parent : null;
    playerLegRoot = handle?.group?.isObject3D ? handle.group : null;
    playerLegHandle = playerLegRoot ? handle : null;
    playerPosteriorY = finite(handle?.standingPosteriorY);
    playerNeckJointCache = null;
    renderFacingState = {};
  }

  function unregisterPlayerRig(parent, handle) {
    if (playerMesh !== parent) return;
    if (handle?.group && playerLegRoot !== handle.group) return;
    playerMesh = null;
    playerLegRoot = null;
    playerLegHandle = null;
    playerPosteriorY = 0;
    playerNeckJointCache = null;
    setHeadAimTarget(null);
    clearAllChannels();
    window.ActorRigCompositor?.clearAll?.(parent); // A disposed avatar root cannot retain an old generation's local deformation.
  }

  // Observe the existing rig constructor rather than requiring game.js to know
  // about the composer. The render-time transform targets the already-resolved
  // rig root, so appearance/equipment rebuilds do not require retargeting.
  const previousAttach = legApi.attach.bind(legApi);
  legApi.attach = function composerAwareLegAttach(THREEArg, parent, options = {}) {
    const handle = previousAttach(THREEArg, parent, options);
    // A label is not sufficient to identify an NPC/cinematic rig as the live player.
    // Keep the legacy name fallback for independent tools that omit the explicit role.
    if (!handle || options.isLivePlayer === false || (options.isLivePlayer !== true && String(options.name || '').toLowerCase() !== 'player')) return handle;
    registerPlayerRig(parent, handle);
    const originalDispose = typeof handle.dispose === 'function' ? handle.dispose.bind(handle) : null;
    handle.dispose = function composerAwareLegDispose() {
      unregisterPlayerRig(parent, handle);
      return originalDispose?.();
    };
    return handle;
  };
  legApi.__playerBodyTransformComposerWrapped = true;

  // ── Render-time composition ───────────────────────────────────────────
  // The player's render-only contributions (channel deltas, camera deadzone,
  // head aim, neck limit, post-head attachment hooks, pants re-skin) are
  // applied by composePlayerBodyForRender() and rolled back by
  // restorePlayerBodyAfterRender(). With js/render-hooks.js loaded (the game
  // and every page that loads it) they run as a 'frame' hook: applied once
  // before the first pass of a world frame that draws the player and undone
  // once after the last pass, so the main, PNG-depth, shell and held-object
  // replay passes all draw the same composed body. Without RenderHooks the
  // historical per-render prototype wrapper (makeLegacyComposerRender) is used.
  function playerBodyRenderApplies(scene) {
    // WebGLRenderer is shared by the main world and standalone preview
    // scenes. An unrelated scene's camera must never advance the player's
    // private deadzone history, run post-head hooks, or consume the next
    // live-world transform dump. The real world scene still uses the full
    // composition path, including secondary renders of that same scene.
    if (playerMesh?.isObject3D && scene?.isScene && !isDescendantOf(playerMesh, scene)) {
      unrelatedSceneSkips++;
      return false;
    }
    return true;
  }

  function composeCarryPlacement(scene, undo) {
    const visuals = window.TzatzulLiveVisuals; // Owns authored talon placement; this composer owns the player and its followers.
    const activeOwner = window.ActorRigCompositor?.renderPoseOwner?.(playerMesh); // Nested draws share an already composed placement.
    if (activeOwner) return activeOwner;
    const placement = visuals?.getPlayerCarryPlacement(playerMesh, scene);
    if (!placement) return null;
    const followers = currentOwnedRootEntries(); // Resolve providers before changing the player's world frame.
    playerMesh.getWorldPosition(carryPosition);
    hierarchyWorldQuaternion(playerMesh, carryBaseQuaternion);
    if (!visuals.applyPlayerCarryPlacement(playerMesh, placement, undo)) return null;
    const owner = window.ActorRigCompositor.renderPoseOwner(playerMesh); // Share the same transaction with scene-sibling attachments.
    hierarchyWorldQuaternion(playerMesh, carryRotation).multiply(carryBaseQuaternion.invert());
    playerMesh.getWorldPosition(carryTranslation).sub(carryPosition);
    for (const { root } of followers) {
      if (root !== playerMesh) applyWorldDelta(root, carryPosition, carryRotation, carryTranslation, undo, owner);
    }
    return owner;
  }

  // A failure part-way rolls back the composed body before propagating the error.
  function composePlayerBodyForRender(camera, scene) {
    const undo = [];
    const pantsDuringRender = playerLegHandle?.pants || null; // Reskins the player's actual garment after render-only joint transforms and again after rollback.
    const renderDebug = {
      sequence: ++renderSequence,
      timestampMs: performance.now(),
      appliedOrder: [],
      portraitFaceCulling: 'material-frontside',
      forcedPortraitDoubleSide: false,
      baseWorldEulerDeg: null,
      composedWorldEulerDeg: null,
      neckYaw: null,
      baseFacingYaw: null, // Gameplay root yaw sampled before any render-only attack/idle-stance contributions.
      authoredAbsoluteYaw: false, // Crawl/bed author a complete heading and still need the final composed-yaw clamp.
    }; // Persisted below before temporary transforms are restored.
    renderDebug.expiredPoseChannels = expireStaleChannels(renderDebug.timestampMs); // Recover abandoned additive/override poses before any render pass applies them.
    renderDebug.expiredRigLayers = window.ActorRigCompositor?.expireStale?.(renderDebug.timestampMs) ?? 0; // Also recover NPC/animal quaternion and per-node axis leases on the same render clock.
    const state = { undo, pantsDuringRender, renderDebug }; // Everything restorePlayerBodyAfterRender needs.
    let absoluteLegsBase = null; // Set when a channel flagged absoluteLegs owns the leg group's world pose this frame.
    try {
    const carryOwner = playerMesh ? composeCarryPlacement(scene, undo) : null; // The talon placement replaces normal whole-body presentation for this draw.
    if (carryOwner) renderDebug.appliedOrder.push(carryOwner);
    if (playerMesh?.isObject3D && !carryOwner) {
      renderFacingForward.set(0, 0, 1).applyQuaternion(hierarchyWorldQuaternion(playerMesh));
      renderDebug.baseFacingYaw = Math.atan2(renderFacingForward.x, renderFacingForward.z); // Never allow the temporary weapon yaw to choose a different deadzone edge.
    }
    const poseLocked=window.CharacterActionLocks?.isLocked?.('player','pose'); // Explicit paired poses already solve limbs against their final roots; ordinary additive sway must not move them afterward.
    syncPlayerWindblownChannel(!playerMesh || poseLocked || !!carryOwner, renderDebug);
    if (playerMesh && !poseLocked && !carryOwner) {
      const bodyDelta = resolveDelta('player');
      const externalDelta = resolveDelta('external');
      renderDebug.appliedOrder = [...new Set([...bodyDelta.applied, ...externalDelta.applied])];
      if (hasResolvedDelta(bodyDelta) || hasResolvedDelta(externalDelta)) {
        playerMesh.updateWorldMatrix?.(true, false);
        const baseWorldQuaternion = hierarchyWorldQuaternion(playerMesh);
        renderDebug.baseWorldEulerDeg = quaternionEulerDegrees(baseWorldQuaternion);
        renderDebug.freeBodySpin = Number.isFinite(bodyDelta.freeSpinPitch); // Explicit animation pitch is not a locomotion-facing request.
        if (renderDebug.freeBodySpin) renderDebug.freeSpinPitchDeg = bodyDelta.freeSpinPitch * 180 / Math.PI; // Existing mobile debug shows the continuous pitch phase.
        renderDebug.authoredAbsoluteYaw = Number.isFinite(bodyDelta.absoluteYaw); // A complete authored crawl/bed yaw intentionally replaces the gameplay heading.
        applyAbsoluteYaw(bodyDelta, baseWorldQuaternion);
        const pivotWorld = playerMesh.localToWorld(new THREE.Vector3(0, playerPosteriorY, 0));
        const legsTranslation = playerLegRoot ? resolveAbsoluteLegsTranslation() : null;
        if (legsTranslation) {
          playerLegRoot.updateWorldMatrix?.(true, false);
          absoluteLegsBase = {
            position: playerLegRoot.getWorldPosition(new THREE.Vector3()),
            quaternion: hierarchyWorldQuaternion(playerLegRoot),
            translation: legsTranslation.applyQuaternion(baseWorldQuaternion),
          };
          if (Number.isFinite(bodyDelta.freeSpinPitch)) {
            // The recorded tail already includes its pitch/roll; only the added spin rotates the legs around the same posterior.
            const spin = absoluteLegsPitchSpin(bodyDelta.freeSpinPitch, baseWorldQuaternion);
            absoluteLegsBase.position.sub(pivotWorld).applyQuaternion(spin).add(pivotWorld);
            absoluteLegsBase.quaternion.premultiply(spin);
          }
        }
        for (const entry of currentOwnedRootEntries()) {
          const delta = entry.kind === 'player' ? bodyDelta : externalDelta;
          if (!hasResolvedDelta(delta)) continue;
          const worldRotation = baseWorldQuaternion.clone()
            .multiply(delta.rotation)
            .multiply(baseWorldQuaternion.clone().invert());
          const worldTranslation = delta.translation.clone().applyQuaternion(baseWorldQuaternion);
          applyWorldDelta(entry.root, pivotWorld, worldRotation, worldTranslation, undo);
        }
        renderDebug.composedWorldEulerDeg = quaternionEulerDegrees(hierarchyWorldQuaternion(playerMesh));
      }
    }

    // The conversation target can also have a render-only lean. Apply it
    // before the live face providers and the subsequent NPC gaze correction.
    composeOtherWindblownTilts(scene, undo, renderDebug);
    if (playerMesh && !carryOwner) { if (!renderDebug.freeBodySpin) applyRenderedFacingDeadzone(camera, undo, renderDebug); if(!poseLocked)applyWorldChannels(undo, renderDebug); if (absoluteLegsBase) restoreAbsoluteLegs(absoluteLegsBase, undo, renderDebug); if (!renderDebug.freeBodySpin) { applyPlayerHeadAim(undo, renderDebug); applyPlayerNeckYawLimit(renderDebug, camera, undo); } for (const hook of postHeadAimHooks) { try { hook(undo, renderDebug, camera); } catch (_) { /* An attachment hook must never break rendering. */ } } } // Clamp after channels land, using the same live camera as this render; head attachments then follow the drawn head.
    lastRenderDebug = renderDebug;
    if (pantsDuringRender?.update) {
      try { pantsDuringRender.update(true); renderDebug.pantsPoseResynced = true; }
      catch (error) { renderDebug.pantsPoseError = String(error?.message || error); } // Garment failure must never block rendering the actor.
    }

    return state;
    } catch (error) {
      renderDebug.renderError = String(error?.message || error); // Mobile diagnostics retain the failed compose phase.
      lastRenderDebug = renderDebug;
      restorePlayerBodyAfterRender(state);
      throw error;
    }
  }

  function restorePlayerBodyAfterRender(state) {
    if (!state) return;
    const { undo, pantsDuringRender } = state;
    const renderDebug = state.renderDebug;
    // Pre-render failure must restore all temporary transforms. If one
    // rollback itself fails, continue restoring the others rather than
    // letting a single stale attachment leave the feet turned all session.
    let rollbackIndex = undo.length - 1; // Reverse-order undo index; the normal path has no per-item try/catch cost.
    try {
      for (; rollbackIndex >= 0; rollbackIndex--) undo[rollbackIndex]();
    } catch (error) {
      renderDebug.rollbackErrors = [String(error?.message || error)]; // Inspect from the existing mobile composer snapshot.
      for (rollbackIndex--; rollbackIndex >= 0; rollbackIndex--) {
        try { undo[rollbackIndex](); }
        catch (nextError) { renderDebug.rollbackErrors.push(String(nextError?.message || nextError)); }
      }
      lastRenderDebug = renderDebug;
    }
    if (pantsDuringRender?.update) {
      try { pantsDuringRender.update(true); } // Restore the exact uncomposed IK garment for the next simulation/depth pass.
      catch (error) { renderDebug.pantsPoseRestoreError = String(error?.message || error); lastRenderDebug = renderDebug; }
    }
  }

  // Fires the one-shot captureNextRenderTransforms() callback after the real
  // draw (so anything that re-syncs itself off playerMesh/toolHolder inside
  // that render, e.g. the procedural hand sockets' onBeforeRender sentinel,
  // has already used THIS frame's composed transform) but before the delta is
  // undone — the one point where playerMesh, toolHolder, and the hand sockets
  // are all simultaneously in the exact state actually shown on screen.
  function capturePlayerBodyAfterRender() {
    if (!pendingCapture) return;
    const callback = pendingCapture;
    pendingCapture = null;
    try { callback(); } catch (_) { /* diagnostic-only; must never break rendering */ }
  }

  // Fallback for pages without js/render-hooks.js: compose, draw and undo
  // around every render() call of a scene containing the player.
  function makeLegacyComposerRender(originalRender) {
    return function composedPlayerBodyRender(scene, camera) {
      if (!playerBodyRenderApplies(scene)) return originalRender.call(this, scene, camera);
      const state = composePlayerBodyForRender(camera, scene);
      try {
        const result = originalRender.call(this, scene, camera);
        capturePlayerBodyAfterRender();
        return result;
      } catch (error) {
        state.renderDebug.renderError = String(error?.message || error); // Mobile diagnostics retain the failed draw phase.
        lastRenderDebug = state.renderDebug;
        throw error;
      } finally {
        restorePlayerBodyAfterRender(state);
      }
    };
  }
  // ── end of render-time composition ──

  if (window.RenderHooks?.register) {
    window.RenderHooks.register({
      id: 'player-body-composer',
      owner: 'player-body-transform-composer.js',
      order: window.RenderHooks.ORDER.PLAYER_BODY_COMPOSER,
      scope: 'frame',
      appliesTo: ctx => playerBodyRenderApplies(ctx.scene) && (!ctx.frame || ctx.scene === ctx.frame.scene),
      before: ctx => composePlayerBodyForRender(ctx.camera, ctx.scene),
      afterRender: () => capturePlayerBodyAfterRender(),
      after: (_ctx, state) => restorePlayerBodyAfterRender(state),
    });
  } else if (THREE.WebGLRenderer && !THREE.WebGLRenderer.prototype.__playerBodyTransformComposerRenderHook) {
    const proto = THREE.WebGLRenderer.prototype;
    const originalRender = proto.render;
    proto.render = makeLegacyComposerRender(originalRender);
    // held-object-render-order.js's unwrapRendererRender walks __hobunji*Original
    // markers looking for the undecorated render; keep this one so its chain
    // walk behaves exactly as before on pages that still use this wrapper.
    proto.render.__hobunjiPlayerBodyComposerOriginal = originalRender;
    proto.__playerBodyTransformComposerRenderHook = true;
  }

  // One-shot: fires `callback` synchronously mid-render on the next real
  // frame, at the single point where every composer-owned root (playerMesh,
  // toolHolder, shoulder-pet roots, ...) reflects its true as-rendered
  // transform rather than the resting state a caller would see between
  // frames. Intended for diagnostics (e.g. a transform dump) that need a
  // self-consistent snapshot instead of comparing some objects mid-tilt
  // against others already restored. Returns false if a capture is already
  // pending (last-writer-wins would silently drop the earlier caller).
  function captureNextRenderTransforms(callback) {
    if (typeof callback !== 'function' || pendingCapture) return false;
    pendingCapture = callback;
    return true;
  }

  // The extra yaw (radians) the active channels will add to playerMesh at the
  // next render, without waiting for one. Channels like weapon-idle-stance-
  // body-yaw only ever reach playerMesh through this composer's render-time
  // world delta (see the module comment above) — anything that needs to
  // reason about the body's yaw ahead of render (e.g. game.js's
  // updatePlayerHeadAim, which counter-rotates the neck so the head keeps
  // its own world yaw locked to the aim direction) must add this in, or it
  // ends up countering only playerMesh.rotation.y's pre-delta resting yaw
  // and the head renders off-target by whatever yaw a channel contributes.
  function resolvedYawDeltaRad() {
    expireStaleChannels(); // Head aim must not incorporate an expired body-yaw contribution before rendering.
    const delta = resolveDelta('player');
    if (playerMesh && Number.isFinite(delta.absoluteYaw)) applyAbsoluteYaw(delta, hierarchyWorldQuaternion(playerMesh)); // Same base-yaw comparison the render hook makes.
    return new THREE.Euler().setFromQuaternion(delta.rotation, 'YXZ').y;
  }

  window.PlayerBodyTransformComposer = {
    setChannel,
    touchChannel,
    setHeadAimTarget,
    dialogueLocalDirection,
    transferNpcDialogueYaw,
    addPostHeadAimHook,
    clearChannel,
    clearAllChannels,
    clearTransientChannels,
    registerExternalRootProvider,
    captureNextRenderTransforms,
    resolvedYawDeltaRad,
    getHeadMaxYawDeg: () => PLAYER_HEAD_MAX_YAW_DEG, // Shared physical yaw cap lets NPC greeting neck turns match the player's head limit without duplicating the number.
    getPlayerMesh: () => playerMesh,
    getPlayerLegHandle: () => playerLegHandle,
    getPosteriorY: () => playerPosteriorY, // Exact live player-local posterior pivot shared by holding/camera/composed body transforms.
    getVisualRoots: () => currentOwnedRoots().slice(),
    hasVisibleHeldItem: () => !!playerMesh && Array.from(playerMesh.children || []).some(isHeldVisualRoot),
    getDebug() {
      const delta = resolveDelta('player');
      const neckJoint = currentPlayerNeckJoint(); // Used below so the mobile/debug report can show the currently clamped local neck yaw without console access.
      return {
        playerAttached: !!playerMesh,
        unrelatedSceneSkips, // Existing mobile compositor debug can identify secondary render contamination avoided.
        posteriorY: playerPosteriorY,
        headMaxYawDeg: PLAYER_HEAD_MAX_YAW_DEG,
        currentNeckYawDeg: neckJoint ? THREE.MathUtils.radToDeg(neckJoint.rotation.y) : null,
        renderRoot: playerMesh?.name || playerMesh?.type || null,
        avatarBodyRoots: discoverAvatarBodyRoots().map(root => root.name || root.type),
        visualRoots: currentOwnedRoots().map(root => root.name || root.type),
        externalProviders: Array.from(externalRootProviders.keys()),
        portraitFaceCulling: 'material-frontside',
        forcedPortraitDoubleSide: false,
        leaseRecovery: { ...leaseRecovery }, // Helps mobile debugging distinguish an expired stale pose from a missing animation writer.
        channels: Array.from(channels.entries()).map(([name, channel]) => ({
          name,
          priority: channel.priority,
          leaseMs: channel.leaseMs,
          expiresInMs: channel.expiresAtMs == null ? null : Math.max(0, Math.round(channel.expiresAtMs - performance.now())),
          space: channel.space,
          mode: channel.mode,
          enabled: channel.enabled !== false,
          includePlayer: channel.includePlayer !== false,
          includeExternal: channel.includeExternal !== false,
          excludeExternalProviders: channel.excludeExternalProviders.slice(), // Shown by existing mobile composer diagnostics.
          rotation: channel.rotation || null,
          translation: channel.translation || null,
        })),
        appliedOrder: delta.applied,
        lastRender: lastRenderDebug ? {
          ...lastRenderDebug,
          appliedOrder: lastRenderDebug.appliedOrder.slice(),
          baseWorldEulerDeg: lastRenderDebug.baseWorldEulerDeg ? { ...lastRenderDebug.baseWorldEulerDeg } : null,
          composedWorldEulerDeg: lastRenderDebug.composedWorldEulerDeg ? { ...lastRenderDebug.composedWorldEulerDeg } : null,
          neckYaw: lastRenderDebug.neckYaw ? { ...lastRenderDebug.neckYaw } : null,
        } : null,
      };
    },
  };
})();
