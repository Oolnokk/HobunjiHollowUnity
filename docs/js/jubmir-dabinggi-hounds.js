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
    latestChange: 'Imported trader sack follows the actual portrait centroid and height; NPC-only luggage survives portrait replacement.',
  };

  let timer = null; // Stores the lightweight scheduler poll started by install().
  const owners = new Map(); // Live trader ID -> one stable master, two hounds, and an NPC-only back burden.
  const BAG_KEY = 'traderSack'; // Canonical authored furniture shared with the editor.
  let bagLoadRequested = false; // The entourage requests the asset once, not on every 100 ms poll.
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

  function makeBag() {
    const THREE = window.THREE, furniture = window.ProceduralFurniture, authored = window.AuthoredFurniture;
    if (!THREE?.Group || !furniture?.buildPartMesh || !authored?.peek) return null;
    const data = authored.peek(BAG_KEY); // Existing furniture cache; geometry is built only once per live trader.
    if (!data?.parts?.length || !data.carryable?.backCarry) {
      if (!bagLoadRequested && authored.load) {
        bagLoadRequested = true;
        authored.load(BAG_KEY).then(result => {
          if (!result?.parts?.length || !result.carryable?.backCarry) {
            status.lastError = 'Missing authored trader sack: ' + BAG_KEY;
            window.__farmLog?.('[trader-entourage] ' + status.lastError, 'error');
          }
        });
      }
      return null;
    }
    const group = new THREE.Group();
    group.name = 'trader_bag_burden';
    group.userData.npcOnlyBurden = true; // Never register as a player pickup or throw object.
    group.userData.authoredFurnitureKey = BAG_KEY;
    group.userData.authoredCarryable = data.carryable; // Cached immutable Shattercask-format mount, not a registered burden.
    try {
      for (const part of data.parts) {
        const mesh = furniture.buildPartMesh(part, 0x91673e);
        // The generic textured furniture path resets color to white. Restore the authored canvas tint for trader luggage only.
        mesh.material?.color?.set?.(part.color || '#91673e');
        group.add(mesh); // Own geometry immediately, including if outline configuration throws.
        if (window.HobunjiOutlines?.markShellOutline) window.HobunjiOutlines.markShellOutline(mesh);
        else if (window.WorldRenderPipeline?.markShellOutline) window.WorldRenderPipeline.markShellOutline(mesh);
        else mesh.layers.enable(window.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1);
        mesh.raycast = () => {}; // Permanent NPC luggage is never a player interaction/target.
      }
      return group;
    } catch (error) {
      group.traverse(node => { if (node.isMesh) { node.geometry?.dispose?.(); node.material?.dispose?.(); } });
      throw error;
    }
  }

  function syncBag(entry) {
    const walker = entry.walker, body = walker._npcCharacterRigRoot || walker.root;
    const api = window.Shattercasks, THREE = window.THREE;
    if (!body?.add || !api?.solveCarryMount || !THREE?.Vector3) return;
    if (!entry.bag) entry.bag = makeBag();
    if (!entry.bag) return;
    const carryable = entry.bag.userData.authoredCarryable, back = carryable.backCarry;
    const portraitRelative = back.coordinateSpace === 'portrait-relative'; // Opt-in; older authored luggage keeps its posterior mount.
    const portrait = walker.avatarGroup;
    const parent = portraitRelative ? portrait : body;
    if (!parent?.add || (portraitRelative && (!portrait.parent || portrait.userData?.portraitDisposed))) {
      entry.bag.parent?.remove(entry.bag);
      entry.mount = null;
      return;
    }
    const ud = portrait?.userData || {};
    const modelHeight = Number(ud.portraitModelHeight); // Authored model dimensions already include the portrait size multiplier.
    const height = Number.isFinite(modelHeight) && modelHeight > 0 ? Math.max(.3, modelHeight) : .9;
    const cx = portraitRelative ? Number(ud.visualCentroidLocalX) || 0 : 0; // Actual painted plane center, not avatar root zero.
    const cy = portraitRelative ? Number(ud.visualCentroidLocalY) || 0 : 0;
    const cz = portraitRelative ? Number(ud.visualCentroidLocalZ) || 0 : 0;
    const liveY = portraitRelative ? null : Number.isFinite(walker.legs?.standingPosteriorY) ? walker.legs.standingPosteriorY : null;
    const old = entry.mount;
    if (entry.bag.parent === parent && old?.parent === parent && old.height === height && old.liveY === liveY &&
        old.species === ud.speciesId && old.gender === ud.gender && old.handY === ud.handAttachY &&
        old.cx === cx && old.cy === cy && old.cz === cz) return;
    posterior ||= new THREE.Vector3();
    if (portraitRelative) posterior.set(cx, cy, cz); // Root-local visible plane center includes the authored portrait placement offset.
    else {
      if (!api.carrierPosteriorLocal) return;
      api.carrierPosteriorLocal(posterior, { speciesId: ud.speciesId, gender: ud.gender,
        modelHeight: height, handAttachY: ud.handAttachY, liveY });
    }
    if (entry.bag.parent !== parent) parent.add(entry.bag);
    const reference = Number(carryable.referenceCarrierHeight);
    const ratio = reference > 0 ? height / reference : 1;
    const scaledOffset = value => ({ x: (Number(value?.x)||0)*ratio, y: (Number(value?.y)||0)*ratio, z: (Number(value?.z)||0)*ratio });
    // The shared solver adds both offsets; in portrait space only the portrait-local offset applies.
    api.solveCarryMount(entry.bag, { ...carryable, backCarry: { ...back,
      size: (Number(back.size)||1)/ratio, posteriorOffset: portraitRelative ? {} : scaledOffset(back.posteriorOffset),
      portraitAnchor: scaledOffset(back.portraitAnchor) } }, true, posterior);
    entry.mount = { parent, height, liveY, cx, cy, cz, species: ud.speciesId, gender: ud.gender, handY: ud.handAttachY };
  }

  function sync() {
    try {
      installGeneticsOverride();
      const deps = combatDeps();
      const walkers = liveWalkers(); // One scheduler scan, reused for the owner diagnostic and wanted list.
      const jubmir = walkers.find(walker => walkerNpcId(walker) === OWNER_NPC_ID && walker?.root?.position && walker.root.visible !== false) || null;
      status.ownerPresent = !!jubmir;
      status.ownerArea = jubmir?.area || null;
      const area = deps?.getCurrentArea?.() ?? null;
      const wanted = new Map(); // Only materialized traders in the active scene.
      const suppressHounds = !deps || cutsceneOwnsCreatures(deps) || window.HarlyaoNightMarch?.suppressesExterior?.(area) === true;
      for (const walker of walkers) {
        if (!walkerNpcId(walker) || !isTrader(walker) || walker._npcVisitorDisposed || !walker?.root?.position || walker.root.visible === false ||
            (area == null || walker.area !== area) ||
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
            hounds: new Set(), genotypes: [], lostSlots: 0, bag: null, mount: null };
          owners.set(id, entry);
        }
        updateMaster(walker, deps, entry);
        try { syncBag(entry); } // Presentation failure must not prevent companion cleanup or spawning.
        catch (error) { status.lastError = 'bag: ' + (error?.message || String(error)); removeBag(entry); }
        for (const hound of entry.hounds) {
          // A killed escort stays dead for this materialization, rather than regenerating in combat every poll.
          if (hound.health <= 0 || hound._deathTransitionStarted) entry.lostSlots |= 1 << hound.npcCompanionSlot;
          if (suppressHounds || hound.health <= 0 || hound._deathTransitionStarted || hound.master !== entry.master ||
              (hound.areaId && hound.areaId !== walker.area) || !deps.companionObjects?.has?.(hound)) removeHound(entry, hound, deps);
        }
        if (suppressHounds) continue;
        let occupied = entry.lostSlots; // Reserve fallen slots until the owner leaves/re-enters the scene.
        for (const hound of entry.hounds) occupied |= 1 << hound.npcCompanionSlot;
        for (let slot = 0; slot < HOUND_COUNT; slot++) {
          if (!(occupied & (1 << slot))) spawnHound(entry, slot, deps);
        }
      }
      status.activeHounds = [...owners.values()].reduce((sum, entry) => sum + entry.hounds.size, 0);
      return !suppressHounds && wanted.size > 0 && [...owners.values()].every(entry => (entry.hounds.size + (entry.lostSlots & 1 ? 1 : 0) + (entry.lostSlots & 2 ? 1 : 0)) === HOUND_COUNT);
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
      traders: [...owners].map(([id, entry]) => ({ id, hounds: entry.hounds.size, lostSlots: entry.lostSlots, bag: !!entry.bag, bagMount: entry.mount ? { frame: entry.bag?.userData?.authoredCarryable?.backCarry?.coordinateSpace || 'posterior-relative', parent: entry.mount.parent?.name || entry.mount.parent?.type, height: entry.mount.height, centroid: [entry.mount.cx, entry.mount.cy, entry.mount.cz] } : null, area: entry.master.areaId })),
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
