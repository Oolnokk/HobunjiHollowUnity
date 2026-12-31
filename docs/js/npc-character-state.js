// NPC runtime state adapter for reusable action locks and alcohol impairment.
//
// This module owns the visual blackout pose and the common "hold this NPC in
// place" behavior. game.js supplies scene-specific surface/schedule readers at
// its update choke point and otherwise treats the state as opaque.
(() => {
  'use strict';

  const participantId = npcId => `npc:${npcId || 'unknown'}`;

  function attachAlcoholPose(THREE, root, avatarGroup, npcId) {
    if (!THREE || !root || !avatarGroup) return null;
    const poseGroup = new THREE.Group();
    poseGroup.name = `${npcId || 'npc'}_alcohol_pose`;
    root.add(poseGroup);
    poseGroup.add(avatarGroup);
    return poseGroup;
  }

  function movementSpeedMultiplier(npcId) {
    return (window.HobunjiDrunkGameplayBridge?.npcSpeedMultiplier?.(npcId) ?? 1)
      * (window.NpcYawnRest?.movementMultiplier?.(npcId) ?? 1); // Combines drunkenness with the 75% five-second yawn slowdown.
  }

  const RUN_LEAN_OWNER = 'npc-run-lean'; // The dedicated portrait pivot receives only this named gait contribution.
  const BLACKOUT_OWNER = 'npc-blackout'; // Body drop and roll are independent of yawn, drunken sway and paired poses.

  function clearRunLean(walker) {
    const prior = walker?._npcRunLeanContribution;
    const pivot = prior?.pivot || walker?._npcRunLeanPivot;
    if (!pivot || (!prior?.applied && !walker._npcRunLeanActive)) return;
    const compositor = window.ActorRigCompositor;
    if (compositor) compositor.clear(pivot, RUN_LEAN_OWNER);
    else pivot.quaternion?.identity?.(); // Standalone legacy fixtures.
    if (prior) prior.applied = false;
    walker._npcRunLeanActive = false;
  }

  function setRunLean(walker, pitch, heading) {
    const pivot = walker?._npcRunLeanPivot;
    if (!pivot?.quaternion || !(pitch > 0.0001) || !Number.isFinite(heading)) { clearRunLean(walker); return false; }
    const compositor = window.ActorRigCompositor;
    const sinHalf = Math.sin(pitch * 0.5); // Same gait-derived local direction and half-angle as the native solver.
    const x = Math.cos(heading) * sinHalf, z = -Math.sin(heading) * sinHalf, w = Math.cos(pitch * 0.5);
    if (compositor) {
      if (!compositor.canWriteSolvedTransform(pivot, 'quaternion')) return false;
      let pose = walker._npcRunLeanContribution;
      if (pose?.pivot !== pivot) {
        clearRunLean(walker);
        pose = walker._npcRunLeanContribution = { pivot, delta: pivot.quaternion.clone(), applied: false }; // Allocated once per live visual pivot.
      }
      pose.delta.set(x, 0, z, w);
      pose.applied = compositor.setQuaternion(pivot, RUN_LEAN_OWNER, pose.delta);
      walker._npcRunLeanActive = pose.applied;
    } else {
      pivot.quaternion.set(x, 0, z, w);
      walker._npcRunLeanActive = true;
    }
    return walker._npcRunLeanActive;
  }

  function setBlackoutPose(walker, active) {
    const poseGroup = walker?.alcoholPoseGroup;
    if (!poseGroup) return;
    const avatarHeight = Number(walker.avatarHeight) || 1;
    const compositor = window.ActorRigCompositor;
    if (compositor) {
      let old = walker._npcBlackoutContribution;
      if (old && (old.group !== poseGroup || !active)) {
        compositor.clear(old.group, BLACKOUT_OWNER);
        walker._npcBlackoutContribution = old = null;
      }
      if (active && (!old || old.height !== avatarHeight)) {
        if (compositor.canWriteSolvedTransform(poseGroup, 'quaternion') && compositor.canWriteSolvedTransform(poseGroup, 'position')) {
          compositor.setAxis(poseGroup, BLACKOUT_OWNER, 'rotation', 'z', -Math.PI / 2);
          compositor.setPosition(poseGroup, BLACKOUT_OWNER, { x: -avatarHeight * 0.5, y: Math.max(0.035, avatarHeight * 0.06), z: 0 });
          walker._npcBlackoutContribution = { group: poseGroup, height: avatarHeight }; // No recomposition for unchanged blackouts or idle NPCs.
        }
      }
    } else {
      poseGroup.rotation.z = active ? -Math.PI / 2 : 0;
      poseGroup.position.x = active ? -avatarHeight * 0.5 : 0;
      poseGroup.position.y = active ? Math.max(0.035, avatarHeight * 0.06) : 0;
    }
    if (walker.legs?.group) walker.legs.group.visible = !active;
  }

  function holdAtCurrentSurface(walker, dt, options, poseLocked = false) {
    const root = walker.root;
    const kissNeedsKnees = window.SpouseKissMotion?.isPartner?.(walker) === true; // Spouse kisses explicitly refresh their real IK before the paired solver bends both knees.
    // A movement-only hold (a drink, a chore lock) must not stand a seated NPC up: keep the seat pose and its height.
    const seat = !kissNeedsKnees && walker._seatedStationKey ? walker._seatedPose : null;
    if (seat) { if (!poseLocked) walker.legs?.update?.(dt, 0, false, seat); }
    else if (!poseLocked || kissNeedsKnees) walker.legs?.update?.(dt, 0, !kissNeedsKnees); // Other exclusive pose owners keep their own authored legs; ordinary movement-only holds still show a neutral stance.
    walker._legsPrevX = root.position.x;
    walker._legsPrevZ = root.position.z;
    walker._moveSpeedTiles = 0;
    if (walker.currentScheduleTarget === undefined) {
      walker.currentScheduleTarget = options.resolveScheduleTarget?.(walker.rec) || null; // Standalone walkers without a game-loop decision keep their schedule fallback.
    } // Live walkers already resolved/normalized their sleep or seat pose before movement locks; do not overwrite it.
    // Tracked footing is only a step-up ceiling in the area (and near the
    // XZ) it was sampled in; after a transfer it would import the old
    // area's height into this one.
    const tracked = walker._npcFootingArea === walker.area && Number.isFinite(walker._npcFootingY)
      && Math.hypot(root.position.x - walker._npcFootingX, root.position.z - walker._npcFootingZ) <= 1;
    const ceiling = tracked ? walker._npcFootingY
      : walker._npcFootingArea && walker._npcFootingArea !== walker.area ? undefined // Proven stale area: placement resolve, never the old height.
      : root.position.y; // Never tracked (or teleported in-area): the placed root is the ceiling, as before.
    const groundY = options.surfaceY?.(walker.area, root.position.x, root.position.z, ceiling); // Actual XZ: a locked NPC beside a deck must not float to its tile centre's height.
    if (Number.isFinite(groundY)) { walker._npcFootingY = groundY; walker._npcFootingX = root.position.x; walker._npcFootingZ = root.position.z; walker._npcFootingArea = walker.area; }
    if (!Number.isFinite(groundY)) return;
    if (!poseLocked && !seat) root.position.y += (groundY - root.position.y) * (1 - Math.exp(-13.4 * dt)); // Exclusive paired choreography owns the actual hop/bow elevation, not the ordinary NPC ground follower.
    if (walker.groundShadow) {
      walker.groundShadow.position.y = groundY - root.position.y + (Number(options.shadowSurfaceOffset?.()) || 0);
    }
  }

  function update(walker, dt, options = {}) {
    if (!walker?.root) return false;
    const npcId = walker.rec?.id;
    const locks = window.CharacterActionLocks;
    const movementLocked = locks?.isLocked?.(participantId(npcId), 'movement') || false;
    const poseLocked = locks?.isLocked?.(participantId(npcId), 'pose') || false; // Paired-actor pose owner must keep its root height and run-lean pivot through ordinary NPC hold logic.
    const toolsLocked = locks?.isLocked?.(participantId(npcId), 'tools') || false;
    if (walker.stationToolMesh) walker.stationToolMesh.visible = !toolsLocked;

    // Lock handling intentionally precedes blackout presentation. If a drink
    // reaches zero sobriety at its strike frame, the authored drink pose can
    // finish before the NPC falls prone.
    if (movementLocked) {
      if (!poseLocked) {
        clearRunLean(walker); // Ordinary non-paired movement locks clear only their stale sprint contribution.
      } // During a paired pose, retain the old run-lean flag: its reset must happen on the first unlocked idle frame, not be lost forever.
      holdAtCurrentSurface(walker, dt, options, poseLocked);
      return true;
    }

    const blackedOut = window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(npcId) || false;
    setBlackoutPose(walker, blackedOut);
    if (blackedOut) {
      clearRunLean(walker); // Blackout rotation owns the whole portrait, never compose a sprint pitch.
      walker._seatedStationKey = null; // They slide off the seat.
      holdAtCurrentSurface(walker, dt, options);
      walker.state = 'alcohol-blackout';
      return true;
    }
    if (walker.state === 'alcohol-blackout') walker.resetRouteState?.();
    return false;
  }

  const api = Object.freeze({ participantId, attachAlcoholPose, movementSpeedMultiplier, setRunLean, clearRunLean, update });
  window.NpcCharacterState = api;
})();
