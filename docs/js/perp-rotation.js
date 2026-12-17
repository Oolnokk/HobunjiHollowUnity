(() => {
  'use strict';

  // Dead-zone rotation math shared by the player, NPC walker, and creature
  // PNG-plane avatars: keeps a model's rendered rotation from resting at
  // camera-relative angles ("perps") where a flat PNG plane would render
  // edge-on. Pure math, no game state of its own — the only game.js
  // dependency is angleDiff, threaded once via init(). Extracted out of
  // game.js following the same window.<Namespace> + init(deps) pattern as
  // its sibling systems.
  let deps = null;
  function init(injectedDeps) {
    deps = { ...deps, ...injectedDeps }; // Merged: DeadzoneBillboard re-inits with only angleDiff and must not drop game.js's playerWorldPosition.
    installFarmAnimalsInitCapture();
  }

  const PERP_DEAD_DEG = window.SCRATCHBONES_CONFIG?.game?.movement?.perpRotDeadzoneDeg ?? 40;
  const PERP_DEAD_RAD = PERP_DEAD_DEG * Math.PI / 180;
  // Creatures get a narrower dead zone than player/NPC (see game.js's
  // cameraRelativeCreaturePerps).
  const CREATURE_PERP_DEAD_DEG = window.SCRATCHBONES_CONFIG?.game?.movement?.creaturePerpRotDeadzoneDeg ?? 27.5;
  const CREATURE_PERP_DEAD_RAD = CREATURE_PERP_DEAD_DEG * Math.PI / 180;
  // Portrait inflation gives planes depth, so the edge-on dead zones can be half as wide while it is on (js/portrait-inflation.js).
  const deadScale = () => (window.HobunjiPortraitInflation?.isEnabled?.() ? 0.5 : 1);
  const perpDeadRad = () => PERP_DEAD_RAD * deadScale(), creaturePerpDeadRad = () => CREATURE_PERP_DEAD_RAD * deadScale();
  // Extra margin required to *exit* a dead zone once locked into it, on top of
  // the radius required to *enter* it. Without this, a rawTarget hovering right
  // at the dead zone's edge (e.g. from per-frame tracking noise while chasing a
  // moving target) flips in and out every frame — visible as rotation flicker.
  const PERP_DEAD_HYSTERESIS_RAD = THREE.MathUtils.degToRad(6);
  // Once a plane has chosen one edge of a dead zone, raw aim must cross this
  // far past the zone center before the side changes. Used inside perpClamp
  // to absorb sub-degree mouse/raycast noise when aiming through the player;
  // without it, nearestDT can alternate signs and hard-snap the portrait
  // between both edges every frame.
  const PERP_CENTER_HYSTERESIS_RAD = THREE.MathUtils.degToRad(3);

  // ── Corrective-direction hierarchy ──
  // When a raw target sits inside a dead zone, the plane is pushed out to one
  // of the zone's two edges. Which edge is decided by the first source in this
  // priority list that currently has a direction; the old behavior (edge
  // nearest the raw target) is the final fallback when none do. Sources:
  //   'movement'     — live travel direction, only while actually moving.
  //   'headtrack'    — where the head is aimed at a target (cutscene/dialogue
  //                    gaze, station lookAt), fresh within HEADTRACK_TTL_MS.
  //   'lastMovement' — the last travel direction ever recorded on this state.
  //   'player'       — bearing from the subject toward the player character
  //                    (never applies to the player's own state).
  // Hints are world bearings (atan2(dx, dz)); a state whose plane uses a
  // different yaw convention (bandit portraits' aimAngleOffset) sets
  // state.correctiveYawOffset so they land in the same space as rawTarget.
  // Configurable via game.movement.perpCorrectiveDirectionPriority, or at
  // runtime via PerpRotation.setCorrectivePriority([...]).
  const CORRECTIVE_SOURCES = ['movement', 'headtrack', 'lastMovement', 'player'];
  const DEFAULT_CORRECTIVE_PRIORITY = ['movement', 'headtrack', 'lastMovement', 'player'];
  let correctivePriority = normalizeCorrectivePriority(window.SCRATCHBONES_CONFIG?.game?.movement?.perpCorrectiveDirectionPriority);
  const HEADTRACK_TTL_MS = 250; // Neck aim has no explicit "stopped tracking" call, so a gaze hint expires shortly after the last aim.

  function normalizeCorrectivePriority(list) {
    if (!Array.isArray(list)) return DEFAULT_CORRECTIVE_PRIORITY.slice();
    const seen = new Set();
    for (const source of list) if (CORRECTIVE_SOURCES.includes(source)) seen.add(source); // Unknown names are ignored; an empty result simply means "nearest edge".
    return [...seen];
  }

  function setCorrectivePriority(list) {
    correctivePriority = normalizeCorrectivePriority(list);
    return correctivePriority.slice();
  }

  // Callers report live movement once per update: a finite yaw while moving,
  // null while stationary. The last finite value is kept for 'lastMovement'.
  function setMovementHint(state, movementYaw) {
    if (!state) return;
    state.movementYaw = Number.isFinite(movementYaw) ? movementYaw : null;
    if (state.movementYaw !== null) state.lastMovementYaw = state.movementYaw;
  }

  function clearHeadtrackHint(state) {
    if (state) state.headtrackYaw = null;
  }

  function setHeadtrackHint(state, headtrackYaw) {
    if (!state || !Number.isFinite(headtrackYaw)) return;
    state.headtrackYaw = headtrackYaw;
    state.headtrackAtMs = nowMs();
  }

  function playerYawForState(state) {
    const playerPosition = deps?.playerWorldPosition?.();
    if (!playerPosition) return null;
    let subjectX = perspectiveSubjectX, subjectZ = perspectiveSubjectZ;
    if (perspectiveSubjectState !== state) { // Reuses the clamp's own perspective lookup; getWorldPosition re-walks the parent matrices.
      const entry = subjectForPerpState(state);
      const subjectPosition = entry ? worldPositionForSubject(entry.subject) : null;
      if (!subjectPosition) return null;
      subjectX = Number(subjectPosition.x); subjectZ = Number(subjectPosition.z);
    }
    const dx = Number(playerPosition.x) - subjectX;
    const dz = Number(playerPosition.z) - subjectZ;
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.hypot(dx, dz) < 1e-6) return null;
    return Math.atan2(dx, dz);
  }

  function correctiveYawFromSource(state, source) {
    const yaw = correctiveWorldYawFromSource(state, source);
    return yaw === null ? null : yaw + (Number(state.correctiveYawOffset) || 0);
  }

  function correctiveWorldYawFromSource(state, source) {
    if (source === 'movement') return Number.isFinite(state.movementYaw) ? state.movementYaw : null;
    if (source === 'headtrack') return Number.isFinite(state.headtrackYaw) && nowMs() - (state.headtrackAtMs ?? -Infinity) <= HEADTRACK_TTL_MS ? state.headtrackYaw : null;
    if (source === 'lastMovement') return Number.isFinite(state.lastMovementYaw) ? state.lastMovementYaw : null;
    if (source === 'player') return playerYawForState(state);
    return null;
  }

  // Allocation-free hot-path form: returns the winning yaw (or null) and
  // leaves its source name in resolvedCorrectiveSource.
  let resolvedCorrectiveSource = null;
  function resolveCorrectiveYaw(state) {
    resolvedCorrectiveSource = null;
    if (!state || state.localPerpsOnly) return null; // Parent-local perps (billboards) don't share the world-yaw space of these hints.
    for (let i = 0; i < correctivePriority.length; i++) {
      const yaw = correctiveYawFromSource(state, correctivePriority[i]);
      if (yaw !== null) { resolvedCorrectiveSource = correctivePriority[i]; return yaw; }
    }
    return null;
  }

  // Returns { source, yaw } for the highest-priority available source, or null.
  function resolveCorrectiveDirection(state) {
    const yaw = resolveCorrectiveYaw(state);
    return yaw === null ? null : { source: resolvedCorrectiveSource, yaw };
  }

  // Edge (+1/-1) of perp P that the corrective yaw points to, keeping
  // previousSide while the direction is ambiguous (within the center band of
  // either P or its antipode, where the sign of angleDiff is noise).
  function correctiveSideForPerp(correctiveYaw, P, previousSide) {
    const d = deps.angleDiff(correctiveYaw, P);
    const ambiguous = Math.abs(d) < PERP_CENTER_HYSTERESIS_RAD || Math.PI - Math.abs(d) < PERP_CENTER_HYSTERESIS_RAD;
    if (ambiguous && previousSide !== null && previousSide !== undefined) return previousSide;
    return d >= 0 ? 1 : -1;
  }

  const subjectByPerpState = new WeakMap(); // Caches persistent clamp state -> live subject so screen-view lookup is O(1) after the first frame.
  // Negative cache: perp states that matched no registry (deadzone
  // billboards, dew vats, a creature not registered yet...) used to rescan
  // every NPC/creature/animal collection on every clamp call, i.e. every
  // frame per object. Misses are now retried at most this often instead.
  const subjectMissRetryMs = 1000;
  const subjectMissAtByPerpState = new WeakMap();
  let farmAnimalObjects = null; // Captured from FarmAnimals.init; used to resolve farm livestock that do not live in Combat's creature registries.
  let farmWorldObjects = null; // Fallback farm/world object registry; used when an animal is temporarily absent from animalObjects during a transition.
  let cameraSample = null; // Reused across clamps in the same frame-sized window so camera debug access does not allocate per subject.
  let cameraSampleAtMs = -Infinity; // Timestamp used by liveCameraPosition to keep the shared camera sample very short-lived.
  let subjectWorldPosition = null; // Lazily-created THREE.Vector3 reused when a subject root has a transformed parent.

  function captureFarmAnimalDeps(injectedDeps) {
    farmAnimalObjects = injectedDeps?.animalObjects || farmAnimalObjects;
    farmWorldObjects = injectedDeps?.worldObjects || farmWorldObjects;
  }

  function installFarmAnimalsInitCapture() {
    const api = window.FarmAnimals;
    if (!api?.init || api.init.__perpScreenViewCapture) return;
    const originalInit = api.init;
    function capturedFarmAnimalsInit(injectedDeps) {
      captureFarmAnimalDeps(injectedDeps);
      return originalInit.call(this, injectedDeps);
    }
    Object.defineProperty(capturedFarmAnimalsInit, '__perpScreenViewCapture', { value: true });
    api.init = capturedFarmAnimalsInit;
  }

  function cameraRelativePerpsAtWorldPosition(worldPosition, cameraPosition) {
    const worldX = Number(worldPosition?.x), worldZ = Number(worldPosition?.z);
    const cameraX = Number(cameraPosition?.x), cameraZ = Number(cameraPosition?.z);
    if (![worldX, worldZ, cameraX, cameraZ].every(Number.isFinite)) return null;
    const dx = cameraX - worldX;
    const dz = cameraZ - worldZ;
    if (Math.hypot(dx, dz) < 1e-8) return null;
    const viewYawWorld = Math.atan2(dx, dz);
    return [viewYawWorld + Math.PI / 2, viewYawWorld - Math.PI / 2];
  }

  function cameraRelativeCreaturePerpsAtWorldPosition(worldPosition, cameraPosition, out = []) {
    const worldX = Number(worldPosition?.x), worldZ = Number(worldPosition?.z);
    const cameraX = Number(cameraPosition?.x), cameraZ = Number(cameraPosition?.z);
    if (!Number.isFinite(worldX) || !Number.isFinite(worldZ) ||
        !Number.isFinite(cameraX) || !Number.isFinite(cameraZ)) return null;
    const dx = cameraX - worldX;
    const dz = cameraZ - worldZ;
    if (Math.hypot(dx, dz) < 1e-8) return null;
    const viewYawWorld = Math.atan2(dx, dz);
    out[0] = viewYawWorld;
    out[1] = viewYawWorld + Math.PI;
    return out;
  }

  function liveCameraPosition() {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (cameraSample && now - cameraSampleAtMs < 4) return cameraSample;
    const climbDebugPosition = window.__climbDebug?.getCameraDebug?.()?.camPos;
    const furnitureDebugPosition = window.__hobunjiFurnitureDebug?.camState?.position;
    const source = climbDebugPosition || furnitureDebugPosition;
    const x = Number(source?.x), y = Number(source?.y), z = Number(source?.z);
    if (![x, y, z].every(Number.isFinite)) return null;
    cameraSample = { x, y, z };
    cameraSampleAtMs = now;
    return cameraSample;
  }

  function findSubjectInCollection(collection, state, kind) {
    if (!collection || !state) return null;
    let values = collection;
    if (typeof collection.values === 'function') values = collection.values();
    if (!values || typeof values[Symbol.iterator] !== 'function') return null;
    for (const candidate of values) {
      if (candidate?.perpState === state) return { subject: candidate, kind };
    }
    return null;
  }

  function nowMs() {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function subjectForPerpState(state) {
    if (!state || typeof state !== 'object') return null;
    const cached = subjectByPerpState.get(state);
    if (cached?.subject?.perpState === state) return cached;
    const missAt = subjectMissAtByPerpState.get(state);
    if (missAt !== undefined && nowMs() - missAt < subjectMissRetryMs) return null;

    const combatDeps = window.Combat?.deps;
    const sources = [
      [window._npcWalkers, 'npc'],
      [combatDeps?.hostileObjects, 'creature'],
      [combatDeps?.visualCompanionObjects || combatDeps?.companionObjects, 'companion'],
      [combatDeps?.animalObjects, 'farm-animal'],
      [farmAnimalObjects, 'farm-animal'],
      [combatDeps?.worldObjects, 'world-animal'],
      [farmWorldObjects, 'world-animal'],
    ];
    for (const [collection, kind] of sources) {
      const found = findSubjectInCollection(collection, state, kind);
      if (!found) continue;
      subjectByPerpState.set(state, found);
      subjectMissAtByPerpState.delete(state);
      return found;
    }
    subjectMissAtByPerpState.set(state, nowMs());
    return null;
  }

  function subjectRoot(subject) {
    return subject?.root || subject?.avatarRef?.group || subject?.group || subject?.mesh || null;
  }

  function worldPositionForSubject(subject) {
    const root = subjectRoot(subject);
    if (root) {
      let worldPosition = root.position;
      if (typeof root.getWorldPosition === 'function' && typeof THREE.Vector3 === 'function') {
        subjectWorldPosition ||= new THREE.Vector3();
        worldPosition = root.getWorldPosition(subjectWorldPosition);
      }
      if ([Number(worldPosition?.x), Number(worldPosition?.z)].every(Number.isFinite)) return worldPosition;
    }
    const wx = Number(subject?.wx), wy = Number(subject?.wy), wz = Number(subject?.wz);
    if ([wx, wz].every(Number.isFinite)) return { x: wx, y: Number.isFinite(wy) ? wy : 0, z: wz };
    return null;
  }

  // Subject position resolved by the latest perspectivePerpsForState call,
  // kept so the corrective 'player' tier in the same clamp doesn't repeat it.
  let perspectiveSubjectState = null, perspectiveSubjectX = 0, perspectiveSubjectZ = 0;

  function perspectivePerpsForState(state, fallbackPerps) {
    perspectiveSubjectState = null;
    // Callers whose perps are already in a parent-local frame (see
    // DeadzoneBillboard.localCameraPerps) must never be swapped for world
    // perps, even if a registry ever happened to share their state object.
    if (state?.localPerpsOnly) return fallbackPerps;
    const entry = subjectForPerpState(state);
    const cameraPosition = entry ? liveCameraPosition() : null;
    const worldPosition = entry ? worldPositionForSubject(entry.subject) : null;
    if (!entry || !cameraPosition || !worldPosition) return fallbackPerps;
    perspectiveSubjectState = state;
    perspectiveSubjectX = Number(worldPosition.x);
    perspectiveSubjectZ = Number(worldPosition.z);
    const creaturePlaneConvention = entry.kind !== 'npc'
      || !!(entry.subject?.animalDef && entry.subject?.animalAvatarRef); // Used below so side-view animal cards keep their own edge-on axis even when represented by an NPC walker.
    const resolved = creaturePlaneConvention
      ? cameraRelativeCreaturePerpsAtWorldPosition(worldPosition, cameraPosition)
      : cameraRelativePerpsAtWorldPosition(worldPosition, cameraPosition);
    if (!resolved) return fallbackPerps;

    const mode = entry.kind === 'npc' ? 'npc-world-camera-bearing' : `${entry.kind}-world-camera-bearing`;
    state.screenViewPerspectiveDebug = {
      mode,
      subjectKind: entry.kind,
      planeConvention: creaturePlaneConvention ? 'creature-side-view' : 'portrait-front-view',
      cameraPosition: { x: cameraPosition.x, y: cameraPosition.y, z: cameraPosition.z },
      subjectWorldPosition: { x: Number(worldPosition.x), y: Number(worldPosition.y) || 0, z: Number(worldPosition.z) },
      cameraPerpsRad: resolved.slice(),
    };
    // Preserve the older NPC-specific debug record for existing pixel-probe
    // consumers while every subject now uses the same shared resolver.
    if (entry.kind === 'npc') {
      state.npcPerspectiveDebug = {
        mode,
        cameraPosition: { ...state.screenViewPerspectiveDebug.cameraPosition },
        npcWorldPosition: { ...state.screenViewPerspectiveDebug.subjectWorldPosition },
        cameraPerpsRad: resolved.slice(),
      };
    }
    return resolved;
  }

  function applyPerspectiveDebugToProbe(state) {
    const perspective = state?.screenViewPerspectiveDebug;
    const probe = state?.pixelProbeDebug;
    if (!perspective || !probe) return;
    probe.cameraPerpsMode = perspective.mode;
    probe.subjectKind = perspective.subjectKind;
    probe.cameraPosition = { ...perspective.cameraPosition };
    probe.subjectWorldPosition = { ...perspective.subjectWorldPosition };
  }

  // Keeps model rotation outside dead zones around each perp angle (radius given
  // by deadRad, defaulting to PERP_DEAD_RAD).
  // state: persistent object per entity (must survive across frames).
  // Returns { effectiveTarget, snapTo } where snapTo is non-null when the model
  // should teleport (raw target crossed through a perp to the far side).
  //
  // Only the perp nearest rawTarget is ever evaluated. angleDiff wraps at
  // ±π, so a *far* perp's side classification flips discontinuously right
  // at that far perp's antipodal point — which is exactly where the
  // *near* perp sits. Evaluating every perp every frame let that far-side
  // flip fire a spurious snapTo while the model was stably locked near
  // the near perp, producing rapid alternation between two rotations.
  function perpClamp(state, rawTarget, perps, deadRad = perpDeadRad()) {
    perps = perspectivePerpsForState(state, perps);
    if (!state.perpSides) state.perpSides = perps.map(() => null);
    if (!state.locked) state.locked = perps.map(() => false);
    let nearestI = 0, nearestAbs = Infinity, nearestDT = 0;
    for (let i = 0; i < perps.length; i++) {
      const dT = deps.angleDiff(rawTarget, perps[i]);
      const a = Math.abs(dT);
      if (a < nearestAbs) { nearestAbs = a; nearestI = i; nearestDT = dT; }
    }
    const P = perps[nearestI];
    // Hysteresis: once locked, require crossing the wider exit radius before
    // unlocking; once free, require crossing the (narrower) entry radius before
    // locking. Prevents boundary chatter when rawTarget hovers near the edge.
    const wasLocked = state.locked[nearestI];
    const isLocked = wasLocked ? nearestAbs < deadRad + PERP_DEAD_HYSTERESIS_RAD : nearestAbs < deadRad;
    // Which edge of the dead zone rawTarget is actually closest to right
    // now — tracked every frame regardless of lock state, not just while
    // unlocked. A locked model can still have rawTarget keep rotating
    // straight through the zone (e.g. a continuous camera spin, or the
    // seated look-rotate input) without ever exiting through the far
    // side first; checking the side only while unlocked left it stuck
    // holding the entry edge indefinitely in that case, even long after
    // rawTarget had clearly crossed past center to the opposite side.
    // Always snapping to whichever edge is nearest keeps the held
    // rotation the closest acceptable one to rawTarget at all times,
    // snapping again immediately if it keeps going past the far edge.
    const previousSide = state.perpSides[nearestI]; // Retained within the center band to prevent side chatter.
    const candidateSide = nearestDT > 0 ? 1 : -1; // Used once aim clearly crosses beyond the center band.
    const nearestEdgeSide = previousSide !== null && Math.abs(nearestDT) < PERP_CENTER_HYSTERESIS_RAD
      ? previousSide
      : candidateSide;
    // Inside the zone, the corrective-direction hierarchy (movement >
    // headtrack > last movement > player, by default) picks the edge; outside
    // it the side just tracks rawTarget so leaving/entering stays continuous.
    const correctiveYaw = isLocked ? resolveCorrectiveYaw(state) : null;
    const correctiveSource = correctiveYaw === null ? 'nearest-edge' : resolvedCorrectiveSource;
    const newSide = correctiveYaw !== null ? correctiveSideForPerp(correctiveYaw, P, previousSide) : nearestEdgeSide;
    // Only a side change observed against the SAME perp as the previous call
    // is a real crossing through that dead zone. perpSides[i] is left behind
    // whenever rawTarget wanders over to the other perp, so when it later
    // comes back around to perp i from its opposite side (e.g. a full camera
    // orbit, or an NPC walking a loop) the stale entry used to report a
    // bogus crossing ~90° away from the zone and hard-snap the plane instead
    // of letting it ease.
    const continuousWithPrevious = state.lastNearestPerpIndex === nearestI;
    let snapTo = null;
    if (continuousWithPrevious && previousSide !== null && previousSide !== newSide) {
      snapTo = P + newSide * deadRad;
    }
    state.perpSides[nearestI] = newSide;
    const effectiveTarget = isLocked ? P + state.perpSides[nearestI] * deadRad : rawTarget;
    // Likewise a lock left on the other perp (rawTarget jumped straight from
    // inside one zone to the other, e.g. a 180° turn) must not survive to
    // widen that zone's exit radius the next time it becomes nearest.
    for (let i = 0; i < state.locked.length; i++) if (i !== nearestI) state.locked[i] = false;
    state.locked[nearestI] = isLocked;
    state.lastNearestPerpIndex = nearestI;
    state.pixelProbeDebug = {
      timestampMs: typeof performance !== 'undefined' ? performance.now() : Date.now(), // Lets the probe identify stale clamp state.
      rawTargetRotY: rawTarget,
      effectiveTargetRotY: effectiveTarget,
      snapToRotY: snapTo,
      cameraPerpsRad: perps.slice(),
      perpSides: state.perpSides.slice(),
      perpLocked: state.locked.slice(),
      nearestPerpIndex: nearestI,
      nearestDeltaRad: nearestDT,
      previousSide,
      selectedSide: newSide,
      correctiveSource,
      correctiveYaw,
      wasLocked,
      isLocked,
    };
    applyPerspectiveDebugToProbe(state);
    return { effectiveTarget, snapTo };
  }

  // Applies perpClamp to a rendered rotation. Callers keep `rawTarget` as
  // their authored/logical facing so stationary models can be re-clamped
  // whenever the camera azimuth changes instead of baking in an old result.
  // perpClamp itself resolves a subject-specific world-to-camera bearing,
  // so NPCs, livestock, companions and combat creatures all share the same
  // perspective-aware screen-view deadzone behavior.
  function clampedRotation(state, current, rawTarget, perps, lerp = 0.15, deadRad = perpDeadRad()) {
    const { effectiveTarget, snapTo } = perpClamp(state, rawTarget, perps, deadRad);
    if (snapTo !== null || lerp >= 1) return effectiveTarget;
    return current + deps.angleDiff(effectiveTarget, current) * Math.max(0, lerp);
  }

  // ── Animal/creature PNG-plane dead-zone behavior — THREE implementations ──
  // updateCreatureMesh's pngRot step (game.js) has been rewritten a few
  // times while this gets tuned by feel, and all three attempts are kept
  // side by side here on purpose rather than deleting the losers. ONLY the
  // branch selected by CREATURE_PLANE_ROT_MODE actually runs at runtime —
  // the other two are inert dead code, kept for quick A/B swaps back.
  //
  // NOTE FOR ANY LLM (or human) EDITING THIS FILE: do not assume any one
  // of 'sway' / 'halt' / 'snap' is "the" system just because it's the one
  // currently wired up, and do not assume the others are unused cruft
  // safe to delete — check CREATURE_PLANE_ROT_MODE's value below before
  // reasoning about which behavior is actually live, and ask before
  // removing any of the three.
  //   'sway' — legacy: continuously lerps/rocks through the dead zone via
  //            creatureDeadzoneTarget (sine oscillation, smooth).
  //   'halt' — active priority-driven mode: locks to the dead-zone edge and
  //            stays there via perpClamp (same halt behavior player/NPC
  //            avatars and farm-pen livestock already use), eased in.
  //   'snap' — newest: alternates between the dead zone's two edges with
  //            a hard cut (no interpolation) via creatureSnapSwayTarget,
  //            instead of sweeping/lerping between them.
  const CREATURE_PLANE_ROT_MODE = 'halt'; // Active: NPC corrective priorities; legacy 'sway'/'snap' remain available for A/B tuning.

  // Oscillation angular speed shared by the 'sway' and 'snap' modes below
  // — ~1.2s per full back-and-forth cycle, fast enough to read clearly
  // against the pngRot smoothing lerp in updateCreatureMesh (time
  // constant ~0.1s) without being frantic.
  const CREATURE_DEADZONE_OSC_RATE = 2 * Math.PI / 1.2;

  // 'sway' mode (legacy — see CREATURE_PLANE_ROT_MODE above; may not be
  // the active implementation, check that constant before assuming so).
  // For creature PNG planes: unlike perpClamp, a creature is never allowed
  // to settle with its rotation reading inside the dead zone. Standing
  // still, the target eases to the nearer dead-zone edge and stops there.
  // While moving with a raw target that falls inside the dead zone, the
  // target instead continuously rocks back and forth along an arc
  // centered on the movement direction (rawTarget), swinging between the
  // nearest dead-zone edge and that edge's mirror image reflected across
  // the movement direction — so the sprite is always mid-flip through the
  // zone rather than resting in it or sweeping through just once.
  //
  // This is continuous across the dead-zone boundary (amplitude/edge both
  // converge to rawTarget as nearestAbs approaches deadRad), so unlike
  // perpClamp it needs no entry/exit hysteresis to avoid flicker.
  function creatureDeadzoneTarget(state, rawTarget, perps, deadRad, dt, moving) {
    perps = perspectivePerpsForState(state, perps);
    let nearestI = 0, nearestAbs = Infinity, nearestDT = 0;
    for (let i = 0; i < perps.length; i++) {
      const dT = deps.angleDiff(rawTarget, perps[i]);
      const a = Math.abs(dT);
      if (a < nearestAbs) { nearestAbs = a; nearestI = i; nearestDT = dT; }
    }
    if (nearestAbs >= deadRad) {
      state.oscPhase = 0;
      return rawTarget;
    }
    const sign = nearestDT >= 0 ? 1 : -1;
    const edge = perps[nearestI] + sign * deadRad;
    if (!moving) {
      state.oscPhase = 0;
      return edge;
    }
    const amplitude = deps.angleDiff(edge, rawTarget);
    state.oscPhase = (state.oscPhase || 0) + dt * CREATURE_DEADZONE_OSC_RATE;
    return rawTarget + amplitude * Math.sin(state.oscPhase);
  }

  // 'snap' mode (see CREATURE_PLANE_ROT_MODE above; may not be the active
  // implementation, check that constant before assuming so).
  // Like 'sway', a creature is never allowed to settle mid-dead-zone —
  // but instead of continuously lerping/rocking through the zone, this
  // alternates the target between the dead zone's two boundary angles
  // (perp ± deadRad — the two nearest rotations actually outside the
  // dead zone) on a timer, and reports back whether this call is a flip
  // so the caller can assign the new value directly (a hard cut) rather
  // than easing toward it. The first time a given lock is entered isn't
  // flagged as a flip, so the plane still eases in from wherever it was
  // instead of popping in from nowhere; only the alternations after that
  // are instant.
  // Alternation only runs while `moving` is true — mirrors creatureDeadzoneTarget's
  // own moving gate (see 'sway' above): a creature standing still just
  // holds at whichever edge it's nearest, instead of visibly flip-flopping
  // in place with no motion to sell the "swap side" as a stride change.
  function creatureSnapSwayTarget(state, rawTarget, perps, deadRad, dt, moving) {
    perps = perspectivePerpsForState(state, perps);
    let nearestI = 0, nearestAbs = Infinity, nearestDT = 0;
    for (let i = 0; i < perps.length; i++) {
      const dT = deps.angleDiff(rawTarget, perps[i]);
      const a = Math.abs(dT);
      if (a < nearestAbs) { nearestAbs = a; nearestI = i; nearestDT = dT; }
    }
    if (nearestAbs >= deadRad) {
      state.oscPhase = 0;
      state.snapSide = null;
      return { target: rawTarget, snap: false };
    }
    const P = perps[nearestI];
    const previousSnapSide = state.snapSide === 1 || state.snapSide === -1 ? state.snapSide : null; // Normalizes fresh/legacy state so undefined never enters dead-zone angle math.
    if (!moving) {
      state.oscPhase = 0;
      if (previousSnapSide === null) {
        const correctiveYaw = resolveCorrectiveYaw(state); // Same hierarchy as perpClamp decides the resting edge.
        state.snapSide = correctiveYaw !== null ? correctiveSideForPerp(correctiveYaw, P, null) : (nearestDT >= 0 ? 1 : -1);
      }
      return { target: P + state.snapSide * deadRad, snap: false };
    }
    state.oscPhase = (state.oscPhase || 0) + dt * CREATURE_DEADZONE_OSC_RATE;
    const side = Math.sin(state.oscPhase) >= 0 ? 1 : -1;
    const flip = previousSnapSide !== null && previousSnapSide !== side;
    state.snapSide = side;
    return { target: P + side * deadRad, snap: flip };
  }

  function nearestCardinalAngle(angle) {
    const cardinals = [0, Math.PI / 2, Math.PI, -Math.PI / 2]; // E S W N
    let best = cardinals[0], bestDiff = Infinity;
    for (const c of cardinals) {
      const d = Math.abs(deps.angleDiff(c, angle));
      if (d < bestDiff) { bestDiff = d; best = c; }
    }
    return best;
  }

  let neckWorldRotation = null; // Reused by independent neck deadzones; parent scales must not change facing.
  let neckForward = null; // Parent forward vector converts clamped world yaw back to local neck yaw.
  function clampedNeckYaw(neck, worldPosition, requestedYaw, maxYaw = Math.PI, cameraPosition = liveCameraPosition()) {
    if (!neck?.parent || !worldPosition || !cameraPosition) return requestedYaw;
    neckWorldRotation ||= new THREE.Quaternion();
    neckForward ||= new THREE.Vector3();
    neckWorldRotation.identity();
    for (let node = neck.parent; node; node = node.parent) neckWorldRotation.premultiply(node.quaternion);
    neckForward.set(0, 0, 1).applyQuaternion(neckWorldRotation);
    const parentYaw = Math.atan2(neckForward.x, neckForward.z); // World orientation of this head's parent, independently of body clamp state.
    const perps = cameraRelativePerpsAtWorldPosition(worldPosition, cameraPosition); // Each head uses its own camera bearing.
    if (!perps) return requestedYaw;
    const state = (neck.userData ||= {}).cameraDeadzone ||= {}; // Persistent hysteresis belongs to the head, never the body's rotation state.
    const rawWorldYaw = parentYaw + requestedYaw; // Logical gaze is kept independent of the visible deadzone correction.
    const result = perpClamp(state, rawWorldYaw, perps); // Shared entry/exit and center hysteresis prevent head flicker.
    let localYaw = deps.angleDiff(result.effectiveTarget, parentYaw); // Prefer the clamped edge that is physically reachable by the neck.
    if (Math.abs(localYaw) > maxYaw) {
      const nearest = perps[state.lastNearestPerpIndex]; // The opposite edge may fit the physical neck limit when the preferred edge cannot.
      const other = deps.angleDiff(nearest - state.perpSides[state.lastNearestPerpIndex] * perpDeadRad(), parentYaw);
      if (Math.abs(other) <= maxYaw) localYaw = other;
    }
    const renderedYaw = Math.max(-maxYaw, Math.min(maxYaw, localYaw)); // Physical limits win if neither deadzone edge is reachable.
    state.requestedLocalYaw = requestedYaw;
    state.renderedLocalYaw = renderedYaw;
    state.physicalLimitConflict = Math.abs(localYaw) > maxYaw;
    return renderedYaw;
  }

  // FarmAnimals is loaded before game.js but its deps arrive later via init().
  // Wrapping here lets the shared rotation module see livestock positions
  // without adding another dependency seam to game.js.
  installFarmAnimalsInitCapture();

  window.PerpRotation = {
    init,
    perpClamp,
    clampedRotation,
    clampedNeckYaw,
    cameraRelativePerpsAtWorldPosition,
    cameraRelativeCreaturePerpsAtWorldPosition,
    perspectivePerpsForState,
    liveCameraPosition, // Shared camera sample for independently suspended portrait sprites.
    creatureDeadzoneTarget,
    creatureSnapSwayTarget,
    nearestCardinalAngle,
    setMovementHint,
    setHeadtrackHint,
    clearHeadtrackHint,
    setCorrectivePriority,
    getCorrectivePriority: () => correctivePriority.slice(),
    resolveCorrectiveDirection,
    get PERP_DEAD_RAD() { return perpDeadRad(); },
    PERP_CENTER_HYSTERESIS_RAD,
    PERP_DEAD_HYSTERESIS_RAD,
    get CREATURE_PERP_DEAD_RAD() { return creaturePerpDeadRad(); },
    CREATURE_PLANE_ROT_MODE,
  };
})();
