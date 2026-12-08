// Dev Testing Switchbox — dev-only performance/visual kill switches for
// whatever expensive system doesn't matter for the thing currently being
// tested. Lives entirely in this one file: reads/writes its own
// localStorage-backed flags, patches a handful of shared engine primitives
// so it doesn't have to chase every call site of the systems it turns off,
// and renders a checkbox panel in two places — the existing Dev Tools panel
// (#devSpawnPanel, opened via the 🐾 button, itself already gated behind
// Settings' Dev Mode switch) for use mid-session, and the character/world
// select screen (onboarding-core.js's #ob-overlay, or save-startup-gate.js's
// empty-save gate on a brand-new browser) so switches can be set before ever
// loading into a farm. Both surfaces are gated behind the same
// `hobunjiDevMode` localStorage flag Settings' Dev Mode checkbox writes.
//
// UI model: every checkbox is free to flip with no immediate effect — one
// shared Confirm button per panel instance applies every checked box as
// "on" and every unchecked box as "off" in a single batch, persists that
// combination, and reloads once so each gated system only has to check its
// flag a single time, at its own boot/first-use point, rather than on every
// call or frame.
//
// Must load after js/audio-system.js, js/water-system.js,
// js/foliage-generator.js, js/WallBuilder.js, js/HousePieceGen.js, and
// js/tool-metal-recolor.js (whose exported functions/prototypes it wraps),
// and after js/rain-planes.js (which document.writes in js/sky-dome.js) —
// and before game.js (whose own boot calls into all of them and reads
// window.DevTestingSwitchbox.flags directly). See index.html's script
// order, right before the game.js tag.
(() => {
  'use strict';

  const STORAGE_KEY = 'hobunji_dev_switchbox_v1';

  // Order here is also the on-screen checkbox order.
  const SWITCHES = Object.freeze({
    noAudio: {
      label: '🔇 Audio',
      hint: 'Mutes every game sound — SFX, footsteps, ambience, animal voices, music.',
    },
    noNpcBehavior: {
      label: '🚶 NPC & Creature AI',
      hint: 'Freezes villager schedules/pathing and all wildlife/bandit AI, spawning, and corpse cleanup.',
    },
    renderOnlyOffscreenActors: {
      label: 'Off-camera actors: simulation only (skip renders & combat particles)',
      hint: 'Beyond the shared radius AND outside the camera, hide ordinary hostile/villager visual roots from all world passes and suppress supported cosmetic combat emitters. AI, movement, resources and attacks keep ticking. Leave the Freeze switches off for a pure rendering comparison.',
    },
    freezeOffscreenCombat: {
      label: 'Freeze active off-camera hostile combat beyond radius',
      hint: 'Skips hostile actor ticks only while an existing combat target, attack, or combat state is present. Independent projectiles and other owners still run.',
    },
    freezeOffscreenHostiles: {
      label: 'Freeze off-camera hostiles beyond radius',
      hint: 'Skips ordinary hostile AI, attacks, movement, resource updates and pose ticks when beyond the radius AND outside the camera. External systems and in-flight projectiles still run.',
    },
    freezeDistantHostiles: {
      label: 'Freeze all hostiles beyond radius (even visible)',
      hint: 'Deliberately extreme distance-only comparison; overrides the camera condition. Scripted/special-owner actors retain their normal updates.',
    },
    freezeOffscreenNpcs: {
      label: 'Freeze off-camera villagers beyond radius',
      hint: 'Stops ordinary same-area walker updates outside the camera and beyond the radius; nearby interaction checks still run.',
    },
    freezeOffAreaNpcs: {
      label: 'Freeze villagers in other areas',
      hint: 'Stops walker scheduling/locomotion instead of resolving off-area logical locations. Villagers may miss arrivals until you revisit their area.',
    },
    noWaterSim: {
      label: '💧 Water Simulation',
      hint: 'Skips the periodic water-level recompute (rain fill/drainage).',
    },
    lowPolyFoliage: {
      label: '🧊 Low-Poly Foliage',
      hint: 'Replaces newly generated trees/bushes/boulders/stumps with plain box placeholders.',
    },
    noSkySphere: {
      label: '🌌 Sky Sphere',
      hint: 'Hides the sky dome (sun/moon/clouds/stars) every frame. Ambient lighting math is unaffected — only the visible dome disappears.',
    },
    noBrickWalls: {
      label: '🧱 Brick Wall Generation',
      hint: "Skips WallBuilder's instanced brick/stone geometry used on house walls and road curbs — the plain building/road base underneath still renders.",
    },
    noShingleGlbs: {
      label: '🏚️ Eave/Shingle GLBs',
      hint: 'Never loads the authored shingle GLB; roofs fall back to the existing simpler procedural tube shingles.',
    },
    noGrass: {
      label: '🌱 Grass',
      hint: "Turns off the farm/town/wilderness grass billboard layer — same effect as Settings' own Grass toggle.",
    },
    noWind: {
      label: '🍃 Wind',
      hint: "Stops the wind-sway shader on grass/foliage billboards — same effect as Settings' own Wind toggle.",
    },
    noShellOutlines: {
      label: '✏️ Shell Outlines',
      hint: "Disables the black shell-outline render pass (and the other outline passes gated by the same Settings switch).",
    },
    noVerdigris: {
      label: '🟢 Verdigris',
      hint: 'Skips tool oxidation/aging recoloring; base metal tinting still applies.',
    },
  });

  const DEFAULT_FREEZE_RADIUS = 12; // Shared tile-distance threshold for the visibility experiments.
  function normalizeFreezeRadius(value) {
    if (value === '' || value == null || !Number.isFinite(Number(value))) return DEFAULT_FREEZE_RADIUS;
    return Math.max(0, Math.min(256, Math.round(Number(value))));
  }

  function readFlags() {
    const flags = Object.fromEntries(Object.keys(SWITCHES).map(key => [key, false]));
    try {
      const raw = window.localStorage?.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed) for (const key of Object.keys(SWITCHES)) if (typeof parsed[key] === 'boolean') flags[key] = parsed[key];
      flags.freezeRadiusTiles = normalizeFreezeRadius(parsed?.freezeRadiusTiles);
    } catch (_) {}
    flags.freezeRadiusTiles = normalizeFreezeRadius(flags.freezeRadiusTiles);
    return flags;
  }

  const flags = readFlags();
  function saveFlags() {
    try { window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(flags)); } catch (_) {}
  }

  // Applies a full { switchName: boolean } batch (as produced by a panel's
  // Confirm click) in one shot. Returns false and does nothing if the batch
  // matches what's already active, so Confirm never reloads for no reason.
  function applyFlags(nextFlags) {
    const radius = normalizeFreezeRadius(nextFlags.freezeRadiusTiles ?? flags.freezeRadiusTiles);
    let changed = radius !== flags.freezeRadiusTiles;
    for (const key of Object.keys(SWITCHES)) {
      if (!!flags[key] !== !!nextFlags[key]) { changed = true; break; }
    }
    if (!changed) return false;
    for (const key of Object.keys(SWITCHES)) flags[key] = !!nextFlags[key];
    flags.freezeRadiusTiles = radius;
    saveFlags();
    location.reload();
    return true;
  }

  // The counters are updated only by enabled diagnostic batches, never by a new actor scan.
  const visibilityStats = {
    hostileBatches: 0, hostileSkipped: 0, lastHostileSkipped: 0,
    npcBatches: 0, npcSkipped: 0, lastNpcSkipped: 0, offAreaNpcSkipped: 0,
    visualFrames: 0, visualActorsHidden: 0, lastVisualActorsHidden: 0,
    visualRootsHidden: 0, visualVfxSkips: 0,
  };

  const visibilityMath = {}; // Reused diagnostic-only math; each actor batch runs synchronously.
  function getVisibilityMath(kind, camera) {
    const T = window.THREE;
    let math = visibilityMath[kind];
    if (!math) math = visibilityMath[kind] = {
      frustum: new T.Frustum(), matrix: new T.Matrix4(), sphere: new T.Sphere(new T.Vector3(), 5.5),
    };
    camera.updateMatrixWorld?.(true);
    math.frustum.setFromProjectionMatrix(
      math.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem);
    return math;
  }
  function activeHostileCombat(c) {
    return !!(c.targetPlayer || c.targetCreature || c._chunkCombatTarget || c._chunkFactionEcologyTarget
      || c._banditAction || c._rangedAction || c.telegraphState || c._banditLunging || c._enemyDodge
      || c.state === 'chase' || c.state === 'patrol-chase' || c.state === 'searching'
      || window.Combat?.animalAttacks?.isBusy?.(c) || window.Combat?.telegraph?.isBusy?.(c));
  }

  // A batch owns one current camera frustum. Unknown bounds fail open; the
  // distance-only switch intentionally ignores camera/bounds entirely.
  function beginVisibilityExperiment(kind, camera, player, area, tile, surfaceAt, visualOnly = false) {
    const hostile = kind === 'hostile';
    const distanceOnly = !visualOnly && hostile && flags.freezeDistantHostiles;
    const combatOnly = !visualOnly && hostile && flags.freezeOffscreenCombat && !flags.freezeOffscreenHostiles && !distanceOnly;
    const screen = visualOnly ? flags.renderOnlyOffscreenActors
      : hostile ? flags.freezeOffscreenHostiles || flags.freezeOffscreenCombat : flags.freezeOffscreenNpcs;
    const offArea = !visualOnly && !hostile && flags.freezeOffAreaNpcs;
    if (!distanceOnly && !screen && !offArea) return null;
    // Do not freeze authoritative actors for a guest or when dev mode is off.
    if (!devModeEnabled() || window.ActorRegistry?.playerCount?.() !== 1
        || !Number.isFinite(tile) || tile <= 0
        || !Number.isFinite(player?.x) || !Number.isFinite(player?.y)) return null;
    const px = player.x / tile, pz = player.y / tile;
    const radius = normalizeFreezeRadius(flags.freezeRadiusTiles);
    const radiusSq = radius * radius;
    let frustum = null, sphere = null;
    if (screen && !distanceOnly && camera?.projectionMatrix && camera?.matrixWorldInverse && window.THREE) {
      try {
        const math = getVisibilityMath(visualOnly ? 'visual-' + kind : kind, camera);
        frustum = math.frustum; sphere = math.sphere;
      } catch (_) { frustum = null; }
    }
    const batchKey = hostile ? 'hostileBatches' : 'npcBatches';
    const totalKey = hostile ? 'hostileSkipped' : 'npcSkipped';
    const lastKey = hostile ? 'lastHostileSkipped' : 'lastNpcSkipped';
    if (!visualOnly) {
      visibilityStats[batchKey]++;
      visibilityStats[lastKey] = 0;
    }

    function outside(x, y, z, bound) {
      if (!frustum || !sphere || !Number.isFinite(x) || !Number.isFinite(y)
          || !Number.isFinite(z) || !Number.isFinite(bound)) return false;
      sphere.center.set(x,y,z);
      sphere.radius = bound;
      return !frustum.intersectsSphere(sphere);
    }
    function distant(x,z) {
      const dx = x-px, dz = z-pz;
      return Number.isFinite(dx) && Number.isFinite(dz) && dx*dx+dz*dz > radiusSq;
    }
    function skipped(otherArea = false) {
      if (visualOnly) return true; // Render counters count actual hidden roots, not predicate calls.
      visibilityStats[totalKey]++;
      visibilityStats[lastKey]++;
      if (otherArea) visibilityStats.offAreaNpcSkipped++;
      return true;
    }
    return hostile ? function skipHostile(c) {
      // These actors have separate movement/attack owners or scripted obligations.
      if (!c || c.areaId !== area || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return false;
      const x = c.x / tile, z = c.y / tile;
      if (!distant(x,z)) return false;
      if (c.isCompanion || c.banditCompanion || c.combatTutorialTarget
          || c.combatTutorialHostile || c.combatTutorialPreview || c._festivalDuel || c.isHarlyaoArmyMember
          || c.isRuinSkeeri || c.hiveKey || c.tzatzulCapturedBy || c.tzatzulCarrying
          || c._attachment || window.TzatzulFlightRuntime?.owns?.(c)) return false;
      if (combatOnly && !activeHostileCombat(c)) return false;
      if (distanceOnly) return skipped();
      if (!frustum) return false;
      const pos = c.avatarRef?.group?.position;
      let bound = Math.max(5.5, 2 + Math.abs(Number(c.halfHeight) || 0) * 3);
      if (visualOnly) {
        const scale = c.avatarRef?.group?.scale; // Large actor rigs and extended silhouettes fail open at the view edge.
        const extent = Math.max(Number(c.visualModelWidth) || 0, Number(c.visualModelHeight) || 0,
          Number(c.def?.modelWidth) || 0, Number(c.def?.modelHeight) || 0);
        const mult = Math.max(1, Math.abs(Number(scale?.x) || 1), Math.abs(Number(scale?.y) || 1), Math.abs(Number(scale?.z) || 1));
        bound = Math.max(bound, (2 * extent + 3) * mult);
      }
      // Do not estimate a missing airborne/branch pose using ground height.
      if (!pos && (c.onBranch || c._cliffClimb || c._climbLeap || c.def?.isFlyingSpecies)) return false;
      const y = pos?.y ?? surfaceAt?.(c);
      if (!outside(x,y,z,bound)) return false;
      // A lagging rig may still be on screen even after its logical body left.
      if (pos && !outside(pos.x,pos.y,pos.z,bound)) return false;
      return skipped();
    } : function skipWalker(w) {
      if (!w || typeof w.area !== 'string' || !w.area || w.combatTutorialSuspended
          || w._familyBabyFollowing || w.pause === Infinity) return false;
      if (w.area !== area) return offArea ? skipped(true) : false;
      if (!screen || !frustum) return false;
      const pos = w.root?.position;
      if (!pos || !distant(pos.x,pos.z)) return false;
      const scale = w._npcCharacterRigRoot?.scale;
      const bound = Math.max(5.5, (2.5 + (Number(w.avatarHeight) || 1) * 1.5)
        * Math.max(1, Number(scale?.x) || 1, Number(scale?.y) || 1, Number(scale?.z) || 1) + 1);
      return outside(pos.x,pos.y+Math.min(1.5,bound*.3),pos.z,bound) ? skipped() : false;
    };
  }

  // The simulation-phase view is refreshed once per game frame, and again
  // just before rendering after camera motion. Never use visibility as a gameplay gate.
  let visualHostileGate = null, visualNpcGate = null; // Shared by cosmetic emitters and the world render scope.
  function prepareVisualExperiment(camera, player, area, tile, surfaceAt, protectedView = false) {
    visualHostileGate = visualNpcGate = null;
    if (!flags.renderOnlyOffscreenActors || protectedView) {
      visibilityStats.lastVisualActorsHidden = 0;
      return;
    }
    visualHostileGate = beginVisibilityExperiment('hostile', camera, player, area, tile, surfaceAt, true);
    visualNpcGate = beginVisibilityExperiment('npc', camera, player, area, tile, surfaceAt, true);
  }

  function isUnobservedVisualActor(actor, kind = 'hostile') {
    if (!flags.renderOnlyOffscreenActors) return false;
    return !!(kind === 'npc' ? visualNpcGate?.(actor) : visualHostileGate?.(actor));
  }
  function skipUnobservedVfx(actor) {
    if (!isUnobservedVisualActor(actor)) return false;
    visibilityStats.visualVfxSkips++;
    return true;
  }

  // Only scene-owned visual nodes are touched. Scope restoration precedes
  // gameplay, including failure paths; physical transforms stay authoritative.
  function suspendVisualExperiment(scene, hostiles, walkers, corpses = null) {
    if (!flags.renderOnlyOffscreenActors || (!visualHostileGate && !visualNpcGate) || !scene) return null;
    const changed = []; // Exact set of roots whose visibility this scope owns.
    function hide(root) {
      if (!root || root.parent !== scene || root.visible !== true) return false;
      changed.push(root);
      root.visible = false;
      return true;
    }
    function restore() {
      for (let i = changed.length - 1; i >= 0; i--) changed[i].visible = true;
      changed.length = 0;
    }
    let actorsHidden = 0; // Counts actors with at least one suppressed visual node.
    function hideCreature(c) {
      if (!visualHostileGate?.(c)) return;
      const body = hide(c.avatarRef?.group);
      const shadow = hide(c.groundShadow);
      const rings = hide(c._ringHud);
      const melee = hide(c._banditToolHolder); // Detached scene-owned weapons are not children of the body.
      const ranged = hide(c._banditRangedToolHolder);
      const flask = hide(c._banditFlaskToolHolder);
      const legacyTrail = hide(c._banditTrailMesh);
      const attack = c._animalAttack; // Named attacks own their detached emitter meshes.
      attack?.def?.visitParticleRoots?.(attack.state, hide);
      if (body || shadow || rings || melee || ranged || flask || legacyTrail) actorsHidden++;
    }
    try {
      for (const c of hostiles || []) hideCreature(c);
      for (const c of corpses || []) hideCreature(c);
      for (const w of walkers || []) {
        if (!visualNpcGate?.(w)) continue;
        const before = changed.length; // Earlier NPC culling may already have hidden the body.
        hide(w.root);
        hide(w.groundShadow);
        window.NpcHeldEquipment?.visitOwnedRenderRoots?.(w, hide);
        if (changed.length !== before) actorsHidden++;
      }
      // Existing detached particles/ribbons can outlive their spawning frame.
      // The owning modules enumerate only their live effect registries.
      window.Combat?.visitUnobservedMeleeTrailRoots?.(visualHostileGate, hide);
      window.CreatureDeath?.visitUnobservedSprayRoots?.(visualHostileGate, hide);
      window.HobunjiDodgeFeedback?.visitUnobservedAfterimageRoots?.(visualHostileGate, hide);
      window.Combat?.heavyTelegraphVisuals?.visitUnobservedRoots?.(visualHostileGate, hide);
      window.Combat?.counterShieldAuthoredVisuals?.visitUnobservedTrailRoots?.(visualHostileGate, hide);
      visibilityStats.visualFrames++;
      visibilityStats.lastVisualActorsHidden = actorsHidden;
      visibilityStats.visualActorsHidden += actorsHidden;
      visibilityStats.visualRootsHidden += changed.length;
      return changed.length ? restore : null;
    } catch (error) {
      restore();
      throw error;
    }
  }

  window.DevTestingSwitchbox = Object.freeze({
    flags, // Read directly (e.g. window.DevTestingSwitchbox.flags.noNpcBehavior) by the couple of per-frame checks in game.js that can't be patched from outside.
    SWITCHES,
    applyFlags,
    beginVisibilityExperiment,
    prepareVisualExperiment,
    isUnobservedVisualActor,
    skipUnobservedVfx,
    suspendVisualExperiment,
    visibilitySnapshot: () => ({ ...visibilityStats, radiusTiles: flags.freezeRadiusTiles,
      coopBlocked: (window.ActorRegistry?.playerCount?.() || 0) > 1 }),
  });

  // ── 🔇 Audio ─────────────────────────────────────────────────────────
  // Rather than gate every play*() call across the several separate sound
  // modules (AudioSystem, HobunjiAmbientBgs, AnimalVocalizations, ambient
  // dialogue, music-system...), patch the two browser primitives every one
  // of them ultimately plays through: HTMLMediaElement.play() covers every
  // pooled/one-shot <audio> element (footsteps, object/combat SFX, voices,
  // music), and BaseAudioContext.createGain() covers the Web Audio synth
  // fallbacks (oscillator-based footsteps/attacks) — every gain node this
  // codebase creates sits between its signal and ctx.destination, so forcing
  // each one's value to (and pinned at) 0 silences that whole chain.
  //
  // play() rejects (rather than silently resolving) with the same
  // NotAllowedError name a real browser autoplay block uses — every play()
  // call site in this codebase already has a .catch() for exactly that
  // case (it's a normal, expected outcome here, not an error), so this
  // reuses that existing handling instead of adding a new one. It also
  // keeps the in-game debug log honest: with a silent Promise.resolve()
  // every caller logs something like "unlock replay started" even though
  // nothing audible happened, which reads as this switch having failed —
  // rejecting routes those same call sites into their existing "blocked"
  // log line instead.
  if (flags.noAudio) {
    try {
      if (window.HTMLMediaElement) {
        window.HTMLMediaElement.prototype.play = function () {
          return Promise.reject(new DOMException('Playback blocked: Testing Switchbox Audio is off.', 'NotAllowedError'));
        };
      }
      const gainProto = window.BaseAudioContext?.prototype || window.AudioContext?.prototype;
      if (gainProto && typeof gainProto.createGain === 'function') {
        const nativeCreateGain = gainProto.createGain;
        gainProto.createGain = function (...args) {
          const node = nativeCreateGain.apply(this, args);
          // Automation methods (setValueAtTime/linearRampToValueAtTime/...)
          // schedule the audio-thread parameter timeline directly and don't
          // go through the .value accessor below, so each one needs its own
          // override too — pinning .value alone would miss any gain fade
          // driven by these instead of a plain assignment.
          const nativeSetValueAtTime = node.gain.setValueAtTime?.bind(node.gain);
          if (nativeSetValueAtTime) node.gain.setValueAtTime = (_v, t) => nativeSetValueAtTime(0, t);
          const nativeLinearRamp = node.gain.linearRampToValueAtTime?.bind(node.gain);
          if (nativeLinearRamp) node.gain.linearRampToValueAtTime = (_v, t) => nativeLinearRamp(0, t);
          const nativeExpRamp = node.gain.exponentialRampToValueAtTime?.bind(node.gain);
          if (nativeExpRamp) node.gain.exponentialRampToValueAtTime = (_v, t) => nativeExpRamp(0.0001, t);
          // Plain `gainNode.gain.value = x` assignment (seen in this
          // codebase's own oscillator-based footstep/combat synth fallback)
          // is a direct property set, not a method call — locking it via
          // its own accessor is the only way to keep it pinned at 0.
          try {
            Object.defineProperty(node.gain, 'value', { get: () => 0, set: () => {}, configurable: true });
          } catch (_) { node.gain.value = 0; }
          return node;
        };
      }
    } catch (err) {
      console.warn('[Testing Switchbox] audio mute patch failed', err);
    }
  }

  // ── 💧 Water Simulation ─────────────────────────────────────────────
  // recomputeWater is the periodic flood-fill/drainage pass (see game.js's
  // gameLoop, ticked every 1/8 game-hour) — every caller fires it and
  // ignores the return value, so a plain no-op is a safe stand-in. The
  // lighter per-frame mesh sync (updateTownWaterMeshes/updateZoneWaterMeshes)
  // is left alone so existing water tiles keep rendering normally.
  if (flags.noWaterSim && window.WaterSystem && typeof window.WaterSystem.recomputeWater === 'function') {
    window.WaterSystem.recomputeWater = function () {};
  }

  // ── 🧊 Low-Poly Foliage ──────────────────────────────────────────────
  // FoliageGenerator's public API is a set of buildXMesh(col, row, ...)
  // factories that each return a fresh THREE.Group at local-origin, which
  // the caller then positions/scales — swapping the return value for a
  // simple box costs nothing at every call site. Real trees can carry
  // gameplay metadata (userData.canopyLocal for camera-occlusion, a named
  // climbBranch mesh for ClimbSystem) but every reader of those already
  // treats them as optional, so a plain placeholder with none of it is safe.
  if (flags.lowPolyFoliage && window.FoliageGenerator) {
    const material = new THREE.MeshLambertMaterial({ color: 0x6fae52 });
    // Rough per-preset footprint so e.g. a boulder placeholder doesn't read as
    // a sapling — exact size doesn't matter, this is a spatial stand-in.
    const SIZE_BY_METHOD = {
      buildBoulderMesh: [0.8, 0.6, 0.8],
      buildStumpMesh: [0.5, 0.35, 0.5],
      buildWeedsMesh: [0.35, 0.3, 0.35],
      buildShrubMesh: [0.5, 0.5, 0.5],
      buildWildernessBushMesh: [0.5, 0.5, 0.5],
      buildNeedlegrainMesh: [0.3, 0.6, 0.3],
      buildHeftrootMesh: [0.3, 0.5, 0.3],
    };
    const DEFAULT_SIZE = [0.55, 1.6, 0.55]; // Trees (crowned pine / shadewood / jungle tree) and anything unlisted.

    function placeholderGroup(size) {
      const [w, h, d] = size;
      const group = new THREE.Group();
      const box = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      box.position.y = h / 2; // Base-anchored at local origin, matching the real meshes it replaces.
      box.castShadow = true;
      group.add(box);
      return group;
    }

    for (const methodName of Object.keys(window.FoliageGenerator)) {
      if (!/^build.*Mesh$/.test(methodName) || typeof window.FoliageGenerator[methodName] !== 'function') continue;
      const size = SIZE_BY_METHOD[methodName] || DEFAULT_SIZE;
      window.FoliageGenerator[methodName] = () => placeholderGroup(size);
    }
  }

  // ── 🌌 Sky Sphere ─────────────────────────────────────────────────────
  // Hide the sky only during drawing so lighting still reads the sky owner's state.
  if (flags.noSkySphere && window.RenderHooks) {
    window.RenderHooks.register({
      id: 'dev-switchbox-hide-sky',
      owner: 'dev-testing-switchbox.js',
      scope: 'frame',
      appliesTo: ctx => !ctx.frame || ctx.worldScene,
      before({ scene }) {
        const sky = window.HobunjiSkyDome?.getSceneRoot?.(scene); // The sky owner already tracks its attached scene.
        if (!sky?.visible) return null;
        sky.visible = false;
        return sky;
      },
      after(_ctx, sky) {
        if (sky) sky.visible = true;
      },
    });
  }

  // ── 🧱 Brick Wall Generation ──────────────────────────────────────────
  // Every wall-brick instance in the game (house bodies/gables, road curbs,
  // barns...) goes through a `new WallBuilder(...)` instance calling its own
  // .build(panels, opts) — every instance shares WallBuilder.prototype, so
  // patching it once here covers all of them. The underlying building/road
  // base geometry is built separately (HousePieceGen's own face meshes,
  // the road's own path mesh) and is unaffected — this only removes the
  // decorative instanced brick layer added on top.
  if (flags.noBrickWalls && window.WallBuilder?.prototype && typeof window.WallBuilder.prototype.build === 'function') {
    window.WallBuilder.prototype.build = function () {
      const group = new THREE.Group();
      group.name = 'WallBuilder_Instances_disabled';
      return group;
    };
  }

  // ── 🏚️ Eave/Shingle GLBs ──────────────────────────────────────────────
  // HousePieceGen's roof shingles already have a graceful fallback: each
  // shingle tries _makeShingle() (needs the authored GLB template) first and
  // falls back to _makeTube() (a plain procedural tube) whenever that
  // template isn't loaded (see HousePieceGen.js's _addShingles). Simply
  // never letting the GLB template load — instead of trying to intercept
  // every shingle placement — routes every roof through that existing
  // cheaper fallback for free.
  if (flags.noShingleGlbs && window.HousePieceGen && typeof window.HousePieceGen.loadShingleGlb === 'function') {
    window.HousePieceGen.loadShingleGlb = function () { return Promise.resolve(null); };
  }

  // ── 🟢 Verdigris ──────────────────────────────────────────────────────
  // ToolMetalRecolor.getRecoloredCanvas takes an oxidationAmount alongside
  // the base metal-tint color; recolorAndOxidize already early-returns
  // before building any oxidation mask/outline when oxidationAmount is 0
  // and there's no authored removal pattern, so forcing both here disables
  // just the verdigris aging effect (and its per-pixel mask/outline cost)
  // while leaving ordinary tool metal tinting intact.
  if (flags.noVerdigris && window.ToolMetalRecolor && typeof window.ToolMetalRecolor.getRecoloredCanvas === 'function') {
    const nativeGetRecoloredCanvas = window.ToolMetalRecolor.getRecoloredCanvas;
    window.ToolMetalRecolor.getRecoloredCanvas = function (spritePath, opts = {}) {
      return nativeGetRecoloredCanvas.call(this, spritePath, { ...opts, oxidationAmount: 0, authoredPattern: null, authoredPatterns: [] }); // Disables both legacy slot 1 and the optional dual-pattern stack.
    };
  }

  // ── 🌱 Grass / 🍃 Wind / ✏️ Shell Outlines ────────────────────────────
  // These three already have live, no-reload player-facing Settings
  // checkboxes (settingGrass/settingBillWind/settingOutlines) wired entirely
  // inside game.js's own closure — there's no exported setter to call
  // directly. Forcing the checkbox unchecked and dispatching a real 'change'
  // event routes through game.js's own existing listener exactly as if the
  // player had clicked it, reusing its already-correct per-area/per-mesh
  // application logic instead of reimplementing it. This has to wait for
  // game.js to actually attach those listeners first — DOMContentLoaded
  // fires only after every synchronous <script> in the document (game.js
  // included, since it carries neither defer nor async) has finished
  // running, so by then the listeners are guaranteed to already exist.
  function forceSettingCheckboxOff(id) {
    const el = document.getElementById(id);
    if (!el || !el.checked) return;
    el.checked = false;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function applyDeferredLiveSettings() {
    if (flags.noGrass) forceSettingCheckboxOff('settingGrass');
    if (flags.noWind) forceSettingCheckboxOff('settingBillWind');
    if (flags.noShellOutlines) forceSettingCheckboxOff('settingOutlines');
  }

  if (flags.noGrass || flags.noWind || flags.noShellOutlines) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyDeferredLiveSettings, { once: true });
    else applyDeferredLiveSettings();
  }

  // ── Shared checkbox-panel builder ─────────────────────────────────────
  // Used by both render locations below. Every checkbox starts matched to
  // the currently-active flags and can be freely flipped with no effect;
  // Confirm reads the whole set at once and hands it to applyFlags, which
  // reloads only if something in the batch actually changed.
  function buildSwitchboxPanel() {
    const root = document.createElement('div');
    root.style.cssText = 'display:flex;flex-direction:column;gap:6px;';

    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:10px;opacity:.75;margin-bottom:2px;';
    hint.textContent = 'Check a box to turn that system OFF, then hit Confirm to reload with your changes.';
    root.appendChild(hint);

    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:3px;';
    root.appendChild(list);

    const pending = { ...flags };
    const radiusRow = document.createElement('label');
    radiusRow.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:12px;flex-wrap:wrap;';
    radiusRow.textContent = 'Visibility experiment radius (tiles from player)';
    const radiusInput = document.createElement('input');
    radiusInput.type = 'number';
    radiusInput.min = '0'; radiusInput.max = '256'; radiusInput.step = '1';
    radiusInput.value = String(pending.freezeRadiusTiles);
    radiusInput.style.cssText = 'width:72px;max-width:100%;';
    radiusInput.dataset.devSwitchRadius = '1';
    radiusRow.appendChild(radiusInput);
    list.appendChild(radiusRow);
    const warning = document.createElement('div');
    warning.style.cssText = 'font-size:11px;opacity:.8;';
    warning.textContent = 'Visibility experiments: single-player dev mode only. Use a test save; frozen actors can miss events or resume an interrupted attack. Zero tiles is the most aggressive camera-only boundary.';
    list.appendChild(warning);
    const report = document.createElement('button');
    report.type = 'button';
    report.textContent = 'Refresh visibility experiment counters';
    const reportText = document.createElement('div');
    reportText.style.cssText = 'font-size:11px;overflow-wrap:anywhere;';
    report.addEventListener('click', () => {
      const d = window.DevTestingSwitchbox.visibilitySnapshot();
      reportText.textContent = 'Radius: ' + d.radiusTiles + ' tiles | Hostiles skipped: ' + d.lastHostileSkipped + ' last batch / ' + d.hostileSkipped + ' total | Villagers: ' + d.lastNpcSkipped + ' last batch / ' + d.npcSkipped + ' total (other area: ' + d.offAreaNpcSkipped + ')'
        + ' | Render-only actors hidden: ' + d.lastVisualActorsHidden + ' last frame / ' + d.visualActorsHidden + ' total (' + d.visualRootsHidden + ' roots) | Cosmetic VFX skips: ' + d.visualVfxSkips
        + (d.coopBlocked ? ' | Disabled in co-op' : '');
    });
    list.appendChild(report); list.appendChild(reportText);
    radiusInput.addEventListener('input', () => {
      pending.freezeRadiusTiles = normalizeFreezeRadius(radiusInput.value);
      refreshConfirmState();
    });
    radiusInput.addEventListener('change', () => {
      radiusInput.value = String(pending.freezeRadiusTiles);
    });
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.style.cssText = 'margin-top:6px;align-self:flex-start;padding:6px 14px;border-radius:8px;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.08);color:inherit;font:inherit;font-size:11px;cursor:pointer;';

    function refreshConfirmState() {
      const changed = pending.freezeRadiusTiles !== flags.freezeRadiusTiles
        || Object.keys(SWITCHES).some(name => !!pending[name] !== !!flags[name]);
      confirmBtn.disabled = !changed;
      confirmBtn.style.opacity = changed ? '1' : '.45';
      confirmBtn.style.cursor = changed ? 'pointer' : 'default';
      confirmBtn.textContent = changed ? '✔ Confirm (reloads)' : '✔ Confirm';
    }

    for (const name of Object.keys(SWITCHES)) {
      const row = document.createElement('label');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer;';
      row.title = SWITCHES[name].hint;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!pending[name];
      cb.dataset.devSwitch = name;
      cb.addEventListener('change', () => { pending[name] = cb.checked; refreshConfirmState(); });

      const span = document.createElement('span');
      span.textContent = SWITCHES[name].label;

      row.appendChild(cb);
      row.appendChild(span);
      list.appendChild(row);
    }

    confirmBtn.addEventListener('click', () => applyFlags(pending));
    refreshConfirmState();
    root.appendChild(confirmBtn);
    return root;
  }

  // ── Dev Tools panel wiring ───────────────────────────────────────────
  // The panel markup (#devSwitchboxGrid) lives in index.html next to the
  // rest of #devSpawnPanel's dev-only controls.
  function installSwitchboxUI() {
    const mount = document.getElementById('devSwitchboxGrid');
    if (!mount || mount.dataset.switchboxBound) return;
    mount.dataset.switchboxBound = '1';
    mount.appendChild(buildSwitchboxPanel());
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installSwitchboxUI, { once: true });
  else installSwitchboxUI();

  // ── Save/character-select entry point ───────────────────────────────
  // The actual "character select" screen (onboarding-core.js's #ob-overlay
  // .ob-card — "Choose Your Farmer"/"Choose Your World", or the empty-save
  // gate save-startup-gate.js shows a new browser first) renders well
  // before this script runs and gets fully torn down and rebuilt (a fresh
  // .ob-card element) on every character/world click. Mirrors save-startup-
  // gate.js's own approach for the same reason: a MutationObserver on
  // document.body, coalesced onto one rAF-scheduled refresh, so the section
  // keeps reappearing after every rebuild without doing real DOM work on
  // ticks where nothing actually changed.
  const SAVE_SELECT_SECTION_ID = 'devSwitchboxSaveSelectSection';

  function devModeEnabled() {
    try { return window.localStorage?.getItem('hobunjiDevMode') === '1'; } catch { return false; }
  }

  function buildSaveSelectSection() {
    const section = document.createElement('div');
    section.id = SAVE_SELECT_SECTION_ID;
    section.className = 'sl-section';
    const title = document.createElement('div');
    title.className = 'sl-section-label';
    title.textContent = '🧪 Testing Switchbox — dev-only';
    section.appendChild(title);
    section.appendChild(buildSwitchboxPanel());
    return section;
  }

  function findVisibleSaveSelectCard() {
    // #ob-overlay can hold more than one .ob-card at once — save-startup-
    // gate.js hides the real "Create Your Farmer" card (display:none) behind
    // its own empty-save gate card until the player restores or explicitly
    // chooses to create a farmer — so this has to pick whichever one is
    // actually shown, not just the first match in DOM order.
    for (const card of document.querySelectorAll('#ob-overlay .ob-card')) {
      const style = getComputedStyle(card);
      if (style.display !== 'none' && style.visibility !== 'hidden') return card;
    }
    return null;
  }

  function refreshSaveSelectEntryPoint() {
    const card = findVisibleSaveSelectCard();
    const existing = document.getElementById(SAVE_SELECT_SECTION_ID);
    if (!card || !devModeEnabled()) {
      existing?.remove();
      return;
    }
    if (existing && existing.parentElement === card) return; // Still attached to the current (not yet re-rendered) card.
    existing?.remove(); // Left over from a card onboarding-core.js already replaced.
    card.appendChild(buildSaveSelectSection());
  }

  let saveSelectRefreshScheduled = false;
  function scheduleSaveSelectRefresh() {
    if (saveSelectRefreshScheduled) return;
    saveSelectRefreshScheduled = true;
    requestAnimationFrame(() => { saveSelectRefreshScheduled = false; refreshSaveSelectEntryPoint(); });
  }

  function installSaveSelectEntryPoint() {
    refreshSaveSelectEntryPoint();
    new MutationObserver(scheduleSaveSelectRefresh).observe(document.body, { childList: true, subtree: true });
  }

  if (document.body) installSaveSelectEntryPoint();
  else document.addEventListener('DOMContentLoaded', installSaveSelectEntryPoint, { once: true });
})();
