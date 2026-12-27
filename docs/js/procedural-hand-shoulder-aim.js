// Hand-only proximal arm targeting. Painted arm sprites remain untouched.
//
// Shoulder targets come from attachment-rig profiles when present. Legacy manually
// authored 200x200 points and portrait-hand-shoulder-scan.js remain fallbacks.
// The hand socket/origin IS the wrist. The authored hand GLBs point fingers local -Y,
// so the wrist/proximal side is local +Y. That axis targets the pose-authored elbow.
// For a grip, read the rendered anatomical basis without changing the model alignment.
// The correction may rotate only around two HAND-LOCAL hinges:
// local X (grip axis) and local -Z (directed palm-normal axis). There is deliberately no local-Y
// shoulder hinge. Per-pose weights come from hand-shoulder-pose-runtime.js.
(function (global) {
  'use strict';
  // Hand sockets are built once per rig and never re-parented; a recursive getObjectByName per call
  // (several per rig per frame) showed up in large-fight profiles. Cache per rig group, re-validated.
  const handSocketCache = new WeakMap();
  function cachedHandSocket(group, side) {
    if (!group) return null;
    let sides = handSocketCache.get(group);
    const hit = sides?.[side];
    if (hit) {
      let node = hit.parent;
      while (node && node !== group) node = node.parent;
      if (node === group) return hit;
    }
    const found = group.getObjectByName?.(`${side}_hand_socket`) || null;
    if (found) { if (!sides) handSocketCache.set(group, sides = {}); sides[side] = found; }
    return found;
  }


  const hands = global.ProceduralHandAttachments;
  const scanner = global.PortraitHandShoulderScan;
  const points = global.HobunjiHandShoulderPoints;
  const poseRuntime = global.HobunjiHandShoulderPoseRuntime;
  if (!hands?.attach || hands.attach.__hobunjiShoulderAimWrapped) return;

  const originalAttach = hands.attach.bind(hands);
  const activeGuideControllers = new Set(); // Lets the Attack Editor toggle paper-arm guides on already-created hand rigs.
  let paperArmGuideVisible = false; // Editor-only x-ray guide state; gameplay leaves this false.

  function clamp01(value) { return Math.max(0, Math.min(1, Number(value) || 0)); }
  function clampUnit(value) { return Math.max(-1, Math.min(1, Number(value) || 0)); }

  // Parrot arm from the hand: hand → bone (boneLength) → elbow → bicep → shoulder. The bicep is a tape
  // measure: zero by default, as long as it needs to be. Writes the elbow into out and returns true when
  // the arm is straight: the shoulder is at least one bone away, so the elbow lies boneLength along the
  // hand→shoulder line and the bicep spans the rest. Closer than that the bone is too long: the elbow
  // swings off the line toward pole (a direction; only its part across the line counts), level with the
  // shoulder along it, so the bicep runs straight across, sqrt(bone² − distance²), and grows from zero as
  // the hand closes in.
  function solveTwoBoneElbow(hand, shoulder, boneLength, pole, out) {
    const dx = shoulder.x - hand.x, dy = shoulder.y - hand.y, dz = shoulder.z - hand.z;
    const distance = Math.hypot(dx, dy, dz);
    if (!(distance > 1e-8)) { out.copy(hand); return true; }
    const ux = dx / distance, uy = dy / distance, uz = dz / distance;
    if (distance >= boneLength) { out.set(hand.x + ux * boneLength, hand.y + uy * boneLength, hand.z + uz * boneLength); return true; }
    const across = (px, py, pz) => { const d = px * ux + py * uy + pz * uz; return [px - ux * d, py - uy * d, pz - uz * d]; };
    let n = across(pole?.x || 0, pole?.y || 0, pole?.z || 0);
    if (Math.hypot(...n) < 1e-5) n = across(0, 0, -1);
    if (Math.hypot(...n) < 1e-5) n = across(1, 0, 0);
    const nl = Math.hypot(...n), bicep = Math.sqrt(Math.max(0, boneLength * boneLength - distance * distance));
    out.set(shoulder.x + n[0] / nl * bicep, shoulder.y + n[1] / nl * bicep, shoulder.z + n[2] / nl * bicep);
    return false;
  }

  // Pure hand-local decomposition used by runtime and regression tests.
  // Starting from proximal +Y: rotate around +X to match Z, then around the
  // directed palm normal -Z to match X/Y. Because the axis is -Z, the second
  // angle is atan2(+X, Y); using atan2(-X, Y) would mirror the correction.
  function solveLocalHingeAngles(direction = {}) {
    const x = Number(direction.x) || 0;
    const y = Number(direction.y) || 0;
    const z = Number(direction.z) || 0;
    return {
      grip: Math.atan2(z, Math.hypot(x, y)),
      palmNormal: Math.atan2(x, y),
    };
  }

  // The same two hinges for a hand-local bone that is not +Y: grip (about +X) first, then palm normal
  // (about -Z), so that palmNormal(p) * grip(g) * bone = direction. For bone = +Y this is exactly
  // solveLocalHingeAngles. Grip takes the root nearest zero; if the target's Z is out of the bone's reach
  // the grip saturates and the palm hinge still points the rest. applyGrip=false keeps grip at 0.
  function wrapAngle(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
  function solveLocalHingeAnglesForAxis(bone = {}, direction = {}, applyGrip = true) {
    const bx = Number(bone.x) || 0, by = Number(bone.y) || 0, bz = Number(bone.z) || 0;
    const tx = Number(direction.x) || 0, ty = Number(direction.y) || 0, tz = Number(direction.z) || 0;
    let grip = 0;
    const r = Math.hypot(by, bz);
    if (applyGrip && r > 1e-9) {
      const phi = Math.atan2(bz, by), s = Math.asin(clampUnit(tz / r));
      const a = wrapAngle(s - phi), b = wrapAngle(Math.PI - s - phi);
      grip = Math.abs(a) <= Math.abs(b) ? a : b;
    }
    const y1 = by * Math.cos(grip) - bz * Math.sin(grip);
    return { grip, palmNormal: wrapAngle(Math.atan2(tx, ty) - Math.atan2(bx, y1)) };
  }

  // Approximate adult wrist limits in the generic hand frame, radians.
  // Fingers extend -Y and flex toward the palm (-Z), so the forearm direction in the flexed hand frame has negative Z.
  const WRIST_FLEXION = 80 * Math.PI / 180;
  const WRIST_EXTENSION = 70 * Math.PI / 180;
  const WRIST_RADIAL = 20 * Math.PI / 180;
  const WRIST_ULNAR = 35 * Math.PI / 180;

  function wristHingeLeeway(grip, palmNormal, side, out) {
    // Left/right generic hand frames mirror their thumbward deviation.
    const sign = side === 'left' ? -1 : 1;
    out.grip = Math.max(-WRIST_FLEXION, Math.min(WRIST_EXTENSION, grip));
    out.palmNormal = sign * Math.max(-WRIST_RADIAL, Math.min(WRIST_ULNAR, sign * palmNormal));
    return out;
  }

  function installShoulderAim(THREE, rig, options = {}) {
    const avatarRoot = options.avatarRoot || rig?.avatarRoot || null;
    const parent = rig?.parent || avatarRoot?.parent || null;
    if (!avatarRoot || !parent) return rig;

    const modelWidth = Number(avatarRoot.userData?.portraitModelWidth) || Number(options.modelHeight) || 0.9;
    const modelHeight = Number(avatarRoot.userData?.portraitModelHeight) || Number(options.modelHeight) || 0.9;
    const placementRatio = Number(avatarRoot.userData?.portraitVerticalPlacementRatio);
    const assemblyY = ((Number.isFinite(placementRatio) ? placementRatio : 0.5) - 0.5) * modelHeight;
    const sourceCanvas = options.sourceCanvas || avatarRoot.userData?.sourceCanvas || null;

    const shoulderAvatar = {};
    const shoulderSource = { left: 'pending', right: 'pending' };
    const localWristProximalAxis = new THREE.Vector3(0, 1, 0); // Real GLB convention: fingers are local -Y, so +Y points from wrist back up the forearm.
    const localPalmToCapAxis = new THREE.Vector3(); // Parrot only: the socket→proximal-cap bone in the hinge frame (see aimSide).
    const inverseBasisScratch = new THREE.Quaternion();
    const socketToCap = new THREE.Vector3(); // Parrot only: socket→cap in the socket's pre-rotation frame (length = bone length).
    const socketFrameFix = new THREE.Matrix3(); // Linear part the socket's matrix adds on top of position/quaternion/scale (part-scale axes).
    const socketFrameFixInverse = new THREE.Matrix3();
    const socketFrameScratch = new THREE.Matrix3();
    const socketComposeScratch = new THREE.Matrix4();
    const zeroPosition = new THREE.Vector3();
    const parrotDirection = new THREE.Vector3();
    const parrotPole = new THREE.Vector3();
    const parrotAimPoint = new THREE.Vector3();
    const parrotElbowBySide = { left: new THREE.Vector3(), right: new THREE.Vector3() };
    const parrotElbowValid = { left: false, right: false };
    const wingBack = { x: 0, y: 0, z: -1 }; // Far side of the portrait plane in socket-parent space: where the wing end must sit relative to the shoulder target.
    const wingWhiskerCtx = { left: { root: null, restBone: 0, distance: 0 }, right: { root: null, restBone: 0, distance: 0 } }; // Wing shape-key driver context (js/wing-portrait-whisker.js).
    const localGripAxis = new THREE.Vector3(1, 0, 0); // Across the grasp; first allowed proximal-target hinge.
    const localPalmNormalAxis = new THREE.Vector3(0, 0, -1); // Authored source palms face away from camera, so the directed palm normal is local -Z.
    const shoulderWorld = new THREE.Vector3();
    const shoulderParent = new THREE.Vector3();
    const targetDirection = new THREE.Vector3();
    const localTargetDirection = new THREE.Vector3();
    const aimedWristAxis = new THREE.Vector3();
    const inverseAuthoredQuaternion = new THREE.Quaternion();
    const wristBasis = new THREE.Quaternion(); // Socket-to-anatomical frame of the gripped visual.
    const inverseWristBasis = new THREE.Quaternion(); // Maps the hand-local correction back to the socket.
    const anatomicalOutput = new THREE.Quaternion(); // Used for visible wrist-angle diagnostics.
    const gripCorrectionQuaternion = new THREE.Quaternion();
    const palmNormalCorrectionQuaternion = new THREE.Quaternion();
    const localCorrectionQuaternion = new THREE.Quaternion();
    const wristLeeway = { grip: 0, palmNormal: 0 }; // Reused angular bounds for either hand.
    const wristLeewayInverse = new THREE.Quaternion(); // Removes permitted palm deviation from the full target rotation.
    const authoredQuaternion = new THREE.Quaternion();
    const outputQuaternion = new THREE.Quaternion();
    const guideSpan = new THREE.Vector3(); // Reused by the optional paper-arm preview.
    const guideBend = new THREE.Vector3(); // Reused elbow bend direction for the optional paper-arm preview.
    const guideMidpoint = new THREE.Vector3(); // Reused midpoint between shoulder and wrist for the paper-arm preview.
    const guideElbow = new THREE.Vector3(); // Reused computed elbow position for the paper-arm preview.
    const guideDirection = new THREE.Vector3(); // Reused segment direction when orienting paper strips.
    const guideWristAxis = new THREE.Vector3(); // Endpoint of the actual solved proximal axis, editor guide only.
    const guideWristBasis = new THREE.Quaternion(); // Current calibrated hand basis for the guide.
    const guideLocalY = new THREE.Vector3(0, 1, 0); // Plane-strip length axis used by the paper-arm preview.
    const debugEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    const debugBySide = { left: null, right: null };
    // aimSide runs for every hand rig on every frame, but its detailed debug
    // record is only ever read through getDebug(). Successful solves write
    // their raw numbers into these preallocated per-side slots, and the
    // verbose debug object (toFixed/Euler conversions, ~a dozen nested
    // allocations) is built on demand from them instead of every frame.
    const makeAimDebugSnapshot = () => ({
      valid: false,
      weights: { grip: 0, palmNormal: 0 },
      source: null,
      shoulder: new THREE.Vector3(),
      wrist: new THREE.Vector3(),
      elbow: new THREE.Vector3(),
      diagnosticArmLength: null,
      upperArmLength: null,
      forearmLength: null,
      authoredPolylineLength: null,
      shoulderWristDistance: null,
      elbowSource: 'unknown',
      authoredElbowOffset: null,
      aimTarget: 'elbow',
      authoredQuaternion: new THREE.Quaternion(),
      targetDirectionLocal: new THREE.Vector3(),
      gripAngle: 0,
      palmNormalAngle: 0,
      appliedGripAngle: 0,
      appliedPalmNormalAngle: 0,
      residualRad: 0,
      authoredResidualRad: 0,
      aimedAxis: '+Y',
      aimedAxisLocal: new THREE.Vector3(0, 1, 0),
      frameFix: null, // Parrot only: the socket matrix's extra linear part, to compare the drawn bone.
      wristBasis: new THREE.Quaternion(),
      outputQuaternion: new THREE.Quaternion(),
    });
    const aimDebugSnapshotBySide = { left: makeAimDebugSnapshot(), right: makeAimDebugSnapshot() };
    // Read the last actual, portrait-bound shoulder solve. Preview tools must not
    // reset the pose to get a target, nor re-resolve a profile outside its wrapper.
    rig.copySolvedShoulderForPreview = (side, out) => {
      const snap = aimDebugSnapshotBySide[side];
      return snap?.valid && out ? out.copy(snap.shoulder) : null;
    };

    // Dimensionless length of the last solved retracting parrot bicep. Read by
    // camera-relative geometry without allocating a debug snapshot or re-solving IK.
    rig.retractingBicepRatio = side => {
      const snap = aimDebugSnapshotBySide[side];
      if (!snap?.valid || snap.aimedAxis !== 'palm-to-cap' ||
          !Number.isFinite(snap.upperArmLength) || !(snap.forearmLength > 0)) return null;
      return snap.upperArmLength / snap.forearmLength;
    };

    function aimDebugForSide(side) {
      const snap = aimDebugSnapshotBySide[side];
      if (!snap.valid) return debugBySide[side];
      const toDeg = THREE.MathUtils.radToDeg;
      return {
        weights: { ...snap.weights },
        applied: snap.weights.grip > 0 || snap.weights.palmNormal > 0,
        source: snap.source,
        shoulderDeformation: skinShoulderPixel[side]?.source || 'spine-curve', // 'skinned-shoulder-pixel' when it rides the portrait skin like a shoulder pet.
        shoulderPixel: skinShoulderPixel[side]?.x != null ? { x: skinShoulderPixel[side].x, y: skinShoulderPixel[side].y, depth: skinShoulderPixel[side].depth } : null,
        shoulder: { x: snap.shoulder.x, y: snap.shoulder.y, z: snap.shoulder.z },
        wrist: { x: snap.wrist.x, y: snap.wrist.y, z: snap.wrist.z },
        elbow: { x: snap.elbow.x, y: snap.elbow.y, z: snap.elbow.z },
        diagnosticArmLength: snap.diagnosticArmLength,
        upperArmLength: snap.upperArmLength,
        forearmLength: snap.forearmLength,
        authoredPolylineLength: snap.authoredPolylineLength,
        shoulderWristDistance: snap.shoulderWristDistance,
        elbowSource: snap.elbowSource,
        authoredElbowOffset: snap.authoredElbowOffset,
        aimTarget: snap.aimTarget || 'elbow', // 'arm-anchor' or 'generated-elbow' for parrot hands (see solveParrotArm).
        aimedAxis: snap.aimedAxis, // 'palm-to-cap' for loaded parrot hands, else '+Y'.
        calibrationOwnership: 'read-only-anatomical-basis',
        gripAttached: !freeSide[side],
        authoredResidualDeg: toDeg(snap.authoredResidualRad),
        anatomicalBasis: quaternionDebug(snap.wristBasis),
        authoredQuaternion: quaternionDebug(snap.authoredQuaternion),
        authoredDeg: eulerDebug(snap.authoredQuaternion),
        targetDirectionLocal: { x: snap.targetDirectionLocal.x, y: snap.targetDirectionLocal.y, z: snap.targetDirectionLocal.z },
        solvedLocalAnglesDeg: { grip: toDeg(snap.gripAngle), palmNormal: toDeg(snap.palmNormalAngle) },
        appliedLocalAnglesDeg: { grip: toDeg(snap.appliedGripAngle), palmNormal: toDeg(snap.appliedPalmNormalAngle) },
        residualDeg: toDeg(snap.residualRad),
        // Compare the actual current socket with the solved result to expose a late writer.
        currentResidualDeg: currentWristResidualDeg(side, snap),
        outputQuaternion: quaternionDebug(snap.outputQuaternion),
        outputDeg: eulerDebug(snap.outputQuaternion),
      };
    }
    function currentWristResidualDeg(side, snap) {
      const socket = socketFor(side);
      if (!socket) return null;
      anatomicalOutput.copy(socket.quaternion).multiply(snap.wristBasis);
      aimedWristAxis.copy(snap.aimedAxisLocal).applyQuaternion(anatomicalOutput);
      if (snap.frameFix) aimedWristAxis.applyMatrix3(snap.frameFix);
      aimedWristAxis.normalize();
      targetDirection.copy(snap.aimTarget === 'arm-anchor' ? snap.shoulder : snap.elbow).sub(socket.position); // What the hand actually aims at.
      if (targetDirection.lengthSq() < 1e-10) return null;
      return THREE.MathUtils.radToDeg(Math.acos(clampUnit(aimedWristAxis.dot(targetDirection.normalize()))));
    }
    const authoredBaseBySide = {
      left: new THREE.Quaternion(),
      right: new THREE.Quaternion(),
    }; // Stores the un-aimed frame so async scans/control changes can never re-aim an already corrected hand.
    const authoredBaseValid = { left: false, right: false }; // Tracks whether each side has received a raw tool/idle frame yet.
    const freeSide = { left: true, right: true }; // Prevents shoulder-coordinate edits from translating a hand currently owned by a tool animation.
    rig.handSideIsFree = side => freeSide[side] !== false; // Read-only: camera-relative presentation (js/camera-relative-hand-geometry.js) never tilts a gripping hand.
    const paperArmBySide = { left: null, right: null }; // Lazily-created non-authoritative two-strip arm guides for editor inspection.
    let scanState = scanner?.scanProfile || scanner?.scanSpecies ? 'pending' : 'unavailable';
    let scanError = null;
    let disposed = false;

    function socketFor(side) {
      return cachedHandSocket(rig.group, side);
    }

    function weightsFor(side) {
      const weights = poseRuntime?.currentWeights?.(side, avatarRoot, !freeSide[side]) || { grip: 1, palmNormal: 1 }; // Pass actual socket ownership so a held offhand uses the pose's hinge weights.
      return { grip: clamp01(weights.grip), palmNormal: clamp01(weights.palmNormal) };
    }

    function portraitPixelToAvatar(x, y, sourceWidth = 200, sourceHeight = 200) {
      return new THREE.Vector3(
        -modelWidth / 2 + (Number(x) || 0) / Math.max(1, sourceWidth) * modelWidth,
        assemblyY + modelHeight / 2 - (Number(y) || 0) / Math.max(1, sourceHeight) * modelHeight,
        0,
      );
    }

    function attachmentRigProfile() {
      const characters = global.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters || {}; // Supplies the same species/gender shoulder anchors edited by Animation Author's rig gizmo.
      return characters[`${rig.speciesId}::${rig.gender}`] || null;
    }

    function profileShoulderInParent(side) {
      const fixed=avatarRoot.userData?.instanceHandShoulders?.[side]; // Instance anchors are already transformed by the portrait-binding owner; do not shift again.
      if(fixed){shoulderSource[side]='instance-portrait-anchor';return new THREE.Vector3(fixed.x,fixed.y,fixed.z);}
      const mirror = global.PNGPlaneAvatar?.getPortraitsFlipped?.() === true ? -1 : 1; // Flipped art: each hand reads the opposite authored anchor, X mirrored (see procedural-hand-scale-free-world.js).
      const anchorName = (side === 'left') === (mirror === 1) ? 'leftHandShoulder' : 'rightHandShoulder';
      const position = attachmentRigProfile()?.anchors?.[anchorName]?.position; // Reads live so dragging the author gizmo updates the rendered idle hand immediately.
      if (![position?.x, position?.y, position?.z].every(value => Number.isFinite(Number(value)))) return null;
      shoulderSource[side] = 'attachment-rig-profile';
      return new THREE.Vector3(Number(position.x) * mirror, Number(position.y), Number(position.z));
    }

    function installManualPoints() {
      let needsFallback = false;
      for (const side of ['left', 'right']) {
        if (profileShoulderInParent(side)) continue;
        const point = points?.pointFor?.(rig.speciesId, rig.gender, side) || { x: 0, y: 0 };
        if (points?.isAuthored?.(point)) {
          shoulderAvatar[side] = portraitPixelToAvatar(point.x, point.y, 200, 200);
          shoulderSource[side] = 'manual-portrait-200px';
        } else {
          delete shoulderAvatar[side];
          shoulderSource[side] = 'fallback-pending';
          needsFallback = true;
        }
      }
      return needsFallback;
    }

    function installFallbackScan(scan) {
      const canvasWidth = Math.max(1, Number(scan?.width) || Number(sourceCanvas?.width) || 256);
      const canvasHeight = Math.max(1, Number(scan?.height) || Number(sourceCanvas?.height) || 256);
      for (const side of ['left', 'right']) {
        if (shoulderSource[side] === 'manual-portrait-200px') continue;
        const point = scan?.sides?.[side];
        if (!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) {
          shoulderSource[side] = 'fallback-missing';
          continue;
        }
        shoulderAvatar[side] = portraitPixelToAvatar(point.x, point.y, canvasWidth, canvasHeight);
        shoulderSource[side] = point.detection || 'fallback-main-mass-top-third';
      }
      scanState = Object.keys(shoulderAvatar).length ? 'ready' : 'no-shoulders';
    }

    const anchorFrame = new THREE.Matrix4(); // Uncomposed portrait-to-hand frame, used when binding shoulder material coordinates.
    const anchorFrameScratch = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3(),
      local: new THREE.Matrix4(), referenceMatrix: new THREE.Matrix4() }; // Reused compositor scratch, never allocated by the solve.
    function uncomposedAnchorFrame(frame) {
      return global.ActorRigCompositor?.copyRelativeAnchorFrame?.(frame, parent, anchorFrame, anchorFrameScratch) === true;
    }

    function rawShoulderInParent(side) {
      const profileShoulder = profileShoulderInParent(side); // Authored, before spine/head deformation.
      if (profileShoulder) return shoulderParent.copy(profileShoulder);
      const source = shoulderAvatar[side];
      if (!source) return null;
      // Manual and scanned pixels are authored on the same uncomposed portrait.
      // A late tilt must not masquerade as a change to the authored shoulder.
      if (uncomposedAnchorFrame(avatarRoot)) return shoulderParent.copy(source).applyMatrix4(anchorFrame);
      shoulderWorld.copy(source);
      avatarRoot.updateWorldMatrix?.(true, false);
      avatarRoot.localToWorld(shoulderWorld);
      shoulderParent.copy(shoulderWorld);
      parent.updateWorldMatrix?.(true, false);
      parent.worldToLocal(shoulderParent);
      return shoulderParent;
    }

    // The hand's shoulder target rides the deformed portrait skin exactly like a shoulder pet: the
    // undeformed anchor is bound once to a fixed source pixel (rig.shoulderRestWorldPoints, below) and
    // sampled through the live skinned bones each solve, so spine, neck, breathing and growth all carry
    // it. Rigid/legacy avatars without a skinned portrait keep the analytic spine curve.
    const skinShoulderPixel = { left: {}, right: {} };
    const skinShoulderNeutral = new THREE.Vector3(), skinShoulderLive = new THREE.Vector3(), skinShoulderRest = new THREE.Vector3();
    function shoulderInParent(side) {
      const pixel = skinShoulderPixel[side];
      // Rebind when the undeformed anchor itself moves (rig gizmo, instance anchors), not when the skin does.
      if (pixel.raw && (!readRestShoulder(side, skinShoulderRest) || skinShoulderRest.distanceToSquared(pixel.raw) > 1e-12)) pixel.owner = null;
      if (rig.shoulderRestWorldPoints(side === 'left' ? 0 : 1, skinShoulderNeutral, skinShoulderLive, pixel)) {
        const point = rawShoulderInParent(side); // Keeps shoulderSource current; the skin sample replaces its position.
        if (point) {
          // The live sampler already computed this exact body-local point.
          if (pixel.lastLocal && (pixel.source==='skinned-shoulder-pixel' || pixel.source==='held-last-skin-sample')) return point.copy(pixel.lastLocal);
          return parent.worldToLocal(point.copy(skinShoulderLive)); // Rigid fallback still resolves its own world point.
        }
      }
      const point = rawShoulderInParent(side);
      return point ? spineLowered(point) : null;
    }

    // Weapon rest follows the same source-pixel skinning contract as a shoulder pet.
    // Do not feed a spine-deformed hand target back into source-pixel selection.
    const restLeft = new THREE.Vector3(), restLocal = new THREE.Vector3();
    const restSurface = new THREE.Vector3(), restFlat = new THREE.Vector3();
    const readRestShoulder=(side,out)=>{
      if(!avatarRoot.userData?.instanceHandShoulders?.[side]){
        const bound=rig.resolvePortraitBoundShoulder?.(side,out);
        if(bound)return bound;
      }
      const raw=rawShoulderInParent(side);
      return raw?out.copy(raw):null;
    };
    rig.shoulderRestWorldPoints = (percent, neutralWorld, liveWorld, pixel) => {
      const api = global.PNGPlaneAvatar;
      const portrait = api?.resolveSkinnedPortraitRoot?.(avatarRoot);
      const plane = portrait?.userData?.neckRig?.skinnedPlane;
      const data = portrait?.userData, canvas = data?.sourceCanvas;
      const width = Number(data?.portraitModelWidth)||0, height = Number(data?.portraitModelHeight)||0;
      const pxW = Number(canvas?.naturalWidth || canvas?.width)||0, pxH = Number(canvas?.naturalHeight || canvas?.height)||0;
      const flipped=api?.getPortraitsFlipped?.()===true;
      // Bind the source coordinate once per anatomical setup, not per pose.
      // A moving / stretching spine must never select another source pixel.
      if(pixel.owner!==rig||pixel.percent!==percent||pixel.plane!==plane||pixel.flipped!==flipped||
         pixel.width!==width||pixel.height!==height||pixel.pxW!==pxW||pixel.pxH!==pxH){
        if(!readRestShoulder('left',restLeft)||!readRestShoulder('right',restLocal))return false;
        restLocal.multiplyScalar(percent).add(restLeft.multiplyScalar(1-percent));
        pixel.raw ||= new THREE.Vector3(); // Undeformed shoulder coordinate in the hand-parent frame.
        pixel.raw.copy(restLocal);
        pixel.owner=rig;pixel.percent=percent;pixel.plane=plane;pixel.flipped=flipped;
        pixel.width=width;pixel.height=height;pixel.pxW=pxW;pixel.pxH=pxH;
        pixel.x=pixel.y=null;pixel.depth=0;pixel.lastLocal=null;
        pixel.surface='body'; // A shoulder is torso even where head art covers it.
        // Bind in the compositor's uncomposed frame, even when the first
        // resolve happens during wind, a run lean, or another render effect.
        const rigidFrame = plane || avatarRoot;
        pixel.rigidFrame = rigidFrame;
        pixel.rigidLocal ||= new THREE.Vector3(); // Fixed fallback material coordinate, shared by non-skinned portraits.
        if (uncomposedAnchorFrame(rigidFrame)) {
          pixel.rigidLocal.copy(restLocal).applyMatrix4(anchorFrame.invert());
          pixel.compositorBound = true;
        } else {
          pixel.compositorBound = false;
        }
        pixel.bindCount=(pixel.bindCount||0)+1;
        if(plane&&width>0&&height>0&&pxW>0&&pxH>0){
          if (pixel.compositorBound) restSurface.copy(pixel.rigidLocal);
          else {
            parent.localToWorld(restSurface.copy(restLocal));
            plane.worldToLocal(restSurface);
          }
          const x=(restSurface.x/width+.5)*pxW,y=(.5-restSurface.y/height)*pxH;
          if(x>=0&&x<=pxW&&y>=0&&y<=pxH){
            // The raw hand anchors are physical coordinates. Convert once
            // to source-image coordinates for the shared UV-aware sampler.
            pixel.x=flipped?pxW-x:x;pixel.y=y;pixel.depth=restSurface.z;
          }
        }
      }
      parent.localToWorld(neutralWorld.copy(pixel.raw)); // Undeformed reference for initial haft projection.
      if(plane&&pixel.x!==null){
        pixel.sampler ||= global.ShoulderPetAttachmentRuntime?.createPerchSampler?.(THREE) || null; // One sampler per bound pixel: each caches a single compiled pixel.
        const sampled=pixel.sampler?pixel.sampler(portrait,pixel,liveWorld):
          api?.resolveSkinnedPixelWorldPosition?.(portrait,pixel,liveWorld);
        if(sampled&&Number.isFinite(liveWorld.x)&&Number.isFinite(liveWorld.y)&&Number.isFinite(liveWorld.z)){
          // Depth is a fixed material offset from the skinned surface.
          if(pixel.depth){
            plane.localToWorld(restSurface.set(0,0,pixel.depth));
            plane.localToWorld(restFlat.set(0,0,0));
            liveWorld.add(restSurface.sub(restFlat));
          }
          pixel.lastLocal ||= new THREE.Vector3(); // Last valid point in the moving body's frame.
          parent.worldToLocal(pixel.lastLocal.copy(liveWorld));
          pixel.source='skinned-shoulder-pixel';
          return true;
        }
        // A transient unavailable skin must not switch the weapon between
        // two different coordinates. Retain the previous body-local sample.
        if(pixel.lastLocal){
          parent.localToWorld(liveWorld.copy(pixel.lastLocal));
          pixel.source='held-last-skin-sample';
          return true;
        }
        pixel.source='waiting-for-skin';return false;
      }
      // A genuinely rigid/legacy avatar has only its anatomical spine.
      if (pixel.compositorBound && pixel.rigidFrame?.parent) {
        // Use the actual composed portrait point, not the portrait's Euler
        // angles. Only translation is passed to the arm/haft solver.
        pixel.rigidFrame.updateWorldMatrix?.(true, false);
        pixel.rigidFrame.localToWorld(liveWorld.copy(pixel.rigidLocal));
        parent.worldToLocal(restLocal.copy(liveWorld));
        parent.localToWorld(liveWorld.copy(spineLowered(restLocal)));
      } else {
        liveWorld.copy(spineLowered(restLocal.copy(pixel.raw)));
        parent.localToWorld(liveWorld);
      }
      pixel.source='anatomical-fallback';
      return true;
    };

    // Shoulder anchors keep their 2D portrait coordinates; a hunched spine (js/character-spine.js, bound on the avatar root) carries them along
    // the same curve the portrait skin follows: the point is taken into the avatar's frame, displaced (down, forward and sideways, off the local
    // root's x = 0, z = 0) by the curve at its own height, and brought back to the parent frame.
    const spineScratch = new THREE.Vector3();
    const spineDisplacement = { x: 0, y: 0, z: 0 };
    function spineLowered(point) {
      const spine = avatarRoot.userData?.hobunjiSpine;
      if (!spine?.curve) return point;
      parent.updateWorldMatrix?.(true, false);
      avatarRoot.updateWorldMatrix?.(true, false);
      spineScratch.copy(point);
      parent.localToWorld(spineScratch);
      avatarRoot.worldToLocal(spineScratch);
      const d = window.HobunjiCharacterSpine.deformAt(spine, spineScratch.y - assemblyY, spineDisplacement);
      spineScratch.x += d.x; spineScratch.y += d.y; spineScratch.z += d.z;
      avatarRoot.localToWorld(spineScratch);
      parent.worldToLocal(spineScratch);
      return point.copy(spineScratch);
    }

    // Keep the heavy-rest neutral reference in the uncomposed body frame.
    // Use the actual live sampled point (including neck/spine skinning), but
    // strip the independent portrait branch transform from this reference.
    rig.copyUncomposedShoulderBodyPoint = (body, pixel, worldPoint, out) => {
      const frame = pixel?.rigidFrame;
      if (!pixel?.compositorBound || !frame?.parent ||
          !global.ActorRigCompositor?.copyRelativeAnchorFrame?.(frame, body, anchorFrame, anchorFrameScratch)) return false;
      frame.worldToLocal(out.copy(worldPoint));
      out.applyMatrix4(anchorFrame);
      return true;
    };

    rig.shoulderPositionLocal = (side,out) => { const point=shoulderInParent(side);return point ? out.copy(point) : null; }; // Paired poses capture the same authored/scanned shoulder the existing hand aim uses.
    rig.elbowPositionLocal = (side,out) => { const shoulder=shoulderInParent(side),socket=socketFor(side);if(!shoulder||!socket)return null;if(parrotElbowValid[side]&&aimsAtArmAnchor(side))return out.copy(parrotElbowBySide[side]);const solved=resolveElbowInParent(side,shoulder,out);if(solved?.source==='pose-authored'||solved?.source==='auto-limited')return out.copy(solved.elbow);return out.copy(shoulder).lerp(socket.position,.5); }; // Authored elbow or a live arm midpoint for legacy poses.
    rig.idlePositionLocal = (side, out) => { // Read-only neutral wrist for Koma/food; no temporary tool or hand-pose ownership.
      const shoulder = shoulderInParent(side);
      if (!shoulder || !out?.set) return null;
      return out.set(shoulder.x, posteriorYInParent() + armLengthOffsetY(), 0); // Same shoulder/posterior basis as native setSideIdle + shoulder alignment.
    };

    function posteriorYInParent() {
      const explicit=avatarRoot.userData?.posteriorYOverride; // Instance-specific anatomical center, shared with the leg rig.
      if(Number.isFinite(explicit))return explicit;
      const resolvedY = Number(attachmentRigProfile()?.resolvedPosteriorPosition?.y); // Animation Author publishes the exact live posterior gizmo coordinate here.
      if (Number.isFinite(resolvedY)) return resolvedY;
      const posteriorRule = attachmentRigProfile()?.posteriorRule;
      const handAttachY = Number(avatarRoot.userData?.handAttachY ?? options.handAttachY);
      const sharedY = window.HOBUNJI_ATTACHMENT_RIG_MATH?.characterPosteriorY(posteriorRule, modelHeight, handAttachY);
      if (Number.isFinite(sharedY)) return sharedY;
      const profileOffset = Number(posteriorRule?.heightPercentOffset);
      return (Number.isFinite(handAttachY) ? handAttachY : modelHeight / 2)
        + modelHeight * (Number.isFinite(profileOffset) ? profileOffset : -18) / 100;
    }

    function armLengthOffsetY() {
      const authored = Number(attachmentRigProfile()?.anatomy?.armLengthHeightPercentOffset); // Positive profile values lengthen a free arm by pushing its hand below the posterior.
      return Number.isFinite(authored) ? -modelHeight * authored / 100 : 0;
    }

    function alignFreeHandToFallbackAnchor(side, fallbackPose = null) {
      const socket = socketFor(side); // Free-hand socket whose idle position follows shoulder X and posterior Y.
      const shoulder = shoulderInParent(side); // Resolved rig/manual/scanned shoulder point in the socket parent's local space.
      if (!socket || !shoulder) return false;
      socket.position.x = shoulder.x + (Number(fallbackPose?.position?.x) || 0); // Walk/idle poses author x = 0; gameplay poses (crawl) may reach sideways.
      socket.position.y = posteriorYInParent() + armLengthOffsetY() + (Number(fallbackPose?.position?.y) || 0);
      if (fallbackPose?.targetLocal) socket.position.lerp(fallbackPose.targetLocal, Math.max(0, Math.min(1, Number(fallbackPose.targetWeight) || 0))); // Optional anatomical contact for free-hand gestures; target is already in socket-parent space.
      if(!fallbackPose?.overridden) global.HeldGroundPose?.constrainFreeHand?.(parent,socket,shoulder,rig.armLengthForSide?.(side),modelHeight);
      socket.updateMatrix?.();
      socket.updateMatrixWorld?.(true);
      return true;
    }

    function quaternionDebug(q) {
      return {
        x: Number(q.x.toFixed(5)),
        y: Number(q.y.toFixed(5)),
        z: Number(q.z.toFixed(5)),
        w: Number(q.w.toFixed(5)),
      };
    }

    function eulerDebug(q) {
      debugEuler.setFromQuaternion(q, 'YXZ');
      return {
        pitch: THREE.MathUtils.radToDeg(debugEuler.x),
        yaw: THREE.MathUtils.radToDeg(debugEuler.y),
        roll: THREE.MathUtils.radToDeg(debugEuler.z),
      };
    }

    function captureAuthoredBase(side) {
      const socket = socketFor(side);
      if (!socket) return false;
      authoredBaseBySide[side].copy(socket.quaternion).normalize();
      authoredBaseValid[side] = true;
      return true;
    }

    function copyAuthoredBase(side, target) {
      if (!authoredBaseValid[side] && !captureAuthoredBase(side)) return false;
      target.copy(authoredBaseBySide[side]).normalize();
      return true;
    }

    function armGuideLength(side) {
      const sideReach = Number(avatarRoot.userData?.armLengthBySide?.[side]); // Preferred rigger-derived shoulder-to-resting-wrist reach for this arm.
      if (Number.isFinite(sideReach) && sideReach > 0) return sideReach;
      const rendered = Number(avatarRoot.userData?.scaledArmLength); // Already concrete avatar-local reach; do not model-height-scale it again.
      if (Number.isFinite(rendered) && rendered > 0) return rendered;
      const authored = Number(avatarRoot.userData?.armLength);
      return Number.isFinite(authored) && authored > 0 ? authored : modelHeight * 0.42;
    }

    function resolveElbowInParent(side, shoulder, target = guideElbow) {
      const socket = socketFor(side);
      if (!socket || !shoulder) return null;
      const authoredOffset = poseRuntime?.currentElbow?.(side, avatarRoot) || null; // Match the current player's authored elbow without changing other hand rigs. // Direct pose data: shoulder-relative elbow offset in the same local space as shoulder/wrist.
      if (authoredOffset) {
        target.set(
          shoulder.x + Number(authoredOffset.x || 0),
          shoulder.y + Number(authoredOffset.y || 0),
          shoulder.z + Number(authoredOffset.z || 0),
        );
      }
      // No authored elbow: place one automatically from the elbow's rotational limits (js/arm-elbow-limits.js:
      // flexion range + swivel about the shoulder-wrist line), so every pose gets a plausible elbow to target. A
      // hand at full reach yields a straight arm = the old hand-to-shoulder aim. Midpoint creation stays the editor's.
      const limits = !authoredOffset && !window.DevTestingSwitchbox?.flags?.noAutoElbow ? global.ArmElbowLimits : null;
      let autoSolve = null;
      if (limits) autoSolve = limits.solve({ side, shoulder, hand: socket.position, reach: armGuideLength(side) }, target);
      else if (!authoredOffset) target.copy(shoulder); // Switchbox bypass / module missing: legacy shoulder target.
      const upperArmLength = target.distanceTo(shoulder);
      const forearmLength = target.distanceTo(socket.position);
      const shoulderWristDistance = shoulder.distanceTo(socket.position);
      const diagnosticArmLength = armGuideLength(side);
      return {
        elbow: target,
        source: authoredOffset ? 'pose-authored' : autoSolve ? 'auto-limited' : 'legacy-shoulder-target',
        generated: !!autoSolve,
        elbowFlexion: autoSolve ? autoSolve.flexion : null, // Radians; 0 = straight arm.
        elbowClamped: autoSolve ? autoSolve.clamped : null, // 'reach' | 'flexion' | null.
        authoredOffset: authoredOffset ? { x: authoredOffset.x, y: authoredOffset.y, z: authoredOffset.z } : null,
        diagnosticArmLength,
        upperArmLength,
        forearmLength,
        shoulderWristDistance,
        authoredPolylineLength: upperArmLength + forearmLength,
      };
    }

    function makePaperArmGuide(side) {
      if (paperArmBySide[side]) return paperArmBySide[side];
      const root = new THREE.Group(); // Parent-local x-ray scaffold; it never drives hand or shoulder transforms.
      root.name = `${side}_paper_arm_guide`;
      root.userData = { visualOnly: true, elbowPoseAuthoritative: true, jointLimitsApplied: false };
      // Solid, always-on-top, colour-coded joints so the elbow is unmistakable (and never confused with the blue grip/anchor
      // markers): green = shoulder, orange = elbow, cyan = hand socket; the arm bones between them are drawn as capsule-like bars.
      const solid = (name, color, opacity) => {
        const material = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
        material.name = name;
        material.toneMapped = false;
        return material;
      };
      const material = solid('paper_arm_bone', 0xf1f5f9, 0.78);
      const radius = Math.max(0.014, modelHeight * 0.03); // Joint sphere size; the elbow is a little larger so it reads first.
      const boneRadius = Math.max(0.006, radius * 0.38);
      const makeBone = (name, boneMaterial = material, thickness = boneRadius) => {
        const bone = new THREE.Mesh(new THREE.CylinderGeometry(thickness, thickness, 1, 10), boneMaterial); // Unit-length cylinder along local Y; placePaperStrip stretches it between joints.
        bone.name = name;
        bone.renderOrder = 9999;
        bone.frustumCulled = false;
        root.add(bone);
        return bone;
      };
      const makeBall = (name, color, scale = 1) => {
        const ball = new THREE.Mesh(new THREE.SphereGeometry(radius * scale, 14, 10), solid(`${name}_material`, color, 0.97));
        ball.name = name;
        ball.renderOrder = 10000;
        ball.frustumCulled = false;
        root.add(ball);
        return ball;
      };
      const upper = makeBone(`${side}_paper_upper_arm`);
      const lower = makeBone(`${side}_paper_forearm`);
      const axisMaterial = solid(`${side}_paper_wrist_axis_material`, 0xe879f9, 1); // Magenta distinguishes the actual hand axis from the white forearm target.
      const axis = makeBone(`${side}_paper_wrist_axis`, axisMaterial, boneRadius * 0.65);
      axis.renderOrder = 10001;
      const shoulder = makeBall(`${side}_paper_shoulder`, 0x22c55e);
      const elbow = makeBall(`${side}_paper_elbow`, 0xf97316, 1.3);
      const wrist = makeBall(`${side}_paper_hand_socket`, 0x22d3ee);
      root.visible = false;
      parent.add(root);
      paperArmBySide[side] = { root, upper, lower, shoulder, elbow, wrist, axis, axisMaterial, material };
      return paperArmBySide[side];
    }

    function placePaperStrip(strip, from, to) {
      guideDirection.copy(to).sub(from);
      const length = guideDirection.length();
      if (!(length > 1e-8)) { strip.visible = false; return; }
      strip.visible = true;
      strip.position.copy(from).add(to).multiplyScalar(0.5);
      strip.quaternion.setFromUnitVectors(guideLocalY, guideDirection.multiplyScalar(1 / length));
      strip.scale.set(1, length, 1);
      strip.updateMatrix?.();
    }

    function updatePaperArmGuide(side, shoulder, solved = null) {
      const existing = paperArmBySide[side];
      if (!paperArmGuideVisible) {
        if (existing) existing.root.visible = false;
        return;
      }
      const socket = socketFor(side);
      if (!socket || !shoulder) {
        if (existing) existing.root.visible = false;
        return;
      }
      const elbowSolve = solved || resolveElbowInParent(side, shoulder, guideElbow);
      if (!elbowSolve) {
        if (existing) existing.root.visible = false;
        return;
      }
      const guide = makePaperArmGuide(side);
      const elbow = elbowSolve.elbow;
      placePaperStrip(guide.upper, shoulder, elbow);
      placePaperStrip(guide.lower, elbow, socket.position);
      guideWristBasis.identity();
      rig.copyGripWristBasis?.(side, guideWristBasis); // Free or gripped: the rendered basis (see aimSide).
      guideWristAxis.copy(localWristProximalAxis).applyQuaternion(guideWristBasis).applyQuaternion(socket.quaternion).normalize().multiplyScalar(modelHeight * 0.20).add(socket.position);
      placePaperStrip(guide.axis, socket.position, guideWristAxis); // White is the target ray; magenta is the hand's measured proximal direction.
      guide.elbow.position.copy(elbow);
      guide.shoulder.position.copy(shoulder);
      guide.wrist.position.copy(socket.position);
      const elbowAuthored = elbowSolve.source === 'pose-authored';
      guide.elbow.visible = elbowAuthored || elbowSolve.generated === true; // With no authored elbow the arm aims straight at the shoulder: drawing an elbow there would just sit on top of the shoulder sphere.
      if (!elbowAuthored && !elbowSolve.generated) guide.upper.visible = false;
      guide.root.userData.armLength = elbowSolve.diagnosticArmLength;
      guide.root.userData.armLengthSource = avatarRoot.userData?.armLengthSource || 'fallback';
      guide.root.userData.upperArmLength = elbowSolve.upperArmLength;
      guide.root.userData.forearmLength = elbowSolve.forearmLength;
      guide.root.userData.authoredPolylineLength = elbowSolve.authoredPolylineLength;
      guide.root.userData.shoulderWristDistance = elbowSolve.shoulderWristDistance;
      guide.root.userData.elbowSource = elbowSolve.source;
      guide.root.userData.authoredElbowOffset = elbowSolve.authoredOffset ? { ...elbowSolve.authoredOffset } : null;
      guide.root.userData.resolvedElbow = { x: elbow.x, y: elbow.y, z: elbow.z };
      guide.root.visible = true;
      guide.root.updateMatrixWorld?.(true);
    }

    // Parrot hand GLBs are a wing continuation, not a forearm: aiming them at a bent
    // elbow swings the wing away from the body. They aim at the arm anchor (shoulder)
    // wherever another hand would aim at the pose-authored elbow. The visual sits at
    // socket > calibration > <side>_hand_visual and can be swapped asynchronously.
    const armAnchorAimBySide = { left: { visual: null, value: false }, right: { visual: null, value: false } };
    function aimsAtArmAnchor(side) {
      if (window.DevTestingSwitchbox?.flags?.noKenkariSpecials) return false; // Use the ordinary pose-authored elbow for wing hands during the dev comparison.
      const socket = socketFor(side), cache = armAnchorAimBySide[side];
      let visual = cache.visual;
      if (!visual || visual.parent?.parent !== socket) {
        visual = null;
        for (const child of socket?.children || []) {
          visual = child.name === `${side}_hand_visual` ? child : child.children?.find?.(c => c.name === `${side}_hand_visual`) || null;
          if (visual) break;
        }
        cache.visual = visual;
        cache.value = visual?.userData?.handModelKey === 'parrot';
      }
      return cache.value;
    }

    // Parrot arm: shoulder → tape-measure bicep → elbow → the palm→cap bone → hand socket. The bone is
    // the socket→cap vector, so its length is fixed by the GLB. While the shoulder is at least a bone away
    // the arm is straight and the bone points at the shoulder. Closer than that, the bone is too long: an
    // elbow is generated (solveTwoBoneElbow) toward the GLB's +Y as the pose orients the hand. Null until a GLB with a measured cap is installed: the caller then aims +Y at the shoulder.
    function solveParrotArm(side, socket, shoulder, authoredSolve) {
      if (!rig.copySocketToCapLocal?.(side, socketToCap)) return null;
      socket.updateMatrix?.(); // Part-scale axes patch updateMatrix with an extra parent-frame scale; capture it.
      socketComposeScratch.compose(zeroPosition, socket.quaternion, socket.scale);
      socketFrameScratch.setFromMatrix4(socketComposeScratch);
      if (Math.abs(socketFrameScratch.determinant()) < 1e-12) return null;
      socketFrameFix.setFromMatrix4(socket.matrix).multiply(socketFrameScratch.invert());
      if (Math.abs(socketFrameFix.determinant()) < 1e-12) return null;
      socketFrameFixInverse.copy(socketFrameFix).invert();
      const toShoulder = parrotDirection.copy(shoulder).sub(socket.position);
      const distance = toShoulder.length();
      if (!(distance > 1e-8)) return null;
      toShoulder.multiplyScalar(1 / distance);
      // Drawn bone length once it lies along the shoulder line: the frame fix may stretch it.
      const boneStretch = parrotPole.copy(toShoulder).applyMatrix3(socketFrameFixInverse).normalize().applyMatrix3(socketFrameFix).length();
      // Wing shape keys: shorten the wing (about the grip origin) so its cap lands on the shoulder instead of folding into a bicep.
      if (rig.setWingReach && rig.copySocketToCapLocal(side, parrotElbowBySide[side], true)) {
        const restBone = Math.max(1e-6, parrotElbowBySide[side].length() * boneStretch), ctx = wingWhiskerCtx[side];
        ctx.restBone = restBone; ctx.distance = distance; // Reused per side: the full wing's bone length and the way to the shoulder (the portrait whisker caps the wing at both).
        rig.setWingReach(side, distance / restBone, ctx);
        if (!rig.copySocketToCapLocal(side, socketToCap)) return null; // Re-measure the (now shorter) cap.
      }
      const boneLength = socketToCap.length() * boneStretch;
      const out = parrotElbowBySide[side];
      // Bend toward the GLB's own +Y as the pose holds it (the authored, un-aimed socket rotation), so the
      // elbow follows the hand's orientation. Fallback, before the GLB loads its matrices: outward and back.
      if (rig.copyGlbUpLocal?.(side, parrotPole)) parrotPole.applyQuaternion(authoredQuaternion).applyMatrix3(socketFrameFix);
      else parrotPole.set(Math.sign(shoulder.x) || (side === 'left' ? 1 : -1), 0, -1);
      const straight = solveTwoBoneElbow(socket.position, shoulder, boneLength, parrotPole, out);
      // A GENERATED elbow (bone longer than the distance to the shoulder) must end up BEHIND the shoulder target, never
      // flush with it or in front: swing the wing end back about the wrist as far as the elbow's flexion limit allows
      // (js/arm-elbow-limits.js). A straight arm (shoulder at least one bone away) is left exactly as solved.
      const limits = window.DevTestingSwitchbox?.flags?.noAutoElbow ? null : global.ArmElbowLimits;
      const behind = limits && !straight ? limits.pushWingEndBehind({ wrist: socket.position, shoulder, cap: out, bone: boneLength, back: wingBack }, out) : null;
      parrotAimPoint.copy(straight ? shoulder : out);
      return {
        elbow: out,
        aimPoint: parrotAimPoint,
        straight,
        generated: true,
        source: straight ? 'parrot-straight' : behind?.moved ? 'parrot-behind-shoulder' : 'parrot-two-bone',
        authoredOffset: authoredSolve?.authoredOffset || null,
        diagnosticArmLength: boneLength + out.distanceTo(shoulder),
        upperArmLength: out.distanceTo(shoulder),
        forearmLength: boneLength,
        shoulderWristDistance: distance,
        authoredPolylineLength: out.distanceTo(shoulder) + boneLength,
      };
    }

    function aimSide(side) {
      if (disposed) return false;
      const socket = socketFor(side);
      const shoulder = shoulderInParent(side);
      // Authored view-angle offset of the shoulder target (js/shoulder-view-offsets.js); the elbow, wing aim and
      // camera-relative tilt below all follow the offset point. No-op without an authored profile.
      if (shoulder) global.HobunjiShoulderViewOffsets?.applyToShoulder?.(THREE, avatarRoot, parent, side, shoulder);
      const weights = weightsFor(side);
      if (!socket || !shoulder) {
        aimDebugSnapshotBySide[side].valid = false;
        debugBySide[side] = { weights, applied: false, reason: shoulderSource[side] || scanState };
        return false;
      }
      if (!copyAuthoredBase(side, authoredQuaternion)) {
        aimDebugSnapshotBySide[side].valid = false;
        debugBySide[side] = { weights, applied: false, reason: 'authored-base-missing' };
        return false;
      }
      let elbowSolve = resolveElbowInParent(side, shoulder, guideElbow);
      const armAnchorAim = aimsAtArmAnchor(side);
      const parrotArm = armAnchorAim ? solveParrotArm(side, socket, shoulder, elbowSolve) : null;
      parrotElbowValid[side] = !!parrotArm;
      if (parrotArm) elbowSolve = parrotArm;
      const elbow = elbowSolve?.elbow || shoulder;
      const aimTarget = armAnchorAim ? (parrotArm ? parrotArm.aimPoint : shoulder) : elbow; // Parrot (wing) hands aim their palm→cap bone at the shoulder, or at the elbow generated when it is too long; other hands and the noKenkariSpecials dev bypass follow the authored elbow.
      targetDirection.copy(aimTarget).sub(socket.position); // Forearm direction: the wrist-facing hand axis points back toward the elbow (or the arm anchor).
      if (parrotArm) targetDirection.applyMatrix3(socketFrameFixInverse); // Into the frame the socket quaternion rotates in.
      if (targetDirection.lengthSq() < 1e-10) {
        socket.quaternion.copy(authoredQuaternion);
        const compositor = window.ActorRigCompositor; // Shoulder fallback produces an absolute hand base, not a fresh additive twist.
        if (!compositor?.absoluteOwner?.(socket, 'quaternion')) {
          compositor?.setSolvedBase?.(socket, 'quaternion', socket.quaternion);
        }
        socket.updateMatrix?.();
        socket.updateMatrixWorld?.(true);
        updatePaperArmGuide(side, shoulder, elbowSolve);
        aimDebugSnapshotBySide[side].valid = false;
        debugBySide[side] = { weights, applied: false, reason: 'hand-at-elbow' };
        return false;
      }
      targetDirection.normalize();

      // The socket remains the grip pivot. Measure the actual anatomical basis,
      // not the uncalibrated socket: the right GLB has an extra half-turn which
      // otherwise makes the left/right flexion and lateral limits disagree. Free hands too: their
      // calibration is reset to identity, so the basis is just that half-turn, which still mirrors the limits.
      wristBasis.identity();
      rig.copyGripWristBasis?.(side, wristBasis);
      inverseWristBasis.copy(wristBasis).invert();
      inverseAuthoredQuaternion.copy(authoredQuaternion).invert();
      localTargetDirection.copy(targetDirection).applyQuaternion(inverseAuthoredQuaternion).applyQuaternion(inverseWristBasis).normalize();
      // Parrot (kenkari, rakako'an) hands are one bone from palm to shoulder: the line from the hand
      // socket to the GLB's measured proximal cap, not local +Y. On every hinge the pose targets
      // (weight > 0) that bone points exactly at the arm anchor, with no wrist leeway or partial weight;
      // a hinge left at 0 keeps its authored angle. Until the GLB (and its cap) loads, +Y stands in.
      const parrotBone = parrotArm
        ? localPalmToCapAxis.copy(socketToCap).normalize().applyQuaternion(inverseBasisScratch.copy(wristBasis).invert()).normalize() : null;
      const solvedHinges = armAnchorAim
        ? solveLocalHingeAnglesForAxis(parrotBone || localWristProximalAxis, localTargetDirection, weights.grip > 0)
        : solveLocalHingeAngles(localTargetDirection);
      const gripAngle = solvedHinges.grip; // Local +X hinge moves the +Y proximal axis out of the palm plane.
      const palmNormalAngle = solvedHinges.palmNormal; // Local -Z hinge turns the +Y proximal axis within the palm plane.
      // A gripped hand has the same wrist limits for a shoulder or elbow target.
      // Only ungripped legacy idle retains its palm-only fallback.
      const gripWeight = armAnchorAim ? (weights.grip > 0 ? 1 : 0)
        : (!freeSide[side] || elbowSolve?.source === 'pose-authored' ? weights.grip : 0);
      const palmNormalWeight = armAnchorAim ? (weights.palmNormal > 0 ? 1 : 0) : weights.palmNormal;
      if (armAnchorAim) { wristLeeway.grip = 0; wristLeeway.palmNormal = 0; }
      else wristHingeLeeway(gripAngle, palmNormalAngle, side, wristLeeway);
      const appliedGripAngle = (gripAngle - wristLeeway.grip) * gripWeight;
      const appliedPalmNormalAngle = (palmNormalAngle - wristLeeway.palmNormal) * palmNormalWeight;

      // Within both limits, preserve the authored orientation exactly. Otherwise
      // compose target * inverse(allowed) in hinge order, rather than subtracting
      // two noncommuting angles. Zero grip correction keeps the palm-only path.
      if (appliedGripAngle === 0) {
        localCorrectionQuaternion.setFromAxisAngle(localPalmNormalAxis, appliedPalmNormalAngle);
      } else {
        gripCorrectionQuaternion.setFromAxisAngle(localGripAxis, appliedGripAngle);
        palmNormalCorrectionQuaternion.setFromAxisAngle(localPalmNormalAxis, wristLeeway.palmNormal * palmNormalWeight + appliedPalmNormalAngle);
        wristLeewayInverse.setFromAxisAngle(localPalmNormalAxis, -wristLeeway.palmNormal * palmNormalWeight);
        localCorrectionQuaternion.copy(palmNormalCorrectionQuaternion).multiply(gripCorrectionQuaternion).multiply(wristLeewayInverse).normalize();
      }
      localCorrectionQuaternion.premultiply(wristBasis).multiply(inverseWristBasis); // Return the anatomical correction to the generic grip socket.
      outputQuaternion.copy(authoredQuaternion).multiply(localCorrectionQuaternion).normalize(); // Right multiply keeps both hinge axes hand-local.
      socket.quaternion.copy(outputQuaternion);
      const compositor = window.ActorRigCompositor; // Preserve additive effects above a clean, scale-free elbow/shoulder IK solve.
      if (!compositor?.absoluteOwner?.(socket, 'quaternion')) {
        compositor?.setSolvedBase?.(socket, 'quaternion', socket.quaternion);
      }
      socket.updateMatrix?.();
      socket.updateMatrixWorld?.(true);
      updatePaperArmGuide(side, shoulder, elbowSolve);
      if (parrotArm) rig.measureWingWhisker?.(side, wingWhiskerCtx[side]); // Portrait whisker through the aimed pose; the wing follows on the next solve.

      anatomicalOutput.copy(outputQuaternion).multiply(wristBasis);
      aimedWristAxis.copy(parrotBone || localWristProximalAxis).applyQuaternion(anatomicalOutput).normalize(); // The axis actually aimed.
      const residualRad = Math.acos(clampUnit(aimedWristAxis.dot(targetDirection)));
      const snap = aimDebugSnapshotBySide[side];
      snap.valid = true;
      snap.weights.grip = weights.grip;
      snap.weights.palmNormal = weights.palmNormal;
      snap.source = shoulderSource[side];
      snap.shoulder.set(shoulder.x, shoulder.y, shoulder.z);
      snap.wrist.set(socket.position.x, socket.position.y, socket.position.z);
      snap.elbow.set(elbow.x, elbow.y, elbow.z);
      snap.diagnosticArmLength = elbowSolve?.diagnosticArmLength ?? armGuideLength(side);
      snap.upperArmLength = elbowSolve?.upperArmLength ?? null;
      snap.forearmLength = elbowSolve?.forearmLength ?? null;
      snap.authoredPolylineLength = elbowSolve?.authoredPolylineLength ?? null;
      snap.shoulderWristDistance = elbowSolve?.shoulderWristDistance ?? null;
      snap.elbowSource = elbowSolve?.source || 'unknown';
      snap.authoredElbowOffset = elbowSolve?.authoredOffset || null;
      snap.aimTarget = parrotArm ? (parrotArm.straight ? 'arm-anchor' : 'generated-elbow') : aimTarget === shoulder && aimTarget !== elbow ? 'arm-anchor' : 'elbow';
      snap.authoredQuaternion.copy(authoredQuaternion);
      snap.targetDirectionLocal.copy(localTargetDirection);
      snap.gripAngle = gripAngle;
      snap.palmNormalAngle = palmNormalAngle;
      snap.appliedGripAngle = appliedGripAngle;
      snap.appliedPalmNormalAngle = appliedPalmNormalAngle;
      snap.residualRad = residualRad;
      snap.authoredResidualRad = Math.acos(clampUnit(parrotBone ? parrotBone.dot(localTargetDirection) : localTargetDirection.y));
      snap.aimedAxis = parrotBone ? 'palm-to-cap' : '+Y';
      snap.aimedAxisLocal.copy(parrotBone || localWristProximalAxis);
      snap.frameFix = parrotArm ? (snap.frameFix || new THREE.Matrix3()).copy(socketFrameFix) : null;
      snap.wristBasis.copy(wristBasis);
      snap.outputQuaternion.copy(outputQuaternion);
      debugBySide[side] = null; // Built on demand by aimDebugForSide().
      return weights.grip > 0 || weights.palmNormal > 0;
    }

    function aimAll() {
      aimSide('left');
      aimSide('right');
    }

    // The attachment module creates both sockets in their raw idle frames before
    // this wrapper is installed. Capture those once so an early async scan also has
    // a clean base instead of treating a previously aimed quaternion as authored.
    captureAuthoredBase('left');
    captureAuthoredBase('right');
    // Save the uncorrected idle endpoint so secondary grips blend BEFORE wrist targeting.
    const leftIdlePosition = new THREE.Vector3();
    const leftIdleQuaternion = new THREE.Quaternion();
    let leftIdleValid = false;
    function captureLeftIdleBase() {
      const socket = socketFor('left');
      if (!socket) return;
      leftIdlePosition.copy(socket.position);
      leftIdleQuaternion.copy(authoredBaseBySide.left);
      leftIdleValid = authoredBaseValid.left;
    }
    captureLeftIdleBase();

    const needsFallback = installManualPoints();
    if (!needsFallback) {
      scanState = 'manual';
    } else if (scanner?.scanProfile || scanner?.scanSpecies) {
      const scanWidth = Number(sourceCanvas?.width) || 256;
      const scanHeight = Number(sourceCanvas?.height) || 256;
      const scanPromise = options.profile && scanner.scanProfile
        ? scanner.scanProfile(options.profile, scanWidth, scanHeight)
        : scanner.scanSpecies?.(rig.speciesId, rig.gender, scanWidth, scanHeight);
      Promise.resolve(scanPromise)
        .then(scan => {
          if (disposed) return;
          installFallbackScan(scan);
          aimAll();
          global.ProceduralHandFrameDriver?.syncNow?.();
        })
        .catch(error => {
          if (disposed) return;
          scanState = 'error';
          scanError = error?.message || String(error);
          console.warn('[hand-shoulder-aim] shoulder fallback scan skipped:', error);
        });
    }

    const unsubscribePoints = points?.subscribe?.(() => {
      if (disposed) return;
      const fallback = installManualPoints();
      scanState = fallback ? 'pending' : 'manual';
      if (!fallback) {
        for (const side of ['left', 'right']) if (freeSide[side]) alignFreeHandToFallbackAnchor(side);
        aimAll();
        global.ProceduralHandFrameDriver?.syncNow?.();
      }
      // A newly reset 0,0 point is resolved on the next avatar rebuild; this avoids
      // repeating expensive alpha-component scans while dragging numeric fields.
    });

    const originalPlaceHandWorld = rig.placeHandWorld?.bind(rig);
    if (originalPlaceHandWorld) {
      rig.blendsGripBeforeShoulderAim = true; // Secondary-span wrapper delegates partial blends to this final pose owner.
      rig.placeHandWorld = function shoulderAimPlaceHandWorld(side, worldPosition, worldQuaternion, modelCalibration = null, gripInfluence = 1) {
        const result = originalPlaceHandWorld(side, worldPosition, worldQuaternion, modelCalibration); // Forward the calibration child payload unchanged; proximal targeting owns only the socket quaternion.
        if (result) {
          freeSide[side] = false;
          const influence = clamp01(gripInfluence); // Explicit secondary/dual/idle grip weight, applied to the raw endpoints.
          if (side === 'left' && leftIdleValid && influence < 0.9999) {
            const socket = socketFor(side);
            if (socket) {
              socket.position.lerp(leftIdlePosition, 1 - influence);
              socket.quaternion.slerp(leftIdleQuaternion, 1 - influence);
              socket.updateMatrix?.();
            }
          }
          captureAuthoredBase(side);
          aimSide(side);
        }
        return result;
      };
    }

    const originalSetSideIdle = rig.setSideIdle?.bind(rig);
    if (originalSetSideIdle) {
      rig.setSideIdle = function shoulderAimSetSideIdle(side, fallbackPose = null) {
        const result = originalSetSideIdle(side, fallbackPose);
        freeSide[side] = true;
        alignFreeHandToFallbackAnchor(side, fallbackPose);
        captureAuthoredBase(side);
        if (side === 'left') captureLeftIdleBase();
        aimSide(side);
        return result;
      };
    }

    const originalUseIdlePose = rig.useIdlePose?.bind(rig);
    if (originalUseIdlePose) {
      rig.useIdlePose = function shoulderAimUseIdlePose(fallbackPoses = null) {
        const result = originalUseIdlePose(fallbackPoses);
        freeSide.left = true;
        freeSide.right = true;
        alignFreeHandToFallbackAnchor('left', fallbackPoses?.left || null);
        alignFreeHandToFallbackAnchor('right', fallbackPoses?.right || null);
        captureAuthoredBase('left');
        captureAuthoredBase('right');
        captureLeftIdleBase();
        aimAll();
        return result;
      };
    }

    const guideController = {
      refresh() { for (const side of ['left', 'right']) updatePaperArmGuide(side, shoulderInParent(side)); },
      dispose() {
        for (const guide of Object.values(paperArmBySide)) {
          if (!guide) continue;
          guide.root.parent?.remove?.(guide.root);
          guide.upper.geometry?.dispose?.();
          guide.lower.geometry?.dispose?.();
          guide.elbow.geometry?.dispose?.();
          guide.axis.geometry?.dispose?.();
          guide.axisMaterial?.dispose?.();
          guide.material?.dispose?.();
        }
      },
    }; // Registered below so the editor can toggle guides without rebuilding avatars.
    activeGuideControllers.add(guideController);

    const originalDispose = rig.dispose?.bind(rig);
    rig.dispose = function shoulderAimDispose() {
      disposed = true;
      unsubscribePoints?.();
      activeGuideControllers.delete(guideController);
      guideController.dispose();
      return originalDispose?.();
    };

    const originalDebug = rig.getDebug?.bind(rig);
    rig.getDebug = function shoulderAimDebug() {
      return {
        ...(originalDebug?.() || {}),
        shoulderCompass: {
          mode: 'hand-local-two-hinge',
          targetFeature: 'elbow',
          wristProximalAxis: '+Y',
          componentSpace: 'hand-local',
          allowedHinges: { grip: '+X', palmNormal: '-Z' },
          paperArmGuide: {
            visible: paperArmGuideVisible,
            authoritative: false,
            elbowPoseAuthoritative: true,
            jointLimitsApplied: false,
            sides: Object.fromEntries(['left', 'right'].map(side => [
              side,
              paperArmBySide[side]?.root?.userData ? { ...paperArmBySide[side].root.userData } : null,
            ])),
          },
          scanState,
          scanError,
          shoulderSource: { ...shoulderSource },
          idlePositionRule: 'shoulder-x + posterior-y + fallback-y-offset',
          resolvedPosteriorY: posteriorYInParent(),
          sides: { left: aimDebugForSide('left'), right: aimDebugForSide('right') },
        },
      };
    };

    return rig;
  }

  const wrappedAttach = function shoulderAimAttach(THREE, parent, options = {}) {
    const rig = originalAttach(THREE, parent, options);
    return rig ? installShoulderAim(THREE, rig, options) : rig;
  };
  wrappedAttach.__hobunjiShoulderAimWrapped = true;
  hands.attach = wrappedAttach;

  global.ProceduralHandShoulderAim = Object.freeze({
    mode: 'hand-local-two-hinge',
    componentSpace: 'hand-local',
    targetFeature: 'elbow',
    wristProximalAxis: '+Y',
    allowedHinges: Object.freeze({ grip: '+X', palmNormal: '-Z' }),
    solveLocalHingeAngles,
    solveLocalHingeAnglesForAxis, // Parrot palm→cap bone; reduces to solveLocalHingeAngles for +Y.
    solveTwoBoneElbow, // Parrot arm: elbow generated when the palm→cap bone is too long for the shoulder.
    wristHingeLeeway,
    idleWeights: Object.freeze({ grip: 1, palmNormal: 1 }),
    activeWeights: Object.freeze({ grip: 0, palmNormal: 1 }),
    setPaperArmGuideVisible(value) {
      paperArmGuideVisible = value === true;
      for (const controller of activeGuideControllers) controller.refresh();
      return paperArmGuideVisible;
    },
    get paperArmGuideVisible() { return paperArmGuideVisible; },
    refreshPaperArmGuides() {
      for (const controller of activeGuideControllers) controller.refresh();
    },
  });
})(window);
