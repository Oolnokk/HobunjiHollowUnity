// Gives non-humanoid world actors the same authored terrain/support lift used
// by the player and NPCs without taking ownership of their movement Y. It also
// owns the prone-in-water resource hazard.
(() => {
  'use strict';

  if (window.HobunjiAnimalSubtleElevation) return;

  const terrain = window.HobunjiTownSubtleElevation;
  const walkable = window.HobunjiWalkableElevation;
  if (!terrain?.sampleHeightAt || !walkable?.surfaceLiftAt) return;

  const EPSILON = 1e-8;
  const WATER_WORLD_Y_PER_DEPTH = 0.5 / 3.0; // Used by waterSurfaceYAtRaw; mirrors game.js SLAB_H / MAX_WATER.
  const PRONE_WATER_HEALTH_FRACTION_PER_SECOND = 0.035; // Used by applyProneWaterHazard to drain Health while a prone actor is in a river/stream.
  const PRONE_WATER_WINDED_FRACTION_PER_SECOND = 0.08; // Used by applyProneWaterHazard to build Winded Stamina while a prone actor is in a river/stream.
  const NON_RIG_NAME = /(ground[_ -]?shadow|shadow|resource[_ -]?ring|reticle|popup|debug|hitbox|target[_ -]?ring|torch|tool[_ -]?holder|weapon[_ -]?holder|held[_ -]?item[_ -]?(?:holder|plane)|tool[_ -]?plane|weapon[_ -]?plane)/i; // Used by rigCentroidWorldY to keep helpers/actual equipment visuals out without excluding body-pose wrappers.
  const liftedRoots = []; // Reused each render so temporary animal Y offsets can be restored without per-frame pair allocations.
  const liftedBaseYs = []; // Parallel to liftedRoots; stores each root's movement-owned Y for restoration after rendering.
  const seenActors = new Set(); // Reused each render to dedupe actors exposed through overlapping runtime dependency sets.
  const seenRoots = new Set(); // Reused each render to avoid recording an avatar/shadow root twice through aliases.
  const waterSeenRoots = new Set(); // Prevents duplicate swim shifts for shared actor roots.
  const waterOffsets = new Map(); // Separate final-pose transaction, restored before the player composer unwinds.
  let waterWorldPosition = null; // Scratch vector for world-Y translations of nested followers.

  let runtimeDeps = null; // Captured from PixelProbe.init; supplies renderer/current-area, NPC walkers, and creature registries when available.
  let combatDeps = null; // Captured from Combat.init; supplies player, wild creatures, companions, mounts, and creature corpses.
  let farmDeps = null; // Captured from FarmAnimals.init; supplies live livestock that do not live in Combat registries.
  let renderDepth = 0; // Prevents accidental nested renderer wrappers from stacking the same temporary lift twice.
  let rigBox = null; // Lazily allocated THREE.Box3 used by rigCentroidWorldY without per-frame object churn.
  let meshBox = null; // Lazily allocated THREE.Box3 used to accumulate one visible rig mesh at a time.
  let portraitCenter = null; // Lazily allocated THREE.Vector3 used by the portrait-root centroid fallback.
  let hazardTicks = 0; // Cumulative mobile-debug counter for successful prone-water hazard ticks.
  let lastHazardActor = null; // Mobile-debug label for the most recent prone actor harmed by water.
  let lastHazardDamage = 0; // Mobile-debug amount of Health damage requested by the most recent hazard tick.
  let lastHazardWinded = 0; // Mobile-debug amount of Winded Stamina requested by the most recent hazard tick.
  let lastDebug = {
    area: null,
    appliedActors: 0,
    appliedRoots: 0,
    skippedShoulderPets: 0,
    skippedBandits: 0,
    skippedMountedPhysicalGround: 0, // Counts mounts whose height was resolved by the shared physical town surface, not by this later render hook.
    maxLift: 0,
    lastActor: null,
    lastLift: 0,
    lastTerrainLift: 0,
    lastSupportLift: 0,
    waterActors: 0,
    weatherWaterRejectedSamples: 0,
    lastWeatherWaterRejectedType: null,
    maxWaterSink: 0,
    lastWaterActor: null,
    lastWaterSurfaceY: null,
    lastRigCentroidY: null,
    lastAnticipatedVisualLiftY: 0,
    reason: 'not-rendered',
  };

  function finite(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function activeArea() {
    return runtimeDeps?.getCurrentArea?.()
      || combatDeps?.getCurrentArea?.()
      || farmDeps?.getCurrentArea?.()
      || null;
  }

  function terrainLiftAt(worldX, worldZ, area = activeArea()) {
    if (area === 'town') return finite(terrain.sampleHeightAt(worldX, worldZ), 0);
    if (area === 'farm') {
      // Farmhouse/barn inclines are authored by PlayerHouseElevation rather
      // than the town map. Read its live continuous sampler at render time so
      // flattened/sleeping livestock remain grounded on the same visible slope.
      return finite(window.HobunjiFarmSubtleElevation?.sampleHeightAt?.(worldX, worldZ), 0);
    }
    return 0;
  }

  function supportLiftAt(worldX, worldZ, area = activeArea()) {
    return finite(walkable.surfaceLiftAt(worldX, worldZ, area), 0);
  }

  function totalLiftAt(worldX, worldZ, area = activeArea()) {
    return terrainLiftAt(worldX, worldZ, area) + supportLiftAt(worldX, worldZ, area);
  }

  function chainFutureGlobal(name, patch) {
    if (window[name]) {
      patch(window[name]);
      return;
    }
    const descriptor = Object.getOwnPropertyDescriptor(window, name);
    if (descriptor && typeof descriptor.set === 'function') {
      const priorGet = descriptor.get;
      const priorSet = descriptor.set;
      Object.defineProperty(window, name, {
        configurable: descriptor.configurable !== false,
        enumerable: descriptor.enumerable !== false,
        get() { return priorGet ? priorGet.call(window) : undefined; },
        set(value) {
          priorSet.call(window, value);
          patch(priorGet ? priorGet.call(window) : value);
        },
      });
      return;
    }
    if (descriptor && descriptor.configurable === false) return;
    let value;
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: true,
      get() { return value; },
      set(next) {
        value = next;
        patch(next);
      },
    });
  }

  function patchCombat(api) {
    if (!api || api.__hobunjiAnimalSubtleElevation || typeof api.init !== 'function') return;
    combatDeps = api.deps || combatDeps;
    const originalInit = api.init;
    api.init = function animalSubtleElevationCombatInit(injectedDeps) {
      combatDeps = injectedDeps || combatDeps;
      return originalInit.apply(this, arguments);
    };
    api.__hobunjiAnimalSubtleElevation = true;
  }

  function patchFarmAnimals(api) {
    if (!api || api.__hobunjiAnimalSubtleElevation || typeof api.init !== 'function') return;
    const originalInit = api.init;
    api.init = function animalSubtleElevationFarmInit(injectedDeps) {
      farmDeps = injectedDeps || farmDeps;
      return originalInit.apply(this, arguments);
    };
    api.__hobunjiAnimalSubtleElevation = true;
  }

  function actorLabel(actor) {
    return actor?.name
      || actor?.livestockId
      || actor?.id
      || actor?.creatureKey
      || actor?.animalKey
      || actor?.def?.label
      || actor?.rec?.id
      || 'actor';
  }

  function isShoulderPet(actor) {
    return actor?.stableRole === 'shoulderPet' || actor?.role === 'shoulderPet';
  }

  function actorIsActiveHere(actor, area) {
    if (!actor) return false;
    if (actor.areaId && area && actor.areaId !== area) return false;
    const group = actor.avatarRef?.group;
    if (!group?.position || group.visible === false || !group.parent) return false;
    return true;
  }

  function offsetRoot(root, deltaY) {
    if (!root?.position || root.visible === false || !(Math.abs(deltaY) > EPSILON)) return false;
    const baseY = finite(root.position.y, NaN);
    if (!Number.isFinite(baseY)) return false;
    if (!seenRoots.has(root)) {
      seenRoots.add(root);
      liftedRoots.push(root);
      liftedBaseYs.push(baseY);
    }
    root.position.y += deltaY;
    return true;
  }

  function liftActor(actor, area, kind) {
    if (!actor || seenActors.has(actor)) return false;
    seenActors.add(actor);

    if (actor.isBandit && !actor.isAmphibiousFishCorpse) {
      // Humanoid bandits already follow the NPC/humanoid elevation path.
      // Amphibious fish corpses reuse isBandit only as a combat-state sentinel,
      // so keep those animal corpses on this render-lift path.
      lastDebug.skippedBandits++;
      return false;
    }
    if (isShoulderPet(actor)) {
      // Shoulder pets are attached to a player visual root by
      // PlayerBodyAttachmentBridge and already inherit the player's composed
      // subtle-elevation transform. Lifting them again here would double it.
      lastDebug.skippedShoulderPets++;
      return false;
    }
    if ((area === 'town' && actor === window.Mounts?.rideEntity && actor._mountedTownSurfaceActive === true)
        || (actor === window.Mounts?.rideEntity && (actor._mountHop?.manual === true || actor._mountHop?.obstacleHop === true))) {
      // The town support sampler and manual vaults already provide absolute feet Y.
      // A late terrain/support offset would raise both above the actual collision path
      // and potentially detach the rider when passing over another surface.
      lastDebug.skippedMountedPhysicalGround++;
      return false;
    }
    if (!actorIsActiveHere(actor, area)) return false;

    const group = actor.avatarRef.group;
    const worldX = finite(group.position.x, NaN);
    const worldZ = finite(group.position.z, NaN);
    if (!Number.isFinite(worldX) || !Number.isFinite(worldZ)) return false;

    const terrainLift = terrainLiftAt(worldX, worldZ, area);
    const supportLift = supportLiftAt(worldX, worldZ, area);
    const lift = terrainLift + supportLift;
    const hopLift = kind === 'companion' ? window.TzatzulLiveVisuals?.companionLift?.(actor, 'hop') || 0 : 0; // Draw the current hop exactly, independently of smoothed terrain height.
    const bodyLift = lift + hopLift; // The shadow only follows the terrain and support, including at takeoff and touchdown.

    let roots = 0;
    if (offsetRoot(group, bodyLift)) roots++;
    // Creature ground shadows are scene siblings rather than avatar children;
    // move them by the same temporary lift so they remain on the raised ground.
    if (actor.groundShadow && offsetRoot(actor.groundShadow, lift)) roots++;
    if (!roots) return false;

    lastDebug.appliedActors++;
    lastDebug.appliedRoots += roots;
    lastDebug.maxLift = Math.max(lastDebug.maxLift, Math.abs(bodyLift), Math.abs(lift));
    lastDebug.lastActor = actorLabel(actor);
    lastDebug.lastLift = lift;
    lastDebug.lastTerrainLift = terrainLift;
    lastDebug.lastSupportLift = supportLift;
    lastDebug.lastHopLift = hopLift;
    return true;
  }

  function eachActor(setLike, kind, area) {
    if (!setLike || typeof setLike[Symbol.iterator] !== 'function') return;
    for (const actor of setLike) liftActor(actor, area, kind);
  }

  function tileSize() {
    return Math.max(0, finite(combatDeps?.TILE, 0));
  }

  function activeTileAt(col, row) {
    return window.GridTileAccessors?.getActiveTileAt?.(col, row)
      || window.GridTileAccessors?.getActiveGrid?.()?.[row]?.[col]
      || null;
  }

  function activeWaterTileAtRaw(rawX, rawY) {
    const tile = tileSize();
    if (!(tile > 0) || !Number.isFinite(rawX) || !Number.isFinite(rawY)) return null;
    const candidate = activeTileAt(Math.floor(rawX / tile), Math.floor(rawY / tile));
    return candidate && (candidate.type === 'river' || candidate.type === 'stream') ? candidate : null;
  }

  // Floods can conceal a native waterway, but must never turn standing on land
  // into a swimming pose. Coordinates are the rendered tile, not the sim target.
  function allowWeatherWaterAt(col, row) {
    const type = activeTileAt(col, row)?.type; // Used only for weather-generated water samples.
    if (type === 'river' || type === 'stream' || type === 'waterfall') return true;
    lastDebug.weatherWaterRejectedSamples++; // Mobile Surface Debug: counts rejected samples, not unique actors.
    lastDebug.lastWeatherWaterRejectedType = type ?? null;
    return false;
  }

  function waterSurfaceYAtRaw(rawX, rawY) {
    const tile = activeWaterTileAtRaw(rawX, rawY);
    if (!tile) return null;
    const groundY = finite(combatDeps?.worldSurfaceY?.(rawX, rawY), NaN);
    if (!Number.isFinite(groundY)) return null;
    return groundY + Math.max(0, finite(tile.water, 0)) * WATER_WORLD_Y_PER_DEPTH;
  }

  function isAvatarBodyBranch(object) {
    const name = String(object?.name || '').toLowerCase();
    const role = String(object?.userData?.modelRole || '').toLowerCase();
    const pipeline = String(object?.userData?.pngPipelineMode || '').toLowerCase();
    return role === 'temporary-npc-demo-model'
      || role === 'player'
      || role === 'player-avatar'
      || (pipeline === 'single' && role.includes('demo-model'))
      || name.includes('player_avatar')
      || name.includes('player_portrait')
      || name.includes('temporary_npc_portrait_model')
      || name.includes('procedural_feet')
      || name.includes('procedural_hands');
  }

  function shouldExcludeRigBranch(object, root) {
    const name = String(object?.name || '');
    if (NON_RIG_NAME.test(name) || object?.userData?.toolPlane) return true;
    // game.js's heldItemHolder is an unnamed visible Group directly under
    // playerMesh; PlayerBodyTransformComposer uses this same structural cue
    // to identify held visuals. Keep named body/procedural roots, but exclude
    // that unnamed attachment so drawing an item cannot change swim depth.
    const playerRoot = window.PlayerBodyTransformComposer?.getPlayerMesh?.();
    return root === playerRoot
      && object !== root
      && object?.parent === root
      && object?.type === 'Group'
      && object.visible !== false
      && !name.trim()
      && !isAvatarBodyBranch(object);
  }

  function rigCentroidWorldY(root) {
    if (!root?.position) return NaN;
    const THREE_NS = window.THREE || globalThis.THREE;
    if (THREE_NS?.Box3 && THREE_NS?.Vector3 && root.updateMatrixWorld) {
      rigBox ||= new THREE_NS.Box3();
      meshBox ||= new THREE_NS.Box3();
      rigBox.makeEmpty();
      root.updateWorldMatrix?.(true, false); // An authored parent pose may have changed this frame.
      root.updateMatrixWorld(true);

      const visit = (object, excluded) => {
        if (!object || object.visible === false) return;
        const blocked = excluded || shouldExcludeRigBranch(object, root);
        if (!blocked && object.isMesh && object.geometry) {
          const geometry = object.geometry; // Bounding box is reused so each rig mesh contributes once without recursively rescanning its children.
          if (!geometry.boundingBox && typeof geometry.computeBoundingBox === 'function') geometry.computeBoundingBox();
          if (geometry.boundingBox && object.matrixWorld) {
            meshBox.copy(geometry.boundingBox).applyMatrix4(object.matrixWorld);
            if (!meshBox.isEmpty()) rigBox.union(meshBox);
          }
        }
        for (const child of (object.children || [])) visit(child, blocked);
      };
      visit(root, false);
      if (!rigBox.isEmpty()) return (rigBox.min.y + rigBox.max.y) * 0.5;
    }

    // Fallback for stripped test harnesses or an avatar still building: use
    // the portrait-tagged child center before falling back to the root itself.
    let portrait = null;
    root.traverse?.(child => {
      if (!portrait && Number.isFinite(child?.userData?.portraitModelHeight)) portrait = child;
    });
    if (portrait?.getWorldPosition) {
      const THREE_NS = window.THREE || globalThis.THREE;
      if (THREE_NS?.Vector3) {
        portraitCenter ||= new THREE_NS.Vector3();
        portrait.getWorldPosition(portraitCenter);
        return portraitCenter.y;
      }
    }
    return finite(root.position.y, NaN);
  }

  function belongsTo(root, ancestor) {
    for (let node = root; node; node = node.parent) if (node === ancestor) return true;
    return false;
  }

  function portraitCentroidY(root, portrait) {
    // The authored painted-plane center is stable even if a weapon, hat, limb
    // or particle extends beyond the body. Use the existing rig bounds only
    // for older avatars that do not publish the portrait centroid metadata.
    if (portrait && (portrait === root || belongsTo(portrait, root))) {
      const d = portrait.userData;
      if (Number.isFinite(d?.visualCentroidLocalY)) {
        portrait.updateWorldMatrix?.(true, false);
        const m = portrait.matrixWorld?.elements;
        if (m) return m[13] + m[1] * (d.visualCentroidLocalX || 0)
          + m[5] * d.visualCentroidLocalY + m[9] * (d.visualCentroidLocalZ || 0);
      }
      if (portrait.isMesh && portrait.geometry) {
        portrait.updateWorldMatrix?.(true, false);
        if (!portrait.geometry.boundingBox) portrait.geometry.computeBoundingBox?.();
        const b = portrait.geometry.boundingBox, m = portrait.matrixWorld?.elements;
        // Front/back cards share this center even when the front is hidden by facing.
        if (b && m) return m[13] + m[1] * (b.min.x + b.max.x) * .5
          + m[5] * (b.min.y + b.max.y) * .5 + m[9] * (b.min.z + b.max.z) * .5;
      }
    }
    return rigCentroidWorldY(root);
  }

  function moveWaterRoot(root, deltaY) {
    if (!root?.position || root.visible === false || waterOffsets.has(root) || Math.abs(deltaY) <= EPSILON) return false;
    const p = root.position;
    if (!Number.isFinite(p.y) || !Number.isFinite(deltaY)) return false;
    const saved = [p.x, p.y, p.z]; // The late hook owns exactly this temporary transform.
    if (root.parent && !root.parent.isScene && root.parent.worldToLocal && root.getWorldPosition && window.THREE?.Vector3) {
      waterWorldPosition ||= new window.THREE.Vector3();
      root.getWorldPosition(waterWorldPosition);
      waterWorldPosition.y += deltaY;
      root.parent.worldToLocal(waterWorldPosition);
      p.copy(waterWorldPosition);
    } else p.y += deltaY;
    waterOffsets.set(root, saved);
    root.updateMatrix?.(); // Frozen/explicit matrix writers must see this draw-only translation.
    return true;
  }

  function moveWaterFollowers(root, followers, deltaY) {
    if (!followers) return;
    for (const follower of followers) {
      if (!follower || follower === root || belongsTo(follower, root)) continue;
      // A provider can return a nested root already moved by another provider.
      let inherited = false;
      for (let p = follower.parent; p; p = p.parent) if (waterOffsets.has(p)) { inherited = true; break; }
      if (!inherited) moveWaterRoot(follower, deltaY);
    }
  }

  function airborne(actor) {
    // Match the live motion owners rather than treating a raised support as flight.
    if (!actor) return false;
    if (actor.tzatzulCapturedBy || actor._knockbackLedgeAir || actor._knockbackLedgeFall || actor._climbFall
        || actor._cliffClimb?.phase === 'fall' || actor._freeJump?.phase === 'air' || actor._freeJump?.phase === 'rope'
        || actor._mountHop || (actor.lungeLandingPending && Number.isFinite(actor.lungeFlightWorldY))
        || (actor.lunging && (actor.lungeHopCurrent > .01 || actor.lungeDirectFlightStrength > .01))
        || (actor._banditLunging && actor._banditLungeAirborne)
        || (actor._animalAttack?.state?.airborne && actor._animalAttack.state.stage === 'leap')) return true;
    if (actor.prone || actor._downed || actor._denHidden) return false;
    if (actor.isHarlyaoLich && actor._lichHoverOffsetWorld > .01) return true;
    if (!actor.def?.isFlyingSpecies) return false;
    if (window.FlyingAnimalFlight?.isAirborne?.(actor)) return true;
    const flight = actor._companionBirdMotion;
    return flight?.mode === 'flight' && flight.lift > .01 && !actor.onBranch && !actor._cliffClimb
      && !actor._cliffRouteTravel && !(actor.knockbackT > 0);
  }

  function applyWaterCentroidSink(root, rawX, rawY, label, sample, options = {}) {
    if (!root?.position || root.visible === false || waterSeenRoots.has(root)) return 0;
    const tile = tileSize(); // Fallback for stripped harnesses without a live scene transform.
    if (!(tile > 0) || !sample) return 0;
    // The mesh, not the unsmoothed simulation coordinate, must meet the visible water.
    const p = root.position;
    let x = p.x, z = p.z, worldY = p.y;
    if (root.parent && !root.parent.isScene && root.updateWorldMatrix) {
      root.updateWorldMatrix(true, false);
      const m = root.matrixWorld?.elements;
      if (m) { x = m[12]; z = m[14]; worldY = m[13]; }
    }
    if (!root.isObject3D && Number.isFinite(rawX) && Number.isFinite(rawY)) { x = rawX / tile; z = rawY / tile; }
    const waterSurfaceY = sample(x, z);
    if (!Number.isFinite(waterSurfaceY)) return 0;
    // Animal/hostile roots are center-anchored; the player and walkers are feet-anchored.
    const lift = options.anticipatedLift || 0;
    const visualFeet = worldY - (options.groundOffset || 0) + lift;
    const feetY = Number.isFinite(options.physicalFeetY) ? Math.max(visualFeet, options.physicalFeetY) : visualFeet;
    if (feetY > waterSurfaceY + EPSILON) return 0;
    const centroidY = portraitCentroidY(root, options.portrait || root) + lift;
    if (!Number.isFinite(centroidY)) return 0;
    waterSeenRoots.add(root);
    const sink = waterSurfaceY - centroidY;
    if (!moveWaterRoot(root, sink)) return 0;
    moveWaterFollowers(root, options.followers, sink);
    lastDebug.waterActors++;
    lastDebug.maxWaterSink = Math.max(lastDebug.maxWaterSink, Math.abs(sink));
    lastDebug.lastWaterActor = label || root.name || 'character';
    lastDebug.lastWaterSurfaceY = waterSurfaceY;
    lastDebug.lastRigCentroidY = centroidY;
    lastDebug.lastAnticipatedVisualLiftY = lift;
    return sink;
  }

  function actorRawPosition(actor) {
    const x = finite(actor?.x, NaN);
    const y = finite(actor?.y, NaN);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  function applyActorWaterSink(actor, area, sample) {
    if (!actorIsActiveHere(actor, area) || isShoulderPet(actor) || airborne(actor)) return 0;
    const root = actor.avatarRef.group;
    if (window.ActorRigCompositor?.renderPoseOwner?.(root)) return 0; // A carried/paired pose owns its world position.
    const raw = actorRawPosition(actor);
    const groundOffset = (Number.isFinite(actor.groundLift) ? actor.groundLift : (Number(actor.halfHeight) || 0))
      * (Number.isFinite(actor.scaleY) ? actor.scaleY : 1); // Same center-to-feet scaling as mount support.
    const followers = actor.isBandit ? [actor._banditToolHolder, actor._banditRangedToolHolder, actor._banditFlaskToolHolder] : null;
    return applyWaterCentroidSink(root, raw?.x, raw?.y, actorLabel(actor), sample, {
      groundOffset, physicalFeetY: actor.physicalFeetY,
      portrait: Number.isFinite(root.userData?.visualCentroidLocalY) ? root : actor.avatarRef.frontPlane,
      followers,
    });
  }

  function eachActorWaterSink(setLike, area, sample) {
    if (!setLike || typeof setLike[Symbol.iterator] !== 'function') return;
    for (const actor of setLike) {
      if (actor !== window.Mounts?.rideEntity) applyActorWaterSink(actor, area, sample); // Active mounts float only in the rider/carrier transaction.
    }
  }

  function playerComposerElevationLift(root) {
    const sit = runtimeDeps?.getSitInteraction?.();
    if (sit && sit.phase !== 'out') return 0;
    const x = finite(root?.position?.x, NaN);
    const z = finite(root?.position?.z, NaN);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;
    return totalLiftAt(x, z, activeArea());
  }

  function applyPlayerWaterSink(sample, area, composed) {
    const player = combatDeps?.player;
    const raw = actorRawPosition(player);
    if (!raw || airborne(player)) return;
    const composer = window.PlayerBodyTransformComposer;
    const root = composer?.getPlayerMesh?.() || window.ProceduralHandAttachments?.gameDeps?.playerMesh
      || window.Combat?.deps?.playerMesh || null;
    if (!root || window.ActorRigCompositor?.renderPoseOwner?.(root)) return;
    const mount = window.Mounts?.rideEntity;
    if (mount) {
      if (window.Mounts.rideState !== 'mounted') return; // Don't interfere with mounting/dismount choreography.
      const delta = applyActorWaterSink(mount, area, sample);
      if (delta) {
        moveWaterRoot(root, delta);
        moveWaterFollowers(root, composer?.getVisualRoots?.(), delta);
      }
      return;
    }
    applyWaterCentroidSink(root, raw.x, raw.y, 'player', sample, {
      portrait: window.WorldPortraitLife?.getPlayerAvatar?.()?.group,
      physicalFeetY: player?.physicalFeetY,
      anticipatedLift: composed ? 0 : playerComposerElevationLift(root),
      followers: composer?.getVisualRoots?.(),
    });
  }

  function liveNpcWalkers() {
    if (Array.isArray(runtimeDeps?.npcWalkers)) return runtimeDeps.npcWalkers;
    if (Array.isArray(window._npcWalkers)) return window._npcWalkers;
    const debugWalkers = window.__hobunjiFurnitureDebug?.getNpcWalkers?.();
    return Array.isArray(debugWalkers) ? debugWalkers : [];
  }

  function applyNpcWalkerWaterSinks(area, sample) {
    const tile = tileSize();
    if (!(tile > 0)) return;
    for (const walker of liveNpcWalkers()) {
      if (!walker?.root?.position || walker.root.visible === false || (walker.area && area && walker.area !== area)) continue;
      const rawX = finite(walker.root.position.x, NaN) * tile;
      const rawY = finite(walker.root.position.z, NaN) * tile;
      if (Number.isFinite(rawX) && Number.isFinite(rawY) && !airborne(walker) && !window.ActorRigCompositor?.renderPoseOwner?.(walker.root)) {
        applyWaterCentroidSink(walker.root, rawX, rawY, `npc:${actorLabel(walker)}`, sample, {
          portrait: walker.avatarGroup, followers: [walker.stationToolMesh, window.NpcHeldEquipment?.getWorldHolder?.(walker)],
        });
      }
    }
  }

  function applyRenderLift() {
    const area = activeArea();
    liftedRoots.length = 0;
    liftedBaseYs.length = 0;
    seenActors.clear();
    seenRoots.clear();
    waterSeenRoots.clear();
    lastDebug = {
      area,
      appliedActors: 0,
      appliedRoots: 0,
      skippedShoulderPets: 0,
      skippedBandits: 0,
      skippedMountedPhysicalGround: 0, // Counts physically grounded town mounts skipped by the later animal render-lift hook.
      maxLift: 0,
      lastActor: null,
      lastLift: 0,
      lastTerrainLift: 0,
      lastSupportLift: 0,
      lastHopLift: 0, // Included in the existing mobile Surface Debug readout.
      waterActors: 0,
      weatherWaterRejectedSamples: 0,
      lastWeatherWaterRejectedType: null,
      maxWaterSink: 0,
      lastWaterActor: null,
      lastWaterSurfaceY: null,
      lastRigCentroidY: null,
      lastAnticipatedVisualLiftY: 0,
      reason: area ? 'zero-lift' : 'no-active-area',
    };
    if (!area) return;

    const hostileObjects = combatDeps?.hostileObjects || runtimeDeps?.hostileObjects;
    const companionObjects = combatDeps?.companionObjects || runtimeDeps?.companionObjects;
    const corpseObjects = combatDeps?.corpseObjects || runtimeDeps?.corpseObjects;
    const animalObjects = farmDeps?.animalObjects || runtimeDeps?.animalObjects;

    eachActor(hostileObjects, 'hostile', area);
    eachActor(companionObjects, 'companion', area);
    eachActor(corpseObjects, 'corpse', area);
    eachActor(animalObjects, 'farm', area);

    if (lastDebug.appliedActors) lastDebug.reason = 'temporary-render-lift';
  }

  // Run after the other pose hooks. This uses the final drawn centroid and is
  // independent of material opacity, X-ray options and gameplay physics.
  function applyWaterRenderLift(scene, composed) {
    const area = activeArea();
    if (!area) return;
    const sample = window.HeldObjectRenderOrder?.createWaterSurfaceSampler?.(scene, allowWeatherWaterAt);
    if (!sample) return; // Dry scenes do not enumerate actors a second time.
    try {
      applyPlayerWaterSink(sample, area, composed);
      eachActorWaterSink(combatDeps?.hostileObjects || runtimeDeps?.hostileObjects, area, sample);
      eachActorWaterSink(combatDeps?.companionObjects || runtimeDeps?.companionObjects, area, sample);
      eachActorWaterSink(combatDeps?.corpseObjects || runtimeDeps?.corpseObjects, area, sample);
      eachActorWaterSink(farmDeps?.animalObjects || runtimeDeps?.animalObjects, area, sample);
      applyNpcWalkerWaterSinks(area, sample);
    } catch (error) {
      restoreWaterRenderLift();
      throw error;
    }
  }

  function restoreWaterRenderLift() {
    for (const [root, p] of waterOffsets) {
      if (!root?.position) continue;
      if (root.position.set) root.position.set(...p);
      else { root.position.x = p[0]; root.position.y = p[1]; root.position.z = p[2]; }
      root.updateMatrix?.();
    }
    waterOffsets.clear();
    waterSeenRoots.clear();
  }

  function restoreRenderLift() {
    for (let index = liftedRoots.length - 1; index >= 0; index--) {
      const root = liftedRoots[index];
      if (root?.position) root.position.y = liftedBaseYs[index];
    }
    liftedRoots.length = 0;
    liftedBaseYs.length = 0;
    seenRoots.clear();
    seenActors.clear();
    waterSeenRoots.clear();
  }

  function applyProneWaterHazard(entity, dt, resourceSystem) {
    if (!entity?.prone || entity.health <= 0) return;
    const area = activeArea();
    if (entity.areaId && area && entity.areaId !== area) return;
    const raw = actorRawPosition(entity);
    if (!raw || !activeWaterTileAtRaw(raw.x, raw.y)) return;
    const seconds = Math.max(0, finite(dt, 0));
    if (!(seconds > 0)) return;

    const healthDamage = Math.max(0, finite(entity.maxHealth, 0) * PRONE_WATER_HEALTH_FRACTION_PER_SECOND * seconds);
    const winded = Math.max(0, finite(entity.maxStamina, 0) * PRONE_WATER_WINDED_FRACTION_PER_SECOND * seconds);
    if (healthDamage > 0) resourceSystem.applyDamage?.(entity, healthDamage, {
      reason: 'prone in water',
      environmental: true,
      ignoreArmorWeight: true,
    });
    if (winded > 0) resourceSystem.addAffliction?.(entity, 'windedStamina', winded);
    resourceSystem.enforceCaps?.(entity);

    hazardTicks++;
    lastHazardActor = entity === combatDeps?.player ? 'player' : actorLabel(entity);
    lastHazardDamage = healthDamage;
    lastHazardWinded = winded;
  }

  function patchResourceSystem(api) {
    if (!api || api.__hobunjiProneWaterHazard || typeof api.tick !== 'function') return;
    const originalTick = api.tick;
    api.tick = function proneWaterAwareTick(entity, dt, options) {
      const result = originalTick.apply(this, arguments);
      applyProneWaterHazard(entity, dt, api);
      return result;
    };
    api.__hobunjiProneWaterHazard = true;
  }

  function patchRenderer(renderer) {
    if (!renderer || typeof renderer.render !== 'function' || renderer.__hobunjiAnimalSubtleElevationRenderHook) return;
    if (window.RenderHooks?.register) {
      // Once per world frame (js/render-hooks.js): every pass — main, PNG
      // depth, shell, held replays — sees the same lifted animals, and the
      // lift is computed once instead of per top-level render call.
      window.RenderHooks.register({
        id: 'animal-subtle-elevation',
        owner: 'animal-subtle-elevation-bridge.js',
        order: window.RenderHooks.ORDER.ANIMAL_ELEVATION,
        scope: 'frame',
        appliesTo: ctx => ctx.renderer === renderer && (ctx.frame ? ctx.scene === ctx.frame.scene : ctx.depth === 0),
        before: () => { applyRenderLift(); return true; },
        after: () => restoreRenderLift(),
      });
      window.RenderHooks.register({
        id: 'water-centroid', owner: 'animal-subtle-elevation-bridge.js',
        order: window.RenderHooks.ORDER.NPC_SOCIAL_INHIBITION + 1, scope: 'frame',
        appliesTo: ctx => ctx.renderer === renderer && (ctx.frame ? ctx.scene === ctx.frame.scene : ctx.depth === 0),
        before: ctx => applyWaterRenderLift(ctx.scene, true),
        after: () => restoreWaterRenderLift(),
      });
      renderer.__hobunjiAnimalSubtleElevationRenderHook = true;
      return;
    }
    const baseRender = renderer.render;
    renderer.render = function animalSubtleElevationRender(...args) {
      const outermost = renderDepth++ === 0;
      try {
        if (outermost) { applyRenderLift(); applyWaterRenderLift(args[0], false); }
        return baseRender.apply(this, args);
      } finally {
        renderDepth--;
        if (outermost) { restoreWaterRenderLift(); restoreRenderLift(); }
      }
    };
    renderer.__hobunjiAnimalSubtleElevationRenderHook = true;
  }

  function patchPixelProbe(api) {
    if (!api || api.__hobunjiAnimalSubtleElevation || typeof api.init !== 'function') return;
    const originalInit = api.init;
    api.init = function animalSubtleElevationPixelProbeInit(injectedDeps) {
      runtimeDeps = injectedDeps || runtimeDeps;
      const result = originalInit.apply(this, arguments);
      patchRenderer(injectedDeps?.renderer);
      return result;
    };
    api.__hobunjiAnimalSubtleElevation = true;
  }

  function installPixelProbeHook() {
    chainFutureGlobal('PixelProbe', patchPixelProbe);
  }

  function debugSnapshot() {
    const farmFurniture = activeArea() === 'farm'
      ? (window.HobunjiFurnitureSurfaceElevation?.getDebug?.() || null)
      : null; // Included in the existing mobile Surface Debug alert so furniture grounding can be checked without devtools.
    return {
      ...lastDebug,
      renderDepth,
      farmFurniture,
      proneWaterHazard: {
        ticks: hazardTicks,
        lastActor: lastHazardActor,
        lastDamage: lastHazardDamage,
        lastWinded: lastHazardWinded,
        healthFractionPerSecond: PRONE_WATER_HEALTH_FRACTION_PER_SECOND,
        windedFractionPerSecond: PRONE_WATER_WINDED_FRACTION_PER_SECOND,
      },
    };
  }

  function installMobileDebugButton() {
    if (!/[?&]walkElevDebug=1(?:&|$)/.test(location.search) || document.getElementById('animalElevationDebugButton')) return;
    const button = document.createElement('button'); // Mobile-safe diagnostics; no console/devtools required.
    button.id = 'animalElevationDebugButton';
    button.type = 'button';
    button.textContent = 'Surface Debug';
    button.style.cssText = 'position:fixed;right:8px;top:126px;z-index:100000;padding:8px 10px;font:12px monospace';
    button.addEventListener('click', () => {
      const text = JSON.stringify(debugSnapshot(), null, 2);
      navigator.clipboard?.writeText(text).catch(() => {});
      alert(text);
    });
    document.body.appendChild(button);
  }

  chainFutureGlobal('Combat', patchCombat);
  chainFutureGlobal('FarmAnimals', patchFarmAnimals);
  chainFutureGlobal('ResourceSystem', patchResourceSystem);
  installPixelProbeHook();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installMobileDebugButton, { once: true });
  else installMobileDebugButton();

  window.HobunjiAnimalSubtleElevation = Object.freeze({
    terrainLiftAt,
    supportLiftAt,
    totalLiftAt,
    waterSurfaceYAtRaw,
    rigCentroidWorldY,
    isInSwimWater(entity) {
      const raw = actorRawPosition(entity);
      return !!raw && !!activeWaterTileAtRaw(raw.x, raw.y);
    },
    getDebug: debugSnapshot,
  });
  window.__animalSubtleElevationDebug = debugSnapshot;
})();
