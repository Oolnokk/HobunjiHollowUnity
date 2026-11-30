// Authored cinematic-camera runtime shared by dialogue and cutscene playback.
//
// Maps/locales may expose `cinematicCameras` records. The live game registers
// those records per area and can then resolve one by id, or automatically pick
// the nearest camera tagged for a dialogue NPC. Camera movement itself remains
// owned by game.js's existing updateCameraPosition() loop; this module only
// owns authoring data, selection, dialogue presentation metadata, and the
// smooth pet fade requested by a camera.
(() => {
  'use strict';

  let deps = null;
  const camerasByArea = new Map(); // areaId -> normalized authored cameras used by dialogue/cutscene camera lookup.
  let active = null; // { areaId, camera, reason } consumed by game.js's camera override.
  const appliedShots = new WeakMap();
  const appliedFocusPoints = new WeakMap(); // Reused blended look point per camera; atmosphere must follow the presented focus, not the future shot target. // Last successfully applied authored record per real camera, for render effects that need actual ownership.
  let dialogueContext = null; // Current NPC conversation, used by node-level camera swaps.
  let petFade = 0; // 0 = ordinary pet visibility, 1 = fully faded for the current cinematic shot.
  const fadedMaterials = new Map(); // mesh -> { originalMaterial, states }; temporary fade clones are restored/disposed when the shot ends.
  const capturedRoots = new Set(); // Roots already traversed for the current fade session; avoids a full retraverse every frame while a fade is active.

  function finite(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function normalizePoint(raw, fallbackY = 0) {
    const value = raw && typeof raw === 'object' ? raw : {};
    return {
      x: finite(value.x ?? value.col, 0),
      y: finite(value.y ?? value.height, fallbackY),
      z: finite(value.z ?? value.row, 0),
    };
  }

  function normalizeCamera(raw, index = 0) {
    const camera = raw && typeof raw === 'object' ? raw : {};
    const id = String(camera.id || `camera_${index + 1}`);
    const position = normalizePoint(camera.position, 0.35);
    const targetNpcId = String(camera.targetNpcId || '');
    const targetNpcPoint = camera.targetNpcPoint === 'root' ? 'root' : 'face'; // Selects the live NPC anchor that authored target offsets follow; face remains the backwards-compatible default.
    const target = normalizePoint(camera.target, targetNpcId ? 0 : 0.8); // When targetNpcId is set this is an NPC-anchor-relative offset; otherwise it remains an absolute authored point.
    const stageRaw = camera.playerStage && typeof camera.playerStage === 'object' ? camera.playerStage : null;
    return {
      ...camera,
      id,
      label: String(camera.label || id),
      position,
      target,
      targetNpcId,
      trackSpeaker: camera.trackSpeaker === true, // A fixed authored shot can follow the live cutscene/dialogue speaker instead of one permanent NPC.
      targetNpcPoint,
      targetAnchorId: String(camera.targetAnchorId || ''),
      fovDeg: Math.max(10, Math.min(120, finite(camera.fovDeg, 42))),
      blendSeconds: Math.max(0, finite(camera.blendSeconds, 0.45)),
      dialogueNpcId: String(camera.dialogueNpcId || ''),
      useForDialogue: camera.useForDialogue === true || !!camera.dialogueNpcId,
      fadePets: camera.fadePets === true,
      horizontalCameraCollision: camera.horizontalCameraCollision === true, // Width probes and non-rendered collider tiles are strictly shot-opt-in.
      stagePlayer: camera.stagePlayer === true, // Cinematic dialogue never repositions the player unless the camera explicitly opts in.
      playerStage: stageRaw ? {
        x: finite(stageRaw.x ?? stageRaw.col, position.x),
        z: finite(stageRaw.z ?? stageRaw.row, position.z),
      } : null,
    };
  }

  function init(injectedDeps) {
    deps = injectedDeps || {};
  }

  function registerArea(areaId, cameras) {
    const id = String(areaId || '');
    if (!id) return [];
    const normalized = Array.isArray(cameras)
      ? cameras.map((camera, index) => normalizeCamera(camera, index))
      : [];
    camerasByArea.set(id, normalized);
    return normalized;
  }

  function unregisterArea(areaId) {
    camerasByArea.delete(String(areaId || ''));
    if (active?.areaId === areaId) deactivate('area-unregistered');
  }

  function camerasForArea(areaId) {
    return camerasByArea.get(String(areaId || '')) || [];
  }

  function cameraForId(areaId, cameraId) {
    const id = String(cameraId || '');
    if (!id) return null;
    return camerasForArea(areaId).find(camera => camera.id === id) || null;
  }

  function resolvedTargetForCamera(areaId, cameraId) {
    const camera = cameraForId(areaId, cameraId); // Used by the in-game Map Edit camera marker so NPC-relative authored targets can be shown in their real world-space location.
    if (!camera) return null;
    const record = { areaId: String(areaId || ''), camera, targetWalker: active?.areaId === areaId && active?.camera.id === camera.id ? active.targetWalker : null, lastResolvedTarget: null }; // Temporary resolver context; unlike active dialogue state it has no playback side effects.
    return resolvedTargetFor(camera, record);
  }

  function updateCameraTransform(areaId, cameraId, transform = {}) {
    const camera = cameraForId(areaId, cameraId); // Live normalized record shared by dialogue/cutscene playback and the in-game Map Edit gizmo.
    if (!camera) return null;
    if (transform.position && typeof transform.position === 'object') camera.position = normalizePoint(transform.position, camera.position?.y ?? 0.35);
    if (transform.target && typeof transform.target === 'object') camera.target = normalizePoint(transform.target, camera.target?.y ?? (camera.targetNpcId ? 0 : 0.8));
    return camera;
  }

  function activate(areaId, cameraId, options = {}) {
    const camera = typeof cameraId === 'object'
      ? normalizeCamera(cameraId, 0)
      : cameraForId(areaId, cameraId);
    if (!camera) return null;
    const signature = JSON.stringify([camera.id, camera.shotKey || '', camera.fovDeg,
      camera.positionProvider ? 'live' : camera.position,
      camera.targetProvider ? 'live' : camera.target,
      camera.targetNpcId, camera.targetNpcPoint, camera.trackSpeaker, camera.horizontalCameraCollision]); // Snapshot authored shot identity only at activation; recreated providers and dialogue text do not start a new blend.
    if (active?.areaId === String(areaId || '') && active.signature === signature) {
      active.camera = camera;
      active.targetWalker = options.targetWalker || active.targetWalker;
      return active;
    }
    active = {
      areaId: String(areaId || ''),
      camera,
      signature,
      reason: String(options.reason || 'manual'),
      targetWalker: options.targetWalker || null,
      lastResolvedTarget: null,
      activatedAt: performance.now(),
    };
    return active;
  }


  // Orbit height authoring:
  //   default           = legacy midpoint-height orbit and eased initial face focus.
  //   focusFace         = camera stays level with the initially favored character's face.
  //   focusFaceOffset   = same face height plus orbitFaceHeightOffset world units.
  //   oppositeFaceArc   = a circular orbit tilted across the two actual face heights;
  //                       camera aims through the diameter at its antipodal point.
  function createActorOrbitShot(subjects, options = {}) {
    const T = window.THREE;
    const solo = options.singleSubject === true && subjects?.length === 1; // Opt-in for solitary boss reveals; ordinary dialogue still requires two distinct actors.
    if (!T?.Vector3 || !Array.isArray(subjects) || (!solo && subjects.length !== 2)
      || (!solo && subjects[0]?.id === subjects[1]?.id) || subjects.some(actor => !actor?.root?.position)) return null;
    const [a, b = a] = subjects;
    const pA = new T.Vector3(), pB = new T.Vector3(), mid = new T.Vector3();
    const position = new T.Vector3(), target = new T.Vector3();
    const started = performance.now();
    const zoomPercent = Math.max(25, Math.min(500, finite(options.zoomPercent, 100)));
    const radius = Math.max(0.5, finite(options.distanceTiles, 3.7)) * 100 / zoomPercent;
    const speedRad = finite(options.speedDegPerSec, 6) * Math.PI / 180;
    const focusActorId = String(options.focusActorId || '');
    const focusActor = subjects.find(actor => String(actor.id) === focusActorId) || null;
    const heightMode = (solo ? ['focusFace', 'focusFaceOffset'] : ['focusFace', 'focusFaceOffset', 'oppositeFaceArc']).includes(options.heightMode)
      ? options.heightMode : 'default';
    const faceHeightOffset = finite(options.faceHeightOffset, 0);
    const eyeRatio = Math.max(0.1, finite(options.targetHeight, 0.68));
    const faceRatio = Math.max(0.1, finite(options.faceHeightRatio, 0.85));
    // Game cutscenes pass their rig-derived face resolver. Tool-only preview scenes
    // fall back to the avatar's scaled face ratio when skinned bones are unavailable.
    function anchor(actor, out) {
      if (typeof actor.root.getWorldPosition === 'function') actor.root.getWorldPosition(out);
      else out.copy(actor.root.position);
      const fallbackRatio = heightMode === 'default' ? eyeRatio : faceRatio;
      out.y += Math.max(0.3, finite(actor.walker?.avatarHeight, 1.2) * fallbackRatio);
      if (heightMode !== 'default') {
        const liveFace = actor.faceWorldPosition?.();
        if (Number.isFinite(Number(liveFace?.y))) out.y = Number(liveFace.y);
      }
      return out;
    }
    function updateMidpoint() {
      anchor(a, pA); if(solo)pB.copy(pA);else anchor(b, pB);
      mid.copy(pA).add(pB).multiplyScalar(0.5);
      return mid;
    }
    updateMidpoint();
    const lineAngle = Math.atan2(pB.x - pA.x, pB.z - pA.z);
    const defaultAngle = lineAngle + Math.PI / 2 + (focusActor === b ? 0.38 : focusActor === a ? -0.38 : 0);
    const facingA = focusActor !== b; // Without an initial focus, start from the B-side and face A.
    const baseAngle = options.startAzimuthDeg != null && Number.isFinite(Number(options.startAzimuthDeg))
      ? Number(options.startAzimuthDeg) * Math.PI / 180
      : heightMode === 'oppositeFaceArc' ? (facingA ? 0 : Math.PI) : defaultAngle; // Camera starts opposite the focused actor's end.
    // Positive angle in this X/Z parameterization is counterclockwise viewed from above.
    // Apply a signed start offset before the first frame, so reversing direction also reverses its lead-in.
    const initialAngle = baseAngle + finite(options.startOffsetDeg, 0) * Math.PI / 180;
    const elapsed = () => Math.max(0, (performance.now() - started) / 1000);
    const orbitStartDelaySeconds = Math.max(0, finite(options.orbitStartDelaySeconds, 0)); // Optional stationary lead-in lets a cinematic blend reach the starting side before orbiting.
    const orbitElapsed = () => Math.max(0, elapsed() - orbitStartDelaySeconds);
    function arcPoint(angle, out) {
      updateMidpoint();
      const dx = pB.x - pA.x, dz = pB.z - pA.z, span = Math.hypot(dx, dz);
      const alongX = span > 1e-5 ? dx / span : 1, alongZ = span > 1e-5 ? dz / span : 0;
      const acrossX = -alongZ, acrossZ = alongX;
      const halfHeightDifference = (pB.y - pA.y) * 0.5;
      const acrossRadius = Math.hypot(radius, halfHeightDifference); // True circle in the plane tilted between the face elevations.
      const along = Math.cos(angle) * radius, across = Math.sin(angle) * acrossRadius;
      return out.set(
        mid.x + alongX * along + acrossX * across,
        mid.y + halfHeightDifference * Math.cos(angle),
        mid.z + alongZ * along + acrossZ * across,
      );
    }
    const targetProvider = () => {
      if (heightMode === 'oppositeFaceArc') return arcPoint(initialAngle + orbitElapsed() * speedRad + Math.PI, target);
      updateMidpoint();
      target.copy(mid);
      if (focusActor) {
        const source = focusActor === a ? pA : pB;
        target.lerp(source, 0.78 * Math.exp(-elapsed() / 2.3));
      }
      return target;
    };
    const positionProvider = () => {
      const angle = initialAngle + orbitElapsed() * speedRad;
      if (heightMode === 'oppositeFaceArc') return arcPoint(angle, position);
      updateMidpoint();
      const height = heightMode === 'focusFace' || heightMode === 'focusFaceOffset'
        ? (focusActor === b ? pB.y : focusActor === a ? pA.y : mid.y)
          + (heightMode === 'focusFaceOffset' ? faceHeightOffset : 0)
        : mid.y + 0.55 + radius * 0.12;
      return position.set(mid.x + Math.sin(angle) * radius, height, mid.z + Math.cos(angle) * radius);
    };
    return {
      id: String(options.id || 'actor_orbit'),
      shotKey: String(options.shotKey || String(started)),
      positionProvider, targetProvider,
      position: positionProvider().clone(), target: targetProvider().clone(),
      fovDeg: Math.max(15, Math.min(95, finite(options.fovDeg, 52))),
      blendSeconds: Math.max(0, finite(options.blendSeconds, 1)),
      dialogueFraming: false,
      horizontalCameraCollision: options.horizontalCameraCollision === true, // Passed to game.js's camera collision solve only for requesting shots.
      orbitDebug: {
        actors: subjects.map(actor => String(actor.id)), focusActorId: focusActorId || null,
        zoomPercent, radius, speedDegPerSec: speedRad * 180 / Math.PI, orbitStartDelaySeconds,
        direction: speedRad < 0 ? 'clockwise' : 'counterclockwise',
        startOffsetDeg: finite(options.startOffsetDeg, 0),
        heightMode, faceHeightOffset, targetMode: heightMode === 'oppositeFaceArc' ? 'antipodal' : 'eased-focus',
      },
    };
  }

  function createStageOrbitShot(stage, subjects, sequence = 1) {
    if (!stage || !Array.isArray(subjects) || subjects.length !== 2 || subjects[0]?.id === subjects[1]?.id) return null;
    const visit = Math.max(1, Math.floor(finite(sequence, 1))); // Count actual visited orbit cards, not authored stage indices or optional branches.
    const explicit = stage.orbitZoomPercent == null || stage.orbitZoomPercent === '' ? NaN : Number(stage.orbitZoomPercent);
    const initial = stage.orbitInitialZoomPercent == null || stage.orbitInitialZoomPercent === ''
      ? NaN : Number(stage.orbitInitialZoomPercent);
    const step = Math.max(0, finite(stage.orbitZoomStepPercent, 0));
    // A specified initial zoom is the first *visited* paragraph's zoom; later
    // resets add the same authored percentage-point step. Legacy cards preserve 100 + step * visit.
    const zoomPercent = Number.isFinite(explicit) && explicit > 0 ? explicit
      : Number.isFinite(initial) && initial > 0 ? initial + step * (visit - 1) : 100 + step * visit;
    const focusActorId = stage.orbitFocusActorId || (stage.orbitAlternateFocus ? subjects[visit % 2].id : null); // First visit favors the second actor.
    const speed = finite(stage.orbitSpeedDegPerSec, 6);
    // Legacy signed-speed shots remain unchanged. Explicit direction supports the authored
    // clockwise/clockwise/counterclockwise/counterclockwise cycle independent of focus.
    const authoredDirection = stage.orbitDirection === 'clockwise' ? -1
      : stage.orbitDirection === 'counterclockwise' ? 1 : Math.sign(speed) || 1;
    const switchEvery = Math.max(0, Math.floor(finite(stage.orbitDirectionSwitchEvery, 0)));
    const reverse = switchEvery > 0 && (Math.floor((visit - 1) / switchEvery) % 2 === 1);
    const direction = authoredDirection * (reverse ? -1 : 1);
    const startOffsetDeg = direction * Math.abs(finite(stage.orbitDirectionalStartOffsetDeg, 0));
    const shot = createActorOrbitShot(subjects, {
      id: 'cutscene_orbit_' + stage.id, shotKey: stage.id + ':' + visit, // Replaying the exact same card produces a fresh transition record.
      focusActorId, zoomPercent, distanceTiles: stage.orbitDistanceTiles,
      speedDegPerSec: Math.abs(speed) * direction, startAzimuthDeg: stage.orbitStartAzimuthDeg, startOffsetDeg,
      targetHeight: stage.orbitTargetHeight, heightMode: stage.orbitHeightMode,
      faceHeightOffset: stage.orbitFaceHeightOffset, faceHeightRatio: stage.orbitFaceHeightRatio,
      fovDeg: stage.orbitFovDeg, blendSeconds: stage.orbitInstantCut === true ? 0 : stage.orbitBlendSeconds,
      horizontalCameraCollision: stage.horizontalCameraCollision === true, // Authored orbit stage requests the optional horizontal sweep.
    });
    if (shot) shot.orbitDebug.instantCut = stage.orbitInstantCut === true;
    return shot;
  }

  function createBlendController({ camera, lookPoint, safePosition, aspect, framing }) {
    const T = window.THREE; // Uses the caller's existing Three.js camera/render loop.
    const desiredPosition = new T.Vector3(), desiredTarget = new T.Vector3(), target = new T.Vector3(); // Reused interpolation vectors for game and Director playback.
    let blend = null; // One transition record per actual activated shot.
    let transitions = 0; // Exposed to mobile/editor diagnostics for detecting unintended restarts.
    return {
      reset() { blend = null; appliedShots.delete(camera); appliedFocusPoints.delete(camera); },
      snapshot: () => ({ transitions, cameraId: blend?.record?.camera?.id || null, startedAt: blend?.startedAt ?? null }),
      apply(record = activeRecord()) {
        const shot = record?.camera; // Current authored/live shot resolved by the shared selection owner.
        appliedShots.delete(camera); appliedFocusPoints.delete(camera); // Failed/aborted applications must not leave a camera marked cinematic.
        if (!shot) { blend = null; return false; }
        if (!blend || blend.record !== record) {
          blend = { record, startedAt: performance.now(), position: camera.position.clone(), target: lookPoint.clone(), fov: camera.fov };
          transitions++;
        }
        const duration = Math.max(0, Number(shot.blendSeconds) || 0) * 1000; // One clock spans all dialogue cards using this shot.
        const raw = duration ? Math.max(0, Math.min(1, (performance.now() - blend.startedAt) / duration)) : 1;
        const alpha = raw * raw * (3 - 2 * raw); // Smoothstep matches the shipping camera blend.
        const p = typeof shot.positionProvider === 'function' ? shot.positionProvider() : shot.position;
        const t = resolvedTargetFor(shot, record) || shot.target;
        desiredPosition.set(finite(p?.x), finite(p?.y), finite(p?.z));
        desiredTarget.set(finite(t?.x), finite(t?.y), finite(t?.z));
        camera.position.lerpVectors(blend.position, desiredPosition, alpha);
        target.copy(blend.target).lerp(desiredTarget, alpha);
        const safe = safePosition?.(target.x, target.y, target.z, camera.position.x, camera.position.y, camera.position.z); // Game keeps its collision boom; private tool scenes may omit it.
        if (safe) camera.position.set(safe.x, safe.y, safe.z);
        camera.lookAt(target);
        camera.near = Math.min(0.1, Math.max(0.01, Math.hypot(camera.position.x - target.x, camera.position.y - target.y, camera.position.z - target.z) * 0.22)); // Walls may shorten cinematics to less than the default near plane.
        lookPoint.copy(target);
        camera.fov = blend.fov + (shot.fovDeg - blend.fov) * alpha;
        if (aspect) camera.aspect = aspect();
        camera.updateProjectionMatrix();
        framing?.(camera, shot);
        appliedShots.set(camera, record);
        appliedFocusPoints.set(camera, target); // The controller owns this scratch vector until its next apply.
        return true;
      },
    };
  }

  function deactivate() {
    active = null;
  }

  function walkerNpcId(walker) {
    return String(walker?.rec?.id || walker?.npcId || '');
  }

  function targetWalkerFor(camera, record = active) {
    const npcId = String(camera?.targetNpcId || '');
    const direct = record?.targetWalker;
    if (camera?.trackSpeaker && direct) return direct;
    if (!npcId) return null;
    if (direct && walkerNpcId(direct) === npcId) return direct;
    return deps?.getNpcWalker?.(npcId, record?.areaId || deps?.getCurrentArea?.()) || null;
  }

  let npcRootScratch = null; // Reused per-frame world-position scratch so root-targeted dialogue framing does not allocate a Vector3 every frame.
  function npcRootWorldPoint(walker) {
    const root = walker?.root; // Live NPC transform whose origin is used by root-targeted cinematic cameras and attached presentation emitters.
    if (!root) return null;
    const ThreeVector3 = window.THREE?.Vector3; // Optional runtime vector type used only when the NPC root is parented under another transform.
    if (root.getWorldPosition && ThreeVector3) {
      if (!(npcRootScratch instanceof ThreeVector3)) npcRootScratch = new ThreeVector3();
      const point = root.getWorldPosition(npcRootScratch); // World point prevents a local root position from drifting away from attached VFX in nested scenes; copied out below.
      return { x: point.x, y: point.y, z: point.z };
    }
    const point = root.position; // Lightweight fallback used by tests and ordinary scene-root NPC walkers.
    return point ? { x: point.x, y: point.y, z: point.z } : null;
  }

  function resolvedTargetFor(camera, record = active) {
    if (!camera) return null;
    if (typeof camera.targetProvider === 'function') return camera.targetProvider(); // Procedural POV shots share the authored camera owner while following a live actor/point.
    if (!camera.targetNpcId && !camera.trackSpeaker) return { ...camera.target };
    const walker = targetWalkerFor(camera, record);
    const anchor = camera.targetNpcPoint === 'root'
      ? npcRootWorldPoint(walker)
      : (walker ? deps?.getNpcFacePosition?.(walker) : null); // Resolves either the NPC origin or face every frame so moving/animating targets stay authoritative.
    if (!anchor || !Number.isFinite(Number(anchor.x)) || !Number.isFinite(Number(anchor.y)) || !Number.isFinite(Number(anchor.z))) {
      return record?.lastResolvedTarget ? { ...record.lastResolvedTarget } : null;
    }
    const resolved = {
      x: Number(anchor.x) + finite(camera.target?.x, 0),
      y: Number(anchor.y) + finite(camera.target?.y, 0),
      z: Number(anchor.z) + finite(camera.target?.z, 0),
    };
    if (record) record.lastResolvedTarget = resolved;
    return { ...resolved };
  }

  function resolvedTarget() {
    return resolvedTargetFor(active?.camera, active);
  }

  function nearestDialogueCamera(context) {
    const areaId = String(context?.areaId || '');
    const npcId = String(context?.npcId || '');
    const explicit = String(context?.cameraId || '');
    if (explicit) return cameraForId(areaId, explicit);

    const candidates = camerasForArea(areaId).filter(camera =>
      camera.dialogueNpcId === npcId
      || (camera.useForDialogue && !camera.dialogueNpcId)
    );
    if (!candidates.length) return null;

    const root = context?.walker?.root;
    const x = finite(root?.position?.x, NaN);
    const z = finite(root?.position?.z, NaN);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return candidates[0];

    const stationId = String(context?.walker?.currentScheduleTarget?.stationId || context?.walker?.currentScheduleTarget?.id || context?.walker?._seatedStationKey || '');
    if (stationId) {
      const stationMatch = candidates.find(camera => camera.targetAnchorId && camera.targetAnchorId === stationId);
      if (stationMatch) return stationMatch;
    }

    let best = candidates[0];
    let bestDistance = Infinity;
    for (const camera of candidates) {
      // NPC-targeted cameras store target as an anchor-relative offset, so it cannot identify which authored shot is spatially nearest.
      // Use the camera position as the fallback discriminator; legacy absolute-target cameras keep their old target-based behavior.
      const px = camera.targetNpcId ? finite(camera.position?.x, 0) : finite(camera.target?.x, 0);
      const pz = camera.targetNpcId ? finite(camera.position?.z, 0) : finite(camera.target?.z, 0);
      const distance = (px - x) * (px - x) + (pz - z) * (pz - z);
      if (distance < bestDistance) {
        best = camera;
        bestDistance = distance;
      }
    }
    return best;
  }

  function beginDialogue(context = {}) {
    dialogueContext = {
      areaId: String(context.areaId || ''),
      npcId: String(context.npcId || ''),
      walker: context.walker || null,
      cameraId: String(context.cameraId || ''),
    };
    const camera = nearestDialogueCamera(dialogueContext);
    if (!camera) {
      active = null;
      return null;
    }
    return activate(dialogueContext.areaId, camera.id, { reason: 'dialogue', targetWalker: dialogueContext.walker });
  }

  function applyDialogueNodeCamera(node) {
    if (!dialogueContext || !node || typeof node !== 'object') return active;
    const cameraId = String(node.cameraId || '');
    if (!cameraId) return active;
    return activate(dialogueContext.areaId, cameraId, { reason: 'dialogue-node', targetWalker: dialogueContext.walker }) || active;
  }

  function endDialogue() {
    dialogueContext = null;
    if (active?.reason === 'dialogue' || active?.reason === 'dialogue-node') active = null;
  }

  function activeCamera() {
    return active?.camera || null;
  }

  function activeRecord() {
    return active;
  }

  function shouldStagePlayer() {
    return active?.camera ? active.camera.stagePlayer === true : true; // Ordinary dialogue keeps legacy staging; authored cinematic cameras default to leaving the player exactly where interaction began.
  }

  function currentPlayerStage() {
    return shouldStagePlayer() ? (active?.camera?.playerStage || null) : null;
  }

  function appliedRecordFor(camera, areaId) {
    const applied = camera && appliedShots.get(camera); // A registered/selected record is not proof this camera rendered it.
    return applied && applied === active && (areaId == null || applied.areaId === String(areaId)) ? applied : null;
  }

  function isActive() {
    return !!active?.camera;
  }

  function petRoots() {
    if (!deps) return [];
    const areaId = String(deps.getCurrentArea?.() || '');
    const player = deps.getPlayer?.();
    const out = [];
    for (const creature of (deps.getCompanionObjects?.() || [])) {
      if (!creature || !(creature.health > 0)) continue;
      if (String(creature.areaId || creature.zoneId || '') !== areaId) continue;
      if (creature.master && player && creature.master !== player) continue;
      if (creature.stableRole !== 'shoulderPet' && creature.stableRole !== 'companion') continue;
      const root = creature.avatarRef?.group || creature.mesh || null;
      if (root) out.push(root);
    }
    return out;
  }

  function captureFadeMaterials(root) {
    if (!root || capturedRoots.has(root)) return;
    capturedRoots.add(root);
    root.traverse?.(object => {
      if (!object?.isMesh || !object.material || fadedMaterials.has(object)) return;
      const originalMaterial = object.material; // Restored verbatim after the fade so repeated conversations never accumulate cloned avatar materials.
      const source = Array.isArray(originalMaterial) ? originalMaterial : [originalMaterial];
      const cloned = source.map(material => material?.clone ? material.clone() : material);
      object.material = Array.isArray(originalMaterial) ? cloned : cloned[0];
      fadedMaterials.set(object, {
        originalMaterial,
        states: cloned.map((material, index) => ({
          material,
          ownedClone: material !== source[index], // Only temporary clones are ours to dispose; non-cloneable originals are merely property-restored.
          opacity: Number.isFinite(Number(material?.opacity)) ? Number(material.opacity) : 1,
          transparent: !!material?.transparent,
          depthWrite: material?.depthWrite !== false,
          alphaTest: material?.alphaTest, // Restores the uncut solid sprite mask after a temporarily translucent pet fade.
        })),
      });
    });
  }

  function restoreFadeEntry(mesh, record) {
    if (!record) return;
    for (const state of record.states || []) {
      if (!state.material) continue;
      if (state.ownedClone) {
        state.material.dispose?.(); // Temporary per-shot material clone; textures remain shared and are not disposed here.
      } else {
        state.material.opacity = state.opacity;
        state.material.transparent = state.transparent;
        state.material.depthWrite = state.depthWrite;
        if (state.alphaTest !== undefined) state.material.alphaTest = state.alphaTest;
        state.material.needsUpdate = true;
      }
    }
    if (mesh) mesh.material = record.originalMaterial;
  }

  function applyPetOpacity(visibleFactor) {
    const roots = petRoots();
    for (const root of roots) captureFadeMaterials(root);
    for (const [mesh, record] of fadedMaterials) {
      if (!mesh?.parent) {
        restoreFadeEntry(mesh, record);
        fadedMaterials.delete(mesh);
        continue;
      }
      for (const state of record.states || []) {
        if (!state.material) continue;
        state.material.opacity = state.opacity * visibleFactor;
        state.material.transparent = state.transparent || visibleFactor < 0.999;
        state.material.depthWrite = visibleFactor >= 0.999 ? state.depthWrite : false;
        if (state.material.map && Number(state.alphaTest) > 0) {
          const softCutoff = Number(window.HobunjiSpritePngSurface?.alphaTest?.()) || 0.001; // Faded depth-disabled pets retain their anti-aliased edges.
          state.material.alphaTest = state.material.depthWrite ? state.alphaTest : Math.min(state.alphaTest, softCutoff);
        }
        state.material.needsUpdate = true;
      }
    }
  }

  function restorePetMaterials() {
    if (petFade > 0.0001) return;
    for (const [mesh, record] of fadedMaterials) restoreFadeEntry(mesh, record);
    fadedMaterials.clear();
    capturedRoots.clear();
  }

  function update(dt) {
    const target = active?.camera?.fadePets ? 1 : 0;
    const safeDt = Math.max(0, Math.min(0.1, Number(dt) || 0));
    const alpha = 1 - Math.exp(-9 * safeDt);
    petFade += (target - petFade) * alpha;
    if (Math.abs(target - petFade) < 0.002) petFade = target;
    if (petFade > 0.0001) applyPetOpacity(Math.max(0, 1 - petFade));
    else restorePetMaterials();
  }

  function debugSnapshot() {
    const target = resolvedTarget(); // Used by Pixel Probe to verify the live face/root target point on mobile without devtools.
    const camera = active?.camera || null; // Used by Pixel Probe to verify authored camera height/position.
    return {
      activeArea: active?.areaId || null,
      activeCameraId: camera?.id || null,
      activeReason: active?.reason || null,
      cameraPosition: camera ? { ...camera.position } : null,
      resolvedTarget: target ? { ...target } : null,
      targetNpcId: camera?.targetNpcId || null,
      targetNpcPoint: camera?.targetNpcPoint || null,
      orbit: camera?.orbitDebug || null, // Cutscene/Pixel Probe diagnostics expose the reset/focus/zoom currently in use.
      petFade,
      registeredAreas: camerasByArea.size,
      latestChange: 'World-space dialogue framing; live face/root targeting; cinematic player staging opt-in; in-game Map Edit camera transform authoring',
    };
  }

  window.CinematicCameraRuntime = {
    init,
    registerArea,
    unregisterArea,
    camerasForArea,
    cameraForId,
    resolvedTargetForCamera,
    updateCameraTransform,
    activate,
    deactivate,
    beginDialogue,
    createBlendController,
    createActorOrbitShot,
    createStageOrbitShot,
    applyDialogueNodeCamera,
    endDialogue,
    activeCamera,
    activeRecord,
    appliedRecordFor,
    appliedFocusFor: (camera, areaId) => appliedRecordFor(camera, areaId) ? appliedFocusPoints.get(camera) || null : null, // Read-only borrowed focus for the current applied shot.
    resolvedTarget,
    resolvedPosition: () => active?.camera?.positionProvider?.() || active?.camera?.position,
    shouldStagePlayer,
    currentPlayerStage,
    isActive,
    update,
    debugSnapshot,
  };
})();