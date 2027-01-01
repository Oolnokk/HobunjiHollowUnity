// Tight ranged framing plus shared, fail-safe, change-driven 3D interaction-target aiming.
(() => {
  'use strict';

  const VERSION = 15;
  const SHOULDER_MODE = 'shoulderSurf';
  const TIGHT_FOV_DEG = 34; // Optical zoom around the camera-center reticle ray; unlike changing shoulder distance this introduces no aim-point parallax.
  const SPYGLASS_FOV_DEG = 14; // Base optical zoom while the spyglass is raised.
  const SPYGLASS_CLOSE_FOV_DEG = 12.5; // A restrained extra zoom while Look Closer perception is active.
  const FOCUS_EASE_PER_SEC = 9; // Used to ease ready optical zoom continuously without quantized Settings-control writes.
  const RESTORE_EPSILON = 0.002; // Used to snap settled focus interpolation and stop steady-state writes.
  const CAMERA_WRITE_EPSILON = 0.0005; // Used to avoid rewriting native camera FOV when the desired value has not materially changed.
  const MELEE_RANGE_CAPTURE_PAD_S = 0.12; // Used to retain a windup-authored melee reach through its visible strike.
  const SURFACE_RAY_MAX_WORLD = 40; // Used as an absolute scene-ray ceiling; attack reach still decides which surface can be selected.
  const SURFACE_BEFORE_PLAYER_PAD_WORLD = 0.12; // Used to reject camera-side geometry before the player's attack origin.
  const RAY_ORIGIN_QUANTUM_WORLD = 0.02; // Used to treat tiny camera-origin jitter below two hundredths of a tile as the same aim input.
  const RAY_DIRECTION_QUANTUM = 0.001; // Used to treat sub-tenth-degree direction jitter as the same aim input.
  const ATTACK_ORIGIN_QUANTUM_WORLD = 0.02; // Used to invalidate aim only after the player/muzzle has moved materially in world space.
  const SURFACE_NAME_IGNORE_RE = /(debug|helper|reticle|popup|particle|trail|ground[_ -]?shadow|outline|projectile)/i; // Used to exclude obvious non-world helper meshes (incl. in-flight/embedded projectile planes).
  // Ranged shots now converge from the offset held-weapon origin onto the first
  // surface under the reticle. A surface this close to that origin turns the
  // hand's sideways offset into a large yaw error (~20° at one tile), which is
  // what made crossbow/thrown shots veer at particular camera angles whenever
  // grass, a companion or the player's own gear sat just past the hand.
  // Nearer hits are skipped for ranged targeting only; melee still uses them.
  const RANGED_MIN_CONVERGENCE_WORLD = 2;
  // An easing shoulder camera changes the reticle ray every frame while the
  // player walks or turns, and each change used to cost a full scene scan
  // (triangle tests against whole terrain meshes). Moving rays now refresh at
  // most this often; explicit invalidations (area/world changes, the
  // ranged-release frame) still scan immediately so shots stay exact.
  const SURFACE_RESCAN_MIN_INTERVAL_MS = 60;

  let baseUpdate = null; // Preserves the ranged system's existing update before lightweight focus bookkeeping runs.
  let baseRangedInit = null; // Preserves RangedWeapons.init while replacing only its player aim ray.
  let installed = false; // Prevents wrapping RangedWeapons.update more than once.
  let rangedAimInstalled = false; // Prevents wrapping RangedWeapons.init more than once.
  let combatInitBridgeInstalled = false; // Prevents wrapping Combat.init more than once for one-time melee hook installation.
  let meleeAimInstalled = false; // Prevents wrapping player melee aim/collision more than once.
  let meleeRangeCaptureInstalled = false; // Prevents wrapping shared melee range reports more than once.
  let rangedAimDeps = null; // Stores ranged-specific injected deps for projectile origin, interaction ray, scene and avatar metrics.
  let rawRangedGetPlayerAimRay = null; // Stores the original camera aim ray as a last-resort fallback.
  let rawRangedGetPlayerInteractionRay = null; // Stores the original centered 3D interaction ray as the common player-intent ray.
  let rawGetPlayerPerspectiveTarget = null; // Stores the game-owned finite reticle point shared by ranged poses and melee aim.
  let rawMeleeAimDirection = null; // Stores original melee aim direction for fail-safe fallback.
  let rawMeleeAimPitch = null; // Stores original melee pitch for fail-safe fallback.
  let rawMeleeHit = null; // Stores original Combat.meleeHit so only player direction is decorated.
  let surfaceRaycaster = null; // Reused Three.js raycaster for first-visible-surface resolution.
  let surfaceRayCache = null; // Persistent surface-hit cache, invalidated only when scene/ray inputs actually change.
  let aimTargetCache = null; // Persistent resolved-target cache, invalidated only when ray/player/range/item/scene inputs change.
  let surfaceInvalidationSerial = 0; // Used to force a fresh scene raycast after an explicit world/scene invalidation.
  let targetInvalidationSerial = 0; // Used to force a fresh resolved target after an attack/range invalidation without necessarily reraycasting the scene.
  let lastAimInvalidation = 'boot'; // Mobile-readable reason the cached combat aim was last invalidated.
  let surfaceRaycastCount = 0; // Mobile-readable count of actual expensive scene raycasts since module load.
  let surfaceCacheHitCount = 0; // Mobile-readable count of surface queries satisfied without reraycasting the scene.
  let lastSurfaceHitsDeferred = false; // True when the latest cachedSurfaceHits answer came from an older ray; such targets are never persisted.
  let surfaceRescanDeferredCount = 0; // Mobile-readable count of moved-ray queries served from the last scan inside SURFACE_RESCAN_MIN_INTERVAL_MS.
  let targetResolveCount = 0; // Mobile-readable count of actual resolved-target rebuilds since module load.
  let targetCacheHitCount = 0; // Mobile-readable count of target queries satisfied from the persistent cache.
  let lastAimError = null; // Mobile-readable record of the latest caught aim resolver error.
  let lastAimErrorSignature = ''; // Prevents the same bad scene node from spamming the in-game log.
  let blend = 0; // Drives current ranged-focus interpolation from 0 normal to 1 tight.
  let spyglassBlend = 0; // Separately eases the base spyglass magnification.
  let spyglassCloseBlend = 0; // Smoothly blends the extra Look Closer magnification without changing ranged focus.
  let baseFovDeg = null; // Restores the authored Shoulder Cam field-of-view after ranged focus ends.
  let activeMeleeRange = null; // Latest real melee attack reach captured at windup/release.
  let lastResolvedAimTarget = null; // Mobile-readable copy of the latest resolved ranged/melee interaction target.
  let lastFocusSignature = ''; // Keeps in-game focus logging transition-only.
  let lastAppliedFov = null; // Used to avoid steady-state writes to Shoulder Cam FOV.
  let lastFocusSnapshotInputs = null; // Cheap per-frame refs (no cloning) for the debug snapshot() below; only cloned on demand when actually queried.

  function three() { return window.THREE || null; }
  function nowMs() { return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now(); }
  function shoulderModeConfig() { return window.SCRATCHBONES_CONFIG?.game?.camera?.modes?.[SHOULDER_MODE] || null; }
  function combatDeps() { return window.Combat?.deps || null; }
  function combatOffsetSnapshot() {
    const horizontal = Number(document.getElementById('settingShoulderSurfOffsetH')?.value); // Read-only debug copy of the same Combat horizontal offset used by melee.
    const vertical = Number(document.getElementById('settingShoulderSurfOffsetV')?.value); // Read-only debug copy of the same Combat vertical offset used by melee.
    return {
      horizontal: Number.isFinite(horizontal) ? horizontal : null,
      vertical: Number.isFinite(vertical) ? vertical : null,
    };
  }

  function errorText(error) {
    return String(error?.stack || error?.message || error || 'unknown error');
  }

  function noteAimError(stage, error, object = null) {
    const objectLabel = String(object?.name || object?.type || object?.constructor?.name || 'unknown-root');
    const detail = errorText(error);
    const signature = `${stage}|${objectLabel}|${detail}`;
    lastAimError = { at: Date.now(), stage, object: objectLabel, detail };
    if (signature === lastAimErrorSignature) return;
    lastAimErrorSignature = signature;
    window.__farmLog?.(`[combat-aim] ${stage} skipped ${objectLabel}: ${detail}`, 'warn', 'combat');
  }

  function invalidateAimTarget(reason = 'manual', includeSurface = false) {
    targetInvalidationSerial++;
    aimTargetCache = null;
    lastAimInvalidation = String(reason || 'manual');
    if (includeSurface) {
      surfaceInvalidationSerial++;
      surfaceRayCache = null;
    }
    return true;
  }

  function heldState() {
    const deps = combatDeps();
    const heldMode = deps?.getHeldMode?.();
    const activeTool = deps?.getActiveTool?.();
    return {
      heldMode,
      activeTool,
      combatStance: heldMode === 'tool' && (activeTool === 'weapon' || activeTool === 'ranged'),
      meleeOut: heldMode === 'tool' && activeTool === 'weapon',
      rangedOut: heldMode === 'tool' && activeTool === 'ranged',
    };
  }

  function vectorFrom(raw) {
    const THREE = three();
    if (!THREE?.Vector3 || !raw || ![raw.x, raw.y, raw.z].every(Number.isFinite)) return null;
    return new THREE.Vector3(Number(raw.x), Number(raw.y), Number(raw.z));
  }

  function plainVector(vector) {
    return vector ? { x: Number(vector.x) || 0, y: Number(vector.y) || 0, z: Number(vector.z) || 0 } : null;
  }

  function distanceBetween(a, b) {
    if (!a || !b) return Infinity;
    return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
  }

  function quantized(value, quantum) {
    const number = Number(value) || 0;
    const step = Number(quantum) || 1;
    return Math.round(number / step);
  }

  function vectorSignature(vector, quantum) {
    if (!vector) return '-';
    return `${quantized(vector.x, quantum)},${quantized(vector.y, quantum)},${quantized(vector.z, quantum)}`;
  }

  function interactionRaySignature(ray) {
    if (!ray) return '';
    return `${vectorSignature(ray.origin, RAY_ORIGIN_QUANTUM_WORLD)}|${vectorSignature(ray.direction, RAY_DIRECTION_QUANTUM)}`;
  }

  function playerWorldBaseY(deps) {
    const player = deps?.player;
    const rendered = Number(deps?.getActorWorldY?.(player));
    if (Number.isFinite(rendered)) return rendered;
    const surface = Number(deps?.worldSurfaceY?.(Number(player?.x) || 0, Number(player?.y) || 0));
    return Number.isFinite(surface) ? surface : 0;
  }

  function playerProjectileOrigin(deps = rangedAimDeps || combatDeps(), itemKey = window.RangedWeapons?.equippedRangedKey?.()) {
    const THREE = three();
    const player = deps?.player;
    const tile = Number(deps?.TILE) || 64;
    if (!THREE?.Vector3 || !player) return null;
    try {
      const heldPosition = itemKey === 'torch' ? null : deps?.getHeldRangedWorldTransform?.(itemKey)?.position; // Never use the stowed ranged mesh for an adventuring torch.
      const x = Number(heldPosition?.x), y = Number(heldPosition?.y), z = Number(heldPosition?.z);
      if ([x, y, z].every(Number.isFinite)) return new THREE.Vector3(x, y, z);
    } catch (error) {
      noteAimError('player-projectile-origin', error);
    }
    return new THREE.Vector3(
      (Number(player.x) || 0) / tile,
      playerWorldBaseY(deps) + 0.55,
      (Number(player.y) || 0) / tile,
    );
  }

  function playerMeleeOrigin() {
    const deps = combatDeps();
    const THREE = three();
    if (!deps?.player || !THREE?.Vector3) return null;
    try {
      const hitboxCenter = window.RangedWeapons?.actorHitbox?.(deps.player)?.center;
      if (hitboxCenter?.clone) return hitboxCenter.clone();
    } catch (error) {
      noteAimError('player-melee-origin', error);
    }
    const tile = Number(deps.TILE) || 64;
    return new THREE.Vector3(
      (Number(deps.player.x) || 0) / tile,
      playerWorldBaseY(deps) + 0.45,
      (Number(deps.player.y) || 0) / tile,
    );
  }

  function rawInteractionRay() {
    let raw = null;
    try {
      raw = rawRangedGetPlayerInteractionRay?.()
        || combatDeps()?.getPlayerInteractionRay?.()
        || rawRangedGetPlayerAimRay?.();
    } catch (error) {
      noteAimError('interaction-ray', error);
      try { raw = rawRangedGetPlayerAimRay?.() || null; } catch (_) { raw = null; }
    }
    const origin = vectorFrom(raw?.origin);
    const direction = vectorFrom(raw?.direction);
    if (!origin || !direction || direction.lengthSq() < 1e-8) return null;
    direction.normalize();
    return { origin, direction };
  }

  function isDescendantOf(object, root) {
    if (!object || !root) return false;
    let node = object;
    while (node) {
      if (node === root) return true;
      node = node.parent || null;
    }
    return false;
  }

  function hierarchyHasIgnoredName(object) {
    let node = object;
    while (node) {
      if (SURFACE_NAME_IGNORE_RE.test(String(node.name || ''))) return true;
      if (node.userData?.interactionAimIgnore === true || node.userData?.debugOnly === true) return true;
      if (node.userData?.isBillboard === true) return true; // Grass/weed/rain/popup billboards are purely cosmetic and never stop an attack.
      node = node.parent || null;
    }
    return false;
  }

  function hierarchyVisible(object) {
    let node = object;
    while (node) {
      if (node.visible === false) return false;
      node = node.parent || null;
    }
    return true;
  }

  function materialCanBeSurface(object) {
    const materials = Array.isArray(object?.material) ? object.material : object?.material ? [object.material] : [];
    if (!materials.length) return true;
    return materials.some(material => material && material.visible !== false && (material.opacity == null || Number(material.opacity) > 0.01));
  }

  function playerAimRoots() {
    const roots = [];
    try {
      const avatar = rangedAimDeps?.getPlayerAvatarGroup?.();
      if (avatar) roots.push(avatar);
    } catch (error) {
      noteAimError('player-avatar-root', error);
    }
    try {
      const tool = combatDeps()?.toolHolder?.();
      if (tool) roots.push(tool);
    } catch (error) {
      noteAimError('player-tool-root', error);
    }
    roots.push(...(window.BattleBarricades?.aimIgnoreRoots(combatDeps()?.player) || [])); // Up on a barricade, aim past it as its shots fly.
    return roots;
  }

  function validSurfaceHit(hit, ignoredRoots) {
    const object = hit?.object;
    if (!object?.isMesh || !hit?.point || !Number.isFinite(Number(hit.distance))) return false;
    if (!hierarchyVisible(object) || !materialCanBeSurface(object) || hierarchyHasIgnoredName(object)) return false;
    if ((ignoredRoots || []).some(root => isDescendantOf(object, root))) return false;
    return true;
  }

  // Three's recursive intersectObject ignores `visible` and tests every
  // node, so a whole-scene cast paid for hidden groups, billboards, sprites,
  // popups and projectiles that validSurfaceHit then discarded - per frame
  // while a ranged weapon was out, scaling with every actor/arrow in a fight.
  // Prune exactly the subtrees validSurfaceHit would reject and only ask
  // surface-capable meshes to raycast, so hits are unchanged but cheaper.
  function intersectSurfaceCandidates(object, ignoredRoots, out) {
    if (!object || object.visible === false) return;
    if (SURFACE_NAME_IGNORE_RE.test(String(object.name || ''))) return;
    const data = object.userData;
    if (data && (data.interactionAimIgnore === true || data.debugOnly === true || data.isBillboard === true)) return;
    if (ignoredRoots.includes(object)) return;
    if (object.isMesh && materialCanBeSurface(object)) surfaceRaycaster.intersectObject(object, false, out); // Non-recursive: this walk owns the descent.
    const children = object.children;
    if (children) for (let i = 0; i < children.length; i++) intersectSurfaceCandidates(children[i], ignoredRoots, out);
  }

  function activeScene() {
    try {
      return combatDeps()?.getActiveScene?.()
        || rangedAimDeps?.getActiveScene?.()
        || window.GridTileAccessors?.getActiveScene?.()
        || null;
    } catch (error) {
      noteAimError('active-scene', error);
      return null;
    }
  }

  function cachedSurfaceHits(ray, scene = activeScene(), exact = false, strict = false) {
    const THREE = three();
    if (!THREE?.Raycaster || !scene?.children || !ray) return [];
    const raySignature = exact || strict ? `${ray.origin.x},${ray.origin.y},${ray.origin.z}|${ray.direction.x},${ray.direction.y},${ray.direction.z}` : interactionRaySignature(ray);
    const rootCount = scene.children.length;
    lastSurfaceHitsDeferred = false;
    if (
      !exact && surfaceRayCache
      && surfaceRayCache.scene === scene
      && surfaceRayCache.raySignature === raySignature
      && surfaceRayCache.rootCount === rootCount
      && surfaceRayCache.serial === surfaceInvalidationSerial
      && (!strict || nowMs() - surfaceRayCache.at < 120) // Moving world surfaces must refresh even while the reticle is still.
    ) {
      surfaceCacheHitCount++;
      return surfaceRayCache.hits;
    }
    if (
      !exact && !strict && surfaceRayCache
      && surfaceRayCache.scene === scene
      && surfaceRayCache.serial === surfaceInvalidationSerial
      && nowMs() - surfaceRayCache.at < SURFACE_RESCAN_MIN_INTERVAL_MS
    ) {
      surfaceRescanDeferredCount++;
      lastSurfaceHitsDeferred = true;
      return surfaceRayCache.hits;
    }

    if (!surfaceRaycaster) surfaceRaycaster = new THREE.Raycaster();
    const ignoredRoots = playerAimRoots();
    const hits = [];
    try {
      surfaceRaycaster.set(ray.origin, ray.direction);
      surfaceRaycaster.near = 0;
      surfaceRaycaster.far = SURFACE_RAY_MAX_WORLD;
    } catch (error) {
      noteAimError('surface-ray-setup', error);
      surfaceRayCache = { scene, raySignature, rootCount, serial: surfaceInvalidationSerial, hits, at: nowMs() };
      return hits;
    }

    surfaceRaycastCount++;
    // Raycast each top-level scene root independently. One malformed/custom
    // scene node can throw inside Three.js; isolating roots lets us skip only
    // that root and keep the rest of combat + the native camera alive.
    for (const root of Array.from(scene.children)) {
      if (!root || ignoredRoots.some(owned => isDescendantOf(owned, root))) continue;
      const localHits = [];
      try {
        intersectSurfaceCandidates(root, ignoredRoots, localHits);
      } catch (error) {
        noteAimError('surface-ray-root', error, root);
        continue;
      }
      for (const hit of localHits) {
        try {
          if (validSurfaceHit(hit, ignoredRoots)) hits.push(hit);
        } catch (error) {
          noteAimError('surface-hit-filter', error, hit?.object || root);
        }
      }
    }
    hits.sort((a, b) => Number(a.distance) - Number(b.distance));
    surfaceRayCache = { scene, raySignature, rootCount, serial: surfaceInvalidationSerial, hits, at: nowMs() };
    return hits;
  }

  // Explicit camera ray, never the muzzle-convergence ray. Share the existing
  // filtered surface cache; confirmation can request an exact, unthrottled ray.
  function firstSurfacePoint(raw, origin, range, exact = false) {
    const rayOrigin = vectorFrom(raw?.origin), direction = vectorFrom(raw?.direction);
    if (!rayOrigin || !direction || direction.lengthSq() < 1e-8 || !origin || !(range > 0)) return null;
    direction.normalize();
    const ray = { origin:rayOrigin, direction };
    const along = (origin.x-rayOrigin.x)*direction.x + (origin.y-rayOrigin.y)*direction.y + (origin.z-rayOrigin.z)*direction.z;
    const hits = cachedSurfaceHits(ray, activeScene(), exact, true);
    // Ignore camera-side geometry behind the thrower, not surfaces above them.
    const hit = hits.find(h => h.distance >= Math.max(0, along - 0.12));
    if (!hit) return null;
    const distance = Math.hypot(hit.point.x-origin.x, hit.point.y-origin.y, hit.point.z-origin.z);
    if (distance > range) return null; // Do not silently select a farther surface through a nearer one.
    return plainVector(hit.point);
  }

  function surfaceLabel(object) {
    let node = object;
    while (node) {
      if (node.name) return String(node.name);
      node = node.parent || null;
    }
    return object?.type || 'mesh';
  }

  function plainAimTarget(target) {
    if (!target) return null;
    return {
      mode: target.mode || null,
      itemKey: target.itemKey || null,
      source: target.source || null,
      maxRangeWorld: Number(target.maxRangeWorld) || 0,
      rangeTiles: target.rangeTiles ?? null,
      rangePx: target.rangePx ?? null,
      rayOrigin: plainVector(target.rayOrigin),
      rayDirection: plainVector(target.rayDirection),
      attackOrigin: plainVector(target.attackOrigin),
      point: plainVector(target.point),
      direction: plainVector(target.direction),
      rayDistance: Number(target.rayDistance) || 0,
      attackDistance: Number(target.attackDistance) || 0,
      surfaceName: target.surfaceName || null,
    };
  }

  function sharedPerspectiveAimTarget(attackOrigin, metadata = {}) {
    try {
      const rawTarget = rawGetPlayerPerspectiveTarget?.() || combatDeps()?.getPlayerPerspectiveTarget?.(); // Reads the one game-owned point without performing a scene raycast.
      const point = vectorFrom(rawTarget?.point || rawTarget); // Converts the shared endpoint into this module's Three.js vector language.
      if (!point || !attackOrigin) return null;
      let direction = point.clone().sub(attackOrigin); // Re-roots the same endpoint at the actual melee or projectile origin.
      if (direction.lengthSq() < 1e-8) return null;
      direction.normalize();
      const rayOrigin = vectorFrom(rawTarget?.cameraRay?.origin); // Preserves the screen-center source ray for mobile diagnostics.
      const rayDirection = vectorFrom(rawTarget?.cameraRay?.direction); // Preserves the screen-center direction for mobile diagnostics.
      const target = {
        ...metadata,
        source: 'shared-perspective-point',
        maxRangeWorld: Number(metadata.rangeTiles) || 0,
        rayOrigin,
        rayDirection,
        attackOrigin,
        point,
        direction,
        rayDistance: Number(rawTarget?.rayDistance) || distanceBetween(rayOrigin, point),
        attackDistance: distanceBetween(attackOrigin, point),
        surfaceName: null,
      }; // Same shape as the legacy surface resolver so pose/collision consumers need no parallel path.
      lastResolvedAimTarget = plainAimTarget(target);
      return target;
    } catch (error) {
      noteAimError('shared-perspective-target', error);
      return null;
    }
  }

  function resolveInteractionAimTarget(maxRangeWorld, attackOrigin, metadata = {}) {
    const ray = rawInteractionRay();
    const scene = activeScene();
    if (!ray || !attackOrigin || !Number.isFinite(Number(maxRangeWorld)) || Number(maxRangeWorld) <= 0) return null;
    try {
      const range = Number(maxRangeWorld);
      const raySignature = interactionRaySignature(ray);
      const attackOriginSignature = vectorSignature(attackOrigin, ATTACK_ORIGIN_QUANTUM_WORLD);
      const mode = metadata.mode || '-';
      const itemKey = metadata.itemKey || '-';
      const rangeSignature = Math.round(range * 10000);
      const rootCount = Number(scene?.children?.length) || 0;
      const targetKey = `${mode}|${itemKey}|${rangeSignature}|${raySignature}|${attackOriginSignature}|${rootCount}|${targetInvalidationSerial}`;
      if (
        aimTargetCache
        && aimTargetCache.scene === scene
        && aimTargetCache.surfaceSerial === surfaceInvalidationSerial
        && aimTargetCache.key === targetKey
      ) {
        targetCacheHitCount++;
        return aimTargetCache.target;
      }

      targetResolveCount++;
      const dx = attackOrigin.x - ray.origin.x;
      const dy = attackOrigin.y - ray.origin.y;
      const dz = attackOrigin.z - ray.origin.z;
      const alongToAttack = dx * ray.direction.x + dy * ray.direction.y + dz * ray.direction.z;
      const fallbackRayDistance = Math.max(0.5, alongToAttack + range);
      const minimumSurfaceDistance = Math.max(0, alongToAttack - SURFACE_BEFORE_PLAYER_PAD_WORLD);
      const hits = cachedSurfaceHits(ray, scene);
      const minimumConvergence = metadata.mode === 'ranged' ? RANGED_MIN_CONVERGENCE_WORLD : 0;
      const hit = hits.find(candidate => candidate.distance >= minimumSurfaceDistance
        && candidate.distance <= fallbackRayDistance + 1e-4
        && (!minimumConvergence || Math.hypot(candidate.point.x - attackOrigin.x, candidate.point.z - attackOrigin.z) >= minimumConvergence)) || null;
      const point = hit?.point?.clone?.() || ray.origin.clone().addScaledVector(ray.direction, fallbackRayDistance);
      let direction = point.clone().sub(attackOrigin);
      if (direction.lengthSq() < 1e-8) direction = ray.direction.clone();
      else direction.normalize();
      const target = {
        ...metadata,
        source: hit ? 'interaction-first-surface' : 'interaction-range-fallback',
        maxRangeWorld: range,
        rayOrigin: ray.origin,
        rayDirection: ray.direction,
        attackOrigin,
        point,
        direction,
        rayDistance: hit ? Number(hit.distance) : fallbackRayDistance,
        attackDistance: distanceBetween(attackOrigin, point),
        surfaceName: hit ? surfaceLabel(hit.object) : null,
      };
      aimTargetCache = lastSurfaceHitsDeferred ? null : { scene, surfaceSerial: surfaceInvalidationSerial, key: targetKey, target }; // A deferred (older-ray) answer must refresh once the rescan interval passes.
      lastResolvedAimTarget = plainAimTarget(target);
      return target;
    } catch (error) {
      noteAimError('resolve-target', error);
      try {
        const range = Number(maxRangeWorld);
        const point = attackOrigin.clone().addScaledVector(ray.direction, range);
        const fallback = {
          ...metadata,
          source: 'interaction-safe-fallback',
          maxRangeWorld: range,
          rayOrigin: ray.origin,
          rayDirection: ray.direction,
          attackOrigin,
          point,
          direction: ray.direction.clone(),
          rayDistance: range,
          attackDistance: range,
          surfaceName: null,
        };
        lastResolvedAimTarget = plainAimTarget(fallback);
        return fallback;
      } catch (_) {
        return null;
      }
    }
  }

  function rangedInteractionAimTarget(itemKey = window.RangedWeapons?.equippedRangedKey?.(), launchOrigin = null) {
    try {
      if (itemKey !== 'torch' && !heldState().rangedOut) return null;
      if (itemKey === 'torch' && !launchOrigin && !window.AdventuringTools?.isThrowAiming?.()) return null;
      const def = itemKey ? window.RangedWeapons?.config?.[itemKey] : null;
      const rangeTiles = Number(def?.rangeTiles);
      const origin = vectorFrom(launchOrigin) || (itemKey === 'torch' ? window.RangedWeapons?.actorHitbox?.((rangedAimDeps || combatDeps())?.player)?.center : null) || playerProjectileOrigin(rangedAimDeps || combatDeps(), itemKey); // Prefer actual torch or actor center.
      if (!itemKey || !origin || !Number.isFinite(rangeTiles) || rangeTiles <= 0) return null;
      // Both hatchets and torches converge from their own hand to the first reticle surface; use the shared horizon only when surface resolution fails.
      const reticleTarget = resolveInteractionAimTarget(rangeTiles, origin, { mode: 'ranged', itemKey, rangeTiles });
      if (reticleTarget) return reticleTarget;
      return sharedPerspectiveAimTarget(origin, { mode: 'ranged', itemKey, rangeTiles });
    } catch (error) {
      noteAimError('ranged-target', error);
      return null;
    }
  }

  function rangedInteractionAimRay() {
    try {
      const target = rangedInteractionAimTarget();
      if (target?.attackOrigin && target?.direction) return { origin: target.attackOrigin.clone(), direction: target.direction.clone() };
    } catch (error) {
      noteAimError('ranged-ray', error);
    }
    try { return rawRangedGetPlayerAimRay?.() || rawRangedGetPlayerInteractionRay?.() || null; }
    catch (_) { return null; }
  }

  function currentMeleeRangePx() {
    if (activeMeleeRange && activeMeleeRange.expiresAt >= nowMs()) return activeMeleeRange.rangePx;
    if (activeMeleeRange) {
      activeMeleeRange = null;
      invalidateAimTarget('melee-range-expired', false);
    }
    const deps = combatDeps();
    try {
      const comboId = window.Combat?.loadout?.getSlot?.('tap1') || deps?.currentComboAbilityId?.() || 'swingCombo';
      const steps = window.Combat?.comboData?.[comboId];
      const baseRange = Number(deps?.weaponAbility?.('cut')?.rangePx) || (Number(deps?.TILE) || 64) * 1.05;
      const rangeScale = Number(window.Combat?.comboData?.RANGE_SCALE);
      const scale = Number.isFinite(rangeScale) ? rangeScale : 1;
      const maxStepMul = Array.isArray(steps) && steps.length ? Math.max(...steps.map(step => Number(step?.rangeMul) || 1)) : 1;
      const effects = window.CombatProgression?.getEffects?.(deps?.currentWeaponKey?.(), comboId) || { stats: {} };
      return baseRange * maxStepMul * scale * (1 + (Number(effects?.stats?.rangeMul) || 0));
    } catch (error) {
      noteAimError('melee-range', error);
      return (Number(deps?.TILE) || 64) * 1.05;
    }
  }

  function committedMeleeAimTarget(attackOrigin, metadata = {}) {
    try {
      const committed = window.HobunjiCombatCameraAlignment?.meleeHitTarget?.(); // Bridge chooses the staged strike's snapshot first, the active movement-lunge snapshot second, and otherwise yields to live reticle aim.
      const point = vectorFrom(committed?.point);
      if (!point || !attackOrigin) return null;
      let direction = point.clone().sub(attackOrigin); // Re-roots the frozen endpoint at the player's current collision origin without ever following the target actor.
      const solve = window.HobunjiCombatCameraAlignment?.resolveCommittedDirection; // Same no-look-back solve as movement.
      if (solve) {
        if (!solve(committed, attackOrigin, direction)) return null;
      } else {
        if (direction.lengthSq() < 1e-8) return null;
        direction.normalize();
      }
      const target = {
        ...metadata,
        source: committed.source || 'screen-reticle-box3',
        maxRangeWorld: Number(metadata.rangeTiles) || 0,
        rayOrigin: null,
        rayDirection: null,
        attackOrigin,
        point,
        direction,
        rayDistance: Number(committed.rayDistance) || 0,
        attackDistance: distanceBetween(attackOrigin, point),
        surfaceName: committed.targetId || null,
      };
      lastResolvedAimTarget = plainAimTarget(target);
      return target;
    } catch (error) {
      noteAimError('committed-melee-target', error);
      return null;
    }
  }

  function meleeInteractionAimTarget() {
    try {
      const deps = combatDeps();
      if (!heldState().meleeOut) return null;
      const origin = playerMeleeOrigin();
      if (!deps?.player || !origin) return null;
      const rangePx = currentMeleeRangePx();
      const tile = Number(deps.TILE) || 64;
      const rangeTiles = Math.max(0.05, rangePx / tile);
      const metadata = {
        mode: 'melee',
        itemKey: deps.currentWeaponKey?.() || null,
        rangeTiles,
        rangePx,
      };
      const committedTarget = committedMeleeAimTarget(origin, metadata);
      if (committedTarget) return committedTarget; // Lunge and strike share the exact attack-start Box3 point; no moving-target homing occurs.
      const sharedTarget = sharedPerspectiveAimTarget(origin, metadata);
      if (sharedTarget) return sharedTarget;
      return resolveInteractionAimTarget(rangeTiles, origin, metadata);
    } catch (error) {
      noteAimError('melee-target', error);
      return null;
    }
  }

  function installInteractionRangedAim() {
    const ranged = window.RangedWeapons;
    if (rangedAimInstalled || typeof ranged?.init !== 'function') return rangedAimInstalled;
    baseRangedInit = ranged.init.bind(ranged);
    ranged.init = function interactionTargetRangedInit(injectedDeps) {
      rawRangedGetPlayerAimRay = injectedDeps?.getPlayerAimRay || null;
      // combat-camera-alignment-bridge.js, when installed, supplies this explicit
      // muzzle-parallel ray for our private surface resolver; getPlayerInteractionRay
      // itself always stays the real camera-centered ray for ordinary consumers.
      rawRangedGetPlayerInteractionRay = injectedDeps?.getMuzzleParallelInteractionRay || injectedDeps?.getPlayerInteractionRay || null;
      rawGetPlayerPerspectiveTarget = injectedDeps?.getPlayerPerspectiveTarget || null;
      const wrappedDeps = {
        ...injectedDeps,
        getPlayerAimRay: () => rangedInteractionAimRay(),
      }; // Animation position/orientation stays owned by game.js so species/gender orbit scaling and camera yaw/pitch are applied exactly once.
      rangedAimDeps = wrappedDeps;
      invalidateAimTarget('ranged-init', true);
      return baseRangedInit(wrappedDeps);
    };
    rangedAimInstalled = true;
    return true;
  }

  function captureMeleeRange(rangePx, durationS = 0, source = 'attack') {
    const reach = Number(rangePx);
    if (!Number.isFinite(reach) || reach <= 0) return false;
    activeMeleeRange = {
      rangePx: reach,
      source,
      startedAt: nowMs(),
      expiresAt: nowMs() + (Math.max(0.05, Number(durationS) || 0) + MELEE_RANGE_CAPTURE_PAD_S) * 1000,
    };
    invalidateAimTarget(`melee-range:${source}`, false);
    return true;
  }

  function installMeleeRangeCapture() {
    const deps = combatDeps();
    if (!deps || meleeRangeCaptureInstalled) return meleeRangeCaptureInstalled;
    const rawSwing = deps.triggerWeaponSwingVisual;
    if (typeof rawSwing === 'function') {
      deps.triggerWeaponSwingVisual = function interactionRangeAwareSwing(durationS, options = {}) {
        try { captureMeleeRange(options?.coneRangePx, Number(durationS) + (Number(options?.holdS) || 0), 'swing-windup'); } catch (_) {}
        return rawSwing.apply(this, arguments);
      };
    }
    const rawHold = deps.triggerWeaponHoldVisual;
    if (typeof rawHold === 'function') {
      deps.triggerWeaponHoldVisual = function interactionRangeAwareHold(durationS, options = {}) {
        try { captureMeleeRange(options?.coneRangePx, Number(durationS) + (Number(options?.holdS) || 0), 'hold-windup'); } catch (_) {}
        return rawHold.apply(this, arguments);
      };
    }
    const rawLunge = deps.beginCombatLunge;
    if (typeof rawLunge === 'function') {
      deps.beginCombatLunge = function interactionRangeAwareLunge(distancePx, durationS, hopUnits, hitTest = null) {
        try { captureMeleeRange(hitTest?.rangePx, durationS, 'lunge/strike'); } catch (_) {}
        return rawLunge.apply(this, arguments);
      };
    }
    meleeRangeCaptureInstalled = typeof rawSwing === 'function' || typeof rawHold === 'function' || typeof rawLunge === 'function';
    return meleeRangeCaptureInstalled;
  }

  function installInteractionMeleeAim() {
    const deps = combatDeps();
    if (!deps || meleeAimInstalled) return meleeAimInstalled;
    rawMeleeAimDirection = deps.getPlayerMeleeAimDirection;
    rawMeleeAimPitch = deps.getPlayerMeleeAimPitch;
    deps.getPlayerMeleeAimDirection = function sharedInteractionMeleeDirection() {
      try {
        const target = meleeInteractionAimTarget();
        if (target?.direction) return plainVector(target.direction);
      } catch (error) {
        noteAimError('melee-direction-callback', error);
      }
      try { return rawMeleeAimDirection?.(); } catch (_) { return null; }
    };
    deps.getPlayerMeleeAimPitch = function sharedInteractionMeleePitch() {
      try {
        const target = meleeInteractionAimTarget();
        if (target?.direction) return Math.asin(Math.max(-1, Math.min(1, target.direction.y)));
      } catch (error) {
        noteAimError('melee-pitch-callback', error);
      }
      try { return rawMeleeAimPitch?.() || 0; } catch (_) { return 0; }
    };
    if (!rawMeleeHit && typeof window.Combat?.meleeHit === 'function') {
      rawMeleeHit = window.Combat.meleeHit.bind(window.Combat);
      window.Combat.meleeHit = function interactionTargetMeleeHit(attacker, targetActor, options = {}) {
        if (attacker === deps.player && !options?.direction) {
          try {
            const target = meleeInteractionAimTarget();
            if (target?.direction) options = { ...options, direction: plainVector(target.direction) };
          } catch (error) {
            noteAimError('melee-hit-direction', error);
          }
        } // Explicit caller directions (notably the HUD readiness probe) stay live and are never replaced by an attack commit.
        return rawMeleeHit(attacker, targetActor, options);
      };
    }
    meleeAimInstalled = true;
    return true;
  }

  function installCombatInitBridge() {
    if (combatInitBridgeInstalled) return true;
    const combat = window.Combat;
    const previousInit = combat?.init;
    if (!combat || typeof previousInit !== 'function') return false;
    combat.init = function rangedFocusCombatInitBridge(...args) {
      const result = previousInit.apply(this, args);
      try {
        installMeleeRangeCapture();
        installInteractionMeleeAim();
        invalidateAimTarget('combat-init', true);
      } catch (error) {
        noteAimError('combat-init-bridge', error);
      }
      return result;
    };
    combat.init.__hobunjiRangedFocusInitBridge = true;
    combatInitBridgeInstalled = true;
    return true;
  }

  function thrownCharge(itemKey) {
    try {
      const archetypes = window.HobunjiRangedWeaponArchetypes;
      const activeItemKey = archetypes?.activeThrownChargeItemKey?.();
      return activeItemKey === itemKey ? activeItemKey : null;
    } catch (_) {
      return null;
    }
  }

  function focusState() {
    const ranged = window.RangedWeapons;
    const held = heldState();
    const torchAiming = window.AdventuringTools?.isThrowAiming?.() === true; // Uses the same FOV easing as a charged thrown weapon.
    const itemKey = torchAiming ? 'torch' : ranged?.equippedRangedKey?.() || null;
    const def = itemKey ? ranged?.config?.[itemKey] : null;
    const rangedType = def?.rangedType || 'load-fire';
    const charging = torchAiming || (rangedType === 'thrown' && !!thrownCharge(itemKey));
    const loaded = !torchAiming && rangedType !== 'thrown' && !!itemKey && ranged?.isLoaded?.(itemKey) === true;
    const spyglass = window.Spyglass?.isAiming?.() === true; // Used to arbitrate the exclusive spyglass and weapon-focus camera targets.
    const spyglassCloser = window.Spyglass?.isLookingCloser?.() === true; // Adds the small secondary zoom only during the Look Closer state.
    const active = spyglass || ((torchAiming || held.rangedOut) && !!itemKey && (charging || loaded));
    return {
      active,
      spyglass,
      spyglassCloser,
      reason: spyglass ? (spyglassCloser ? 'spyglass-look-closer' : 'spyglass-lens') : !torchAiming && !held.rangedOut ? 'ranged-not-out' : !itemKey ? 'no-ranged-item' : charging ? 'thrown-windup' : loaded ? 'loaded' : 'not-ready',
      itemKey,
      rangedType,
      charging,
      loaded,
      ...held,
    };
  }

  function easeToward(current, target, dt) {
    const seconds = Math.max(0, Math.min(0.1, Number(dt) || 0));
    const amount = 1 - Math.exp(-FOCUS_EASE_PER_SEC * seconds);
    return current + (target - current) * amount;
  }

  function applyFov() {
    const mode = shoulderModeConfig();
    if (!mode) return null;
    if (baseFovDeg == null) {
      const authored = Number(mode.fovDeg);
      if (Number.isFinite(authored) && authored > 1) baseFovDeg = authored;
    }
    if (baseFovDeg == null) return null;
    const rangedFov = Math.min(baseFovDeg, TIGHT_FOV_DEG); // Existing ranged focus keeps its original blend regardless of the utility lens.
    const spyglassFov = Math.min(baseFovDeg, SPYGLASS_FOV_DEG); // Used as an additional optical contribution, not a sudden replacement for rangedFov.
    const closeFov = Math.min(baseFovDeg, SPYGLASS_CLOSE_FOV_DEG); // Used only for the final small Look Closer step.
    const next = baseFovDeg + (rangedFov - baseFovDeg) * blend + (spyglassFov - rangedFov) * spyglassBlend + (closeFov - spyglassFov) * spyglassCloseBlend;
    const current = Number(mode.fovDeg);
    if (!Number.isFinite(current) || Math.abs(current - next) > CAMERA_WRITE_EPSILON) mode.fovDeg = next;

    const camera = rangedAimDeps?.getActiveCamera?.(); // Used to apply every eased FOV sample immediately, independent of Settings/select quantization or native camera refresh cadence.
    if (camera && (!Number.isFinite(Number(camera.fov)) || Math.abs(Number(camera.fov) - next) > CAMERA_WRITE_EPSILON)) {
      camera.fov = next;
      camera.updateProjectionMatrix?.();
    }
    lastAppliedFov = next;
    return next;
  }

  function logTransition(state, fovDeg, combatOffsets) {
    const signature = `${state.active ? 1 : 0}|${state.reason}|${state.itemKey || '-'}|${state.rangedType}`;
    if (signature === lastFocusSignature) return;
    lastFocusSignature = signature;
    const fovText = Number.isFinite(fovDeg) ? fovDeg.toFixed(1) : 'n/a';
    const horizontalText = Number.isFinite(combatOffsets?.horizontal) ? combatOffsets.horizontal.toFixed(2) : 'n/a';
    const verticalText = Number.isFinite(combatOffsets?.vertical) ? combatOffsets.vertical.toFixed(2) : 'n/a';
    window.__farmLog?.(`[ranged-camera] ${state.active ? 'focus ON' : 'focus off'}: ${state.reason}; ${state.itemKey || 'none'}; fov=${fovText}; combatOffsetH=${horizontalText}; combatOffsetV=${verticalText}; native Combat offsets remain untouched.`, 'combat');
  }

  function updateCameraFocus(dt) {
    window.Spyglass?.update?.(); // Camera transitions or newly equipped gear immediately cancel the lens before choosing an optical target.
    const state = focusState();
    blend = easeToward(blend, state.active ? 1 : 0, dt);
    spyglassBlend = easeToward(spyglassBlend, state.spyglass ? 1 : 0, dt); // Fades the base spyglass magnification smoothly on raise/lower.
    spyglassCloseBlend = easeToward(spyglassCloseBlend, state.spyglassCloser ? 1 : 0, dt); // Eases the additional Look Closer zoom independently.
    if (state.active && 1 - blend < RESTORE_EPSILON) blend = 1;
    if (!state.active && blend < RESTORE_EPSILON) blend = 0;
    if (state.spyglass && 1 - spyglassBlend < RESTORE_EPSILON) spyglassBlend = 1;
    if (!state.spyglass && spyglassBlend < RESTORE_EPSILON) spyglassBlend = 0;
    if (state.spyglassCloser && 1 - spyglassCloseBlend < RESTORE_EPSILON) spyglassCloseBlend = 1;
    if (!state.spyglassCloser && spyglassCloseBlend < RESTORE_EPSILON) spyglassCloseBlend = 0;
    const fovDeg = applyFov();
    const combatOffsets = combatOffsetSnapshot(); // Used only for mobile-readable diagnostics; ranged focus never writes either melee Combat offset.

    // Deliberately do not resolve/raycast the combat target here. This function
    // runs from RangedWeapons.update for the focus easing only. Aim resolution
    // happens lazily in the ranged/melee consumers and persists until one of
    // its material input signatures changes.
    // Only stash cheap, unshared references here; snapshot() below does the
    // (rarely-called, debug-only) cloning, so this runs every frame for free.
    lastFocusSnapshotInputs = { state, fovDeg, combatOffsets };
    logTransition(state, fovDeg, combatOffsets);
  }

  function aimPerformanceSnapshot() {
    return {
      surfaceRaycasts: surfaceRaycastCount,
      surfaceCacheHits: surfaceCacheHitCount,
      surfaceRescansDeferred: surfaceRescanDeferredCount,
      targetResolves: targetResolveCount,
      targetCacheHits: targetCacheHitCount,
      surfaceInvalidationSerial,
      targetInvalidationSerial,
      lastInvalidation: lastAimInvalidation,
      surfaceCacheActive: !!surfaceRayCache,
      targetCacheActive: !!aimTargetCache,
    };
  }

  function installInvalidationEvents() {
    const invalidateSurface = event => invalidateAimTarget(event?.type || 'world-change', true);
    const invalidateTarget = event => invalidateAimTarget(event?.type || 'combat-change', false);
    // These are cheap event listeners, not polling. Some events already exist;
    // the scene/world aliases are intentionally harmless hooks for current or
    // future placement/transition systems that choose to announce mutations.
    for (const type of ['hobunji-scene-change', 'hobunji-area-change', 'hobunji-world-object-change']) {
      window.addEventListener?.(type, invalidateSurface);
    }
    for (const type of ['hobunji-attack-values-loaded', 'hobunji-ranged-ammo-change', 'hobunji-combat-loadout-change']) {
      window.addEventListener?.(type, invalidateTarget);
    }
  }

  function install() {
    const ranged = window.RangedWeapons;
    if (!ranged) return false;
    installInteractionRangedAim();
    installCombatInitBridge();
    if (typeof ranged.update !== 'function' || installed) return !!ranged;
    baseUpdate = ranged.update.bind(ranged);
    ranged.update = function rangedUpdateWithCameraFocus(dt) {
      const result = baseUpdate(dt);
      try { updateCameraFocus(dt); }
      catch (error) { noteAimError('frame-update', error); }
      return result;
    };
    installed = true;
    installInvalidationEvents();
    return true;
  }

  function restoreAuthoredCamera() {
    blend = 0;
    spyglassBlend = 0;
    const mode = shoulderModeConfig();
    if (mode && baseFovDeg != null && Math.abs(Number(mode.fovDeg) - baseFovDeg) > CAMERA_WRITE_EPSILON) {
      mode.fovDeg = baseFovDeg;
    }
    const camera = rangedAimDeps?.getActiveCamera?.(); // Used to restore the native optical framing immediately when focus is explicitly reset.
    if (camera && baseFovDeg != null && Math.abs(Number(camera.fov) - baseFovDeg) > CAMERA_WRITE_EPSILON) {
      camera.fov = baseFovDeg;
      camera.updateProjectionMatrix?.();
    }
    lastAppliedFov = baseFovDeg;
  }

  function currentInteractionAimTarget() {
    const state = heldState();
    if (window.AdventuringTools?.isThrowAiming?.()) return plainAimTarget(rangedInteractionAimTarget('torch', window.AdventuringTools.getThrowAimOrigin?.()));
    if (window.AdventuringTools?.isHoldingTorch?.()) return null; // A stowed combat slot cannot supply a torch's aim after release.
    if (state.rangedOut) return plainAimTarget(rangedInteractionAimTarget());
    if (state.meleeOut) return plainAimTarget(meleeInteractionAimTarget());
    return null;
  }

  window.HobunjiRangedCameraFocus = {
    version: VERSION,
    install,
    updateCameraFocus,
    restoreAuthoredCamera,
    invalidateAimTarget,
    firstSurfacePoint,
    rangedInteractionAimRay,
    rangedInteractionAimTarget, // Explicit item and launch origin for adventuring throws; uses the same cached world-surface resolver.
    interactionAimTarget: currentInteractionAimTarget,
    attackCameraTarget: currentInteractionAimTarget,
    captureMeleeRange,
    aimPerformance: aimPerformanceSnapshot,
    snapshot: () => ({
      ...(lastFocusSnapshotInputs ? lastFocusSnapshotInputs.state : focusState()),
      blend,
      spyglassBlend,
      spyglassCloseBlend,
      fovDeg: lastFocusSnapshotInputs ? lastFocusSnapshotInputs.fovDeg : undefined,
      baseFovDeg,
      combatOffsets: lastFocusSnapshotInputs ? { ...lastFocusSnapshotInputs.combatOffsets } : combatOffsetSnapshot(),
      tightFovDeg: TIGHT_FOV_DEG,
      spyglassFovDeg: SPYGLASS_FOV_DEG,
      spyglassCloseFovDeg: SPYGLASS_CLOSE_FOV_DEG,
      rangedAimInstalled,
      combatInitBridgeInstalled,
      meleeAimInstalled,
      meleeRangeCaptureInstalled,
      cameraMutation: 'native-shoulder-fov-optical-zoom+native-combat-offsets',
      aimAlignment: 'ranged-reticle-first-surface+melee-frozen-reticle-then-perspective',
      aimUpdateMode: 'change-driven-persistent-cache',
      interactionAimTarget: lastResolvedAimTarget ? { ...lastResolvedAimTarget } : null,
      activeMeleeRange: activeMeleeRange ? { ...activeMeleeRange } : null,
      animationPitchOwner: 'game.js species-scale-then-camera-orbit',
      lastAimError: lastAimError ? { ...lastAimError } : null,
      aimPerformance: aimPerformanceSnapshot(),
    }),
    tuning: {
      tightFovDeg: TIGHT_FOV_DEG,
      spyglassFovDeg: SPYGLASS_FOV_DEG,
      spyglassCloseFovDeg: SPYGLASS_CLOSE_FOV_DEG,
      easePerSecond: FOCUS_EASE_PER_SEC,
      surfaceRayMaxWorld: SURFACE_RAY_MAX_WORLD,
      rayOriginQuantumWorld: RAY_ORIGIN_QUANTUM_WORLD,
      rayDirectionQuantum: RAY_DIRECTION_QUANTUM,
      surfaceRescanMinIntervalMs: SURFACE_RESCAN_MIN_INTERVAL_MS,
      attackOriginQuantumWorld: ATTACK_ORIGIN_QUANTUM_WORLD,
    },
  };
  window.__rangedCameraFocusDebug = window.HobunjiRangedCameraFocus;

  install();
})();
