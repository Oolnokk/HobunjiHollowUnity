(() => {
  'use strict';
  const catalog = window.FARM_SPECIALIZATIONS_CONFIG.buildings; // One plan/asset/processor definition per family and tier.
  const STARTER_ENTRANCE_WEST_COL = 16; // Starter specialty structures use this as the exclusive east edge so they stay west of the north entrance road.
  const STARTER_SCAN_ROW = 7; // Starter placement keeps the established north/south offset while changing only which side of the entrance receives facilities.
  let deps = null; // Injected farm scene, inventory, calendar, placement and persistence authorities.
  let buildings = []; // Live production entries; serialized alongside the existing farm layout.
  let placement = null; // Farm-map placement or move request owned by this module.
  let timer = null; // One low-frequency queue timer; no additional animation frame loop.
  let loaded = false; // Prevents pre-restore farm saves from erasing an existing world's production buildings.
  let lastError = ''; // Mobile diagnostics expose the latest load/save/asset failure.
  let reopenPanel = null; // Draws the open building panel again with its selection.
  const coopGuest = () => (window.CoopFarmBuildings?.isGuest() ? window.CoopFarmBuildings : null); // A co-op guest asks the host instead of changing its copy.
  const copy = value => JSON.parse(JSON.stringify(value)); // Snapshots contain data only, never Three.js meshes.
  const footprint = (key, rot = 0) => { const definition = catalog[key]; return rot % 2 ? { w: definition.h, h: definition.w } : { w: definition.w, h: definition.h }; }; // Quarter turns swap the tile footprint of non-square buildings.
  const now = () => (Number(deps?.calendar.day) || 1) + (Number(deps?.calendar.time01) || 0); // World time, including sleeping/time-passage transitions.
  function init(injectedDeps) {
    deps = injectedDeps;
    window.CropVarieties?.attach?.({ cropData: deps.cropData, ITEM_DEFS: deps.ITEM_DEFS, inventory: deps.inventory,
      inventoryItems: deps.inventoryItems, loadStorage: deps.loadStorage }); // Existing registries own produce, seeds and cooking effects.
    for (const definition of Object.values(catalog)) deps.ITEM_DEFS[definition.planItem] = { label: definition.label + ' Plan', icon: '📜', cat: 'building', sellPrice: Math.round(definition.price * 0.4), desc: 'Place using Farm Layout. Persistent queue; slower processing with enhanced yield.' };
    window.HoneyfuzzleHouse?.registerQueenItem?.(deps.ITEM_DEFS); // Register the one-per-hive queen even before wildlife or house state initializes.
    window.MootRegistration?.registerBabyItem?.(deps.ITEM_DEFS); // Converts the Ranch's legacy baby placeholder into real deployable livestock.
    window.MootRegistration?.registerLootItems?.(deps); // Preserve Moot carcass products in the same inventory catalog used by the Farm.

    deps.ITEM_DEFS.voorgAssBaby = { label: 'Baby Voorg-ass', icon: '🫏', cat: 'livestock', sellPrice: 80, tags: ['Livestock', 'Baby'], desc: 'A baby Voorg-ass for the farm Nursery.' };
    if (deps.ITEM_DEFS.uumkaoiiEgg) { deps.ITEM_DEFS.uumkaoiiEgg.label = "Fertile Uumkao'ii Egg"; deps.ITEM_DEFS.uumkaoiiEgg.tags = [...new Set([...(deps.ITEM_DEFS.uumkaoiiEgg.tags || []), 'Fertile'])]; }
    if (timer) clearInterval(timer);
    timer = setInterval(tick, 1000);
  }
  function serialize() {
    if (!loaded) return null;
    return buildings.map(entry => ({ id: entry.id, key: entry.key, col: entry.col, row: entry.row, rot: entry.rot || 0,
      queue: copy(entry.queue), ready: copy(entry.ready), nextAt: entry.nextAt, water: entry.water, ...(entry.sharedDelivery ? { sharedDelivery: copy(entry.sharedDelivery) } : {}), ...(entry.house ? { house: copy(entry.house) } : {}) }));
  }
  function clear() {
    for (const entry of buildings) removeVisual(entry);
    buildings = []; placement = null; loaded = false;
  }
  function removeVisual(entry) {
    window.HoneyfuzzleHouse?.removeVisual(entry);
    const size = footprint(entry.key, entry.rot); // Occupied tiles follow the building's current rotation.
    for (let row = entry.row; row < entry.row + size.h; row++) for (let col = entry.col; col < entry.col + size.w; col++) {
      if (deps.worldObjects.get(col + ',' + row) === entry.object) deps.worldObjects.delete(col + ',' + row);
    }
    if (entry.mesh) {
      deps.scene.remove(entry.mesh);
      entry.mesh.traverse(child => { child.userData.glbDisposed = true; if (child.userData.sharedShingle) return; child.geometry?.dispose?.(); if (Array.isArray(child.material)) child.material.forEach(material => material.dispose()); else child.material?.dispose?.(); }); // Shingle blades borrow the roofs' shared geometry/materials.
      entry.mesh = null;
    }
    entry.visualGeneration = (entry.visualGeneration || 0) + 1;
  }
  function tintData(data) {
    const colors = window.FarmWorldSettings.current(); // Per-world natural finishes, applied before allocating materials.
    const result = copy(data); // Authored source/cache remains immutable.
    result.parts.forEach(part => { if (colors[part.materialRole]) part.color = colors[part.materialRole]; });
    return result;
  }
  // Honeyfuzzle Houses stay with the host in co-op (js/honeyfuzzle-house.js).
  const mayManage = entry => deps.hasFarmPermission('storage') && !(coopGuest() && catalog[entry.key].family === 'honeyfuzzleHouse');
  function spawn(entry) {
    const definition = catalog[entry.key]; // Supplies the live interaction label.
    const size = footprint(entry.key, entry.rot); // Rotated tile footprint.
    const generation = entry.visualGeneration = (entry.visualGeneration || 0) + 1; // Invalidates stale async builds after moving/resetting worlds.
    entry.object = { id: entry.id, type: 'farm_production', col: entry.col, row: entry.row, label: definition.icon + ' ' + definition.label,
      getButtons: () => [{ icon: definition.icon, label: 'Manage ' + definition.label, action: 'obj_farmproduction_' + entry.id, style: 'primary', allowed: mayManage(entry) }],
      onAction: action => { if (action !== 'obj_farmproduction_' + entry.id) return { ok: false, message: 'Unknown action.' }; open(entry.id); return { ok: true, message: 'Opened building.' }; } };
    for (let row = entry.row; row < entry.row + size.h; row++) for (let col = entry.col; col < entry.col + size.w; col++) deps.worldObjects.set(col + ',' + row, entry.object);
    window.HoneyfuzzleHouse?.syncVisual(entry, size); // Hovering swarm over an occupied Honeyfuzzle House.
    window.AuthoredFurniture.load(definition.modelKey || entry.key).then(data => { // Only buildings with an explicit visual model alias reuse a mesh; other family.base values denote processor recipes.
      if (generation !== entry.visualGeneration || !buildings.includes(entry)) return;
      if (!data) { lastError = 'Missing authored building: ' + (definition.modelKey || entry.key); deps.debugLog(lastError, 'warn'); return; }
      entry.mesh = window.AuthoredFurniture.buildGroup(tintData(data), 0x8b6540);
      entry.mesh.position.set(entry.col + size.w / 2, deps.surfaceY(entry.col + size.w / 2, entry.row + size.h / 2), entry.row + size.h / 2);
      if (entry.mesh.rotation) entry.mesh.rotation.y = -(entry.rot || 0) * Math.PI / 2; // Clockwise quarter turns seen from above.
      entry.object.mesh = entry.mesh;
      deps.markOutline?.(entry.mesh);
      // AuthoredFurniture installs the existing rigid-piece animation controllers during buildGroup.
      deps.scene.add(entry.mesh);
    }).catch(error => { lastError = String(error); deps.debugLog(lastError, 'warn'); });
  }
  function entryFromRecord(record) { // null when this farm cannot hold it.
    if (!catalog[record.key] || !Number.isInteger(record.col) || !Number.isInteger(record.row)) return null;
    const definition = catalog[record.key]; // Reject malformed footprints before touching occupancy.
    const rot = Number.isInteger(record.rot) ? ((record.rot % 4) + 4) % 4 : 0; // Older saves have no rotation.
    const size = footprint(record.key, rot);
    const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
    if (record.col < minCol || record.row < 0 || record.col + size.w > cols || record.row + size.h > rows) return null;
    if (window.FarmExpansion?.bounds.sections.length > 1 && !deps.getGrid()[record.row]?.[record.col]) return null;
    const entry = { id: String(record.id || 'production_' + record.key + '_' + record.col + '_' + record.row), key: record.key, col: record.col, row: record.row, rot,
      queue: (record.queue || []).filter(batch => Number.isSafeInteger(batch.count) && batch.count > 0 && Array.isArray(batch.outputs)).map(copy),
      ready: (record.ready || []).filter(batch => Number.isSafeInteger(batch.count) && batch.count > 0).map(copy),
      nextAt: Number.isFinite(record.nextAt) ? record.nextAt : null, water: Math.min(definition.waterCapacity, Math.max(0, Number(record.water) || 0)),
      ...(record.sharedDelivery?.id && Array.isArray(record.sharedDelivery.goods) ? { sharedDelivery: copy(record.sharedDelivery) } : {}),
      ...(record.house && typeof record.house === 'object' ? { house: copy(record.house) } : {}) }; // World-scoped durable queue and tank state; a Honeyfuzzle House also keeps its egg/swarm slot.
    if (definition.family !== 'seedMaker' && window.ItemProcessing?.migrateQueuedOutput) {
      for (const batch of entry.queue) batch.outputs = batch.outputs.map(window.ItemProcessing.migrateQueuedOutput);
      entry.ready = entry.ready.map(window.ItemProcessing.migrateQueuedOutput); // Preserve counts and grades while separating legacy output identities.
    }
    return entry;
  }
  function registerOutputs(entry) {
    for (const result of entry.ready) {
      if (catalog[entry.key]?.family === 'seedMaker') window.CropVarieties?.ensure?.(result.key);
      else window.ItemProcessing.ensureProcessedItemDef(result); // Restored seeds and processed foods retain their distinct item authorities.
    }
  }
  // Co-op guest: the host's records. Only a new, moved or turned building is built again; the rest is its queue and tank.
  function applyShared(records, goneIds) {
    const ids = new Set(goneIds);
    for (const record of records) {
      const entry = entryFromRecord(record), live = entry && buildings.find(one => one.id === entry.id);
      if (!entry) { ids.add(String(record.id)); continue; }
      registerOutputs(entry);
      if (live && live.key === entry.key && live.col === entry.col && live.row === entry.row && (live.rot || 0) === entry.rot) {
        for (const name of ['queue', 'ready', 'nextAt', 'water', 'sharedDelivery', 'house']) { if (entry[name] === undefined) delete live[name]; else live[name] = entry[name]; }
        window.HoneyfuzzleHouse?.syncVisual?.(live, footprint(live.key, live.rot));
      } else { if (live) { removeVisual(live); buildings.splice(buildings.indexOf(live), 1); } buildings.push(entry); spawn(entry); }
    }
    for (const entry of buildings.filter(one => ids.has(one.id))) { removeVisual(entry); buildings.splice(buildings.indexOf(entry), 1); }
    window.FarmPanel?.refreshProductionViews?.();
  }
  function load(records = []) {
    clear();
    for (const record of records) {
      const entry = entryFromRecord(record);
      if (!entry) continue;
      buildings.push(entry); spawn(entry);
    }
    loaded = true;
    buildings.forEach(registerOutputs);
    ensureStarters(); tick();
  }
  function findStarterLocation(width, height, excludeId = null) {
    const eastEdge = Math.min(deps.COLS, STARTER_ENTRANCE_WEST_COL); // Entire specialty-building footprint must stop before entrance-road column 16.
    for (let row = STARTER_SCAN_ROW; row + height <= deps.ROWS; row++) {
      for (let col = eastEdge - width; col >= 0; col--) {
        if (window.FarmBuildings.canPlaceAt(col, row, width, height, excludeId)) return { col, row };
      }
    }
    return null;
  }
  function ensureStarterBarnWest() {
    const result = window.FarmBuildings.ensureStarterBarn('medium', 'starter_barnMedium'); // Existing barn authority still creates/restores the canonical starter barn.
    if (!result.ok) return result;
    const barn = result.entry; // Used to enforce the preset-layout policy before the attached incubator is installed.
    if (barn.col + barn.w <= STARTER_ENTRANCE_WEST_COL) return result;
    const location = findStarterLocation(barn.w, barn.h, barn.id); // Relocates legacy east-biased starter placement using the normal collision authority.
    if (!location) return { ok: false, message: 'No clear ground west of the farm entrance for the starter barn.' };
    const moved = window.FarmBuildings.move(barn.id, location.col, location.row, { starterGrant: true }); // Normal move path keeps footprints, meshes, connections and saves coherent.
    return moved.ok ? { ok: true, entry: barn } : moved;
  }
  function ensureStarters() {
    const { meta, world } = window.FarmWorldSettings.read(); // Pending starter list acts as the once-only grant marker.
    if (!world?.farmStarterBuildings?.length) return;
    const pending = []; // Failed placements remain pending; never silently discard starter buildings.
    for (const key of world.farmStarterBuildings) {
      if (key === 'barnMedium' || key === 'barnIncubatorSmall') {
        const result = key === 'barnMedium' ? ensureStarterBarnWest() : window.BarnIncubator.ensureStarterIncubator('starter_barnMedium','small'); // Ranch facilities stay west because the barn is relocated before its attached incubator is created.
        if (!result.ok) { pending.push(key); lastError = result.message; }
        continue;
      }
      if (buildings.some(entry => entry.id === 'starter_' + key)) continue;
      const definition = catalog[key]; // Authored starter building chosen at world creation.
      const location = findStarterLocation(definition.w, definition.h); // Scan from beside the entrance toward the west edge, never across the entrance road/camera lane.
      if (!location) { pending.push(key); continue; }
      const entry = { id: 'starter_' + key, key, ...location, rot: 0, queue: [], ready: [], nextAt: null, water: 0 }; // Supplied completed structure, with an empty rainwater tank.
      buildings.push(entry); window.FarmBuildings.clearFootprint(entry.col, entry.row, definition.w, definition.h); spawn(entry);
    }
    if (!deps.saveFarmLayout({ allowStartupStarterGrant: true })) { lastError = 'Starter building save failed.'; return; } // This post-hydration, one-time grant can persist before the player is spawned; ordinary premature saves remain blocked.
    world.farmStarterBuildings = pending;
    try { localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta)); } catch (error) { lastError = String(error); }
  }
  function canPlace(key, col, row, excludeId, rot = 0) {
    if (!catalog[key]) return false;
    const size = footprint(key, rot); // All occupied tiles share the established farm collision/placement authority.
    return Number.isInteger(col) && Number.isInteger(row) && window.FarmBuildings.canPlaceAt(col, row, size.w, size.h, excludeId);
  }
  function relocate(id, col, row, rot) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: 'Building permission required.' };
    const entry = buildings.find(candidate => candidate.id === id); // Moving/rotating preserves every queued input/output and tank water.
    if (!entry) return { ok: false, message: 'Building no longer exists.' };
    rot = rot == null ? (entry.rot || 0) : ((rot % 4) + 4) % 4;
    if (!canPlace(entry.key, col, row, id, rot)) return { ok: false, message: 'Needs clear ground over the entire building footprint.' };
    const previous = { col: entry.col, row: entry.row, rot: entry.rot }; // Layout/occupancy rollback retains the existing queue and tank.
    const apply = position => { removeVisual(entry); Object.assign(entry, position); spawn(entry); };
    apply({ col, row, rot });
    const size = footprint(entry.key, rot);
    const cleared = window.FarmBuildings.clearFootprint(col, row, size.w, size.h);
    let layoutSaved = false, committed = false; // A rejected or throwing save must not publish a successful move.
    try { layoutSaved = deps.saveFarmLayout() !== false; committed = layoutSaved && deps.saveMemberWorldData() !== false; } catch (_) {}
    if (!committed) {
      apply(previous);
      window.FarmBuildings.restoreFootprint?.(cleared);
      // Even an exceptional write may have persisted part of the new layout.
      if (!saveDeliveryLayout()) deps.debugLog?.('Production relocation rollback save failed. Check farm data.', 'error');
      lastError = 'Could not save building relocation; original placement restored.';
      return { ok: false, message: lastError };
    }
    return { ok: true, message: catalog[entry.key].label + ' moved.' };
  }
  function move(id, col, row) { return relocate(id, col, row, null); }
  function rotate(id) {
    const entry = buildings.find(candidate => candidate.id === id);
    if (!entry) return { ok: false, message: 'Building no longer exists.' };
    const rot = ((entry.rot || 0) + 1) % 4, from = footprint(entry.key, entry.rot), to = footprint(entry.key, rot); // Turns about the footprint centre when that ground is clear.
    const centered = { col: entry.col + Math.floor((from.w - to.w) / 2), row: entry.row + Math.floor((from.h - to.h) / 2) };
    const spot = [centered, { col: entry.col, row: entry.row }].find(candidate => canPlace(entry.key, candidate.col, candidate.row, id, rot));
    if (!spot) return { ok: false, message: 'Not enough clear ground to rotate it here.' };
    const result = relocate(id, spot.col, spot.row, rot);
    return result.ok ? { ok: true, message: catalog[entry.key].label + ' rotated.' } : result;
  }
  function arm(key, id = null) { window.FarmPanel?.cancelBarnPlacement?.(); placement = { key, id }; window.FarmPanel?.render?.(); deps.showToast('Tap the Farm map to ' + (id ? 'move' : 'place') + ' ' + catalog[key].label + '.'); }
  function placeAt(col, row) {
    if (!placement) return null;
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: 'Building permission required.' };
    const { key, id } = placement; // Request captured before clearing successful placement.
    const result = placePlan(key, col, row, id);
    if (result.ok) placement = null;
    return result;
  }
  function placePlan(key, col, row, id = null) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: 'Building permission required.' };
    if (!catalog[key]) return { ok: false, message: 'Unknown building plan.' };
    const definition = catalog[key]; // Full multi-tile footprint and inventory plan.
    if (id) {
      const result = move(id, col, row); // Map-tap moves share the layout editor's relocation path.
      if (result.ok) placement = null;
      return result;
    }
    if (!canPlace(key, col, row, null)) return { ok: false, message: 'Needs clear ground over the entire building footprint.' };
    if ((deps.inventory[definition.planItem] || 0) < 1) return { ok: false, message: 'Withdraw the plan from storage first.' };
    const owned = deps.inventory[definition.planItem]; // Retain the plan until layout and member saves both succeed.
    deps.inventory[definition.planItem]--;
    const entry = { id: 'production_' + Math.random().toString(36).slice(2), key, col, row, rot: 0, queue: [], ready: [], nextAt: null, water: 0 }; // Completed production building purchased via its plan.
    buildings.push(entry); spawn(entry);
    const cleared = window.FarmBuildings.clearFootprint(col, row, definition.w, definition.h);
    const layoutSaved = deps.saveFarmLayout() !== false;
    if (!layoutSaved || deps.saveMemberWorldData() === false) {
      removeVisual(entry); buildings.splice(buildings.indexOf(entry), 1);
      window.FarmBuildings.restoreFootprint?.(cleared);
      deps.inventory[definition.planItem] = owned;
      if (layoutSaved && deps.saveFarmLayout() === false) deps.debugLog?.('Production plan rollback failed. Check farm data.', 'error');
      return { ok: false, message: 'Could not save the building; plan restored.' };
    }
    placement = null;
    return { ok: true, message: definition.label + ' placed.' };
  }
  function outputsFor(key, itemKey) {
    const definition = catalog[key]; // Rejects processed preservation products to prevent recursive yield amplification.
    const input = deps.ITEM_DEFS[itemKey]; // Live item database includes asynchronously registered fish and cooked foods.
    if (!definition?.method || !input || (definition.inputTag && (!input.tags?.includes(definition.inputTag) || input.tags?.includes('Processed')))) return null;
    return window.ItemProcessing.getProcessingOutputs(definition.method, itemKey);
  }
  // Family automation uses the same real storage/queue and collection paths as manual operation.
  function reserveStorageIngredients(stock, key, count) {
    if (window.CookingSystem?.hydrateStorageDefinition?.(stock, key) === false) return null; // A conflicting generated identity must not enter the wrong recipe.
    if (window.CookingSystem?.takeStorageQuality) return window.CookingSystem.takeStorageQuality(stock, key, count);
    // Standalone farm tooling can still run without the cooking runtime.
    if (!(Number(stock[key]) >= count)) return null;
    stock[key] -= count;
    return [{ stars: 3, amount: count }];
  }

  function familyStorageAccess() {
    if (window.CoopFarmBuildings?.isGuest() || !deps?.hasFarmPermission?.('storage') || !deps.loadStorage || !deps.saveStorage) return null; // Families work in the host's window.
    return { load: deps.loadStorage, save: deps.saveStorage }; // Shared with livestock trough refilling.
  }
  const DELIVERY_RECEIPTS = '__familyProcessingReceipts'; // Idempotency marker stored with the exact credited goods.
  function createSharedDelivery(goods, all = false) {
    const id = 'delivery_' + (window.crypto?.randomUUID?.() || (Date.now().toString(36) + '_' + Math.random().toString(36).slice(2)));
    return { id, all, goods: goods.map(({ key, stars, count }) => ({ key, stars, count })) }; // Frozen output snapshot persisted before any stock credit.
  }
  function creditSharedDelivery(delivery) {
    const storage = familyStorageAccess();
    if (!storage || !delivery?.id || !delivery.goods?.length) return false;
    try {
      const stock = storage.load(); // Snapshot includes previously credited goods and their durable receipts.
      if (!stock || typeof stock !== 'object') return false;
      const receipts = stock[DELIVERY_RECEIPTS] || {};
      if (Object.hasOwn(receipts, delivery.id)) return true; // Reload/retry after credit but before station clear cannot duplicate goods.
      const next = { ...stock };
      for (const result of delivery.goods) {
        if (!window.CookingSystem?.stageStorageOutput?.(next, result.key, result.stars, result.count)) {
          lastError = 'Family output cannot be stored: ' + result.key;
          return false;
        }
      }
      next[DELIVERY_RECEIPTS] = { ...receipts, [delivery.id]: true };
      if (storage.save(next) === false) throw new Error('Storage write rejected');
      return true;
    } catch (error) {
      lastError = 'Family output storage write failed: ' + error.message;
      return false;
    }
  }
  function forgetSharedDeliveries(ids) {
    const storage = familyStorageAccess(); // Receipts retire only after their source has been durably cleared.
    if (!storage || !Array.isArray(ids)) return false;
    try {
      const stock = storage.load();
      if (!stock || typeof stock !== 'object') return false;
      const receipts = { ...stock[DELIVERY_RECEIPTS] }; // Copy only the receipt ledger, never food-quality buckets.
      let changed = false;
      for (const id of ids) {
        if (typeof id !== 'string' || !Object.hasOwn(receipts, id)) continue;
        delete receipts[id];
        changed = true;
      }
      if (!changed) return true; // Idempotent cleanup after a reload.
      const next = { ...stock };
      if (Object.keys(receipts).length) next[DELIVERY_RECEIPTS] = receipts; else delete next[DELIVERY_RECEIPTS];
      if (storage.save(next) === false) throw new Error('Storage write rejected');
      return true;
    } catch (_) {
      lastError = 'Family output delivered; receipt cleanup deferred.';
      return false;
    }
  }
  function forgetSharedDelivery(delivery) {
    return !!delivery?.id && forgetSharedDeliveries([delivery.id]); // Existing processor callers retain their single-delivery API.
  }
  function saveDeliveryLayout() {
    try { return deps.saveFarmLayout() !== false; } catch (_) { return false; }
  }
  function collectShared(entry, all) {
    if (!entry.sharedDelivery) {
      const goods = entry.ready.filter(result => all || result.familyOwned); // Manual batches remain in the station for ordinary Pack collection.
      if (!goods.length) return { ok: false, message: 'No shared goods are ready.' };
      entry.sharedDelivery = createSharedDelivery(goods, all);
      if (!saveDeliveryLayout()) { entry.sharedDelivery = null; return { ok: false, message: 'Could not save delivery; goods remain at the station.' }; }
    }
    const delivery = entry.sharedDelivery, previous = entry.ready;
    if (!creditSharedDelivery(delivery)) return { ok: false, message: 'Could not deliver to farm storage; goods remain at the station.' };
    entry.ready = previous.filter(result => !delivery.all && !result.familyOwned);
    entry.sharedDelivery = null;
    if (!saveDeliveryLayout()) {
      entry.ready = previous; entry.sharedDelivery = delivery;
      return { ok: false, message: 'Goods delivered to farm storage; station clearance will retry safely.' };
    }
    forgetSharedDelivery(delivery);
    return { ok: true, message: 'Delivered ' + delivery.goods.reduce((sum, result) => sum + result.count, 0) + ' goods to Farm Storage.' };
  }
  function smallStation(id) {
    for (const obj of deps?.processingFurnitureObjects || []) if (obj.id === id && obj.familyEligible) return obj;
    return null;
  }
  // "Any …" ingredient orders, so one assignment covers every species of a fish instead of one exact item.
  const INPUT_RULES = {
    'any:raw-fish': { label: 'Any raw fish', methods: ['smoking', 'drying'], match: tags => tags.includes('Fish') && !tags.includes('Processed') },
    'any:smoked-fish': { label: 'Any smoked fish', methods: ['squeezing'], match: tags => tags.includes('Fish') && tags.includes('Smoked') && !tags.includes('Oil') },
    'any:fish-oil': { label: 'Any fish oil', methods: ['churning'], match: tags => tags.includes('Fish') && tags.includes('Oil') },
    // Crops can be ordered before the first harvest is in, and cover bred varieties too.
    'any:heftroot': { label: 'Any heftroot', methods: ['grinding'], match: (tags, key) => isCrop(key, 'heftroot') },
    'any:needlegrain': { label: 'Any needlegrain', methods: ['grinding'], match: (tags, key) => isCrop(key, 'needlegrain') },
  };
  const isCrop = (key, family) => key === family || (key.startsWith('cv_') && window.CropVarieties?.produceFamily?.(key) === family && !/(Seeds|Seed|Flour)$/.test(key));
  function stationMethod(id) {
    const small = smallStation(id);
    return small ? small.method : catalog[buildings.find(candidate => candidate.id === id)?.key]?.method;
  }
  const accepts = (id, itemKey) => {
    const small = smallStation(id);
    if (small) return !!small.familyRecipe?.(itemKey)?.length;
    const entry = buildings.find(candidate => candidate.id === id);
    return !!(entry && outputsFor(entry.key, itemKey)?.length);
  };
  // How many of each exact item the hungriest saved recipe calls for; "Any …" never processes those away.
  function favoriteNeeds(saved = null) {
    const needs = {};
    const favorites = saved ? saved.favoriteRecipes : window.CookingSystem?.favoriteRecipes; // Detached households never read the loaded player's favorites.
    for (const favorite of Array.isArray(favorites) ? favorites : []) {
      const own = {};
      for (const key of Object.values(favorite?.ingredients || {})) own[key] = (own[key] || 0) + 1;
      for (const [key, count] of Object.entries(own)) needs[key] = Math.max(needs[key] || 0, count);
    }
    return needs;
  }
  // A station's orders are a priority list (exact items and "Any …" entries); one key is a list of one.
  const orders = input => (Array.isArray(input) ? input : [input]).filter(Boolean);
  // The stored item those orders stand for right now; the same stock always gives the same answer, so a claim stays valid.
  function resolveInput(id, input, stock, household = null) {
    for (const inputKey of orders(input)) {
      const key = resolveOrder(id, inputKey, stock, household);
      if (key) return key;
    }
    return '';
  }
  function resolveOrder(id, inputKey, stock, household = null) {
    const rule = INPUT_RULES[inputKey];
    if (!rule) {
      if (!(stock[inputKey] > 0)) return '';
      if (!household) return inputKey; // Keep the established active planner's exact-input fast path.
      if (!deps.ITEM_DEFS[inputKey]) window.CookingSystem?.hydrateStorageDefinition?.(stock, inputKey);
      return accepts(id, inputKey) ? inputKey : '';
    }
    const needs = favoriteNeeds(household?.cooking || null);
    const pantry = household ? (window.FamilyMeals?.pantryFromStore?.(stock, household.homeId) || {}) : (window.FamilyMeals?.pantryFromStore?.(stock) || stock.__pantry || {});
    return Object.keys(stock).filter(key => {
      if (key.startsWith('__') || !(stock[key] > (needs[key] || 0) - (Number(pantry[key]) || 0))) return false; // What a saved recipe needs as it is stays put.
      if (!deps.ITEM_DEFS[key]) window.CookingSystem?.hydrateStorageDefinition?.(stock, key);
      return rule.match(deps.ITEM_DEFS[key]?.tags || [], key) && accepts(id, key);
    }).sort()[0] || '';
  }
  function isFamilyStation(id, inputKey = '') {
    if (!deps) return false;
    if (Array.isArray(inputKey)) return isFamilyStation(id) && orders(inputKey).every(key => isFamilyStation(id, key));
    if (INPUT_RULES[inputKey]) return INPUT_RULES[inputKey].methods.includes(stationMethod(id));
    const small = smallStation(id);
    if (small) return !inputKey || !!small.familyRecipe?.(inputKey)?.length;
    const entry = buildings.find(candidate => candidate.id === id);
    return !!(entry && catalog[entry.key]?.method && catalog[entry.key]?.family !== 'seedMaker'
      && (!inputKey || outputsFor(entry.key, inputKey)?.length));
  }
  function familyStations({ includeInputs = true } = {}) {
    if (!deps) return [];
    const stock = includeInputs ? familyStorageAccess()?.load() || {} : {};
    if (includeInputs) window.CookingSystem?.hydrateStorageDefinitions?.(stock); // Menu-only registration of shared generated ingredients.
    const assignments = window.RomanceFamily?.familyChores?.()?.processing || {};
    const withRules = (id, inputs, held) => !includeInputs ? inputs : [
      ...Object.entries(INPUT_RULES).filter(([, rule]) => rule.methods.includes(stationMethod(id))).map(([key, rule]) =>
        ({ key, label: rule.label, count: Object.keys(held).filter(item => held[item] > 0 && rule.match(deps.ITEM_DEFS[item]?.tags || [], item)).reduce((sum, item) => sum + held[item], 0) })),
      ...inputs.filter(input => !INPUT_RULES[input.key]),
    ];
    const stockedKeys = includeInputs ? Object.keys(stock).filter(key => stock[key] > 0) : []; // Read storage once when opening Farmwork.
    const large = buildings.filter(entry => isFamilyStation(entry.id)).map(entry => {
      const selected = orders(assignments[entry.id]?.inputs || assignments[entry.id]?.inputKey);
      const inputs = [...new Set([...stockedKeys, ...(includeInputs ? selected : [])])]
        .filter(key => outputsFor(entry.key, key)?.length)
        .map(key => ({ key, label: deps.ITEM_DEFS[key]?.label || key, count: stock[key] || 0 }));
      return { id: entry.id, label: catalog[entry.key].label, col: entry.col, row: entry.row, inputs: withRules(entry.id, inputs, stock) };
    });
    for (const obj of deps?.processingFurnitureObjects || []) {
      if (!obj.familyEligible) continue;
      const selected = orders(assignments[obj.id]?.inputs || assignments[obj.id]?.inputKey);
      const inputs = [...new Set([...stockedKeys, ...(includeInputs ? selected : [])])]
        .filter(key => obj.familyRecipe?.(key)?.length)
        .map(key => ({ key, label: deps.ITEM_DEFS[key]?.label || key, count: stock[key] || 0 }));
      large.push({ id: obj.id, label: obj.label, col: obj.col, row: obj.row, inputs: withRules(obj.id, inputs, stock) });
    }
    return large;
  }
  function buildingWorkSite(entry) {
    const size = footprint(entry.key, entry.rot); // The existing accessible front edge.
    return { c:entry.col + Math.floor(size.w / 2), r:entry.row + size.h - 1 };
  }
  function inactiveWorkSite(id) {
    const small = smallStation(id);
    if (small) return { c:small.col, r:small.row };
    const entry = buildings.find(candidate => candidate.id === id);
    const def = catalog[entry?.key];
    return def?.method && def.family !== 'seedMaker' ? buildingWorkSite(entry) : null;
  }
  function familyJob(id, inputKey) {
    const storage = familyStorageAccess();
    if (!storage) return null;
    for (const key of orders(inputKey)) if (!INPUT_RULES[key] && !deps.ITEM_DEFS[key]) window.CookingSystem?.hydrateStorageDefinition?.(storage.load(), key); // Resolve an unknown shared identity only when needed, not every worker tick.
    if (!isFamilyStation(id)) return null;
    const small = smallStation(id);
    if (small) {
      const common = { source: 'processing', key: 'processing:' + id, stationId: id, c: small.col, r: small.row };
      if (small.familyReady?.()) return { ...common, job: 'processingCollect', activity: 'collecting processed goods' };
      if (small.getJob?.() || small.familyCanLoad?.() === false || !orders(inputKey).length) return null;
      const itemKey = resolveInput(id, inputKey, storage.load());
      return itemKey ? { ...common, job: 'processingLoad', inputKey: itemKey, activity: 'loading the processor' } : null;
    }
    const entry = buildings.find(candidate => candidate.id === id);
    const common = { source: 'processing', key: 'processing:' + id, stationId: id, ...buildingWorkSite(entry) };
    if (entry.sharedDelivery || entry.ready.some(result => result.count > 0))
      return { ...common, job: 'processingCollect', activity: 'collecting processed goods' };
    // Never grow unattended queues or consume ingredients other than the selected recipe.
    if (entry.ready.length || entry.queue.length || entry.nextAt != null || !orders(inputKey).length) return null;
    const itemKey = resolveInput(id, inputKey, storage.load());
    return itemKey ? { ...common, job: 'processingLoad', inputKey: itemKey, activity: 'loading the processor' } : null;
  }
  function applyFamilyJob(job, inputKey, workerId) {
    const current = familyJob(job.stationId, inputKey);
    if (!current || current.job !== job.job || current.inputKey !== job.inputKey || current.c !== job.c || current.r !== job.r) return false;
    const small = smallStation(job.stationId);
    const itemName = key => deps.ITEM_DEFS[key]?.label || key;
    const stationName = small?.label || catalog[buildings.find(entry => entry.id === job.stationId)?.key]?.label || 'processor';
    // `job.did` is read back by the scheduler for the household's activity list.
    if (job.job === 'processingLoad') job.did = { label: `Loaded ${itemName(job.inputKey)} into ${stationName}` };
    else {
      const made = small ? small.getJob?.()?.outputs || [] : buildings.find(entry => entry.id === job.stationId)?.ready || [];
      const names = [...new Set(made.map(output => output.label || itemName(output.key)))];
      if (names.length) job.did = { label: `Collected ${names.join(', ')}`, count: made.reduce((sum, output) => sum + (output.count || 1), 0) };
    }
    if (small) {
      if (job.job === 'processingCollect') return small.collectFamilyJob?.().ok === true;
      if (!workerId) return false;
      const storage = familyStorageAccess(), stock = storage?.load();
      if (!stock || !(stock[job.inputKey] > 0)) return false;
      const originalStock = { ...stock }; // Capture before saving, even if the storage adapter reuses its object.
      const next = { ...originalStock }; // Copy-on-write grade ledger is restored with the original count on a rejected start.
      if (!reserveStorageIngredients(next, job.inputKey, 1)) return false;
      if (storage.save(next) === false) return false; // Debit the real store before starting a batch; failed persistence cannot grant free goods.
      const result = small.startFamilyJob?.(job.inputKey, workerId);
      if (!result?.ok) { if (storage.save(originalStock) === false) deps.debugLog?.('Family processor refund could not restore storage; check saved farm data.','error'); return false; } // Rejected starts refund the reserved input.
      return true;
    }
    const result = job.job === 'processingCollect' ? collect(job.stationId, 'storage') : enqueue(job.stationId, job.inputKey, 1, 'storage', workerId);
    if (result.ok || job.job === 'processingCollect') window.FarmPanel?.refreshProductionViews?.();
    return result.ok === true;
  }
  // Detached processing respects the inactive member's own saved assignment,
  // recipes, storage grant, work points and usefulness. Both processor types
  // share one paid layout receipt, while retaining their own job codecs.
  function stageInactiveProcessingJobs(world, activeId, info) {
    const B = window.WorkBudget, family = window.RomanceFamily, day = Number(info?.day), hour = Number(info?.hour);
    if (!loaded || !deps || !B?.inWorkDay?.(hour) || !Number.isSafeInteger(day) || !Number.isSafeInteger(hour) || world.pendingInactivePlotJob
      || window.FamilyMeals?.MEALS?.some(meal => meal.hour === hour)) return [];
    const stamp = day * 24 + hour, changes = [], patches = [], taken = new Set();
    for (const household of window.FarmMembership.otherHouseholds(world, activeId)) {
      const { characterId, homeId, romance } = household;
      const member = world.members[characterId], work = member.npcFarmPlotState?.work;
      if (!work || Number(work.lastInactivePlotHour ?? -1) >= stamp || Number(work.lastInactiveLivestockHour ?? -1) >= stamp
        || !window.FarmMembership.permissions(world, characterId).storage || (homeId && !window.HousePieces?.cabinForHome?.(homeId))) continue;
      const eaters = family?.savedMealEaters?.(romance, day) || [];
      const candidates = [];
      for (const [id, assignment] of Object.entries(romance.family?.farmChores?.processing || {})) {
        if (taken.has(id) || window.NpcFarmPlots?.hasFamilyChoreClaim?.('processing:' + id)) continue;
        const worker = assignment?.workerId, eater = eaters.find(e => e.id === worker);
        const pregnancy = romance.family?.pregnancy;
        if (!eater || window.NpcFollowing?.isCompanion?.(worker) || window.FamilyAgenda?.savedEventBusy?.(household, worker) || romance.family?.children?.some(child => child?.id === worker && (child.vatId || child.carryBy || child.followPlayer))
          || (worker === romance.spouse?.npcId && pregnancy?.announced && !pregnancy.born && /_egg$/.test(pregnancy.kind || ''))) continue;
        const small = smallStation(id); // Furniture jobs use the same assignment and work budget as buildings.
        const entry = buildings.find(candidate => candidate.id === id), def = catalog[entry?.key];
        if (!small && (!def?.method || def.family === 'seedMaker' || entry.sharedDelivery)) continue;
        const job = small ? small.inactiveFamilyJobKind?.()
          : entry.ready.some(result => result.count > 0) ? 'processingCollect'
            : !entry.ready.length && !entry.queue.length && entry.nextAt == null ? 'processingLoad' : null;
        if (job && B.savedRemaining(member, worker, eater.level) >= B.costOf(job)) candidates.push({ id, entry, def, small, assignment, eater, worker, job });
      }
      candidates.sort((a, b) => Number(a.job === 'processingLoad') - Number(b.job === 'processingLoad'));
      for (const { id, entry, def, small, assignment, eater, worker, job } of candidates) {
        const stock = { ...world.storage }; // Discard staged debits/credits if any output or assignment is invalid.
        let after = small ? null : { ready:copy(entry.ready), queue:copy(entry.queue), nextAt:entry.nextAt };
        let detail, inputKey = null;
        if (job === 'processingCollect') {
          const ready = small ? small.planInactiveFamilyCollection?.() : after.ready;
          if (!ready?.length || !ready.every(result => window.CookingSystem?.stageStorageOutput?.(stock, result.key, result.stars, result.count))) continue;
          detail = { label:'Collected ' + [...new Set(ready.map(output => output.label || B.itemName(output.key)))].join(', '), count:ready.reduce((sum, output) => sum + output.count, 0) };
          if (!small) after.ready = [];
        } else {
          inputKey = resolveInput(id, assignment.inputs || assignment.inputKey, stock, { cooking:member.cookingState || {}, homeId });
          if (!inputKey) continue;
          if (small) {
            const vatAllowed = small.method !== 'squeezing' || window.DewVats?.hasSavedVatWorker?.(world, activeId, id, day);
            if (!vatAllowed) continue;
            after = small.planInactiveFamilyJob?.(inputKey, family.rollWorkQualityForLevel(eater.level), vatAllowed);
            if (!after || !reserveStorageIngredients(stock, inputKey, 1)) continue;
          } else {
            const outputs = outputsFor(entry.key, inputKey);
            if (!outputs?.length || !reserveStorageIngredients(stock, inputKey, 1)) continue;
            const stars = family.rollWorkQualityForLevel(eater.level);
            after.queue.push({ itemKey:inputKey, count:1, stars, outputs:copy(outputs), familyOwned:true });
            after.nextAt = now() + def.daysPerInput;
          }
          detail = { label:`Loaded ${B.itemName(inputKey)} into ${small?.label || def.label}` };
        }
        if (!B.chargeSaved(member, worker, eater.level, job, detail, day)) return [];
        work.lastInactivePlotHour = stamp; // One layout chore per represented hour, shared with crop work.
        family.awardSavedWork(romance, worker, job, day);
        world.storage = stock; taken.add(id);
        patches.push(small ? { id, kind:'furniture', key:small.furnitureKey, c:small.col, r:small.row, after } : { id, key:entry.key, after });
        changes.push({ characterId, worker, job, stationId:id, inputKey });
        break;
      }
    }
    if (patches.length && !window.WorldMetaStore?.stageInactiveLayoutPatch?.(world, { processors:patches })) return [];
    return changes;
  }

  function applyInactiveProcessorChanges(changes) {
    if (!loaded) return false;
    const ids = new Set(); // A malformed receipt must not apply the same station twice.
    const pairs = changes.map(patch => [patch.kind === 'furniture' ? smallStation(patch.id)
      : buildings.find(entry => entry.id === patch.id && entry.key === patch.key), patch]);
    for (const [entry, patch] of pairs) {
      if (!entry || ids.has(patch.id)) return false;
      ids.add(patch.id);
      if (patch.kind === 'furniture') {
        if (entry.furnitureKey !== patch.key || entry.col !== patch.c || entry.row !== patch.r || !entry.canApplyInactiveFamilyJob?.(patch.after)) return false;
      } else if (entry.sharedDelivery || !Array.isArray(patch.after?.queue) || !Array.isArray(patch.after?.ready)) return false;
    }
    for (const [entry, patch] of pairs) {
      if (patch.kind === 'furniture') entry.applyInactiveFamilyJob(copy(patch.after));
      else Object.assign(entry, copy(patch.after));
    }
    window.NpcFarmPlots?.invalidateFamilyChoreJobs?.();
    return true;
  }
  // source: 'bag', 'storage', or 'given': a co-op guest's, from their own bag. given: { groups: [{ stars, amount }], outputs }.
  function enqueue(id, itemKey, count, source = 'bag', workerId = null, given = null) {
    if (!deps.hasFarmPermission('storage')) return { ok: false, message: 'Storage permission required.' };
    const entry = buildings.find(candidate => candidate.id === id); // Current building is resolved again at mutation time.
    if (!entry) return { ok: false, message: 'Building not found.' };
    if (!['bag', 'storage'].includes(source) && !(source === 'given' && given)) return { ok: false, message: 'Invalid ingredient source.' };
    const stock = source === 'storage' ? deps.loadStorage() : given ? { [itemKey]: count } : deps.inventory; // Queue takes custody of raw input before it starts processing.
    if (source === 'storage' && window.CookingSystem?.hydrateStorageDefinition?.(stock, itemKey) === false) return { ok: false, message: 'Stored ingredient identity conflicts with the personal inventory.' };
    const outputs = outputsFor(entry.key, itemKey) // Same recipe resolver used by furniture stations and UI eligibility.
      || (given && !deps.ITEM_DEFS[itemKey] && catalog[entry.key].method ? given.outputs : null); // A dish only the guest's game has a definition for.
    if (!outputs) return { ok: false, message: 'That ingredient cannot be processed here.' };
    if (!Number.isSafeInteger(count) || count < 1 || count > (Number(stock[itemKey]) || 0)) return { ok: false, message: 'Enter a quantity you own.' };
    if (coopGuest()) return coopGuest().queue(id, itemKey, count, source, outputs);
    const previousQueue = copy(entry.queue), previousAt = entry.nextAt; // Used to restore the queue and clock after a rejected write.
    const originalStock = source === 'storage' ? { ...stock } : null;
    const consumedGroups = new Map(); // Refund exact bag quality on a failed layout write.
    const previousCount = deps.inventory[itemKey];
    let storedGroups = null; // Exact grade groups reserved from the world ledger, never an averaged grade.
    if (source === 'storage') {
      const next = { ...stock };
      storedGroups = reserveStorageIngredients(next, itemKey, count);
      if (!storedGroups || deps.saveStorage(next) === false) return { ok: false, message: 'Could not save ingredient withdrawal.' };
    }
    function queueGroup(stars, amount) {
      const previous = entry.queue[entry.queue.length - 1]; // Coalesces identical quality batches without limiting queue capacity.
      if (previous?.itemKey === itemKey && previous.stars === stars && !!previous.familyOwned === !!workerId && previous.outputs.length === outputs.length &&
          previous.outputs.every((output, index) => output.key === outputs[index].key)) previous.count += amount; // Never merge different frozen identities.
      else entry.queue.push({ itemKey, count: amount, stars, outputs: copy(outputs), ...(workerId ? { familyOwned: true } : {}) });
    }
    if ((storedGroups || given) && !workerId) {
      for (const group of storedGroups || given.groups) queueGroup(group.stars, group.amount); // At most five queue operations, even for thousands of stored inputs.
    } else if (source === 'bag' && !workerId && window.CookingSystem?.consumeQualityByPolicy) {
      const groups = window.CookingSystem.consumeQualityByPolicy(itemKey, count, 'lowest')?.groups;
      if (!groups) return { ok: false, message: 'Not enough ingredients available.' };
      for (const group of groups) { consumedGroups.set(group.stars, group.amount); queueGroup(group.stars, group.amount); }
    } else {
      for (let index = 0; index < count; index++) {
        const stars = workerId ? (window.RomanceFamily?.rollWorkQuality?.(workerId) ?? 1) : deps.consumeInput(itemKey); // Preserve worker usefulness and the existing Pack policy.
        if (!workerId) consumedGroups.set(stars, (consumedGroups.get(stars) || 0) + 1);
        queueGroup(stars, 1);
      }
    }
    if (entry.nextAt == null) entry.nextAt = now() + catalog[entry.key].daysPerInput;
    const layoutSaved = deps.saveFarmLayout() !== false;
    const bagSaved = source !== 'bag' || (layoutSaved && deps.saveMemberWorldData() !== false);
    if (!layoutSaved || !bagSaved) {
      entry.queue = previousQueue; entry.nextAt = previousAt;
      if (originalStock && deps.saveStorage(originalStock) === false) deps.debugLog?.('Processor rollback could not restore storage; check saved farm data.','error');
      if (source === 'bag') {
        if (window.CookingSystem?.isFarmFoodStock?.({}, itemKey) && window.CookingSystem?.addQualityStock) {
          for (const [stars, amount] of consumedGroups) window.CookingSystem.addQualityStock(itemKey, stars, amount);
        } else deps.inventory[itemKey] = previousCount;
      }
      if (layoutSaved && deps.saveFarmLayout() === false) deps.debugLog?.('Processor layout rollback failed. Check farm data.', 'error');
      return { ok: false, message: workerId ? 'Could not save family processing queue.' : 'Could not save processing queue.' };
    }
    return { ok: true, message: 'Queued ' + count + ' ingredients.' };
  }
  function tick() {
    if (!deps || !loaded || window.CoopWorld?.isGuest()) return; // A co-op guest is told the results (js/coop-farm-objects.js); working them out here too would pay out twice.
    for (const obj of deps.processingFurnitureObjects || []) obj.collectAutomaticFamilyOutput?.(); // Dedicated family vat batches also complete offscreen.
    let changed = false; // Writes only when a queued batch actually completes.
    for (const entry of buildings) {
      if (entry.sharedDelivery) continue; // Preserve the frozen ready snapshot until its credited receipt is cleared.
      const definition = catalog[entry.key]; // Tier output multiplier and processing duration.
      while (entry.queue.length && entry.nextAt != null && entry.nextAt <= now()) {
        const batch = entry.queue[0]; // Only the front batch runs; subsequent batches start automatically.
        const completed = Math.min(batch.count, 1 + Math.floor((now() - entry.nextAt) / definition.daysPerInput)); // Aggregates time-passage catch-up without one loop per item.
        for (const output of batch.outputs) {
          if (definition.family === 'seedMaker') window.CropVarieties?.ensure?.(output.key);
          else window.ItemProcessing.ensureProcessedItemDef(output);
          const previous = entry.ready.find(result => result.key === output.key && result.stars === batch.stars && !!result.familyOwned === !!batch.familyOwned); // Output quality remains tied to its actual input quality.
          if (previous) previous.count += completed * definition.yield;
          else entry.ready.push({ ...copy(output), stars: batch.stars, count: completed * definition.yield, ...(batch.familyOwned ? { familyOwned: true } : {}) });
        }
        batch.count -= completed; entry.nextAt += completed * definition.daysPerInput;
        if (!batch.count) entry.queue.shift();
        if (!entry.queue.length) entry.nextAt = null;
        changed = true;
      }
    }
    if (changed) { window.NpcFarmPlots?.invalidateFamilyChoreJobs?.(); deps.saveFarmLayout(); deps.debugLog('Farm production finished queued batches.'); window.FarmPanel?.refreshProductionViews?.(); }
    window.HoneyfuzzleHouse?.tick(buildings, now()); // Establishes due queen colonies; same low-frequency timer, no extra loop.
  }
  function intoBag(result, seeds) { // How many of them this player's bag took.
    if (!seeds && window.CookingSystem?.addQualityStock) return window.CookingSystem.addQualityStock(result.key, result.stars, result.count);
    // Seeds are ungraded; the fallback also supports isolated farm tooling without the cooking runtime.
    const amount = Math.min(result.count, Math.max(0, window.InventoryStacks.MAX_TOTAL - (Number(deps.inventory[result.key]) || 0)));
    if (amount > 0) deps.inventory[result.key] = (Number(deps.inventory[result.key]) || 0) + amount;
    if (!seeds) window.CookingSystem?.recordItemQuality?.(result.key, result.stars, amount);
    return amount;
  }
  // Co-op host: takes ready goods out for a guest, whose own window puts them in their bag (receiveGoods). room: { item key: how many fit }.
  function handOver(id, room) {
    tick();
    const entry = buildings.find(candidate => candidate.id === id);
    if (!entry) return { ok: false, message: 'Building not found.' };
    if (entry.sharedDelivery || entry.ready.some(result => result.familyOwned)) return collectShared(entry, false);
    const previous = copy(entry.ready), left = { ...room }, goods = [];
    for (const result of entry.ready) {
      const amount = Math.min(result.count, Math.max(0, Math.floor(Number(left[result.key])) || 0));
      if (!amount) continue;
      goods.push({ ...copy(result), count: amount });
      result.count -= amount; left[result.key] -= amount;
    }
    if (!goods.length) return { ok: false, message: 'Nothing fits in your bag, or no goods are ready.' };
    entry.ready = entry.ready.filter(result => result.count > 0);
    if (deps.saveFarmLayout() === false) { entry.ready = previous; return { ok: false, message: 'Could not save collection; goods remain at the station.' }; }
    return { ok: true, goods, seeds: catalog[entry.key].family === 'seedMaker', message: '' };
  }
  function receiveGoods(goods, seeds) { // Co-op guest: what the host handed over.
    let collected = 0;
    for (const result of goods) {
      if (seeds) window.CropVarieties?.ensure?.(result.key); else window.ItemProcessing.ensureProcessedItemDef(result);
      collected += intoBag(result, seeds);
    }
    if (seeds) window.CropVarieties?.refreshBrushes?.();
    return { ok: collected > 0, message: 'Collected ' + collected + ' goods.' };
  }
  function collect(id, destination = 'bag') {
    if (!deps.hasFarmPermission('storage')) return { ok: false, message: 'Storage permission required.' };
    tick();
    const entry = buildings.find(candidate => candidate.id === id); // Resolves the live output buffer.
    if (!entry) return { ok: false, message: 'Building not found.' };
    if (coopGuest()) return coopGuest().collect(id, destination, entry.ready);
    if (entry.sharedDelivery || destination === 'storage' || entry.ready.some(result => result.familyOwned)) {
      const all = destination === 'storage';
      const fodder = (entry.sharedDelivery?.goods || entry.ready.filter(result => all || result.familyOwned)).some(result => result.key === 'plantFodder');
      const result = collectShared(entry, destination === 'storage');
      if (result?.ok && fodder) window.HobunjiActivityEvents?.emit('farm_fodder_produced', { amount: 1 });
      return result;
    }
    let collected = 0; // No result disappears when the personal stack limit is reached.
    const previousReady = copy(entry.ready), transfers = []; // Exact admitted grades roll back if either save fails.
    const seeds = catalog[entry.key]?.family === 'seedMaker';
    for (const result of entry.ready) {
      const amount = intoBag(result, seeds); // Actual transferred quantity determines how much remains in the production buffer.
      if (amount > 0) transfers.push({ key: result.key, stars: result.stars, amount });
      result.count -= amount; collected += amount;
    }
    entry.ready = entry.ready.filter(result => result.count > 0);
    if (collected) {
      const layoutSaved = deps.saveFarmLayout() !== false;
      if (!layoutSaved || deps.saveMemberWorldData() === false) {
        for (const transfer of transfers.reverse()) {
          if (catalog[entry.key]?.family !== 'seedMaker' && window.CookingSystem?.consumeQuality) {
            window.CookingSystem.consumeQuality(transfer.key, transfer.stars, transfer.amount);
          } else {
            deps.inventory[transfer.key] -= transfer.amount;
            if (deps.inventory[transfer.key] <= 0) delete deps.inventory[transfer.key];
          }
        }
        entry.ready = previousReady;
        if (layoutSaved && deps.saveFarmLayout() === false) deps.debugLog?.('Collection rollback failed. Check farm data.', 'error');
        return { ok: false, message: 'Could not save collection; goods remain at the station.' };
      }
      if (catalog[entry.key]?.family === 'seedMaker') window.CropVarieties?.refreshBrushes?.();
      const fodder = transfers.filter(transfer => transfer.key === 'plantFodder').reduce((sum, transfer) => sum + transfer.amount, 0);
      if (fodder) window.HobunjiActivityEvents?.emit('farm_fodder_produced', { amount: fodder });
    }
    return { ok: collected > 0, message: collected ? 'Collected ' + collected + ' goods; excess stays here.' : 'Nothing fits in your bag, or no goods are ready.' };
  }
  function open(id, selection = null) {
    if (!deps.hasFarmPermission('storage')) return;
    tick();
    const entry = buildings.find(candidate => candidate.id === id); // Modal reads actual persisted queue and output buffer.
    if (!entry) return;
    if (!mayManage(entry)) { deps.showToast('Only the host can use the Honeyfuzzle Houses for now.', false); return; }
    const definition = catalog[entry.key]; // Label/tier and silo capacity for this building.
    reopenPanel = () => open(id);
    refreshProductionViews(); // The modal can change stock and queue totals without re-opening the underlying Farm tab.
    if (definition.family === 'honeyfuzzleHouse') { window.HoneyfuzzleHouse?.open(entry); return; }
    if (definition.family === 'seedMaker') { openSeedMaker(entry, selection); return; } // Seed and crossbreeding controls have two parent selectors. // One-slot egg/swarm house with its own panel (js/honeyfuzzle-house.js).
    document.getElementById('farmProductionModal')?.remove();
    const modal = document.createElement('div'); // Touch-friendly in-file management and diagnostics.
    modal.id = 'farmProductionModal'; modal.setAttribute('data-farm-guide-production', definition.method || ''); modal.style.cssText = 'position:fixed;inset:0;background:#000b;z-index:11000;display:grid;place-items:center;padding:12px';
    modal.setAttribute('data-ctrl-panel', '');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', definition.label);
    const panel = document.createElement('div'); // Scrollable compact panel fits mobile screens.
    panel.style.cssText = 'background:#27231e;color:#eee;padding:18px;border:1px solid #89785d;border-radius:12px;max-height:85vh;overflow:auto;width:min(520px,90vw)';
    const title = document.createElement('h3'); // Authored labels are assigned as text.
    title.textContent = definition.label; panel.append(title);
    const summary = document.createElement('p'); // Clear player-facing status, without implementation details.
    summary.textContent = definition.family === 'waterSilo' ? `Rainwater: ${Math.round(entry.water)} / ${definition.waterCapacity}. ${entry.irrigationWarning || ''} Connect a trench to the building edge; crops beside that network receive water in Deadgrass.`
      : `${definition.yield}× yield · ${definition.daysPerInput} day per ingredient · ${entry.queue.reduce((total, batch) => total + batch.count, 0)} queued · ${entry.ready.reduce((total, batch) => total + batch.count, 0)} goods ready.`;
    panel.append(summary);
    if (entry.queue.length && entry.nextAt != null) {
      const status = document.createElement('p'); // World-time countdown also works after sleep or while exploring.
      status.className = 'farm-note';
      status.textContent = 'Next batch in ' + Math.max(0, Math.ceil((entry.nextAt - now()) * 24)) + ' in-game hours.';
      panel.append(status);
    }
    const button = (label, action) => { const element = document.createElement('button'); element.textContent = label; element.className = 'settings-small-btn'; element.onclick = action; panel.append(element); return element; }; // Shared touch action builder.
    if (definition.method) {
      const select = document.createElement('select'); // Lists only legal bag/storage input stacks through the recipe authority.
      select.style.cssText = 'width:100%;margin:8px 0';
      select.setAttribute('data-ctrl-default', '');
      select.setAttribute('aria-label', 'Ingredient and source');
      const sharedStock = deps.loadStorage(); // One detached snapshot for the production picker.
      window.CookingSystem?.hydrateStorageDefinitions?.(sharedStock);
      for (const [source, stock] of [['bag', deps.inventory], ['storage', sharedStock]]) for (const [itemKey, count] of Object.entries(stock)) {
        if (!(count > 0) || !outputsFor(entry.key, itemKey)) continue;
        const option = document.createElement('option'); // Item names cannot inject HTML into the menu.
        option.value = JSON.stringify({ source, itemKey }); option.textContent = `${deps.ITEM_DEFS[itemKey].label} · ${count} · ${source === 'bag' ? 'Bag' : 'Farm storage'}`; select.append(option);
      }
      panel.append(select);
      const quantity = document.createElement('input'); // Explicit batch size; no arbitrary queue capacity.
      quantity.type = 'number'; quantity.min = '1'; quantity.step = '1'; quantity.value = '1'; quantity.style.width = '90px'; panel.append(quantity);
      quantity.setAttribute('aria-label', 'Batch quantity');
      if (selection && Array.from(select.options || select.children || []).some(option => option.value === selection.value)) select.value = selection.value;
      if (selection) quantity.value = selection.quantity;
      const reopen = reopenPanel = () => open(id, { value: select.value, quantity: quantity.value });
      button('Queue', () => { if (!select.value) return; const choice = JSON.parse(select.value); const result = enqueue(id, choice.itemKey, Number(quantity.value), choice.source); deps.showToast(result.message, result.ok); reopen(); }).setAttribute('data-farm-guide-action', 'queue');
      button('Queue entire stack', () => { if (!select.value) return; const choice = JSON.parse(select.value); const stock = choice.source === 'bag' ? deps.inventory : deps.loadStorage(); const result = enqueue(id, choice.itemKey, Number(stock[choice.itemKey]), choice.source); deps.showToast(result.message, result.ok); reopen(); }).setAttribute('data-farm-guide-action', 'queue');
      if (definition.family === 'compostBin') button('Fertilize planted crops', () => { const result = fertilize(); deps.showToast(result.message, result.ok); });
      button(entry.sharedDelivery ? 'Retry Farm Storage delivery' : entry.ready.some(batch => batch.familyOwned) ? 'Deliver family goods to storage' : 'Collect goods to Pack', () => { const result = collect(id); deps.showToast(result.message, result.ok); reopen(); }).setAttribute('data-farm-guide-action', 'collect');
      if (entry.ready.length && !entry.sharedDelivery && !entry.ready.some(batch => batch.familyOwned)) button('Deliver goods to Farm Storage', () => { const result = collect(id, 'storage'); deps.showToast(result.message, result.ok); reopen(); }).setAttribute('data-farm-guide-action', 'collect');
      for (const batch of entry.ready) { const line = document.createElement('div'); line.textContent = `${batch.label} · ${batch.count} · ${batch.stars}★${batch.familyOwned ? ' · Farm Storage' : ''}`; panel.append(line); }
    }
    button('Close', () => modal.remove()).setAttribute('data-ctrl-cancel', '');
    const debug = document.createElement('details'); // Mobile-readable state; contains the most recent feature change.
    const heading = document.createElement('summary'); heading.textContent = 'Production diagnostics'; heading.setAttribute('tabindex', '0'); debug.append(heading);
    const text = document.createElement('pre'); text.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere'; text.textContent = JSON.stringify({ mostRecentChange: 'Family processing outputs enter shared Farm Storage directly with exact grades and saved delivery receipts; manual collection still uses the Pack.', starterPlacement: { westOfColumn: STARTER_ENTRANCE_WEST_COL, firstRow: STARTER_SCAN_ROW }, worldTime: now(), building: serialize().find(record => record.id === id), lastError }, null, 2); debug.append(text); panel.append(debug);
    modal.append(panel); document.body.append(modal);
  }
  function connectedCrops(entry, grid) {
    const definition = footprint(entry.key, entry.rot); // Tank perimeter provides all possible trench inlets.
    const queue = [], seen = new Set(), crops = new Map(); // Flood-fill only the live adjacent trench network; topology is never stale.
    const add = (col, row) => { const key = col + ',' + row; if (!seen.has(key) && grid[row]?.[col]?.type === deps.TileType.TRENCH) { seen.add(key); queue.push({ col, row }); } }; // Traverses cardinal trench connections only.
    for (let col = entry.col; col < entry.col + definition.w; col++) { add(col, entry.row - 1); add(col, entry.row + definition.h); }
    for (let row = entry.row; row < entry.row + definition.h; row++) { add(entry.col - 1, row); add(entry.col + definition.w, row); }
    for (let index = 0; index < queue.length; index++) {
      const point = queue[index]; // Neighboring crop identity and current ideal range come from cropData.
      for (const [col, row] of [[point.col - 1, point.row], [point.col + 1, point.row], [point.col, point.row - 1], [point.col, point.row + 1]]) {
        add(col, row);
        const tile = grid[row]?.[col], data = deps.cropData[tile?.crop]; // Raised/normal crop beds retain their existing ideal water definitions.
        if (data && !tile.cropReady) crops.set(col + ',' + row, { tile, data, col, row });
      }
    }
    return { trenches: queue, crops: [...crops.values()] };
  }
  function irrigate(grid, calendar, rainRate = 0, daily = false) {
    if (!deps || grid !== deps.getGrid()) return; // Never modifies town/wilderness water or another world's grid.
    const season = window.CalendarSystem?.currentSeason?.()?.name || window.CalendarSystem?.seasonForDay?.(calendar.day)?.name; // Uses the existing regional calendar authority.
    let changed = false; // Tank persistence is batched by elapsed world time below.
    for (const entry of buildings) {
      const definition = catalog[entry.key]; // Tank size scales independently of recipe output.
      if (definition.family !== 'waterSilo') continue;
      if (calendar.isRaining && (season === 'Stormtide' || season === 'Longpour')) {
        const collected = daily ? definition.waterCapacity / 12 : Math.max(0, rainRate) * (Number(calendar.rainStrength) || 1) * definition.w * definition.h * 12; // Catchment fills over wet-season rain, including day transitions.
        entry.water = Math.min(definition.waterCapacity, entry.water + collected); changed = true;
      }
      if (season !== 'Deadgrass' || entry.water <= 0) continue;
      const network = connectedCrops(entry, grid); // Only crops adjoining this connected network can request irrigation.
      if (!network.crops.length) continue;
      const min = Math.max(...network.crops.map(crop => crop.data.idealMin)); // Compatible crop bands share one trench water head.
      const max = Math.min(...network.crops.map(crop => crop.data.idealMax)); // Never knowingly floods a lower-water crop to satisfy a higher-water one.
      if (min > max) { entry.irrigationWarning = 'Connected crops have incompatible ideal water ranges; use separate trench networks.'; continue; }
      entry.irrigationWarning = '';
      const target = (min + max) / 2 * deps.MAX_WATER; // Mid-band level prevents cycling at the too-dry threshold.
      if (daily) {
        for (const crop of network.crops) {
          if (crop.tile.water >= target) continue;
          const cost = window.FARM_SPECIALIZATIONS_CONFIG.siloReference.waterUnitsPerCropDay * ((crop.data.idealMin + crop.data.idealMax) / 2 / .35); // Small silo supports the declared low-water 24-crop harvest before external multipliers.
          if (entry.water < cost) break;
          entry.water -= cost; crop.tile.water = target; changed = true; // Analytic network delivery when a full day passes without running its individual simulation ticks.
        }
      } else {
        for (const point of network.trenches) {
          const tile = grid[point.row][point.col]; // Pump supplies trench head; the existing cross-tile flow delivers it to crop beds.
          const elevation = network.crops.some(crop => crop.tile.type === deps.TileType.RAISED) ? 1 : 0; // Raised beds require the existing +1-slab head.
          const desired = Math.min(deps.MAX_WATER * (tile.depth ?? 1), target + Math.min(.3, (max - min) * deps.MAX_WATER / 4) + (tile.depth ?? 1) + elevation); // Trench water depth includes its excavated floor offset.
          const amount = Math.min(entry.water, Math.max(0, desired - (Number(tile.water) || 0))); // Slow metered release instead of dumping the full tank.
          if (amount > 0) { entry.water -= amount; tile.water = (Number(tile.water) || 0) + amount; changed = true; }
        }
      }
    }
    if (changed && (daily || now() - (deps.lastTankSaveAt || 0) >= .05)) { deps.lastTankSaveAt = now(); deps.saveFarmLayout(); } // Checkpoint tank water on world-time cadence; never serialize per frame/tile.
  }
  function fertilize(given = null) { // given: compost a co-op guest already paid for.
    if (!deps.hasFarmPermission('plant')) return { ok: false, message: 'Planting permission required.' };
    const changed = []; // Exact tiles changed by this transaction. Compost is consumed once per planted, previously unfertilized crop.
    const owned = given ?? (Number(deps.inventory.compostFertilizer) || 0);
    const grid = deps.getGrid(); // Purchased western land uses negative columns; unpurchased sections have holes.
    const bounds = window.FarmExpansion?.bounds || { minCol: 0, cols: Math.max(0, ...grid.map(row => row?.length || 0)), rows: grid.length };
    for (let row = 0; row < bounds.rows; row++) for (let col = bounds.minCol || 0; col < bounds.cols; col++) {
      const tile = grid[row]?.[col];
      if (!tile?.crop || tile.cropReady || tile.fertilized || changed.length >= owned) continue;
      changed.push(tile);
    }
    const used = changed.length;
    if (used && coopGuest()) return coopGuest().fertilize(used);
    for (const tile of changed) tile.fertilized = true;
    if (used && given == null) deps.inventory.compostFertilizer -= used;
    if (used) {
      const layoutSaved = deps.saveFarmLayout() !== false;
      if (!layoutSaved || (given == null && deps.saveMemberWorldData() === false)) {
        for (const tile of changed) tile.fertilized = false;
        if (given == null) deps.inventory.compostFertilizer += used;
        if (layoutSaved && deps.saveFarmLayout() === false) deps.debugLog?.('Fertilizer rollback failed. Check farm data.', 'error');
        return { ok: false, message: 'Could not save fertilization; compost restored.' };
      }
    }
    return { ok: used > 0, used, message: used ? 'Fertilized ' + used + ' crops for this harvest.' : 'Withdraw compost fertilizer and plant unfertilized crops first.' };
  }
  function inheritedBuffLabel(key, crops = window.CropVarieties) {
    const effects = crops?.effectsOf?.(key); // Shared phenotype data drives actual hybrid cooking buff names and the seed-maker inspector.
    const entries = Object.entries(effects || {}); // Fixed effect stacks are present on non-native cultivars, regardless of ingredient star quality.
    if (!entries.length) return 'None';
    const names = entries.map(([effect, stacks]) => effect[0].toUpperCase() + effect.slice(1) + ' +' + stacks);
    if (key === crops?.produceFamily?.(key)) {
      const traits = entries.map(([effect]) => effect[0].toUpperCase() + effect.slice(1)).join(', '); // Native produce uses cooking's quality multiplier rather than cultivar fixed stacks.
      return traits + ' (native; cooking strength depends on quality)';
    }
    return names.join(', ');
  }
  // Seed-making takes exactly one harvested crop; optionally a second of the same species.
  // Both parent stacks are checked before either is removed, including two from the same source.
  // forGuest: a co-op guest's choices, { source: 'given', itemKey, stars } being a parent out of their own bag.
  function enqueueSeeds(id, first, second = null, forGuest = false) {
    if (!deps?.hasFarmPermission?.('storage')) return { ok: false, message: 'Storage permission required.' };
    const entry = buildings.find(building => building.id === id && catalog[building.key]?.family === 'seedMaker');
    if (!entry) return { ok: false, message: 'Seed maker not found.' };
    const crops = window.CropVarieties; // The same genotype authority used by the trader, farming and cooking systems.
    const family = crops?.produceFamily?.(first?.itemKey);
    if (!family || (second && crops.produceFamily(second.itemKey) !== family))
      return { ok: false, message: 'Choose harvested crops of the same kind. Different crop species cannot cross.' };
    const originalStorage = deps.loadStorage();
    const storage = { ...originalStorage }; // Detached snapshot: a rejected write must not mutate the live storage object.
    const choices = [first, ...(second ? [second] : [])];
    const needed = new Map(); // Source/key counters validate duplicates atomically before moving any item.
    for (const choice of choices) {
      if (forGuest && choice.source === 'given') continue;
      if (!['bag', 'storage'].includes(choice.source)) return { ok: false, message: 'Invalid seed source.' };
      const id = choice.source + ':' + choice.itemKey;
      needed.set(id, { source: choice.source, key: choice.itemKey, count: (needed.get(id)?.count || 0) + 1 });
    }
    for (const value of needed.values()) {
      const stock = value.source === 'bag' ? deps.inventory : storage;
      if ((Number(stock[value.key]) || 0) < value.count) return { ok: false, message: 'Not enough harvested crops for this batch.' };
    }
    if (coopGuest()) return coopGuest().seeds(id, choices);
    const rng = () => window.GameRandom?.random?.() ?? Math.random(); // Uses the same game RNG as harvests when available.
    const offspring = second ? crops.breed(first.itemKey, second.itemKey, rng, { deferProvenance: true })
      : crops.ensure(first.itemKey) || { seedKey: deps.cropData[family]?.seedKey, label: deps.cropData[family]?.label };
    if (!offspring?.seedKey) return { ok: false, message: 'No compatible seeds were produced.' };
    const storageChoices = choices.filter(choice => choice.source === 'storage'); // Reserve all shared parents before touching personal stock or the queue.
    const quality = []; // Both sources contribute their exact reserved quality; family output rules are unchanged.
    for (const choice of storageChoices) {
      const groups = reserveStorageIngredients(storage, choice.itemKey, 1);
      if (!groups) return { ok: false, message: 'Could not reserve stored ingredient.' };
      quality.push(groups[0].stars);
    }
    if (storageChoices.length && deps.saveStorage(storage) === false) return { ok: false, message: 'Could not save ingredient withdrawal.' };
    for (const choice of choices) if (choice.source === 'given') quality.push(choice.stars);
    const bagDebits = []; // Preserve exact parent grades when a queue cannot be committed.
    for (const choice of choices) if (choice.source === 'bag') {
      const stars = Number(deps.consumeInput(choice.itemKey)) || 3;
      bagDebits.push({ key: choice.itemKey, stars }); quality.push(stars);
    }
    const previousQueue = copy(entry.queue), previousAt = entry.nextAt;
    entry.queue.push({ itemKey: first.itemKey, count: 1, stars: Math.min(...quality),
      outputs: [{ key: offspring.seedKey, label: offspring.label + ' Seeds' }] }); // Queue snapshots preserve the generated seed key across saves.
    if (entry.nextAt == null) entry.nextAt = now() + catalog[entry.key].daysPerInput;
    const layoutSaved = deps.saveFarmLayout() !== false;
    if (!layoutSaved || (bagDebits.length && deps.saveMemberWorldData() === false)) {
      entry.queue = previousQueue; entry.nextAt = previousAt;
      for (const debit of bagDebits) {
        if (window.CookingSystem?.addQualityStock) window.CookingSystem.addQualityStock(debit.key, debit.stars, 1);
        else deps.inventory[debit.key] = (deps.inventory[debit.key] || 0) + 1;
      }
      if (storageChoices.length && deps.saveStorage(originalStorage) === false) deps.debugLog?.('Seed maker storage rollback failed.', 'error');
      if (layoutSaved && deps.saveFarmLayout() === false) deps.debugLog?.('Seed maker layout rollback failed.', 'error');
      return { ok: false, message: 'Could not save seed queue; parents restored.' };
    }
    offspring.commitProvenance?.(); // Only an actual saved batch counts as an observed cross.
    const seedCrop = offspring.id || first.itemKey; // Native seed extraction returns no new cultivar ID, so use its harvested parent.
    const buffLabel = inheritedBuffLabel(seedCrop, crops); // Native ingredient power depends on quality; cultivar buffs use their fixed inherited stacks.
    return { ok: true, message: (second ? 'Crossbreeding ' : 'Extracting ') + offspring.label + ' seeds. Cooking traits: ' + buffLabel + '.' };
  }

  function openSeedMaker(entry, selection = null) {
    document.getElementById('farmProductionModal')?.remove();
    const modal = document.createElement('div'); // Reuses the production modal's ID so only one building can be managed at a time.
    modal.id = 'farmProductionModal';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('data-ctrl-panel', '');
    modal.style.cssText = 'position:fixed;inset:0;background:#000b;z-index:11000;display:grid;place-items:center;padding:12px';
    const panel = document.createElement('div'); // Scrollable and touch-sized for mobile planting/breeding.
    panel.style.cssText = 'background:#27231e;color:#eee;padding:18px;border:1px solid #89785d;border-radius:12px;max-height:85vh;overflow:auto;width:min(520px,90vw)';
    const heading = document.createElement('h3'); heading.textContent = '🌱 Seed Maker'; panel.append(heading);
    const status = document.createElement('p'); // Queue and ready totals persist with the farm layout.
    status.textContent = 'One harvest → 2 seeds in 2 game days. Two compatible harvests → 2 crossbred seeds. ' +
      entry.queue.reduce((n, batch) => n + batch.count, 0) + ' queued; ' +
      entry.ready.reduce((n, batch) => n + batch.count, 0) + ' seeds ready.';
    panel.append(status);
    const available = []; // Harvested crop inventory in bag and Farm Storage; seeds and cooked goods never appear.
    const storage = deps.loadStorage();
    for (const [source, stock] of [['bag', deps.inventory], ['storage', storage]]) {
      for (const [itemKey, count] of Object.entries(stock || {})) {
        if (!(count > 0) || !window.CropVarieties?.produceFamily?.(itemKey)) continue;
        window.CropVarieties?.ensure?.(itemKey);
        available.push({ source, itemKey, count, label: deps.ITEM_DEFS[itemKey]?.label || itemKey });
      }
    }
    function selector(label, empty) {
      const title = document.createElement('label'); title.textContent = label; title.style.display = 'block'; panel.append(title);
      const select = document.createElement('select'); select.style.cssText = 'width:100%;margin:8px 0'; select.setAttribute('aria-label', label);
      if (empty) { const option = document.createElement('option'); option.value = ''; option.textContent = 'No second parent — extract seeds'; select.append(option); }
      for (const item of available) {
        const option = document.createElement('option'); option.value = JSON.stringify({ source: item.source, itemKey: item.itemKey });
        option.textContent = item.label + ' ×' + item.count + ' · ' + (item.source === 'bag' ? 'Bag' : 'Farm storage'); select.append(option);
      }
      title.append(select); return select;
    }
    const first = selector('First harvested crop', false); // Input one is always required.
    const second = selector('Second harvested crop (optional)', true);
    if (selection?.first && Array.from(first.options || first.children || []).some(option => option.value === selection.first)) first.value = selection.first;
    if (selection?.second && Array.from(second.options || second.children || []).some(option => option.value === selection.second)) second.value = selection.second; // Crossing is opt-in, not accidental.
    const preview = document.createElement('div'); // Preview inherited buffs as well as color on mobile without devtools.
    preview.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:9px 0 12px;font-size:12px';
    preview.setAttribute('aria-live', 'polite');
    panel.append(preview);
    function renderColorPreview() {
      preview.textContent = '';
      if (!first.value) return;
      const firstItem = JSON.parse(first.value).itemKey; // Select values were authored from filtered inventory, not external JSON.
      const firstFamily = window.CropVarieties?.produceFamily?.(firstItem);
      for (const option of Array.from(second.options || second.children || [])) {
        if (!option.value) continue;
        option.disabled = window.CropVarieties?.produceFamily?.(JSON.parse(option.value).itemKey) !== firstFamily;
      }
      if (second.value && window.CropVarieties?.produceFamily?.(JSON.parse(second.value).itemKey) !== firstFamily) second.value = '';
      const secondItem = second.value ? JSON.parse(second.value).itemKey : null;
      const crops = window.CropVarieties; // Reuses the actual color-mixing calculation, never a separate UI formula.
      const firstColor = crops?.colorOf?.(firstItem);
      const secondColor = secondItem ? crops?.colorOf?.(secondItem) : null;
      const mixed = secondItem ? crops?.blendedColor?.(firstItem, secondItem) : firstColor;
      const swatch = (label, color) => {
        if (!Number.isInteger(color)) return;
        const pill = document.createElement('span');
        pill.style.cssText = 'display:inline-flex;align-items:center;gap:5px';
        const chip = document.createElement('span');
        chip.style.cssText = 'display:inline-block;width:22px;height:22px;border-radius:6px;border:1px solid #aaa';
        chip.style.backgroundColor = '#' + color.toString(16).padStart(6, '0'); // Paints the exact stored 24-bit pigment.
        chip.setAttribute('aria-hidden', 'true');
        pill.append(chip, document.createTextNode(label));
        preview.append(pill);
      };
      swatch('Parent 1', firstColor);
      if (secondItem) swatch('Parent 2', secondColor);
      if (mixed != null) swatch(secondItem ? 'Blended offspring' : 'Resulting seeds', mixed);
      else if (secondItem) preview.append(document.createTextNode('These crop species cannot be crossed.'));
      const parentBuffs = document.createElement('div'); // Show the traits that make imported crops desirable, alongside existing color chips.
      parentBuffs.style.cssText = 'flex-basis:100%;font-size:13px';
      parentBuffs.textContent = secondItem
        ? 'Parent cooking traits: ' + inheritedBuffLabel(firstItem, crops) + ' × ' + inheritedBuffLabel(secondItem, crops)
        : 'Harvest cooking traits: ' + inheritedBuffLabel(firstItem, crops);
      preview.append(parentBuffs);
      for (const parent of [firstItem, secondItem].filter(Boolean)) {
        const provenance = crops?.provenanceFor?.(parent);
        if (!provenance?.routes?.length) continue;
        const history = document.createElement('div'); history.className = 'farm-note'; history.style.flexBasis = '100%';
        history.textContent = (deps.ITEM_DEFS[parent]?.label || parent) + ' — recorded crosses: ' + provenance.routes.slice(0,4).map(route =>
          (deps.ITEM_DEFS[route.parentA]?.label || route.parentA) + ' × ' + (deps.ITEM_DEFS[route.parentB]?.label || route.parentB) + ' (' + route.observations + ')').join(' · ')
          + (provenance.routes.length > 4 || provenance.unrecordedRoutes ? ' · More routes recorded' : '') + '. Cultivar history, not individual stack ancestry.';
        preview.append(history);
      }
      if (secondItem) {
        const outcomes = crops?.possibleOffspringEffects?.(firstItem, secondItem) || []; // Same 50/50 effect-gene selection as the real breeder, without RNG consumption.
        if (outcomes.length) {
          const possibilities = document.createElement('div'); // Preserve the two-effect limit of the existing six-gene model.
          possibilities.style.cssText = 'flex-basis:100%;font-size:13px;line-height:1.5';
          const nativePair = firstItem === secondItem && firstItem === crops?.produceFamily?.(firstItem); // Two unchanged native parents return a native ingredient, not a fixed-strength cultivar.
          const outcomeLabel = outcome => nativePair
            ? inheritedBuffLabel(firstItem, crops)
            : Object.entries(outcome.effects).map(([effect, stacks]) => effect[0].toUpperCase() + effect.slice(1) + ' +' + stacks).join(', ');
          possibilities.textContent = 'Possible offspring buffs (excluding rare mutation): ' +
            outcomes.map(outcome => outcomeLabel(outcome) + ' (' + Math.round(outcome.probability * 100) + '%)').join(' · ');
          preview.append(possibilities);
        }
      }
    }
    first.addEventListener('change', renderColorPreview);
    second.addEventListener('change', renderColorPreview);
    renderColorPreview();
    const button = (label, action) => { const el = document.createElement('button'); el.className = 'settings-small-btn'; el.textContent = label; el.onclick = action; panel.append(el); return el; };
    reopenPanel = () => open(entry.id, { first: first.value, second: second.value });
    button('Queue seeds', () => {
      if (!first.value) return;
      const outcome = enqueueSeeds(entry.id, JSON.parse(first.value), second.value ? JSON.parse(second.value) : null);
      deps.showToast(outcome.message, outcome.ok); open(entry.id, { first: first.value, second: second.value });
    }).disabled = !available.length;
    button('Collect finished seeds', () => { const outcome = collect(entry.id); deps.showToast(outcome.message, outcome.ok); open(entry.id); });
    button('Close', () => modal.remove()).setAttribute('data-ctrl-cancel', '');
    const diagnostics = document.createElement('details'); // Mobile-readable genotype and queue diagnostics.
    const summary = document.createElement('summary'); summary.textContent = 'Seed maker diagnostics'; diagnostics.append(summary);
    const pre = document.createElement('pre'); pre.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere';
    pre.textContent = JSON.stringify({ mostRecentChange: window.CropVarieties?.lastChange, worldTime: now(),
      lastError, queue: entry.queue, ready: entry.ready }, null, 2);
    diagnostics.append(pre); panel.append(diagnostics); modal.append(panel); document.body.append(modal);
  }

  function refreshOpenPanel() { if (document.getElementById('farmProductionModal')) reopenPanel?.(); }
  function productionStatus(entry) {
    const definition = catalog[entry.key]; // Shared row and live refresh text.
    if (definition.family === 'waterSilo') return Math.round(entry.water) + '/' + definition.waterCapacity + ' water';
    const ready = entry.ready.reduce((n, batch) => n + batch.count, 0);
    const queued = entry.queue.reduce((n, batch) => n + batch.count, 0);
    return ready + ' ready · ' + queued + ' queued' + (entry.sharedDelivery ? ' · delivery pending' : '');
  }
  function refreshStatusRows() {
    if (typeof document === 'undefined') return;
    for (const entry of buildings) {
      const status = document.getElementById('farmProductionStatus_' + entry.id); // Preserve the Manage button and its focus path.
      if (!status) continue;
      const text = productionStatus(entry);
      if (status.textContent !== text) status.textContent = text;
    }
  }
  function refreshProductionViews() {
    window.FarmPanel?.refreshProductionViews?.(); // The panel skips DOM work unless it is actually open.
  }
  function renderRows(list, customization = list) {
    if (!deps || !list) return;
    const button = (row, label, action) => { const element = document.createElement('button'); element.className = 'settings-small-btn'; element.textContent = label; element.onclick = action; row.append(element); return element; }; // Farm menu row actions reuse existing small button styling.
    for (const entry of buildings) {
      const row = document.createElement('div'); row.className = 'farm-row'; row.style.flexWrap = 'wrap'; // Specialized facilities have their own working page.
      const name = document.createElement('span'); name.className = 'farm-row-name'; name.textContent = catalog[entry.key].icon + ' ' + catalog[entry.key].label; row.append(name);
      const status = document.createElement('span'); status.className = 'farm-note';
      status.id = 'farmProductionStatus_' + entry.id;
      status.textContent = productionStatus(entry); row.append(status);
      const manage = button(row, 'Manage', () => open(entry.id)); // Read-only farm visitors may inspect status but cannot access production storage.
      manage.setAttribute('data-farm-guide-production', catalog[entry.key].method || ''); // Semantic production type for tutorial emphasis.
      manage.disabled = !mayManage(entry);
      if (manage.disabled) manage.title = deps.hasFarmPermission('storage') ? 'Only the host can use this for now' : 'Storage permission required';
      if (deps.hasFarmPermission('alterFarm')) {
        const editRow = document.createElement('div'); // Layout controls live separately from the working building's Manage action.
        editRow.className = 'farm-row'; editRow.textContent = name.textContent;
        button(editRow, 'Move', () => window.FarmLayoutEditor?.open?.(entry.id)); customization.append(editRow);
      }
      list.append(row);
    }
    if (!buildings.length && list.id === 'farmProductionBuildingList') {
      const empty = document.createElement('div'); // Make a valid, empty production page understandable.
      empty.className = 'farm-note'; empty.textContent = 'No specialized buildings on this farm yet.'; list.append(empty);
    }
    if (deps.hasFarmPermission('alterFarm')) for (const definition of Object.values(catalog)) {
      if (!(deps.inventory[definition.planItem] > 0)) continue;
      const row = document.createElement('div'); row.className = 'farm-row'; // Plans are placed through the farm map, never furniture placement.
      row.textContent = definition.label + ' Plan · ' + deps.inventory[definition.planItem]; button(row, 'Place', () => { if (window.FarmLayoutEditor?.openPlan) window.FarmLayoutEditor.openPlan('production', definition.key); else { arm(definition.key); window.FarmPanel?.showMap?.(); } }); customization.append(row);
    }
    if (placement) { const row = document.createElement('div'); row.className = 'farm-row'; row.textContent = 'Tap the map to place ' + catalog[placement.key].label; button(row, 'Cancel', () => { placement = null; window.FarmPanel.render(); }); list.append(row); }
  }
  function renderShop(list, shopDeps) {
    const townValue = Number(window.TownMine?.getTownValue?.()) || 0; // Larger processor tiers are a Town Value perk at the carpenter.
    for (const definition of Object.values(catalog)) {
      const required = Number(definition.minTownValue) || 0;
      const locked = townValue < required;
      const row = document.createElement('div'); row.className = 'shop-row'; // Every tier remains available independently of starting specialization, once the town is big enough.
      const label = document.createElement('div'); label.className = 'sh-info'; label.textContent = definition.label + ' Plan · ' + definition.price + 'g' + (locked ? ' · 🔒 Requires Town Value ' + required : ''); row.append(label);
      const buy = document.createElement('button'); buy.className = 'shop-buy-btn'; buy.textContent = locked ? 'Locked' : 'Buy'; buy.disabled = locked; // Purchase follows the existing carpenter transaction.
      row.append(buy);
      if (!locked) {
        const maximum = () => (Number(window.TownMine?.getTownValue?.()) || 0) < required ? 0 : window.ShopQuantity.max(shopDeps.inventory, { price: definition.price, grants: { [definition.planItem]: 1 }, stackCap: 9 }); // Preserve the processor plan's existing cap.
        window.ShopQuantity.attach(buy, { maximum, price: definition.price, purchase: quantity => {
          if (!window.ShopQuantity.valid(quantity, maximum())) { shopDeps.showToast('Not enough ganang or plan stack is full.', false); return; }
          shopDeps.inventory.gold -= definition.price * quantity;
          shopDeps.inventory[definition.planItem] = (shopDeps.inventory[definition.planItem] || 0) + quantity;
          shopDeps.saveMemberWorldData();
          shopDeps.buildInventoryGrid();
          shopDeps.showToast('Bought ' + quantity + '× ' + definition.label + ' Plan.', true);
          window.CarpenterShop?.render?.();
        } });
      }
      list.append(row);
    }
  }
  function refreshColors() { for (const entry of buildings) { removeVisual(entry); spawn(entry); } }
  window.FarmProduction = { init, serialize, load, applyShared, clear, arm, placeAt, placePlan, move, rotate, footprint: entry => footprint(entry.key, entry.rot), enqueue, enqueueSeeds, collect, tick, open, refreshOpenPanel, handOver, receiveGoods, renderRows, refreshStatusRows, renderShop, refreshColors,
    familyStorageAccess, createSharedDelivery, creditSharedDelivery, forgetSharedDelivery, forgetSharedDeliveries, isFamilyStation, familyStations, familyJob, inactiveWorkSite, applyFamilyJob, stageInactiveProcessingJobs, applyInactiveProcessorChanges,
    hasPlacement: () => !!placement, cancelPlacement: () => { placement = null; }, outputsFor, canPlace, irrigate, connectedCrops, fertilize, entries: () => buildings, now };
})();
