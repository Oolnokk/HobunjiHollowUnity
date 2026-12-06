(() => {
  'use strict';

  const OWNER_NPC_ID = 'jubmir'; // Used to bind the authored hound pair to Jubmir's live scheduled walker.
  const CREATURE_KIND = 'dabinggi-hound'; // Used for both runtime companions and the rescue-cutscene coat override.
  const HOUND_COUNT = 2; // Used to keep exactly two authored hounds around Jubmir whenever he is present.
  const POLL_MS = 100; // Used to follow scheduler/area transitions without touching the main render loop.
  const BASE_COLOR = '#4f3f36'; // Existing Black-Brown fur swatch; used as the pair's shared near-black base coat.
  const STRIPE_COLOR = '#ae8430'; // Existing Golden fur swatch; used for the pair's shared goldish stripe layer.
  const status = { // Mobile-readable diagnostics exposed through debugSnapshot().
    installed: false,
    ownerPresent: false,
    ownerArea: null,
    activeHounds: 0,
    geneticsOverrideInstalled: false,
    lastError: null,
    latestChange: 'Each materialized Slagothim trader carries a large canvas sack and has two independently owned Dabinggi-hounds; Jubmir retains his authored rescue coat.',
  };

  let timer = null; // Stores the lightweight scheduler poll started by install().
  const owners = new Map(); // Live trader ID -> one stable master, two hounds, and an NPC-only back burden.
  const pillowPart = {"id":"part_msc116t0_flbxn","kind":"box","name":"Basic Bed Box","transform":{"x":0,"y":0.25,"z":-0.6256,"rx":0,"ry":0,"rz":0,"sx":0.7176,"sy":0.08,"sz":0.2944},"color":"#ae7e50","segments":4,"taperAxis":"y","topScaleX":0.92,"topScaleZ":0.92,"bottomScaleX":1,"bottomScaleZ":1,"topSkewX":0,"topSkewZ":0,"innerScale":0.68,"basinDepth":0.18,"liquidContainerId":null,"liquidLevel":0.5,"wonkiness":0.015,"materialRole":"fabric","materialTexture":"canvas.png","materialRotationDeg":0,"materialCapTexture":null,"materialCapRotationDeg":0,"materialFillEnabled":false,"materialFillColor":null,"materialFillMode":"auto","surfaceOpacity":1,"substanceColor":"#8b6540","substanceFillOpacity":0,"timelineUseSubstanceColor":false,"textureDataUrl":null,"textureName":"","textureTransparent":true,"textureTileSize":1,"tint":1.25}; // Copy of the authored basic-bed pillow; only its trader adaptation changes.
  let posterior = null; // Shared scratch vector for the standard back-burden mounting solver.
  let originalMakeDefaultGenotype = null; // Preserves CreatureGenetics.makeDefaultGenotype before the rescue-only wrapper is installed.

  function makeJubmirHoundGenotype() {
    return {
      base: { color: BASE_COLOR, copies: 2, inheritance: 'dominant' },
      mitts: { color: BASE_COLOR, copies: 0, inheritance: 'dominant', enabled: false },
      spectacles: { color: BASE_COLOR, copies: 0, inheritance: 'dominant', enabled: false },
      stripes: { color: STRIPE_COLOR, copies: 2, inheritance: 'dominant', enabled: true },
      sizeClass: 'medium',
    };
  }

  function isOpeningRescueActive() {
    try {
      return window.OpeningStoryCutscene?.debugSnapshot?.().phase === 'rescue';
    } catch (_) {
      return false;
    }
  }

  function installGeneticsOverride() {
    const genetics = window.CreatureGenetics; // Shared genetics API patched only at its public default-genotype seam.
    if (!genetics?.makeDefaultGenotype) return false;
    if (genetics.makeDefaultGenotype.__jubmirHoundRescueCoat) {
      status.geneticsOverrideInstalled = true;
      return true;
    }
    originalMakeDefaultGenotype = genetics.makeDefaultGenotype.bind(genetics);
    const wrappedMakeDefaultGenotype = function jubmirHoundDefaultGenotype(kind, ...rest) { // Supplies authored rescue hounds while leaving every ordinary roll untouched.
      if (kind === CREATURE_KIND && isOpeningRescueActive()) return makeJubmirHoundGenotype();
      return originalMakeDefaultGenotype(kind, ...rest);
    };
    Object.defineProperty(wrappedMakeDefaultGenotype, '__jubmirHoundRescueCoat', { value: true });
    genetics.makeDefaultGenotype = wrappedMakeDefaultGenotype;
    status.geneticsOverrideInstalled = true;
    return true;
  }

  function liveWalkers() {
    const walkers = window._npcWalkers; // Scheduler-owned live NPC walkers; supports both current Map and legacy array shapes.
    if (walkers instanceof Map) return [...walkers.values()];
    return Array.isArray(walkers) ? walkers : [];
  }

  function walkerNpcId(walker) {
    return String(walker?.rec?.id || '').trim().toLowerCase();
  }

  function findJubmirWalker() {
    return liveWalkers().find(walker =>
      walkerNpcId(walker) === OWNER_NPC_ID
      && walker?.root?.position
      && walker.root.visible !== false
    ) || null;
  }

  function combatDeps() {
    return window.Combat?.deps || null;
  }

  function cutsceneOwnsCreatures(deps) {
    const value = deps?.cutscenePreviewActive; // Supports runtimes that expose the existing internal cutscene companion guard through Combat deps.
    return isOpeningRescueActive() || (typeof value === 'function' ? !!value() : !!value);
  }

  function isTrader(walker) {
    return walkerNpcId(walker) === OWNER_NPC_ID || walker?._slagothimTrader === true || walker?.rec?.slagothimTrader === true;
  }

  function updateMaster(walker, deps, entry = owners.get(walkerNpcId(walker))) {
    if (!entry) return null;
    const master = entry.master;
    const tile = Number(deps?.TILE) || 32; // NPC tile coordinates -> companion pixels.
    master.x = Number(walker.root.position.x) * tile;
    master.y = Number(walker.root.position.z) * tile;
    master.angle = Number(walker.rot) || Number(walker.root.rotation?.y) || 0;
    master.climbing = false;
    master.areaId = walker.area || null;
    return master;
  }

  function removeHound(entry, hound, deps) {
    const wasLive = deps?.companionObjects?.delete?.(hound); // Death/streaming may already have retired this actor.
    try {
      if (wasLive && !hound._deathTransitionStarted && !window.CreatureDeath?.getCorpseObjects?.()?.has(hound)) deps?.despawnCreature?.(hound);
    }
    catch (error) { status.lastError = error?.message || String(error); }
    entry.hounds.delete(hound);
  }

  function removeBag(entry) {
    const bag = entry.bag;
    if (!bag) return;
    bag.parent?.remove?.(bag);
    bag.traverse(node => {
      if (!node.isMesh) return;
      node.geometry?.dispose?.();
      node.material?.dispose?.(); // Furniture owns the shared canvas texture.
    });
    entry.bag = null;
    entry.mount = null;
  }

  function removeOwner(id, entry, deps) {
    for (const hound of entry.hounds) removeHound(entry, hound, deps);
    removeBag(entry);
    owners.delete(id);
  }

  function releaseWalker(walker, deps = combatDeps()) {
    const id = walkerNpcId(walker), entry = owners.get(id); // Match the generation, never an unrelated replacement walker.
    if (!entry || entry.walker !== walker) return false;
    removeOwner(id, entry, deps);
    status.activeHounds = [...owners.values()].reduce((sum, owner) => sum + owner.hounds.size, 0);
    return true;
  }

  function cleanup(deps = combatDeps()) {
    for (const [id, entry] of owners) removeOwner(id, entry, deps);
    status.activeHounds = 0;
  }

  function spawnHound(entry, slot, deps) {
    if (typeof deps?.makeCreatureEntity !== 'function' || !deps?.companionObjects?.add) return null;
    const master = entry.master;
    const tile = Number(deps.TILE) || 32; // Compact left/right initial formation.
    const side = slot === 0 ? -1 : 1;
    const genotype = entry.genotypes[slot] ||= master.npcId === OWNER_NPC_ID
      ? makeJubmirHoundGenotype()
      : (window.CreatureGenetics?.makeDefaultGenotype?.(CREATURE_KIND) || makeJubmirHoundGenotype());
    const hound = deps.makeCreatureEntity(CREATURE_KIND, master.x + side * tile * .72, master.y + tile * .48, {
      isCompanion: true, master, homeX: master.x, homeY: master.y, state: 'idle', genotype,
      name: entry.walker.rec?.name ? entry.walker.rec.name + '’s Dabinggi-hound' : 'Trader’s Dabinggi-hound',
    });
    if (!hound) return null;
    hound.isCompanion = true;
    hound.master = master;
    hound.genotype = genotype;
    hound.npcCompanionOwnerId = master.npcId;
    hound.npcCompanionSlot = slot;
    deps.companionObjects.add(hound);
    entry.hounds.add(hound);
    return hound;
  }

  function roundedPillow(THREE, furniture, dimensions, color, center, name) {
    // Preserve the authored pillow's canvas material. Puff its flat box into a
    // genuinely curved, stuffed silhouette; use the normal volumetric outline.
    const part = { ...pillowPart, name, color, kind: 'sphere', transform: {
      x: center[0], y: center[1], z: center[2], rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1,
    }};
    const mesh = furniture.buildPartMesh(part, 0x91673e);
    try {
    const positions = mesh.geometry.getAttribute('position'); // Sphere vertices -> rounded rectangular sack.
    const puff = v => Math.sign(v) * Math.pow(Math.min(1, Math.abs(v * 2)), .68);
    for (let i = 0; i < positions.count; i++) positions.setXYZ(i,
      puff(positions.getX(i)) * dimensions[0] * .5,
      puff(positions.getY(i)) * dimensions[1] * .5,
      puff(positions.getZ(i)) * dimensions[2] * .5);
    positions.needsUpdate = true;
    // Analytical superellipsoid normals remain smooth at the duplicated UV seam/poles.
    const normals = mesh.geometry.getAttribute('normal');
    const gradient = (v, radius) => Math.sign(v) * Math.pow(Math.abs(v / radius), 2 / .68 - 1) / radius;
    for (let i = 0; i < positions.count; i++) {
      const x = gradient(positions.getX(i), dimensions[0] * .5);
      const y = gradient(positions.getY(i), dimensions[1] * .5);
      const z = gradient(positions.getZ(i), dimensions[2] * .5);
      const length = Math.hypot(x, y, z) || 1;
      normals.setXYZ(i, x / length, y / length, z / length);
    }
    normals.needsUpdate = true;
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
    if (window.HobunjiOutlines?.markShellOutline) window.HobunjiOutlines.markShellOutline(mesh);
    else if (window.WorldRenderPipeline?.markShellOutline) window.WorldRenderPipeline.markShellOutline(mesh);
    else mesh.layers.enable(window.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1);
    mesh.raycast = () => {}; // Permanent NPC luggage is never a player interaction/target.
    return mesh;
    } catch (error) {
      mesh.geometry?.dispose?.();
      mesh.material?.dispose?.();
      throw error;
    }
  }

  function makeBag() {
    const THREE = window.THREE, furniture = window.ProceduralFurniture;
    if (!THREE?.Group || !furniture?.buildPartMesh) return null;
    const group = new THREE.Group();
    group.name = 'trader_bag_burden';
    group.userData.npcOnlyBurden = true; // Deliberately not registered in the player pickup/throw registry.
    try {
      group.add(roundedPillow(THREE, furniture, [.88, 1.05, .50], '#98704a', [0,0,0], 'Stuffed canvas trader sack'));
      group.add(roundedPillow(THREE, furniture, [.66,.22,.38], '#87603d', [0,.49,-.02], 'Folded canvas mouth'));
      group.add(roundedPillow(THREE, furniture, [.67,.075,.39], '#533b26', [0,.40,-.02], 'Dark sack binding'));
      return group;
    } catch (error) {
      group.traverse(node => { if (node.isMesh) { node.geometry?.dispose?.(); node.material?.dispose?.(); } });
      throw error;
    }
  }

  function syncBag(entry) {
    const walker = entry.walker, body = walker._npcCharacterRigRoot || walker.root;
    const api = window.Shattercasks, THREE = window.THREE;
    if (!body?.add || !api?.solveCarryMount || !api?.carrierPosteriorLocal || !THREE?.Vector3) return;
    if (!entry.bag) entry.bag = makeBag();
    if (!entry.bag) return;
    const ud = walker.avatarGroup?.userData || {};
    const height = Math.max(.3, Number(ud.portraitModelHeight) || .9);
    const liveY = Number.isFinite(walker.legs?.standingPosteriorY) ? walker.legs.standingPosteriorY : null;
    const old = entry.mount;
    if (entry.bag.parent === body && old?.body === body && old.height === height && old.liveY === liveY &&
        old.species === ud.speciesId && old.gender === ud.gender && old.handY === ud.handAttachY) return;
    posterior ||= new THREE.Vector3();
    api.carrierPosteriorLocal(posterior, { speciesId: ud.speciesId, gender: ud.gender,
      modelHeight: height, handAttachY: ud.handAttachY, liveY });
    if (entry.bag.parent !== body) body.add(entry.bag);
    // Same posterior solver as other back-stowed burdens. Size is inverse scale;
    // local portrait dimensions and the body rig account for all three species.
    api.solveCarryMount(entry.bag, { backCarry: { size: 1 / height,
      position: { x: 0, y: -.08, z: .25 }, rotation: { x: 0, y: 0, z: 0 },
      posteriorOffset: { x: 0, y: height * .33, z: -height * .10 } } }, true, posterior);
    entry.mount = { body, height, liveY, species: ud.speciesId, gender: ud.gender, handY: ud.handAttachY };
  }

  function sync() {
    try {
      installGeneticsOverride();
      const deps = combatDeps();
      const jubmir = findJubmirWalker();
      status.ownerPresent = !!jubmir;
      status.ownerArea = jubmir?.area || null;
      const area = deps?.getCurrentArea?.() ?? null;
      const wanted = new Map(); // Only materialized traders in the active scene.
      const suppressHounds = !deps || cutsceneOwnsCreatures(deps) || window.HarlyaoNightMarch?.suppressesExterior?.(area) === true;
      for (const walker of liveWalkers()) {
        if (!isTrader(walker) || walker._npcVisitorDisposed || !walker?.root?.position || walker.root.visible === false ||
            (area != null && walker.area !== area) ||
            (walkerNpcId(walker) !== OWNER_NPC_ID && window.HarlyaoNightMarch?.suppressesExterior?.(walker.area))) continue;
        wanted.set(walkerNpcId(walker), walker);
      }
      for (const [id, entry] of owners) {
        if (!wanted.has(id) || wanted.get(id) !== entry.walker || entry.master.areaId !== wanted.get(id).area) removeOwner(id, entry, deps);
      }
      for (const [id, walker] of wanted) {
        let entry = owners.get(id);
        if (!entry) {
          entry = { walker, master: { npcId: id, x: 0, y: 0, angle: 0, climbing: false, areaId: walker.area },
            hounds: new Set(), genotypes: [], bag: null, mount: null };
          owners.set(id, entry);
        }
        updateMaster(walker, deps, entry);
        try { syncBag(entry); } // Presentation failure must not prevent companion cleanup or spawning.
        catch (error) { status.lastError = 'bag: ' + (error?.message || String(error)); removeBag(entry); }
        for (const hound of entry.hounds) {
          if (suppressHounds || hound.health <= 0 || hound.master !== entry.master ||
              (hound.areaId && hound.areaId !== walker.area) || !deps.companionObjects?.has?.(hound)) removeHound(entry, hound, deps);
        }
        if (suppressHounds) continue;
        let occupied = 0; // Two-bit mask avoids temporary arrays each polling cycle.
        for (const hound of entry.hounds) occupied |= 1 << hound.npcCompanionSlot;
        for (let slot = 0; slot < HOUND_COUNT; slot++) {
          if (!(occupied & (1 << slot))) spawnHound(entry, slot, deps);
        }
      }
      status.activeHounds = [...owners.values()].reduce((sum, entry) => sum + entry.hounds.size, 0);
      return !suppressHounds && wanted.size > 0 && status.activeHounds === wanted.size * HOUND_COUNT;
    } catch (error) {
      status.lastError = error?.message || String(error);
      window.__farmLog?.('[trader-entourage] ' + status.lastError, 'error');
      return false;
    }
  }

  function install() {
    if (status.installed) return true;
    status.installed = true;
    installGeneticsOverride();
    sync();
    timer = setInterval(sync, POLL_MS);
    return true;
  }

  function debugSnapshot() {
    return {
      ...status,
      coat: { base: BASE_COLOR, stripes: STRIPE_COLOR, pattern: 'stripes' },
      traders: [...owners].map(([id, entry]) => ({ id, hounds: entry.hounds.size, bag: !!entry.bag, area: entry.master.areaId })),
      trackedHounds: [...owners.values()].flatMap(entry => [...entry.hounds]).map(hound => ({
        owner: hound.npcCompanionOwnerId,
        slot: hound.npcCompanionSlot,
        health: hound.health,
        areaId: hound.areaId,
        state: hound.state,
        x: hound.x,
        y: hound.y,
      })),
      master: owners.has(OWNER_NPC_ID) ? { ...owners.get(OWNER_NPC_ID).master } : null,
    };
  }

  window.JubmirDabinggiHounds = Object.freeze({
    install,
    sync,
    cleanup,
    releaseWalker,
    makeJubmirHoundGenotype,
    debugSnapshot,
    __test: Object.freeze({ findJubmirWalker, updateMaster, installGeneticsOverride }),
  });
})();
