// Dual-wield presentation shared by gameplay, the Attack Animation Editor and every
// humanoid that holds a dual-wield weapon. The player has one state; each enemy that
// holds a dual-wield weapon gets its own (keyed by its avatar root, driven by that
// actor's own grip state and animated holder), so a Dagger-wielding bandit shows the
// same two copies, offhand idle stance and main-hand lag the player does.
//
// The authored/original weapon plane remains the transform authority but becomes
// material-hidden while dual wield is active. Two transform-following roots live
// beneath it. Those ROOTS reproduce the source weapon transform (the main root may
// replay it with the authored short lag); only their visible weapon children carry
// the local +/-Z sandwich offsets. Hands resolve sockets from those visible child
// weapon matrices, never from the hidden source or a root-only approximation.
// During idle, the offhand root may additionally take the explicitly authored
// opposite-hand stance while preserving the shared body yaw.
(function (global) {
  'use strict';

  const grips = global.HobunjiHandToolGrips;
  if (!grips || global.HobunjiDualWieldWeaponVisuals) return;

  const DUPLICATE_Z_GAP = 0.15; // Total plane-normal distance between visible copies, halved from 0.30; shared by attack, idle and hand sockets.
  const HALF_Z_SEPARATION = DUPLICATE_Z_GAP * 0.5; // Each copy sits on one side of the hidden sprite plane.
  const MAIN_HAND_LAG_MS = 45; // Small visual follow lag behind the offhand/original weapon transform.
  const HISTORY_WINDOW_MS = 240; // Keeps enough parent poses to resolve the short lag through low-FPS frames.
  const ACTIVE_EPSILON = 0.0001;
  const PLAYER_KEY = 'player'; // The local player's state; every other actor is keyed by its avatar root.
  const states = new Map(); // key -> per-actor duplicate state.
  let editorOffhandAuthoring = false; // Attack Editor only: the holder IS the offhand weapon while its idle stance is being dragged.
  // Lean sync (Settings → Render optimizations → "Lean dual-wield weapon sync"; setLeanSyncEnabled(false) is the A/B).
  // Every sync used to recompute the copies' matrices three times: the holder pass that bakes the source stance
  // descended into both copy roots (with their previous pose), the roots were then re-posed and updated again, and
  // each hand's socket updated its copy once more. With many armed NPCs in town that was ~5 ms a frame. Lean: the
  // holder pass skips the copy roots (nothing reads them before they are re-posed), a hand reads its copy straight
  // from the root update, and both hands of one rig solve share one sync (procedural-hand-frame-driver.js passes
  // the same solve object for both; the weapon pose cannot change within that synchronous solve).
  let leanSync = true;
  let holderPassSkipsCopies = false; // True only inside the holder's own matrix pass.
  const stats = { syncs: 0, solveReuses: 0 };

  function clamp01(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
  }

  let attackEditorPage = null; // The page path cannot change without a reload; this ran several times per hand rig per frame.
  function inAttackEditor() {
    return attackEditorPage ??= /\/tools\/attack-animation-editor\//.test(global.location?.pathname || '');
  }

  function currentContext() {
    if (inAttackEditor()) {
      const context = global.HobunjiAttackEditorToolContext;
      const visual = context?.toolPlaneMesh || null;
      const plane = visual?.userData?.toolPlane || null;
      return { visual, plane, holder: context?.toolHolder || null, bodyRoot: context?.bodyRoot || null, freeOffhandAnchor: context?.freeOffhandAnchor || null, source: 'attack-editor' };
    }
    const deps = global.ProceduralHandAttachments?.gameDeps || null;
    const snapshot = global.WeaponToolStances?.getRuntimeState?.() || global.WeaponToolStances?.debugSnapshot?.() || null;
    const activeSlot = snapshot?.activeSlot || deps?.getActiveTool?.() || null;
    const holder = deps?.toolHolder || null; // Runtime hand dependencies expose the live holder but do not require an equipment mesh map.
    const visual = (activeSlot && (deps?.toolMeshMap?.get?.(activeSlot) || deps?.toolMeshMap?.[activeSlot]))
      // HeldObjectRenderOrder temporarily hides the plane during the base draw.
      // Hand sentinels run inside that draw; attachment, not plane visibility,
      // identifies the equipped visual or syncNow would tear down its duplicates.
      || holder?.children?.find(child => child.visible !== false && child.userData?.toolPlane?.isObject3D)
      || null;
    const plane = visual?.userData?.toolPlane || null;
    return { visual, plane, holder, bodyRoot: global.PlayerBodyTransformComposer?.getPlayerMesh?.() || deps?.playerMesh || null, source: 'runtime' };
  }

  function currentDualState() {
    const direct = grips.currentDualWieldAnimationState?.();
    if (direct) {
      return {
        influence: clamp01(direct.influence),
        idleBlend: clamp01(direct.idleBlend ?? direct.dualWieldIdleBlend),
        offhandIdle: clamp01(direct.offhandIdle),
        offhandPose: direct.offhandPose || null,
        source: direct.source || 'animation',
      };
    }
    const fallback = grips.currentSecondaryGripAnimationState?.() || null;
    return {
      influence: clamp01(fallback?.dualWieldInfluence),
      idleBlend: clamp01(fallback?.dualWieldIdleBlend),
      offhandIdle: clamp01(fallback?.offhandIdleBlend),
      offhandPose: fallback?.offhandIdlePose || null,
      source: fallback?.source || 'animation',
    };
  }

  // ── Per-actor contexts ─────────────────────────────────────────────
  // A humanoid that is not the local player publishes its animated holder and its own grip state on
  // its avatar root (see combat-bandit.js updateBanditToolMesh); that root is its key.
  function keyFor(record) {
    const root = record?.avatarRoot;
    return root?.userData?.proceduralHandToolHolder ? root : PLAYER_KEY;
  }

  function actorContext(record) {
    const root = record?.avatarRoot;
    const holder = root?.userData?.proceduralHandToolHolder || null;
    const visual = holder?.children?.find(child => child.visible !== false && child.userData?.toolPlane?.isObject3D) || holder?.children?.[0] || null;
    const plane = visual?.userData?.toolPlane || null;
    return { visual, plane, holder, bodyRoot: root || null, source: 'actor' };
  }

  // The actor's own animation grip (hand-tool-grips animationGripAt, evaluated against ITS weapon and swing).
  function actorDualState(record) {
    const grip = record?.avatarRoot?.userData?.proceduralHandAnimationGrip || null;
    return { influence: clamp01(grip?.dualWieldInfluence), idleBlend: clamp01(grip?.dualWieldIdleBlend), offhandIdle: clamp01(grip?.offhandIdleBlend), offhandPose: grip?.offhandIdlePose || null, source: grip?.source || 'animation' }; // Invisible idle offhand: the actor's own animation grip says when (the carried pose comes from its swing sampler).
  }

  function materialList(material) {
    return Array.isArray(material) ? material : (material ? [material] : []);
  }

  function cloneOwnedMaterial(material) {
    const clone = material?.clone?.() || material;
    if (clone && material?.map?.clone) {
      clone.map = material.map.clone(); // Editor tool disposal recursively disposes child maps, so each duplicate owns its texture wrapper.
      clone.map.needsUpdate = true;
    }
    if (clone) clone.visible = true;
    return clone;
  }

  function disposeOwnedMaterial(material) {
    for (const entry of materialList(material)) {
      try { entry?.map?.dispose?.(); } catch (_) {}
      try { entry?.dispose?.(); } catch (_) {}
    }
  }

  function makeDuplicateMesh(plane, side) {
    const sourceGeometry=global.HeldGroundPose?.originalGeometryFor?.(plane.geometry)||plane.geometry; // Never share the temporary compressed buffer with invisible or later-visible copies.
    let duplicate = null;
    try {
      const material = Array.isArray(plane.material)
        ? plane.material.map(cloneOwnedMaterial)
        : cloneOwnedMaterial(plane.material);
      duplicate = new plane.constructor(sourceGeometry, material);
    } catch (_) {
      duplicate = plane.clone?.(false) || null;
      if (duplicate) {
        duplicate.geometry=sourceGeometry;
        duplicate.material = Array.isArray(plane.material)
          ? plane.material.map(cloneOwnedMaterial)
          : cloneOwnedMaterial(plane.material);
      }
    }
    if (!duplicate) return null;
    duplicate.name = `dual_wield_${side}_weapon`;
    duplicate.position.set?.(0, 0, side === 'main' ? -HALF_Z_SEPARATION : HALF_Z_SEPARATION); // Only the child weapon gets the bread-slice separation; roots stay transform followers.
    duplicate.quaternion.identity?.();
    duplicate.scale.set?.(1, 1, 1); // Both attack copies keep the blade facing forward; the authored offhand idle pose owns its rotation.
    duplicate.renderOrder = plane.renderOrder;
    duplicate.frustumCulled = plane.frustumCulled;
    duplicate.castShadow = plane.castShadow;
    duplicate.receiveShadow = plane.receiveShadow;
    if (duplicate.layers && plane.layers) duplicate.layers.mask = plane.layers.mask;
    duplicate.userData = { hobunjiDualWieldDuplicate: true, hobunjiHeldObjectPlane: true, side }; // The copy inherits the source's held-overlay layer; registering it as a held plane gives it the same front-portrait mask and replay as the original, instead of an unmasked second draw over the holder's front art (visible haft loops).
    return duplicate;
  }

  function makeRoot(plane, side) {
    const RootCtor = plane.parent?.constructor || plane.constructor;
    const root = new RootCtor();
    root.name = `dual_wield_${side}_root`;
    root.userData = { hobunjiDualWieldRoot: true, side };
    root.position.set?.(0, 0, 0);
    root.quaternion.identity?.();
    root.scale.set?.(1, 1, 1);
    const baseUpdate = RootCtor.prototype?.updateMatrixWorld;
    if (typeof baseUpdate === 'function') {
      root.updateMatrixWorld = function dualWieldRootUpdateMatrixWorld(force) {
        if (holderPassSkipsCopies) return; // Re-posed and fully updated right after the holder pass (lean sync).
        return baseUpdate.call(this, force);
      };
    }
    return root;
  }

  function restoreOriginalMaterial(current) {
    if (!current?.plane) return;
    for (const record of current.originalMaterials || []) {
      if (record.material) record.material.visible = record.visible;
    }
  }

  function hideOriginalMaterial(current) {
    for (const record of current?.originalMaterials || []) if (record.material) record.material.visible = false;
  }

  function teardown(key = PLAYER_KEY) {
    const old = states.get(key);
    if (!old) return;
    global.HobunjiWeaponSpriteAssemblies?.syncDualWield?.(old.visual, old.mainMesh, old.offMesh, false); // Release both independent suspension rigs before their parent meshes are disposed.
    restoreOriginalMaterial(old);
    global.HeldGroundPose?.releaseDualCopy?.(old.mainMesh);global.HeldGroundPose?.releaseDualCopy?.(old.offMesh);
    old.mainRoot?.parent?.remove?.(old.mainRoot);
    old.offRoot?.parent?.remove?.(old.offRoot);
    disposeOwnedMaterial(old.mainMesh?.material);
    disposeOwnedMaterial(old.offMesh?.material);
    for (const record of old.assemblyCopies?.values?.() || []) {
      for (const copy of [record.main, record.off]) {
        copy?.parent?.remove?.(copy);
        disposeOwnedMaterial(copy?.material);
      }
      if (record.sourceMaterial) record.sourceMaterial.visible = record.originalVisible;
    }
    states.delete(key);
  }

  function hierarchyWorldQuaternion(node, target) {
    const chain = [];
    for (let cursor = node; cursor?.isObject3D; cursor = cursor.parent) chain.push(cursor);
    target.identity();
    for (let index = chain.length - 1; index >= 0; index -= 1) target.multiply(chain[index].quaternion);
    return target.normalize();
  }

  // Mirrors a proper rotation frame across the child weapon's local X axis.
  // A reflection itself cannot live in a quaternion, so conjugating the frame
  // by Mirror-X produces the equivalent proper rotation: X/pitch stays the
  // same while Y/yaw and Z/roll reverse. This is the orientation counterpart
  // to the offhand grip itself; the weapon sprite keeps its forward facing.
  function mirrorQuaternionAcrossLocalX(source, target) {
    return target.set(source.x, -source.y, -source.z, source.w).normalize();
  }

  function bakedWorldQuaternion(node, target, current) {
    if (current?.worldPositionScratch && node.matrixWorld?.decompose) {
      node.matrixWorld.decompose(current.worldPositionScratch, target, current.worldScaleScratch);
      return target.normalize();
    }
    return hierarchyWorldQuaternion(node, target);
  }

  // Per-state scratch for the every-frame idle/lag solve (syncNow runs from the
  // scheduler and again from each hand's transformSocketForHand). Built lazily
  // from the plane's own constructors so editor and runtime THREE copies match.
  function frameScratch(current) {
    if (current.frameScratch) return current.frameScratch;
    const Matrix4 = current.plane.matrixWorld.constructor;
    const Vector3 = current.plane.position.constructor;
    const Quaternion = current.plane.quaternion.constructor;
    const v = () => new Vector3(), q = () => new Quaternion(), m = () => new Matrix4();
    current.frameScratch = {
      axisX: new Vector3(1, 0, 0), axisY: new Vector3(0, 1, 0), axisZ: new Vector3(0, 0, 1), unitScale: new Vector3(1, 1, 1),
      posePitch: q(), poseRoll: q(), mainQ: q(), offQ: q(),
      holderWorld: m(), holderPosition: v(), holderQuaternion: q(), ignoredScale: v(),
      baseQuaternion: q(), mainPoseOffset: v(), basePosition: v(),
      bodyPosition: v(), bodyQuaternion: q(), poseFrameYawQuaternion: q(), bodyRight: v(), mirroredBasePosition: v(), offPoseOffset: v(),
      targetHolderQuaternion: q(), targetHolderWorld: m(), inverseHolderWorld: m(), planeRelative: m(), inversePlaneWorld: m(),
      idleResult: { position: v(), quaternion: q() },
      offTargetPosition: v(), offTargetQuaternion: q(),
      mirrorWristLocal: q(), mirrorWristInverse: q(), mirrorWristRightBasis: q(), mirrorWristLeftBasis: q(), // Reused calibrated frame reflection scratch.
      reflection: m(), mirrorLocal: m(), mirrorX: m().makeScale(-1,1,1), // Reused by the reflected weapon and socket.
      currentPose: { position: v(), quaternion: q() },
    };
    return current.frameScratch;
  }

  // target is omitted only for history samples, which must own their objects.
  function currentPlanePose(current, target = null) {
    const pose = target || { position: new current.plane.position.constructor(), quaternion: new current.plane.quaternion.constructor() };
    pose.position.setFromMatrixPosition(current.plane.matrixWorld);
    bakedWorldQuaternion(current.plane, pose.quaternion, current);
    return pose;
  }

  function recordParentHistory(current, now) {
    const frameId = global.RuntimeFrameScheduler?.frameId?.();
    if (frameId != null) {
      if (current.lastHistoryFrame === frameId) return;
      current.lastHistoryFrame = frameId;
    } else if (now - current.lastHistoryAt < 3) {
      return;
    }
    current.lastHistoryAt = now;
    const pose = currentPlanePose(current);
    current.history.push({ at: now, position: pose.position, quaternion: pose.quaternion });
    const cutoff = now - HISTORY_WINDOW_MS;
    while (current.history.length > 2 && current.history[0].at < cutoff) current.history.shift();
    while (current.history.length > 20) current.history.shift();
  }

  function delayedParentPose(current, now) {
    const target = now - MAIN_HAND_LAG_MS;
    let sample = current.history[0] || null;
    for (const candidate of current.history) {
      if (candidate.at > target) break;
      sample = candidate;
    }
    return sample || currentPlanePose(current);
  }

  // The pose the main holder is carrying right now (percent-free channel degrees), reported each frame by whoever samples the swing. Lets the
  // invisible offhand peel the CURRENT pose off the holder instead of assuming the idle stance, so it stays put on the body through a swing.
  const carriedPoses = new Map(); // key -> { pose, at }
  const CARRIED_POSE_FRESH_MS = 120;
  function setCarriedPose(pose, record = null) {
    const key = keyFor(record);
    if (!pose) { carriedPoses.delete(key); return; }
    const entry = carriedPoses.get(key) || { pose: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0 }, at: 0 };
    for (const channel of ['x', 'y', 'z', 'pitch', 'yaw', 'roll']) entry.pose[channel] = Number(pose[channel]) || 0;
    entry.at = global.performance?.now?.() ?? Date.now();
    carriedPoses.set(key, entry);
  }
  // Allocation-free variant for per-frame callers holding a SharedAttackPose sample (radians for the three rotations).
  function setCarriedSample(sample, record = null) {
    const key = keyFor(record);
    const entry = carriedPoses.get(key) || { pose: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0 }, at: 0 };
    const deg = 180 / Math.PI, pose = entry.pose;
    pose.x = sample.x; pose.y = sample.y; pose.z = sample.z;
    pose.pitch = sample.pitchRad * deg; pose.yaw = sample.yawRad * deg; pose.roll = sample.rollRad * deg;
    entry.at = global.performance?.now?.() ?? Date.now();
    carriedPoses.set(key, entry);
  }
  function freshCarriedPose(key) {
    const entry = carriedPoses.get(key);
    return entry && (global.performance?.now?.() ?? Date.now()) - entry.at < CARRIED_POSE_FRESH_MS ? entry.pose : null;
  }

  function idleStancePoses(current = null) {
    const stances = inAttackEditor()
      ? global.AttackIdleStanceEditor?.getConfig?.()?.stances
      : global.WeaponToolStances?.poses;
    let main = stances?.dualWieldMain || stances?.lightWeapon || null;
    // The runtime stance hook owns the actual idle pose. Prefer its last bake
    // over a recently finished attack or the generic dual-wield neutral.
    const bakedIdle = current?.invisible && current.source === 'runtime'
      ? global.WeaponToolStances?.lastBakedIdlePose?.() : null;
    const carried = current?.invisible ? (current.carriedPoseOverride || bakedIdle || freshCarriedPose(current.key)) : null;
    if (carried) main = carried;
    let offhand = current?.invisible ? (current.offhandPoseOverride || global.SharedAttackPose?.IDLE_OFFHAND_POSE || stances?.dualWieldOffhand || null) : (stances?.dualWieldOffhand || null); // An invisible tool uses its own default pose; a real Dual Wield offhand weapon keeps its stance.
    if (!offhand && main) {
      offhand = {
        ...main,
        x: -(Number(main.x) || 0),
        yaw: -(Number(main.yaw) || 0),
        roll: -(Number(main.roll) || 0),
      };
    }
    return main && offhand ? { main, offhand } : null;
  }

  function poseQuaternion(scratch, pose, target) {
    scratch.posePitch.setFromAxisAngle(scratch.axisX, (Number(pose?.pitch) || 0) * Math.PI / 180);
    scratch.poseRoll.setFromAxisAngle(scratch.axisZ, (Number(pose?.roll) || 0) * Math.PI / 180);
    return target.setFromAxisAngle(scratch.axisY, (Number(pose?.yaw) || 0) * Math.PI / 180)
      .multiply(scratch.posePitch).multiply(scratch.poseRoll).normalize();
  }

  function idleOffhandLocalTransform(current) {
    const poses = idleStancePoses(current);
    return poses ? idleCounterpartTransform(current, poses.main, poses.offhand) : null;
  }

  // Places the hand opposite the one whose pose the holder currently carries. In play and
  // pair preview the holder carries MAIN and this yields the offhand. While authoring the
  // offhand stance the holder carries OFFHAND, so the roles swap and this yields main.
  function scaledPoseOffset(out, pose, axes, basis) {
    return out.set(
      (Number(pose.x) || 0) * (axes?.x ?? 1),
      (Number(pose.y) || 0) * (axes?.y ?? 1),
      (Number(pose.z) || 0) * (axes?.z ?? 1)
    ).applyQuaternion(basis);
  }

  function idleCounterpartTransform(current, sourcePose, derivedPose) {
    if (!sourcePose || !derivedPose || !current.holder?.matrixWorld || !current.plane?.matrixWorld || !current.bodyRoot) return null;
    const poses = { main: sourcePose, offhand: derivedPose };
    const s = frameScratch(current);
    const mainQ = poseQuaternion(s, poses.main, s.mainQ);
    const offQ = poseQuaternion(s, poses.offhand, s.offQ);

    // Reconstruct the hand-side anchor underneath the authored main pose. This is
    // the part Mirror Animation also mirrors by negating toolBase.x. Runtime's
    // holder is scene-level, so deriving the anchor from the baked holder pose is
    // more reliable than assuming a particular parent hierarchy.
    const bakedHolderWorld = !inAttackEditor() && current.source === 'runtime' ? global.WeaponToolStances?.lastHolderMatrixWorld?.() : null; // Only the player's holder goes through the stance owner's baked matrix; an actor's holder matrix is its own.
    const authored = current.invisible && current.freeOffhandAnchor ? null : global.HeldGroundPose?.authoredFrameFor?.(current.holder); // Reconstruct the opposite stance before floor rotation or grip lift.
    const holderWorld = s.holderWorld.copy(authored?.holderWorld || bakedHolderWorld || current.holder.matrixWorld);
    const holderPosition = s.holderPosition;
    const holderQuaternion = s.holderQuaternion;
    holderWorld.decompose(holderPosition, holderQuaternion, s.ignoredScale);
    const baseQuaternion = s.baseQuaternion.copy(mainQ).invert().premultiply(holderQuaternion).normalize(); // holder * inverse(main)
    const displacementAxes = global.HobunjiSpeciesPoseScale?.poseDisplacementAxesFor?.(current.holder.position); // Same derivative used to place this holder, including its measured arm reach.
    const mainPoseOffset = scaledPoseOffset(s.mainPoseOffset, poses.main, displacementAxes, baseQuaternion);
    const basePosition = s.basePosition.copy(holderPosition).sub(mainPoseOffset);
    // In the editor the actual hand anchor is available. Do not reconstruct it
    // from the main weapon when the free hand has no 2H or dual-wield grip.
    const independentAnchor = current.invisible && current.freeOffhandAnchor;
    if (independentAnchor) {
      independentAnchor.updateWorldMatrix(true, false);
      independentAnchor.getWorldPosition(basePosition);
      independentAnchor.getWorldQuaternion(baseQuaternion);
    }

    // Mirror that anchor across the character's left/right midline. Because the
    // body root itself owns the normal body yaw, reflecting in its current local X
    // frame is exactly "Mirror Animation" AFTER body yaw without negating bodyYaw.
    current.bodyRoot.updateWorldMatrix?.(true, false);
    const bodyPosition = current.bodyRoot.getWorldPosition?.(s.bodyPosition) || s.bodyPosition.setFromMatrixPosition(current.bodyRoot.matrixWorld);
    const bodyQuaternion = hierarchyWorldQuaternion(current.bodyRoot, s.bodyQuaternion);
    const poseFrameYaw = Number(current.bodyRoot.userData?.poseFrameYawOffsetRad) || 0; // Hostile roots are yawed away from the pose frame whose +X is the character's lateral axis.
    if (poseFrameYaw) bodyQuaternion.multiply(s.poseFrameYawQuaternion.setFromAxisAngle(s.axisY, poseFrameYaw));
    const bodyRight = s.bodyRight.set(1, 0, 0).applyQuaternion(bodyQuaternion).normalize();
    const sideDistance = basePosition.clone().sub(bodyPosition).dot(bodyRight);
    const mirroredBasePosition = s.mirroredBasePosition.copy(basePosition).addScaledVector(bodyRight, -2 * sideDistance);

    // The offhand pose itself is explicitly authored. Its DEFAULT is generated
    // with the same channel mirror as the editor button (X/Yaw/Roll negate;
    // Y/Z/Pitch stay; Body Yaw stays shared), but artists can change it afterward.
    const offPoseOffset = scaledPoseOffset(s.offPoseOffset, poses.offhand, displacementAxes, baseQuaternion);
    const targetHolderPosition = mirroredBasePosition.add(offPoseOffset);
    const targetHolderQuaternion = s.targetHolderQuaternion.copy(baseQuaternion).multiply(offQ).normalize();
    const targetHolderWorld = s.targetHolderWorld.compose(targetHolderPosition, targetHolderQuaternion, s.ignoredScale); // Keep the source holder scale when transferring a grip-offset child plane.

    // Move the duplicated offhand ROOT from the hidden source plane to the exact
    // authored opposite-hand holder transform. The +/-Z bread separation is NOT
    // in this matrix; it belongs only to offMesh.position.z.
    const holderDelta = targetHolderWorld.multiply(s.inverseHolderWorld.copy(holderWorld).invert());
    const planeRelative = s.planeRelative.copy(current.plane.matrixWorld).invert()
      .multiply(holderDelta)
      .multiply(authored?.planeWorld || current.plane.matrixWorld);
    const result = s.idleResult; // Scratch: syncNow consumes it immediately.
    planeRelative.decompose(result.position, result.quaternion, s.ignoredScale);
    result.quaternion.normalize();
    return result;
  }

  // The hidden source remains the motion authority. Independently project each
  // actual wrist onto its fixed shoulder's reach sphere only if it is outside.
  // Use hand-parent local units, so nonuniform character scaling is respected.
  function reachScratch(current) {
    if (current.reachScratch) return current.reachScratch;
    const V=current.plane.position.constructor,M=current.plane.matrixWorld.constructor;
    const side=()=>({ready:false,gripLocal:new V(),offsetWorld:new V(),weight:1,before:0,after:0,limit:0,floorConflict:false}); // Cached wrist in copy-local coordinates, not the palm grip.
    return current.reachScratch={right:side(),left:side(),shoulder:new V(),baseWorld:new V(),baseLocal:new V(),
      target:new V(),normal:new V(),tangent:new V(),shoulderWorld:new V(),offset:new V(),change:new V(),
      localChange:new V(),cachePoint:new V(),cachedWorld:new V(),predictedLocal:new V(),predictedWorld:new V(),idle:new V(),inverse:new M(),baseMatrix:new M()}; // Reused by both hands and pre-render.
  }

  function shiftCopyWorld(current, side, delta, s) {
    if(delta.lengthSq()<=1e-16)return;
    const root=side==='right'?current.mainRoot:current.offRoot;
    const e=s.inverse.copy(current.plane.matrixWorld).invert().elements;
    const {x,y,z}=delta;
    s.localChange.set(e[0]*x+e[4]*y+e[8]*z,e[1]*x+e[5]*y+e[9]*z,e[2]*x+e[6]*y+e[10]*z);
    root.position.add(s.localChange);
    if(root.matrixAutoUpdate===false){
      // Reflected matrices can include shear. Only modify translation; do
      // not re-decompose or change any orientation/scale coefficient.
      const m=root.matrix.elements;
      m[12]+=s.localChange.x;m[13]+=s.localChange.y;m[14]+=s.localChange.z;
      root.matrixWorldNeedsUpdate=true;
    }else root.updateMatrix();
    root.updateMatrixWorld(true);
  }

  function applyCopyReach(current,side,gripWorld,s,weight=1) {
    const entry=s[side],rig=current.record?.rig,parent=rig?.parent;
    const previous=entry.offsetWorld; // This copy may already be corrected by the pre-render cached solve.
    const base=s.baseWorld.copy(gripWorld).addScaledVector(previous,-weight); // A partly blended wrist follows only its weighted share of copy translation.
    const reach=Number(rig?.armLengthForSide?.(side));
    const shoulder=Number.isFinite(reach)&&reach>0?rig?.shoulderPositionLocal?.(side,s.shoulder):null;
    s.offset.set(0,0,0);
    entry.before=entry.after=entry.limit=0;entry.floorConflict=false;
    if(parent?.matrixWorld&&shoulder){
      parent.updateWorldMatrix?.(true,false);
      const local=s.baseLocal.copy(base).applyMatrix4(s.inverse.copy(parent.matrixWorld).invert());
      const target=s.target.copy(local).sub(shoulder);
      const lengthSq=target.lengthSq();
      entry.limit=reach;entry.before=entry.after=Math.sqrt(lengthSq);
      if(Number.isFinite(lengthSq)&&lengthSq>reach*reach+1e-12){
        target.multiplyScalar(reach/entry.before).add(shoulder);
        s.offset.copy(target).applyMatrix4(parent.matrixWorld).sub(base).multiplyScalar(1/weight);
        if(!current.invisible&&current.key===PLAYER_KEY&&s.offset.y<0){
          const weapon=side==='right'?current.mainMesh:current.offMesh;
          const baseline=s.baseMatrix.copy(weapon.matrixWorld);
          baseline.elements[12]-=previous.x;baseline.elements[13]-=previous.y;baseline.elements[14]-=previous.z;
          const allowed=global.HeldGroundPose?.limitReflectedOffsetY?.(current.plane,baseline,s.offset.y)??s.offset.y;
          if(allowed>s.offset.y+1e-8){
            // Existing floor clearance is a world-Y half-space. Intersect it
            // with the local reach sphere instead of undoing the reach clamp.
            const e=parent.matrixWorld.elements;
            const normal=s.normal.set(e[1],e[5],e[9]),n=normal.length();
            if(n>1e-10){
              normal.multiplyScalar(1/n);
              const h=(base.y+allowed*weight-s.shoulderWorld.copy(shoulder).applyMatrix4(parent.matrixWorld).y)/n;
              if(h<=reach){
                const height=Math.max(-reach,h),tangent=s.tangent.copy(local).sub(shoulder);
                tangent.addScaledVector(normal,-tangent.dot(normal));
                const max=Math.sqrt(Math.max(0,reach*reach-height*height)),len=tangent.length();
                if(len>max&&len>0)tangent.multiplyScalar(max/len);
                target.copy(shoulder).addScaledVector(normal,height).add(tangent);
              }else{
                // Impossible simultaneous constraints: shoulder attachment
                // wins; choose the highest reachable point and expose this.
                target.copy(shoulder).addScaledVector(normal,reach);entry.floorConflict=true;
              }
              s.offset.copy(target).applyMatrix4(parent.matrixWorld).sub(base).multiplyScalar(1/weight);
            }
          }
        }
        entry.after=target.distanceTo(shoulder);
      }
    }
    s.change.copy(s.offset).sub(previous);
    shiftCopyWorld(current,side,s.change,s);
    gripWorld.addScaledVector(s.change,weight); // The anatomical wrist follows the grip's blend weight.
    previous.copy(s.offset);
  }

  function applyCachedReach(current) {
    const s=current.reachScratch;
    if(!s)return;
    for(const side of ['right','left']){
      const entry=s[side];entry.offsetWorld.set(0,0,0); // Both roots have just been rebuilt from their uncorrected pose.
      if(!(current.mirrorOffhand||(current.invisible&&side==='left'))||!entry.ready){entry.ready=false;entry.before=entry.after=entry.limit=0;entry.floorConflict=false;continue;}
      // A partial grip also depends on the free-hand endpoint and cannot
      // be faithfully replayed as a rigid point on the weapon.
      if(entry.weight<.9999)continue;
      const weapon=side==='right'?current.mainMesh:current.offMesh;
      s.cachedWorld.copy(entry.gripLocal).applyMatrix4(weapon.matrixWorld);
      applyCopyReach(current,side,s.cachedWorld,s);
    }
  }

  // Predict the calibrated wrist from the same hand solver used for drawing.
  // The raw palm socket moves only with its weapon copy, never independently.
  function constrainSocketReach(record,side,socket,solve,calibration=null,influence=1) {
    const current=solve?.dualWieldState;
    if(!current||!(current.mirrorOffhand||(current.invisible&&side==='left'))||solve.dualWieldRecord!==record||
       !socket?.position||!record?.rig?.armLengthForSide||!record.rig.shoulderPositionLocal)return socket;
    const s=reachScratch(current),entry=s[side];
    if(!entry)return socket;
    const weapon=side==='right'?current.mainMesh:current.offMesh;
    const rig=record.rig,parent=rig.parent;
    const gripWeight=Number(influence);
    const weight=side==='left'&&rig.copyLeftIdlePosition?.(s.idle)&&Number.isFinite(gripWeight)
      ? Math.max(0,Math.min(1,gripWeight)):1;
    if(weight<=1e-4){entry.ready=false;entry.weight=weight;return socket;}
    entry.weight=weight;
    // Rotating around the palm can move the wrist after a translation. Only
    // retry a corrected pose, with a strict bound on extra work.
    for(let pass=0;pass<4;pass++){
      const shoulder=rig.shoulderPositionLocal(side,s.shoulder);
      if(!shoulder)break;
      const predicted=rig.predictWristLocal?.(side,socket.position,socket.quaternion,calibration,influence,s.predictedLocal,shoulder);
      const wristWorld=predicted?parent.localToWorld(s.predictedWorld.copy(predicted)):s.predictedWorld.copy(socket.position);
      const local=s.cachePoint.copy(wristWorld).applyMatrix4(s.inverse.copy(weapon.matrixWorld).invert());
      const reach=Number(rig.armLengthForSide(side));
      const distance=predicted?predicted.distanceTo(shoulder):s.predictedLocal.copy(wristWorld).applyMatrix4(s.inverse.copy(parent.matrixWorld).invert()).distanceTo(shoulder);
      if(pass===0&&entry.ready&&weight>=.9999&&entry.gripLocal.distanceToSquared(local)<1e-14&&distance<=reach+.0001){
        entry.after=distance;return socket;
      }
      entry.gripLocal.copy(local);entry.ready=true;
      if(pass===3){entry.after=distance;break;} // Report the measured endpoint after the last allowed correction.
      if(pass>0&&distance<=reach+.0001){entry.after=distance;break;}
      applyCopyReach(current,side,wristWorld,s,weight);
      socket.position.add(s.change); // Keep the palm and visible weapon locked together.
      if(s.change.lengthSq()<1e-10){entry.after=distance;break;}
    }
    return socket;
  }

  // Swing-twist decomposition about world Y: discard the horizontal-axis
  // walking lean without introducing Euler yaw drift from combined pitch/roll.
  function uprightMirrorYaw(quaternion) {
    return Math.abs(quaternion.w)+Math.abs(quaternion.y)>1e-8
      ? 2*Math.atan2(quaternion.y,quaternion.w) : 0;
  }

  function mirrorSolvedWeapon(current) {
    const s=frameScratch(current); // Reflect in the portrait's body frame, including its current facing.
    current.bodyRoot.updateWorldMatrix?.(true,false); // Read the current body, not last frame's lean.
    const body=current.bodyRoot.matrixWorld;
    body.decompose(s.bodyPosition,s.bodyQuaternion,s.ignoredScale);
    const upright=current.source==='runtime'&&current.idleBlend>=1-ACTIVE_EPSILON; // Neutral player hafts exclude movement lean, so their mirror must too.
    current.uprightMirror=upright;
    if(upright){
      const posterior=global.PlayerBodyTransformComposer?.getPosteriorY?.()||0; // Walking lean pivots around this point, not the feet/root origin.
      const e=body.elements;
      s.bodyPosition.addScaledVector(s.bodyRight.set(e[4],e[5],e[6]),posterior);
      s.bodyQuaternion.setFromAxisAngle(s.axisY,uprightMirrorYaw(s.bodyQuaternion));
    }
    // Keep the pre-branch portrait-space reflection; reach is translation, not a new yaw offset.
    s.targetHolderWorld.compose(s.bodyPosition,s.bodyQuaternion,s.unitScale);
    s.reflection.copy(s.targetHolderWorld).multiply(s.mirrorX).multiply(s.inverseHolderWorld.copy(s.targetHolderWorld).invert());
    const root=current.offRoot;
    current.offMesh.updateMatrix();
    root.matrix.copy(s.inversePlaneWorld.copy(current.plane.matrixWorld).invert())
      .multiply(s.reflection).multiply(current.mainMesh.matrixWorld)
      .multiply(s.mirrorLocal.copy(current.offMesh.matrix).invert());
    root.matrix.decompose(root.position,root.quaternion,root.scale);
    root.matrixAutoUpdate=false; // Preserve the exact reflection even under a scaled parent.
    root.matrixWorldNeedsUpdate=true;
    root.updateMatrixWorld(true);
  }

  // Reuse the ranged weapon's authored Neutral/Windup/Strike deltas, mirrored onto the
  // already solved offhand. Preserve its reflected matrix (including signed scale).
  function applyQuickThrowGesture(current, gesture) {
    if(!gesture||!current.mirrorOffhand)return false;
    const key=global.Combat?.deps?.currentWeaponKey?.();
    const poses=global.RangedWeapons?.config?.[key]?.chargePose;
    const neutral=poses?.neutral,from=poses?.[gesture.from],to=poses?.[gesture.to];
    if(!neutral||!from||!to)return false;
    const s=frameScratch(current),root=current.offRoot;
    const a=current.quickThrowScratch||(current.quickThrowScratch={
      neutralQ:new root.quaternion.constructor(),fromQ:new root.quaternion.constructor(),toQ:new root.quaternion.constructor(),deltaQ:new root.quaternion.constructor(),inverseBodyQ:new root.quaternion.constructor(),
      offset:new root.position.constructor(),pivot:new root.position.constructor(),one:new root.position.constructor(1,1,1),
      transform:new root.matrix.constructor(),translate:new root.matrix.constructor(),world:new root.matrix.constructor()
    }); // Allocated only when the local player first performs a gesture.
    const t=clamp01(gesture.t);
    const u=t*t*(3-2*t); // Ease the short offhand motion without affecting release timing.
    poseQuaternion(s,neutral,a.neutralQ);
    poseQuaternion(s,from,a.fromQ);
    poseQuaternion(s,to,a.toQ);
    a.deltaQ.copy(a.fromQ).slerp(a.toQ,u).multiply(a.neutralQ.invert()).normalize();
    mirrorQuaternionAcrossLocalX(a.deltaQ,a.deltaQ);
    a.deltaQ.premultiply(s.bodyQuaternion).multiply(a.inverseBodyQ.copy(s.bodyQuaternion).invert()).normalize();
    const delta=axis=>(Number(from[axis])||0)+((Number(to[axis])||0)-(Number(from[axis])||0))*u-(Number(neutral[axis])||0);
    a.offset.set(-delta('x'),delta('y'),delta('z')).applyQuaternion(s.bodyQuaternion);
    a.pivot.setFromMatrixPosition(root.matrixWorld);
    a.transform.compose(a.offset.add(a.pivot),a.deltaQ,a.one)
      .multiply(a.translate.makeTranslation(-a.pivot.x,-a.pivot.y,-a.pivot.z));
    a.world.copy(a.transform).multiply(root.matrixWorld);
    root.matrix.copy(s.inversePlaneWorld.copy(current.plane.matrixWorld).invert()).multiply(a.world);
    root.matrix.decompose(root.position,root.quaternion,root.scale);
    root.matrixAutoUpdate=false;root.matrixWorldNeedsUpdate=true;
    root.updateMatrixWorld(true);
    return true;
  }

  function setRootToward(root, targetPosition, targetQuaternion, influence) {
    root.position.copy(targetPosition).multiplyScalar(influence);
    root.quaternion.identity().slerp(targetQuaternion, influence);
    root.scale.set(1, 1, 1);
    root.updateMatrix?.();
  }

  function applyMainLag(current) {
    const root = current.mainRoot;
    if (!root) return;
    const { localPosition, desiredWorldPosition, basePosition, baseQuaternion, localQuaternion, inverseCurrentQuaternion } = current.lagScratch;

    if (states.get(current.key) !== current || !current.plane?.parent) return;
    const now = global.performance?.now?.() ?? Date.now();
    recordParentHistory(current, now);
    const currentPose = currentPlanePose(current, frameScratch(current).currentPose);
    const delayed = delayedParentPose(current, current.lastHistoryAt); // Both hands use the same sampled time, even when sync is called twice.
    const lagAmount = 1 - clamp01(current.idleBlend); // Idle stance is authored directly and should not trail itself.
    basePosition.copy(currentPose.position).lerp(delayed.position, lagAmount);
    baseQuaternion.copy(currentPose.quaternion).slerp(delayed.quaternion, lagAmount).normalize();
    desiredWorldPosition.copy(basePosition); // Root follows only the delayed source transform; the child mesh owns the local -Z sandwich offset.
    localPosition.copy(desiredWorldPosition).applyMatrix4(frameScratch(current).inversePlaneWorld.copy(current.plane.matrixWorld).invert());
    inverseCurrentQuaternion.copy(currentPose.quaternion).invert();
    localQuaternion.copy(inverseCurrentQuaternion).multiply(baseQuaternion).normalize();
    setRootToward(root, localPosition, localQuaternion, current.influence);
  }

  function buildState(context, key, record) {
    const plane = context.plane;
    if (!plane?.parent) return null;
    const mainRoot = makeRoot(plane, 'main');
    const offRoot = makeRoot(plane, 'off');
    const mainMesh = makeDuplicateMesh(plane, 'main');
    const offMesh = makeDuplicateMesh(plane, 'off');
    if (!mainMesh || !offMesh) {
      disposeOwnedMaterial(mainMesh?.material);
      disposeOwnedMaterial(offMesh?.material);
      return null;
    }
    mainRoot.add(mainMesh);
    offRoot.add(offMesh);
    plane.add(offRoot);
    plane.add(mainRoot);
    const next = {
      ...context,
      key,
      record,
      mainRoot,
      offRoot,
      mainMesh,
      offMesh,
      influence: 0,
      idleBlend: 0,
      history: [],
      lagScratch: {
        localPosition: new plane.position.constructor(), desiredWorldPosition: new plane.position.constructor(), basePosition: new plane.position.constructor(),
        baseQuaternion: new plane.quaternion.constructor(), localQuaternion: new plane.quaternion.constructor(), inverseCurrentQuaternion: new plane.quaternion.constructor(),
      },
      worldPositionScratch: new plane.position.constructor(),
      worldScaleScratch: new plane.scale.constructor(),
      lastHistoryAt: -Infinity,
      lastHistoryFrame: null,
      originalMaterials: materialList(plane.material).map(material => ({ material, visible: material.visible !== false })),
    };
    states.set(key, next);
    return next;
  }

  // Static multi-layer weapons may acquire their overlays asynchronously.
  // Each visible main/offhand weapon must duplicate the entire authored sprite
  // stack. The source layers are hidden while dual wield is active, exactly
  // like its original base material; the original ordinary weapon remains the
  // sole hand-grip/animation authority.
  function syncAssemblyLayers(current, active) {
    const source = current?.plane;
    if (!source?.children || !current.mainMesh || !current.offMesh) return;
    if (!current.assemblyCopies) current.assemblyCopies = new Map(); // Source PNG layer -> two owned visible sprite copies.
    for (const layer of source.children) {
      if (!layer?.isMesh || layer.userData?.hobunjiWeaponAssemblyPart !== true) continue;
      let record = current.assemblyCopies.get(layer);
      if (!record) {
        const build = (side, parent) => {
          const copy = layer.clone?.(false) || new layer.constructor(layer.geometry, layer.material);
          if (!copy) return null;
          copy.material = cloneOwnedMaterial(layer.material); // Different materials/maps from source so duplicate cleanup remains local.
          copy.position.copy(layer.position);
          copy.quaternion.copy(layer.quaternion);
          copy.scale.copy(layer.scale);
          copy.renderOrder = layer.renderOrder;
          if (copy.layers && layer.layers) copy.layers.mask = layer.layers.mask;
          copy.userData = { ...layer.userData, hobunjiDualWeaponSourceLayer: layer, hobunjiWeaponAssemblyPart: true, hobunjiHeldObjectPlane: true, side };
          parent.add(copy);
          return copy;
        };
        record = {
          main: build('main', current.mainMesh),
          off: build('off', current.offMesh),
          sourceMaterial: layer.material,
          originalVisible: layer.material?.visible !== false,
        };
        current.assemblyCopies.set(layer, record);
      }
      if (record.sourceMaterial) record.sourceMaterial.visible = active ? false : record.originalVisible;
      // Surface maps may be replaced when a metal tool gains mastery or changes plating.
      const sourceMap = layer.material?.map; // Same source image for each authored overlay; duplicate materials retain separate ownership.
      if (sourceMap) {
        const main = record.main, off = record.off;
        if (main?.material?.map && main.material.map.image !== sourceMap.image) {
          main.material.map.image = sourceMap.image; main.material.map.needsUpdate = true;
        }
        if (off?.material?.map && off.material.map.image !== sourceMap.image) {
          off.material.map.image = sourceMap.image; off.material.map.needsUpdate = true;
        }
      }
    }
  }

  function syncNow(record = null) {
    stats.syncs++;
    const key = keyFor(record);
    const context = key === PLAYER_KEY ? currentContext() : actorContext(record);
    if (!context.visual || !context.plane) {
      teardown(key);
      return null;
    }
    const existing = states.get(key);
    if (existing && (existing.visual !== context.visual || existing.plane !== context.plane)) teardown(key);
    const dual = key === PLAYER_KEY ? currentDualState() : actorDualState(record);
    const found = states.get(key);
    // Invisible offhand tool: a pose that is neither 2H nor Dual Wield can still hold an INVISIBLE copy of the weapon in the free hand, placed by the
    // same idle-offhand math (authored per pose, defaulting to the dual-wield offhand stance). The real weapon stays untouched and visible.
    const invisible = dual.influence <= ACTIVE_EPSILON && dual.offhandIdle > ACTIVE_EPSILON;
    if (!found && dual.influence <= ACTIVE_EPSILON && !invisible) return null;
    const current = found || buildState(context, key, record);
    if (!current) return null;
    if (current.bodyRoot !== context.bodyRoot) {
      current.bodyRoot = context.bodyRoot;
      current.record = null;
      current.reachScratch = null; // A rebuilt avatar must not inherit the previous rig's wrist targets.
      current.history.length = 0;
      current.lastHistoryAt = -Infinity;
      current.lastHistoryFrame = null;
    }
    if (record?.rig) {
      if (current.record?.rig !== record.rig) current.reachScratch = null;
      current.record = record; // Retain the live rig for the pre-render pass, including the local player/editor.
    }
    current.invisible = invisible;
    current.offhandPoseOverride = invisible ? dual.offhandPose : null;
    current.influence = invisible ? dual.offhandIdle : dual.influence;
    current.idleBlend = invisible ? 1 : dual.idleBlend;
    current.dualSource = invisible ? 'invisible-offhand' : dual.source;
    const active = dual.influence > ACTIVE_EPSILON;
    if (active) hideOriginalMaterial(current);
    else restoreOriginalMaterial(current);
    syncAssemblyLayers(current, active); // Includes newly loaded sprite overlays in both visible copies.
    current.mainRoot.visible = active;
    const thrownOffhand=key===PLAYER_KEY&&!inAttackEditor()&&global.BattleTactics?.quickThrowOffhandMissing?.()===true; // Keep hand sockets alive while the local offhand weapon is away.
    current.offRoot.visible = (active || invisible) && !thrownOffhand;
    if (current.offMesh) {
      current.offMesh.visible = !invisible; // The offhand tool exists for hand placement only; nothing is drawn.
      current.offMesh.position.z = invisible ? 0 : HALF_Z_SEPARATION; // No bread-slice separation for a tool that is never seen.
    }

    // Bake the source first. Runtime idle stances are temporarily applied by
    // the holder's updateMatrixWorld owner, so updateWorldMatrix would bypass them.
    if (inAttackEditor()) current.plane.updateWorldMatrix?.(true, false);
    else if (leanSync) {
      holderPassSkipsCopies = true;
      try { current.holder?.updateMatrixWorld?.(true); } finally { holderPassSkipsCopies = false; }
    } else current.holder?.updateMatrixWorld?.(true);
    const scratch = frameScratch(current);
    // Authoring the offhand stance: the gizmo/Neutral sliders move the offhand weapon directly (it stays
    // on the holder), and the main-hand copy is placed from its saved stance instead.
    const authoringOffhand = editorOffhandAuthoring && inAttackEditor() && current.idleBlend > ACTIVE_EPSILON;
    current.mirrorOffhand=active&&!authoringOffhand&&!!current.bodyRoot; // All visible pairs share the same rigid reflection.
    current.offRoot.matrixAutoUpdate=true;
    const idleTransform = !current.mirrorOffhand && current.idleBlend > ACTIVE_EPSILON && !authoringOffhand ? idleOffhandLocalTransform(current) : null;
    const idleAmount = clamp01(current.idleBlend);
    const targetPosition = idleTransform ? scratch.offTargetPosition.copy(idleTransform.position).multiplyScalar(idleAmount) : scratch.offTargetPosition.set(0, 0, 0);
    const targetQuaternion = idleTransform
      ? scratch.offTargetQuaternion.identity().slerp(idleTransform.quaternion, idleAmount)
      : scratch.offTargetQuaternion.identity();
    if (invisible && current.freeOffhandAnchor && idleTransform) {
      // Keep the complete relative matrix: dropping its scale/shear makes the
      // invisible hand socket move as the main holder changes size or orientation.
      // The hand driver already blends this independent target with its fallback.
      const root = current.offRoot;
      root.matrix.copy(scratch.planeRelative);
      root.matrix.decompose(root.position, root.quaternion, root.scale);
      root.matrixAutoUpdate = false;
      root.matrixWorldNeedsUpdate = true;
    } else setRootToward(current.offRoot, targetPosition, targetQuaternion, current.influence); // Real dual-wield and runtime legacy behavior unchanged.

    if (!active) {
      current.mainRoot.position.set(0, 0, 0);
      current.mainRoot.quaternion.identity();
      current.mainRoot.scale.set(1, 1, 1);
      current.history.length = 0;
      if(!invisible)current.reachScratch = null;
    }
    if (active && authoringOffhand) {
      const poses = idleStancePoses();
      const mainTransform = poses ? idleCounterpartTransform(current, poses.offhand, poses.main) : null;
      if (mainTransform) {
        scratch.offTargetPosition.copy(mainTransform.position).multiplyScalar(idleAmount);
        scratch.offTargetQuaternion.identity().slerp(mainTransform.quaternion, idleAmount);
        setRootToward(current.mainRoot, scratch.offTargetPosition, scratch.offTargetQuaternion, current.influence); // No lag: a stance is authored directly.
      }
    } else if (active && !invisible) applyMainLag(current);
    current.offRoot.updateMatrixWorld?.(true);
    current.mainRoot.updateMatrixWorld?.(true);
    if(key===PLAYER_KEY){
      const clearance=global.HeldGroundPose;
      if(!active){clearance?.releaseDualCopy?.(current.mainMesh);clearance?.releaseDualCopy?.(current.offMesh);}
      if(active||(invisible&&!current.freeOffhandAnchor))clearance?.constrainDualCopies?.(current); // Editor free-hand target does not inherit the main weapon's clearance fit.
    }
    if(current.mirrorOffhand)mirrorSolvedWeapon(current); // Reflect the uncorrected main, then translate both independently.
    applyCachedReach(current);
    current.quickThrowGesture=key===PLAYER_KEY&&!inAttackEditor()&&applyQuickThrowGesture(current,global.BattleTactics?.quickThrowGesture?.()); // Independent offhand pose from the reach-corrected copy; the main-hand matrix is unchanged.
    current.flailCopiesReady = !!global.HobunjiWeaponSpriteAssemblies?.syncDualWield?.(current.visual, current.mainMesh, current.offMesh, active); // Each hand has its own real flail physics and head, never a world-space clone of the original rope.
    return current;
  }

  // Reflect the finished *authored* main-hand anatomical frame, not the
  // reflected weapon's decomposed quaternion. The latter includes an arbitrary
  // negative-scale axis and a legacy half-turn that can reverse proximal +Y.
  // The model's left/right geometry is already mirrored across local X.
  function mirrorPairedWristOrientation(record, solve, mainQuaternion, out) {
    const current = solve?.dualWieldState;
    if (!current?.mirrorOffhand || current.invisible || current.quickThrowGesture || solve.dualWieldRecord !== record) return false; // The animated offhand owns its own wrist frame during a throw.
    const s = current.frameScratch; // Body basis was captured by mirrorSolvedWeapon for these exact weapon matrices.
    const rig = record.rig;
    if (!s || !rig?.copyGripWristBasis) return false;
    if (!rig.copyGripWristBasis('right', s.mirrorWristRightBasis)
      || !rig.copyGripWristBasis('left', s.mirrorWristLeftBasis, 'right')) return false;
    s.mirrorWristLocal.copy(s.bodyQuaternion).invert().multiply(mainQuaternion).multiply(s.mirrorWristRightBasis);
    mirrorQuaternionAcrossLocalX(s.mirrorWristLocal, s.mirrorWristLocal);
    out.copy(s.bodyQuaternion).multiply(s.mirrorWristLocal)
      .multiply(s.mirrorWristInverse.copy(s.mirrorWristLeftBasis).invert()).normalize();
    return true;
  }

  function transformSocketForHand(record, side, socketFrame, solve = null) {
    // solve: optional object shared by both hands of one synchronous rig solve (procedural-hand-frame-driver.js);
    // with lean sync the second hand reuses the first hand's sync instead of repeating it.
    let current;
    if (((leanSync || solve?.clearancePrepared) || solve?.dualWieldState?.reachScratch) && solve && solve.dualWieldSynced === true && solve.dualWieldRecord === record) {
      current = solve.dualWieldState;
      stats.solveReuses++;
    } else {
      current = syncNow(record);
      if (solve) { solve.dualWieldSynced = true; solve.dualWieldRecord = record; solve.dualWieldState = current; }
    }
    if (!current || current.influence <= ACTIVE_EPSILON || !socketFrame?.position || !socketFrame?.quaternion) return socketFrame;
    const weapon = side === 'right' ? current.mainMesh : current.offMesh;
    if (!weapon?.matrixWorld || !current.plane?.matrixWorld) return socketFrame;
    if (!leanSync) weapon.updateMatrixWorld?.(true); // Lean: syncNow's root update (this solve) already computed it.

    // Reconstruct the canonical grip IN THE ORIGINAL WEAPON PLANE'S LOCAL SPACE,
    // then resolve that exact local frame through the visible child weapon. The
    // previous world-delta shortcut got the point mostly right, but it treated a
    // reflected child matrix as if its orientation were an ordinary rotation.
    // That left the hand at the handle with axes that no longer matched it.
    const inversePlaneWorld = current.plane.matrixWorld.clone().invert();
    const planeLocalPosition = socketFrame.position.clone().applyMatrix4(inversePlaneWorld);
    const position = planeLocalPosition.clone().applyMatrix4(weapon.matrixWorld);
    if(side==='right'&&solve&&current.mirrorOffhand)solve.mirrorSourceGrip=planeLocalPosition;
    if(side==='left'&&current.mirrorOffhand&&solve?.mirrorSourceGrip)position.copy(solve.mirrorSourceGrip).applyMatrix4(weapon.matrixWorld);

    const Quaternion = weapon.quaternion.constructor;
    const planeWorldQ = bakedWorldQuaternion(current.plane, new Quaternion(), current);
    const weaponWorldQ = bakedWorldQuaternion(weapon, new Quaternion(), current);
    const planeLocalQ = planeWorldQ.clone().invert().multiply(socketFrame.quaternion.clone()).normalize();
    const mirroredChild = side === 'left'; // Flip the offhand grip independently of the weapon sprite's facing.
    const childLocalQ = mirroredChild
      ? mirrorQuaternionAcrossLocalX(planeLocalQ, new Quaternion())
      : planeLocalQ;
    if (mirroredChild && !current.invisible) {
      // Correct the half-turn on the visible offhand's local grip X axis. The grip point and weapon pose already match.
      childLocalQ.multiply(planeLocalQ.set(1, 0, 0, 0));
    }
    const quaternion = weaponWorldQ.multiply(childLocalQ).normalize();

    return {
      ...socketFrame,
      position,
      quaternion,
      dualWield: {
        side,
        influence: current.influence,
        idleBlend: current.idleBlend,
        zGap: DUPLICATE_Z_GAP,
        mainLagMs: MAIN_HAND_LAG_MS,
        mirroredGripFrame: mirroredChild,
      },
    };
  }

  function resetPoseHistory(record = null) {
    const current = states.get(keyFor(record));
    if (!current) return;
    current.history.length = 0;
    current.lastHistoryAt = -Infinity;
    current.lastHistoryFrame = null;
  }

  // Stateless invisible offhand for actors that place their own hands (watchman NPCs): maps `socketFrame` (a grip on the MAIN holder) onto an invisible
  // copy of the weapon held in the free hand, with no duplicate meshes or per-actor state. `ctx` supplies { plane, holder, bodyRoot, carriedPose?,
  // offhandPose? } and is reused as scratch storage between calls. Returns the same shape transformSocketForHand does, or `socketFrame` when it cannot resolve.
  function invisibleOffhandSocket(ctx, socketFrame) {
    if (!ctx?.plane?.matrixWorld || !ctx.holder?.matrixWorld || !ctx.bodyRoot || !socketFrame?.position || !socketFrame?.quaternion) return socketFrame;
    if (!ctx.worldPositionScratch) { ctx.worldPositionScratch = new ctx.plane.position.constructor(); ctx.worldScaleScratch = new ctx.plane.scale.constructor(); }
    ctx.invisible = true; ctx.source = 'actor'; ctx.key ||= ctx.bodyRoot;
    ctx.carriedPoseOverride = ctx.carriedPose || null;
    ctx.offhandPoseOverride = ctx.offhandPose || null;
    ctx.holder.updateMatrixWorld?.(true);
    const idle = idleOffhandLocalTransform(ctx);
    if (!idle) return socketFrame;
    const s = frameScratch(ctx);
    const Matrix4 = ctx.plane.matrixWorld.constructor;
    const weaponWorld = (ctx.weaponWorldScratch ||= new Matrix4()).compose(idle.position, idle.quaternion, s.unitScale).premultiply(ctx.plane.matrixWorld); // plane * offhand-root; the copy sits at its origin (no bread-slice offset)
    const inversePlaneWorld = (ctx.inversePlaneScratch ||= new Matrix4()).copy(ctx.plane.matrixWorld).invert();
    const planeLocalPosition = socketFrame.position.clone().applyMatrix4(inversePlaneWorld);
    const position = planeLocalPosition.clone().applyMatrix4(weaponWorld);
    const Quaternion = socketFrame.quaternion.constructor;
    const planeWorldQ = bakedWorldQuaternion(ctx.plane, new Quaternion(), ctx);
    const planeLocalQ = planeWorldQ.clone().invert().multiply(socketFrame.quaternion.clone()).normalize();
    const weaponWorldQ = planeWorldQ.clone().multiply(idle.quaternion);
    const quaternion = weaponWorldQ.multiply(mirrorQuaternionAcrossLocalX(planeLocalQ, new Quaternion())).normalize(); // The offhand grip is the mirror of the main grip.
    return { ...socketFrame, position, quaternion, dualWield: { side: 'left', invisible: true, mirroredGripFrame: true } };
  }

  function setEditorIdlePreview(active) {
    resetPoseHistory();
    const editorIdlePreviewActive = grips.setEditorIdlePreview?.(active) === true;
    syncNow();
    global.ProceduralHandFrameDriver?.syncNow?.();
    return editorIdlePreviewActive;
  }

  function setEditorOffhandAuthoring(active) {
    editorOffhandAuthoring = !!active;
    resetPoseHistory();
    syncNow();
    global.ProceduralHandFrameDriver?.syncNow?.();
    return editorOffhandAuthoring;
  }

  function debugSnapshot() {
    const state = states.get(PLAYER_KEY) || null; // The local player's duplicates; actors are counted separately below.
    return {
      actorStates: states.size - (state ? 1 : 0),
      active: !!state && state.influence > ACTIVE_EPSILON, // Also true for the invisible idle-offhand tool, whose clones are never drawn: use copiesVisible to ask "are the clones what the player sees?".
      copiesVisible: !!state && !state.invisible && state.influence > ACTIVE_EPSILON, // True dual wield only: the original plane is hidden and the two clones are the drawn weapon.
      influence: state?.influence || 0,
      idleBlend: state?.idleBlend || 0,
      source: state?.dualSource || state?.source || null,
      duplicateZGap: DUPLICATE_Z_GAP,
      halfZSeparation: HALF_Z_SEPARATION,
      mainHandLagMs: MAIN_HAND_LAG_MS,
      armReach: (state?.mirrorOffhand || state?.invisible) && state.reachScratch ? Object.fromEntries(['right','left'].map(side=>{
        const e=state.reachScratch[side];return [side,{limit:e.limit,before:e.before,after:e.after,offsetWorld:e.offsetWorld.toArray(),floorConflict:e.floorConflict,endpoint:'calibrated-glb-wrist-cap',weight:e.weight,residual:Math.max(0,e.after-e.limit)}];
      })) : null, // Mobile diagnostics for each fixed shoulder and translation-only reach solve.
      offhandDisplacementAxes: state?.holder ? global.HobunjiSpeciesPoseScale?.poseDisplacementAxesFor?.(state.holder.position) || null : null, // Pixel Probe: the original holder's exact linear anatomy mapping.
      historySamples: state?.history?.length || 0,
      originalPlaneName: state?.plane?.name || null,
      originalMaterialHidden: !!state && !state.invisible && state.influence > ACTIVE_EPSILON, // The invisible offhand tool leaves the real weapon untouched and visible.
      mainRootScale: state?.mainRoot?.scale?.toArray?.() || null,
      offRootScale: state?.offRoot?.scale?.toArray?.() || null,
      quickThrowGesture:state?.quickThrowGesture===true,offhandVisible:state?.offRoot?.visible===true, // Mobile presentation diagnostics.
      mainChildLocalPosition: state?.mainMesh?.position?.toArray?.() || null,
      offChildLocalPosition: state?.offMesh?.position?.toArray?.() || null,
      offChildMirroredX: Number(state?.offMesh?.scale?.x) < 0,
      uprightMirror: !!state?.mirrorOffhand&&!!state?.uprightMirror, // Mobile check: both neutral hafts use a world-upright reflection.
      reflectionFrameYawDeg: state?.mirrorOffhand&&state.frameScratch ? Math.round(uprightMirrorYaw(state.frameScratch.bodyQuaternion)*18000/Math.PI)/100 : null, // The yaw the offhand is reflected across: it must track the body, so a value that moves opposite the turn is a corrupted body root.
      bodyRootEulerDeg: state?.bodyRoot?.rotation ? [state.bodyRoot.rotation.x, state.bodyRoot.rotation.y, state.bodyRoot.rotation.z].map(r => Math.round(r*18000/Math.PI)/100) : null,
      bodyRootEulerFlipped: !!state?.bodyRoot?.rotation && (Math.abs(state.bodyRoot.rotation.x) > Math.PI/2 || Math.abs(state.bodyRoot.rotation.z) > Math.PI/2), // Gameplay writes only rotation.y, so a stale +/-180 X/Z turns every body yaw into 180 - yaw.
      flailCopiesReady: !!state?.flailCopiesReady, // Readable on mobile without console/devtools; false while the replica art is loading.
      mainRootParentIsHiddenOriginalPlane: !!state && state.mainRoot?.parent === state.plane,
      offRootParentIsHiddenOriginalPlane: !!state && state.offRoot?.parent === state.plane,
      editorIdlePreviewActive: currentDualState().source === 'editor-dual-wield-idle',
    };
  }

  // Pre-render: the player, then every actor that currently has duplicates. An actor whose holder left the scene
  // (despawned, or its animated holder was cleared) is torn down here, so no removal path needs its own hook.
  function syncAll() {
    syncNow();
    for (const [key, actor] of [...states]) {
      if (key === PLAYER_KEY) continue;
      if (!actor.holder?.parent || !actor.record?.avatarRoot?.parent) teardown(key);
      else syncNow(actor.record);
    }
  }

  global.HobunjiDualWieldWeaponVisuals = {
    syncNow,
    teardown,
    resetPoseHistory,
    transformSocketForHand,
    constrainSocketReach,
    mirrorPairedWristOrientation,
    setCarriedPose,
    setCarriedSample,
    invisibleOffhandSocket,
    defaultOffhandPose: () => { const pose = global.SharedAttackPose?.IDLE_OFFHAND_POSE || idleStancePoses()?.offhand || null; return pose ? { x: pose.x, y: pose.y, z: pose.z, pitch: pose.pitch, yaw: pose.yaw, roll: pose.roll } : null; }, // The invisible idle offhand's default pose (the shared IDLE_OFFHAND_POSE).
    setEditorIdlePreview,
    setEditorOffhandAuthoring,
    isOwnedChild(plane,child){const state=states.get(PLAYER_KEY);return state?.plane===plane&&(child===state.mainRoot||child===state.offRoot);},
    isNonDrawingChild(plane,child) {
      const state=states.get(PLAYER_KEY); // Clearance is currently restricted to the player and the editor.
      if(state?.plane!==plane||!(child===state.mainRoot||child===state.offRoot))return false;
      // This is an owned hand-positioning helper, not an arbitrary hidden mesh.
      // A real dual weapon can become visible again; never allow that case.
      return child.visible===false||child.children.every(node=>node.visible===false);
    },
    runtimeOffhandCopy: () => { const state=syncNow(); return !inAttackEditor()&&state?.offRoot?.visible&&!state.invisible&&state.influence>ACTIVE_EPSILON?state.offMesh:null; }, // Sample the live offhand at the one-shot release, not every projectile frame.
    editorMainCopy: () => { const state = states.get(PLAYER_KEY); return state && state.influence > ACTIVE_EPSILON ? state.mainMesh : null; }, // The visible main-hand weapon when Dual Wield is showing both copies.
    editorOffhandCopy: () => { const state = states.get(PLAYER_KEY); return state && editorOffhandAuthoring && state.influence > ACTIVE_EPSILON ? state.offMesh : null; }, // The visible offhand weapon the Attack Editor gizmo should pivot on.
    debugSnapshot,
    leanSyncEnabled: () => leanSync,
    setLeanSyncEnabled(value) { leanSync = value !== false; return leanSync; },
    syncStats: () => ({ leanSync, ...stats }),
    constants: Object.freeze({ DUPLICATE_Z_GAP, HALF_Z_SEPARATION, MAIN_HAND_LAG_MS }),
  };

  if (global.RuntimeFrameScheduler?.register) {
    global.RuntimeFrameScheduler.register('dual-wield-weapon-visuals', syncAll, {
      phase: 'pre-render',
      owner: 'HobunjiDualWieldWeaponVisuals',
      description: 'Maintains hidden-original dual weapon duplicates, plane-normal separation, authored idle offhand placement, and small main-hand attack lag.',
    });
    global.HobunjiWeaponSpriteAssemblies?.scheduleTickAfterPose?.(); // Move the ONE rope projector after our updated haft poses; the later hand driver repeats this once at load.
  }
  // Standalone editor contexts do not need a second RAF loop: the hand frame driver,
  // grip-mode toggles, idle preview controls, and transformSocketForHand() call syncNow().
})(window);
