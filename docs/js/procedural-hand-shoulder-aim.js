// Hand-only proximal arm targeting. Painted arm sprites remain untouched.
//
// Shoulder targets come from attachment-rig profiles when present. Legacy manually
// authored 200x200 points and portrait-hand-shoulder-scan.js remain fallbacks.
// The socket is the grip origin; the actual wrist is the calibrated GLB cap.
// The proximal +Y anatomical axis targets the pose-authored elbow from that cap.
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

  // Authored elbow coordinates are a preference, not permission to stretch
  // an arm. A point whose distances to the shoulder and wrist add to L lies
  // on a prolate spheroid with those endpoints as foci. Keep any reachable
  // authored point exactly; otherwise project its midpoint-relative ray onto
  // the envelope. If even the wrist is too far away, the straight segment is
  // the least impossible geometry and the diagnostics still report the error.
  function limitAuthoredElbow(point, shoulder, wrist, reach) {
    const dx=wrist.x-shoulder.x,dy=wrist.y-shoulder.y,dz=wrist.z-shoulder.z;
    const span=Math.hypot(dx,dy,dz);
    const raw=Math.hypot(point.x-shoulder.x,point.y-shoulder.y,point.z-shoulder.z)
      +Math.hypot(point.x-wrist.x,point.y-wrist.y,point.z-wrist.z);
    if(!(reach>0)||!Number.isFinite(raw)||raw<=reach+1e-9)return false;
    const cx=shoulder.x+dx*.5,cy=shoulder.y+dy*.5,cz=shoulder.z+dz*.5;
    const px=point.x-cx,py=point.y-cy,pz=point.z-cz;
    if(span<1e-12){
      const factor=reach/(2*Math.hypot(px,py,pz));
      point.set(cx+px*factor,cy+py*factor,cz+pz*factor);return true;
    }
    const nx=dx/span,ny=dy/span,nz=dz/span;
    const along=px*nx+py*ny+pz*nz;
    if(span>=reach-1e-9){
      const t=Math.max(-span*.5,Math.min(span*.5,along));
      point.set(cx+nx*t,cy+ny*t,cz+nz*t);return true;
    }
    const major=reach*.5,minor=Math.sqrt(Math.max(0,reach*reach-span*span))*.5;
    const perpendicular=Math.hypot(px-nx*along,py-ny*along,pz-nz*along);
    const factor=1/Math.hypot(along/major,perpendicular/minor);
    point.set(cx+px*factor,cy+py*factor,cz+pz*factor);
    return true;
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
    const shoulderSurfaceSource = { left: 'legacy', right: 'legacy' }; // Debug distinguishes an actual skinned pixel from a fallback.
    const shoulderPixels = { left: {x:0,y:0}, right: {x:0,y:0} }; // Per-side continuous source coordinates for the cached skin sampler.
    const shoulderSamplers = { left: null, right: null }; // One compiled triangle per shoulder, never shared between actors or sides.
    const profileShoulderScratch = new THREE.Vector3(); // Reused for resolving the floor-relative authored profile.
    const legacyFloorScratch = new THREE.Vector3(); // Undeformed shoulder held while the skinned sample reuses shoulderParent.
    const localWristProximalAxis = new THREE.Vector3(0, 1, 0); // Real GLB convention: fingers are local -Y, so +Y points from wrist back up the forearm.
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
    const actualWrist = new THREE.Vector3(); // Final model cap in socket-parent space, shared by the elbow and guide.
    const wristOffsetScratch = new THREE.Vector3();
    const neutralWrist = new THREE.Vector3();
    const neutralWristAnchored = {left:false,right:false}; // Default free hands use the rig's wrist target, explicit contact poses keep their authored grip.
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
      grip: new THREE.Vector3(),
      elbow: new THREE.Vector3(),
      diagnosticArmLength: null,
      upperArmLength: null,
      forearmLength: null,
      authoredPolylineLength: null,
      resolvedPolylineLength: null,
      elbowReachClamped: false,
      shoulderWristDistance: null,
      elbowSource: 'unknown',
      authoredElbowOffset: null,
      authoredQuaternion: new THREE.Quaternion(),
      targetDirectionLocal: new THREE.Vector3(),
      gripAngle: 0,
      palmNormalAngle: 0,
      appliedGripAngle: 0,
      appliedPalmNormalAngle: 0,
      residualRad: 0,
      authoredResidualRad: 0,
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

    function aimDebugForSide(side) {
      const snap = aimDebugSnapshotBySide[side];
      if (!snap.valid) return debugBySide[side];
      const toDeg = THREE.MathUtils.radToDeg;
      return {
        weights: { ...snap.weights },
        applied: snap.weights.grip > 0 || snap.weights.palmNormal > 0,
        source: snap.source,
        shoulder: { x: snap.shoulder.x, y: snap.shoulder.y, z: snap.shoulder.z },
        wrist: { x: snap.wrist.x, y: snap.wrist.y, z: snap.wrist.z },
        grip: { x:snap.grip.x, y:snap.grip.y, z:snap.grip.z }, // Distinguishes the actual proximal cap from the weapon socket.
        elbow: { x: snap.elbow.x, y: snap.elbow.y, z: snap.elbow.z },
        diagnosticArmLength: snap.diagnosticArmLength,
        upperArmLength: snap.upperArmLength,
        forearmLength: snap.forearmLength,
        authoredPolylineLength: snap.authoredPolylineLength,
        resolvedPolylineLength: snap.resolvedPolylineLength,
        elbowReachClamped: snap.elbowReachClamped,
        shoulderWristDistance: snap.shoulderWristDistance,
        elbowSource: snap.elbowSource,
        authoredElbowOffset: snap.authoredElbowOffset,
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
      aimedWristAxis.copy(localWristProximalAxis).applyQuaternion(anatomicalOutput).normalize();
      targetDirection.copy(snap.elbow).sub(rig.copyWristLocal?.(side,actualWrist)||socket.position);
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
      const transformed = global.hobunjiTransformSpeciesId?.(rig.speciesId) || rig.speciesId;
      return characters[`${rig.speciesId}::${rig.gender}`] || characters[`${transformed}::${rig.gender}`] || null;
    }

    function profileShoulderInParent(side) {
      const fixed=avatarRoot.userData?.instanceHandShoulders?.[side]; // Instance anchors are already transformed by the portrait-binding owner; do not shift again.
      if(fixed){shoulderSource[side]='instance-portrait-anchor';return profileShoulderScratch.set(fixed.x,fixed.y,fixed.z);}
      const anchorName = side === 'left' ? 'leftHandShoulder' : 'rightHandShoulder';
      const profile = attachmentRigProfile(); // Reads live so dragging the author gizmo updates the rendered idle hand immediately.
      const raw = profile?.anchors?.[anchorName]?.position;
      if (![raw?.x, raw?.y, raw?.z].every(value => Number.isFinite(Number(value)))) return null;
      // Reach queries and diagnostic guides also call this outside placeHandWorld.
      // Use the same portrait-binding owner there rather than unscaled adult coordinates.
      const space = global.HobunjiCharacterPortraitAnchorSpace;
      const metrics = space?.metricsForAvatarRoot?.(avatarRoot, profile);
      const position = metrics ? space.resolveAnchor(profile, anchorName, metrics) || raw : raw;
      shoulderSource[side] = 'attachment-rig-profile';
      return profileShoulderScratch.set(Number(position.x), Number(position.y), Number(position.z));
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

    // Live arm shoulder: the same source pixel on the deformed, skinned
    // portrait surface. null keeps the rigid/spine-curve fallback.
    function sampleShoulderSurface(side, point) {
      shoulderSurfaceSource[side] = 'legacy';
      const api = global.PNGPlaneAvatar;
      const portrait = api?.resolveSkinnedPortraitRoot?.(avatarRoot) || avatarRoot;
      const data = portrait?.userData, plane = data?.neckRig?.available ? data.neckRig.skinnedPlane : null;
      const canvas = data?.sourceCanvas || sourceCanvas;
      if (!plane || !canvas || !api?.resolveSkinnedPixelWorldPosition) return null;
      const pixel = shoulderPixels[side];
      if (!bindSourcePixel(plane, Number(data.portraitModelWidth) || modelWidth, Number(data.portraitModelHeight) || modelHeight,
        Number(canvas.naturalWidth || canvas.width), Number(canvas.naturalHeight || canvas.height),
        api.getPortraitsFlipped?.() === true, point, pixel)) return null;
      // Reuse the shoulder-pet runtime's compiled barycentric sampler in the
      // hot path; it touches only the contributing bones. Legacy editors with
      // no sampler loaded use the exact same canonical CPU skinning resolver.
      const factory = global.ShoulderPetAttachmentRuntime?.createPerchSampler;
      if (!shoulderSamplers[side] && factory) shoulderSamplers[side] = factory(THREE);
      const world = shoulderSamplers[side]
        ? shoulderSamplers[side](portrait, pixel, shoulderWorld)
        : api.resolveSkinnedPixelWorldPosition(portrait, pixel, shoulderWorld);
      if (!world || !Number.isFinite(world.x) || !Number.isFinite(world.y) || !Number.isFinite(world.z)) return null;
      addPixelDepth(plane, pixel.depth, shoulderWorld);
      shoulderSurfaceSource[side] = 'live-skinned-pixel';
      // The avatar's visual facing, scale, neck/head weighting and spine pose
      // are already baked into this world point. Never apply spineLowered again.
      return parent.worldToLocal(shoulderParent.copy(shoulderWorld));
    }

    // Authored / scanned shoulder before any spine or skin deformation. The
    // weapon-rest binding below selects its source pixel from this point.
    function rawShoulderInParent(side) {
      const profileShoulder = profileShoulderInParent(side); // Authored, before spine/head deformation.
      if (profileShoulder) return shoulderParent.copy(profileShoulder);
      const source = shoulderAvatar[side];
      if (!source) return null;
      shoulderWorld.copy(source);
      avatarRoot.updateWorldMatrix?.(true, false);
      avatarRoot.localToWorld(shoulderWorld);
      shoulderParent.copy(shoulderWorld);
      parent.updateWorldMatrix?.(true, false);
      parent.worldToLocal(shoulderParent);
      return shoulderParent;
    }

    // Live arm shoulder: the same source pixel on the deformed, skinned
    // portrait surface; rigid/legacy/depth-authored points use the spine curve.
    function shoulderInParent(side) {
      const raw = rawShoulderInParent(side); // shoulderParent scratch: read before sampling overwrites it.
      if (!raw) return null;
      legacyFloorScratch.copy(raw);
      return sampleShoulderSurface(side, legacyFloorScratch) || spineLowered(shoulderParent.copy(legacyFloorScratch));
    }

    // Weapon rest follows the same source-pixel skinning contract as a shoulder pet.
    // Do not feed a spine-deformed hand target back into source-pixel selection.
    const restLeft = new THREE.Vector3(), restLocal = new THREE.Vector3();
    // (Declared here, hoisted for sampleShoulderSurface above.) One mapping from an undeformed hand-parent point to the portrait's
    // continuous source pixel, shared by the live arm shoulders and the Heavy
    // Neutral shoulder rest. The skinned plane's own local frame already
    // carries any mirroring, child widening or bounded-mesh placement; the
    // shared UV-aware samplers then take source-image coordinates.
    const pixelScratch = new THREE.Vector3(), pixelDepthScratch = new THREE.Vector3();
    function bindSourcePixel(plane, width, height, pxW, pxH, flipped, localPoint, out) {
      if (!plane || !(width > 0) || !(height > 0) || !(pxW > 0) || !(pxH > 0)) return false;
      parent.updateWorldMatrix?.(true, false);
      parent.localToWorld(pixelScratch.copy(localPoint));
      plane.updateWorldMatrix?.(true, false);
      plane.worldToLocal(pixelScratch);
      const x = (pixelScratch.x / width + .5) * pxW, y = (.5 - pixelScratch.y / height) * pxH;
      if (!(x >= 0 && x <= pxW && y >= 0 && y <= pxH)) return false;
      out.x = flipped ? pxW - x : x; out.y = y; out.depth = pixelScratch.z;
      return true;
    }
    // A fixed material offset from the skinned surface along the plane normal.
    function addPixelDepth(plane, depth, world) {
      if (!depth) return world;
      plane.localToWorld(pixelDepthScratch.set(0, 0, depth));
      world.add(pixelDepthScratch.sub(plane.localToWorld(pixelScratch.set(0, 0, 0))));
      return world;
    }

    let restSampler=null; // Reuse the shoulder-pet's cached exact triangle sampler when available.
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
        pixel.bindCount=(pixel.bindCount||0)+1;
        // The raw hand anchors are physical coordinates. Convert once to
        // source-image coordinates for the shared UV-aware sampler.
        if(!bindSourcePixel(plane,width,height,pxW,pxH,flipped,restLocal,pixel)){pixel.x=pixel.y=null;pixel.depth=0;}
      }
      parent.localToWorld(neutralWorld.copy(pixel.raw)); // Undeformed reference for initial haft projection.
      if(plane&&pixel.x!==null){
        restSampler ||= global.ShoulderPetAttachmentRuntime?.createPerchSampler?.(THREE);
        const sampled=restSampler?restSampler(portrait,pixel,liveWorld):
          api?.resolveSkinnedPixelWorldPosition?.(portrait,pixel,liveWorld);
        if(sampled&&Number.isFinite(liveWorld.x)&&Number.isFinite(liveWorld.y)&&Number.isFinite(liveWorld.z)){
          // Depth is a fixed material offset from the skinned surface.
          addPixelDepth(plane,pixel.depth,liveWorld);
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
      liveWorld.copy(spineLowered(restLocal.copy(pixel.raw)));
      parent.localToWorld(liveWorld);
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

    rig.shoulderPositionLocal = (side,out) => { const point=shoulderInParent(side);return point ? out.copy(point) : null; }; // Paired poses capture the same authored/scanned shoulder the existing hand aim uses.
    rig.elbowPositionLocal = (side,out) => { const shoulder=shoulderInParent(side);if(!shoulder)return null;return resolveElbowInParent(side,shoulder,out)?.elbow||null; }; // The same halfway elbow the hand aims at and the guide draws.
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

    // rig.armLengthForSide stays the Animation Author's value: shoulder anchor to
    // the resting hand point (HOBUNJI_ATTACHMENT_RIG_MATH.characterArmLength,
    // cached on the avatar as armLengthBySide). Reach is measured to that same
    // hand point everywhere; it is never re-derived here.

    function alignFreeHandToFallbackAnchor(side, fallbackPose = null) {
      const socket = socketFor(side); // Free-hand socket whose idle position follows shoulder X and posterior Y.
      const shoulder = shoulderInParent(side); // Resolved rig/manual/scanned shoulder point in the socket parent's local space.
      if (!socket || !shoulder) return false;
      socket.position.x = shoulder.x + (Number(fallbackPose?.position?.x) || 0); // Walk/idle poses author x = 0; gameplay poses (crawl) may reach sideways.
      socket.position.y = posteriorYInParent() + armLengthOffsetY() + (Number(fallbackPose?.position?.y) || 0);
      socket.position.z = Number(fallbackPose?.position?.z)||0; // Refresh from the authored rest target, never from a previously corrected palm.
      const contactWeight = fallbackPose?.targetLocal ? Math.max(0, Math.min(1, Number(fallbackPose.targetWeight) || 0)) : 0;
      if (contactWeight > 0) socket.position.lerp(fallbackPose.targetLocal, contactWeight); // Optional anatomical contact for free-hand gestures; target is already in socket-parent space.
      neutralWristAnchored[side]=!fallbackPose?.overridden&&contactWeight<=0; // Explicit gameplay/gesture contact poses are grip-space and must not be moved.
      if(!fallbackPose?.overridden){
        global.HeldGroundPose?.constrainFreeHand?.(parent,socket,shoulder,rig.armLengthForSide?.(side),modelHeight);
        // Keep the old authored neutral GLB placement. aimSide converts
        // its physical wrist to an anchor before any hinge rotation, then
        // derives the palm from it; no artificial extension of the arm.
      }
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

    // The elbow is halfway between the shoulder anchor and the wrist (the cyan
    // hand-socket ball, where the hand model actually joins the arm, not the
    // grip point inside the palm): equidistant from both, with upper arm and
    // forearm each half of the Animation Author arm length (shoulder,
    // posterior Y, length offset %), which is measured to that same wrist. A fully reached hand puts it
    // at the exact midpoint; a closer hand bends it out on the bisecting plane
    // toward the authored pose elbow (keyframes are never modified). Without an
    // authored elbow it stays at the exact midpoint, so the hand keeps aiming
    // back up the arm instead of at an invented bend (which floated idle hands).
    const elbowMid = new THREE.Vector3(), elbowAxis = new THREE.Vector3(), elbowBend = new THREE.Vector3();
    const elbowWrist = new THREE.Vector3();
    // Parrot wings (Kenkari, Rakako'an): the wing's wrist is the elbow, and the
    // upper arm from the shoulder to it is half a regular upper arm (a quarter
    // of the Animation Author arm length). The wing itself is the forearm.
    const RIGID_WING_UPPER_ARM = 0.25;
    function rigidWingUpperArm(side, armReach = null) {
      return (armReach || rig.armLengthForSide?.(side) || armGuideLength(side)) * RIGID_WING_UPPER_ARM;
    }
    // Two-bone placement of a held wing's elbow: upper arm from the shoulder,
    // wing (grip to wrist) from the grip. Of all elbows those lengths allow, it
    // takes the one closest to the pose's authored elbow (heavy stance etc.);
    // without one it bends downward.
    const wingAxis = new THREE.Vector3(), wingPole = new THREE.Vector3();
    function rigidWingElbow(shoulder, grip, upper, wing, out, authored = null) {
      wingAxis.copy(grip).sub(shoulder);
      const d = wingAxis.length();
      if (!(d > 1e-9)) return out.copy(shoulder).setY(shoulder.y - upper);
      wingAxis.multiplyScalar(1 / d);
      if (d >= upper + wing || d <= Math.abs(upper - wing)) return out.copy(shoulder).addScaledVector(wingAxis, upper);
      const along = (upper * upper - wing * wing + d * d) / (2 * d);
      const height = Math.sqrt(Math.max(0, upper * upper - along * along));
      if (authored) wingPole.set(Number(authored.x) || 0, Number(authored.y) || 0, Number(authored.z) || 0); // Shoulder-relative authored elbow.
      else wingPole.set(0, -1, 0);
      wingPole.addScaledVector(wingAxis, -wingPole.dot(wingAxis)); // Perpendicular to the shoulder-grip line.
      if (wingPole.lengthSq() < 1e-10) wingPole.set(0, -1, 0).addScaledVector(wingAxis, wingAxis.y);
      if (wingPole.lengthSq() < 1e-10) wingPole.set(0, 0, 1).addScaledVector(wingAxis, -wingAxis.z);
      wingPole.normalize();
      return out.copy(shoulder).addScaledVector(wingAxis, along).addScaledVector(wingPole, height);
    }
    function resolveElbowInParent(side, shoulder, target = guideElbow, wrist = null, armReach = null) {
      const socket = socketFor(side);
      if (!socket || !shoulder) return null;
      const hand = wrist || rig.copyWristLocal?.(side, elbowWrist) || socket.position; // The wrist the author's arm length is measured to.
      if (rig.rigidArm) { // A wing's wrist is the elbow: a short upper arm, then the rigid wing as the forearm.
        const upper = rigidWingUpperArm(side, armReach);
        const span = hand.distanceTo(shoulder);
        if (span > 1e-9) target.copy(hand).sub(shoulder).multiplyScalar(upper / span).add(shoulder);
        else target.copy(shoulder).y -= upper;
        const authored = poseRuntime?.currentElbow?.(side, avatarRoot) || null; // Reported; the wing IK bends toward it.
        return { elbow: target, source: 'rigid-wing', authoredOffset: authored ? { x: authored.x, y: authored.y, z: authored.z } : null, diagnosticArmLength: upper, upperArmLength: upper,
          forearmLength: target.distanceTo(hand), shoulderWristDistance: span, authoredPolylineLength: upper,
          resolvedPolylineLength: upper + target.distanceTo(hand), elbowReachClamped: false };
      }
      const authoredOffset = poseRuntime?.currentElbow?.(side, avatarRoot) || null; // Shoulder-relative bend hint in the same local space.
      const armLength = armReach || rig.armLengthForSide?.(side) || armGuideLength(side);
      const half = armLength / 2;
      elbowMid.copy(shoulder).add(hand).multiplyScalar(.5);
      elbowAxis.copy(hand).sub(shoulder);
      const span = elbowAxis.length();
      const bendHeight = authoredOffset && span > 1e-9 && span < armLength ? Math.sqrt(Math.max(0, half * half - span * span / 4)) : 0;
      target.copy(elbowMid);
      if (bendHeight > 0) {
        elbowAxis.multiplyScalar(1 / span);
        elbowBend.set(shoulder.x + Number(authoredOffset.x || 0), shoulder.y + Number(authoredOffset.y || 0), shoulder.z + Number(authoredOffset.z || 0)).sub(elbowMid);
        elbowBend.addScaledVector(elbowAxis, -elbowBend.dot(elbowAxis)); // An authored elbow on the shoulder-hand line leaves the midpoint.
        if (elbowBend.lengthSq() > 1e-12) target.addScaledVector(elbowBend.normalize(), bendHeight);
      }
      const upperArmLength = target.distanceTo(shoulder);
      const forearmLength = target.distanceTo(hand);
      return {
        elbow: target,
        source: authoredOffset ? 'pose-authored-bend' : 'halfway-midpoint',
        authoredOffset: authoredOffset ? { x: authoredOffset.x, y: authoredOffset.y, z: authoredOffset.z } : null,
        diagnosticArmLength: armLength,
        upperArmLength,
        forearmLength,
        shoulderWristDistance: span,
        authoredPolylineLength: armLength,
        resolvedPolylineLength: upperArmLength + forearmLength,
        elbowReachClamped: span > armLength + 1e-9, // Hand beyond reach: straight arm, reported rather than hidden.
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
      const wrist = makeBall(`${side}_paper_wrist`, 0x22d3ee);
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
      const wrist=rig.copyWristLocal?.(side,actualWrist)||socket.position;
      placePaperStrip(guide.upper, shoulder, elbow);
      placePaperStrip(guide.lower, elbow, wrist); // Equal halves end at the wrist ball the arm length is measured to.
      guideWristBasis.identity();
      if (!freeSide[side]) rig.copyGripWristBasis?.(side, guideWristBasis);
      guideWristAxis.copy(localWristProximalAxis).applyQuaternion(guideWristBasis).applyQuaternion(socket.quaternion).normalize().multiplyScalar(modelHeight * 0.20).add(wrist);
      placePaperStrip(guide.axis, wrist, guideWristAxis); // White is the target ray; magenta is the hand's measured proximal direction.
      guide.elbow.position.copy(elbow);
      guide.shoulder.position.copy(shoulder);
      guide.wrist.position.copy(wrist);
      guide.elbow.visible = true; // Every arm has an elbow (a wing's is its wrist).
      // placePaperStrip hides a zero-length bone.
      guide.root.userData.armLength = elbowSolve.diagnosticArmLength;
      guide.root.userData.armLengthSource = avatarRoot.userData?.armLengthSource || 'fallback';
      guide.root.userData.upperArmLength = elbowSolve.upperArmLength;
      guide.root.userData.forearmLength = elbowSolve.forearmLength;
      guide.root.userData.authoredPolylineLength = elbowSolve.authoredPolylineLength;
      guide.root.userData.resolvedPolylineLength = elbowSolve.resolvedPolylineLength;
      guide.root.userData.elbowReachClamped = elbowSolve.elbowReachClamped;
      guide.root.userData.shoulderWristDistance = elbowSolve.shoulderWristDistance;
      guide.root.userData.elbowSource = elbowSolve.source;
      guide.root.userData.authoredElbowOffset = elbowSolve.authoredOffset ? { ...elbowSolve.authoredOffset } : null;
      guide.root.userData.resolvedElbow = { x: elbow.x, y: elbow.y, z: elbow.z };
      guide.root.visible = true;
      guide.root.updateMatrixWorld?.(true);
    }

    // One common two-hinge solution for the prospective reach calculation and
    // the live hand. The grip remains the animation-owned pivot.
    function solveWristOrientation(side, shoulder, wrist, base, basis, held, weights, elbowSolve, out) {
      // A midpoint elbow lies on the straight shoulder-hand line; aim along that
      // line (at the shoulder) as before, since the wrist sits off it and aiming
      // at a nearby midpoint would twist the hand. Only an authored bend moves the aim.
      const elbow=elbowSolve?.source==='pose-authored-bend'||elbowSolve?.source==='rigid-wing-hang'?elbowSolve.elbow:shoulder;
      targetDirection.copy(elbow).sub(wrist);
      if(targetDirection.lengthSq()<1e-10){
        out.copy(base);solvedAim.gripAngle=solvedAim.palmNormalAngle=solvedAim.appliedGripAngle=solvedAim.appliedPalmNormalAngle=0;return false;
      }
      targetDirection.normalize();

      inverseWristBasis.copy(basis).invert();
      inverseAuthoredQuaternion.copy(base).invert();
      localTargetDirection.copy(targetDirection).applyQuaternion(inverseAuthoredQuaternion).applyQuaternion(inverseWristBasis).normalize();
      const solvedHinges = solveLocalHingeAngles(localTargetDirection);
      const gripAngle = solvedHinges.grip; // Local +X hinge moves the +Y proximal axis out of the palm plane.
      const palmNormalAngle = solvedHinges.palmNormal; // Local -Z hinge turns the +Y proximal axis within the palm plane.
      // A gripped hand has the same wrist limits for a shoulder or elbow target.
      // Only ungripped legacy idle retains its palm-only fallback.
      const rigid = rig.rigidArm === true; // A wing turns at the shoulder, so no wrist range applies and it aims fully.
      const gripWeight = rigid ? 1 : held || elbowSolve?.source === 'pose-authored-bend' ? weights.grip : 0;
      const palmWeight = rigid ? 1 : weights.palmNormal;
      if (rigid) wristLeeway.grip = wristLeeway.palmNormal = 0;
      else wristHingeLeeway(gripAngle, palmNormalAngle, side, wristLeeway);
      const appliedGripAngle = (gripAngle - wristLeeway.grip) * gripWeight;
      const appliedPalmNormalAngle = (palmNormalAngle - wristLeeway.palmNormal) * palmWeight;

      // Within both limits, preserve the authored orientation exactly. Otherwise
      // compose target * inverse(allowed) in hinge order, rather than subtracting
      // two noncommuting angles. Zero grip correction keeps the palm-only path.
      if (appliedGripAngle === 0) {
        localCorrectionQuaternion.setFromAxisAngle(localPalmNormalAxis, appliedPalmNormalAngle);
      } else {
        gripCorrectionQuaternion.setFromAxisAngle(localGripAxis, appliedGripAngle);
        palmNormalCorrectionQuaternion.setFromAxisAngle(localPalmNormalAxis, wristLeeway.palmNormal * palmWeight + appliedPalmNormalAngle);
        wristLeewayInverse.setFromAxisAngle(localPalmNormalAxis, -wristLeeway.palmNormal * palmWeight);
        localCorrectionQuaternion.copy(palmNormalCorrectionQuaternion).multiply(gripCorrectionQuaternion).multiply(wristLeewayInverse).normalize();
      }
      localCorrectionQuaternion.premultiply(basis).multiply(inverseWristBasis); // Return the anatomical correction to the generic grip socket.

      out.copy(base).multiply(localCorrectionQuaternion).normalize();
      solvedAim.gripAngle=gripAngle;solvedAim.palmNormalAngle=palmNormalAngle;
      solvedAim.appliedGripAngle=appliedGripAngle;solvedAim.appliedPalmNormalAngle=appliedPalmNormalAngle;
      return true;
    }
    const solvedAim={gripAngle:0,palmNormalAngle:0,appliedGripAngle:0,appliedPalmNormalAngle:0}; // Reused diagnostics for both solve paths.
    const rigidHang={source:'rigid-wing-hang',elbow:new THREE.Vector3()}; // Idle wing aim target, mirrored above the elbow.
    const rigidAimTarget=new THREE.Vector3(); // The point each wing aims its wrist end at this frame.
    function aimSide(side) {
      if (disposed) return false;
      const socket = socketFor(side);
      const shoulder = shoulderInParent(side);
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
      const armReach=rig.armLengthForSide(side); // Avoid repeatedly resolving the same reference during the bounded wrist solve.
      wristBasis.identity();
      if (!freeSide[side]) rig.copyGripWristBasis?.(side, wristBasis);
      // Predict the actual cap rather than the raw socket. Held grips retain
      // their authored translation; ordinary idle poses pivot around the wrist.
      const rigidIdle=freeSide[side]&&neutralWristAnchored[side]&&rig.rigidArm;
      if(rigidIdle){
        // A wing's wrist is the elbow, a short upper arm below the shoulder
        // toward the authored rest point (posterior Y + length offset), and the
        // wing hangs on toward that rest point from there.
        const authoredElbow=poseRuntime?.currentElbow?.(side,avatarRoot)||null; // Nearest reachable point to an authored elbow, if the pose has one.
        if(authoredElbow)rigidHang.elbow.set(Number(authoredElbow.x)||0,Number(authoredElbow.y)||0,Number(authoredElbow.z)||0);
        else rigidHang.elbow.copy(socket.position).sub(shoulder);
        if(rigidHang.elbow.lengthSq()<1e-10)rigidHang.elbow.set(0,-1,0);
        neutralWrist.copy(shoulder).addScaledVector(rigidHang.elbow.normalize(),rigidWingUpperArm(side,armReach));
        rigidHang.elbow.copy(neutralWrist).multiplyScalar(2).sub(socket.position); // Aim the wrist end away from the rest point.
        rigidAimTarget.copy(rigidHang.elbow);
        solveWristOrientation(side,shoulder,neutralWrist,authoredQuaternion,wristBasis,false,weights,rigidHang,outputQuaternion);
        if(rig.copyWristOffsetLocal?.(side,wristOffsetScratch,outputQuaternion,null))socket.position.copy(neutralWrist).sub(wristOffsetScratch);
        actualWrist.copy(neutralWrist);
      }else if(freeSide[side]&&neutralWristAnchored[side]){
        neutralWrist.copy(rig.copyWristLocal?.(side,actualWrist)||socket.position);
        const restElbow=resolveElbowInParent(side,shoulder,guideElbow,neutralWrist,armReach);
        solveWristOrientation(side,shoulder,neutralWrist,authoredQuaternion,wristBasis,false,weights,restElbow,outputQuaternion);
        if(rig.copyWristOffsetLocal?.(side,wristOffsetScratch,outputQuaternion,null))socket.position.copy(neutralWrist).sub(wristOffsetScratch);
        actualWrist.copy(neutralWrist);
      }else{
        const calibration=undefined; // Read the already-installed visual child, not another model lookup.
        if(rig.copyWristOffsetLocal?.(side,actualWrist,authoredQuaternion,calibration))actualWrist.add(socket.position);
        else actualWrist.copy(socket.position);
        outputQuaternion.copy(authoredQuaternion);
        if(rig.rigidArm){
          // A held wing pivots about its grip: place the elbow by two-bone IK
          // and point the wing from the grip at it, so its wrist lands there.
          const wing=rig.copyWristOffsetLocal?.(side,wristOffsetScratch,authoredQuaternion,calibration)?.length?.()||0;
          rigidWingElbow(shoulder,socket.position,rigidWingUpperArm(side,armReach),wing,rigidAimTarget,poseRuntime?.currentElbow?.(side,avatarRoot)||null);
          solveWristOrientation(side,rigidAimTarget,socket.position,authoredQuaternion,wristBasis,true,weights,null,outputQuaternion);
          if(rig.copyWristOffsetLocal?.(side,actualWrist,outputQuaternion,calibration))actualWrist.add(socket.position);
        }else for(let pass=0;pass<2;pass++){
          const nextElbow=resolveElbowInParent(side,shoulder,guideElbow,actualWrist,armReach);
          if(!solveWristOrientation(side,shoulder,actualWrist,authoredQuaternion,wristBasis,!freeSide[side],weights,nextElbow,outputQuaternion))break;
          if(pass===0&&Math.abs(outputQuaternion.dot(authoredQuaternion))>1-1e-12)break;
          if(!rig.copyWristOffsetLocal?.(side,actualWrist,outputQuaternion,calibration)){actualWrist.copy(socket.position);break;}
          actualWrist.add(socket.position);
        }
      }
      const elbowSolve=resolveElbowInParent(side,shoulder,guideElbow,actualWrist,armReach);
      const elbow=rig.rigidArm?rigidAimTarget:elbowSolve?.source==='pose-authored-bend'?elbowSolve.elbow:shoulder; // Same aim rule as solveWristOrientation.
      targetDirection.copy(elbow).sub(actualWrist).normalize();
      const {gripAngle,palmNormalAngle,appliedGripAngle,appliedPalmNormalAngle}=solvedAim;
      socket.quaternion.copy(outputQuaternion);
      const compositor = window.ActorRigCompositor; // Preserve additive effects above a clean, scale-free elbow/shoulder IK solve.
      if (!compositor?.absoluteOwner?.(socket, 'quaternion')) {
        compositor?.setSolvedBase?.(socket, 'quaternion', socket.quaternion);
      }
      socket.updateMatrix?.();
      socket.updateMatrixWorld?.(true);
      updatePaperArmGuide(side, shoulder, elbowSolve);

      anatomicalOutput.copy(outputQuaternion).multiply(wristBasis);
      aimedWristAxis.copy(localWristProximalAxis).applyQuaternion(anatomicalOutput).normalize();
      const residualRad = Math.acos(clampUnit(aimedWristAxis.dot(targetDirection)));
      const snap = aimDebugSnapshotBySide[side];
      snap.valid = true;
      snap.weights.grip = weights.grip;
      snap.weights.palmNormal = weights.palmNormal;
      snap.source = shoulderSource[side];
      snap.shoulder.set(shoulder.x, shoulder.y, shoulder.z);
      snap.wrist.copy(actualWrist);
      snap.grip.copy(socket.position);
      snap.elbow.set(elbow.x, elbow.y, elbow.z);
      snap.diagnosticArmLength = elbowSolve?.diagnosticArmLength ?? armGuideLength(side);
      snap.upperArmLength = elbowSolve?.upperArmLength ?? null;
      snap.forearmLength = elbowSolve?.forearmLength ?? null;
      snap.authoredPolylineLength = elbowSolve?.authoredPolylineLength ?? null;
      snap.resolvedPolylineLength = elbowSolve?.resolvedPolylineLength ?? null;
      snap.elbowReachClamped = elbowSolve?.elbowReachClamped ?? false;
      snap.shoulderWristDistance = elbowSolve?.shoulderWristDistance ?? null;
      snap.elbowSource = elbowSolve?.source || 'unknown';
      snap.authoredElbowOffset = elbowSolve?.authoredOffset || null;
      snap.authoredQuaternion.copy(authoredQuaternion);
      snap.targetDirectionLocal.copy(localTargetDirection);
      snap.gripAngle = gripAngle;
      snap.palmNormalAngle = palmNormalAngle;
      snap.appliedGripAngle = appliedGripAngle;
      snap.appliedPalmNormalAngle = appliedPalmNormalAngle;
      snap.residualRad = residualRad;
      snap.authoredResidualRad = Math.acos(clampUnit(localTargetDirection.y));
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
    rig.copyLeftIdlePosition = out => leftIdleValid ? out.copy(leftIdlePosition) : null; // Exact endpoint used by the partially blended secondary-grip fit.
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
        if (side === 'left') captureLeftIdleBase(); // Capture raw matching position/quaternion before either is solved.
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
            jointLimitsApplied: true,
            sides: Object.fromEntries(['left', 'right'].map(side => [
              side,
              paperArmBySide[side]?.root?.userData ? { ...paperArmBySide[side].root.userData } : null,
            ])),
          },
          scanState,
          scanError,
          shoulderSource: { ...shoulderSource },
          shoulderSurfaceSource: { ...shoulderSurfaceSource },
          shoulderSourcePixels: Object.fromEntries(['left', 'right'].map(side => [side,
            shoulderSurfaceSource[side] === 'live-skinned-pixel' ? { ...shoulderPixels[side] } : null])),
          idlePositionRule: 'preserved authored neutral grip; measure its actual GLB wrist and pivot free-hand aim about that point',
          armEndpoint: 'calibrated-glb-wrist-cap',
          referenceArmLength: {left:rig.armLengthForSide('left'),right:rig.armLengthForSide('right')},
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
    limitAuthoredElbow, // Shared anatomical path limit; original keyframes remain unmodified.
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
