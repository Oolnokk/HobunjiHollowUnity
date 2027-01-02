(() => {
  'use strict';
  if (window.LivestockNursery) return;

  // One-way livestock Nursery lifecycle + its visual-only interior swarm.
  // This deliberately sits beside FarmAnimals/FarmBuildings/FarmTroughs/FarmPanel
  // instead of being appended to any of them: the decoupled public seams remain
  // authoritative and this module only specializes the Nursery behavior.
  const NURSERY_ID = 'farm_nursery';
  const NURSERY_MAP_ID = 'map_i_barn_' + NURSERY_ID;
  const NURSERY_TIER = 'nursery';
  const NURSERY_VISIBLE_LIMIT = 12;
  const BABY_SCALE = 0.3125;
  const BABY_SPEED_MULTIPLIER = 1.125;
  const OUTDOOR_SENTINEL_BARN = '__livestock_outdoors__';
  const TURN_MIN_SEC = 0.12;
  const TURN_MAX_SEC = 0.42;
  const HOP_MIN_HZ = 3.2;
  const HOP_MAX_HZ = 5.4;
  const HOP_MIN_HEIGHT = 0.10;
  const HOP_MAX_HEIGHT = 0.24;
  const FRAME_MIN_SEC = 0.075;
  const FRAME_MAX_SEC = 0.115;
  const NURSERY_PIECE_DEF = { file: 'config/pieces/barn-nursery.json', w: 3, h: 2 };
  const SPECIES_ICONS = {
    uumkaoii: '🐮',
    'gar-wolf': '🐺',
    'dabinggi-hound': '🐕',
    grehlr: '🐈',
    drenkirra: '🦎',
    moot: '🐾', // Displayed on the Nursery baby list for Moot offspring.
    pingdort: '🐦', // Fertile wild flock eggs hatch in the existing nursery and barn facilities.
    skeeri: '🐦', // Ruin eggs use the same Nursery facilities and maturation rules.
  };
  const SPECIES_LABELS = {
    uumkaoii: "Uumkao'ii",
    'gar-wolf': 'Gar-wolf',
    'dabinggi-hound': 'Dabinggi Hound',
    grehlr: 'Grehlr',
    drenkirra: 'Drenkirra',
    moot: 'Moot', // Keeps the Ranch starter's juvenile name consistent with its adult creature label.
    pingdort: 'Pingdort', // Shares inherited Stable size and coat lineage.
    skeeri: 'Skeeri', // The saved coat and Size follow the same inherited lineage.
  };

  let animalDeps = null; // Captures FarmAnimals' existing injected save/world/permission seam.
  let buildingDeps = null; // Captures FarmBuildings' placement/scene-transition seam.
  let panelDeps = null; // Captures FarmPanel's existing menu dependency seam for safe rerenders.
  let originalAnimalInit = null;
  let originalBuildingInit = null;
  let originalPanelInit = null;
  let originalAddFromItem = null;
  let originalAssignToBarn = null;
  let originalRespawnWorldLivestock = null;
  let originalTickResources = null;
  let originalTickHearts = null;
  let originalTickBreedingProgress = null;
  let originalResolveBreedingParent = null;
  let originalSpawnBuildingEntry = null;
  let originalDemolishBuilding = null;
  let originalSynthesizeBarnInterior = null;
  let originalPanelRender = null;
  let nurserySavePending = false; // Nursery seeded before farm hydration: its layout save was refused by the hydration guard and is retried once the game has started.
  let selectedBabyId = null; // Persists the compact-list selection while the Farm panel partially rerenders.
  let farmBabyInventoryCollapsed = true; // Keeps the dedicated Farm Nursery baby inventory collapsed by default.
  let panelObserver = null; // Reapplies Nursery decoration after FarmPanel's private partial renders.
  let panelDecorating = false;
  let panelDecorateQueued = false;
  const SWARM_SCHEDULER_ID = 'livestock-nursery-swarm';
  let swarmRegistered = false; // Nursery-only scheduler subscription; never runs outside its interior.
  let swarmEntered = false;
  let swarmLastFrameAt = 0;
  let swarmGeneration = 0; // Invalidates async genotype-frame work after exit/reroll.
  let swarmAgents = [];
  let swarmVisibleIds = [];

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const randomBetween = (min, max) => min + Math.random() * (max - min);
  const angleDiff = (target, current) => Math.atan2(Math.sin(target - current), Math.cos(target - current));
  const hasOwn = (object, key) => !!object && Object.prototype.hasOwnProperty.call(object, key);

  function isNurseryBuilding(entry) {
    return !!entry && (entry.id === NURSERY_ID || entry.nursery === true || entry.tier === NURSERY_TIER);
  }

  function isBaby(entry) {
    if (!entry) return false;
    if (entry.lifeStage === 'baby') return true;
    if (entry.lifeStage === 'adult') return false;
    // Pre-Nursery explicit barnId:null was the old stasis representation.
    // Records predating barns have no barnId property at all and remain adults.
    return hasOwn(entry, 'barnId') && entry.barnId == null;
  }

  function currentLivestock() {
    // Expensive caller tracing is opt-in; merely loading the profiler must
    // not construct/parse a stack on every ordinary livestock read.
    if (window.PerfProfiler?.traceLivestockCallers === true) {
      const stack = new Error().stack || '';
      const line = stack.split('\n')[2] || '';
      const match = line.match(/([\w-]+\.js)(?:\?[^:()\s]*)?:(\d+):(\d+)/);
      const callerLabel = match ? `${match[1]}:${match[2]}` : (line.trim().slice(0, 60) || 'unknown caller');
      window.PerfProfiler.record('currentLivestock miss caller: ' + callerLabel, 0);
    }
    return animalDeps?.loadWorldLivestock?.() || [];
  }

  function babies() {
    return currentLivestock().filter(isBaby);
  }

  function adults() {
    return currentLivestock().filter(entry => !isBaby(entry));
  }

  function regularBuiltBarns() {
    return (buildingDeps?.getFarmBuildings?.() || []).filter(entry =>
      entry?.kind === 'barn' && entry.stage === 'built' && !isNurseryBuilding(entry));
  }

  function adultCapacity() {
    const tiers = buildingDeps?.getBarnTiers?.() || {};
    return regularBuiltBarns().reduce((sum, barn) => sum + (Number(tiers[barn.tier]?.slots) || 0), 0);
  }

  function adultCount() {
    return adults().length;
  }

  function normalizeLifeStages() {
    if (!animalDeps?.loadWorldLivestock || !animalDeps?.saveWorldLivestock) return false;
    const list = animalDeps.loadWorldLivestock();
    let changed = false;
    for (const entry of list) {
      if (entry.lifeStage !== 'baby' && entry.lifeStage !== 'adult') {
        entry.lifeStage = hasOwn(entry, 'barnId') && entry.barnId == null ? 'baby' : 'adult';
        changed = true;
      }
      if (entry.lifeStage === 'baby') {
        if (entry.barnId !== null || !hasOwn(entry, 'barnId')) { entry.barnId = null; changed = true; }
        if (entry.troughIndex != null) { entry.troughIndex = null; changed = true; }
        if (entry.assignedVatId != null) { entry.assignedVatId = null; changed = true; }
      } else if (!hasOwn(entry, 'barnId')) {
        // Normalize legacy roamers while preserving their saved col/row. The
        // respawn wrapper below temporarily presents null-housed adults to the
        // original legacy-roaming branch when exterior entities are rebuilt.
        entry.barnId = null;
        changed = true;
      }
    }
    if (changed) animalDeps.saveWorldLivestock(list);
    return changed;
  }

  function ensureNurseryTier() {
    const pieces = window.FarmBuildings?.BARN_PIECES;
    if (pieces) pieces[NURSERY_TIER] = { ...NURSERY_PIECE_DEF };
    const tiers = buildingDeps?.getBarnTiers?.();
    if (tiers && !tiers[NURSERY_TIER]) {
      tiers[NURSERY_TIER] = {
        label: 'Nursery', slots: 0, planItem: null,
        description: 'Permanent free baby-animal Nursery; not adult housing.',
      };
    }
  }

  function candidateNurserySpot() {
    const cols = Number(buildingDeps?.COLS) || 0;
    const rows = Number(buildingDeps?.ROWS) || 0;
    if (!cols || !rows || !window.FarmBuildings?.canPlaceAt) return null;
    const seedCol = Math.max(1, Math.floor(cols * 0.12));
    const seedRow = Math.max(1, Math.floor(rows * 0.12));
    const candidates = [];
    for (let row = 0; row <= rows - NURSERY_PIECE_DEF.h; row++) {
      for (let col = 0; col <= cols - NURSERY_PIECE_DEF.w; col++) {
        candidates.push({ col, row, d: Math.abs(col - seedCol) + Math.abs(row - seedRow) });
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    return candidates.find(point => window.FarmBuildings.canPlaceAt(
      point.col, point.row, NURSERY_PIECE_DEF.w, NURSERY_PIECE_DEF.h)) || null;
  }

  function patchNurseryWorldObject(entry) {
    const object = entry?._worldObj;
    if (!object || object.__nurseryWorldObjectPatched) return;
    object.__nurseryWorldObjectPatched = true;
    try {
      Object.defineProperty(object, 'label', { configurable: true, get: () => '🍼 Nursery' });
    } catch (_) {}
    object.getButtons = () => [
      { icon: '🚪', label: 'Enter Nursery', action: 'obj_nursery_enter_' + entry.id, style: 'primary', allowed: true },
      { icon: '🐣', label: `Manage Babies (${babies().length})`, action: 'obj_nursery_manage_' + entry.id, style: 'secondary', allowed: animalDeps?.hasFarmPermission?.('livestock') !== false },
    ];
    object.onAction = action => {
      if (action === 'obj_nursery_enter_' + entry.id) {
        buildingDeps?.enterBuilding?.(NURSERY_MAP_ID);
        return { ok: true, message: 'Entered the Nursery.' };
      }
      if (action === 'obj_nursery_manage_' + entry.id) {
        if (animalDeps?.hasFarmPermission?.('livestock') === false) {
          return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
        }
        buildingDeps?.setFarmLivestockFocusBarnId?.(null);
        buildingDeps?.openMenu?.('farm');
        queuePanelDecoration();
        return { ok: true, message: 'Opened the Nursery baby list.' };
      }
      return { ok: false, message: 'Unknown Nursery action.' };
    };
  }

  function ensureNurseryBuilding() {
    if (!buildingDeps?.getFarmBuildings || !window.FarmBuildings?.spawnEntry) return null;
    ensureNurseryTier();
    const buildings = buildingDeps.getFarmBuildings();
    let nursery = buildings.find(isNurseryBuilding);
    if (nursery) {
      nursery.id = NURSERY_ID;
      nursery.kind = 'barn';
      nursery.tier = NURSERY_TIER;
      nursery.nursery = true;
      nursery.protected = true;
      const turned = (nursery.rot || 0) % 2; // Preserve the already registered rotated footprint on every menu refresh.
      nursery.w = turned ? NURSERY_PIECE_DEF.h : NURSERY_PIECE_DEF.w;
      nursery.h = turned ? NURSERY_PIECE_DEF.w : NURSERY_PIECE_DEF.h;
      patchNurseryWorldObject(nursery);
      if (nurserySavePending && window.__hobunjiGameStarted === true) {
        // One post-hydration retry of the seed-time save the hydration guard
        // refused; cleared first so a genuine failure logs once, not per call.
        nurserySavePending = false;
        buildingDeps.saveFarmLayout?.();
      }
      return nursery;
    }

    const point = candidateNurserySpot();
    if (!point) {
      console.warn('[Nursery] could not find a clear 3x2 starting footprint.');
      return null;
    }
    nursery = {
      id: NURSERY_ID,
      kind: 'barn', tier: NURSERY_TIER,
      col: point.col, row: point.row,
      w: NURSERY_PIECE_DEF.w, h: NURSERY_PIECE_DEF.h,
      stage: 'built', nursery: true, protected: true, freeWithFarm: true,
    };
    buildings.push(nursery);
    window.FarmBuildings.spawnEntry(nursery);
    window.FarmBuildings.clearFootprint?.(nursery.col, nursery.row, nursery.w, nursery.h);
    // Seed in memory immediately as before. A brand-new farm can persist
    // right away; an existing save still hydrating refuses the write (debug
    // log, no console error), so remember to retry once after hydration.
    if (buildingDeps.saveFarmLayout?.() === false && window.__hobunjiGameStarted !== true) nurserySavePending = true;
    else nurserySavePending = false;
    buildingDeps.saveMemberWorldData?.();
    window.__farmLog?.(`[Nursery] seeded free 3x2 Nursery at ${nursery.col},${nursery.row}`, 'wildlife');
    return nursery;
  }

  function findOpenAdultBarn() {
    const list = currentLivestock();
    const tiers = buildingDeps?.getBarnTiers?.() || {};
    for (const barn of regularBuiltBarns()) {
      const slots = Number(tiers[barn.tier]?.slots) || 0;
      const occupied = list.filter(entry => entry.barnId === barn.id).length;
      if (occupied < slots) return barn;
    }
    return null;
  }

  function growBaby(livestockId) {
    if (animalDeps?.hasFarmPermission?.('livestock') === false) {
      return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    }
    normalizeLifeStages();
    const list = currentLivestock();
    const entry = list.find(item => item.id === livestockId);
    if (!entry || !isBaby(entry)) return { ok: false, message: 'That Nursery baby was not found.' };
    if (window.PendingAnimalSales?.pendingFor?.(entry)) return { ok: false, message: 'Cancel the pending animal sale before growing this baby.' };
    const count = adultCount();
    const capacity = adultCapacity();
    if (count >= capacity) return { ok: false, message: `No adult barn space is available (${count}/${capacity}). Build or upgrade a barn first.` };
    const barn = findOpenAdultBarn();
    if (!barn) return { ok: false, message: `No adult barn has an open stall (${count}/${capacity}).` };

    entry.lifeStage = 'adult';
    entry.barnId = null;
    animalDeps.saveWorldLivestock?.(list);
    const result = originalAssignToBarn.call(window.FarmAnimals, livestockId, barn.id);
    if (!result?.ok) {
      entry.lifeStage = 'baby';
      entry.barnId = null;
      entry.troughIndex = null;
      animalDeps.saveWorldLivestock?.(list);
      return result;
    }
    rerollSwarm();
    queuePanelDecoration();
    return { ...result, message: `${entry.name} grew up and moved into the ${buildingDeps?.getBarnTiers?.()?.[barn.tier]?.label || 'barn'}!` };
  }

  function removeLiveAnimal(livestockId) {
    const animal = [...(animalDeps?.animalObjects || [])].find(item => item.livestockId === livestockId);
    if (!animal) return;
    animalDeps.worldObjects?.delete?.(animal.col + ',' + animal.row);
    animalDeps.animalObjects?.delete?.(animal);
    try { animal.reset?.(); } catch (_) {}
  }

  function spawnSingleOutdoorAdult(entry, preferredBarn) {
    if (!entry || animalDeps?.getCurrentArea?.() !== 'farm' || !originalRespawnWorldLivestock) return;
    removeLiveAnimal(entry.id);
    const spot = (preferredBarn && window.FarmBuildings?.findOpenTileNear?.(preferredBarn))
      || window.FarmBuildings?.findOpenTileNear?.(ensureNurseryBuilding());
    if (spot) { entry.col = spot.col; entry.row = spot.row; }
    const savedLoad = animalDeps.loadWorldLivestock;
    const savedBarn = entry.barnId;
    try {
      delete entry.barnId;
      animalDeps.loadWorldLivestock = () => [entry];
      originalRespawnWorldLivestock.call(window.FarmAnimals);
    } finally {
      entry.barnId = savedBarn == null ? null : savedBarn;
      animalDeps.loadWorldLivestock = savedLoad;
    }
  }

  function unassignAdultFromBarn(livestockId) {
    if (animalDeps?.hasFarmPermission?.('livestock') === false) {
      return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    }
    normalizeLifeStages();
    const list = currentLivestock();
    const entry = list.find(item => item.id === livestockId);
    if (!entry) return { ok: false, message: 'Animal not found.' };
    if (isBaby(entry)) return { ok: false, message: 'Nursery babies can only leave by growing up.' };
    if (!entry.barnId) return { ok: true, message: `${entry.name} is already living outdoors.` };
    const oldBarn = (buildingDeps?.getFarmBuildings?.() || []).find(barn => barn.id === entry.barnId);
    const oldVatId = entry.assignedVatId;
    entry.lifeStage = 'adult';
    entry.barnId = null;
    entry.troughIndex = null;
    entry.assignedVatId = null;
    if (oldVatId) window.FarmAnimals?.clearVatWorkerPose?.(oldVatId);
    animalDeps.saveWorldLivestock?.(list);
    spawnSingleOutdoorAdult(entry, oldBarn);
    queuePanelDecoration();
    return { ok: true, message: `${entry.name} is living outdoors and will lose happiness each night until housed.` };
  }

  function withOutdoorAdultSentinel(original, args) {
    normalizeLifeStages();
    const list = currentLivestock();
    const outdoors = list.filter(entry => !isBaby(entry) && entry.barnId == null);
    if (!outdoors.length) return original.apply(window.FarmAnimals, args);
    const savedLoad = animalDeps.loadWorldLivestock; // Restored after the daily transaction; nested livestock systems must mutate this same snapshot.
    const savedSave = animalDeps.saveWorldLivestock; // Restored after the sentinel-safe transaction commits once.
    try {
      outdoors.forEach(entry => { entry.barnId = OUTDOOR_SENTINEL_BARN; });
      // Core/welfare day ticks each call loadWorldLivestock themselves. Pin
      // those nested reads to this same list so their housed-animal cooldown,
      // heart, and welfare mutations survive the one final save below.
      animalDeps.loadWorldLivestock = () => list;
      // Suppress nested writes so the temporary outdoor sentinel can never
      // persist; the fully-mutated transaction is committed once in finally.
      animalDeps.saveWorldLivestock = () => {};
      return original.apply(window.FarmAnimals, args);
    } finally {
      outdoors.forEach(entry => { entry.barnId = null; });
      animalDeps.loadWorldLivestock = savedLoad;
      animalDeps.saveWorldLivestock = savedSave;
      savedSave?.(list);
    }
  }

  function sanitizeBreedingPairs() {
    if (!animalDeps?._loadWorldBreedingPairs || !animalDeps?._saveWorldBreedingPairs) return;
    const pairs = animalDeps._loadWorldBreedingPairs();
    if (!Array.isArray(pairs) || !pairs.length) return;
    const babyIds = new Set(babies().map(entry => entry.id));
    const clean = pairs.filter(pair => {
      const aBaby = pair?.parentA?.source === 'world' && babyIds.has(pair.parentA.id);
      const bBaby = pair?.parentB?.source === 'world' && babyIds.has(pair.parentB.id);
      return !aBaby && !bBaby;
    });
    if (clean.length !== pairs.length) animalDeps._saveWorldBreedingPairs(clean);
  }

  function currentArea() {
    return animalDeps?.getCurrentArea?.() || window.__hobunjiFurnitureDebug?.getCurrentArea?.() || null;
  }

  function activeScene() {
    return window.GridTileAccessors?.getActiveScene?.() || null;
  }

  function nurseryBounds() {
    const nursery = ensureNurseryBuilding();
    return {
      cols: Math.max(6, (Number(nursery?.w) || 3) * 2),
      rows: Math.max(5, (Number(nursery?.h) || 2) * 2),
    };
  }

  function playerFaceTarget() {
    const target = animalDeps?.getPlayerFaceTarget?.();
    if (!target) return null;
    const z = Number.isFinite(Number(target.z)) ? Number(target.z) : Number(target.y);
    const x = Number(target.x);
    const worldY = Number(target.worldY);
    return Number.isFinite(x) && Number.isFinite(z) ? { x, z, worldY } : null;
  }

  function shuffledSample(entries, count) {
    const copy = entries.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(0, count);
  }

  function makeTexturePair(canvas, name) {
    if (!canvas || typeof THREE === 'undefined') return null;
    const front = new THREE.CanvasTexture(canvas);
    const back = new THREE.CanvasTexture(canvas);
    if ('colorSpace' in front && THREE.SRGBColorSpace) {
      front.colorSpace = THREE.SRGBColorSpace;
      back.colorSpace = THREE.SRGBColorSpace;
    }
    back.wrapS = THREE.RepeatWrapping;
    back.repeat.set(-1, 1);
    back.offset.set(1, 0);
    front.name = name + '_front';
    back.name = name + '_back';
    front.needsUpdate = true;
    back.needsUpdate = true;
    return { front, back, spriteWarp: window.BabyAnimalHeadWarp?.rigWarpForCanvas?.(canvas) };
  }

  function applyTexturePair(agent, pair) {
    if (!agent?.avatarRef?.group || !pair) return;
    agent.avatarRef.setAnimalSpriteWarp?.(pair.spriteWarp); // Idle, run and blink each carry the rig mapping for their texture.
    agent.avatarRef.group.traverse(child => {
      if (!child?.material) return;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if (!material) continue;
        if (String(child.name || '').endsWith('_front_plane')) {
          material.map = pair.front;
          material.needsUpdate = true;
        } else if (String(child.name || '').endsWith('_back_plane')) {
          material.map = pair.back;
          material.needsUpdate = true;
        }
      }
    });
  }

  const rawBabyFrameCache = new Map(); // Shares raw fallback sprites across nursery babies when a species lacks genotype composition.
  function rawBabyFrameCanvas(url) {
    if (!url) return Promise.resolve(null);
    if (rawBabyFrameCache.has(url)) return rawBabyFrameCache.get(url);
    const pending = new Promise(resolve => {
      const image = new Image();
      image.crossOrigin = 'anonymous'; // The idle-mask generator must be able to read raw PNG alpha.
      image.onload = () => {
        try {
          const canvas = document.createElement('canvas'); // Unmodified sprite at its native pixel resolution.
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          canvas.getContext('2d').drawImage(image, 0, 0);
          resolve(canvas);
        } catch (error) {
          window.__farmLog?.('[nursery] raw baby sprite could not be decoded: ' + String(error?.message || error), 'warn');
          resolve(null); // Never leave the agent's async texture preparation permanently unresolved.
        }
      };
      image.onerror = () => resolve(null); // The normal baby remains visible if an optional pose is absent.
      image.src = url;
    });
    rawBabyFrameCache.set(url, pending);
    pending.then(canvas => { // A transient raw-PNG failure must not strand every future nursery retry.
      if (!canvas && rawBabyFrameCache.get(url) === pending) rawBabyFrameCache.delete(url);
    });
    return pending;
  }

  async function prepareAgentFrames(agent, entry, token) {
    const renderer = window.CreatureGeneticsRender;
    if (!renderer || agent._framePreparing) return;
    agent._framePreparing = true; // Per-agent ownership: a retry cannot overlap an earlier full genotype-frame build.
    try {
      const names = ['idle', 'run1', 'run2'];
      const species = renderer.SPECIES?.[entry.kind]; // Registered species retain complete recolor, pattern and eye layers.
      const sprites = animalDeps?.CREATURE_DB?.[entry.kind]?.sprites || {};
      const rawRun = Array.isArray(sprites.run) ? sprites.run : sprites.run ? [sprites.run] : [];
      const rawPaths = { idle: sprites.idle, run1: rawRun[0] || sprites.idle, run2: rawRun[1] || rawRun[0] || sprites.idle };
      const canvases = await Promise.all(names.map(async name => {
        let composed = null;
        if (species && typeof renderer.composeFrame === 'function') {
          composed = await renderer.composeFrame(entry.kind, name, entry.genotype, false);
          if (!composed) throw new Error(`Incomplete nursery genotype for ${entry.kind}/${name}`); // Never permanently replace registered eye/pattern artwork with a raw PNG.
          return composed;
        }
        const raw = await rawBabyFrameCanvas(species?.base?.[name] || rawPaths[name]);
        if (!raw) throw new Error(`Nursery source sprite unavailable for ${entry.kind}/${name}`);
        return raw;
      }));
      if (token !== swarmGeneration || !swarmAgents.includes(agent)) return;
      if (canvases[0]) await window.BabyAnimalHeadWarp?.ensureIdleMask?.(entry.kind, canvases[0]); // Seed once from the true idle composition, not a later run pose.
      if (token !== swarmGeneration || !swarmAgents.includes(agent)) return;
      for (let i = 0; i < names.length; i++) {
        if (canvases[i]) {
          const babyCanvas = window.BabyAnimalHeadWarp?.applyToCanvas(canvases[i], entry.kind) || canvases[i]; // Baby head warp follows genotype, never changes the shared adult source.
          agent.frames[names[i]] = makeTexturePair(babyCanvas, `nursery_${entry.id}_${names[i]}`);
        }
      }
      agent.frameName = agent.frames.run1 ? 'run1' : 'idle';
      applyTexturePair(agent, agent.frames[agent.frameName] || agent.frames.idle);
      agent._frameRetryAt = 0; // All three fully composed frames are ready; normal animation resumes.
    } catch (error) {
      agent._frameRetryAt = performance.now() + 2000; // Keep the animal present on source art while its full genotype retries.
      window.__farmLog?.('[nursery] baby frame composition retry for ' + entry.kind + ': ' + String(error?.message || error), 'warn');
    } finally {
      agent._framePreparing = false;
    }
  }

  function disposeAgent(agent) {
    if (!agent) return;
    agent.avatarRef?.group?.parent?.remove?.(agent.avatarRef.group);
    const currentMaps = new Set();
    agent.avatarRef?.group?.traverse?.(child => {
      if (child?.material?.map) currentMaps.add(child.material.map);
    });
    try { agent.avatarRef?.dispose?.(); } catch (_) {}
    for (const pair of Object.values(agent.frames || {})) {
      if (pair?.front && !currentMaps.has(pair.front)) pair.front.dispose?.();
      if (pair?.back && !currentMaps.has(pair.back)) pair.back.dispose?.();
    }
  }

  function clearSwarm() {
    swarmGeneration++;
    for (const agent of swarmAgents) disposeAgent(agent);
    swarmAgents = [];
    swarmVisibleIds = [];
  }

  function retargetAgent(agent, immediate = false) {
    const bounds = nurseryBounds();
    const player = playerFaceTarget() || { x: bounds.cols / 2, z: bounds.rows / 2 };
    const angle = Math.random() * Math.PI * 2;
    const radius = randomBetween(0.18, 1.10);
    agent.targetX = clamp(player.x + Math.cos(angle) * radius, 0.45, bounds.cols - 0.45);
    agent.targetZ = clamp(player.z + Math.sin(angle) * radius, 0.45, bounds.rows - 0.45);
    agent.turnTimer = immediate ? 0 : randomBetween(TURN_MIN_SEC, TURN_MAX_SEC);
  }

  function createAgent(entry, scene, token) {
    const renderer = window.CreatureGeneticsRender;
    const avatarApi = window.PNGPlaneAvatar;
    if (typeof THREE === 'undefined' || !renderer || !avatarApi?.buildAnimalPlaneAvatarModel || token !== swarmGeneration) return null;
    const spec = renderer.SPECIES?.[entry.kind];
    const speciesDef = animalDeps?.CREATURE_DB?.[entry.kind] || {}; // Some baby species have authored PNGs but no genotype compositor entry.
    const idleUrl = spec?.base?.idle || speciesDef.sprites?.idle;
    if (!idleUrl) return null;
    const configuredWidths = window.SCRATCHBONES_CONFIG?.game?.livestock?.animalWidths || {};
    const adultWidth = entry.kind === 'uumkaoii' ? 1.275 * (600 / 1375) / (451 / 641) : (Number(configuredWidths[entry.kind]) || 1.7); // Match Uumkao'ii's standing adult width after source-aspect correction.
    const spriteAspect = Number(speciesDef.spriteAspect) || (entry.kind === 'uumkaoii' ? 451 / 641 : 600 / 1375);
    const sizeScale = window.CreatureGenetics?.creatureSizeScale?.(entry.kind, entry.genotype) || { x: 1, y: 1 };
    const modelWidth = adultWidth * BABY_SCALE;
    const modelHeight = adultWidth * spriteAspect * BABY_SCALE;
    const avatarRef = avatarApi.buildAnimalPlaneAvatarModel(THREE, idleUrl, {
      modelWidth,
      modelHeight,
      name: `nursery_baby_${entry.id}`,
      creatureId: entry.kind,
      headRig: renderer.headRigForKind?.(entry.kind) || undefined,
    });
    if (!avatarRef?.group) return null;
    avatarRef.group.name = `nursery_baby_${entry.id}`;
    window.CreatureGenetics?.applyCreatureBillboardScale?.(avatarRef.group, sizeScale);

    const bounds = nurseryBounds();
    const authoredGroundOffset = window.CreatureGenetics?.creatureGroundOffset?.(entry.kind, entry.genotype);
    const baseY = Number.isFinite(authoredGroundOffset)
      ? Math.max(0.03, authoredGroundOffset * BABY_SCALE)
      : Math.max(0.03, modelHeight * (Number(sizeScale.y) || 1) / 2);
    const agent = {
      id: entry.id,
      kind: entry.kind,
      genotype: entry.genotype,
      appearanceEntry: entry, // Nursery retry reuses the same genotype/visual identity instead of rolling a new one.
      avatarRef,
      modelHeight,
      wx: 0.65 + Math.random() * Math.max(0.2, bounds.cols - 1.3),
      wz: 0.65 + Math.random() * Math.max(0.2, bounds.rows - 1.3),
      wy: baseY,
      baseY,
      speed: randomBetween(1.15, 2.0) * BABY_SPEED_MULTIPLIER,
      targetX: 0,
      targetZ: 0,
      turnTimer: 0,
      hopPhase: Math.random() * Math.PI * 2,
      hopHz: randomBetween(HOP_MIN_HZ, HOP_MAX_HZ),
      hopHeight: randomBetween(HOP_MIN_HEIGHT, HOP_MAX_HEIGHT),
      runProgress: 0, // Fractional progress through the two-frame running cycle.
      framePeriod: randomBetween(FRAME_MIN_SEC, FRAME_MAX_SEC),
      frameName: 'idle',
      frames: {},
      groupRot: Math.random() * Math.PI * 2,
      x: 0,
      y: 0,
    };
    agent.avatarRef.group.position.set(agent.wx, agent.wy, agent.wz);
    agent.avatarRef.group.rotation.y = agent.groupRot;
    scene.add(agent.avatarRef.group);
    retargetAgent(agent);
    prepareAgentFrames(agent, entry, token);
    return agent;
  }

  function buildSwarm() {
    if (currentArea() !== NURSERY_MAP_ID || swarmAgents.length) return;
    const scene = activeScene();
    if (!scene?.add) return;
    const list = babies();
    if (!list.length) return;
    const token = ++swarmGeneration;
    const sample = shuffledSample(list, Math.min(NURSERY_VISIBLE_LIMIT, list.length));
    const made = sample.map(entry => createAgent(entry, scene, token)).filter(Boolean);
    if (token !== swarmGeneration || currentArea() !== NURSERY_MAP_ID) {
      made.forEach(disposeAgent);
      return;
    }
    swarmAgents = made;
    swarmVisibleIds = made.map(agent => agent.id);
  }

  function updateAgentHead(agent, dt) {
    const target = playerFaceTarget();
    if (!target) return;
    const headWorldY = window.CreatureHeadCache?.getHeadWorld?.(agent, 'animal')?.worldY
      ?? (agent.avatarRef.group.position.y + agent.modelHeight * 0.15);
    const dx = target.x - agent.wx;
    const dz = target.z - agent.wz;
    const horizontal = Math.max(0.15, Math.hypot(dx, dz));
    if (typeof agent.avatarRef?.updateHeadRotation === 'function' && Number.isFinite(target.worldY)) {
      // Shared animal rig convention: negative pitch looks up, positive looks down.
      const pitchDeg = -Math.atan2(target.worldY - headWorldY, horizontal) * 180 / Math.PI;
      agent.avatarRef.updateHeadRotation(pitchDeg, dt);
    }
    if (typeof agent.avatarRef?.updateHeadYaw === 'function') {
      const targetRot = -Math.atan2(dz, dx) + Math.PI / 2;
      const yawDeg = angleDiff(targetRot, agent.groupRot) * 180 / Math.PI;
      agent.avatarRef.updateHeadYaw(yawDeg, dt);
    }
  }

  function updateAgentFrame(agent, moving, dt) {
    let next = 'idle';
    if (moving && (agent.frames.run1 || agent.frames.run2)) {
      agent.runProgress = ((agent.runProgress || 0) + dt / agent.framePeriod) % 2; // The existing two-frame period stays intact; carry fractional time across ticks.
      const index = window.CreatureGait?.frameIndex(agent.runProgress, 2) ?? Math.floor(agent.runProgress); // Same pose split as adult animals.
      next = index === 0 ? 'run1' : 'run2';
      if (!agent.frames[next]) next = agent.frames.run1 ? 'run1' : agent.frames.run2 ? 'run2' : 'idle';
    } else {
      agent.runProgress = 0;
    }
    if (next === agent.frameName || !agent.frames[next]) return;
    agent.frameName = next;
    applyTexturePair(agent, agent.frames[next]);
  }

  function updateSwarm(dt) {
    if (currentArea() !== NURSERY_MAP_ID) return;
    if (!swarmAgents.length) buildSwarm();
    const bounds = nurseryBounds();
    const liveBabyIds = new Set(babies().map(entry => entry.id));
    if (swarmAgents.some(agent => !liveBabyIds.has(agent.id))) {
      clearSwarm();
      buildSwarm();
    }
    for (const agent of swarmAgents) {
      if (agent._frameRetryAt && performance.now() >= agent._frameRetryAt && !agent._framePreparing) {
        agent._frameRetryAt = 0;
        prepareAgentFrames(agent, agent.appearanceEntry, swarmGeneration); // Retest the full artwork after a temporary image/paint failure.
      }
      agent.turnTimer -= dt;
      const dx = agent.targetX - agent.wx;
      const dz = agent.targetZ - agent.wz;
      const distance = Math.hypot(dx, dz);
      if (agent.turnTimer <= 0 || distance < 0.08 || Math.random() < dt * 0.55) retargetAgent(agent);
      const mdx = agent.targetX - agent.wx;
      const mdz = agent.targetZ - agent.wz;
      const moveDistance = Math.hypot(mdx, mdz);
      const moving = moveDistance > 0.025;
      if (moving) {
        const step = Math.min(moveDistance, agent.speed * dt);
        agent.wx = clamp(agent.wx + (mdx / moveDistance) * step, 0.35, bounds.cols - 0.35);
        agent.wz = clamp(agent.wz + (mdz / moveDistance) * step, 0.35, bounds.rows - 0.35);
        // Exactly the adult livestock convention: this is the correction that
        // prevents the authored side sprites from visibly running backwards.
        const movementRot = -Math.atan2(mdz, mdx) + Math.PI / 2;
        agent.groupRot += angleDiff(movementRot, agent.groupRot) * Math.min(1, dt * 18);
      }
      agent.hopPhase += dt * agent.hopHz * Math.PI * 2;
      const hop = Math.max(0, Math.sin(agent.hopPhase)) * agent.hopHeight;
      agent.wy = agent.baseY + hop;
      agent.x = agent.wx;
      agent.y = agent.wz;
      agent.avatarRef.group.position.set(agent.wx, agent.wy, agent.wz);
      agent.avatarRef.group.rotation.y = agent.groupRot;
      updateAgentFrame(agent, moving, dt);
      updateAgentHead(agent, dt);
    }
  }

  function stopSwarmLoop() {
    if (swarmRegistered) {
      window.RuntimeFrameScheduler.unregister(SWARM_SCHEDULER_ID);
      swarmRegistered = false;
    }
    swarmEntered = false;
    swarmLastFrameAt = 0;
    clearSwarm();
  }

  function startSwarmLoop() {
    if (swarmRegistered) return;
    swarmRegistered = true;
    let activationFrames = 0;
    window.RuntimeFrameScheduler.register(SWARM_SCHEDULER_ID, frameContext => {
      const now = Number(frameContext?.timestamp) || performance.now();
      const inside = currentArea() === NURSERY_MAP_ID;
      if (!inside) {
        if (swarmEntered) { stopSwarmLoop(); return; }
        activationFrames++;
        if (activationFrames > 120) { stopSwarmLoop(); return; }
        return;
      }
      swarmEntered = true;
      const dt = swarmLastFrameAt
        ? clamp((now - swarmLastFrameAt) / 1000, 0, 0.05)
        : 1 / 60;
      swarmLastFrameAt = now;
      updateSwarm(dt);
    }, {
      owner: 'LivestockNursery',
      description: 'Drives the baby-livestock swarm simulation while the player is inside the nursery interior, self-stopping shortly after they leave.',
    });
  }

  function rerollSwarm() {
    clearSwarm();
    if (currentArea() === NURSERY_MAP_ID) {
      if (!swarmRegistered) startSwarmLoop();
      else buildSwarm();
    }
  }

  function nurseryInteriorMap() {
    const nursery = ensureNurseryBuilding();
    if (!nursery) return null;
    const rot = nursery.rot || 0; // Quarter-turns share the barn's grid coordinate transform.
    const canonicalCols = Math.max(6, NURSERY_PIECE_DEF.w * 2);
    const canonicalRows = Math.max(5, NURSERY_PIECE_DEF.h * 2);
    const cols = rot % 2 ? canonicalRows : canonicalCols, rows = rot % 2 ? canonicalCols : canonicalRows;
    const floor = [];
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) floor.push([col, row]);
    const center = Math.floor(canonicalCols / 2);
    const doorCols = [center - 1, center, center + 1].filter(col => col > 0 && col < canonicalCols - 1);
    const doorTiles = doorCols.map(col => {
      let rect = { col, row: canonicalRows - 1, w: 1, h: 1 }, w = canonicalCols, h = canonicalRows;
      for (let i = 0; i < rot; i++) {
        rect = window.FarmBuildings.rotateRect(rect, { col: 0, row: 0, w, h });
        [w, h] = [h, w];
      }
      return [rect.col, rect.row];
    }); // Entrance follows the actual exterior, including odd-sized Nursery footprint.
    return {
      schema: 'hobunji_building_interior.v1',
      id: NURSERY_MAP_ID,
      name: 'Nursery Interior',
      wallStyle: 'logs', // Match the exterior barn construction.
      cols, rows,
      exits: [{ id: 'exit_nursery_front', label: 'Nursery Door', tiles: doorTiles, direction: rot ? window.FarmBuildings.rotateSide('north', rot) : 'north', targetMap: '', spawnCol: 0, spawnRow: 0 }],
      colliders: [], vendorZones: [], floor, furniture: [], npcStations: [],
    };
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }

  function babySummary(entry) {
    const traits = window.CreatureGenetics?.genotypeTraits?.(entry.kind, entry.genotype) || {};
    const colors = Array.isArray(traits.colors) ? traits.colors : [];
    const patterns = Array.isArray(traits.patterns) ? traits.patterns : [];
    const special = [];
    if (traits.size?.isNonDefault) special.push(`Rare ${String(traits.size.label || 'size').toLowerCase()} size`);
    for (const pattern of patterns) {
      if (pattern.enabled) special.push(pattern.label);
      else if (pattern.carrier) special.push(`Carrier: ${pattern.label}`);
    }
    return {
      size: traits.size?.label || entry.genotype?.sizeClass || 'Medium',
      colors,
      special: special.length ? special : ['No special traits'],
    };
  }

  function toggleFarmInventory() {
    farmBabyInventoryCollapsed = !farmBabyInventoryCollapsed;
    queuePanelDecoration();
  }

  function renderBabyCompactList(container) {
    const babyList = babies();
    if (selectedBabyId && !babyList.some(entry => entry.id === selectedBabyId)) selectedBabyId = null;
    if (!selectedBabyId && babyList.length) selectedBabyId = babyList[0].id;
    const count = adultCount();
    const capacity = adultCapacity();
    const warning = count > capacity;

    const section = document.createElement('div');
    section.id = 'livestockNurserySection';
    section.setAttribute('data-ctrl-group', '');
    section.setAttribute('data-ctrl-subtab', '');
    section.setAttribute('aria-label', 'Nursery Babies');
    section.style.cssText = 'border:1px solid var(--border,#4b443a);border-radius:8px;padding:7px 8px;margin:0 0 8px;background:rgba(255,220,160,.055);';
    section.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;">
      <strong><button type="button" class="livestock-nursery-toggle" data-ctrl-group-open aria-expanded="${farmBabyInventoryCollapsed ? 'false' : 'true'}" style="border:0;background:transparent;color:inherit;padding:0;text-align:left;font:inherit;font-weight:800;cursor:pointer;">${farmBabyInventoryCollapsed ? '▸' : '▾'} 🍼 Nursery · ${babyList.length} babies</button></strong>
      <span style="font-size:11px;${warning ? 'color:#ff9b80;font-weight:700;' : 'color:var(--muted,#999);'}">Adults ${count}/${capacity} barn spaces</span>
    </div>
    <div style="font-size:10px;color:var(--muted,#999);line-height:1.25;margin-bottom:5px;">Babies stay babies indefinitely. Grow Up is one-way. Up to ${NURSERY_VISIBLE_LIMIT} are visible inside at once.</div>`;

    const stack = document.createElement('div'); // Compact scroll area keeps a large Nursery from consuming the Farm tab.
    stack.style.cssText = 'display:flex;flex-direction:column;gap:3px;max-height:132px;overflow-y:auto;overscroll-behavior:contain;padding-right:2px;';
    for (const entry of babyList) {
      const summary = babySummary(entry);
      const selected = entry.id === selectedBabyId;
      const row = document.createElement('button');
      row.type = 'button';
      row.setAttribute('data-key', String(entry.id));
      row.setAttribute('data-ctrl-detail', 'livestockNurseryDetail');
      row.style.cssText = `width:100%;text-align:left;border:1px solid ${selected ? 'var(--accent,#d9ad65)' : 'var(--border,#444)'};border-radius:6px;background:${selected ? 'rgba(217,173,101,.12)' : 'rgba(0,0,0,.12)'};color:inherit;padding:4px 6px;cursor:pointer;`;
      const colorsHtml = summary.colors.map(color => `<span title="${escapeHtml(color.label)}: ${escapeHtml(color.colorName || color.color || '')}" style="display:inline-block;width:9px;height:9px;border-radius:50%;border:1px solid rgba(255,255,255,.35);background:${escapeHtml(color.color || '#777')};margin-right:2px;vertical-align:-1px;"></span>`).join('');
      row.innerHTML = `<div style="display:flex;gap:5px;align-items:center;"><span>${SPECIES_ICONS[entry.kind] || '🐾'}</span><strong style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(entry.name)}</strong><span style="font-size:10px;color:var(--muted,#999);">${escapeHtml(summary.size)}</span></div>
        <div style="font-size:9px;color:var(--muted,#999);margin-top:2px;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${colorsHtml} ${escapeHtml(summary.colors.map(color => color.colorName || color.label).join(', ') || 'Default colors')} · ${escapeHtml(summary.special.join(', '))}</div>`;
      row.addEventListener('click', () => { selectedBabyId = entry.id; queuePanelDecoration(); });
      stack.appendChild(row);
    }
    if (!babyList.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:11px;color:var(--muted,#999);padding:4px 0;';
      empty.textContent = 'No babies are currently in the Nursery.';
      stack.appendChild(empty);
    }
    section.appendChild(stack);

    const headWarp = window.BabyAnimalHeadWarp; // Nursery's touch-accessible experiment control; the actual deformation is shared with nests/incubators.
    if (headWarp) {
      const tuning = document.createElement('label');
      tuning.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:11px;margin-top:7px;padding-top:6px;border-top:1px solid var(--border,#444);';
      const initialScale = headWarp.getScale(); // Current user-selected head magnification, also shown in the mobile Debug snapshot.
      tuning.innerHTML = `Baby head size (experiment) <input type="range" aria-label="Baby head size" min="1" max="${headWarp.MAX_SCALE}" step="0.01" value="${initialScale}" style="flex:1;min-width:100px;"><output>${Math.round(initialScale * 100)}%</output>`;
      const slider = tuning.querySelector('input');
      const value = tuning.querySelector('output');
      slider?.addEventListener('input', () => { value.textContent = Math.round(Number(slider.value) * 100) + '%'; });
      slider?.addEventListener('change', () => {
        headWarp.setScale(slider.value); // Commit only on release: recomposing native-size pixel frames on every slider tick would stutter.
        rerollSwarm(); // Refreshes visible Nursery babies immediately; distant incubator/nest textures refresh on re-entry.
      });
      section.appendChild(tuning);

      const shortenTuning = document.createElement('label'); // Touch-friendly global muzzle shortening, independent of the enlargement slider.
      shortenTuning.style.cssText = tuning.style.cssText;
      const initialShortening = headWarp.getShortening?.() ?? 0.08; // Inherited 8% shortening also applies to eligible Small shoulder pets.
      shortenTuning.innerHTML = `Baby head shortening <input type="range" aria-label="Baby head shortening" min="0" max="${headWarp.MAX_SHORTENING || 0.45}" step="0.01" value="${initialShortening}" style="flex:1;min-width:100px;"><output>${Math.round(initialShortening * 100)}%</output>`;
      const shortenSlider = shortenTuning.querySelector('input');
      const shortenValue = shortenTuning.querySelector('output');
      shortenSlider?.addEventListener('input', () => { shortenValue.textContent = Math.round(Number(shortenSlider.value) * 100) + '%'; });
      shortenSlider?.addEventListener('change', () => {
        headWarp.setShortening?.(shortenSlider.value); // Recompute only on release; do not reprocess huge sprite art on every thumb movement.
        rerollSwarm();
      });
      section.appendChild(shortenTuning);
    }

    const selected = babyList.find(entry => entry.id === selectedBabyId);
    if (selected) {
      const actions = document.createElement('div');
      actions.id = 'livestockNurseryDetail';
      actions.setAttribute('data-ctrl-detail-panel', '');
      actions.setAttribute('aria-label', 'Selected Nursery baby details and actions');
      actions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;padding-top:6px;border-top:1px solid var(--border,#444);';
      const rename = document.createElement('button');
      rename.className = 'settings-small-btn';
      rename.textContent = 'Rename';
      rename.disabled = animalDeps?.hasFarmPermission?.('livestock') === false;
      rename.addEventListener('click', () => {
        if (window.PendingAnimalSales?.pendingFor?.(selected)) return; // Queued babies retain their sale identity until cancelled.
        const value = prompt('Rename baby:', selected.name);
        const trimmed = String(value || '').trim().slice(0, 30);
        if (!trimmed) return;
        window.FarmAnimals.renameLivestock(selected.id, trimmed);
        queuePanelDecoration();
      });
      actions.appendChild(rename);

      const grow = document.createElement('button');
      grow.className = 'settings-small-btn';
      grow.textContent = 'Grow Up';
      grow.disabled = animalDeps?.hasFarmPermission?.('livestock') === false || adultCount() >= adultCapacity();
      grow.title = grow.disabled && adultCount() >= adultCapacity() ? 'Build or upgrade a real barn first.' : 'Make this baby an adult and place it in an open barn.';
      grow.addEventListener('click', () => {
        const result = window.LivestockNursery.growBaby(selected.id);
        animalDeps?.showToast?.(result.message, result.ok !== false);
        window.FarmPanel?.render?.();
        queuePanelDecoration();
      });
      actions.appendChild(grow);

      const debug = document.createElement('button');
      debug.className = 'settings-small-btn';
      debug.textContent = 'Debug';
      debug.addEventListener('click', async () => {
        const text = JSON.stringify(debugSnapshot(), null, 2);
        try { await navigator.clipboard.writeText(text); animalDeps?.showToast?.('Nursery debug copied.', true); }
        catch (_) { window.__lastNurseryDebug = text; animalDeps?.showToast?.('Nursery debug stored in window.__lastNurseryDebug.', true); }
      });
      actions.appendChild(debug);
      section.appendChild(actions);
    }
    const inventoryToggle = section.querySelector('.livestock-nursery-toggle'); // Controls every Farm Nursery baby-management element as one collapsed inventory.
    inventoryToggle?.addEventListener('click', event => {
      event.stopPropagation();
      toggleFarmInventory();
    });
    inventoryToggle?.setAttribute('aria-expanded', farmBabyInventoryCollapsed ? 'false' : 'true');
    for (const detail of [...section.children].slice(1)) {
      if (!farmBabyInventoryCollapsed) continue;
      detail.hidden = true;
      detail.style.setProperty('display', 'none', 'important'); // Overrides existing compact-list inline flex styles while collapsed.
    }
    const gridToggle = document.createElement('button'); // Light-DOM disclosure stays discoverable by the shared controller navigation after grid enhancement.
    gridToggle.type = 'button';
    gridToggle.className = 'nursery-grid-disclosure';
    gridToggle.setAttribute('data-ctrl-group-open', '');
    gridToggle.setAttribute('aria-expanded', String(!farmBabyInventoryCollapsed));
    gridToggle.slot = 'disclosure';
    gridToggle.textContent = `${farmBabyInventoryCollapsed ? '▸' : '▾'} 🍼 Nursery · ${babyList.length} babies`;
    gridToggle.hidden = true;
    gridToggle.style.cssText = 'border:0;background:transparent;color:inherit;padding:0;text-align:left;font:inherit;font-weight:700;cursor:pointer;';
    gridToggle.addEventListener('click', event => {
      event.stopPropagation();
      toggleFarmInventory();
    });
    section.appendChild(gridToggle);
    let adults = container.querySelector('#livestockNurseryAdults'); // Reuse the adult section across repeat decoration instead of nesting wrappers.
    if (!adults) {
      adults = document.createElement('div');
      adults.id = 'livestockNurseryAdults';
      adults.setAttribute('data-ctrl-subtab', '');
      adults.setAttribute('aria-label', 'Adult Livestock');
      while (container.firstChild) adults.appendChild(container.firstChild);
      container.appendChild(adults);
    }
    container.setAttribute('data-ctrl-group', '');
    container.prepend(section);
  }

  function worldLivestockRowsById(container, records) {
    const rows = [...container.querySelectorAll('.farm-row.livestock-trait-row')]; // Used to bind a fresh FarmPanel render before Nursery rows are hidden.
    const taggedRows = rows.filter(row => row.dataset.nurseryWorldLivestockId); // Used to distinguish a repeat decoration from a fresh core render.
    if (!taggedRows.length && rows.length >= records.length) {
      records.forEach((entry, index) => {
        const row = rows[index]; // FarmPanel renders every world livestock row before any personal-Stable breeding rows.
        if (!row || entry?.id == null) return;
        row.dataset.nurseryWorldLivestockId = String(entry.id);
      });
    }
    const byId = new Map(); // Used by repeated decorations so row removal never shifts animal identity by array index.
    for (const row of rows) {
      const id = row.dataset.nurseryWorldLivestockId; // Only world rows receive this tag; Stable breeding rows stay untouched.
      if (id) byId.set(id, row);
    }
    return byId;
  }

  function decorateLivestockList() {
    const container = document.getElementById('farmLivestockList');
    if (!container) return;
    normalizeLifeStages();
    container.querySelector('#livestockNurserySection')?.remove();
    const records = currentLivestock();
    const rowById = worldLivestockRowsById(container, records); // Keeps each saved world animal paired to its own rendered row across repeated observer passes.
    records.forEach(entry => {
      const row = rowById.get(String(entry.id));
      if (!row) return;
      if (isBaby(entry)) {
        row.remove();
        return;
      }
    });
    renderBabyCompactList(container);
  }

  function decorateBuildingList() {
    const container = document.getElementById('farmBuildingsList');
    if (!container) return;
    for (const row of container.querySelectorAll('.farm-row')) {
      if (!/Nursery/i.test(row.textContent || '')) continue;
      const name = row.querySelector('.farm-row-name');
      if (name && !/free/i.test(name.textContent || '')) name.textContent = '🍼 Nursery (free · permanent)';
      for (const button of row.querySelectorAll('button')) {
        if (/demolish/i.test(button.textContent || '')) button.remove();
      }
    }
  }

  function decoratePanelNow() {
    if (panelDecorating || typeof document === 'undefined') return;
    // Farm panes stay mounted while closed. Explicit render hooks may queue
    // decoration in the background; defer the rebuild until the Farm is open.
    const menuOpen = document.getElementById('menuPanel')?.classList.contains('open');
    const farmPaneActive = document.getElementById('mpFarm')?.classList.contains('active');
    if (!menuOpen || !farmPaneActive) return;
    panelDecorating = true;
    panelObserver?.disconnect();
    try {
      ensureNurseryBuilding();
      decorateLivestockList();
      decorateBuildingList();
    } finally {
      panelDecorating = false;
      if (panelObserver && document.body) panelObserver.observe(document.getElementById('menuPanel') || document.body, { childList: true, subtree: true });
    }
  }

  function queuePanelDecoration() {
    if (panelDecorateQueued) return;
    panelDecorateQueued = true;
    queueMicrotask(() => {
      panelDecorateQueued = false;
      decoratePanelNow();
    });
  }

  function installPanelObserver() {
    if (panelObserver || typeof MutationObserver === 'undefined' || !document.body) return;
    panelObserver = new MutationObserver(records => {
      const lists = '#farmLivestockList, #farmBuildingsList'; // Only the core Farm lists and their replacements invalidate decoration.
      const relevant = records.some(record => {
        // Grid selection, async portraits, paging and select-stepper wrapping
        // own their DOM. Recreating it here loses focus and incubation choice.
        if (record.target?.closest?.('#livestockNurserySection')) return false;
        const changed = [...record.addedNodes, ...record.removedNodes]; // Includes detached list replacements as well as new rows.
        if (record.target?.closest?.(lists)) {
          return changed.some(node => !node.matches?.('#livestockNurserySection'));
        }
        return changed.some(node => node.matches?.(lists) || node.querySelector?.(lists));
      });
      if (relevant) queuePanelDecoration();
    });
    // Keep ancestor replacement detection, but unrelated menu updates must
    // never rebuild the Nursery while the player is navigating its actions.
    panelObserver.observe(document.getElementById('menuPanel') || document.body, { childList: true, subtree: true });
    queuePanelDecoration();
  }

  function farmMenuDebugSnapshot(records) {
    const container = typeof document !== 'undefined' ? document.getElementById('farmLivestockList') : null; // Used to compare persistent livestock with the currently rendered Farm rows.
    const rows = container ? [...container.querySelectorAll('.farm-row.livestock-trait-row')] : []; // Used to count world and personal-Stable rows separately.
    const renderedWorldIds = new Set(rows.map(row => row.dataset.nurseryWorldLivestockId).filter(Boolean)); // Used to expose any adult that is saved but missing from the Farm menu.
    const stable = panelDeps?.getStable?.() || []; // Used to verify personal-Stable breeding candidates independently of world livestock.
    const barnAssignments = {}; // Used to make the saved 4/4-style barn occupancy directly inspectable on mobile.
    for (const entry of records) {
      const barnId = entry.barnId || '(outdoors/nursery)'; // Used as the grouping key for the saved-state occupancy diagnostic.
      barnAssignments[barnId] = (barnAssignments[barnId] || 0) + 1;
    }
    return {
      savedWorldCount: records.length,
      savedAdultCount: records.filter(entry => !isBaby(entry)).length,
      savedBabyCount: records.filter(isBaby).length,
      renderedWorldIds: [...renderedWorldIds],
      missingRenderedAdults: records.filter(entry => !isBaby(entry) && !renderedWorldIds.has(String(entry.id))).map(entry => ({ id: entry.id, name: entry.name, kind: entry.kind, barnId: entry.barnId })),
      savedStableCount: stable.length,
      renderedStableBreedingRows: rows.filter(row => !row.dataset.nurseryWorldLivestockId).length,
      barnAssignments,
    };
  }

  function debugSnapshot() {
    const nursery = (buildingDeps?.getFarmBuildings?.() || []).find(isNurseryBuilding) || null;
    const records = currentLivestock(); // Reused across the new Farm-menu integrity diagnostics to avoid duplicate save parses.
    const babyRecords = records.filter(isBaby); // Reused for the snapshot's baby list/count.
    const adultRecords = records.filter(entry => !isBaby(entry)); // Reused for the snapshot's adult count.
    return {
      mostRecentChange: 'Experimental baby head-size slider warps authored head pixels with distance-faded neck and body transitions; 100% disables the effect.',
      nursery: nursery && { id: nursery.id, col: nursery.col, row: nursery.row, w: nursery.w, h: nursery.h, tier: nursery.tier },
      currentArea: currentArea(),
      babies: babyRecords.map(entry => ({ id: entry.id, name: entry.name, kind: entry.kind, size: entry.genotype?.sizeClass })),
      babyCount: babyRecords.length,
      farmBabyInventoryCollapsed,
      adults: adultRecords.length,
      adultCapacity: adultCapacity(),
      overCapacityBy: Math.max(0, adultRecords.length - adultCapacity()),
      farmMenu: farmMenuDebugSnapshot(records),
      babyArrival: window.AnimalBabyArrival?.debugSnapshot?.() || null, // Nursery Debug copies active/queued naming dialogs on mobile.
      visibleLimit: NURSERY_VISIBLE_LIMIT,
      visibleIds: [...swarmVisibleIds],
      babyScale: BABY_SCALE,
      babyHeadWarp: window.BabyAnimalHeadWarp?.debugSnapshot?.() || null, // Mobile diagnostics for missing head-frame metadata or failed image reads.
      speedMultiplier: BABY_SPEED_MULTIPLIER,
    };
  }

  function installHooks() {
    const animals = window.FarmAnimals;
    const buildings = window.FarmBuildings;
    const troughs = window.FarmTroughs;
    const panel = window.FarmPanel;
    if (!animals || !buildings || !troughs || !panel) return false;
    if (animals.__livestockNurseryRebuildInstalled) return true;
    animals.__livestockNurseryRebuildInstalled = true;

    // The barn renderer's private _pieceDef reads this exported object by
    // reference, so registering one new tier here is enough to let its existing
    // authored-piece loader render the 3x2 Nursery without modifying it.
    buildings.BARN_PIECES[NURSERY_TIER] = { ...NURSERY_PIECE_DEF };

    originalAnimalInit = animals.init;
    animals.init = function nurseryAnimalInit(injectedDeps) {
      animalDeps = injectedDeps;
      const result = originalAnimalInit.call(this, injectedDeps);
      normalizeLifeStages();
      return result;
    };

    originalBuildingInit = buildings.init;
    buildings.init = function nurseryBuildingInit(injectedDeps) {
      buildingDeps = injectedDeps;
      ensureNurseryTier();
      if (typeof injectedDeps.enterBuilding === 'function' && !injectedDeps.enterBuilding.__nurseryLoopWrapped) {
        const originalEnter = injectedDeps.enterBuilding;
        const wrappedEnter = function nurseryEnterBuilding(mapId, ...args) {
          const result = originalEnter.call(this, mapId, ...args);
          if (mapId === NURSERY_MAP_ID) startSwarmLoop();
          return result;
        };
        wrappedEnter.__nurseryLoopWrapped = true;
        injectedDeps.enterBuilding = wrappedEnter;
      }
      return originalBuildingInit.call(this, injectedDeps);
    };

    originalPanelInit = panel.init;
    panel.init = function nurseryPanelInit(injectedDeps) {
      panelDeps = injectedDeps;
      const result = originalPanelInit.call(this, injectedDeps);
      installPanelObserver();
      return result;
    };

    originalAddFromItem = animals.addFromItem;
    animals.addFromItem = function nurseryAddFromItem(itemKey, ...args) {
      const before = new Set(currentLivestock().map(entry => entry.id));
      const result = originalAddFromItem.call(this, itemKey, ...args);
      if (!result?.ok) return result;
      const list = currentLivestock();
      const entry = result.entry || list.find(item => !before.has(item.id));
      if (entry) {
        entry.lifeStage = 'baby';
        entry.barnId = null;
        entry.troughIndex = null;
        entry.assignedVatId = null;
        animalDeps.saveWorldLivestock?.(list);
      }
      ensureNurseryBuilding();
      if (entry) window.AnimalBabyArrival?.requestName?.(entry, {
        scope: 'nursery',
        commit: name => {
          const records = currentLivestock(); // Re-read the world-scoped Nursery state before changing a name.
          const target = records.find(record => record.id === entry.id); // No edits to stale records after world switches.
          if (!target) return false;
          target.name = name;
          animalDeps?.saveWorldLivestock?.(records);
          return true;
        },
        refresh: () => { window.FarmPanel?.render?.(); queuePanelDecoration(); },
      });
      queuePanelDecoration();
      return { ...result, entry, message: `${entry?.name || 'The baby'} moved into the Nursery and will stay a baby until you choose Grow Up.` };
    };

    originalAssignToBarn = animals.assignToBarn;
    animals.assignToBarn = function nurseryAssignToBarn(livestockId, barnId, ...args) {
      normalizeLifeStages();
      const entry = currentLivestock().find(item => item.id === livestockId);
      if (entry && isBaby(entry)) return { ok: false, message: 'Nursery babies can only enter adult housing through Grow Up.' };
      const target = (buildingDeps?.getFarmBuildings?.() || []).find(barn => barn.id === barnId);
      if (isNurseryBuilding(target) || barnId === NURSERY_ID) return { ok: false, message: 'Adults cannot be put back into the Nursery.' };
      return originalAssignToBarn.call(this, livestockId, barnId, ...args);
    };

    animals.unassignFromBarn = function nurseryUnassignFromBarn(livestockId) {
      return unassignAdultFromBarn(livestockId);
    };

    originalRespawnWorldLivestock = animals.respawnWorldLivestock;
    animals.respawnWorldLivestock = function nurseryRespawnWorldLivestock(...args) {
      ensureNurseryBuilding();
      normalizeLifeStages();
      const list = currentLivestock();
      let moved = false;
      const outdoors = list.filter(entry => !isBaby(entry) && entry.barnId == null);
      const nursery = ensureNurseryBuilding();
      for (const entry of outdoors) {
        if (!window.FarmAnimals.canSpawnAt(entry.col, entry.row)) {
          const spot = window.FarmBuildings?.findOpenTileNear?.(nursery);
          if (spot) { entry.col = spot.col; entry.row = spot.row; moved = true; }
        }
        delete entry.barnId;
      }
      try {
        return originalRespawnWorldLivestock.apply(this, args);
      } finally {
        outdoors.forEach(entry => { entry.barnId = null; });
        if (moved) animalDeps.saveWorldLivestock?.(list);
      }
    };

    originalTickResources = animals.tickResources;
    animals.tickResources = function nurseryTickResources(...args) {
      return withOutdoorAdultSentinel(originalTickResources, args);
    };

    originalTickHearts = animals.tickHearts;
    animals.tickHearts = function nurseryTickHearts(...args) {
      return withOutdoorAdultSentinel(originalTickHearts, args);
    };

    originalResolveBreedingParent = animals.resolveBreedingParent;
    animals.resolveBreedingParent = function nurseryResolveBreedingParent(ref, worldLivestock, stableCache) {
      const parent = originalResolveBreedingParent.call(this, ref, worldLivestock, stableCache);
      if (ref?.source === 'world' && parent && isBaby(parent)) return null;
      return parent;
    };

    originalTickBreedingProgress = animals.tickBreedingProgress;
    animals.tickBreedingProgress = function nurseryTickBreedingProgress(...args) {
      normalizeLifeStages();
      sanitizeBreedingPairs();
      const before = new Set(currentLivestock().map(entry => entry.id));
      const savedToast = animalDeps.showToast;
      if (typeof savedToast === 'function') {
        animalDeps.showToast = (message, ok) => savedToast(
          String(message).replace(/It's waiting in stasis until you assign it to a barn\./i, 'It is safe in the Nursery until you choose Grow Up.'), ok);
      }
      try {
        return originalTickBreedingProgress.apply(this, args);
      } finally {
        animalDeps.showToast = savedToast;
        const list = currentLivestock();
        let changed = false;
        for (const entry of list) {
          if (before.has(entry.id)) continue;
          entry.lifeStage = 'baby';
          entry.barnId = null;
          entry.troughIndex = null;
          entry.assignedVatId = null;
          changed = true;
        }
        if (changed) {
          animalDeps.saveWorldLivestock?.(list);
          for (const baby of list) {
            if (before.has(baby.id) || !isBaby(baby)) continue;
            window.AnimalBabyArrival?.requestName?.(baby, {
              scope: 'nursery',
              commit: name => {
                const records = currentLivestock(); // Fresh world records, not the gestation tick's temporary array.
                const target = records.find(record => record.id === baby.id); // Newborn must still exist when named.
                if (!target) return false;
                target.name = name;
                animalDeps?.saveWorldLivestock?.(records);
                return true;
              },
              refresh: () => { window.FarmPanel?.render?.(); queuePanelDecoration(); },
            });
          }
        }
        queuePanelDecoration();
      }
    };

    originalSpawnBuildingEntry = buildings.spawnEntry;
    buildings.spawnEntry = function nurserySpawnBuildingEntry(entry, ...args) {
      if (isNurseryBuilding(entry)) {
        entry.id = NURSERY_ID;
        entry.nursery = true;
        entry.protected = true;
        entry.tier = NURSERY_TIER;
      }
      const result = originalSpawnBuildingEntry.call(this, entry, ...args);
      if (isNurseryBuilding(entry)) patchNurseryWorldObject(entry);
      return result;
    };

    originalDemolishBuilding = buildings.demolish;
    buildings.demolish = function nurseryDemolishBuilding(id, ...args) {
      const entry = (buildingDeps?.getFarmBuildings?.() || []).find(building => building.id === id);
      if (isNurseryBuilding(entry) || id === NURSERY_ID) {
        return { ok: false, message: 'The Nursery comes with the farm and cannot be demolished. You can move it instead.' };
      }
      const occupants = currentLivestock().filter(animal => animal.barnId === id).map(animal => animal.id);
      occupants.forEach(livestockId => window.FarmAnimals.unassignFromBarn(livestockId));
      const result = originalDemolishBuilding.call(this, id, ...args);
      if (result?.ok && occupants.length) {
        result.message = 'Barn demolished. Its adults are now roaming outside and will lose happiness nightly until housed.';
      }
      queuePanelDecoration();
      return result;
    };

    originalSynthesizeBarnInterior = troughs.synthesizeBarnInteriorMapData;
    troughs.synthesizeBarnInteriorMapData = function nurserySynthesizeBarnInterior(mapId, ...args) {
      if (mapId === NURSERY_MAP_ID) {
        startSwarmLoop();
        return nurseryInteriorMap();
      }
      return originalSynthesizeBarnInterior.call(this, mapId, ...args);
    };

    originalPanelRender = panel.render;
    panel.render = function nurseryPanelRender(...args) {
      ensureNurseryBuilding();
      normalizeLifeStages();
      const result = originalPanelRender.apply(this, args);
      queuePanelDecoration();
      return result;
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installPanelObserver, { once: true });
    else installPanelObserver();
    return true;
  }

  window.LivestockNursery = {
    install: installHooks,
    ensureBuilding: ensureNurseryBuilding,
    growBaby,
    isBaby,
    adultCount,
    adultCapacity,
    rerollSwarm,
    toggleFarmInventory,
    debugSnapshot,
    constants: {
      NURSERY_ID, NURSERY_MAP_ID, NURSERY_VISIBLE_LIMIT,
      BABY_SCALE, BABY_SPEED_MULTIPLIER, TURN_MIN_SEC, TURN_MAX_SEC,
      HOP_MIN_HZ, HOP_MAX_HZ,
    },
  };
  window.__nurseryDebug = {
    snapshot: debugSnapshot,
    reroll: rerollSwarm,
    ensureBuilding: ensureNurseryBuilding,
  };

  installHooks();
})();
