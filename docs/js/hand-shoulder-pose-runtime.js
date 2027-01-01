// Shared per-pose hand/elbow data.
//
// The hand's proximal local +Y axis targets the pose-authored elbow. Poses still
// choose how much of that correction may come from the hand's two meaningful local
// hinges: grip axis (local +X) and directed palm-normal axis (local -Z). Legacy pitch/roll
// hinge fields remain import-compatible.
(function (global) {
  'use strict';

  const IDLE = Object.freeze({ grip: 1, palmNormal: 1 });
  const ACTIVE = Object.freeze({ grip: 0, palmNormal: 1 });
  let capturedMelee = null;

  const clamp01 = value => Math.max(0, Math.min(1, Number(value) || 0));
  const axisWeight = (raw, key, legacyKey, fallback) => {
    const value = raw?.[key] ?? raw?.[legacyKey]; // Migrates old Pitch→grip and Roll→palm-normal without keeping a third hinge.
    return value === true ? 1 : value === false ? 0 : clamp01(value ?? fallback);
  };
  const normalize = (raw, fallback = ACTIVE) => ({
    grip: axisWeight(raw, 'grip', 'pitch', fallback.grip),
    palmNormal: axisWeight(raw, 'palmNormal', 'roll', fallback.palmNormal),
  });
  const lerp = (a, b, t) => {
    const k = clamp01(t);
    return {
      grip: a.grip + (b.grip - a.grip) * k,
      palmNormal: a.palmNormal + (b.palmNormal - a.palmNormal) * k,
    };
  };
  const normalizeElbowPoint = raw => {
    if (!raw || typeof raw !== 'object') return null;
    const x = Number(raw.x), y = Number(raw.y), z = Number(raw.z);
    return [x,y,z].every(Number.isFinite) ? { x, y, z } : null;
  };
  const elbowPointFromPose = (pose, side) =>
    normalizeElbowPoint(pose?.elbows?.[side] || pose?.elbow?.[side] || pose?.shoulderAim?.elbows?.[side]);
  const mirrorSign = value => Number(value) === -1 ? -1 : 1;
  const mirrorElbowPoint = (point, sign = 1) => {
    const normalized = normalizeElbowPoint(point);
    if (!normalized) return null;
    return { x: normalized.x * mirrorSign(sign), y: normalized.y, z: normalized.z };
  };
  const lerpElbowPoint = (a, b, t) => {
    if (!a && !b) return null;
    // A missing elbow keyframe means the legacy shoulder target for that phase,
    // which is exactly a zero shoulder-relative elbow offset. Interpolate through
    // that zero point so adding an elbow to only one phase never snaps on at t=0.
    const from = a || { x: 0, y: 0, z: 0 };
    const to = b || { x: 0, y: 0, z: 0 };
    const k = clamp01(t);
    return {
      x: from.x + (to.x - from.x) * k,
      y: from.y + (to.y - from.y) * k,
      z: from.z + (to.z - from.z) * k,
    };
  };

  function normalizePoseSet(raw = {}) {
    return {
      neutral: normalize(raw.neutral?.shoulderAim || raw.neutral, IDLE),
      windup: normalize(raw.windup?.shoulderAim || raw.windup, ACTIVE),
      strike: normalize(raw.strike?.shoulderAim || raw.strike, ACTIVE),
    };
  }
  function normalizeElbowPoseSet(raw = {}, side = 'right') {
    return {
      neutral: elbowPointFromPose(raw.neutral, side),
      windup: elbowPointFromPose(raw.windup, side),
      strike: elbowPointFromPose(raw.strike, side),
    };
  }

  function hasAuthoredPoseAim(raw = {}) {
    return ['neutral','windup','strike'].some(phase => {
      const pose = raw?.[phase];
      return (pose?.shoulderAim && typeof pose.shoulderAim === 'object')
        || (pose?.elbows && typeof pose.elbows === 'object')
        || (pose?.elbow && typeof pose.elbow === 'object');
    });
  }

  function weightsAt(progress, timing = {}, poseSet = {}, sequence = 'attack') {
    const t = clamp01(progress);
    const wf = clamp01(timing.windupFrac ?? timing.wf ?? 0.16);
    const sf = Math.max(wf, clamp01(timing.strikeFrac ?? timing.sf ?? 0.55));
    const hf = Math.max(sf, clamp01(timing.holdFrac ?? timing.hf ?? 0.68));
    const poses = normalizePoseSet(poseSet);
    const poseScale = clamp01(timing.poseScale ?? 1); // Used after a partial held release to scale authored shoulder endpoints from Neutral by the same fraction as the weapon.
    const scaledWindup = lerp(poses.neutral, poses.windup, poseScale); // Used as the effective Windup shoulder state for the current release amplitude.
    const scaledStrike = lerp(poses.neutral, poses.strike, poseScale); // Used as the effective Strike shoulder state for the current release amplitude.

    if (sequence === 'load') {
      if (t <= wf) return lerp(poses.neutral, scaledWindup, t / Math.max(1e-6, wf));
      return lerp(scaledWindup, poses.neutral, (t - wf) / Math.max(1e-6, 1 - wf));
    }
    if (sequence === 'fire') {
      if (t <= sf) return lerp(poses.neutral, scaledStrike, t / Math.max(1e-6, sf));
      if (t <= hf) return { ...scaledStrike };
      return lerp(scaledStrike, poses.neutral, (t - hf) / Math.max(1e-6, 1 - hf));
    }
    if (t <= wf) {
      const rawWindupT = t / Math.max(1e-6, wf);
      const poseT = global.Combat?.windupPoseProgress?.(rawWindupT, timing.windupSlowdown) ?? rawWindupT;
      return lerp(poses.neutral, scaledWindup, poseT);
    }
    if (t <= sf) return lerp(scaledWindup, scaledStrike, (t - wf) / Math.max(1e-6, sf - wf));
    if (t <= hf) return { ...scaledStrike };
    return lerp(scaledStrike, poses.neutral, (t - hf) / Math.max(1e-6, 1 - hf));
  }

  function elbowAt(progress, timing = {}, poseSet = {}, sequence = 'attack', side = 'right') {
    const t = clamp01(progress);
    const wf = clamp01(timing.windupFrac ?? timing.wf ?? 0.16);
    const sf = Math.max(wf, clamp01(timing.strikeFrac ?? timing.sf ?? 0.55));
    const hf = Math.max(sf, clamp01(timing.holdFrac ?? timing.hf ?? 0.68));
    const poses = normalizeElbowPoseSet(poseSet, side);
    const poseScale = clamp01(timing.poseScale ?? 1);
    const activeSign = mirrorSign(timing.activeMirrorSign ?? timing.dirSign ?? 1);
    const neutralSign = mirrorSign(timing.neutralMirrorSign ?? 1);
    const returnNeutralSign = mirrorSign(timing.returnNeutralMirrorSign ?? neutralSign);
    // Mirroring never swaps anatomical hands. Backhand/alternating-heavy pose
    // mirroring changes the shoulder-relative X coordinate for this same side.
    const neutral = mirrorElbowPoint(poses.neutral, neutralSign);
    const returnNeutral = mirrorElbowPoint(poses.neutral, returnNeutralSign);
    const windup = mirrorElbowPoint(poses.windup, activeSign);
    const strike = mirrorElbowPoint(poses.strike, activeSign);
    const scaledWindup = lerpElbowPoint(neutral, windup, poseScale);
    const scaledStrike = lerpElbowPoint(neutral, strike, poseScale);
    if (sequence === 'load') {
      if (t <= wf) return lerpElbowPoint(neutral, scaledWindup, t / Math.max(1e-6, wf));
      return lerpElbowPoint(scaledWindup, returnNeutral, (t - wf) / Math.max(1e-6, 1 - wf));
    }
    if (sequence === 'fire') {
      if (t <= sf) return lerpElbowPoint(neutral, scaledStrike, t / Math.max(1e-6, sf));
      if (t <= hf) return scaledStrike ? { ...scaledStrike } : null;
      return lerpElbowPoint(scaledStrike, returnNeutral, (t - hf) / Math.max(1e-6, 1 - hf));
    }
    if (t <= wf) {
      const rawWindupT = t / Math.max(1e-6, wf);
      const poseT = global.Combat?.windupPoseProgress?.(rawWindupT, timing.windupSlowdown) ?? rawWindupT;
      return lerpElbowPoint(neutral, scaledWindup, poseT);
    }
    if (t <= sf) return lerpElbowPoint(scaledWindup, scaledStrike, (t - wf) / Math.max(1e-6, sf - wf));
    if (t <= hf) return scaledStrike ? { ...scaledStrike } : null;
    return lerpElbowPoint(scaledStrike, returnNeutral, (t - hf) / Math.max(1e-6, 1 - hf));
  }

  function secondaryGripActive(toolKey) {
    return !!global.HobunjiHandToolGrips?.secondaryGripForTool?.(toolKey || '');
  }

  function applyLeftIdleRule(freeLeft, toolKey, weights) {
    return freeLeft && !secondaryGripActive(toolKey) ? { ...IDLE } : weights;
  }

  // WeaponToolStances has to remain authoritative for transforming actual tool
  // poses. Once it has installed its wrapper, place this capture OUTSIDE it so we
  // see editor-authored shoulderAim metadata before its numeric pose normalizer
  // intentionally strips unknown fields.
  function installMeleeCapture() {
    const deps = global.Combat?.deps;
    if (!deps?.__weaponToolStanceVisualHooks || deps.__hobunjiShoulderPoseCapture) return false;

    const wrapStart = name => {
      const original = deps[name];
      if (typeof original !== 'function') return;
      deps[name] = function shoulderPoseAwareCombatStart(durationS, opts = {}) {
        capturedMelee = {
          durationS: Math.max(0.001, Number(durationS) || 0.5),
          opts: opts && typeof opts === 'object' ? opts : {},
          startedAt: performance.now(),
          kind: name === 'triggerWeaponHoldVisual' ? 'hold' : 'swing',
        };
        return original.call(this, durationS, opts);
      };
    };
    wrapStart('triggerWeaponSwingVisual');
    wrapStart('triggerWeaponHoldVisual');

    for (const name of ['releaseWeaponSwingHold','cancelWeaponSwingHold']) {
      const original = deps[name];
      if (typeof original !== 'function') continue;
      deps[name] = function shoulderPoseAwareCombatEnd(...args) {
        const result = original.apply(this, args);
        if (name === 'cancelWeaponSwingHold') capturedMelee = null;
        return result;
      };
    }
    Object.defineProperty(deps, '__hobunjiShoulderPoseCapture', { value: true, configurable: true });
    return true;
  }

  function captureLoop() {
    installMeleeCapture();
  }
  global.setInterval?.(captureLoop, 250); // Polls only for global.Combat.deps to become available; the post-install check is a cheap no-op, so no per-frame cadence is needed.

  function rangedWeights(freeLeft, action = global.RangedWeapons?.playerActionState?.() || null, itemKey = action?.itemKey) {
    if (!itemKey || !action?.kind || !(Number(action.durationS) > 0)) return null;
    const def = global.RangedWeapons?.config?.[itemKey] || null;
    if (!def) return null;
    const kind = action.kind === 'load' ? 'load' : 'fire';
    const progress = clamp01(Number(action.t) / Number(action.durationS));
    const timing = kind === 'load' ? {
      windupFrac: def.reloadWindupFrac ?? 0.55,
      strikeFrac: def.reloadStrikeFrac ?? 0.56,
      holdFrac: def.reloadHoldFrac ?? 0.57,
    } : {
      windupFrac: global.RangedWeapons?.fireWindupFrac?.(def) ?? def.fireWindupFrac ?? 0.02,
      strikeFrac: global.RangedWeapons?.fireReleaseFrac?.(def) ?? def.fireAtFrac ?? 0.18,
      holdFrac: def.fireHoldFrac ?? (def.fireAtFrac ?? 0.18),
    };
    const sequence = kind === 'load' ? (def.reloadSequence || 'attack') : (def.fireSequence || 'fire');
    const key = `ranged:${itemKey}:${kind}`;
    const configuredPose = kind === 'load' ? def.loadPose : def.firePose;
    const authored = hasAuthoredPoseAim(configuredPose)
      ? configuredPose
      : (global.HobunjiHandShoulderPoseProfiles?.forKey?.(key) || {});
    return applyLeftIdleRule(freeLeft, itemKey, weightsAt(progress, timing, authored, sequence));
  }

  function isSingleHandBow(itemKey) {
    return itemKey === 'crossbow' || itemKey === 'scatterbow'; // Restrict the resting override to these authored weapon shapes.
  }

  function restingBowWeights(freeLeft, itemKey) {
    const profile = global.HobunjiHandShoulderPoseProfiles?.forKey?.(`ranged:${itemKey}:fire`);
    return applyLeftIdleRule(freeLeft, itemKey, normalize(profile?.neutral?.shoulderAim, IDLE));
  }

  function restingTorchPose(avatarRoot, snapshot) {
    if (snapshot?.activeSlot !== 'adventuring' || snapshot.itemKey !== 'torch' || snapshot.combatNeutralInjected) return null;
    const player = global.Combat?.deps?.playerMesh || global.PlayerBodyTransformComposer?.getPlayerMesh?.(); // Keeps the player's torch elbow off unrelated NPC rigs.
    if (avatarRoot && (!player || avatarRoot.parent !== player)) return null;
    return snapshot.idlePose || global.HeldActionAnimations?.torchIdle?.poses?.neutral || null; // The editable loaded stance wins; the shared action is an offline fallback.
  }

  function gameWeights(freeLeft, avatarRoot = null) {
    const action = global.RangedWeapons?.playerActionState?.() || null;
    const player = global.Combat?.deps?.playerMesh || global.PlayerBodyTransformComposer?.getPlayerMesh?.();
    // A player's bow timeline must not drive an unrelated avatar's hands.
    const ranged = !isSingleHandBow(action?.itemKey) || !avatarRoot || avatarRoot === player || avatarRoot.parent === player
      ? rangedWeights(freeLeft, action) : null;
    if (ranged) return ranged;

    const snapshot = global.WeaponToolStances?.getRuntimeState?.() || null;
    const active = snapshot?.combatNeutralInjected === true && Number.isFinite(Number(snapshot?.combatProgress));
    if (!active) {
      capturedMelee = null;
      if (snapshot?.activeSlot === 'ranged' && isSingleHandBow(snapshot.itemKey) && (!avatarRoot || avatarRoot === player || avatarRoot.parent === player)) {
        return restingBowWeights(freeLeft, snapshot.itemKey);
      }
      const torch = restingTorchPose(avatarRoot, snapshot); // Apply the exported idle shoulder target even when combat is not playing.
      return torch ? applyLeftIdleRule(freeLeft, 'torch', normalize(torch.shoulderAim, IDLE)) : { ...IDLE };
    }

    const toolKey = snapshot?.itemKey || snapshot?.shape || '';
    const rawPose = capturedMelee?.opts?.pose;
    if (hasAuthoredPoseAim(rawPose)) {
      const timing = {
        windupFrac: snapshot.combatWindupFrac ?? capturedMelee.opts.windupFrac ?? 0.16,
        strikeFrac: snapshot.combatStrikeFrac ?? capturedMelee.opts.strikeFrac ?? 0.55,
        holdFrac: snapshot.combatHoldFrac ?? capturedMelee.opts.holdFrac ?? 0.68,
        windupSlowdown: capturedMelee.opts.windupSlowdown ?? 0,
        poseScale: snapshot.combatPoseScale ?? 1,
      };
      const sequence = capturedMelee.opts.sequence || 'attack';
      return applyLeftIdleRule(freeLeft, toolKey, weightsAt(snapshot.combatProgress, timing, rawPose, sequence));
    }

    // Current committed melee profiles use both local hinges at Neutral and the
    // palm-normal hinge during active Windup/Strike. WeaponToolStances exposes its
    // exact Neutral blend weight, including hold/release timing.
    const profileKey = `melee:${snapshot?.combatAnim || 'thrust'}`;
    const authored = global.HobunjiHandShoulderPoseProfiles?.forKey?.(profileKey);
    const profile = normalizePoseSet(authored || {});
    const neutralWeight = clamp01(snapshot.combatNeutralWeight);
    const weights = {
      grip: profile.strike.grip + (profile.neutral.grip - profile.strike.grip) * neutralWeight,
      palmNormal: profile.strike.palmNormal + (profile.neutral.palmNormal - profile.strike.palmNormal) * neutralWeight,
    };
    return applyLeftIdleRule(freeLeft, toolKey, weights);
  }

  function rangedWindupStrikeActive() {
    // The authoring editor should always display exactly what its checkboxes/pose data request.
    if (global.HobunjiAttackEditorHandShoulderControls) return false;

    // Hold-release thrown weapons spend their visible charge in authored Windup
    // before RangedWeapons creates the release playerAction.
    if (global.HobunjiRangedWeaponArchetypes?.activeThrownChargeItemKey?.()) return true;

    return global.RangedWeapons?.isPlayerThrownFireThroughStrike?.() === true;
  }

  const instrumentHandState = { key: null, action: null, progress: 0 }; // Reused while the player's hand rig samples editor-authored instrument shoulders/elbows each frame.
  function playingInstrumentFor(avatarRoot, side) {
    const playerMesh = global.Combat?.deps?.playerMesh || global.PlayerBodyTransformComposer?.getPlayerMesh?.();
    if (!avatarRoot || !playerMesh || avatarRoot.parent !== playerMesh) return null; // Player music must never animate NPC or hostile shoulders.
    const tnakatong=global.TnakatongInstrument; // Local player only, as checked above.
    if(tnakatong?.target?.()){
      instrumentHandState.key='tnakatong';
      instrumentHandState.action=global.HeldActionAnimations?.[side==='left'?'tnakatongPlayLeft':'tnakatongPlayRight'];
      instrumentHandState.progress=tnakatong.handProgress(side);
      return instrumentHandState.action?.poses?instrumentHandState:null;
    }
    const key = global.KurrayaInstrument?.activePlayerInstrument?.()
      || (global.KurrayaInstrument?.playerKurrayaHandTarget?.()?.holder?.visible ? 'kurraya' : null); // The visible carried Kurraya also uses its editor Neutral elbows and shoulder hinges.
    const action = key === 'flute' ? global.HeldActionAnimations?.flutePlayNote
      : key === 'kurraya' ? global.HeldActionAnimations?.kurrayaPlayNote : null;
    if (!action?.poses) return null;
    instrumentHandState.key = key;
    instrumentHandState.action = action;
    instrumentHandState.progress = global.KurrayaInstrument?.playerInstrumentProgress?.(key) || 0;
    return instrumentHandState;
  }

  function currentWeights(side, avatarRoot = null, handAttached = false) {
    const editor = global.HobunjiAttackEditorHandShoulderControls;
    if (editor?.currentWeights) return normalize(editor.currentWeights(), IDLE);
    const freeLeft = side === 'left' && !handAttached; // Only a free offhand may use the gameplay idle fallback.
    const owned = avatarRoot?.userData; // NPC bow rigs use their own action clock, never the player's ranged action.
    if (owned?.proceduralHandToolHolder?.parent && owned.proceduralHandPreviewStance) {
      return applyLeftIdleRule(freeLeft, owned.proceduralHandToolKey, normalize(owned.proceduralHandPreviewStance.shoulderAim, IDLE));
    }
    if (owned?.proceduralHandGripContext === 'ranged' && isSingleHandBow(owned.proceduralHandToolKey)) {
      const itemKey = owned.proceduralHandToolKey;
      return rangedWeights(freeLeft, owned.proceduralHandRangedAction || null, itemKey) || restingBowWeights(freeLeft, itemKey);
    }
    const instrument = playingInstrumentFor(avatarRoot, side);
    if(instrument?.key==='tnakatong')return weightsAt(instrument.progress,instrument.action,instrument.action.poses,instrument.action.sequence); // Both palms own their contact frames, even without weapon secondary-grip metadata.
    if (instrument) return applyLeftIdleRule(freeLeft, instrument.key,
      weightsAt(instrument.progress, instrument.action, instrument.action.poses, instrument.action.sequence)); // No weapon/throw stance override while playing.
    const weights = gameWeights(freeLeft, avatarRoot);
    if (!rangedWindupStrikeActive()) return weights;
    return { ...weights, grip: 0 }; // Ranged Windup/Strike disables the grip-axis correction only; palm-normal targeting still follows the authored elbow/shoulder target.
  }

  function currentBabyElbow(side, avatarRoot) {
    // The Attack Editor shoulder-relative elbow solver is also the authority for a carried baby.
    const npcCarry = avatarRoot?.userData?.proceduralHeldItemTarget; // NPC carrier (FamilyBabyBurdens.spouseCarry): same authored elbows as the player.
    if (npcCarry?.familyBabyId) return normalizeElbowPoint(npcCarry.elbows?.[side]);
    const player=global.Combat?.deps?.playerMesh || global.PlayerBodyTransformComposer?.getPlayerMesh?.();
    if (!avatarRoot || !player || (avatarRoot !== player && avatarRoot.parent !== player)) return null;
    const info=global.Shattercasks?.heldBurdenInfo?.(); // Back-stowed infants don't author held-arm bends.
    if (info?.kind !== 'familyBaby') return null;
    const burden=global.Shattercasks?.getBurden?.(info.id);
    return normalizeElbowPoint(burden?.data?.carryable?.elbows?.[side]);
  }
  function rangedElbow(side, action, itemKey) {
    if (itemKey && action?.kind && Number(action.durationS) > 0) {
      const def = global.RangedWeapons?.config?.[itemKey] || null;
      if (def) {
        const kind = action.kind === 'load' ? 'load' : 'fire';
        const progress = clamp01(Number(action.t) / Number(action.durationS));
        const timing = kind === 'load'
          ? { windupFrac: def.reloadWindupFrac ?? 0.55, strikeFrac: def.reloadStrikeFrac ?? 0.56, holdFrac: def.reloadHoldFrac ?? 0.57 }
          : { windupFrac: global.RangedWeapons?.fireWindupFrac?.(def) ?? def.fireWindupFrac ?? 0.02, strikeFrac: global.RangedWeapons?.fireReleaseFrac?.(def) ?? def.fireAtFrac ?? 0.18, holdFrac: def.fireHoldFrac ?? (def.fireAtFrac ?? 0.18) };
        const sequence = kind === 'load' ? (def.reloadSequence || 'attack') : (def.fireSequence || 'fire');
        const configuredPose = kind === 'load' ? def.loadPose : def.firePose;
        const key = `ranged:${itemKey}:${kind}`;
        const authored = hasAuthoredPoseAim(configuredPose)
          ? configuredPose
          : (global.HobunjiHandShoulderPoseProfiles?.forKey?.(key) || {});
        return elbowAt(progress, timing, authored, sequence, side);
      }
    }

    return null;
  }

  function currentElbow(side, avatarRoot = null) {
    const editor = global.HobunjiAttackEditorHandShoulderControls;
    if (editor?.currentElbow) return normalizeElbowPoint(editor.currentElbow(side));
    // Furniture Author previews use the SAME live hand solver, never just cosmetic bone sticks.
    const author=global.HobunjiFurnitureBabyElbowFor?.(side,avatarRoot);
    if (author) return normalizeElbowPoint(author);
    const baby=currentBabyElbow(side,avatarRoot);
    if (baby) return baby;

    const instrument = playingInstrumentFor(avatarRoot, side);
    if (instrument) {
      return elbowAt(instrument.progress, instrument.action, instrument.action.poses, instrument.action.sequence, side); // Authored plucking/flute elbow targets drive the same timeline as the holder and right hand.
    }
    const owned = avatarRoot?.userData;
    if (owned?.proceduralHandToolHolder?.parent && owned.proceduralHandPreviewStance) {
      return elbowPointFromPose(owned.proceduralHandPreviewStance, side);
    }
    if (owned?.proceduralHandGripContext === 'ranged' && isSingleHandBow(owned.proceduralHandToolKey)) {
      const key = owned.proceduralHandToolKey; // The bow's own timeline owns both its hinges and elbow offsets.
      const action = owned.proceduralHandRangedAction;
      return action ? rangedElbow(side, action, key) : null;
    }
    const action = global.RangedWeapons?.playerActionState?.() || null;
    if (isSingleHandBow(action?.itemKey) && avatarRoot) {
      const player = global.Combat?.deps?.playerMesh || global.PlayerBodyTransformComposer?.getPlayerMesh?.();
      if (avatarRoot !== player && avatarRoot.parent !== player) return null;
    }
    if (action?.itemKey && action?.kind && Number(action.durationS) > 0 && global.RangedWeapons?.config?.[action.itemKey]) {
      return rangedElbow(side, action, action.itemKey);
    }
    const snapshot = global.WeaponToolStances?.getRuntimeState?.() || null;
    const active = snapshot?.combatNeutralInjected === true && Number.isFinite(Number(snapshot?.combatProgress));
    if (!active) return elbowPointFromPose(restingTorchPose(avatarRoot, snapshot), side); // Live idle elbow is distinct from torch attack endpoints.
    const rawPose = capturedMelee?.opts?.pose;
    if (hasAuthoredPoseAim(rawPose)) {
      const timing = {
        windupFrac: snapshot.combatWindupFrac ?? capturedMelee.opts.windupFrac ?? 0.16,
        strikeFrac: snapshot.combatStrikeFrac ?? capturedMelee.opts.strikeFrac ?? 0.55,
        holdFrac: snapshot.combatHoldFrac ?? capturedMelee.opts.holdFrac ?? 0.68,
        windupSlowdown: capturedMelee.opts.windupSlowdown ?? 0,
        poseScale: snapshot.combatPoseScale ?? 1,
      };
      timing.activeMirrorSign = snapshot.combatDirSign ?? capturedMelee.opts.dirSign ?? 1;
      timing.neutralMirrorSign = snapshot.combatNeutralMirrorSign ?? 1;
      timing.returnNeutralMirrorSign = snapshot.combatReturnNeutralMirrorSign ?? timing.neutralMirrorSign;
      return elbowAt(snapshot.combatProgress, timing, rawPose, capturedMelee.opts.sequence || 'attack', side);
    }
    const profileKey = `melee:${snapshot?.combatAnim || 'thrust'}`;
    return elbowAt(snapshot.combatProgress, {
      windupFrac: snapshot.combatWindupFrac ?? 0.16,
      strikeFrac: snapshot.combatStrikeFrac ?? 0.55,
      holdFrac: snapshot.combatHoldFrac ?? 0.68,
      poseScale: snapshot.combatPoseScale ?? 1,
      activeMirrorSign: snapshot.combatDirSign ?? capturedMelee?.opts?.dirSign ?? 1,
      neutralMirrorSign: snapshot.combatNeutralMirrorSign ?? 1,
      returnNeutralMirrorSign: snapshot.combatReturnNeutralMirrorSign ?? snapshot.combatNeutralMirrorSign ?? 1,
    }, global.HobunjiHandShoulderPoseProfiles?.forKey?.(profileKey) || {}, 'attack', side);
  }

  global.HobunjiHandShoulderPoseRuntime = Object.freeze({
    idle: IDLE,
    active: ACTIVE,
    normalize,
    normalizePoseSet,
    normalizeElbowPoint,
    normalizeElbowPoseSet,
    mirrorElbowPoint,
    hasAuthoredPoseAim,
    lerp,
    lerpElbowPoint,
    weightsAt,
    elbowAt,
    currentWeights,
    currentElbow,
    rangedWindupStrikeActive,
    installMeleeCapture,
  });
})(window);
