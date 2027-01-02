(() => {
  'use strict';

  // Farm editor (brush-paint tiles/crops/objects/furniture) and farm
  // layout persistence (the save/load format for the whole farm — tiles,
  // furniture, house pieces, barns, routes). Extracted out of game.js
  // following the same window.<Namespace> + init(deps) pattern as its
  // siblings. This is the highest-stakes extraction so far: it IS the
  // farm save format, so every dependency was individually verified for
  // reassignment before writing a line of this file.
  //
  // farmEditMode/farmEditBrushType/farmEditBrush are read from ~15 other
  // places throughout game.js (NPC dialogue routing, menu gating, pointer
  // handling, computeActionButtons...) that this extraction does not
  // touch, so — unlike _lootPools/_shopStock in loot-rolling.js — these
  // stay real game.js `let`s rather than being relocated here; threaded
  // through as getter+setter pairs instead. Same reasoning for grid/
  // currentArea/_playerData/housePieces/farmBuildings/worldRoutes/
  // worldNpcPaths/worldTransitions/shippingBoxObject/supplyBoxObject/
  // BARN_TIERS/HOUSE_PIECE_CATALOG — all game.js `let`s reassigned
  // elsewhere (BARN_TIERS/HOUSE_PIECE_CATALOG by _applyLoadedShopStock
  // once shop config loads; housePieces/farmBuildings/worldRoutes/etc. by
  // map-editor-import and world-load code) — reusing the exact
  // getHousePieces/getFarmBuildings/getBarnTiers/getHousePieceCatalog/
  // getWorldNpcPaths names other modules' init() calls already
  // established for these same variables, adding matching new ones
  // (getWorldRoutes/getWorldTransitions/getFarmEditBrushType/
  // getFarmEditBrush/setFarmEditMode/setFarmEditBrushType/
  // setFarmEditBrush/setShippingBoxObject/setSupplyBoxObject) where none
  // existed yet. worldObjects/processingFurnitureObjects/
  // interiorFurnitureObjects/PROCESSING_FURNITURE_DEFS/
  // DECORATIVE_FURNITURE_DEFS are `const`s only ever mutated in place, so
  // they're passed by direct reference. scene/interiorScene are also
  // `const`s never reassigned, but this module's init() runs very early
  // (right after createInitialGrid(), before either is declared further
  // down in game.js — same forward-reference position as
  // window.WaterSystem.init() just above it), so they're threaded as
  // getScene()/getInteriorScene() getters instead of plain properties: a
  // plain property would eagerly evaluate the still-undeclared `const`
  // the moment this init() object literal is built and throw.
  let deps = null;
  let _restoringLayoutObjects = false; // Held across the full room/furniture/barn restoration transaction, never across worlds.
  let _restoreProcessingState = null; // Tracks saved processors not yet spawned; blocks writing a partial farm back over the authoritative layout.
  let inactivePlotReceipt = null; // World-scoped marker for a committed metadata patch already reflected by the live grid.
  let pendingHarvestState = null; // World-scoped escrow for harvested crops not yet durably delivered and retired.
  function init(injectedDeps) {
    deps = injectedDeps;
    inactivePlotReceipt = null;
    pendingHarvestState = null; // Never retain another world's in-memory delivery receipts.
    _bindListeners();
  }

  // ── Farm editor ───────────────────────────────────────────────
  function toggleFarmEditMode() {
    // The farm editor freely repaints tiles/crops and drops/removes
    // furniture with no per-brush permission checks, so it's gated at
    // this single entry point instead — only the farm's owner can open it.
    const farmEditMode = deps.getFarmEditMode();
    if (!farmEditMode && !deps.isFarmOwner()) {
      deps.showToast("Only the farm's owner can use the farm editor.", false);
      return;
    }
    const next = !farmEditMode;
    deps.setFarmEditMode(next);
    const panel = document.getElementById('farmEditorPanel');
    const btn   = document.getElementById('farmEditBtn');
    if (panel) panel.style.display = next ? 'flex' : 'none';
    if (btn)   btn.classList.toggle('fed-open', next);
    if (next) {
      window.FarmPlotEditor?.render?.(); // Refresh the spouse/child worker list after marriage, child growth, or save restoration.
      deps.showToast('Farm editor active — click tiles to paint.', true);
    }
  }

  function farmEditorSetBrush(type, value) {
    deps.setFarmEditBrushType(type);
    deps.setFarmEditBrush(value);
    document.querySelectorAll('.fed-btn').forEach(b => b.classList.remove('fed-active'));
    const sel = document.querySelector(`.fed-btn[data-btype="${type}"][data-bval="${value}"]`);
    if (sel) sel.classList.add('fed-active');
  }

  function applyFarmEditBrush(col, row) {
    if (!deps.getFarmEditMode()) return;
    if (!deps.getGrid()[row]?.[col]) return;
    if (deps.getCurrentArea() === 'farm' && deps.isHouseFootprint(col, row)) return;
    const grid = deps.getGrid();
    const tile = grid[row]?.[col];
    if (!tile) return;

    const farmEditBrushType = deps.getFarmEditBrushType();
    const farmEditBrush = deps.getFarmEditBrush();

    if (farmEditBrushType === 'terrain') {
      // Tilled / trench strokes build family plot groups (js/farm-plot-editor.js). Painting into a plot that already has
      // someone assigned only designates the tile — they till or dig it themselves instead of it becoming tilled at once.
      if (window.FarmPlotEditor?.onTerrainPaint?.(col, row, farmEditBrush) === 'designate') { saveFarmLayout(); return; }
      const typeMap = {
        grass: deps.TileType.GRASS, weeds: deps.TileType.WEEDS, rock: deps.TileType.ROCK,
        shrub: deps.TileType.SHRUB, tilled: deps.TileType.TILLED, raised: deps.TileType.RAISED, trench: deps.TileType.TRENCH
      };
      tile.type = typeMap[farmEditBrush] ?? deps.TileType.GRASS;
      if (tile.type === deps.TileType.TRENCH) tile.depth = 1;
      tile.crop = deps.CropType.NONE; tile.cropAge = 0; tile.cropReady = false;
      if (tile.dewPile) { tile.dewPile = null; window.DewVats.removeMesh(col, row); }
      deps.markTileDirty(col, row); window.WaterSystem.recomputeWater(false); saveFarmLayout();
    } else if (farmEditBrushType === 'crop') {
      if (tile.type === deps.TileType.ROCK || tile.type === deps.TileType.SHRUB) tile.type = deps.TileType.TILLED;
      if (tile.type !== deps.TileType.TILLED && tile.type !== deps.TileType.GRASS && tile.type !== deps.TileType.RAISED) tile.type = deps.TileType.TILLED;
      tile.crop = farmEditBrush; tile.cropAge = 50; tile.cropReady = false;
      deps.markTileDirty(col, row); saveFarmLayout();
    } else if (farmEditBrushType === 'object') {
      _editorMoveObject(col, row, farmEditBrush);
    } else if (farmEditBrushType === 'furniture') {
      // Place processing furniture without consuming inventory (editor mode)
      if (!deps.canPlaceFurnitureAt(col, row)) { deps.showToast('Cannot place furniture here.', false); return; }
      const def = deps.PROCESSING_FURNITURE_DEFS[farmEditBrush];
      if (!def) return;
      const obj = deps.makeProcessingFurniture(col, row, farmEditBrush);
      if (obj) { deps.worldObjects.set(col + ',' + row, obj); deps.processingFurnitureObjects.add(obj); saveFarmLayout(); }
    } else if (farmEditBrushType === 'erase') {
      const obj = deps.getWorldObjectAt(col, row);
      if (obj && obj.type === 'processing_furniture') {
        deps.worldObjects.delete(col + ',' + row); obj.reset && obj.reset(); deps.processingFurnitureObjects.delete(obj);
      }
      // Also remove decorative furniture at this tile
      const decIdx = deps.interiorFurnitureObjects.findIndex(o => o.col === col && o.row === row && o.area === 'farm');
      if (decIdx >= 0) {
        const d = deps.interiorFurnitureObjects.splice(decIdx, 1)[0];
        deps.getScene().remove(d.mesh);
        d.mesh.traverse && d.mesh.traverse(child => {
          if (child.geometry) child.geometry.dispose();
          if (child.material) child.material.dispose();
        });
        if (d.light) deps.getScene().remove(d.light);
        window.Music?.unregisterFurnitureSfxSource(d.sfxSource);
        if (deps.DECORATIVE_FURNITURE_DEFS[d.key]?.sit) deps.worldObjects.delete(col + ',' + row);
        deps.unregisterChairNpcStation(d.key, col, row, 'farm');
      }
      tile.type = deps.TileType.GRASS; tile.crop = deps.CropType.NONE; tile.cropAge = 0; tile.cropReady = false;
      if (tile.dewPile) { tile.dewPile = null; window.DewVats.removeMesh(col, row); }
      window.FarmPlotEditor?.onTerrainPaint?.(col, row, 'grass');
      deps.markTileDirty(col, row); window.WaterSystem.recomputeWater(false); saveFarmLayout();
    }
  }

  function _editorMoveObject(col, row, objectType) {
    if (deps.isHouseFootprint(col, row)) { deps.showToast('Cannot place objects on house footprint.', false); return; }
    if (deps.getWorldObjectAt(col, row)) { deps.showToast('Tile already occupied.', false); return; }
    if (objectType === 'sellCrate' && deps.getShippingBoxObject()) {
      const old = deps.getShippingBoxObject();
      deps.worldObjects.delete(old.col + ',' + old.row);
      if (old.mesh) deps.getScene().remove(old.mesh);
      if (old.lid)  deps.getScene().remove(old.lid);
      const nc = window.FarmCrates.makeSellCrate(col, row);
      deps.setShippingBoxObject(nc); deps.worldObjects.set(col + ',' + row, nc);
      saveFarmLayout(); deps.showToast('Shipping box moved.', true);
    } else if (objectType === 'supplyBox' && deps.getSupplyBoxObject()) {
      const old = deps.getSupplyBoxObject();
      deps.worldObjects.delete(old.col + ',' + old.row);
      if (old.mesh) deps.getScene().remove(old.mesh);
      if (old.lid)  deps.getScene().remove(old.lid);
      const nb = window.FarmCrates.makeSupplyBox(col, row);
      deps.setSupplyBoxObject(nb); deps.worldObjects.set(col + ',' + row, nb);
      saveFarmLayout(); deps.showToast('Supply box moved.', true);
    }
  }

  // ── Farm layout persistence ───────────────────────────────────
  // Namespaced per world so separate worlds never bleed into each other's
  // farm. worldId isn't known until onboarding's hobunjiPlayerReady event
  // fires (after this module's synchronous init already ran once), so
  // early calls fall back to the legacy unnamespaced key — spawnPlayerAvatar
  // re-reads and re-applies the correctly-namespaced layout once the real
  // worldId is known (see the resync block there).
  const FARM_LAYOUT_KEY = 'hobunji_farm_layout_v3';
  const LINKED_WINDOW_BACKUP_KEY = 'hobunji_farm_linked_window_backup_v1'; // Separate per-world safety copy survives older builds that rewrite layout.decor without recognizing linked windows.
  const LINKED_WINDOW_KEYS = new Set(['simpleWindow', 'crossbarWindow', 'wideWindow']); // Current linked-window catalog; backup is intentionally narrow so ordinary deleted furniture never resurrects.

  const layoutWorldId = () => (window.__hobunjiPlayerProfile || deps.getPlayerData())?.worldId; // Same identity for layout and metadata transactions.
  function farmLayoutKey() {
    const worldId = layoutWorldId();
    return window.FarmMembership?.farmLayoutKey?.(worldId) || (worldId ? (FARM_LAYOUT_KEY + ':' + worldId) : FARM_LAYOUT_KEY);
  }

  function linkedWindowBackupKey() {
    const worldId = (window.__hobunjiPlayerProfile || deps.getPlayerData())?.worldId;
    return worldId ? (LINKED_WINDOW_BACKUP_KEY + ':' + worldId) : LINKED_WINDOW_BACKUP_KEY;
  }

  function parseStoredJson(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  function cloneDecorRecord(record) {
    return record && typeof record === 'object' ? JSON.parse(JSON.stringify(record)) : null; // Detaches carried-forward records from parsed storage objects before mutation.
  }

  function decorRecordIdentity(record) {
    if (record?.id) return 'id:' + record.id; // Stable runtime id is authoritative whenever present.
    return ['fallback', record?.key || '', record?.area || 'farm', record?.col ?? '', record?.row ?? '', record?.rotYDeg ?? 0].join(':'); // Legacy id-less decor still gets deterministic de-duplication.
  }

  function isLinkedWindowPrimaryRecord(record) {
    if (!record || record.derivedLinkedWindow) return false;
    const link = record.wallPlacement?.houseWindowLink;
    if (link?.role === 'derived') return false;
    return LINKED_WINDOW_KEYS.has(record.key) || (link?.role === 'primary' && (!link.primaryId || link.primaryId === record.id)); // Includes current window keys plus future linked-window aliases carrying canonical metadata.
  }

  function appendMissingDecor(target, records, predicate = () => true) {
    const seen = new Set((target || []).map(decorRecordIdentity)); // Existing live/current records always win over carried copies.
    for (const record of records || []) {
      if (!record || record.derivedLinkedWindow || !predicate(record)) continue;
      const identity = decorRecordIdentity(record);
      if (seen.has(identity)) continue;
      const copy = cloneDecorRecord(record);
      if (!copy) continue;
      target.push(copy);
      seen.add(identity);
    }
  }

  function preserveUnknownDecorRecords(layout, previousLayout) {
    appendMissingDecor(layout.decor, previousLayout?.decor, record => !deps.DECORATIVE_FURNITURE_DEFS?.[record.key]); // A build that cannot instantiate a newer decor type must carry its serialized record forward unchanged.
  }

  function readLinkedWindowBackup() {
    const parsed = parseStoredJson(linkedWindowBackupKey());
    return Array.isArray(parsed?.decor) ? parsed.decor : []; // Sidecar is deliberately tiny and contains only inventory-backed linked-window primaries.
  }

  function mergeLinkedWindowBackup(layout) {
    if (!layout || layout.version !== 3) return layout;
    layout.decor = Array.isArray(layout.decor) ? layout.decor : [];
    appendMissingDecor(layout.decor, readLinkedWindowBackup(), isLinkedWindowPrimaryRecord); // Returning from an older branch rehydrates windows before normal FarmEditor restoration runs.
    return layout;
  }

  function writeLinkedWindowBackup(layout, previousLayout) {
    const decor = (layout?.decor || []).filter(isLinkedWindowPrimaryRecord).map(cloneDecorRecord).filter(Boolean);
    if (decor.length) {
      localStorage.setItem(linkedWindowBackupKey(), JSON.stringify({ version: 1, decor }));
      return;
    }
    const previousWindows = (previousLayout?.decor || []).filter(isLinkedWindowPrimaryRecord); // A prior authoritative record distinguishes removal from an older build's omission.
    const existingBackup = readLinkedWindowBackup();
    if (!previousWindows.length && existingBackup.length) return; // Preserve the only surviving copy after an old-branch wipe or an early startup save.
    const stillMounted = previousWindows.some(record => !!window.WallOrnamentPlacement?.getPlayerPlacement?.(record.id)); // Durable wall placement proves a transiently absent mesh still exists.
    if (stillMounted) {
      localStorage.setItem(linkedWindowBackupKey(), JSON.stringify({ version: 1, decor: previousWindows.map(cloneDecorRecord).filter(Boolean) }));
      return;
    }
    localStorage.removeItem(linkedWindowBackupKey()); // Prior saved window plus no live record and no wall placement is the intentional-removal signal.
  }
  function restorePendingHarvests(layout) {
    pendingHarvestState = {
      key: farmLayoutKey(), // State is invalidated when the current world changes.
      deliveries: Array.isArray(layout?.pendingFamilyHarvests) ? layout.pendingFamilyHarvests.slice() : [],
      credited: new Set(), // Receipt status is recovered from shared stock by the idempotent delivery API.
      recovered: new Set((Array.isArray(layout?.pendingFamilyHarvests) ? layout.pendingFamilyHarvests : []).map(delivery => delivery.id)), // Restored cultivar definitions may need lazy registration before credit.
      cleanup: new Set(Array.isArray(layout?.retiredFamilyHarvestReceipts) ? layout.retiredFamilyHarvestReceipts : []), // Persisted IDs whose layout records were safely removed.
      retryAt: 0,
    };
  }

  // A plot operation owns only the affected tile fields. Live and inactive
  // workers share this exact validation/after-state, including water/depth.
  function planFamilyPlotChange(job, c, r, crop, plotId) {
    const tile = deps.getGrid()[r]?.[c], T = deps.TileType, NONE = deps.CropType.NONE;
    if (!tile || tile.dewPile || deps.isHouseFootprint?.(c, r) || deps.worldObjects?.has(c + ',' + r)) return null;
    const assigned = window.FarmPlotEditor?.plots?.().find(p => p.tiles?.some(t => t[0] === c && t[1] === r));
    if (plotId && (!assigned || assigned.id !== plotId || assigned.kind !== (job === 'dig' ? 'dig' : 'till'))) return null;
    const after = { type: tile.type, depth: tile.depth || 0, water: tile.water || 0, crop: tile.crop || NONE,
      cropAge: tile.cropAge || 0, cropReady: !!tile.cropReady, fertilized: !!tile.fertilized, stress: tile.stress || '', dewPile: tile.dewPile || '' };
    if (job === 'till' && !tile.crop && [T.GRASS, T.WEEDS, T.TRENCH].includes(tile.type)) {
      Object.assign(after, { type: T.TILLED, depth: 0, water: 0 });
    } else if (job === 'dig' && !tile.crop && [T.GRASS, T.WEEDS, T.TRENCH, T.TILLED, T.RAISED].includes(tile.type)) {
      Object.assign(after, { type: T.TRENCH, depth: 1, water: 0, crop: NONE, cropAge: 0, cropReady: false });
    } else if (job === 'seed' && crop && !tile.crop && [T.TILLED, T.RAISED].includes(tile.type)) {
      Object.assign(after, { crop, cropAge: 0, cropReady: false, stress: '' });
    } else if (job === 'harvest' && tile.crop && tile.cropReady && (!crop || tile.crop === crop)) {
      Object.assign(after, { crop: NONE, cropAge: 0, cropReady: false, fertilized: false, stress: '' });
    } else return null;
    return { c, r, after };
  }

  function planInactiveDewRemoval(c, r, color) {
    const tile = deps.getGrid()[r]?.[c];
    if (!color || tile?.dewPile !== color) return null;
    return { c, r, beforeDewPile: color, after: { type: tile.type, depth: tile.depth || 0, water: tile.water || 0,
      crop: tile.crop || deps.CropType.NONE, cropAge: tile.cropAge || 0, cropReady: !!tile.cropReady,
      fertilized: !!tile.fertilized, stress: tile.stress || '', dewPile: '' } };
  }

  function applyFamilyPlotChanges(changes) {
    const grid = deps.getGrid();
    if (!Array.isArray(changes) || !changes.length || changes.some(({ c, r, after }) => !grid[r]?.[c] || !after)) return false;
    for (const { c, r, after } of changes) Object.assign(grid[r][c], after);
    try {
      for (const { c, r, beforeDewPile } of changes) {
        if (beforeDewPile) window.DewVats?.removeMesh?.(c, r);
        deps.markTileDirty(c, r);
      }
      if (deps.getCurrentArea() === 'farm') window.WaterSystem?.recomputeWater?.(false);
    } catch (error) { console.warn('Family plot visual refresh failed', error); }
    return true;
  }

  // The metadata commit has already paid seeds, credited harvests, and
  // charged the correct worker. Apply its absolute after-state exactly once.
  // If layout persistence fails, the same receipt travels with any later
  // layout capture; a reload overlays the pending patch before grid restore.
  function flushInactivePlotJob() {
    const worldId = layoutWorldId(), store = window.WorldMetaStore;
    if (!worldId || !store?.loadPendingInactivePlotJob) return true;
    const pending = store.loadPendingInactivePlotJob(worldId);
    if (!pending) return true;
    const key = farmLayoutKey(), saved = parseStoredJson(key);
    if (saved?.inactivePlotReceipt === pending.id) {
      const ok = store.acknowledgeInactivePlotJob(worldId, pending.id);
      if (ok && inactivePlotReceipt?.key === key && inactivePlotReceipt.id === pending.id) inactivePlotReceipt.pending = false;
      return ok;
    }
    if (inactivePlotReceipt?.key !== key || inactivePlotReceipt.id !== pending.id) {
      // Each detached transaction changes one layout domain, or a paired dew/vat input. Validate the
      // entire patch before mutating live state, then persist its receipt.
      const tiles = pending.tiles || [], troughs = pending.troughs || [], processors = pending.processors || [];
      if (!validateInactiveLayoutPatch(saved, pending)) return false;
      if (pending.kind === 'vat-dew') {
        // Processor changes validate their entire set before mutation. Ensure every dew
        // tile is still present before applying either side of this composite receipt.
        const grid = deps.getGrid();
        if (tiles.some(tile => grid[tile.r]?.[tile.c]?.dewPile !== tile.beforeDewPile)
          || !window.FarmProduction?.applyInactiveProcessorChanges?.(processors)) return false;
        if (!applyFamilyPlotChanges(tiles)) return false;
      } else {
        if (tiles.length && !applyFamilyPlotChanges(tiles)) return false;
        if (troughs.length && !window.FarmAnimals?.applyInactiveTroughChanges?.(troughs)) return false;
        if (processors.length && !window.FarmProduction?.applyInactiveProcessorChanges?.(processors)) return false;
      }
      inactivePlotReceipt = { key, id: pending.id, pending: true };
    }
    // Do not replay the after-state if the live tile has changed since it was applied.
    return saveFarmLayout() && !store.loadPendingInactivePlotJob(worldId);
  }

  // Shared check for both pre-payment verification and disk recovery. The
  // old plot receipt name is retained for already-authored save compatibility.
  function validateInactiveLayoutPatch(layout, pending) {
    if (layout?.version !== 3 || !pending?.id) return false;
    const tiles = pending.tiles || [], troughs = pending.troughs || [], processors = pending.processors || [];
    if (![tiles, troughs, processors].every(Array.isArray)) return false;
    const vatDew = pending.kind === 'vat-dew'; // Only the dedicated paired input receipt may span domains.
    if (vatDew) {
      if (!tiles.length || troughs.length || tiles.length !== processors.length
        || new Set(tiles.map(tile => tile.c + ',' + tile.r)).size !== tiles.length
        || new Set(tiles.map(tile => tile.vatId)).size !== tiles.length
        || !tiles.every(tile => tile.beforeDewPile && tile.after?.dewPile === ''
          && layout.tiles?.some(old => old.c === tile.c && old.r === tile.r && old.dewPile === tile.beforeDewPile)
          && processors.some(patch => patch.id === tile.vatId && patch.kind === 'furniture'
            && patch.after?.source === 'family' && patch.after.familyVatDewColor === tile.beforeDewPile))) return false;
    } else if ([tiles, troughs, processors].filter(list => list.length).length !== 1) return false;
    return tiles.every(tile => Number.isInteger(tile.c) && Number.isInteger(tile.r) && tile.after)
      && troughs.every(patch => Array.isArray(patch.after) && layout.buildings?.some(barn => barn.id === patch.id && barn.kind === 'barn' && barn.tier === patch.tier && barn.stage === 'built'))
      && new Set(processors.map(patch => patch.id)).size === processors.length
      && processors.every(patch => {
        if (patch.kind !== 'furniture') return patch.after && Array.isArray(patch.after.queue) && Array.isArray(patch.after.ready)
          && layout.productionBuildings?.some(entry => entry.id === patch.id && entry.key === patch.key);
        const after = patch.after; // Absolute small-station job, null when the ledger has credited collection.
        const placement = layout.furniture?.find(entry => entry.key === patch.key && entry.col === patch.c && entry.row === patch.r);
        return Number.isSafeInteger(patch.c) && Number.isSafeInteger(patch.r) && patch.id === 'processor_' + patch.key + '_' + patch.c + '_' + patch.r
          && !!placement && !placement.job?.sharedDelivery && (after === null ? !!placement.job : !placement.job)
          && (after === null || (['timed','aging'].includes(after?.kind) && (after.source === 'family-chore' || (vatDew && after.kind === 'timed' && after.source === 'family'
              && after.familyVatOwnerId && after.familyVatWorkerId && after.familyVatDewColor))
            && Array.isArray(after.outputs) && after.outputs.length > 0 && Number.isFinite(after.readyAtGameHour)));
      });
  }

  function recoverInactivePlotLayout(layout) {
    const worldId = layoutWorldId(), store = window.WorldMetaStore;
    if (!worldId || !store?.loadPendingInactivePlotJob) return layout;
    let pending; // A damaged metadata record must not hide the existing farm layout.
    try { pending = store.loadPendingInactivePlotJob(worldId); } catch { return layout; }
    if (!pending || layout?.version !== 3) return layout;
    if (layout.inactivePlotReceipt === pending.id) {
      store.acknowledgeInactivePlotJob(worldId, pending.id);
      return layout;
    }
    // Farm layout is an absolute sparse snapshot. Replace just these cells
    // and moisture entries; preserve all later unrelated construction.
    if (!validateInactiveLayoutPatch(layout, pending)) return layout;
    const pendingTiles = pending.tiles || [], pendingTroughs = new Map((pending.troughs || []).map(patch => [patch.id, patch.after]));
    const pendingProcessors = new Map((pending.processors || []).filter(patch => patch.kind !== 'furniture').map(patch => [patch.id, patch.after]));
    const pendingFurniture = new Map((pending.processors || []).filter(patch => patch.kind === 'furniture').map(patch => [patch.id, patch.after]));
    const edited = new Set(pendingTiles.map(tile => tile.c + ',' + tile.r));
    const tiles = (layout.tiles || []).filter(tile => !edited.has(tile.c + ',' + tile.r));
    const water = (layout.water || []).filter(([c, r]) => !edited.has(c + ',' + r));
    for (const { c, r, after } of pendingTiles) {
      const { water: moisture, stress, ...fields } = after;
      tiles.push({ c, r, ...fields });
      if (moisture > 0) water.push([c, r, moisture]);
    }
    layout = { ...layout, tiles, water, inactivePlotReceipt: pending.id };
    if (pendingTroughs.size) layout.buildings = layout.buildings.map(barn => pendingTroughs.has(barn.id) ? { ...barn, troughs: pendingTroughs.get(barn.id) } : barn);
    if (pendingProcessors.size) layout.productionBuildings = layout.productionBuildings.map(entry => pendingProcessors.has(entry.id) ? { ...entry, ...pendingProcessors.get(entry.id) } : entry);
    if (pendingFurniture.size) layout.furniture = layout.furniture.map(entry => {
      const id = 'processor_' + entry.key + '_' + entry.col + '_' + entry.row;
      if (!pendingFurniture.has(id)) return entry;
      const { job: previousJob, ...placement } = entry; // Collection removes the job only, not the furniture or its rotation.
      const after = pendingFurniture.get(id);
      return after === null ? placement : { ...placement, job:after };
    });
    try {
      localStorage.setItem(farmLayoutKey(), JSON.stringify(layout));
      store.acknowledgeInactivePlotJob(worldId, pending.id);
    } catch { /* Return the recovered layout even if the disk copy still needs retry. */ }
    return layout;
  }

  function commitFamilyHarvest(c, r, itemKey, stars) {
    const tile = deps.getGrid()[r]?.[c]; // Revalidate the live ripe crop before taking custody.
    const production = window.FarmProduction;
    const storage = production?.familyStorageAccess?.();
    if (!tile?.crop || !tile.cropReady || !storage || !production.createSharedDelivery) return false;
    const checkStock = { ...storage.load() }; // Reject invalid definitions/grades before putting produce into durable escrow.
    if (!window.CookingSystem?.stageStorageOutput?.(checkStock, itemKey, stars, 1)) return false;
    if (pendingHarvestState?.key !== farmLayoutKey()) restorePendingHarvests(parseStoredJson(farmLayoutKey()));
    const state = pendingHarvestState; // The layout save and the delivery entry share one authoritative world record.
    const delivery = production.createSharedDelivery([{ key: itemKey, stars, count: 1 }], true);
    const before = { crop: tile.crop, cropAge: tile.cropAge, cropReady: tile.cropReady, fertilized: tile.fertilized, stress: tile.stress };
    state.deliveries.push(delivery);
    Object.assign(tile, { crop: deps.CropType.NONE, cropAge: 0, cropReady: false, fertilized: false, stress: '' });
    if (!saveFarmLayout()) {
      state.deliveries = state.deliveries.filter(entry => entry.id !== delivery.id);
      Object.assign(tile, before);
      return false; // No shared credit has occurred; the plant remains available.
    }
    flushFamilyHarvests(true); // A transient storage failure leaves durable escrow, not a duplicated crop.
    return true;
  }

  function cleanupHarvestReceipts(state) {
    if (state.cleanup.size && window.FarmProduction?.forgetSharedDeliveries?.([...state.cleanup])) state.cleanup.clear(); // Retry safely even if the primary layout committed before a quota error or crash.
  }

  function flushFamilyHarvests(force = false) {
    const state = pendingHarvestState; // No work or storage reads on ordinary scheduler ticks.
    if (!state || (!state.cleanup.size && state.credited.size === state.deliveries.length) || state.key !== farmLayoutKey() || window.__hobunjiGameStarted !== true || _restoringLayoutObjects) return;
    if (!force && Date.now() < state.retryAt) return;
    const production = window.FarmProduction;
    if (!production?.creditSharedDelivery) return;
    state.retryAt = Date.now() + 5000; // Retry blocked delivery at low frequency, independent of worker availability.
    cleanupHarvestReceipts(state);
    let changed = false;
    for (const delivery of state.deliveries) {
      if (state.credited.has(delivery.id)) continue;
      if (state.recovered.has(delivery.id)) for (const output of delivery.goods || []) window.CropVarieties?.ensure?.(output.key);
      if (!production.creditSharedDelivery(delivery)) break;
      state.recovered.delete(delivery.id);
      state.credited.add(delivery.id); // Keep the persisted escrow until a later successful layout save removes it.
      changed = true;
    }
    if (changed) {
      window.NpcFarmPlots?.invalidateFamilyChoreJobs?.();
      window.FarmPanel?.refreshProductionViews?.();
    }
  }

  function cabinRemovalContents(plan, previousLayout) {
    const ids = new Set(plan.pieceIds); // Match persisted and unresolved records, not only currently rendered furniture.
    const inside = (record, rect) => Number.isFinite(record.col) && Number.isFinite(record.row)
      && record.col >= rect.col && record.col < rect.col+rect.w && record.row >= rect.row && record.row < rect.row+rect.h;
    const mountedHere = placement => ids.has(placement?.houseWindowLink?.binding?.pieceId) || ids.has(placement?.cabinWallMount?.pieceId)
      || (Array.isArray(placement?.wallPoint) && inside({col:placement.wallPoint[0],row:placement.wallPoint[2]},plan.slotBounds)); // Includes orphaned indoor mounts whose mesh/record failed to restore.
    const belongs = record => ids.has(record.ownerPieceId) || mountedHere(record.wallPlacement)
      || (record.area === 'interior' && inside(record,plan.slotBounds))
      || (record.area === 'farm' && plan.exterior.some(rect => inside(record,rect)));
    return [...(previousLayout?.decor || []), ...readLinkedWindowBackup(), ...deps.interiorFurnitureObjects].some(belongs)
      || Object.values(window.WallOrnamentPlacement?.getAllPlayerPlacements?.() || {}).some(mountedHere);
  }

  // Once the farm and its production buildings are up: cabins from before they were 3×2 (HousePieces.widenOldCabins).
  // A linked window, or an ornament on an outside wall, is tied to the old wall; one on the east wall indoors would hang in mid-air.
  function widenOldCabins() {
    if (!deps || window.HobunjiCoopGuest) return []; // A guest's farm is as the host has it.
    const layout = loadFarmLayout();
    const placements = [...(layout?.decor || []), ...readLinkedWindowBackup()].map(record => record.wallPlacement || record)
      .concat(Object.values(window.WallOrnamentPlacement?.getAllPlayerPlacements?.() || {}));
    return window.HousePieces.widenOldCabins((entry, east) => {
      const room = window.FarmhouseRoomPlanner.roomRect(entry), within = (at, from, to) => at > from && at < to;
      return placements.some(placement => placement?.houseWindowLink?.binding?.pieceId === entry.id || placement?.cabinWallMount?.pieceId === entry.id
          || (Array.isArray(placement?.wallPoint) && within(placement.wallPoint[0], room.col + room.w - 0.75, room.col + room.w + 0.75)
            && within(placement.wallPoint[2], room.row - 0.5, room.row + room.h + 0.5)))
        || deps.interiorFurnitureObjects.some(item => item.area === 'farm' && within(item.col, east.col - 1, east.col + east.w) && within(item.row, east.row - 1, east.row + east.h));
    });
  }

  function validateCabinRemoval(plan, previousLayout) {
    if (!plan?.homeId || !window.FarmAccess?.canDemolishVacantCabin?.(plan.homeId)) throw new Error('Only the owner may demolish an unassigned cabin.');
    const savedRooms = previousLayout?.housePieces?.filter(piece => piece.homeId === plan.homeId) || [];
    const matchesPlan = piece => {
      const live = plan.exterior.find(rect => rect.id === piece.id);
      return !!live && ['col','row','w','h','stage','cabinSlot'].every(key => live[key] === piece[key]);
    };
    if (previousLayout?.version !== 3 || previousLayout.demolishedCabins?.includes(plan.homeId)
      || !savedRooms.some(piece => piece.id === 'cabin:'+plan.homeId && piece.stage === 'built')
      || savedRooms.length !== plan.pieceIds.length || !savedRooms.every(matchesPlan))
      throw new Error('The saved cabin does not match the restored cabin. Save and try again.');
    if (cabinRemovalContents(plan,previousLayout)) throw new Error('Empty the cabin of furniture, windows and wall decorations first, then save.');
  }

  const preparedCabinRemovals = new WeakSet(); // Only an actual preflight can bypass the established-residence capture barrier.
  function prepareVacantCabinRemoval(homeId, rooms) {
    try {
      const slotBounds = window.FarmhouseRoomPlanner?.cabinSlotBounds?.(rooms.find(room=>room.id==='cabin:'+homeId)?.cabinSlot);
      if (!slotBounds) throw new Error('Cabin interior could not be verified.');
      const plan = {homeId,pieceIds:rooms.map(room=>room.id),slotBounds,
        exterior:rooms.map(({id,col,row,w,h,stage,cabinSlot})=>({id,col,row,w,h,stage,cabinSlot}))}; // Passed only to the explicit whole-cabin save.
      validateCabinRemoval(plan,parseStoredJson(farmLayoutKey()));
      preparedCabinRemovals.add(plan);
      return {ok:true,plan};
    } catch (error) { return {ok:false,message:error.message}; }
  }

  // Expected, transient hydration blocks (startup/restore still in flight)
  // are tagged so saveFarmLayout can log them at debug level instead of
  // console.error; the save is still refused exactly as before. Genuine
  // failures (e.g. processing stations that failed to restore) stay untagged.
  function hydrationBlockedError(message) {
    const error = new Error(message);
    error.hobunjiHydrationBlocked = true;
    return error;
  }

  // The saved form of everything placed on the farm. Also read by js/coop-farm-objects.js.
  function furnitureRecords() {
    const records = [];
    deps.processingFurnitureObjects.forEach(obj => {
      const job = obj.getJob && obj.getJob();
      records.push({ key: obj.furnitureKey, col: obj.col, row: obj.row, rotYDeg: obj.rotYDeg || 0, ...(job ? { job } : {}) });
    });
    return records;
  }

  function decorRecords() {
    const records = [];
    const wallPlacements = window.WallOrnamentPlacement?.getAllPlayerPlacements?.(); // One detached world-sidecar snapshot for the entire decor serialization.
    deps.interiorFurnitureObjects.forEach(obj => {
      if (obj.derivedLinkedWindow) return; // Opposite-side farmhouse windows are runtime derivatives; only the inventory-backed primary belongs in the authoritative decor save.
      records.push({ id: obj.id, key: obj.key, col: obj.col, row: obj.row, area: obj.area,
        tableId: obj.tableId || null, tableAttachment: obj.tableAttachment || null, npcStationId: obj.npcStationId || null, surfaceItems: obj.surfaceItems || null, serviceId: obj.serviceId || null,
        npcWardrobeFor: obj.npcWardrobeFor || null, // Shared NPC inventory owner of this exact placed chest/wardrobe; duplicates intentionally use one character ID.
        patternOverrides: obj.patternOverrides || null, rotYDeg: obj.rotYDeg || 0, ownerPieceId: obj.ownerPieceId || null,
        widthTiles: obj.key === 'rug' && Number.isInteger(obj.widthTiles) ? obj.widthTiles : null,
        heightTiles: obj.key === 'rug' && Number.isInteger(obj.heightTiles) ? obj.heightTiles : null, // Per-instance woven-rug dimensions are kept across world reloads.
        rugLayer: obj.key === 'rug' ? Math.max(0, Math.min(32, Number(obj.rugLayer) || 0)) : null, // Rug stack layer survives reloads independently of its size.
        localCol: Number.isFinite(obj.localCol) ? obj.localCol : null,
        localRow: Number.isFinite(obj.localRow) ? obj.localRow : null,
        wallPlacement: (wallPlacements ? (Object.hasOwn(wallPlacements, obj.id) ? wallPlacements[obj.id] : null) : window.WallOrnamentPlacement?.getPlayerPlacement?.(obj.id)) || null }); // Primary wall-space link is sufficient to deterministically regenerate the opposite-side peer after rebuild.
    });
    return records;
  }

  function housePieceRecords(housePieces = deps.getHousePieces()) {
    return housePieces.map(p => ({
      id: p.id, ...(p.homeId ? { homeId: p.homeId, cabinSlot: p.cabinSlot, ...(p.authoredW ? { authoredW: p.authoredW, authoredH: p.authoredH } : {}) } : {}), pieceKey: p.pieceKey, col: p.col, row: p.row, w: p.w, h: p.h, stage: p.stage, roofAxis: p.roofAxis || null,
      features: (p.features || []).map(f => ({ id: f.id, type: f.type, lx: f.lx, ly: f.ly, side: f.side, edgeSlot: f.edgeSlot, interiorShift: Math.max(-1, Math.min(1, Math.trunc(Number(f.interiorShift) || 0))), autoGenerated: !!f.autoGenerated })), // Per-feature interior-only alignment survives room movement and save/load.
    }));
  }

  function buildingRecords(farmBuildings = deps.getFarmBuildings()) {
    return farmBuildings.map(b => ({ id: b.id, kind: b.kind, tier: b.tier, col: b.col, row: b.row, w: b.w, h: b.h, stage: b.stage, ...(b.rot ? { rot: b.rot } : {}), ...(b.troughs ? { troughs: b.troughs } : {}) }));
  }

  // What a co-op host tells its guests about: every placed thing, or null while the farm is not whole.
  function placedRecords() {
    if (_restoringLayoutObjects || window.__hobunjiGameStarted !== true || _restoreProcessingState?.pending.size) return null;
    const production = window.FarmProduction?.serialize?.(), sellCrate = deps.getShippingBoxObject(), supplyBox = deps.getSupplyBoxObject();
    if (!production) return null;
    return { furniture: furnitureRecords(), decor: decorRecords(), buildings: buildingRecords(), production,
      house: { pieces: housePieceRecords(), fixtures: window.HousePieces.getFixtureInventory(), partitions: window.FarmhouseRoomPlanner?.serialize?.() || null },
      objects: { sellCrate: sellCrate ? [sellCrate.col, sellCrate.row] : null, supplyBox: supplyBox ? [supplyBox.col, supplyBox.row] : null, birdCoop: window.MessengerCoop?.position?.() || null } };
  }

  // Co-op guest: changes placed things without anything saving or repairing the half-changed farm meanwhile.
  function whileRestoring(change) {
    const nested = _restoringLayoutObjects;
    _restoringLayoutObjects = true;
    try { return change(); } finally { _restoringLayoutObjects = nested; }
  }

  // Co-op guest: makes the host's layout the stored one, so this window's own saves build on it.
  function storePlaced(records) {
    const key = farmLayoutKey(), layout = parseStoredJson(key) || { version: 3, tiles: [] };
    const { house, production, ...rest } = records;
    Object.assign(layout, rest);
    if (production) layout.productionBuildings = production;
    if (house) Object.assign(layout, { housePieces: house.pieces, architecturalInventory: house.fixtures, farmhousePartitions: house.partitions, demolishedCabins: house.demolished || [] });
    localStorage.setItem(key, JSON.stringify(layout));
  }

  const demolishedCabins = () => parseStoredJson(farmLayoutKey())?.demolishedCabins || [];

  function captureFarmLayout(previousLayout = parseStoredJson(farmLayoutKey()), options = null) {
    const key = farmLayoutKey(); // The restore barrier is world-specific; switching worlds cannot inherit another world's failure.
    if (_restoringLayoutObjects) throw hydrationBlockedError('Farm layout capture blocked: world objects are still being restored.');
    const allowStarterGrant = options?.allowStartupStarterGrant === true
      && !!(window.__hobunjiPlayerProfile || deps.getPlayerData())?.worldId
      && _restoreProcessingState?.key === key
      && _restoreProcessingState.complete === true
      && _restoreProcessingState.pending.size === 0; // FarmProduction is allowed to commit its one-time starter grant only after this world's farm finished restoring.
    if (window.__hobunjiGameStarted !== true && previousLayout?.version === 3 && !allowStarterGrant) {
      throw hydrationBlockedError('Farm layout capture blocked: the existing saved world is not fully hydrated yet.');
    }
    if (_restoreProcessingState?.key === key && _restoreProcessingState.pending.size) {
      throw new Error('Farm layout capture blocked: ' + _restoreProcessingState.pending.size + ' saved processing stations failed to restore.');
    }
    const grid = deps.getGrid();
    const shippingBoxObject = deps.getShippingBoxObject();
    const supplyBoxObject = deps.getSupplyBoxObject();
    const layout = { version: 3, tiles: [], water: [], objects: {}, furniture: [], decor: [], productionBuildings: window.FarmProduction?.serialize?.() || previousLayout?.productionBuildings || [] };
    const receipt = inactivePlotReceipt?.key === key ? inactivePlotReceipt.id : previousLayout?.inactivePlotReceipt; // Preserve applied receipt even on unrelated captures.
    if (receipt) layout.inactivePlotReceipt = receipt;
    const harvests = pendingHarvestState?.key === key ? pendingHarvestState.deliveries : previousLayout?.pendingFamilyHarvests; // Preserve escrow in direct folder captures and during incomplete restoration.
    if (harvests?.length) layout.pendingFamilyHarvests = harvests.slice();
    const retiredReceipts = pendingHarvestState?.key === key ? [...pendingHarvestState.cleanup] : previousLayout?.retiredFamilyHarvestReceipts;
    if (retiredReceipts?.length) layout.retiredFamilyHarvestReceipts = retiredReceipts.slice();
    layout.farmhousePartitions = window.FarmhouseRoomPlanner?.serialize?.() || previousLayout?.farmhousePartitions || null; // Saved per world, including custom walls and moved join doors.
    const farmPlots = window.FarmPlotEditor?.serialize?.() ?? previousLayout?.farmPlots;
    if (farmPlots?.length) layout.farmPlots = farmPlots; // Persist assigned family plot groups alongside normal layout.
    if (shippingBoxObject) layout.objects.sellCrate = [shippingBoxObject.col, shippingBoxObject.row];
    if (supplyBoxObject)   layout.objects.supplyBox = [supplyBoxObject.col, supplyBoxObject.row];
    const birdCoop = window.MessengerCoop?.position?.() || previousLayout?.objects?.birdCoop; // Keep the saved tile until the coop has been placed.
    if (birdCoop) layout.objects.birdCoop = birdCoop;
    const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
    for (let r = 0; r < rows; r++) {
      for (let c = minCol; c < cols; c++) {
        const t = grid[r]?.[c];
        if (!t) continue;
        const def = deps.createDayOneTile(c, r);
        if (Number.isFinite(t.water) && t.water > 0) layout.water.push([c, r, t.water]); // Sparse moisture checkpoint; zero is implicit.
        if (t.type !== def.type || (t.type === deps.TileType.TRENCH && t.depth !== def.depth) || (t.crop && t.crop !== deps.CropType.NONE) || t.dewPile) {
          layout.tiles.push({ c, r, type: t.type, depth: t.type === deps.TileType.TRENCH && Number.isFinite(t.depth) ? window.FormatUtils.clamp(t.depth, 0, 1) : 0, crop: t.crop || '', dewPile: t.dewPile || '',
            cropAge: t.crop && t.crop !== deps.CropType.NONE ? t.cropAge : undefined,
            cropReady: t.crop && t.crop !== deps.CropType.NONE ? !!t.cropReady : undefined, fertilized: !!t.fertilized });
        }
      }
    }
    layout.furniture = furnitureRecords();
    layout.decor = decorRecords();
    // Movable buildings — every house piece (starter + built/foundation
    // deeds) and every barn (foundation or built). Added as extra fields
    // on the same version-3 shape rather than bumping the version, so
    // older saves without these fields still load fine.
    const housePieces = deps.getHousePieces();
    // Losing a persisted residence during a partial restore must never be
    // mistaken for intentional removal. Only the explicit vacant-cabin operation
    // can remove a starter, and its receipt commits in the same layout write.
    const removal = options?.removeVacantCabin;
    if (removal) {
      if (!preparedCabinRemovals.delete(removal)) throw new Error('Cabin demolition was not prepared.');
      validateCabinRemoval(removal,previousLayout);
      if (housePieces.some(piece => piece.homeId === removal.homeId)) throw new Error('Cabin demolition is incomplete.');
    }
    const demolished = new Set(previousLayout?.demolishedCabins || []);
    if (removal) demolished.add(removal.homeId);
    if (demolished.size) layout.demolishedCabins = [...demolished];
    const removeId = options?.removeCabinRoomId; // Explicit empty-room removal, scoped to the current household.
    const rollbackId = options?.rollbackCabinFoundationId; // Narrow compensation for a newly persisted deed whose member inventory write failed.
    if (previousLayout?.housePieces?.some(piece => piece.homeId && !housePieces.some(live => live.id === piece.id && live.homeId === piece.homeId)
      && !(removal?.homeId === piece.homeId && removal.pieceIds.includes(piece.id))
      && !(piece.pieceKey !== 'starter' && window.FarmAccess?.ownsHome?.(piece.homeId)
        && ((piece.id === rollbackId && piece.stage === 'foundation') || (piece.id === removeId && window.FarmAccess?.hasFarmPermission?.('alterFarm')))))) {
      throw new Error('Farm layout capture blocked: an established cabin was not restored.');
    }
    if (housePieces.length) {
      layout.housePieces = housePieceRecords(housePieces);
    }
    // Manual entrances/chimneys removed or displaced by a piece's own
    // wall, recovered rather than deleted (see house-pieces.js's
    // architectural features) — independent of any one piece's
    // position, so saved at the top level, not per piece.
    const fixtureInventory = window.HousePieces.getFixtureInventory();
    if (fixtureInventory.length) layout.architecturalInventory = fixtureInventory;
    const farmBuildings = deps.getFarmBuildings();
    if (farmBuildings.length) {
      layout.buildings = buildingRecords(farmBuildings);
    }
    // Preserve map-editor-authored travel data through in-game saves
    const worldRoutes = deps.getWorldRoutes(), worldNpcPaths = deps.getWorldNpcPaths(), worldTransitions = deps.getWorldTransitions();
    if (worldRoutes.length)      layout.routes      = worldRoutes;
    if (worldNpcPaths.length)    layout.npcPaths    = worldNpcPaths; // legacy compatibility
    if (worldTransitions.length) layout.transitions = worldTransitions;
    preserveUnknownDecorRecords(layout, previousLayout); // Never erase serialized decor merely because this build does not know how to instantiate it.
    return layout;
  }

  function saveFarmLayout(options = null) {
    const key = farmLayoutKey(); // Primary browser layout and delivery state must refer to the same world.
    const state = pendingHarvestState?.key === key ? pendingHarvestState : null;
    let previousLayout, layout, retired = []; // Receipts may retire only after the primary layout has committed.
    try {
      previousLayout = parseStoredJson(key);
      layout = captureFarmLayout(previousLayout, options);
      if (state?.credited.size) {
        retired = state.deliveries.filter(delivery => state.credited.has(delivery.id));
        const remaining = state.deliveries.filter(delivery => !state.credited.has(delivery.id));
        if (remaining.length) layout.pendingFamilyHarvests = remaining;
        else delete layout.pendingFamilyHarvests;
        layout.retiredFamilyHarvestReceipts = [...new Set([...state.cleanup, ...retired.map(delivery => delivery.id)])]; // Durable cleanup intent survives failure after the primary write.
      }
      localStorage.setItem(key, JSON.stringify(layout));
      window.CoopFarmObjects?.noteLayoutSaved(); // A co-op guest's furniture goes to the host's farm.
    } catch (error) {
      if (error?.hobunjiHydrationBlocked) {
        // Expected during startup/restore (e.g. Nursery seeding before the
        // saved world hydrated): refuse the write as before, but don't
        // report a console error for a guard working as designed.
        deps.debugLog('Farm layout save deferred until hydration completes: ' + (error?.message || error));
      } else {
        console.error('saveFarmLayout:', error);
        deps.debugLog('Farm layout save failed: ' + (error?.message || error), 'error');
      }
      return false;
    }
    if (inactivePlotReceipt?.key === key && inactivePlotReceipt.pending && window.WorldMetaStore?.acknowledgeInactivePlotJob?.(layoutWorldId(), inactivePlotReceipt.id)) inactivePlotReceipt.pending = false;
    // Primary layout is durable: a failed optional backup must never report that commit as rejected.
    if (retired.length) {
      state.deliveries = layout.pendingFamilyHarvests || [];
      state.credited.clear();
      state.cleanup = new Set(layout.retiredFamilyHarvestReceipts);
    }
    if (state) cleanupHarvestReceipts(state);
    try { writeLinkedWindowBackup(layout, previousLayout); }
    catch (error) { deps.debugLog('Farm layout committed; linked-window backup failed: ' + (error?.message || error), 'error'); }
    return true;
  }

  function loadFarmLayout() {
    try {
      const storedLayout = parseStoredJson(farmLayoutKey());
      const storedWindowIds = new Set((storedLayout?.decor || []).filter(isLinkedWindowPrimaryRecord).map(decorRecordIdentity));
      const layout = mergeLinkedWindowBackup(storedLayout); // If an older build rewrote layout.decor without windows, restore their primaries from the untouched sidecar.
      const linkedWindows = (layout?.decor || []).filter(isLinkedWindowPrimaryRecord).map(cloneDecorRecord).filter(Boolean);
      const recoveredWindow = linkedWindows.some(record => !storedWindowIds.has(decorRecordIdentity(record)));
      if (recoveredWindow) localStorage.setItem(farmLayoutKey(), JSON.stringify(layout)); // Self-heal the authoritative layout immediately so a later deliberate removal can be distinguished from the old-build omission.
      if (linkedWindows.length) localStorage.setItem(linkedWindowBackupKey(), JSON.stringify({ version: 1, decor: linkedWindows })); // Merely opening a window-aware build seeds protection before the player visits another branch.
      return recoverInactivePlotLayout(layout);
    } catch { return null; }
  }

  function applyFarmLayoutToGrid(layout, { refreshVisuals = false } = {}) {
    if (!layout || layout.version !== 3) return;
    inactivePlotReceipt = layout.inactivePlotReceipt ? { key: farmLayoutKey(), id: layout.inactivePlotReceipt, pending: true } : null;
    restorePendingHarvests(layout); // Reload unretired receipts; shared credit is idempotent even after abrupt interruption.
    window.FarmPlotEditor?.restore?.(layout.farmPlots);
    const grid = deps.getGrid();
    (layout.tiles || []).forEach(({ c, r, type, depth, crop, dewPile, cropAge, cropReady, fertilized }) => {
      if (grid[r]?.[c]) {
        const previousType = grid[r][c].type; // Used below to skip visual refreshes for non-terrain save data.
        const previousDepth = grid[r][c].depth; // Used below to detect restored trench-depth changes.
        grid[r][c].type = type;
        // Older layouts omit depth; treat those trenches as fully dug.
        grid[r][c].depth = type === deps.TileType.TRENCH
          ? (Number.isFinite(depth) ? window.FormatUtils.clamp(depth, 0, 1) : 1)
          : 0;
        grid[r][c].crop = crop || deps.CropType.NONE;
        if (crop) {
          // Older layouts (and any other caller that omits cropAge) predate
          // persisting real growth progress — fall back to the previous
          // "fully grown but not yet flagged ready" placeholder, which
          // self-corrects at the next morning's tickCropDay(). A layout
          // that does carry real progress must restore it as-is: forcing
          // cropReady=false here regardless of actual state used to demote
          // an already-ripe, uncollected crop back to "growing" on every
          // reload/re-entry, silently blocking harvest until the next day.
          grid[r][c].cropAge = Number.isFinite(cropAge) ? cropAge : 50;
          grid[r][c].cropReady = Number.isFinite(cropAge) ? !!cropReady : false;
        } else { grid[r][c].cropAge = 0; grid[r][c].cropReady = false; }
        grid[r][c].fertilized = !!fertilized; // Fertilizer lasts one saved crop cycle.
        grid[r][c].dewPile = dewPile || null;
        if (refreshVisuals && (previousType !== grid[r][c].type || previousDepth !== grid[r][c].depth)) {
          deps.markTileDirty(c, r);
        }
      }
    });
    if (Array.isArray(layout.water)) {
      const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
      for (let r = 0; r < rows; r++) for (let c = minCol; c < cols; c++) if (grid[r]?.[c]) grid[r][c].water = 0;
      for (const [c, r, amount] of layout.water) if (grid[r]?.[c] && Number.isFinite(amount) && amount > 0) grid[r][c].water = amount;
    }
  }

  // Cleans up a legacy bug: createInitialGrid() used to stamp a hardcoded
  // 3x5 raw-tile "north exit to town" road onto every brand-new farm,
  // duplicating the real farm<->town connector (which is authored as a
  // proper route with its own paved brick surface — see worldRoutes).
  // That raw stub got persisted into every save the first time it ran
  // (its tile.type differs from createDayOneTile's own default, so
  // saveFarmLayout always wrote it out explicitly), so simply removing
  // the stamp from createInitialGrid doesn't clear it from saves that
  // already have it — applyFarmLayoutToGrid would just restore it from
  // layout.tiles again. Revert each of those exact tiles back to a fresh
  // default, but only if it still looks untouched (still a bare path
  // tile, never tilled/planted/dug), so a player who deliberately built
  // or farmed over that spot keeps whatever they made there.
  const LEGACY_FARM_ENTRANCE_PATH_TILES = [
    [16,0],[17,0],[18,0],
    [16,1],[17,1],[18,1],
    [16,2],[17,2],[18,2],
    [16,3],[17,3],[18,3],
    [16,4],[17,4],[18,4],
  ];
  function cleanupLegacyFarmEntranceRoad() {
    const grid = deps.getGrid();
    for (const [c, r] of LEGACY_FARM_ENTRANCE_PATH_TILES) {
      const t = grid[r]?.[c];
      if (!t || t.type !== deps.TileType.PATH) continue;
      if (t.crop && t.crop !== deps.CropType.NONE) continue;
      if (t.dewPile || t.depth) continue;
      const def = deps.createDayOneTile(c, r);
      t.type = def.type;
      t.variation = def.variation;
    }
  }

  function clearOrphanedHouseReservation(col, row, housePieces) {
    const tileKey = col + ',' + row; // Only saved processor tiles are inspected, never a full farm-wide cleanup pass.
    const occupant = deps.worldObjects.get(tileKey); // A bootstrap house may leave an unowned footprint or doorway reservation during a world switch.
    if (!occupant || !['house_piece', 'house_entrance', 'house_entrance_approach'].includes(occupant.type)) return false;
    const stillOwned = housePieces.some(piece => piece._worldObj === occupant
      || (piece.features || []).some(feature => feature._doorObj === occupant || feature._approachObj === occupant));
    if (stillOwned) return false; // Never erase any tile belonging to a genuinely restored house or its live entrance.
    deps.worldObjects.delete(tileKey);
    return true;
  }

  // House pieces — initWorldObjects() already seeded the starter piece at
  // its hard default position before this runs. A modern save's own
  // housePieces array may have moved the starter (a legacy "Move
  // Building" save carried forward) and/or built additional deed
  // pieces; an old pre-modular-house save only ever has the legacy
  // houseCol/houseRow fields, which just repositions the starter with
  // nothing else to restore.
  function restoreHousePieces(layout) {
    let housePieces = deps.getHousePieces(); // Registry is replaced by clearAll; refresh this reference before populating or reconciling pieces.
    let starterEntry = housePieces.find(p => p.id === 'house_starter');
    if (Array.isArray(layout.housePieces) && layout.housePieces.length) {
      const savedStarter = layout.housePieces.find(p => p.id === 'house_starter');
      const housePieceCatalog = deps.getHousePieceCatalog();
      if (savedStarter) {
        const cabinSlots = new Set(), cabinHomes = new Map(), pieceIds = new Set(); // Validate identities and slot ownership before any geometry is restored.
        const cabinRecords = layout.housePieces.filter(piece => piece.homeId);
        for (const saved of layout.housePieces) {
          if (pieceIds.has(saved.id)) throw new Error('Duplicate house room: ' + saved.id);
          pieceIds.add(saved.id);
        }
        for (const saved of cabinRecords.filter(piece => piece.pieceKey === 'starter')) {
          if (!Number.isInteger(saved.cabinSlot) || saved.cabinSlot < 0
              || saved.cabinSlot >= window.FarmMembership.MAX_FARMHANDS
              || ![window.HousePieces.CABIN_SIZE.w, window.HousePieces.OLD_CABIN_W].includes(saved.w) || saved.h !== window.HousePieces.CABIN_SIZE.h
              || saved.stage !== 'built' || saved.id !== 'cabin:' + saved.homeId
              || saved.authoredW != null || saved.authoredH != null
              || cabinSlots.has(saved.cabinSlot) || cabinHomes.has(saved.homeId)) throw new Error('Invalid cabin layout: ' + saved.id);
          cabinSlots.add(saved.cabinSlot); cabinHomes.set(saved.homeId, saved);
        }
        const overlap = (a,b) => a.col < b.col+b.w && a.col+a.w > b.col && a.row < b.row+b.h && a.row+a.h > b.row;
        for (const saved of cabinRecords) {
          const starter = cabinHomes.get(saved.homeId);
          const def = housePieceCatalog[saved.pieceKey];
          const isStarter = saved === starter;
          if (!starter || starter.cabinSlot !== saved.cabinSlot || !Number.isInteger(saved.col) || !Number.isInteger(saved.row)
            || saved.col < 0 || saved.row < 0 || saved.col + saved.w > deps.COLS || saved.row + saved.h > deps.ROWS
            || (!isStarter && (!def?.deedItem || !['built','foundation'].includes(saved.stage)
              || ![saved.authoredW, saved.authoredH].every(n => Number.isInteger(n) && n > 1 && n <= 14)
              || saved.w !== Math.ceil(saved.authoredW / 2) || saved.h !== Math.ceil(saved.authoredH / 2)))
            || layout.housePieces.some(other => other !== saved && overlap(saved,other))
            || layout.housePieces.some(other => other !== starter && overlap({col:starter.col+1,row:starter.row+starter.h,w:1,h:1},other)))
            throw new Error('Invalid cabin room: ' + saved.id);
          const fixtures = new Set(isStarter ? ['1,1'] : []); // The immutable cabin entrance owns its tile.
          for (const fixture of (Array.isArray(saved.features) ? saved.features : [])) {
            if (fixture?.type !== 'chimney') continue; // Older saves have only the derived starter door.
            const tile = fixture.lx + ',' + fixture.ly;
            const onWall = { north: fixture.ly === 0, south: fixture.ly === saved.h - 1,
              west: fixture.lx === 0, east: fixture.lx === saved.w - 1 };
            if (saved.stage !== 'built' || typeof fixture.id !== 'string' || !fixture.id || !Number.isInteger(fixture.lx) || !Number.isInteger(fixture.ly)
              || fixture.lx < 0 || fixture.ly < 0 || fixture.lx >= saved.w || fixture.ly >= saved.h
              || !Object.hasOwn(onWall, fixture.side) || !onWall[fixture.side] || fixtures.has(tile)) throw new Error('Invalid cabin chimney: ' + saved.id);
            fixtures.add(tile);
          }
        }
        for (const [homeId, starter] of cabinHomes) {
          const rooms = cabinRecords.filter(piece => piece.homeId === homeId);
          const reached = new Set([starter]); // Built rooms must remain accessible without walking through a foundation.
          for (const stage of ['built','foundation']) {
            let changed = true;
            while (changed) {
              changed = false;
              for (const room of rooms) if (!reached.has(room) && room.stage === stage && [...reached].some(other =>
                  ((room.col+room.w === other.col || other.col+other.w === room.col) && room.row < other.row+other.h && other.row < room.row+room.h)
                  || ((room.row+room.h === other.row || other.row+other.h === room.row) && room.col < other.col+other.w && other.col < room.col+room.w))) {
                reached.add(room); changed = true;
              }
            }
            if (rooms.some(room => room.stage === stage && !reached.has(room))) throw new Error('Disconnected cabin room: ' + homeId);
          }
          if (!window.FarmhouseRoomPlanner.cabinLayoutFits(rooms)) throw new Error('Cabin exceeds interior slot: ' + homeId);
        }
        // Restore the saved records themselves instead of reseeding a
        // default starter pair and skipping pieceKey:'starter'. The old
        // path restored the main room but silently reset a rearranged
        // starter annex to its default position on every reload.
        window.HousePieces.clearAll();
        housePieces = deps.getHousePieces(); // clearAll replaces the registry array; never append saved pieces to the discarded one.
        layout.housePieces.forEach(saved => {
          const def = saved.pieceKey === 'starter' ? housePieceCatalog.starter : housePieceCatalog[saved.pieceKey];
          if (!def || !saved.id) return;
          const entry = {
            id: saved.id, ...(saved.homeId ? { homeId: saved.homeId, cabinSlot: saved.cabinSlot, ...(saved.authoredW ? { authoredW: saved.authoredW, authoredH: saved.authoredH } : {}) } : {}), pieceKey: saved.pieceKey, col: saved.col, row: saved.row,
            w: saved.w || def.w, h: saved.h || def.h, stage: saved.stage || 'foundation',
            roofAxis: saved.roofAxis || null,
            features: Array.isArray(saved.features) ? saved.features.map(f => ({ ...f })) : [],
          };
          housePieces.push(entry);
          window.HousePieces.spawnEntry(entry);
        });
        starterEntry = housePieces.find(p => p.id === 'house_starter');
      } else {
        // Transitional saves with deeds but no explicit main-room record.
        layout.housePieces.forEach(saved => {
          if (saved.pieceKey === 'starter' || !housePieceCatalog[saved.pieceKey] || housePieces.some(p => p.id === saved.id)) return;
          const def = housePieceCatalog[saved.pieceKey];
          const entry = { id: saved.id, pieceKey: saved.pieceKey, col: saved.col, row: saved.row,
            w: saved.w || def.w, h: saved.h || def.h, stage: saved.stage || 'foundation',
            roofAxis: saved.roofAxis || null, features: saved.features || [] };
          housePieces.push(entry);
          window.HousePieces.spawnEntry(entry);
        });
      }
    } else if (Number.isFinite(layout.houseCol) && Number.isFinite(layout.houseRow) && starterEntry
               && (layout.houseCol !== starterEntry.col || layout.houseRow !== starterEntry.row)) {
      window.HousePieces.clearAll();
      window.HousePieces.seedStarter(layout.houseCol, layout.houseRow);
      housePieces = deps.getHousePieces(); // Legacy relocation also replaces the whole registry.
    }
    return housePieces;
  }

  function restoreDecorRecord({ id, key, col, row, area, rotYDeg, ownerPieceId, localCol, localRow, derivedLinkedWindow, wallPlacement, patternOverrides, tableId, tableAttachment, npcStationId, surfaceItems, serviceId, npcWardrobeFor, widthTiles, heightTiles, rugLayer }) {
    try {
      if (derivedLinkedWindow) return; // One development build serialized peers directly; ignore those transitional duplicate records and regenerate from the primary instead.
      const def = deps.DECORATIVE_FURNITURE_DEFS[key];
      if (!def) return;
      const decorArea = area || 'farm';
      const targetScene = decorArea === 'interior' ? deps.getInteriorScene() : deps.getScene();
      const dimensions = key === 'rug' ? { widthTiles: Number.isInteger(widthTiles) ? widthTiles : 2, heightTiles: Number.isInteger(heightTiles) ? heightTiles : 2,
         rugLayer: Math.max(0, Math.min(32, Number(rugLayer) || 0)) } : null; // Older rug saves keep their authored default.
      const result = deps.makeDecorativeFurnitureMesh(col, row, key, targetScene, decorArea, rotYDeg || 0, dimensions);
      const owner = decorArea === 'interior' && !ownerPieceId ? deps.furnitureOwnerFields(col, row) : {};
      let restoredObject = null; // Stable object reference lets the embedded wall backup be rehydrated before linked-window peer restoration runs.
      if (result) {
        restoredObject = { id: id || 'decor_' + Math.random().toString(36).slice(2, 10), key, col, row,
          mesh: result.mesh, light: result.light, sfxSource: result.sfxSource, area: decorArea, rotYDeg: rotYDeg || 0,
          ownerPieceId: ownerPieceId || owner.ownerPieceId, localCol: Number.isFinite(localCol) ? localCol : owner.localCol,
          localRow: Number.isFinite(localRow) ? localRow : owner.localRow, ...(dimensions || {}) };
        restoredObject.tableId = tableId || ''; restoredObject.tableAttachment = window.TableChairPlacement?.tuckIn?.(tableAttachment) || null; restoredObject.npcStationId = npcStationId || null; restoredObject.surfaceItems = surfaceItems || null; restoredObject.serviceId = serviceId || '';
        if ((key === 'wardrobe' || key === 'chest') && npcWardrobeFor) restoredObject.npcWardrobeFor = String(npcWardrobeFor); // Restores family wardrobe links before furniture registration.
        restoredObject.patternOverrides = patternOverrides || null;
        window.FurniturePatternSurfaces?.applyOverrides?.(restoredObject.mesh, patternOverrides);
        deps.interiorFurnitureObjects.push(restoredObject);
        // Publish the parent record before registration can move any chairs already restored.
        window.FurnitureTableSystem?.registerPlacement(decorArea, restoredObject, restoredObject.mesh, def);
        if (wallPlacement) {
          const pendingWallRestore = window.WallOrnamentPlacement?.setPlayerPlacement?.(restoredObject.id, wallPlacement, { notify: false, apply: true }); // Restores both transform and houseWindowLink without firing pair sync before house pieces finish loading.
          pendingWallRestore?.catch?.(err => console.error('[farm-editor] failed to restore wall placement', { id: restoredObject.id, key }, err));
        }
      }
      if (result && decorArea === 'farm' && def.sit) {
        const size = deps.decorativeFurnitureSize(key, rotYDeg || 0);
        deps.registerSitWorldObject(key, col, row, size.fw, size.fd, rotYDeg || 0);
      }
      if (restoredObject) {
        // Attached chairs navigate from the rendered center, including when the saved transform already matches.
        const position = restoredObject.tableAttachment ? restoredObject.mesh.position : null;
        restoredObject.npcStationId = deps.registerChairNpcStation(key,
          position?.x ?? restoredObject.col, position?.z ?? restoredObject.row,
          restoredObject.rotYDeg || 0, deps.normalizeNpcArea(decorArea), null, null,
          restoredObject.id, restoredObject.npcStationId);
      }
    } catch (err) {
      console.error('[farm-editor] failed to restore decorative furniture', { key, col, row, area }, err);
    }
  }

  function applyFarmLayoutObjects(layout) {
    if (!layout || layout.version !== 3) {
      _restoreProcessingState = null; // A genuinely empty/new world has no prior processing-station obligation.
      window.FarmhouseRoomPlanner?.restore?.(null); // Fresh worlds must not inherit the previous world's custom partitions.
      deps.rebuildInteriorGeometry?.(); // initWorldObjects may have rendered the prior world's walls during a scene switch.
      return;
    }
    _restoringLayoutObjects = true;
    const savedProcessing = Array.isArray(layout.furniture) ? layout.furniture : []; // Original saved records are the authoritative expectation for this hydration.
    _restoreProcessingState = {
      key: farmLayoutKey(),
      pending: new Map(savedProcessing.map((record, index) => [index, record])),
      blocked: [],
      complete: false, // Only a fully finished house/furniture/barn hydration may authorize a starter-building grant save.
    }; // Guard remains active after restoration if any saved processor cannot be instantiated.
    let complete = false; // Only a fully restored house can safely migrate formerly occupied wall tiles.
    try {
      // Repair extension-owned furniture definitions before saved decor is
      // filtered. This keeps cloud/local farm-layout restores independent of
      // whichever init wrapper happened to register daylight windows first.
      window.DaylightWindowRuntime?.registerDecorDefs?.(deps.DECORATIVE_FURNITURE_DEFS);
      if (layout.objects?.sellCrate) {
        const [c, r] = layout.objects.sellCrate;
        const shippingBoxObject = deps.getShippingBoxObject();
        if (shippingBoxObject && (shippingBoxObject.col !== c || shippingBoxObject.row !== r)) {
          deps.worldObjects.delete(shippingBoxObject.col + ',' + shippingBoxObject.row);
          shippingBoxObject.reset && shippingBoxObject.reset();
          const nc = window.FarmCrates.makeSellCrate(c, r); deps.setShippingBoxObject(nc); deps.worldObjects.set(c + ',' + r, nc);
        }
      }
      if (layout.objects?.supplyBox) {
        const [c, r] = layout.objects.supplyBox;
        const supplyBoxObject = deps.getSupplyBoxObject();
        if (supplyBoxObject && (supplyBoxObject.col !== c || supplyBoxObject.row !== r)) {
          deps.worldObjects.delete(supplyBoxObject.col + ',' + supplyBoxObject.row);
          supplyBoxObject.reset && supplyBoxObject.reset();
          const nb = window.FarmCrates.makeSupplyBox(c, r); deps.setSupplyBoxObject(nb); deps.worldObjects.set(c + ',' + r, nb);
        }
      }
      window.FarmhouseRoomPlanner?.restore?.(layout.farmhousePartitions); // Older saves default to no manual subdivisions.
      // Restore saved house footprint BEFORE processing stations: the temporary starter
      // house at (26,2) can occupy saved processor tiles even when the actual saved
      // house was moved. Placement validation must see final, not bootstrap, footprints.
      const housePieces = restoreHousePieces(layout);
      savedProcessing.forEach((saved, index) => {
        // A failed saved placement must remain in the pending set, not disappear into the next autosave.
        const { key, col, row, job, rotYDeg } = saved || {}; // One malformed record must not abort later furniture/barn restoration.
        try {
          clearOrphanedHouseReservation(col, row, housePieces); // Remove only reservations no longer owned by any restored house piece.
          if (deps.PROCESSING_FURNITURE_DEFS[key] && deps.canPlaceFurnitureAt(col, row)) {
            const obj = deps.makeProcessingFurniture(col, row, key, job, rotYDeg || 0);
            if (obj) {
              deps.worldObjects.set(col + ',' + row, obj);
              deps.processingFurnitureObjects.add(obj);
              _restoreProcessingState.pending.delete(index);
            }
          }
        } catch (err) {
          console.error('[farm-editor] failed to restore processing furniture', { key, col, row }, err);
        }
        if (_restoreProcessingState.pending.has(index)) {
          const blocker = deps.worldObjects.get(col + ',' + row); // Identify genuine occupancy versus an unknown definition or terrain restriction.
          const reason = !deps.PROCESSING_FURNITURE_DEFS[key] ? 'unknown-definition'
            : blocker ? (blocker.type || blocker.id || 'world-object') : 'tile-or-placement-rule';
          _restoreProcessingState.blocked.push({ key, col, row, reason });
          deps.debugLog?.('Saved processor not restored: ' + key + '@' + col + ',' + row + ' (' + reason + '). Farm saves are protected.', 'error');
        }
      });
      (layout.decor || []).forEach(restoreDecorRecord);
      // Manual entrances/chimneys recovered by removal or a wall junction —
      // independent of any one piece's position, so restored unconditionally
      // here rather than inside either branch above.
      window.HousePieces.loadFixtureInventory(layout.architecturalInventory);
      // Re-derive global furniture coordinates from the room-local values
      // only after every room has been restored. This is deliberately a
      // no-op transform: it repairs old/global coordinates while keeping
      // the saved local placement unchanged.
      housePieces.filter(p => p.stage === 'built').forEach(piece => {
        const rect = { col: piece.col, row: piece.row, w: piece.w, h: piece.h, authoredW: piece.authoredW, authoredH: piece.authoredH };
        deps.transformFurnitureWithHousePiece(piece.id, rect, rect, false);
      });
      deps.rebuildInteriorGeometry();
      const farmBuildings = deps.getFarmBuildings();
      const barnTiers = deps.getBarnTiers();
      (layout.buildings || []).forEach(saved => {
        try {
          if (saved.kind !== 'barn' || !barnTiers[saved.tier]) return;
          if (farmBuildings.some(b => b.id === saved.id)) return;
          const entry = { id: saved.id, kind: 'barn', tier: saved.tier, col: saved.col, row: saved.row, w: saved.w || window.FarmBuildings.FOOTPRINT_W, h: saved.h || window.FarmBuildings.FOOTPRINT_D, stage: saved.stage || 'foundation', rot: saved.rot || 0, ...(Array.isArray(saved.troughs) ? { troughs: saved.troughs } : {}) };
          farmBuildings.push(entry);
          window.FarmBuildings.spawnEntry(entry);
        } catch (err) {
          console.error('[farm-editor] failed to restore barn', saved, err);
        }
      });
      // Tile data (grid[r][c].dewPile) is restored by applyFarmLayoutToGrid,
      // which always runs first (see the two call sites) — this just builds
      // the meshes for whatever dew piles are already sitting in the grid,
      // same two-phase split as furniture (data now, objects/meshes here).
      window.DewVats.rebuildMeshesFromGrid();
      complete = true;
      _restoreProcessingState.complete = true; // A partial/throwing restore must never unlock the one-time startup grant path.
    } finally {
      _restoringLayoutObjects = false;
      if (complete) {
        const recovered = deps.reconcileInteriorFurniture?.() || []; // One migration pass after every saved room and furnishing exists.
        if (recovered.some(entry => entry.action === 'moved' || entry.action === 'stored')
            && window.__hobunjiGameStarted === true && !_restoreProcessingState?.pending.size) {
          saveFarmLayout(); // Never serialize a startup-only or partially restored farm as a corrected layout.
        }
      }
    }
  }

  // Normal-play Farmwork works on plot designations, never on the dev Farm Editor's terrain brush.
  // Keep the geometry/permission adapters here where the grid and screen-ray mapping already exist.
  function farmworkTileAccess() {
    if (!deps) return null;
    const editable = deps.getCurrentArea() === 'farm' && deps.isFarmOwner() && !deps.getFarmEditMode(); // Gameplay workers may modify only their owned farm.
    const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
    const valid = (c, r) => Number.isInteger(c) && Number.isInteger(r) && !!deps.getGrid()[r]?.[c];
    const blockedTiles = new Set([deps.TileType.ROCK, deps.TileType.SHRUB, deps.TileType.WATER]); // Shared for all map buttons within this Farmwork render, avoiding per-tile allocations.
    return {
      editable, minCol, cols, rows, scene: deps.getScene(), contains: valid,
      aimTile: () => deps.getReticleTile?.(),
      refreshActions: () => deps.refreshActionBar?.(),
      canDesignate: (c, r, kind) => {
        if (!editable || (kind !== 'till' && kind !== 'dig') || !valid(c, r) || deps.isHouseFootprint(c, r)) return false;
        const tile = deps.getGrid()?.[r]?.[c]; // Reject permanent obstructions instead of promising an NPC impossible work.
        return !!tile && !blockedTiles.has(tile.type);
      },
      screenTile: (x, y) => {
        const tile = deps._screenToFarmTile(x, y); // Same world-pointer projection as the developer editor, not a second raycaster.
        return tile && valid(tile.col, tile.row) ? tile : null;
      },
      centerTile: () => {
        const rect = deps.threeContainer.getBoundingClientRect(); // Screen-visible center supplies an intuitive initial controller grid view.
        return deps._screenToFarmTile(rect.left + rect.width / 2, rect.top + rect.height / 2);
      },
      showToast: (message, good) => deps.showToast(message, good),
      suspendMouseCameraForUi: () => deps.suspendMouseCameraForUi?.(),
      resumeMouseCameraAfterUi: () => deps.resumeMouseCameraAfterUi?.(),
    };
  }

  function unassignedReadyHarvestCount() {
    if (!deps?.getGrid || !Number.isInteger(deps.COLS) || !Number.isInteger(deps.ROWS)) return null;
    const assigned = new Set(); // Excludes any field tile with an active family harvesting lineup from the spouse's reminder.
    for (const plot of window.FarmPlotEditor?.plots?.() || []) {
      if (plot.kind !== 'till' || !(plot.workers || []).length) continue;
      for (const tile of plot.tiles || []) assigned.add(String(tile[0]) + ',' + String(tile[1]));
    }
    const grid = deps.getGrid(); // The owned farm's persistent grid remains authoritative even when the player is in town.
    if (!Array.isArray(grid)) return null;
    let count = 0; // Used only when spouse advice is selected, not every frame.
    const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
    for (let row = 0; row < rows; row++) {
      for (let col = minCol; col < cols; col++) {
        const tile = grid[row]?.[col];
        if (tile?.crop && tile.cropReady && !assigned.has(col + ',' + row)) count++;
      }
    }
    return count;
  }

  // ── Farm editor pointer handlers ──────────────────────────────
  let _editorPainting = false;
  function _bindListeners() {
    // Capture before ordinary world-action handlers so Farmwork paint never plants, attacks, or selects a tile for free.
    deps.threeContainer.addEventListener('pointerdown', e => {
      if (!window.FarmworkUI?.isOpen?.()) return;
      // Touch keeps the native look joystick; locked mouse actions use the same gameplay reticle as the arch/controller.
      if (window.FarmworkUI.isPlanning?.() && (e.pointerType === 'touch' || document.pointerLockElement === deps.threeContainer)) return;
      if (e.pointerType === 'mouse' && !['action1', 'action2'].includes(deps.getMouseAction?.(e.button))) return;
      if (window.FarmworkUI.startWorldPointer(e.pointerId, e.clientX, e.clientY, e.pointerType === 'mouse' ? deps.getMouseAction?.(e.button) : 'action1')) {
        e.preventDefault(); e.stopImmediatePropagation();
      }
    }, true);
    deps.threeContainer.addEventListener('pointermove', e => {
      if (!window.FarmworkUI?.isOpen?.()) return;
      if (window.FarmworkUI.dragTile(e.pointerId, e.clientX, e.clientY)) {
        e.preventDefault(); e.stopImmediatePropagation();
      }
    }, true);
    const finishFarmworkGesture = e => {
      if (window.FarmworkUI?.endWorldPointer?.(e.pointerId)) {
        e.preventDefault(); e.stopImmediatePropagation(); // Avoid normal Action 1 on release after a designation stroke.
      }
    }; // Shared pointerup/cancel owner for touch, stylus and mouse.
    window.addEventListener('pointerup', finishFarmworkGesture, true);
    window.addEventListener('pointercancel', finishFarmworkGesture, true);
    deps.threeContainer.addEventListener('click', e => {
      if (!window.FarmworkUI?.isPanelOpen?.()) return;
      e.preventDefault(); e.stopImmediatePropagation(); // Block click fallthrough on a plot tile gesture, including invalid destinations.
    }, true);
    deps.threeContainer.addEventListener('pointerdown', (e) => {
      if (deps.getArmedFurniturePlacementKey() || deps.getArmedFurnitureMoveId() || !deps.getFarmEditMode() || deps.getCurrentArea() !== 'farm') return;
      e.stopPropagation();
      _editorPainting = true;
      window.FarmPlotEditor?.beginStroke?.();
      const t = deps._screenToFarmTile(e.clientX, e.clientY);
      if (t) applyFarmEditBrush(t.col, t.row);
    });
    deps.threeContainer.addEventListener('pointermove', (e) => {
      if (deps.getArmedFurniturePlacementKey() || deps.getArmedFurnitureMoveId() || !deps.getFarmEditMode() || deps.getCurrentArea() !== 'farm' || !_editorPainting) return;
      e.stopPropagation();
      const t = deps._screenToFarmTile(e.clientX, e.clientY);
      if (t) applyFarmEditBrush(t.col, t.row);
    });
    window.addEventListener('pointerup', () => { _editorPainting = false; window.FarmPlotEditor?.endStroke?.(); });

    // Expose farm editor to the HTML panel buttons
    window._farmEditor = {
      toggle: toggleFarmEditMode,
      setBrush: farmEditorSetBrush,
      save: saveFarmLayout,
      clearLayout: () => {
        try { localStorage.removeItem(farmLayoutKey()); } catch {}
        deps.showToast('Saved layout cleared. Reset the farm to apply.', true);
      },
    };
  }

  function inspectFarmRestore() {
    if (!deps) return { ready: false }; // Save Diagnostics may be opened before the runtime farm editor is initialized.
    const worldId = (window.__hobunjiPlayerProfile || deps.getPlayerData())?.worldId || null; // Selected world determines the authoritative browser-mirror key.
    const key = farmLayoutKey(); // Same world-scoped browser key used by loadFarmLayout, not a guessed folder filename.
    const saved = parseStoredJson(key); // Read-only snapshot; diagnostics never repairs or overwrites a farm layout.
    const layout = saved?.version === 3 ? saved : null; // Unsupported versions must not be presented as successfully loaded empty farms.
    const records = {
      tiles: Array.isArray(layout?.tiles) ? layout.tiles : [],
      processing: Array.isArray(layout?.furniture) ? layout.furniture : [],
      decor: Array.isArray(layout?.decor) ? layout.decor.filter(item => item && !item.derivedLinkedWindow) : [],
      barns: Array.isArray(layout?.buildings) ? layout.buildings : [],
      houses: Array.isArray(layout?.housePieces) ? layout.housePieces : [],
      production: Array.isArray(layout?.productionBuildings) ? layout.productionBuildings : [],
    }; // Saved per-category placement records compared with actual instantiated objects below.
    const grid = deps.getGrid(); // The actual hydrated farm tiles; pre-player defaults can differ from restored overrides.
    const processing = [...deps.processingFurnitureObjects]; // Live processing stations including squeezers and aging vessels.
    const decor = deps.interiorFurnitureObjects.filter(item => !item.derivedLinkedWindow); // Decor peers generated from windows are not independently saved.
    const barns = deps.getFarmBuildings(); // Current barn and nursery registry.
    const houses = deps.getHousePieces(); // Current modular house and annex registry.
    const production = window.FarmProduction?.serialize?.(); // Null indicates specialty production has not finished loading.
    const placed = (savedItem, currentItem) => currentItem?.col === savedItem.col && currentItem?.row === savedItem.row; // Tile placement comparison detects default-position resets with matching IDs.
    const matchingTile = item => {
      const tile = grid[item.r]?.[item.c];
      return !!tile && tile.type === item.type
        && (tile.crop || '') === (item.crop || '') && (tile.dewPile || '') === (item.dewPile || '');
    }; // Compare persistent geometry, crops and dew piles; time-dependent crop growth is intentionally excluded.
    const findDecor = item => decor.find(actual => item.id
      ? actual.id === item.id
      : actual.key === item.key && (actual.area || 'farm') === (item.area || 'farm') && placed(item, actual)); // Legacy ID-less records use their original placement for identification.
    const findById = (items, entry) => items?.find(actual => actual.id === entry.id); // Durable building IDs distinguish moved buildings from missing ones.
    const describe = item => (item?.key || item?.pieceKey || item?.kind || item?.id || 'unknown') + '@' + item.col + ',' + item.row; // Compact mobile debug labels for misplaced structures.
    const expected = {
      tiles: records.tiles.length,
      processing: records.processing.length,
      decor: records.decor.length,
      barns: records.barns.length,
      houses: records.houses.length,
      production: records.production.length,
    }; // Expected serialized record counts for the selected world.
    const live = {
      tiles: records.tiles.filter(matchingTile).length,
      processing: processing.length,
      decor: decor.length,
      barns: barns.length,
      houses: houses.length,
      production: production?.length ?? null,
    }; // Live tile matches and registry counts from the running scene.
    const missing = {
      tiles: records.tiles.filter(item => !matchingTile(item)).map(item => describe({ ...item, key: item.type, col: item.c, row: item.r })).slice(0, 8),
      processing: records.processing.filter(item => !processing.some(actual => actual.furnitureKey === item.key && placed(item, actual))).map(describe).slice(0, 8),
      decor: records.decor.filter(item => !findDecor(item)).map(describe).slice(0, 8),
      barns: records.barns.filter(item => !findById(barns, item)).map(describe).slice(0, 8),
      houses: records.houses.filter(item => !findById(houses, item)).map(describe).slice(0, 8),
      production: production === null ? [] : records.production.filter(item => !findById(production, item)).map(describe).slice(0, 8),
    }; // First eight missing records in each category; no console or devtools required.
    const misplaced = {
      decor: records.decor.filter(item => {
        const actual = findDecor(item);
        return actual && (!placed(item, actual) || (actual.area || 'farm') !== (item.area || 'farm'));
      }).map(describe).slice(0, 8),
      barns: records.barns.filter(item => {
        const actual = findById(barns, item);
        return actual && !placed(item, actual);
      }).map(describe).slice(0, 8),
      houses: records.houses.filter(item => {
        const actual = findById(houses, item);
        return actual && !placed(item, actual);
      }).map(describe).slice(0, 8),
      production: production === null ? [] : records.production.filter(item => {
        const actual = findById(production, item);
        return actual && !placed(item, actual);
      }).map(describe).slice(0, 8),
    }; // Matching IDs but wrong coordinates are equally important when a layout appears reset.
    return {
      ready: window.__hobunjiGameStarted === true,
      pendingFamilyHarvests: pendingHarvestState?.key === key ? pendingHarvestState.deliveries.length - pendingHarvestState.credited.size : (layout?.pendingFamilyHarvests?.length || 0), // Mobile-visible durable deliveries awaiting retry.
      source: 'selected-world-browser-mirror',
      worldId, key, storedLayoutVersion: saved?.version ?? null,
      demolishedCabins: layout?.demolishedCabins || [], // Durable removal receipts are visible in Save Diagnostics.
      expected, live, missing, misplaced,
      restoreProtection: {
        startupSaveBlocked: window.__hobunjiGameStarted !== true && !!layout,
        missingProcessors: _restoreProcessingState?.key === key ? _restoreProcessingState.pending.size : 0,
        blockers: _restoreProcessingState?.key === key ? _restoreProcessingState.blocked.slice(0, 8) : [],
      }, // Read-only mobile trace of skipped saved placements and the bootstrap save barrier.
    };
  }

  window.FarmEditor = {
    init,
    toggleFarmEditMode, farmEditorSetBrush, applyFarmEditBrush, farmworkTileAccess, unassignedReadyHarvestCount,
    farmLayoutKey, captureFarmLayout, saveFarmLayout, loadFarmLayout, applyFarmLayoutToGrid, prepareVacantCabinRemoval,
    commitFamilyHarvest, flushFamilyHarvests, planFamilyPlotChange, planInactiveDewRemoval, applyFamilyPlotChanges, flushInactivePlotJob, validateInactiveLayoutPatch,
    inspectFarmRestore, // Read-only selected-world layout versus live farm comparison for mobile Save Diagnostics.
    cleanupLegacyFarmEntranceRoad, applyFarmLayoutObjects, widenOldCabins,
    placedRecords, demolishedCabins, whileRestoring, storePlaced, restoreHousePieces, restoreDecorRecord, rebuildInterior: () => deps.rebuildInteriorGeometry(), // Live co-op changes (js/coop-farm-objects.js).
    isRestoringLayout: () => _restoringLayoutObjects, // Prevent intermediate house-piece rebuilds from moving furniture during load.
  };
})();
