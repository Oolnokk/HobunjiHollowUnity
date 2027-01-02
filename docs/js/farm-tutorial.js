// Guided first homestead quest. QuestProgressStore owns the durable member record;
// the farm, inventory, opening story and shipping owners remain the gameplay authorities.
(() => {
  'use strict';
  const ID = 'farm_first_homestead'; // Stable quest key, also used for old-save migration.
  const TITLE = 'Your First Homestead';
  const EGG_KEYS = ['uumkaoiiEgg', 'uumkaoiiCrate']; // Both supported livestock item identities.
  const SEASON_SEEDS = { Deadgrass: 'needlegrainSeeds', Stormtide: 'ongyumsSeeds', Coldmuck: 'heftrootSeeds', Longpour: 'ongyumsSeeds' }; // Recommendations, not invented season restrictions.
  const STEPS = ['entrance', 'seeds', 'egg', 'trench', 'till', 'plant', 'inspectWater', 'mulch', 'raise', 'release', 'tonic', 'grow', 'harvest', 'fodder', 'fill', 'pet', 'waitDew', 'digDew', 'ship'];
  let deps = null; // Live local owner's inventory, grid and persistence APIs injected by game.js.
  let lastSync = -Infinity; // One-second state reconciliation, never a per-frame farm scan.
  let cached = null; // Read-only HUD/Quest Log objective; recomputed with progression.
  let restoredState = null; // Identity of the authoritative store, reset on reload/quick-save restores.
  let profileKey = ''; // Prevents temporary event evidence crossing member/world switches.
  let evidence = {}; // Successful action evidence retained until the canonical member save accepts it.
  let compass = null; // Cached target derived at the tutorial's one-second cadence.
  let guideInfo = null; // Current semantic control targets; no additional game-state reads for UI.
  let nextBarnAttempt = -Infinity; // A blocked farm gets a low-frequency retry, not a scan on every frame.
  let barnError = null; // The grow objective explains a pending free barn instead of asking for a paid one.
  let lastError = null; // Mobile diagnostic for failed quest saves or state reads.
  const store = () => window.QuestProgressStore;
  const record = () => store()?.getState(ID);
  const active = () => record()?.status === 'active';
  const count = (inventory, key) => Number(inventory?.[key]) || 0;
  const hasEgg = inventory => EGG_KEYS.some(key => count(inventory, key) > 0);
  const isBaby = animal => window.LivestockNursery?.isBaby?.(animal) ?? animal?.lifeStage === 'baby';
  const isUumkaoii = animal => animal?.kind === 'uumkaoii';
  const currentProfile = () => window.__hobunjiPlayerProfile;
  const ready = () => !!deps && window.__hobunjiGameStarted === true && currentProfile()?.isWorldOwner === true
    && !window.__hobunjiCutscenePreview && !window.__hobunjiPrecreatorArena && !window.CoopWorld?.isGuest?.();
  function init(injectedDeps) {
    deps = injectedDeps;
    window.HobunjiActivityEvents?.on?.(onActivity);
  }

  function scanFarm() {
    const grid = deps.getGrid(); // Farm grid even while the player is elsewhere.
    const { minCol = 0, cols = 0, rows = 0 } = window.FarmExpansion?.bounds || {};
    const types = deps.tileTypes;
    const result = { trench: false, tilled: false, planted: false, crop: false, raised: false, dew: null };
    for (let r = 0; r < rows; r++) for (let c = minCol; c < cols; c++) {
      const tile = grid[r]?.[c];
      if (!tile) continue;
      if (tile.dewPile && !result.dew) result.dew = { col: c, row: r, key: window.ItemProcessing?.dewItemKey?.(tile.dewPile) || tile.dewPile + 'Dew' };
      if (tile.type === types.TRENCH) result.trench = true;
      if (tile.type === types.RAISED) result.raised = true;
      if (tile.crop) result.crop = true; // Any growing crop proves this farm already has seeds in the ground.
      const adjacent = () => [[c-1,r],[c+1,r],[c,r-1],[c,r+1]].some(([x,y]) => grid[y]?.[x]?.type === types.TRENCH);
      if (tile.type === types.TILLED && adjacent()) result.tilled = true;
      if (tile.crop && (tile.type === types.TILLED || tile.type === types.RAISED) && adjacent()) result.planted = true;
    }
    return result;
  }
  function ensureSupplies(snap, now) {
    const stock = snap.storage;
    const marker = '__farmTutorialSuppliesV1'; // World-scoped, saved together with the actual stock.
    const barnMarker = '__farmTutorialBarnV1'; // Mark only after a completed barn exists in the durable layout.
    const next = { ...stock };
    if (!stock[marker]) {
      next[marker] = 1;
      if (!snap.seedKeys.some(key => count(snap.inventory, key) || count(stock, key))) next[snap.seedKey] = 6;
      if (!hasEgg(snap.inventory) && !hasEgg(stock) && !snap.animal) next.uumkaoiiEgg = 1;
      if (!count(snap.inventory, 'growthTonic') && !count(stock, 'growthTonic') && (!snap.animal || isBaby(snap.animal))) next.growthTonic = 1;
    }
    if (!stock[barnMarker] && now >= nextBarnAttempt) {
      nextBarnAttempt = now + 10000;
      const result = deps.ensureBarn?.(); // Deterministic grant; a successful layout survives a failed stock-marker write.
      barnError = result?.ok ? null : result?.message || 'Free Little Barn pending.';
      if (result?.ok) next[barnMarker] = 1;
      if (result?.created) deps.showToast?.('Your free Little Barn is ready!', true);
    }
    return stock[marker] === next[marker] && stock[barnMarker] === next[barnMarker] || deps.saveStorage(next) === true;
  }

  function snapshot(step, progress) {
    const inventory = deps.inventory;
    const livestock = (deps.loadLivestock() || []).filter(isUumkaoii);
    const animal = livestock.find(entry => entry.id === progress.animalId) || livestock.find(entry => !isBaby(entry) && entry.barnId) || livestock[0] || null;
    const barn = animal?.barnId ? deps.getBuildings().find(b => b.id === animal.barnId && b.kind === 'barn' && b.stage === 'built') : null;
    const trough = barn && animal.troughIndex != null ? barn.troughs?.[animal.troughIndex] : null;
    const seedKeys = Object.values(deps.cropData).map(c => c.seedKey);
    const recommended = SEASON_SEEDS[window.CalendarSystem?.currentSeason?.()?.name] || SEASON_SEEDS.Deadgrass;
    const storage = deps.loadStorage() || {};
    const seedKey = count(inventory, recommended) || count(storage, recommended) ? recommended : seedKeys.find(k => count(inventory, k) || count(storage, k)) || recommended;
    const cropKeys = Object.values(deps.cropData).map(c => c.cropKey);
    return { inventory, livestock, animal, barn, trough, seedKeys, seedKey, storage,
      seedLabel: deps.itemDefs[seedKey]?.label || seedKey, cropKeys,
      farm: ['seeds','inspectWater','trench','till','plant','raise','waitDew','digDew'].includes(step) ? scanFarm() : null,
      tour: window.OpeningStoryCutscene?.hasCompletedFarmTour?.(currentProfile()) === true,
      room: (window.LivestockNursery?.adultCount?.() || 0) < (window.LivestockNursery?.adultCapacity?.() || 0),
      day: deps.getDay(),  };
  }
  function passes(step, snap, p) {
    const { inventory: bag, animal, barn, trough, farm } = snap;
    switch (step) {
      case 'entrance': return snap.tour;
      case 'seeds': return snap.seedKeys.some(k => count(bag, k) > 0) || farm.crop;
      case 'egg': return hasEgg(bag) || !!animal;
      case 'trench': return farm.trench;
      case 'till': return farm.tilled || farm.planted;
      case 'plant': return farm.planted;
      case 'inspectWater': return !!evidence.waterInspected;
      case 'mulch': return !!evidence.mulch;
      case 'raise': return farm.raised;
      case 'release': return !!animal;
      case 'tonic': return !!animal && (!isBaby(animal) || count(bag, 'growthTonic') > 0);
      case 'grow': return !!animal && !isBaby(animal) && !!barn;
      case 'harvest': return !!evidence.harvest || snap.cropKeys.some(k => count(bag, k) > 0 || count(snap.storage, k) > 0);
      case 'fodder': return !!evidence.fodder; // Having the ranch's free fodder is not the lesson about producing it.
      case 'fill': return (trough?.slots?.filter(key => key === 'plantFodder')?.length || 0) >= 2;
      case 'pet': return !!animal && (evidence.petted === animal.id || animal.lastPettedDay === snap.day);
      case 'waitDew': return !!farm.dew || !!evidence.dug;
      case 'digDew': return !!evidence.dug;
      case 'ship': return !!evidence.shipped;
      default: return false;
    }
  }
  function label(step, s, p) {
    const animal = s.animal?.name || "your Uumkao'ii";
    const storageHas = key => count(s.storage, key) > 0;
    switch (step) {
      case 'entrance': return ['Meet Spearhead at the farm entrance (south side of town).', 'Follow him to the farm and finish his introduction.'];
      case 'seeds': return [storageHas(s.seedKey) ? 'Take ' + s.seedLabel + ' from Farm → Storage.' : 'Get seeds suited to the current weather from the general store or Farm Storage.', 'All base crops can grow in any season if their water needs are met. The highlighted seed is a recommendation.'];
      case 'egg': return [EGG_KEYS.some(storageHas) ? "Take the Uumkao'ii egg or crate from Farm → Storage." : "Obtain a fertile Uumkao'ii egg or crate.", 'A fertile egg can be taken from a wild nest; it becomes a Nursery baby when added to livestock.'];
      case 'trench': return ['Equip the shovel and dig a trench on clear farm ground.', 'Hold Dig until the trench is complete. Trenches collect and route water; connect them to water sources or a rainwater silo.'];
      case 'till': return ['Equip the hoe and Till a tile directly beside the trench.', 'Cardinal neighbors (not diagonals) count. Crops beside ditches grow better when the variety needs a ditch.'];
      case 'plant': return ['Equip a seed and plant it in the prepared soil beside a trench.', 'Check the seed’s ideal water range. The Farm Map’s Water layer and tile inspection show moisture and crop stress.'];
      case 'inspectWater': return [s.farm?.crop ? 'Open Farm → Overview → Water, then select your planted crop.' : 'Plant a crop again, then open Farm → Overview → Water and select it.', 'The water percentage should be within the crop’s ideal range. The map shows wet and dry tiles; check crop stress before extending a trench or switching to raised soil.'];
      case 'mulch': return ['Cut weeds or shrubs for Mulch, an organic material (not a soil cover).', 'Mulch is an organic clearing by-product, not a soil cover you apply. Compost fertilizer is separate: compost suitable foods in a compost bin and use Fertilize planted crops for 25% faster growth.'];
      case 'raise': return ['Use the shovel’s Raise action to make a higher, better-drained planting bed.', 'Raised soil is plantable at a higher elevation and drains more readily. Mulch from clearing vegetation is a material, not soil cover; compost food in a compost bin for fertilizer.'];
      case 'release': return [!hasEgg(s.inventory) ? "Get a Uumkao'ii egg or crate from storage or a wild nest." : "Open Farm → Animals and Add Livestock: choose the Uumkao'ii egg or crate.", 'This creates a baby in the Nursery. Do not add it to your personal Stable.'];
      case 'tonic': return [storageHas('growthTonic') ? 'Take a Growth Tonic from Farm → Storage.' : 'Obtain a Growth Tonic to instantly mature the Nursery baby.', 'Growth Tonics are consumed when Grow Up succeeds.'];
      case 'grow': return [!s.animal ? "Add a Uumkao'ii to the Nursery first." : isBaby(s.animal) && !count(s.inventory, 'growthTonic') ? 'Get a Growth Tonic first.' : !s.room && !s.barn ? (!s.storage.__farmTutorialBarnV1 ? barnError || 'Your free Little Barn is being prepared.' : 'Build or upgrade a barn with a free stall.') : isBaby(s.animal) ? 'In Farm → Animals → Nursery, select ' + animal + ' and Grow Up.' : 'Assign ' + animal + ' to a built barn with a free stall.', 'Grow Up uses one tonic and automatically assigns the adult to an available barn and trough. Use Manage to change its assignment.'];
      case 'harvest': return ['Wait for a crop to ripen, then harvest it for fodder.', 'Water fit controls growth each day. Inspect crop stress in the Farm Map and use Sleep/Wait to pass time.'];
      case 'fodder': return ['Grind crops into Plant Fodder at a barn Feed Grinder or Fodder Mill.', 'Hold harvested crops at the grinder and Grind twice for two meals, or queue crops in the Fodder Mill and collect the batch. Starter fodder alone does not complete this lesson.'];
      case 'fill': return [!s.barn ? 'Assign ' + animal + ' to a barn first.' : !s.trough ? 'Assign ' + animal + ' a trough from Farm → Animals → Manage.' : !count(s.inventory, 'plantFodder') ? 'Take Plant Fodder from storage or make some more.' : 'Fill ' + animal + '’s assigned trough with at least 2 Plant Fodder (ideally all 7 slots).', 'Use the trough’s Fill or Fill assigned troughs action. Each filled slot supplies one meal.'];
      case 'pet': return ['Approach ' + animal + ' on the farm and Pet it.', 'Feeding and petting help keep livestock happy and productive.'];
      case 'waitDew': return [s.animal?.assignedVatId ? 'In Farm → Animals, unassign ' + animal + ' from its dew vat so it drops dew on the ground.' : !s.barn ? 'House an adult Uumkao’ii in a barn so it can produce dew.' : !s.trough?.slots?.some(key => key === 'plantFodder') && !s.animal?.dewReady ? 'Refill the assigned trough, then wait for the Uumkao’ii to drop dew.' : 'Wait for the fed Uumkao’ii to drop a dew pile on the farm.', 'Keep its trough stocked. Sleep or wait through days; dew is dropped on open ground when the animal moves.'];
      case 'digDew': return [s.farm?.dew ? 'Dig up the dew at farm tile ' + s.farm.dew.col + ', ' + s.farm.dew.row + ' with the shovel.' : 'Find a dew pile on the farm and dig it up.', 'Farm → Production → Dew Piles lists the current locations. Hold Dig until collection finishes.'];
      case 'ship': return [!count(s.inventory, p.dewKey) ? 'Retrieve the collected dew from storage, or dig up another dew pile, then ship it.' : 'Open the Shipping Box, select the collected dew and Ship it.', 'Deposited goods are sold at the midnight cutoff. Shipping unlike storing earns money.'];
      default: return ['', ''];
    }
  }
  function save(step, p, snap) {
    const [objective, detail] = label(step, snap, p);
    const status = step ? 'active' : 'completed';
    const patch = { kind: 'story', provider: 'farmTutorial', icon: '🌱', title: TITLE, npcName: 'Spearhead',
      ...p, evidence: { ...evidence }, step: step || 'complete', objective: objective || 'Your first homestead is established.', detail,
      ...(snap.animal ? { animalId: snap.animal.id } : {}) };
    if (!store().setStatus(ID, status, patch)) { lastError = 'Quest save was rejected; will retry.'; return false; }
    lastError = null;
    cached = step ? { active: true, objective, detail, statusText: 'Step ' + (STEPS.indexOf(step) + 1) + ' of ' + STEPS.length, step } : null;
    if (!step) deps.showToast?.('Quest complete: ' + TITLE, true);
    return true;
  }

  function reconcile(now = performance.now(), force = false) {
    if (!force && now - lastSync < 1000) return;
    lastSync = now;
    if (!ready()) { cached = null; guideInfo = null; compass = null; return; }
    const profile = currentProfile();
    const key = profile.worldId + ':' + profile.characterId;
    if (profileKey !== key || restoredState !== store()?.snapshot()) { profileKey = key; restoredState = store()?.snapshot(); evidence = {}; cached = null; guideInfo = null; compass = null; nextBarnAttempt = -Infinity; barnError = null; }
    const story = window.OpeningStoryCutscene;
    if (!story || story.isRunning?.() || story.readProgress(profile) !== 'complete') { compass = null; return; }
    const rec = record();
    if (rec?.status === 'completed') { cached = null; guideInfo = null; compass = null; return; }
    const p = { ...(rec?.progress || {}), evidence: { ...(rec?.progress?.evidence || {}), ...evidence } };
    evidence = p.evidence;
    let index = rec?.status === 'active' ? Math.max(0, STEPS.indexOf(p.step)) : 0;
    let step = STEPS[index];
    let snap = snapshot(step, p);
    if (snap.tour && (!snap.storage.__farmTutorialSuppliesV1 || !snap.storage.__farmTutorialBarnV1)) {
      if (!ensureSupplies(snap, now)) { lastError = 'Unable to save tutorial supplies; will retry.'; return; }
      snap = snapshot(step, p);
    }
    // Old saves start with their existing real achievements, not a reset/replay.
    while (step && passes(step, snap, p)) {
      if (snap.animal) p.animalId = snap.animal.id;
      if (step === 'waitDew' && snap.farm?.dew) p.dewKey = snap.farm.dew.key;
      step = STEPS[++index];
      if (step) snap = snapshot(step, p);
    }
    if (evidence.dug) p.dewKey = evidence.dug;
    const changed = rec?.status !== 'active' || rec.progress.step !== step || (snap.animal && rec.progress.animalId !== snap.animal.id) || JSON.stringify(rec.progress.evidence || {}) !== JSON.stringify(evidence);
    guideInfo = step ? { step, seedKey: snap.seedKey, seedKeys: snap.seedKeys, animalId: snap.animal?.id,
      baby: isBaby(snap.animal), room: snap.room, dewKey: p.dewKey, hasTonic: count(snap.inventory, 'growthTonic') > 0,
      hasFodder: count(snap.inventory, 'plantFodder') > 0 } : null;
    const point = step === 'entrance' ? deps.getFarmEntrance?.() : step === 'digDew' ? snap.farm?.dew
      : step === 'fill' ? snap.barn : step === 'ship' ? deps.getShipping?.() : null;
    const col = point?.col ?? point?.c, row = point?.row ?? point?.r;
    compass = Number.isFinite(col) && Number.isFinite(row) ? {
      id: 'farmTutorial:' + step, areaId: step === 'entrance' ? 'town' : 'farm', source: 'farm-tutorial',
      label: step === 'entrance' ? 'Meet Spearhead' : step === 'digDew' ? 'Dew pile' : step === 'fill' ? 'Barn trough' : 'Shipping Box',
      col, row, symbol: '◆', color: '#ffe25e', priority: 0,
    } : null;
    if (changed) { if (!save(step, p, snap)) { guideInfo = null; compass = null; } }
    else {
      const [objective, detail] = label(step, snap, p);
      cached = { active: true, objective, detail, statusText: 'Step ' + (index + 1) + ' of ' + STEPS.length, step };
    }
  }

  function sync(now = performance.now(), force = false) {
    try { reconcile(now, force); }
    catch (error) { lastError = String(error?.message || error); }
  }

  function onActivity(event) {
    if (!ready() || !active() || profileKey !== currentProfile().worldId + ':' + currentProfile().characterId) return;
    const p = record().progress;
    const type = event.type;
    if (type === 'farm_water_inspected' && event.crop) evidence.waterInspected = true;
    else if (type === 'farm_mulch_gathered' && event.amount > 0) evidence.mulch = true;
    else if (type === 'crop_harvested' && event.area === 'farm') evidence.harvest = true;
    else if (type === 'farm_fodder_produced' && event.amount > 0) evidence.fodder = true;
    else if (type === 'farm_trough_filled' && event.itemKey === 'plantFodder' && event.livestockId === p.animalId) evidence.fed = event.livestockId;
    else if (type === 'animal_petted' && event.farm && event.kind === 'uumkaoii' && event.livestockId === p.animalId) evidence.petted = event.livestockId;
    else if (type === 'farm_dew_dug' && event.itemKey && ['waitDew','digDew','ship'].includes(p.step)) evidence.dug = event.itemKey;
    else if (type === 'farm_item_shipped' && event.amount > 0 && event.itemKey === (evidence.dug || p.dewKey) && p.step === 'ship') evidence.shipped = true;
    else return;
    // The owner completes the original action/save first; reconcile from the real resulting state.
    queueMicrotask(() => sync(performance.now(), true));
  }
  // The UI has its own temporary emphasis layer, not a replacement for the
  // controls' native permissions/disabled state. In particular never lock the
  // entire inventory, menu navigation, Close/Back, or any world action.
  const decorated = new Map(); // Previous aria-disabled values for scoped controls we temporarily gate.
  let guideStyle = false; // Single stylesheet, shared with all dynamically rebuilt menu rows.
  const visible = el => !!el?.isConnected && !el.closest('[hidden],.ctrl-nav-subtab-hidden,#menuPanel:not(.open)') && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  function ownDisabled(el) {
    return !!el.disabled || (decorated.get(el)?.dim ? decorated.get(el).aria === 'true' : el.getAttribute('aria-disabled') === 'true');
  }
  function applyGuide(el, dim) {
    const previous = decorated.get(el);
    if (previous?.dim === dim) return;
    if (previous) removeGuide(el, previous);
    const aria = el.getAttribute('aria-disabled');
    decorated.set(el, { dim, aria });
    el.classList.add(dim ? 'farm-guide-dim' : 'farm-guide-glow');
    if (dim) el.setAttribute('aria-disabled', 'true');
  }
  function removeGuide(el, old) {
    el.classList.remove(old.dim ? 'farm-guide-dim' : 'farm-guide-glow');
    if (old.dim && el.getAttribute('aria-disabled') === 'true') {
      if (old.aria === null) el.removeAttribute('aria-disabled');
      else el.setAttribute('aria-disabled', old.aria);
    }
    decorated.delete(el);
  }
  function guide() {
    if (typeof document === 'undefined') return;
    const wanted = new Map(); // Each pass reconciles only changed controls.
    const info = guideInfo;
    const highlight = el => { if (visible(el) && !ownDisabled(el)) wanted.set(el, false); };
    const all = selector => Array.from(document.querySelectorAll(selector)).filter(visible);
    const scope = (selector, match, gate = true) => {
      const items = all(selector);
      const good = items.filter(el => match(el) && !ownDisabled(el));
      if (!good.length) return; // A filtered/missing item must never leave a menu in an unusable state.
      good.forEach(highlight);
      if (gate) items.filter(el => !match(el) && !ownDisabled(el)).forEach(el => wanted.set(el, true));
    };
    if (ready() && active() && info && !isPaused() && !window.OpeningStoryCutscene?.isRunning?.()) {
      const step = info.step;
      const storageStep = ['seeds', 'egg', 'tonic'].includes(step) || (step === 'fill' && !info.hasFodder) || (step === 'grow' && info.baby && !info.hasTonic);
      if (storageStep) {
        const keys = step === 'seeds' ? [info.seedKey] : step === 'egg' ? EGG_KEYS : step === 'fill' ? ['plantFodder'] : ['growthTonic'];
        scope('#farmStorageBody button', el => {
          try { const [side,key] = JSON.parse(el.dataset.farmStorageAction); return side === 'storage' && keys.includes(key); } catch (_) { return false; }
        });
      }
      if (step === 'release') {
        scope('#farmAddLivestockPicker button[data-farm-guide-item]', el => EGG_KEYS.includes(el.dataset.farmGuideItem));
        if (!all('#farmAddLivestockPicker button[data-farm-guide-item]').length) highlight(document.getElementById('farmAddLivestockBtn'));
      }
      if (step === 'grow' && info.animalId && (!info.baby || info.room && info.hasTonic)) {
        const cards = all('#livestockNurserySection .nursery-grid-card');
        const card = cards.find(el => el.dataset.key === info.animalId);
        if (card) {
          scope('#livestockNurserySection .nursery-grid-card', el => el === card);
          if (card.getAttribute('aria-selected') === 'true') scope('#livestockNurserySection button[data-nursery-action="grow"],#livestockNurserySection button[data-nursery-action="sell"],#livestockNurserySection button[data-nursery-action="rename"]', el => el.dataset.nurseryAction === 'grow');
        }
        // An older adult with no barn uses the normal roster Manage and housing controls.
        const manage = document.getElementById('farmManage_' + info.animalId);
        highlight(manage);
        scope('#farmLivestockList button[id^="farmBarn_"]', el => el.id.startsWith('farmBarn_' + info.animalId + '_') && !el.id.endsWith('_none'));
      }
      if (storageStep || ['release','grow','inspectWater'].includes(step)) {
        highlight(document.querySelector('[data-mpanel="farm"]'));
        highlight(document.querySelector('[data-menu-section-id="' + (storageStep ? 'farmSectionStorage' : step === 'inspectWater' ? 'farmSectionLayout' : 'farmSectionLivestock') + '"]'));
        if (step === 'grow') highlight(document.querySelector('[data-menu-section-id="' + (info.baby ? 'livestockNurserySection' : 'farmSectionLivestock') + '"]'));
        if (!visible(document.getElementById('menuPanel'))) highlight(document.getElementById('menuBtn'));
      }
      if (step === 'inspectWater') {
        const water = document.querySelector('#farmGlanceLayers [data-farm-layer="water"]');
        if (water?.getAttribute('aria-pressed') !== 'true') scope('#farmGlanceLayers button[data-farm-layer]', el => el === water);
        else {
          highlight(document.getElementById('farmGlanceCanvas'));
          all('#farmGlanceLayers button[data-farm-step]').forEach(highlight);
        }
      }
      if (step === 'fodder') {
        ['farmPageProduction', 'farmSectionProductionBuildings'].forEach(id => highlight(document.querySelector('[data-menu-section-id="' + id + '"]')));
        scope('#farmProductionBuildingList button[data-farm-guide-production]', el => el.dataset.farmGuideProduction === 'grindingFeed');
        scope('#farmProductionModal[data-farm-guide-production="grindingFeed"] button:not([data-ctrl-cancel])', el => ['queue','collect'].includes(el.dataset.farmGuideAction));
        all('#farmProductionModal[data-farm-guide-production="grindingFeed"] select').forEach(highlight);
      }
      if (step === 'fill') {
        scope('#troughPanelOverlay button[data-farm-guide-item],#troughTakeAll,#troughFillBarn,#troughPanelSlotList button', el => el.id === 'troughFillBarn' || el.dataset.farmGuideItem === 'plantFodder');
      }
      if (step === 'ship' && info.dewKey) {
        scope('#shipLeftGrid .ship-slot,#shipRightGrid .ship-slot', el => el.closest('#shipLeftGrid') && el.dataset.key === info.dewKey);
        const selected = all('#shipLeftGrid .ship-slot.selected').find(el => el.dataset.key === info.dewKey);
        if (selected) all('#shipTransferOne,#shipTransferHalf,#shipTransferStack').forEach(highlight);
        else if (all('#shipLeftGrid .ship-slot').some(el => el.dataset.key === info.dewKey))
          all('#shipTransferOne,#shipTransferHalf,#shipTransferStack').filter(el => !ownDisabled(el)).forEach(el => wanted.set(el, true));
      }
      // World-action and held-item arches are contextual and share combat/input
      // owners. Emphasize relevant options without disabling normal controls.
      const actions = { trench: /^dig$/, till: /^till$/, plant: /^plant_/, mulch: /^(cut|slash|chop|hack)$/,
        raise: /^raise$/, harvest: /^harvest$/, pet: /^obj_pet_/, digDew: /^dig$/, fill: /^obj_.*trough/i, ship: /^obj_(open_shipping|show_bin|deposit)$/i, fodder: /^obj_(feed_grind|.*process|farmproduction)/i };
      const action = actions[step];
      if (action) all('.abt[data-action]').filter(el => action.test(el.dataset.action)).forEach(highlight);
      const tool = { trench: 'shovel', till: 'hoe', mulch: 'machete', raise: 'shovel', digDew: 'shovel' }[step];
      if (tool || step === 'plant') {
        const entries = all('.arc-slot[data-item-key]');
        entries.filter(el => tool ? el.dataset.itemKey === tool || el.dataset.itemKey.startsWith(tool + '_') : info.seedKeys.includes(el.dataset.itemKey)).forEach(highlight);
        if (![...wanted.keys()].some(el => el.matches('.abt[data-action]')) && !entries.length) highlight(document.getElementById('toolBtn'));
      }
    }
    if (!guideStyle && wanted.size) {
      const style = document.createElement('style');
      style.textContent = '.farm-guide-glow{outline:2px solid #ffe25e!important;outline-offset:2px;animation:farmGuidePulse 1.25s ease-in-out infinite!important;} .farm-guide-dim{filter:grayscale(1)!important;opacity:.35!important;cursor:not-allowed!important;} @keyframes farmGuidePulse{0%,100%{box-shadow:0 0 4px #ffe25e80;}50%{box-shadow:0 0 14px 3px #ffe25edb;}} @media(prefers-reduced-motion:reduce){.farm-guide-glow{animation:none!important;box-shadow:0 0 8px #ffe25e;}}';
      document.head.appendChild(style);
      // Shared click capture also stops controller-generated clicks. Native
      // controller navigation excludes aria-disabled controls already.
      window.addEventListener('click', event => {
        if (event.target?.closest?.('.farm-guide-dim')) { event.preventDefault(); event.stopImmediatePropagation(); }
      }, true);
      guideStyle = true;
    }
    for (const [el, old] of decorated) if (!wanted.has(el) || wanted.get(el) !== old.dim) removeGuide(el, old);
    for (const [el, dim] of wanted) applyGuide(el, dim);
  }

  function menuStatus() {
    if (!active()) return null;
    const p = record().progress;
    return cached || { active: true, objective: p.objective, detail: p.detail, step: p.step, statusText: 'Farm tutorial' };
  }
  function isPaused() { return record()?.progress?.guidancePaused === true; }
  function setPaused(paused) { const ok = active() && store().setStatus(ID, 'active', { guidancePaused: !!paused }); guide(); return ok; }
  function compassTargets(areaId) { return active() && !isPaused() && compass?.areaId === areaId ? [compass] : []; }
  function debugSnapshot() { return { compass, latestChange: 'First homestead tutorial — tracked objectives, farm actions and scoped menu guidance.', record: record(), objective: cached, barnError, lastError }; }
  window.FarmTutorial = Object.freeze({ ID, init, sync, guide, compassTargets, menuStatus, isPaused, setPaused, debugSnapshot, STEPS });
  window.DevCompanion?.registerStateProvider?.('farmTutorial', debugSnapshot);
})();
