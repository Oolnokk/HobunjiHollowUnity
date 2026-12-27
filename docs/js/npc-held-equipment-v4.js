// Civilian NPC held tools/weapons using live walkers and the player's shared held-tool presentation primitives.
(() => {
  'use strict';

  const VERSION = 4; // Loader/debug gate for the player-parity implementation.
  const SCAN_MS = 1000; // Exceptional roster reconciliation; ordinary insertion/removal uses immediate notifications.
  const TOOL_W = 0.5; // Player/Attack Editor fallback width when the shared factory is unavailable.
  const HOE_SWING_S = 0.42; // Player chop/hoe presentation duration.
  const WF = 0.16, SF = 0.28, HF = SF + (1 - SF) * 0.3; // Player four-phase chop timing.
  const CHOP_NEUTRAL = Object.freeze({ x: .03, y: .37, z: -.01, pitch: -155, yaw: -79, bodyYaw: 2, roll: -82 });
  const CHOP_WINDUP = Object.freeze({ x: -.18, y: .41, z: -.15, pitch: -165, yaw: 13, bodyYaw: -29, roll: -112 });
  const CHOP_STRIKE = Object.freeze({ x: 0, y: 0, z: .12, pitch: 13, yaw: -28, bodyYaw: 29, roll: -91 });
  const BRONZE = Object.freeze({ hex: '#CD7F32', verdigrisHex: '#57B38B' });
  const WATCHMEN = Object.freeze({
    oddclaw_unumanuk: Object.freeze({ name: 'Oddclaw', toolKey: 'hatchet', sprite: 'assets/toolsprites/axe_hatchet.png', stance: 'heavy', mastery: 3, xp: 150, verdigris: .5 }),
    spearhead_unumanuk: Object.freeze({ name: 'Spearhead', toolKey: 'fishingspear', sprite: 'assets/toolsprites/harpoon_fishingspear.png', stance: 'light', mastery: 5, xp: 300, verdigris: 1 }),
  });

  const activityPose = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, bodyYaw: 0, sweep: false, dirSign: 1 }; // Scratch for ToolActivityStages.poseAt.
  const states = new Set(); // Managed live walkers, iterable for cleanup/debug.
  const stateByWalker = new WeakMap(); // Prevents duplicate update wrappers.
  const claimedRigs = new WeakMap(); // Per-hand ownership so walk/idle fallback cannot overwrite a held right hand.
  const loggedHoe = new WeakSet(); // One confirmation after a farmer reaches the real grip path.
  let scanTimer = null;
  let banditDeps = null; // Captured BanditCombat.init dependency bag; owns the exact player/bandit makeToolPlaneMesh factory.

  const T = () => window.THREE || null;
  const grips = () => window.HobunjiHandToolGrips || null;
  const profiles = () => window.HobunjiHandModelProfiles || null;
  const rad = value => (Number(value) || 0) * Math.PI / 180;
  // Per-frame scratch (AGENTS.md "Per-frame waste"): setHolderPose/attachPrimaryHand/attachOffhandIdle run for every tool-holding NPC every frame
  // and used to allocate ~25 THREE objects each. Nothing here is retained past its call; values handed to rig.placeHandWorld stay fresh clones.
  let scratchBag = null;
  function scratch() {
    if (scratchBag) return scratchBag;
    const three = T();
    if (!three) return null;
    return scratchBag = {
      euler: new three.Euler(), poseQ: new three.Quaternion(), srcQ: new three.Quaternion(), parQ: new three.Quaternion(), gripQ: new three.Quaternion(),
      p: new three.Vector3(), worldP: new three.Vector3(), centroid: new three.Vector3(), baseWorld: new three.Vector3(), floorWorld: new three.Vector3(), target: new three.Vector3(),
      unitX: new three.Vector3(), unitY: new three.Vector3(),
      hand: { position: new three.Vector3(), quaternion: new three.Quaternion() }, socket: { position: new three.Vector3(), quaternion: new three.Quaternion() },
    };
  }
  const normalizeToolKey = value => grips()?.toolKeyFor?.(value) || String(value || '').trim().toLowerCase();

  function installBanditDepsCapture() {
    const api = window.BanditCombat; // combat-bandit.js is parser-loaded before this module.
    if (!api?.init) return false;
    if (api.__npcHeldEquipmentV4Capture) return true;
    const originalInit = api.init.bind(api);
    api.init = function npcHeldEquipmentCaptureBanditDeps(injectedDeps) {
      banditDeps = injectedDeps || null;
      return originalInit(injectedDeps);
    };
    Object.defineProperty(api, '__npcHeldEquipmentV4Capture', { value: true, configurable: true });
    return true;
  }

  function sharedToolFactory() {
    return banditDeps?.makeToolPlaneMesh || window.Combat?.deps?.makeToolPlaneMesh || null;
  }

  function liveWalkers() {
    const debugWalkers = window.__hobunjiFurnitureDebug?.getNpcWalkers?.(); // Existing game-owned live-walker seam.
    if (Array.isArray(debugWalkers)) return debugWalkers;
    if (Array.isArray(window._npcWalkers)) return window._npcWalkers; // Existing global fallback used by perp-rotation.
    return [];
  }

  // True while node still hangs (directly or deeper) under root.
  function isUnder(node, root) {
    for (let n = node; n; n = n.parent) if (n === root) return true;
    return false;
  }

  function avatarRootFor(walker) {
    if (walker?.avatarGroup?.userData?.proceduralHandRig) return walker.avatarGroup;
    const cached = walker?._heldAvatarRoot; // Runs several times per NPC per frame: skip the subtree walk while the last hit is still attached.
    if (cached?.userData?.proceduralHandRig && isUnder(cached, walker.root)) return cached;
    let found = null;
    walker?.root?.traverse?.(node => {
      if (!found && node?.userData?.proceduralHandRig) found = node;
    });
    if (walker) walker._heldAvatarRoot = found;
    return found || walker?.avatarGroup || null;
  }

  // needsPoseMap inputs only change on an avatar rebuild or a live config edit; re-check them
  // when they change or once a second (the same window as the pose-frame cache) instead of every frame.
  const NEEDS_MAP_MS = 1000;
  function poseMapNeeded(frame, scaler, poseOrbitScale, armLength, speciesId, gender, modelHeight) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const memo = frame.needsMap ||= { inputs: [] }, inputs = memo.inputs;
    if (memo.at !== undefined && now - memo.at < NEEDS_MAP_MS && Object.is(inputs[0], poseOrbitScale) && Object.is(inputs[1], armLength)
      && inputs[2] === speciesId && inputs[3] === gender && Object.is(inputs[4], modelHeight)) return memo.value;
    inputs[0] = poseOrbitScale; inputs[1] = armLength; inputs[2] = speciesId; inputs[3] = gender; inputs[4] = modelHeight;
    memo.at = now;
    const orbitAxes = scaler?.axesForPose?.(poseOrbitScale, armLength) ?? { x: 1, y: 1, z: 1 };
    // sourceParent already contains any CharacterRigScale parent scale, so heights use rigScaleY=1 (see setHolderPose).
    const height = scaler?.heightMetrics?.(speciesId, gender, modelHeight, 1) || null;
    memo.value = Math.abs(orbitAxes.x - 1) > 1e-9 || Math.abs(orbitAxes.y - 1) > 1e-9 || Math.abs(orbitAxes.z - 1) > 1e-9 || Math.abs((height?.heightRatio ?? 1) - 1) > 1e-9;
    return memo.value;
  }

  function rigFor(walker) {
    return avatarRootFor(walker)?.userData?.proceduralHandRig || null;
  }

  function watchmanLoadoutFor(walker) {
    const guard = window.TribalGreatCamps?.guardLoadout?.(walker); // The two indoor ceremonial guards are the explicit exception to town watchmen holstering.
    if (guard) return guard;
    if (walker?.area === 'interior' || String(walker?.area || '').startsWith('map_i_')) return null; // Town watchmen holster their normal patrol weapons indoors, including cinematic office stand-ins.
    const id = String(walker?.rec?.id || '').trim().toLowerCase();
    if (WATCHMEN[id]) return { ...WATCHMEN[id], matchedBy: 'id' };
    const name = String(walker?.rec?.name || '').trim().toLowerCase();
    for (const loadout of Object.values(WATCHMEN)) {
      const first = loadout.name.toLowerCase();
      if (name === first || name.startsWith(`${first} `)) return { ...loadout, matchedBy: 'name' };
    }
    return null;
  }

  function anchorFor(walker) {
    const avatar = avatarRootFor(walker);
    const h = Number(avatar?.userData?.portraitModelHeight) || Number(walker?.avatarHeight) || .9;
    const w = Number(avatar?.userData?.portraitModelWidth) || h;
    return {
      x: Number.isFinite(Number(avatar?.userData?.handAttachX)) ? Number(avatar.userData.handAttachX) : -w / 2,
      y: Number.isFinite(Number(avatar?.userData?.handAttachY)) ? Number(avatar.userData.handAttachY) : h / 2,
    };
  }

  function disposeBodyYawWrapper(state) {
    const rec = state?.bodyYaw;
    if (!rec) return;
    rec.wrapper.rotation.y = 0;
    rec.wrapper.updateWorldMatrix?.(true, true);
    if (rec.body?.parent === rec.wrapper) rec.originalParent?.add?.(rec.body);
    if (rec.feet?.parent === rec.wrapper) rec.originalParent?.add?.(rec.feet);
    rec.wrapper.parent?.remove?.(rec.wrapper);
    state.walker._heldBodyYawRad = 0;
    state.bodyYaw = null;
  }

  function ensureBodyYawWrapper(state) {
    const three = T(), walker = state?.walker, rig = rigFor(walker);
    const body = avatarRootFor(walker)?.userData?.proceduralBodyRoot || rig?.parent, root = walker?.root; // Mounted hands and torso must turn together while the lower body keeps its own deadzone.
    if (!three || !body || !root || body === root || !body.parent) return null;
    if (state.bodyYaw?.body === body && body.parent === state.bodyYaw.wrapper) return state.bodyYaw;
    if (state.bodyYaw) disposeBodyYawWrapper(state);
    const originalParent = body.parent;
    const wrapper = new three.Group();
    wrapper.name = `${walker?.rec?.id || 'npc'}_held_stance_body_yaw`;
    wrapper.userData = { npcHeldStanceBodyYaw: true };
    originalParent.add(wrapper); // Identity insertion preserves the presentation's existing world transform.
    wrapper.add(body);
    const feet = [...(originalParent.children || [])].find(child => child !== wrapper && /_procedural_feet$/.test(String(child?.name || ''))) || null;
    if (feet) wrapper.add(feet); // Player bodyYaw turns the complete body rig; keep NPC feet on the same heading too.
    state.bodyYaw = { wrapper, body, feet, originalParent, yawDeg: 0 };
    return state.bodyYaw;
  }

  function applyBodyYaw(state, yawDeg) {
    const rec = ensureBodyYawWrapper(state);
    if (!rec) return false;
    rec.yawDeg = state.walker?._cinematicPose === 'sit' ? 0 : Number(yawDeg) || 0; // A resting weapon stance cannot turn the seated body/feet away from its chair.
    setWrapperYaw(rec, rad(rec.yawDeg));
    state.walker._heldBodyYawRad = rec.wrapper.rotation.y; // Facing clamps consume the final stance yaw, not only the walker root.
    return true;
  }

  // Refreshes the upper-body subtree's world matrices only when the stance yaw actually changes (it was every
  // frame: ~70% of setHolderPose). An unchanged yaw leaves nothing new to propagate that the readers miss:
  // setHolderPose and rig.placeHandWorld refresh their own parent chains, and the main render pass
  // recomputes every scene matrix, as it does for unarmed NPCs, which never had this refresh.
  function setWrapperYaw(rec, yawRad) {
    if (rec.wrapper.rotation.y === yawRad) return;
    rec.wrapper.rotation.y = yawRad;
    rec.wrapper.updateWorldMatrix?.(true, true);
  }

  function clearBodyYaw(state) {
    const rec = state?.bodyYaw;
    if (!rec) return;
    rec.yawDeg = 0;
    state.walker._heldBodyYawRad = 0;
    setWrapperYaw(rec, 0);
  }

  function poseQuaternion(pose, foldBodyYaw = false) {
    const three = T();
    if (!three) return null;
    const yaw = (Number(pose?.yaw) || 0) + (foldBodyYaw ? (Number(pose?.bodyYaw) || 0) : 0);
    const bag = scratch();
    return bag.poseQ.setFromEuler(bag.euler.set(rad(pose?.pitch), rad(yaw), rad(pose?.roll), 'YXZ')); // Scratch result: consumed inside setHolderPose only.
  }

  function setHolderPose(state, holder, pose, gripToolKey = holder?.userData?.toolKey || state?.key, gripScale = 1) {
    const three = T(), walker = state?.walker, rig = rigFor(walker);
    if (walker?.root) {
      walker.root.userData = walker.root.userData || {};
      walker.root.userData.hobunjiXrayActorRoot = true; // Held equipment shares this walker's authoritative standing elevation during terrain-depth replay.
    }
    const separatedBodyYaw = applyBodyYaw(state, pose?.bodyYaw); // Mirrors WeaponIdleBodyYawRuntime instead of baking bodyYaw into the item.
    const sourceParent = rig?.parent || walker?.root;
    const holderParent = holder?.parent || walker?.root;
    if (!three || !sourceParent || !holderParent || !pose) return false;
    const anchor = anchorFor(walker);
    const bag = scratch(), p = bag.p.set((anchor.x + (Number(pose.x) || 0)), anchor.y + (Number(pose.y) || 0), Number(pose.z) || 0);
    const q = poseQuaternion(pose, !separatedBodyYaw); // Fallback only: if no body wrapper exists yet, preserve the old combined orientation temporarily.
    if (!q) return false;
    sourceParent.updateWorldMatrix?.(true, false);
    holderParent.updateWorldMatrix?.(true, false);
    const avatar = avatarRootFor(walker); // Supplies cached identity, portrait height and weapon-orbit metadata.
    const armLength = Number(avatar?.userData?.armLength);
    const poseOrbitScale = avatar?.userData?.poseOrbitAxes ?? Number(avatar?.userData?.poseOrbitScale); // Per-axis { x, y, z } when the species authored one.
    const speciesId = avatar?.userData?.speciesId || walker?.rec?.appearance?.speciesId || walker?.rec?.species || null; // Used by shared authored-Y height mapping.
    const gender = avatar?.userData?.gender || walker?.rec?.appearance?.gender || walker?.rec?.gender || 'male';
    const modelHeight = Number(avatar?.userData?.portraitModelHeight) || Number(walker?.avatarHeight) || .9;
    const scaler = window.HobunjiSpeciesPoseScale;
    // sourceParent already contains any CharacterRigScale parent scale. Passing
    // rigScaleY=1 below avoids applying that body scale twice; the world-space
    // authored delta already carries the target rigScaleY once through the hierarchy.
    const poseFrame = avatar ? (avatar._poseFrameCache ||= {}) : {}; // Same per-character frame cache bandits use (species-pose-scaling.js).
    const spine = avatar?.userData?.hobunjiSpine || null; // Hunched elders swing about lowered shoulders (js/character-spine.js).
    const useGripOrbit = !!gripToolKey && !!scaler?.canonicalGripReady && !pose.headRelative;
    const needsPoseMap = useGripOrbit || !!spine || poseMapNeeded(poseFrame, scaler, poseOrbitScale, armLength, speciesId, gender, modelHeight);
    if (sourceParent === holderParent && !needsPoseMap) {
      holder.position.copy(p); // Preserve the exact identity path without unnecessary world/local round-trips.
      holder.quaternion.copy(q);
    } else {
      const sourceWorldQ = sourceParent.getWorldQuaternion(bag.srcQ); // Rig parent's world rotation: orients the pose and gives the orbit frame's yaw.
      const worldP = sourceParent.localToWorld(bag.worldP.copy(p)); // Finished point after the character hierarchy has contributed its real body scale once.
      if (avatar && needsPoseMap) {
        avatar.updateWorldMatrix?.(true, false);
        const centroidLocal = bag.centroid.set(
          Number(avatar.userData?.visualCentroidLocalX) || 0,
          Number(avatar.userData?.visualCentroidLocalY) || 0,
          Number(avatar.userData?.visualCentroidLocalZ) || 0,
        );
        const centroid = avatar.localToWorld(centroidLocal); // Shared X/Y/Z orbit center in world space.
        // The pose is authored in the rig parent's frame; per-axis orbits scale its lateral/forward axes. Yaw of the
        // frame's +Z axis, read straight off the quaternion so no extra vector is allocated.
        const poseYawRad = Math.atan2(2 * (sourceWorldQ.x * sourceWorldQ.z + sourceWorldQ.w * sourceWorldQ.y), 1 - 2 * (sourceWorldQ.x * sourceWorldQ.x + sourceWorldQ.y * sourceWorldQ.y));
        const baseWorld = sourceParent.localToWorld(bag.baseWorld.set(anchor.x, anchor.y, 0)); // Actual already-scaled raw hand base.
        const floorWorld = sourceParent.localToWorld(bag.floorWorld.set(0, 0, 0)); // Actual already-scaled character floor.
        const normalizedOptions = useGripOrbit ? {
          cx: centroid.x, cy: centroid.y, cz: centroid.z, floorY: floorWorld.y, baseY: floorWorld.y + anchor.y,
          speciesId, gender, modelHeight, armLength, poseOrbitScale, yawRad: poseYawRad,
          rigScaleX: sourceParent.localToWorld(bag.unitX.set(1,0,0)).sub(floorWorld).length(),
          rigScaleY: sourceParent.localToWorld(bag.unitY.set(0,1,0)).y-floorWorld.y,
          gripAvatar:avatar, // Use this walker's built shoulder anchors and individual reach.
          gripPose: pose, gripToolKey, gripContext:'melee', gripScale, gripHolderPosition:holder.position,
          gripTargetPose: separatedBodyYaw ? pose : {...pose, yaw:(Number(pose.yaw)||0)+(Number(pose.bodyYaw)||0)},
          orbitOffset: spine ? window.HobunjiCharacterSpine?.orbitOffsetWorld(spine, sourceParent.localToWorld(bag.unitX.set(1,0,0)).sub(floorWorld).length(), sourceParent.localToWorld(bag.unitY.set(0,1,0)).y-floorWorld.y)||null:null,
        } : null; // Project the material grip in world space, then convert back to holder-parent space.
        if (normalizedOptions && scaler.projectGripPose?.(worldP,normalizedOptions,poseFrame)) {
          // Normalized projection already owns the complete translation.
        } else if (scaler?.transformPosePoint) {
          scaler.transformPosePoint(worldP, {
            cx: centroid.x, cy: centroid.y, cz: centroid.z, floorY: floorWorld.y, baseY: baseWorld.y,
            speciesId, gender, modelHeight, rigScaleY: 1,
            armLength, poseOrbitScale, yawRad: poseYawRad,
            orbitOffset: spine ? window.HobunjiCharacterSpine?.orbitOffsetWorld(spine, sourceParent.localToWorld(bag.unitX.set(1, 0, 0)).sub(floorWorld).length(), sourceParent.localToWorld(bag.unitY.set(0, 1, 0)).y - floorWorld.y) || null : null, // sourceParent already carries the body scale, so measure its world X and Y units.
          }, poseFrame);
        } else {
          scaler?.scalePointAroundCentroid?.(worldP, centroid.x, centroid.y, centroid.z, armLength, poseOrbitScale, poseYawRad);
        }
      }
      const worldQ = sourceWorldQ.multiply(q); // After the orbit's yaw above has been read from it.
      const parentQ = holderParent.getWorldQuaternion(bag.parQ).invert();
      holder.position.copy(holderParent.worldToLocal(worldP));
      holder.quaternion.copy(parentQ.multiply(worldQ));
    }
    holder.updateWorldMatrix?.(true, true);
    return true;
  }

  function phase(progress, windup, strike, neutral) {
    const p = Math.max(0, Math.min(1, Number(progress) || 0));
    if (p <= WF) return neutral + (windup - neutral) * (p / Math.max(.0001, WF));
    if (p <= SF) return windup + (strike - windup) * ((p - WF) / Math.max(.0001, SF - WF));
    if (p <= HF) return strike;
    return strike + (neutral - strike) * ((p - HF) / Math.max(.0001, 1 - HF));
  }

  function hoePose(progress) {
    const neutral = window.WeaponToolStances?.poses?.hoeTool || CHOP_NEUTRAL;
    const out = {};
    for (const key of ['x', 'y', 'z', 'pitch', 'yaw', 'bodyYaw', 'roll']) out[key] = phase(progress, CHOP_WINDUP[key], CHOP_STRIKE[key], Number(neutral[key]) || 0);
    return out;
  }

  let tribalGuardWindup = null, tribalGuardPower = null; // Cache shared Charged Breaker pose by the actual configured power.
  function watchmanPose(loadout) {
    if (loadout.tribalGuard) {
      const power = window.Combat?.chargedBreakerData?.POWER ?? 1.70;
      if (!tribalGuardWindup || power !== tribalGuardPower) {
        tribalGuardWindup = window.AttackPoseTemplates?.poseFor?.('hatchet_swing', power)?.windup;
        tribalGuardPower = power;
      }
      return tribalGuardWindup;
    }
    const poses = window.WeaponToolStances?.poses;
    if (!poses) return null;
    return loadout.stance === 'heavy' ? poses.heavyWeapon : poses.lightWeapon;
  }

  function primaryGrip(key) {
    return grips()?.authoredPrimaryGripForTool?.(key) || { position: { x: 0, y: 0, z: 0 }, rotationDeg: { pitch: 0, yaw: 0, roll: 0 } };
  }

  function gripScale(key, walker = null) {
    const rig = walker ? rigFor(walker) : null; // Supplies species/gender to the shared calculated-height weapon scale when this NPC owns the visual.
    const api = grips();
    const effective = Number(api?.effectiveToolScaleForTool?.(key, rig?.speciesId, rig?.gender));
    const base = Number(api?.toolScaleForTool?.(key));
    return Number.isFinite(effective) && effective > 0 ? effective : (Number.isFinite(base) && base > 0 ? base : 1);
  }

  function gripQuaternion(frame) {
    const three = T(), r = frame?.rotationDeg || {};
    const bag = three && scratch();
    return bag ? bag.gripQ.setFromEuler(bag.euler.set(rad(r.pitch), rad(r.yaw), rad(r.roll), 'YXZ')) : null; // Scratch: callers multiply it in immediately.
  }

  function gripIdentity(walker) {
    const rig = walker ? rigFor(walker) : null;
    return { speciesId: rig?.speciesId || '', gender: rig?.gender || 'male' };
  }

  function applyGripScale(visual, key, walker = null) {
    if (!visual) return;
    const placement = grips()?.heldItemPlacementForTool?.(key, 'melee', gripIdentity(walker)); // Base size about the item origin, calculated-height size about the grip.
    const scale = placement?.scale ?? gripScale(key, walker);
    const offset = placement?.offset || { x: 0, y: 0, z: 0 };
    if (visual.userData?.npcGripKey === key && Math.abs((Number(visual.userData?.npcGripScale) || 0) - scale) < 0.0001) return;
    visual.scale.setScalar(scale); // Grip target moves the HAND; held-item position/rotation remain authored by the stance animation.
    visual.position.set(offset.x, offset.y, offset.z); // Keeps the grip fixed while height scaling resizes the weapon around the hand.
    visual.userData = { ...(visual.userData || {}), npcGripKey: key, npcGripScale: scale };
  }

  function stationVisual(holder, key, walker = null) {
    if (holder?.userData?.npcGripVisualV4) {
      applyGripScale(holder.userData.npcGripVisualV4, key, walker);
      return holder.userData.npcGripVisualV4;
    }
    const three = T();
    if (!holder || !three) return null;
    const visual = new three.Group();
    visual.name = `npc_${key}_grip_visual_v4`;
    for (const child of [...holder.children]) visual.add(child);
    holder.add(visual);
    holder.userData = { ...(holder.userData || {}), npcGripVisualV4: visual };
    applyGripScale(visual, key, walker);
    return visual;
  }

  function handFrame(walker) {
    const three = T(), rig = rigFor(walker), profileApi = profiles();
    if (!three || !rig || !profileApi) return null;
    const species = rig.speciesId, gender = rig.gender;
    const raw = window.HobunjiHandGripModes?.effectiveFrameForSpecies?.(species)
      || profileApi.handTransformForSpecies?.(species)
      || profileApi.modelForSpecies?.(species)?.handFromTool
      || {};
    const p = raw.position || {}, r = raw.rotationDeg || {}, q = raw.rotationQuaternion || null;
    const avatar = avatarRootFor(walker);
    const modelH = Number(avatar?.userData?.portraitModelHeight) || Number(walker?.avatarHeight) || .9;
    const speciesScale = Number(profileApi.effectiveScaleFor?.(species, gender)) || 1;
    const unit = modelH * (Number(profileApi.data?.handHeightFraction) || .12) * speciesScale;
    const bag = scratch(), frame = bag.hand; // Scratch frame: both callers finish with it before the next handFrame call.
    if (q && [q.x, q.y, q.z, q.w].every(v => Number.isFinite(Number(v)))) frame.quaternion.set(Number(q.x), Number(q.y), Number(q.z), Number(q.w)).normalize();
    else frame.quaternion.setFromEuler(bag.euler.set(rad(r.pitch), rad(r.yaw), rad(r.roll), 'YXZ'));
    frame.position.set((Number(p.x) || 0) * unit, (Number(p.y) || 0) * unit, (Number(p.z) || 0) * unit);
    return frame;
  }

  function worldFrame(holder) {
    const three = T();
    if (!three || !holder) return null;
    holder.updateWorldMatrix?.(true, true);
    const frame = scratch().socket; // Scratch frame: consumed (and mutated) inside one attach call.
    holder.getWorldPosition(frame.position); holder.getWorldQuaternion(frame.quaternion);
    return frame;
  }

  function ensureClaims(rig) {
    if (!rig) return null;
    const prior = claimedRigs.get(rig);
    if (prior) return prior;
    const rawSet = typeof rig.setSideIdle === 'function' ? rig.setSideIdle.bind(rig) : null;
    const rawBoth = typeof rig.useIdlePose === 'function' ? rig.useIdlePose.bind(rig) : null;
    const claims = { left: null, right: null, rawSet, rawBoth };
    if (rawSet) rig.setSideIdle = (side, pose) => claims[side] ? false : (rawSet(side, pose), true);
    if (rawBoth) rig.useIdlePose = poses => {
      if (!claims.left && !claims.right) return rawBoth(poses);
      if (!claims.left) rawSet?.('left', poses?.left || null);
      if (!claims.right) rawSet?.('right', poses?.right || null);
      return true;
    };
    claimedRigs.set(rig, claims);
    return claims;
  }

  function releaseClaims(walker) {
    const claims = claimedRigs.get(rigFor(walker));
    if (claims) claims.left = claims.right = null;
  }

  // Scripted gesture seam (cutscene throws): claim one hand and put it at a world pose. releaseScriptedHands returns it to idle.
  function poseHand(walker, side, position, quaternion) {
    const rig = rigFor(walker);
    if (!rig?.placeHandWorld) return false;
    const claims = ensureClaims(rig);
    if (claims) claims[side] = 'scripted-gesture';
    rig.setSideVisible?.(side, true);
    rig.placeHandWorld(side, position, quaternion);
    return true;
  }

  // The hand's current frame, for gestures that keep the species' authored wrist orientation.
  function handQuaternion(walker, target) {
    const hand = handFrame(walker);
    return hand ? target.copy(hand.quaternion) : target.identity();
  }

  function attachPrimaryHand(walker, holder, key, owner) {
    const rig = rigFor(walker), hand = handFrame(walker), socket = worldFrame(holder);
    if (!rig?.placeHandWorld || !hand || !socket) return false;
    const claims = ensureClaims(rig);
    if (claims) {
      claims.right = owner;
      claims.left = null; // Idle fishingspear is explicitly secondary=no; attack animation metadata gates any left-hand span.
    }

    const grip = primaryGrip(key); // Authored point/orientation ON the weapon where the right hand must land.
    const gripP = grip.position || {};
    const gripQ = gripQuaternion(grip);
    const scale = gripScale(key, walker);
    const target = grips()?.itemPointToHolder?.(key, gripP, 'melee', gripIdentity(walker))
      || { x: (Number(gripP.x) || 0) * scale, y: (Number(gripP.y) || 0) * scale, z: (Number(gripP.z) || 0) * scale }; // Grip-anchored: the hand lands on base * grip for every body height.
    socket.position.add(scratch().target.set(target.x, target.y, target.z).applyQuaternion(socket.quaternion));
    if (gripQ) socket.quaternion.multiply(gripQ);

    const rightP = socket.position.clone().add(hand.position.clone().applyQuaternion(socket.quaternion));
    const rightQ = socket.quaternion.clone().multiply(hand.quaternion);
    rig.setSideVisible?.('right', true);
    rig.placeHandWorld('right', rightP, rightQ);
    return true;
  }

  // A watchman's free hand holds an INVISIBLE copy of the weapon at the dual-wield offhand stance (js/dual-wield-weapon-visuals.js invisibleOffhandSocket)
  // instead of the locomotion idle. The NPC owns its own hands, so this claims the left hand and places it exactly like attachPrimaryHand does the right.
  function attachOffhandIdle(state, walker, holder, key, pose) {
    if (grips()?.usesLegacyOffhandIdle?.(gripIdentity(walker).speciesId)) return false; // Keep the free arm on its normal NPC locomotion idle for the species exceptions.
    const visuals = window.HobunjiDualWieldWeaponVisuals, rig = rigFor(walker), hand = handFrame(walker), socket = worldFrame(holder);
    const plane = findToolPlane(holder), body = avatarRootFor(walker);
    if (!visuals?.invisibleOffhandSocket || !rig?.placeHandWorld || !hand || !socket || !plane || !body || !pose) return false;
    const claims = ensureClaims(rig);
    if (claims) claims.left = 'offhand-idle';
    const grip = grips()?.offhandPrimaryGripForTool?.(key, 'melee', gripIdentity(walker)) || primaryGrip(key);
    const gripP = grip.position || {}, gripQ = gripQuaternion(grip), scale = gripScale(key, walker);
    const target = grips()?.itemPointToHolder?.(key, gripP, 'melee', gripIdentity(walker))
      || { x: (Number(gripP.x) || 0) * scale, y: (Number(gripP.y) || 0) * scale, z: (Number(gripP.z) || 0) * scale };
    socket.position.add(scratch().target.set(target.x, target.y, target.z).applyQuaternion(socket.quaternion));
    if (gripQ) socket.quaternion.multiply(gripQ);
    const ctx = state.offhandCtx || (state.offhandCtx = {});
    ctx.plane = plane; ctx.holder = holder; ctx.bodyRoot = body; ctx.carriedPose = pose; ctx.offhandPose = null; // The watchman's carried pose IS its stance pose.
    const off = visuals.invisibleOffhandSocket(ctx, socket);
    if (off === socket) return false;
    rig.setSideVisible?.('left', true);
    rig.placeHandWorld('left', off.position.clone().add(hand.position.clone().applyQuaternion(off.quaternion)), off.quaternion.clone().multiply(hand.quaternion));
    return true;
  }

  function findToolPlane(root) {
    if (!root) return null;
    if (root.userData?.toolPlane?.isObject3D) return root.userData.toolPlane;
    if (root.isMesh && root.material) return root;
    let plane = null;
    root.traverse?.(node => {
      if (plane) return;
      if (node?.userData?.toolPlane?.isObject3D) plane = node.userData.toolPlane;
      else if (node?.isMesh && node.material) plane = node;
    });
    return plane;
  }

  function mappedMaterials(node) {
    const list = Array.isArray(node?.material) ? node.material : (node?.material ? [node.material] : []);
    return list.filter(material => material?.map);
  }

  function applyRecoloredCanvasToSharedPlane(state, plane, canvas) {
    if (!plane || !canvas) return false;
    const materials = mappedMaterials(plane);
    if (!materials.length) return false;
    let changed = false;
    for (const material of materials) {
      const source = material.map;
      const texture = source?.clone?.();
      if (!texture) continue;
      texture.image = canvas; // Preserve player texture flipY/filter/wrap/encoding; only replace pixel source.
      texture.needsUpdate = true;
      material.map = texture;
      material.needsUpdate = true;
      state.ownedTextures.add(texture);
      changed = true;
    }
    return changed;
  }

  function makeFallbackToolVisual(state, loadout, canvas) {
    const three = T();
    if (!three) return null;
    return new Promise(resolve => {
      const finish = texture => {
        if (!texture) return resolve(null);
        state.ownedTextures.add(texture);
        texture.magFilter = three.NearestFilter;
        texture.minFilter = three.NearestFilter;
        if ('colorSpace' in texture && three.SRGBColorSpace) texture.colorSpace = three.SRGBColorSpace;
        else if ('encoding' in texture && three.sRGBEncoding) texture.encoding = three.sRGBEncoding;
        texture.needsUpdate = true;
        const w = texture.image?.naturalWidth || texture.image?.width || canvas?.width || 1;
        const h = texture.image?.naturalHeight || texture.image?.height || canvas?.height || 1;
        const plane = new three.Mesh(
          new three.PlaneGeometry(TOOL_W, TOOL_W * h / Math.max(1, w)),
          new three.MeshBasicMaterial({ map: texture, transparent: true, alphaTest: .08, side: three.DoubleSide }), // Exact player/editor cutout convention.
        );
        plane.rotation.x = -Math.PI / 2;
        resolve({ root: plane, plane, source: 'fallback-player-convention' });
      };
      if (canvas) finish(new three.CanvasTexture(canvas));
      else new three.TextureLoader().load(loadout.sprite, finish, undefined, () => resolve(null));
    });
  }

  async function buildWatchman(state, loadout) {
    if (state.holder || state.buildPromise || state.disposed) return state.holder || state.buildPromise;
    const three = T(), parent = state.walker?.root?.parent;
    if (!three || !parent) return null;
    const generation = ++state.buildGeneration;
    state.buildPromise = (async () => {
      let canvas = null;
      try {
        canvas = await window.ToolMetalRecolor?.getRecoloredCanvas?.(loadout.sprite, {
          targetHex: BRONZE.hex, verdigrisHex: BRONZE.verdigrisHex, oxidationAmount: loadout.verdigris,
        });
      } catch (error) {
        window.__farmLog?.(`[npc-held-v4] ${state.walker?.rec?.id}: verdigris render failed: ${error?.message || error}`, 'warn');
      }
      if (state.disposed || generation !== state.buildGeneration) return null;

      let built = null;
      const factory = sharedToolFactory();
      if (factory) {
        try {
          const npcMetal = { targetHex: BRONZE.hex, verdigrisHex: BRONZE.verdigrisHex, oxidationAmount: loadout.verdigris };
          // Exact same plane/material/texture construction used by player and bandits; this NPC is the
          // holder, so layered decorations use its own verdigris and no mastery (js/character-held-tools.js).
          const root = factory(loadout.toolKey, { holder: { weaponMetalOptions: () => npcMetal, weaponMasteryLevel: 0 } });
          const plane = findToolPlane(root);
          if (root && plane) {
            if (canvas) applyRecoloredCanvasToSharedPlane(state, plane, canvas);
            built = { root, plane, source: 'shared-makeToolPlaneMesh' };
          }
        } catch (error) {
          window.__farmLog?.(`[npc-held-v4] ${state.walker?.rec?.id}: shared tool factory failed: ${error?.message || error}`, 'warn');
        }
      }
      if (!built) built = await makeFallbackToolVisual(state, loadout, canvas);
      if (!built || state.disposed || generation !== state.buildGeneration) return null;

      const visual = new three.Group();
      visual.name = `${state.walker.rec.id}_${loadout.toolKey}_visual`;
      visual.userData = { toolPlane: built.plane };
      visual.add(built.root);
      applyGripScale(visual, loadout.toolKey, state.walker); // Primary grip is hand-owned now; watchman weapon keeps the authored holder transform and inherits base + calculated-height scale.
      const holder = new three.Group();
      holder.name = `${state.walker.rec.id}_${loadout.toolKey}_holder`;
      holder.userData = { toolPlane: built.plane, npcWatchmanWeapon: true, toolKey: loadout.toolKey, npcGripVisualV4: visual,
        hobunjiHeldPortraitOwner: state.walker.root }; // Watchman holder is a scene sibling, not a child of the walker whose front portrait masks it.
      holder.add(visual);
      parent.add(holder);
      if (built.plane) built.plane.name = `${state.walker.rec.id}_${loadout.toolKey}_plane`;
      state.holder = holder;
      state.visualSource = built.source;
      state.buildPromise = null;
      window.__farmLog?.(`[npc-held-v4] ${state.walker.rec.name || state.walker.rec.id}: ARMED ${loadout.toolKey}, ${loadout.stance}, mastery ${loadout.mastery}/5, verdigris ${Math.round(loadout.verdigris * 100)}%, visual=${built.source}`, 'combat');
      updateState(state);
      return holder;
    })().catch(error => {
      state.buildPromise = null;
      window.__farmLog?.(`[npc-held-v4] ${state.walker?.rec?.id}: weapon build failed: ${error?.message || error}`, 'warn');
      return null;
    });
    return state.buildPromise;
  }

  function disposeObject(state, root) {
    root?.traverse?.(node => {
      node.geometry?.dispose?.();
      const materials = Array.isArray(node.material) ? node.material : (node.material ? [node.material] : []);
      for (const material of materials) {
        if (state.ownedTextures.has(material?.map)) material.map.dispose?.(); // Never dispose the shared factory's global base texture.
        material?.dispose?.();
      }
    });
    for (const texture of state.ownedTextures) texture?.dispose?.();
    state.ownedTextures.clear();
  }

  // A walker in another area is in a scene nobody is looking at, so its
  // held-item pose, body yaw and hand claims are pure presentation cost.
  // Cutscene actors are always posed. The watchman holder lives in the
  // walker's scene (not under the walker), so hide it rather than leave it
  // floating where the walker last stood.
  function walkerOffscreen(state) {
    const area = window.GridTileAccessors?.getCurrentArea?.();
    if (!area || cinematicWalkers.has(state.walker)) return false;
    return !!state.walker?.area && state.walker.area !== area;
  }

  // A watchman holds its weapon in the Light/Heavy idle stance, so it rests at the stance's idle body sink like the player and enemies
  // (js/actor-body-sink.js). The NPC's body is its floor-anchored rig root, scaled by the species rig scale, which the legs live under.
  function applyWatchmanSink(state, walker, pose) {
    const sink = window.ActorBodySink;
    if (!sink?.enabled() || !walker?.legs) return;
    if (!state.sinkActor) {
      const rigRoot = walker.root?.getObjectByName?.('npc_character_rig_root');
      if (!rigRoot) return;
      state.sinkActor = { legs: walker.legs, lower: [{ obj: rigRoot, factor: () => rigRoot.scale?.y || 1 }] };
    }
    sink.apply(state.sinkActor, window.SharedAttackPose?.idleBodySinkPct?.() ?? 0, Number(pose?.bodyYaw) || 0, false);
  }

  function releaseKurrayaStation(state) {
    const holder = state.kurrayaHolder; // The particular stage prop whose hand claims belong to this walker.
    if (!holder) return;
    const data = avatarRootFor(state.walker)?.userData; // Never clear another actor's held equipment.
    if (data?.proceduralHandToolHolder === holder) {
      delete data.proceduralHandToolHolder;
      delete data.proceduralHandToolKey;
      delete data.proceduralHandGripContext;
      delete data.proceduralHandFreeRightPose;
    }
    state.walker?.legs?.setStanceDrop?.(0, false); // Stop applying the transient Kurraya body sink after performance ends.
    state.kurrayaHolder = null;
  }

  function updateKurrayaStation(state, walker) {
    const action = window.HeldActionAnimations?.kurrayaPlayNote; // Shared Attack Editor animation owns the instrument, free hand, arms and knees.
    const instrument = window.KurrayaInstrument; // Its clock is started by sounded-note from this NPC's audio iframe.
    const three = T();
    if (!action?.poses?.neutral || !instrument?.npcNotePose || !three || !walker?.stationToolMesh?.userData?.kurrayaAssembly) return false;
    let holder = walker.stationToolMesh; // The two-plane assembly already contains its baked resting tilt.
    if (!holder.userData.npcKurrayaHolder) {
      const parent = holder.parent; // Same parent/child split as player heldItemHolder + its Kurraya sprite assembly.
      if (!parent) return false;
      const wrapper = new three.Group(); // Authoring moves the holder, never overwrites the sprite's own tilt.
      wrapper.name = 'npc_kurraya_authored_holder';
      wrapper.userData.kurrayaAssembly = true;
      wrapper.userData.npcKurrayaHolder = true;
      parent.add(wrapper);
      wrapper.add(holder);
      holder.position.set(0, 0, 0); // The former station offset belongs to the new authored holder, not to its baked-tilt visual child.
      holder.scale.setScalar(1); // The game previously applied 0.85 to the naked assembly; retaining it would double-scale the authored holder.
      walker.stationToolMesh = holder = wrapper; // Existing per-NPC sound-note relay keeps working.
    }
    const noteAt = performance.now(); // One frame's note timestamp is shared by holder, free right hand and body.
    const noteProgress = instrument.npcNoteProgress(walker.stationKurrayaTwitch, noteAt); // Never sample the plucking hand at a later moment than the instrument.
    const pose = instrument.npcNotePose(walker.stationKurrayaTwitch, noteAt); // Same Neutral/Windup/Strike interpolation as the player.
    const performer = avatarRootFor(walker), performerData = performer?.userData; // Same body identity the hand driver uses.
    const scale = Math.max(0.01, instrument.bodyScale(action.poses.neutral, performerData?.speciesId || walker?.rec?.appearance?.speciesId || walker?.rec?.species,
      performerData?.gender || walker?.rec?.appearance?.gender || walker?.rec?.gender || 'male', Number(performerData?.proceduralHandRigScaleY) || null, holder.parent));
    if (!pose || !setHolderPose(state, holder, pose, 'kurraya', scale)) return false;
    holder.userData.kurrayaPose = pose; // The plucking hand is placed against this same note frame (KurrayaInstrument.pluckHandWorld).
    if (pose.posteriorRelative) instrument.placeFromPosterior(holder, performer, pose, walker.legs?.standingPosteriorY); // Same hip origin as the player.
    else instrument.hangFromShoulders(holder, performer, pose); // Same height below the shoulders as the player.
    holder.scale.setScalar(scale); // Neutral owns the visual scale across the whole note.
    const avatar = performer; // The existing procedural hand driver handles grip, elbow and free plucking hand at render time.
    if (avatar) {
      avatar.userData ||= {};
      avatar.userData.proceduralHandToolKey = 'kurraya';
      avatar.userData.proceduralHandToolHolder = holder;
      avatar.userData.proceduralHandGripContext = 'melee';
      avatar.userData.proceduralHandFreeRightPose = grips()?.sampleFreeRightHand?.(
        action.poses, action, noteProgress, action.sequence
      ) || null;
    }
    walker.legs?.setStanceYawDeg?.(Number(pose.bodyYaw) || 0); // The same authored torso direction as player performance.
    walker.legs?.setStanceDrop?.(Math.max(0, Number(pose.bodySink) || 0) / 100 * (walker.legs.modelHeight || 0), true); // Same 3% strike bend.
    releaseClaims(walker); // Final hand poses belong to the common render-time hand driver.
    state.kurrayaHolder = holder;
    state.mode = 'station-kurraya-authored';
    state.key = 'kurraya';
    state.activity = null;
    state.handsAttached = !!rigFor(walker);
    return true;
  }

  function updateState(state) {
    const walker = state.walker;
    state.lastUpdateAt = performance.now();
    if (walkerOffscreen(state)) {
      if (state.holder) state.holder.visible = false;
      state.offscreen = true;
      return;
    }
    state.offscreen = false;
    const loadout = watchmanLoadoutFor(walker);
    if (loadout) {
      releaseKurrayaStation(state); // Duty changes restore the watchman's original grip and body stance.
      const parent = walker?.root?.parent;
      if (!state.holder) { buildWatchman(state, loadout); releaseClaims(walker); state.mode = 'watchman-loading'; return; }
      if (parent && state.holder.parent !== parent) parent.add(state.holder);
      if (loadout.tribalGuard) window.TribalGreatCamps?.guardAim?.(walker);
      const pose = watchmanPose(loadout);
      if (pose) setHolderPose(state, state.holder, pose, loadout.toolKey);
      applyWatchmanSink(state, walker, pose);
      state.holder.visible = walker?.root?.visible !== false;
      applyGripScale(state.holder.userData?.npcGripVisualV4, loadout.toolKey, walker);
      state.handsAttached = attachPrimaryHand(walker, state.holder, loadout.toolKey, `watchman:${loadout.toolKey}`);
      attachOffhandIdle(state, walker, state.holder, loadout.toolKey, pose); // The free hand holds an invisible tool at the dual-wield offhand pose.
      state.mode = 'watchman'; state.key = loadout.toolKey; state.loadout = loadout;
      return;
    }

    state.loadout = null;
    if (state.sinkActor) window.ActorBodySink?.release(state.sinkActor); // Off watch: stand up again.
    if (state.holder) state.holder.visible = false; // An existing outdoor holder must disappear immediately on interior entry.
    const target = walker?.currentScheduleTarget || null;
    const key = normalizeToolKey(target?.toolKey || walker?.stationToolKey);
    if (key === 'kurraya' && updateKurrayaStation(state, walker)) return; // The authored note path takes priority over generic station swings.
    releaseKurrayaStation(state); // Leaving the stage relinquishes only the Kurraya's pose ownership.
    if (!key || key === 'kurraya' || !walker?.stationToolMesh) {
      clearBodyYaw(state);
      releaseClaims(walker);
      state.mode = null; state.key = null; state.handsAttached = false;
      return;
    }
    if (walker.stationToolMesh.userData?.hobunjiHeldPortraitOwner !== walker.root) {
      walker.stationToolMesh.userData ||= {};
      walker.stationToolMesh.userData.hobunjiHeldPortraitOwner = walker.root; // Station tools also live outside the portrait hierarchy on some maps.
    }
    stationVisual(walker.stationToolMesh, key, walker);
    const activity = target?.toolActivity && window.ToolActivityStages?.ACTIVITIES?.[target.toolActivity] ? target.toolActivity : null;
    if (activity) {
      // Chop / mine / dig / fish: the player's own stage timeline and pose math (js/tool-activity-stages.js).
      const now = performance.now();
      if (state.activity !== activity) { state.activity = activity; state.activityClockS = 0; state.activityAt = now; }
      state.activityClockS += Math.min(0.1, Math.max(0, (now - state.activityAt) / 1000));
      state.activityAt = now;
      const pose = window.ToolActivityStages.poseAt(activity, state.activityClockS, activityPose, Number(target.toolSpeed) || 1);
      if (pose) {
        setHolderPose(state, walker.stationToolMesh, pose, key);
        const plane = walker.stationToolMesh.userData?.toolPlane;
        if (plane) plane.rotation.z = pose.sweep ? -Math.PI / 2 : 0; // Same sweep-blade twist the player's updateToolMesh applies.
        const visual = walker.stationToolMesh.userData?.npcGripVisualV4;
        if (visual) visual.scale.x = Math.abs(visual.scale.x) * (pose.dirSign < 0 ? -1 : 1); // Backhand mirrors the whole tool.
        state.mode = `station-${activity}`;
        state.handsAttached = attachPrimaryHand(walker, walker.stationToolMesh, key, `station:${activity}`);
        state.key = key;
        return;
      }
    } else state.activity = null;
    if (key === 'hoe') {
      const interval = Math.max(.2, Number(target?.toolIntervalSec) || 2);
      const actionTime = Math.max(0, Number(walker.stationToolT) || 0);
      const duration = Math.min(interval, HOE_SWING_S);
      const progress = actionTime <= duration ? actionTime / Math.max(.0001, duration) : 1;
      setHolderPose(state, walker.stationToolMesh, hoePose(progress), key);
      state.mode = 'station-hoe';
      state.handsAttached = attachPrimaryHand(walker, walker.stationToolMesh, key, 'station:hoe');
      if (!loggedHoe.has(walker) && state.handsAttached) {
        loggedHoe.add(walker);
        window.__farmLog?.(`[npc-held-v4] ${walker.rec?.name || walker.rec?.id}: HOE HAND CLAIMED and following player-style socket/body-yaw`, 'combat');
      }
    } else {
      clearBodyYaw(state);
      state.mode = 'station-tool';
      state.handsAttached = attachPrimaryHand(walker, walker.stationToolMesh, key, `station:${key}`);
    }
    state.key = key;
  }

  function wrapWalker(walker) {
    if (!walker || typeof walker.update !== 'function') return null;
    const prior = stateByWalker.get(walker);
    if (prior) return prior;
    const original = walker.update;
    const state = {
      walker, original, wrapped: null, holder: null, buildPromise: null, buildGeneration: 0,
      mode: null, key: null, loadout: null, handsAttached: false, lastUpdateAt: null,
      bodyYaw: null, kurrayaHolder: null, visualSource: null, ownedTextures: new Set(), disposed: false,
    };
    state.wrapped = function npcHeldV4WalkerUpdate(...args) {
      const result = original.apply(this, args);
      if (!state.disposed) updateState(state); // The original update may retire this walker from the roster before returning.
      return result;
    };
    walker.update = state.wrapped;
    stateByWalker.set(walker, state);
    states.add(state);
    const loadout = watchmanLoadoutFor(walker);
    if (loadout) buildWatchman(state, loadout);
    return state;
  }

  function disposeState(state) {
    if (!state || state.disposed) return;
    state.disposed = true;
    releaseKurrayaStation(state); // Despawning and rig replacement must not leave a Kurraya claiming the NPC's hands.
    state.buildGeneration++;
    releaseClaims(state.walker);
    disposeBodyYawWrapper(state);
    if (state.walker?.update === state.wrapped) state.walker.update = state.original;
    if (state.holder) { state.holder.parent?.remove?.(state.holder); disposeObject(state, state.holder); state.holder = null; }
    states.delete(state);
    if (stateByWalker.get(state.walker) === state) stateByWalker.delete(state.walker); // Allow a removed walker to be readopted.
  }

  const cinematicWalkers = new Set(); // Temporary director actors share town loadouts and cadence, but survive normal schedule rescans until detached.
  function scan() {
    installDebug();
    const walkers = [...liveWalkers(), ...cinematicWalkers];
    const live = new Set(walkers); // Empty rosters must release former equipment owners too.
    for (const walker of live) wrapWalker(walker);
    for (const state of [...states]) if (!live.has(state.walker)) disposeState(state);
  }

  function snapshot(npcId = null) {
    const rows = [];
    for (const state of states) {
      const walker = state.walker;
      if (npcId && walker?.rec?.id !== npcId) continue;
      const loadout = watchmanLoadoutFor(walker), rig = rigFor(walker), claims = rig ? claimedRigs.get(rig) : null;
      rows.push({
        version: VERSION,
        id: walker?.rec?.id || null,
        name: walker?.rec?.name || null,
        mode: state.mode,
        toolKey: loadout?.toolKey || state.key,
        stance: loadout?.stance || (state.key === 'hoe' ? 'hoeTool' : null),
        mastery: loadout?.mastery ?? null,
        verdigris: loadout?.verdigris ?? null,
        holderReady: loadout ? !!state.holder : !!walker?.stationToolMesh,
        holderVisible: state.holder?.visible ?? null,
        rigReady: !!rig,
        handsAttached: !!state.handsAttached,
        npcKurrayaAuthored: state.mode === 'station-kurraya-authored', // Mobile inspector reports the full authored note path.
        npcKurrayaNoteProgress: state.kurrayaHolder ? (window.KurrayaInstrument?.npcNoteProgress?.(walker.stationKurrayaTwitch) ?? null) : null,
        rightHandOwner: claims?.right || null,
        leftHandOwner: claims?.left || null,
        secondaryGripActive: false,
        bodyYawDeg: state.bodyYaw?.yawDeg ?? 0,
        bodyYawSeparated: !!state.bodyYaw,
        visualSource: state.visualSource,
        sharedPlaneFactoryReady: !!sharedToolFactory(),
        walkerState: walker?.state || null,
        offscreen: !!state.offscreen,
        area: walker?.area || null,
        cinematicPose: walker?._cinematicPose || null,
        posteriorY: walker?.legs?.standingPosteriorY ?? null,
        actorRootY: walker?.root?.position?.y ?? null,
        seatedLegs: walker?.legs?.getSeatedPoseDebug?.() || null,
        latestChange: 'Indoor patrol weapons holstered; office diagnostics include anatomical hip, root height and seated IK.',
        lastUpdateAgeMs: state.lastUpdateAt == null ? null : Math.max(0, Math.round(performance.now() - state.lastUpdateAt)),
      });
    }
    return npcId ? (rows[0] || null) : rows;
  }

  function installDebug() {
    if (!window.__farmDebugTools) return;
    window.__farmDebugTools.npcHeldEquipmentSnapshot = snapshot;
    window.__farmDebugTools.rescanNpcHeldEquipment = () => { scan(); return snapshot(); };
  }

  installBanditDepsCapture();
  window.NpcHeldEquipment = {
    version: VERSION,
    liveWalkers,
    registerWalker: wrapWalker, // Called by the existing collision-aware roster owner.
    unregisterWalker(walker) { if (!cinematicWalkers.has(walker)) disposeState(stateByWalker.get(walker)); },
    poseHand,
    handQuaternion,
    releaseScriptedHands: releaseClaims,
    getWorldHolder: walker => stateByWalker.get(walker)?.holder || null, // Swim presentation follows the live scene-sibling watchman weapon.
    async attachCutsceneWalker(walker) { cinematicWalkers.add(walker); const state = wrapWalker(walker); const loadout = watchmanLoadoutFor(walker); if (state && loadout) await buildWatchman(state, loadout); },
    updateCutsceneWalker(walker) { const state = stateByWalker.get(walker); if (state) updateState(state); },
    detachCutsceneWalker(walker) { cinematicWalkers.delete(walker); const state = stateByWalker.get(walker); if (state) { disposeState(state); stateByWalker.delete(walker); } },
    debugSnapshot: snapshot,
    rescan() { scan(); return snapshot(); },
  };

  scan();
  scanTimer = window.setInterval(scan, SCAN_MS);
  window.__farmLog?.('[npc-held-v4] installed: player-parity body yaw, primary-hand idle grips, shared tool-plane factory capture', 'combat');
})();
