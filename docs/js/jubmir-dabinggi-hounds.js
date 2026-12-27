(() => {
  'use strict';

  if (window.JubmirDabinggiHounds) return; // A repeated feature-loader handoff must never create another owner registry or timer.

  const OWNER_NPC_ID = 'jubmir'; // Used to bind the authored hound pair to Jubmir's live scheduled walker.
  const CREATURE_KIND = 'dabinggi-hound'; // Used for both runtime companions and the rescue-cutscene coat override.
  const TWO_HOUND_THRESHOLD = 0x40000000; // One quarter of the unsigned hash range; used for ordinary caravan escort counts.
  const POLL_MS = 100; // Used to follow scheduler/area transitions without touching the main render loop.
  const BASE_COLOR = '#29262a'; // Black fur swatch; the pair's shared base coat.
  const SECONDARY_COLOR = '#a47650'; // Fawn fur swatch; the pair's shared secondary coat, shown by the stripe layer.
  const status = { // Mobile-readable diagnostics exposed through debugSnapshot().
    installed: false,
    ownerPresent: false,
    ownerArea: null,
    activeHounds: 0,
    geneticsOverrideInstalled: false,
    lastError: null,
    duplicateBagsRemoved: 0, // Detached unexpected duplicate sack groups; visible in mobile diagnostics.
    latestChange: 'Longoran sacks mount at the lower back using the authored hip and width-led sack height; other species retain their portrait-center mount.',
  };

  let timer = null; // Stores the lightweight scheduler poll started by install().
  const owners = new Map(); // Live trader ID -> one stable master, one or two hounds, and one NPC-only back burden.
  const BAG_KEY = 'traderSack'; // Canonical authored furniture shared with the editor.
  let bagLoadRequested = false; // The entourage requests the asset once, not on every 100 ms poll.
  let posterior = null; // Shared scratch vector for the standard back-burden mounting solver.
  const spineOffset = { x: 0, y: 0, z: 0 }; // Shared scratch for one analytical back point per live portrait.
  const FRONT_XRAY_MARGIN = 0.04; // World units past the sack's own depth, so its nearest face still lands behind the front plane.
  let xrayCamera = null, xrayBox = null; // Shared scratch for the per-draw front-view depth push (one sack draws at a time).
  let originalMakeDefaultGenotype = null; // Preserves CreatureGenetics.makeDefaultGenotype before the rescue-only wrapper is installed.

  function makeJubmirHoundGenotype() {
    return {
      base: { color: BASE_COLOR, copies: 2, inheritance: 'dominant' },
      secondary: { color: SECONDARY_COLOR, copies: 2, inheritance: 'dominant' }, // Without this, CreatureGenetics reads mitts.color as body color B and repaints the stripes with it.
      mitts: { color: BASE_COLOR, copies: 0, inheritance: 'dominant', enabled: false },
      spectacles: { color: BASE_COLOR, copies: 0, inheritance: 'dominant', enabled: false },
      stripes: { color: SECONDARY_COLOR, copies: 2, inheritance: 'dominant', enabled: true },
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

  function escortCount(id) {
    if (id === OWNER_NPC_ID) return 2; // Jubmir's two authored rescue companions remain consistent with the opening story.
    let hash = 2166136261; // Stable trader ID hash: streaming or save reload cannot reroll the entourage.
    for (const char of id + ':hound-count') hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x7feb352d); // Mix the low member-index differences before choosing the weighted count.
    hash ^= hash >>> 15;
    return (hash >>> 0) < TWO_HOUND_THRESHOLD ? 2 : 1;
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
    entry.rigidScale = null;
    entry.bagBaseUpdate = null;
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
    if (!entry.genotypes[slot] && master.npcId !== OWNER_NPC_ID) {
      const genes = window.SlagothimTraders?.getHoundGenotypes?.(entry.walker);
      if (genes === null) return null; // A real caravan waits for its persistent genotype source.
      if (genes) {
        if (!genes[slot]) return null; // Never substitute random genes for a registered escort slot.
        entry.genotypes = genes;
      }
    }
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

  function makeBag(walker) {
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
    const black = window.SlagothimTraders?.carriesBlackPack?.(walker) === true; // The trader who fences stolen goods (js/town-theft.js).
    const group = new THREE.Group();
    group.name = 'trader_bag_burden';
    group.userData.npcOnlyBurden = true; // Never register as a player pickup or throw object.
    group.userData.authoredFurnitureKey = BAG_KEY;
    group.userData.authoredCarryable = data.carryable; // Cached immutable Shattercask-format mount, not a registered burden.
    try {
      for (const part of data.parts) {
        const mesh = furniture.buildPartMesh(part, 0x91673e);
        // The generic textured furniture path resets color to white. Restore the authored canvas tint for trader luggage only.
        mesh.material?.color?.set?.(black ? '#242026' : part.color || '#91673e');
        mesh.userData.npcOnlyBurden = true; // Real curved 3D geometry must not be classified as portrait PNG by a later retag.
        group.add(mesh); // Own geometry immediately, including if outline configuration throws.
        if (window.HobunjiOutlines?.markShellOutline) window.HobunjiOutlines.markShellOutline(mesh);
        else if (window.WorldRenderPipeline?.markShellOutline) window.WorldRenderPipeline.markShellOutline(mesh);
        else mesh.layers.enable(window.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1);
        mesh.raycast = () => {}; // Permanent NPC luggage is never a player interaction/target.
      }
      installFrontPlaneXray(group, THREE);
      return group;
    } catch (error) {
      group.traverse(node => { if (node.isMesh) { node.geometry?.dispose?.(); node.material?.dispose?.(); } });
      throw error;
    }
  }

  // Intra-character x-ray: seen from the FRONT, the wearer's front portrait plane
  // must win over its own sack wherever the two overlap (hunched/curved planes
  // can otherwise poke the sack through the chest). Seen from behind, the sack
  // keeps ordinary depth and draws over the back plane. Same zero-cost technique
  // as the pants-covered feet (procedural-leg-animation.js installFootDepthPush):
  // during this mesh's own draw, scale its world matrix about the camera so every
  // projected pixel is unchanged but its depth moves back by the sack's thickness.
  // No extra pass, no material change, no per-frame scene scan.
  function installFrontPlaneXray(group, THREE) {
    xrayCamera ||= new THREE.Vector3();
    xrayBox ||= new THREE.Box3();
    group.updateMatrixWorld(true);
    const inverse = new THREE.Matrix4().copy(group.matrixWorld).invert();
    const local = new THREE.Box3(); // Sack-local bounds, measured once at build (geometry never changes afterwards).
    for (const mesh of group.children) {
      if (!mesh.geometry) continue;
      mesh.geometry.boundingBox || mesh.geometry.computeBoundingBox();
      local.union(xrayBox.copy(mesh.geometry.boundingBox).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, mesh.matrixWorld)));
    }
    const localSize = local.isEmpty() ? 1 : Math.max(local.max.x - local.min.x, local.max.y - local.min.y, local.max.z - local.min.z);
    const localBottom = local.isEmpty() ? 0 : local.min.y;
    const state = group.hobunjiFrontXray = { frame: -1, camera: null, k: 1, portrait: null, floor: null }; // Not userData: holds live object refs that userData JSON cloning cannot copy. One solve per sack per camera per frame, shared by its three parts.
    const solve = (renderer, camera) => {
      const frame = renderer?.info?.render?.frame;
      if (state.camera === camera && state.frame === frame && frame != null) return state.k;
      state.camera = camera; state.frame = frame; state.k = 1;
      const portrait = group.parent; // portrait-relative mount: the parent IS the wearer's portrait root.
      if (!camera?.isPerspectiveCamera || !portrait?.matrixWorld || state.portrait !== portrait) return 1;
      const p = portrait.matrixWorld.elements, g = group.matrixWorld.elements;
      xrayCamera.setFromMatrixPosition(camera.matrixWorld);
      // Portrait-local +Z faces out of the front plane (the sack mounts at negative Z behind it).
      if ((xrayCamera.x - p[12]) * p[8] + (xrayCamera.y - p[13]) * p[9] + (xrayCamera.z - p[14]) * p[10] <= 0) return 1;
      const dx = g[12] - xrayCamera.x, dy = g[13] - xrayCamera.y, dz = g[14] - xrayCamera.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance < 1e-3) return 1;
      const scale = Math.hypot(g[0], g[1], g[2]) || 1; // Rigid, uniformly scaled sack.
      let k = 1 + (localSize * scale + FRONT_XRAY_MARGIN) / distance;
      // Never push the sack's lowest point under the wearer's floor (same clamp as the feet).
      const bottomY = g[13] + localBottom * scale, floorY = Number(state.floor?.matrixWorld?.elements?.[13]);
      if (Number.isFinite(floorY) && xrayCamera.y > bottomY) k = Math.max(1, Math.min(k, (xrayCamera.y - floorY) / (xrayCamera.y - bottomY)));
      return (state.k = k);
    };
    for (const mesh of group.children) {
      if (!mesh.isMesh) continue;
      const saved = new Float64Array(16); // Exact restore of the double-precision matrix.
      const before = mesh.onBeforeRender, after = mesh.onAfterRender;
      let pushed = false;
      mesh.onBeforeRender = function traderSackFrontXrayBefore(renderer, scene, camera, ...rest) {
        before.call(this, renderer, scene, camera, ...rest);
        pushed = false;
        const k = solve(renderer, camera);
        if (k <= 1 + 1e-9) return;
        const e = this.matrixWorld.elements;
        for (let i = 0; i < 16; i++) saved[i] = e[i];
        for (let column = 0; column < 12; column += 4) { e[column] *= k; e[column + 1] *= k; e[column + 2] *= k; }
        e[12] = xrayCamera.x + (e[12] - xrayCamera.x) * k;
        e[13] = xrayCamera.y + (e[13] - xrayCamera.y) * k;
        e[14] = xrayCamera.z + (e[14] - xrayCamera.z) * k;
        pushed = true;
      };
      // Screen-space invariant: shell outline batching may project it like an unpushed mesh.
      mesh.onBeforeRender.__hobunjiScreenSpaceInvariantDepthPush = !before || before === THREE.Object3D?.prototype?.onBeforeRender;
      mesh.onAfterRender = function traderSackFrontXrayAfter(...args) {
        if (pushed) { const e = this.matrixWorld.elements; for (let i = 0; i < 16; i++) e[i] = saved[i]; pushed = false; }
        after.apply(this, args);
      };
    }
  }

  function positive(value, fallback) {
    const n = Number(value); // Used for finite positive model/rig dimensions during early portrait setup.
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  function ensureRigidBagScale(entry, body, THREE) {
    const bag = entry.bag, rigScale = window.HobunjiCharacterRigScale; // Reuse the existing character part-axis compensation.
    if (entry.rigidScale?.body === body) return entry.rigidScale;
    if (!rigScale?.installPartScaleAxes) return null;
    entry.bagBaseUpdate ||= bag.updateMatrix; // Restore the original method if the rig is replaced without rebuilding luggage.
    bag.updateMatrix = entry.bagBaseUpdate;
    const axes = { x: 1, y: 1, z: 1 }; // Mutable uniform multiplier read by the shared part-axis solver.
    if (!rigScale.installPartScaleAxes(THREE, bag, body, () => axes, true)) return null;
    const compensatedUpdate = bag.updateMatrix; // Shared solver cancels body-axis distortion even through rotated lean pivots.
    const a = bag.userData.authoredCarryable.backCarry.position || {};
    const anchor = new THREE.Vector3(Number(a.x) || 0, Number(a.y) || 0, Number(a.z) || 0); // Authored contact in sack geometry coordinates.
    const expected = new THREE.Vector3(), actual = new THREE.Vector3(); // Reused scratch: preserve the contact instead of the mesh origin.
    bag.updateMatrix = function updateRigidSackMatrix() {
      compensatedUpdate.call(this);
      expected.copy(anchor).multiplyScalar(this.scale.x).applyQuaternion(this.quaternion).add(this.position);
      actual.copy(anchor).applyMatrix4(this.matrix);
      this.matrix.elements[12] += expected.x - actual.x;
      this.matrix.elements[13] += expected.y - actual.y;
      this.matrix.elements[14] += expected.z - actual.z;
    };
    entry.rigidScale = { body, axes };
    return entry.rigidScale;
  }

  function syncBag(entry) {
    const walker = entry.walker, body = walker._npcCharacterRigRoot || walker.root;
    const api = window.Shattercasks, THREE = window.THREE;
    if (!body?.add || !api?.solveCarryMount || !THREE?.Vector3) return;
    if (!entry.bag) entry.bag = makeBag(walker);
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
    // One owned rigid sack on the portrait root, never on individual spline bones.
    for (let i = parent.children.length - 1; i >= 0; i--) {
      const child = parent.children[i]; // A stale or cloned luggage group may share our geometry: detach, do not dispose it.
      if (child !== entry.bag && child.userData?.npcOnlyBurden && child.userData?.authoredFurnitureKey === BAG_KEY) {
        parent.remove(child);
        status.duplicateBagsRemoved++;
      }
    }
    const height = Math.max(.3, positive(ud.portraitModelHeight, .9)); // Local model dimensions already include the portrait size multiplier.
    const width = Math.max(.3, positive(ud.portraitModelWidth, height)); // Older portrait builders may supply only the height.
    const rigidScale = ensureRigidBagScale(entry, body, THREE); // Cancels inherited nonuniform rig axes while retaining ordinary world scaling.
    const factors = window.HobunjiCharacterRigScale?.bodyScaleFactorsFor?.(body);
    const rigX = positive(factors?.x, 1), rigY = positive(factors?.y, 1); // Authored body scale, excluding temporary pose transforms.
    // Size by the narrower body axis, not the height/width median: a Longoran's 2.45x vertical
    // stretch (long torso + legs, head compensated) made the median ~1.7x and the sack humongous,
    // towering above the wearer. The pack must fit across the back, so width-led sizing is used;
    // uniformly scaled species are unchanged.
    const fit = Math.min(rigX, rigY);
    if (rigidScale) rigidScale.axes.x = rigidScale.axes.y = rigidScale.axes.z = fit;
    const xray = entry.bag.hobunjiFrontXray;
    if (xray) {
      xray.portrait = portraitRelative ? portrait : null; // Only a portrait-mounted sack can test which side of the plane the camera is on.
      xray.floor = walker.root || null; // Live floor height for the depth-push clamp.
    }
    const reference = Number(carryable.referenceCarrierHeight);
    const ratio = reference > 0 ? (height + width) / (2 * reference) : 1; // Shared authored sack scale, before body-axis compensation.
    const rig = ud.neckRig;
    const profile = rig?.appliedSpineProfile; // One solved spine curve, not one mount per bone or front/rear card.
    let planeY = 0; // Default carrier contact stays at the portrait center.
    if (portraitRelative && ud.speciesId === 'longoran') {
      const neckY = rig?.spineBase?.y; // Upper limit for the lower-back contact.
      // The spline's first bone is fixed at the resolved rest hip, including the spine solver's fallback for missing/implausible authored posterior values.
      const rootBone = Array.isArray(rig?.splineNodes) ? rig.splineNodes[0] : rig?.splineNodes?.front?.[0];
      const hipY = Number.isFinite(rootBone?.position?.y) ? rootBone.position.y : rig?.spinePosteriorY;
      if (Number.isFinite(hipY) && Number.isFinite(neckY) && neckY > hipY) {
        // The sack's height is width-scaled, whereas the carrier's Y axis is stretched.
        // Place the sack's bottom near the hip, not the portrait midpoint (which rises with the stretched torso).
        const contactRise = Math.max(0, Number(back.position?.y) || 0) * ratio / (positive(back.size, 1)) * (rigidScale ? fit / rigY : 1);
        planeY = Math.min(hipY + contactRise, (hipY + neckY) * .5);
      }
    }
    spineOffset.x = spineOffset.y = spineOffset.z = 0;
    if (portraitRelative && profile?.curve) window.HobunjiCharacterSpine?.deformAt?.(profile, planeY, spineOffset);
    const cx = portraitRelative ? (Number(ud.visualCentroidLocalX) || 0) + (Number(spineOffset.x) || 0) : 0;
    const cy = portraitRelative ? (Number(ud.visualCentroidLocalY) || 0) + planeY + (Number(spineOffset.y) || 0) : 0;
    const cz = portraitRelative ? (Number(ud.visualCentroidLocalZ) || 0) + (Number(spineOffset.z) || 0) : 0;
    const liveY = portraitRelative ? null : Number.isFinite(walker.legs?.standingPosteriorY) ? walker.legs.standingPosteriorY : null;
    const old = entry.mount;
    if (entry.bag.parent === parent && old?.parent === parent && old.height === height && old.width === width && old.rigX === rigX && old.rigY === rigY && old.compensated === !!rigidScale && old.liveY === liveY &&
        old.species === ud.speciesId && old.gender === ud.gender && old.handY === ud.handAttachY &&
        old.cx === cx && old.cy === cy && old.cz === cz && old.planeY === planeY) return;
    posterior ||= new THREE.Vector3();
    if (portraitRelative) posterior.set(cx, cy, cz); // Root-local visible plane center includes the authored portrait placement offset.
    else {
      if (!api.carrierPosteriorLocal) return;
      api.carrierPosteriorLocal(posterior, { speciesId: ud.speciesId, gender: ud.gender,
        modelHeight: height, handAttachY: ud.handAttachY, liveY });
    }
    if (entry.bag.parent !== parent) parent.add(entry.bag);
    const scaledOffset = value => ({ x: (Number(value?.x)||0)*ratio, y: (Number(value?.y)||0)*ratio, z: (Number(value?.z)||0)*ratio });
    // The shared solver adds both offsets; in portrait space only the portrait-local offset applies.
    api.solveCarryMount(entry.bag, { ...carryable, backCarry: { ...back,
      size: (Number(back.size)||1)/ratio, posteriorOffset: portraitRelative ? {} : scaledOffset(back.posteriorOffset),
      portraitAnchor: scaledOffset(back.portraitAnchor) } }, true, posterior);
    entry.mount = { parent, height, width, rigX, rigY, compensated: !!rigidScale, medianScale: ratio * fit, liveY, cx, cy, cz, planeY, species: ud.speciesId, gender: ud.gender, handY: ud.handAttachY };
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
            hounds: new Set(), houndCount: escortCount(id), genotypes: [], lostSlots: 0, bag: null, mount: null };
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
        for (let slot = 0; slot < entry.houndCount; slot++) {
          if (!(occupied & (1 << slot))) spawnHound(entry, slot, deps);
        }
      }
      status.activeHounds = [...owners.values()].reduce((sum, entry) => sum + entry.hounds.size, 0);
      return !suppressHounds && wanted.size > 0 && [...owners.values()].every(entry => (entry.hounds.size + (entry.lostSlots & 1 ? 1 : 0) + (entry.lostSlots & 2 ? 1 : 0)) === entry.houndCount);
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
      coat: { base: BASE_COLOR, stripes: SECONDARY_COLOR, pattern: 'stripes' },
      traders: [...owners].map(([id, entry]) => ({ id, hounds: entry.hounds.size, targetHounds: entry.houndCount, lostSlots: entry.lostSlots, bag: !!entry.bag, bagNodes: entry.bag?.parent?.children?.filter(child => child.userData?.npcOnlyBurden && child.userData?.authoredFurnitureKey === BAG_KEY).length || 0, bagMount: entry.mount ? { frame: entry.bag?.userData?.authoredCarryable?.backCarry?.coordinateSpace || 'posterior-relative', parent: entry.mount.parent?.name || entry.mount.parent?.type, height: entry.mount.height, width: entry.mount.width, rigAxes: [entry.mount.rigX, entry.mount.rigY], medianScale: entry.mount.medianScale, compensated: entry.mount.compensated, centroid: [entry.mount.cx, entry.mount.cy, entry.mount.cz], planeY: entry.mount.planeY } : null, area: entry.master.areaId })),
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
    escortCount,
    debugSnapshot,
    __test: Object.freeze({ findJubmirWalker, updateMaster, installGeneticsOverride, escortCount }),
  });
})();
