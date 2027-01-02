(() => {
  'use strict';

  // The Farm tab's identity/progression hub (header, top-down status
  // glance, buildings list, processor status tiles, livestock roster +
  // breeding pairs, farm↔personal-stable transfers, farm storage
  // deposit/withdraw, farmhand permission grants) and the Stable tab
  // (personal companion/mount/shoulder-pet roster). Extracted out of
  // game.js following the same window.<Namespace> + init(deps) pattern as
  // its sibling systems.
  //
  // Reads deps.getGrid()/deps.worldObjects/deps.animalObjects directly
  // (not through getActiveGrid()/getWorldObjectAt(), which are area-gated)
  // since those bare game.js variables are always the farm's own state
  // regardless of which area the player currently stands in — same
  // reasoning the original code's own comment gave.
  //
  // farmBuildings/stable/activeMountId/activeShoulderPetId/activeCompanionId/
  // BARN_TIERS are threaded as getter/setter pairs since they're plain
  // `let`s reassigned elsewhere in game.js (world load, companion sync,
  // shop-stock config load).
  let deps = null;
  function init(injectedDeps) {
    deps = injectedDeps;
    registerStarterWindowItemDefs();
    window.PendingAnimalSales?.init?.(injectedDeps); // Shares this roster, wallet and save authority with the shipping cutoff.
  }

  const STARTER_WINDOW_STORAGE_SENTINEL = '__starterWindowsGrantedV1'; // Persisted inside world storage so each world receives the free farmhouse window set exactly once.
  const WINDOW_PERSISTENCE_REPAIR_SENTINEL = '__windowPersistenceRepairGrantV1'; // Existing worlds receive one replacement batch for windows consumed while wall-link persistence was broken.
  const WINDOW_PERSISTENCE_REPAIR_COUNT = 6; // One-time compensation per window type; new worlds keep the normal starter quantity.
  const STARTER_WINDOW_ITEMS = Object.freeze({
    simpleWindowFurniture: Object.freeze({ count: 2, icon: '🪟', label: 'Simple Window', desc: 'A simple framed farmhouse window.' }),
    wideWindowFurniture: Object.freeze({ count: 2, icon: '🪟', label: 'Wide Window', desc: 'A broad framed farmhouse window.' }),
  }); // Crossbar Window remains an authored/dev fixture but is no longer a player furniture item or starter/replacement grant.

  function registerStarterWindowItemDefs() {
    if (!deps?.ITEM_DEFS) return;
    for (const [key, entry] of Object.entries(STARTER_WINDOW_ITEMS)) {
      if (deps.ITEM_DEFS[key]) continue;
      deps.ITEM_DEFS[key] = {
        icon: entry.icon,
        label: entry.label,
        cat: 'furniture',
        sellPrice: key === 'wideWindowFurniture' ? 24 : 16, // Spare window fixtures can be sold without affecting installed windows.
        desc: entry.desc,
      };
    }
  }

  function ensureStarterWindowsInFarmStorage() {
    const store = deps._loadWorldStorage() || {};
    const hadStarterGrant = !!store[STARTER_WINDOW_STORAGE_SENTINEL]; // Existing worlds are the only ones that need repair compensation.
    let changed = false;
    if (Object.prototype.hasOwnProperty.call(store, 'crossbarWindowFurniture')) { delete store.crossbarWindowFurniture; changed = true; } // Disabled player item: clear stale Farm Storage stock while leaving already-placed Crossbar fixtures intact.
    if (!hadStarterGrant) {
      for (const [key, entry] of Object.entries(STARTER_WINDOW_ITEMS)) {
        store[key] = Math.max(0, Number(store[key]) || 0) + entry.count;
      }
      store[STARTER_WINDOW_STORAGE_SENTINEL] = 1;
      changed = true;
    }
    if (hadStarterGrant && !store[WINDOW_PERSISTENCE_REPAIR_SENTINEL]) {
      for (const key of Object.keys(STARTER_WINDOW_ITEMS)) {
        store[key] = Math.max(0, Number(store[key]) || 0) + WINDOW_PERSISTENCE_REPAIR_COUNT;
      }
      store[WINDOW_PERSISTENCE_REPAIR_SENTINEL] = 1;
      changed = true;
    } else if (!hadStarterGrant && !store[WINDOW_PERSISTENCE_REPAIR_SENTINEL]) {
      store[WINDOW_PERSISTENCE_REPAIR_SENTINEL] = 1; // Fresh worlds should not receive a later compensation batch just for opening storage twice.
      changed = true;
    }
    if (!store.__starterGroomingKitGrantedV1) {
      store.groomingKitFurniture = Math.max(0, Number(store.groomingKitFurniture) || 0) + 1;
      store.__starterGroomingKitGrantedV1 = 1;
      changed = true;
    }
    if (changed) deps._saveWorldStorage(store);
    return store;
  }

  // Keyed by `${source}:${id}` so a world-livestock id and a stable id
  // never collide. Values are the ref objects setBreedingPair() expects.
  let farmPairPicks = new Map();

  // Farm tab "move/place" state — armed by a button in renderFarmBuildings(),
  // consumed by the farmGlanceCanvas click handler set up in
  // renderFarmGridGlance(). null when nothing is being moved/placed.
  let _farmPlacementMode = null; // { type: 'move', buildingId } | { type: 'place', tier } — barns only; house-piece move/place lives in the House Layout modal's own _houseLayoutPlacementMode below

  function refreshProductionViews(workstations = false) {
    if (!document.getElementById('menuPanel')?.classList.contains('open') || !document.getElementById('mpFarm')?.classList.contains('active')) return;
    window.FarmProduction?.refreshStatusRows?.(); // Do not rebuild existing Manage buttons or reset the selected category.
    if (workstations) renderFarmProcessors();
    renderFarmStoragePane();
  }

  function renderFarmPanel() {
    if (!document.getElementById('mpFarm')) return;
    renderFarmHeader();
    renderFarmGridGlance();
    renderFarmBuildings();
    renderFarmProcessors();
    renderFarmDew();
    renderFarmFurniture();
    renderFarmLivestock();
    window.WagonUI?.renderFarm();
    renderFamilyProgress();
    renderFarmStoragePane();
    renderFarmhandsSection();

    const addLivestockBtn = document.getElementById('farmAddLivestockBtn');
    if (addLivestockBtn) addLivestockBtn.onclick = () => {
      const picker = document.getElementById('farmAddLivestockPicker');
      if (!picker) return;
      if (!picker.hidden) { picker.hidden = true; return; }
      renderFarmAddLivestockPicker();
      picker.hidden = false;
    };
    const pairBtn = document.getElementById('farmPairBtn');
    if (pairBtn) pairBtn.onclick = () => {
      const [a, b] = [...farmPairPicks.values()];
      if (a && b) {
        setBreedingPair(a, b);
        farmPairPicks.clear();
        renderFarmLivestock();
        return;
      }
      window.FarmBreedingPicker?.init({
        candidates: breedingPickerCandidates,
        picks: () => farmPairPicks,
        setPair: (refA, refB) => { setBreedingPair(refA, refB); farmPairPicks.clear(); renderFarmLivestock(); },
        onClose: () => renderFarmLivestock(), // Roster checkboxes follow whatever was picked here.
      });
      window.FarmBreedingPicker?.open();
    };
    const addFarmhandBtn = document.getElementById('farmAddFarmhandBtn');
    if (addFarmhandBtn) addFarmhandBtn.onclick = () => {
      const id = document.getElementById('farmAddFarmhandSelect')?.value;
      if (!id) return;
      const result = window.__hobunjiAddFarmhand(id, {}); // Accepting a visitor creates the pending cabin entitlement.
      deps.showToast?.(result.ok ? 'Farmhand accepted. Starter cabin reserved.' : result.message, result.ok);
      renderFarmhandsSection();
    };
  }

  function renderFamilyProgress() {
    if (typeof document === 'undefined') return;
    const host = document.getElementById('farmFamilyProgress');
    if (!host) return;
    const family = window.RomanceFamily?.familyProgress?.() || [];
    const chores = window.RomanceFamily?.familyChores?.() || {};
    const fields = window.FarmPlotEditor?.plots?.() || [];
    const stations = new Map((window.FarmProduction?.familyStations?.({ includeInputs: false }) || []).map(station => [station.id, station.label]));
    const escape = deps?.esc || (value => String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])));
    const xpText = value => String(Math.round((Number(value) || 0) * 100) / 100);
    host.innerHTML = family.length ? family.map(member => {
      const assigned = fields.filter(field => field.workers?.includes(member.id)).map(field => field.label || 'Field');
      if (chores.livestock === member.id) assigned.push('Livestock');
      for (const [id, assignment] of Object.entries(chores.processing || {})) if (assignment?.workerId === member.id && stations.has(id)) assigned.push(stations.get(id));
      if (member.vatId) assigned.push('Squeezing vat');
      const maxed = member.level >= member.maxLevel;
      const progress = maxed ? 1 : Math.max(0, Math.min(1, member.xp / Math.max(1, member.nextLevelXp)));
      const status = member.carrying ? 'Being carried' : member.following ? 'Following you' : member.role === 'Baby' ? 'Learning by observation' : 'Assignments: ' + (assigned.join(', ') || 'None');
      return `<div class="farm-row" style="display:grid;gap:5px;align-items:start">
        <strong>${escape(member.name)} · ${escape(member.role)}</strong>
        <span>Usefulness level ${escape(member.level)} / ${escape(member.maxLevel)}</span>
        <progress aria-label="Usefulness XP" max="1" value="${progress}" style="width:100%;accent-color:var(--accent,#d9ad65)"></progress>
        <span class="farm-note">${maxed ? 'Maximum level' : xpText(member.xp) + ' / ' + xpText(member.nextLevelXp) + ' XP'}</span>
        <span class="farm-note">${escape(status)}</span>
      </div>`;
    }).join('') : window.FarmAccess?.membershipRole?.() === 'visitor'
      ? '<p class="farm-note">Visitors can make friends. The farm owner must accept you as a farmhand before you can date or establish a family.</p>'
      : window.FarmAccess?.membershipRole?.() === 'farmhand'
        ? '<p class="farm-note">' + (window.HousePieces?.cabinForHome?.(window.FarmAccess.ownCabinHomeId()) ? 'Your cabin is established. Dating and marriage are available.' : 'Your starter cabin is reserved. You can date now; build the cabin before marrying.') + '</p>'
        : '<p class="farm-note">No spouse or children yet.</p>';
    renderFamilyActivity(family, escape);
    const refresh = document.getElementById('farmFamilyRefreshBtn');
    if (refresh) refresh.onclick = renderFamilyProgress;
    const choresButton = document.getElementById('farmFamilyChoresBtn'); // Reuse the in-world farmwork editor rather than duplicate assignments.
    if (choresButton) {
      choresButton.hidden = !window.FarmworkUI?.canOpen?.();
      choresButton.onclick = () => {
        if (!window.FarmworkUI?.canOpen?.()) return;
        if (window.FarmworkUI.open()) deps.closeMenu?.();
      };
    }
  }
  // Last seven days: what each family member did and the work points it cost.
  function renderFamilyActivity(family, escape) {
    const host = document.getElementById('farmFamilyActivity');
    if (!host) return;
    const names = new Map(family.map(member => [member.id, member.name]));
    const today = window.WorkBudget?.activity?.() || [];
    const now = Number(deps?.calendar?.day ?? window.CalendarSystem?.getDay?.());
    const dayName = day => day === now ? 'Today' : day === now - 1 ? 'Yesterday' : `Day ${day}`;
    host.innerHTML = today.map(({ day, members }) => `<div class="farm-row" style="display:grid;gap:5px;align-items:start"><strong>${escape(dayName(day))}</strong>${Object.entries(members).map(([id, things]) =>
      `<span>${escape(names.get(id) || id)} · ${things.reduce((sum, thing) => sum + thing.points, 0)} work points</span>${things.map(thing =>
        `<span class="farm-note">${escape(thing.what)}${thing.count > 1 ? ' ×' + thing.count : ''} (${thing.points} points)</span>`).join('')}`).join('')}</div>`).join('')
      || '<p class="farm-note">No family work recorded in the last seven days.</p>';
  }
  function refreshVisibleFamilyProgress() {
    if (typeof document === 'undefined') return;
    const pane = document.getElementById('mpFarm'), section = document.getElementById('farmSectionFamily');
    if (pane?.classList.contains('active') && section?.getClientRects?.().length) renderFamilyProgress();
  }

  function showFarmMap() {
    if (!window.ControllerUI?.showSection?.('mpFarm', 'farmSectionLayout')) document.getElementById('farmGlanceCanvas')?.scrollIntoView?.({ block: 'nearest' });
  }

  function renderFarmHeader() {
    const input = document.getElementById('farmNameInput');
    const saveBtn = document.getElementById('farmNameSaveBtn');
    const ownerSpan = document.getElementById('farmOwnerName');
    const display = document.getElementById('farmNameDisplay'); // Persistent identity without an editable control in the navigation path.
    if (display) display.textContent = deps.getFarmName();
    const owner = deps.isFarmOwner();
    if (input) { input.value = deps.getFarmName(); input.disabled = !owner; }
    if (saveBtn) {
      saveBtn.hidden = !owner;
      saveBtn.onclick = () => { deps.setFarmName(input.value); renderFarmHeader(); deps.showToast('Farm renamed.', true); };
    }
    if (ownerSpan) ownerSpan.textContent = deps.getFarmOwnerName();
    const colorHost = document.getElementById('farmNaturalColors') || document.createElement('div'); // Reuses the header host without accumulating duplicate controls.
    colorHost.id = 'farmNaturalColors'; colorHost.replaceChildren();
    input?.parentElement?.after(colorHost);
    window.FarmWorldSettings?.renderOwnerControls(colorHost);
  }

  const FARM_GLANCE_PX = 10;

  // Flat marker colors for worldObjects types on the Layout glance
  // canvas, keyed by the same `type` tag each object carries (see
  // farm-buildings.js's _makeWorldObject, game.js's registerSitWorldObject/
  // makeSellCrate/makeSupplyBox). Processing furniture is excluded here —
  // it gets its live status color instead (see farmProcessorStatus).
  const WORLD_OBJECT_TYPE_COLORS = {
    barn: 'rgba(200,80,60,0.9)',
    house_piece: 'rgba(120,90,60,0.9)',
    house_entrance: 'rgba(120,90,60,0.9)',
    sell_crate: 'rgba(230,190,80,0.9)',
    supply_box: 'rgba(230,190,80,0.9)',
    decorative_furniture: 'rgba(150,100,220,0.9)',
    default: 'rgba(200,80,60,0.9)',
  };

  // Shared by the whole-farm glance canvas and the House Layout editor's
  // own zoomed-in canvas (see renderHouseLayout below) — keyed by
  // deps.TileType, built lazily since TileType isn't available until init().
  let _farmGlanceTileColors = null;
  function _tileColors() {
    if (_farmGlanceTileColors) return _farmGlanceTileColors;
    const TileType = deps.TileType;
    _farmGlanceTileColors = {
      [TileType.GRASS]: '#3c6e3f', [TileType.WEEDS]: '#4f5c2e', [TileType.TILLED]: '#6b4a30',
      [TileType.TRENCH]: '#25445c', [TileType.RAISED]: '#8a6a3d', [TileType.PADDY]: '#2f6a63',
      [TileType.ROCK]: '#6b6b6f', [TileType.SHRUB]: '#2e4a2c', [TileType.PATH]: '#8f8672',
      [TileType.RIVER]: '#2c6fa8', [TileType.STREAM]: '#3a83bd', [TileType.RAMP]: '#7a7a68', [TileType.WATERFALL]: '#4ea0d6',
    };
    return _farmGlanceTileColors;
  }

  // Read-only top-down status glance — modeled on the map-editor's canvas2d
  // cell-fill approach, but simplified: no camera controls, no editing,
  // just "what does the farm look like right now."
  let glanceLayer = 'crops'; // Map mode persists when switching Farm pages.
  let glanceTile = null; // Shared pointer/controller inspection coordinate.
  function inspectFarmTile(col, row, userSelected = false) {
    glanceTile = { col, row };
    const tile = deps.getGrid()?.[row]?.[col], label = document.getElementById('farmGlanceInspect');
    if (!label) return;
    const crop = tile?.crop && deps.cropData?.[tile.crop];
    if (userSelected && glanceLayer === 'water' && crop) window.HobunjiActivityEvents?.emit('farm_water_inspected', { crop: tile.crop });
    const moisture = tile && Number.isFinite(tile.water) ? Math.round(100 * tile.water / (deps.MAX_WATER || 1)) + '% water' : '';
    label.textContent = tile ? col + ', ' + row + ' · ' + (crop?.label || tile.type) + ' · ' + moisture
      + (crop ? ' · ' + (tile.cropReady ? 'Ready' : (tile.stress || 'Growing')) + (tile.fertilized ? ' · Fertilized' : '') : '') : 'Unpurchased land';
  }

  function renderFarmGridGlance() {
    const canvas = document.getElementById('farmGlanceCanvas');
    if (!canvas) return;
    const FARM_GLANCE_TILE_COLORS = _tileColors();
    const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
    const layers = document.getElementById('farmGlanceLayers');
    if (layers && !layers.dataset.bound) {
      layers.dataset.bound = '1';
      for (const button of layers.querySelectorAll('button[data-farm-layer]')) button.onclick = () => { glanceLayer = button.dataset.farmLayer; renderFarmGridGlance(); };
      for (const button of layers.querySelectorAll('button[data-farm-step]')) button.onclick = () => {
        const bounds = window.FarmExpansion?.bounds || { minCol: 0, cols: deps.COLS, rows: deps.ROWS };
        const [dx, dy] = button.dataset.farmStep.split(',').map(Number);
        const point = glanceTile || { col: Math.floor((bounds.cols + (bounds.minCol || 0)) / 2), row: Math.floor(bounds.rows / 2) };
        inspectFarmTile(Math.max(bounds.minCol || 0, Math.min(bounds.cols - 1, point.col + dx)), Math.max(0, Math.min(bounds.rows - 1, point.row + dy)), true);
        renderFarmGridGlance();
      };
    }
    for (const button of layers?.querySelectorAll('button[data-farm-layer]') || []) button.setAttribute('aria-pressed', String(button.dataset.farmLayer === glanceLayer));
    canvas.width = (cols - minCol) * FARM_GLANCE_PX;
    canvas.height = rows * FARM_GLANCE_PX;
    const expansion = window.FarmExpansion;
    let progress = document.getElementById('farmExpansionStatus');
    if (expansion?.active) {
      if (!progress) {
        progress = document.createElement('p');
        progress.id = 'farmExpansionStatus';
        canvas.parentElement.parentElement?.appendChild(progress);
      }
      progress.hidden = false;
      progress.textContent = `Cliff excavation · ${expansion.remainingHours()} in-game hours remaining`;
    } else if (progress) progress.hidden = true;
    canvas.dataset.iconMarkers = '1';
    const markers = document.getElementById('farmGlanceMarkers') || document.createElement('div'); // Independent DOM icons reuse the inventory renderers without tainting the map canvas.
    markers.id = 'farmGlanceMarkers';
    markers.replaceChildren();
    if (!markers.parentElement) canvas.parentElement.appendChild(markers);
    const marker = (col, row, label, icon) => {
      const element = document.createElement('span'); // Non-focusable map annotations never add navigation stops.
      element.className = 'farm-map-icon'; element.title = label; element.setAttribute('aria-label', label);
      element.style.left = `${(col - minCol + 0.5) / (cols - minCol) * 100}%`;
      element.style.top = `${(row + 0.5) / rows * 100}%`;
      element.textContent = icon; markers.appendChild(element); return element;
    };
    const ctx = canvas.getContext('2d');
    const PX = FARM_GLANCE_PX;
    const grid = deps.getGrid();
    for (let r = 0; r < rows; r++) {
      for (let c = minCol; c < cols; c++) {
        const tile = grid[r]?.[c];
        ctx.fillStyle = tile ? (FARM_GLANCE_TILE_COLORS[tile.type] || '#3c6e3f') : '#1a1a1a';
        ctx.fillRect((c - minCol) * PX, r * PX, PX, PX);
        if (tile && glanceLayer === 'water') {
          const fraction = Math.max(0, Math.min(1, (Number(tile.water) || 0) / (deps.MAX_WATER || 1)));
          ctx.fillStyle = 'rgba(40,155,255,' + fraction + ')'; ctx.fillRect((c - minCol) * PX, r * PX, PX, PX);
        }
        if (tile?.crop && glanceLayer === 'work') {
          ctx.fillStyle = tile.cropReady ? '#e2bd4e' : tile.stress ? '#bd644a' : tile.fertilized ? '#82bc64' : '#477852';
          ctx.fillRect((c - minCol) * PX, r * PX, PX, PX);
        }
        if (tile?.crop && glanceLayer === 'crops') {
          const key = deps.cropData?.[tile.crop]?.cropKey || tile.crop; // Harvest item identity drives the same icon as the bag.
          const def = deps.ITEM_DEFS[key] || {}; // Missing/modded crops retain a readable fallback.
          const icon = marker(c, r, `${def.label || key}${tile.cropReady ? ' (ready)' : ' (growing)'}`, def.icon || '🌱'); // Crop status remains visible around its item artwork.
          icon.classList.add(tile.cropReady ? 'crop-ready' : 'crop-growing');
          deps.applyItemSpriteIcon?.(icon, def, key);
        }
        if (deps.isHouseFootprint(c, r)) {
          ctx.fillStyle = 'rgba(120,90,60,0.9)';
          ctx.fillRect((c - minCol) * PX, r * PX, PX, PX);
        }
        // Dew piles are tile data, not a worldObjects entry (see
        // dew-vats.js), so they'd otherwise never show up on this map at
        // all — drawn as a small droplet marker instead of a flat fill so
        // it doesn't get confused with a tile-type color underneath it.
        if (tile?.dewPile) {
          ctx.fillStyle = '#5fc9f5';
          ctx.beginPath();
          ctx.arc((c - minCol) * PX + PX / 2, r * PX + PX / 2, PX * 0.28, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    // Buildings / furniture / crates — everything occupying a farm tile
    // that isn't an animal (animals get their own marker below).
    // Processing furniture gets its actual status color (see
    // farmProcessorStatus, shared with the Processors tile grid below);
    // every other object type gets its own flat color so barns, crates,
    // and placed decorative furniture read as distinct at a glance.
    const _glanceLivestock = deps.processingFurnitureObjects.size ? deps._loadWorldLivestock() : null;
    deps.worldObjects.forEach((obj, key) => {
      if (!obj || obj.type === 'animal') return;
      const [c, r] = key.split(',').map(Number);
      ctx.fillStyle = obj.type === 'processing_furniture' ? FARM_PROCESSOR_STATUS_COLORS[farmProcessorStatus(obj, _glanceLivestock).status]
        : WORLD_OBJECT_TYPE_COLORS[obj.type] || WORLD_OBJECT_TYPE_COLORS.default;
      ctx.fillRect((c - minCol) * PX, r * PX, PX, PX);
    });
    // Shared chatheads preserve each animal's authored framing and genotype.
    deps.animalObjects.forEach(a => {
      const kind = a.animalKey || a.kind; // Live farm animals store their species under animalKey.
      const icon = marker(a.col, a.row, a.name || kind || 'Animal', '🐾'); // Placeholder remains available if portrait assets fail.
      icon.classList.add('farm-map-animal');
      window.InventoryStacks?.applyHeadIcon(icon, kind, a.genotype);
    });

    window.FarmGlancePalette?.apply?.(); // Direct overlay redraws also preserve service box colors.
    if (glanceTile) {
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
      ctx.strokeRect?.((glanceTile.col - minCol) * PX + 1, glanceTile.row * PX + 1, PX - 2, PX - 2);
      inspectFarmTile(glanceTile.col, glanceTile.row);
    }
    const legend = document.getElementById('farmGridLegend');
    if (legend && !legend.dataset.built) {
      legend.dataset.built = '1';
      legend.innerHTML = [
        ['#3c6e3f', 'Grass'], ['#6b4a30', 'Tilled'], ['#25445c', 'Trench'],
        ['#8fd66b', 'Growing crop'], ['#f9e28a', 'Ready crop'],
        [WORLD_OBJECT_TYPE_COLORS.barn, 'Barn'], [WORLD_OBJECT_TYPE_COLORS.sell_crate, 'Crate/box'],
        [WORLD_OBJECT_TYPE_COLORS.decorative_furniture, 'Furniture'], ['#5fc9f5', 'Dew pile'],
        ['#6b6b6f', 'Rock/obstruction'],
        ['#ffd27a', 'Livestock'],
        [FARM_PROCESSOR_STATUS_COLORS.idle, 'Processor: idle'],
        [FARM_PROCESSOR_STATUS_COLORS.working, 'Processor: working'],
        [FARM_PROCESSOR_STATUS_COLORS.ready, 'Processor: ready'],
        [FARM_PROCESSOR_STATUS_COLORS.livestock, 'Processor: livestock-worked'],
      ].map(([color, label]) => `<span><i style="background:${color}"></i>${deps.esc(label)}</span>`).join('');
    }

    // Click-to-move/place — only active while _farmPlacementMode is armed
    // (see renderFarmBuildings()'s Move/Place buttons). Bound once; reads
    // _farmPlacementMode fresh on every click rather than being rebuilt.
    if (!canvas.dataset.clickBound) {
      canvas.dataset.clickBound = '1';
      canvas.addEventListener('click', (e) => {
        const rect = canvas.getBoundingClientRect();
        const origin = window.FarmExpansion?.bounds.minCol ?? 0; // The bound handler survives map redraws.
        const col = origin + Math.floor((e.clientX - rect.left) * (canvas.width / rect.width) / PX);
        const row = Math.floor((e.clientY - rect.top) * (canvas.height / rect.height) / PX);
        if ((!_farmPlacementMode && !window.FarmProduction?.hasPlacement()) || !deps.hasFarmPermission('alterFarm')) { inspectFarmTile(col, row, true); renderFarmGridGlance(); return; }
        if (window.FarmProduction?.hasPlacement()) {
          const productionResult = window.FarmProduction.placeAt(col, row); // Uses this same map-click owner for multi-tile production buildings.
          deps.showToast(productionResult.message, productionResult.ok); window.FarmPanel.render(); return;
        }
        const mode = _farmPlacementMode;
        const result = mode.type === 'move' ? window.FarmBuildings.move(mode.buildingId, col, row)
          : window.FarmBuildings.placePlan(mode.tier, col, row);
        deps.showToast(result.message, result.ok);
        if (result.ok) _farmPlacementMode = null;
        window.FarmPanel.render(); // Reapply barn/incubator/shipping decorators after rebuilding both farm pages.
      });
    }
    canvas.style.cursor = (_farmPlacementMode || window.FarmProduction?.hasPlacement()) ? 'crosshair' : '';
  }

  // Status and management stay on Buildings. Rename/materials and editing
  // actions live on Plans & Layout; owned plans open the map for placement.
  function renderFarmBuildings() {
    const list = document.getElementById('farmBuildingsList');
    const note = document.getElementById('farmBuildingsNote');
    const cancelBtn = document.getElementById('farmCancelPlacementBtn');
    if (!list) return;
    const canAlter = deps.hasFarmPermission('alterFarm');
    const BARN_TIERS = deps.getBarnTiers();
    list.innerHTML = '';
    const customization = document.getElementById('farmBuildingCustomizationList') || list; // Existing editor actions have a dedicated page; management stays in Buildings.
    if (customization !== list) customization.replaceChildren();

    if (note) {
      note.textContent = !canAlter ? "Only the farm's owner (or a granted farmhand) can move or build here."
        : _farmPlacementMode
          ? (_farmPlacementMode.type === 'move' ? 'Choose a tile on the Overview map to move it there.'
            : `Choose a tile on the Overview map to place the ${BARN_TIERS[_farmPlacementMode.tier].label} foundation.`)
          : 'View farm structures here. Open Plans & Layout to build or rearrange them.';
    }
    if (cancelBtn) {
      cancelBtn.hidden = !_farmPlacementMode && !window.FarmProduction?.hasPlacement();
      cancelBtn.onclick = () => { _farmPlacementMode = null; window.FarmProduction?.cancelPlacement(); window.FarmPanel.render(); };
    }

    const addRow = (label, w, h, onMove) => {
      const row = document.createElement('div');
      row.className = 'farm-row';
      row.innerHTML = `<span class="farm-row-name">${deps.esc(label)}</span><span class="farm-note">${w}×${h}</span>`;
      if (canAlter && onMove) {
        const editRow = row.cloneNode(true); // Preserve a plain status row for everyday inspection.
        const btn = document.createElement('button');
        btn.className = 'settings-small-btn';
        btn.textContent = 'Move';
        btn.addEventListener('click', onMove);
        editRow.appendChild(btn); customization.appendChild(editRow);
      }
      list.appendChild(row);
    };

    window.FarmLayoutEditor?.renderLauncher?.(customization); // Whole-farm structure layout (house, barns, production buildings, shipping box).

    const pieces = _ownHouseLayoutPieces();
    if (pieces.length) {
      const built = pieces.filter(p => p.stage === 'built').length;
      const foundations = pieces.length - built;
      const row = document.createElement('div');
      row.className = 'farm-row';
      const status = foundations
        ? `${pieces.length} room${pieces.length === 1 ? '' : 's'} (${foundations} unbuilt)`
        : `${pieces.length} room${pieces.length === 1 ? '' : 's'}`;
      row.innerHTML = `<span class="farm-row-name">🏠 ${pieces[0].homeId ? "Your Cabin" : "House"}</span><span class="farm-note">${deps.esc(status)}</span>`;
      const btn = document.createElement('button');
      btn.className = 'settings-small-btn';
      btn.textContent = 'Edit Layout';
      btn.addEventListener('click', () => openHouseLayoutModal());
      const editRow = row.cloneNode(true); // Keep house status on Buildings while its editor lives on Plans & Layout.
      editRow.appendChild(btn); customization.appendChild(editRow);
      list.appendChild(row);
    }

    deps.getFarmBuildings().filter(b => b.kind === 'barn').forEach(b => {
      const tier = BARN_TIERS[b.tier];
      addRow(`🏚 ${tier.label}${b.stage === 'foundation' ? ' (foundation)' : ''}`, b.w, b.h,
        () => window.FarmLayoutEditor?.open?.('farm_barn_' + b.id));
    });

    if (canAlter) {
      Object.entries(BARN_TIERS).forEach(([tier, def]) => {
        const owned = deps.inventory[def.planItem] || 0;
        if (owned < 1) return;
        const row = document.createElement('div');
        row.className = 'farm-row';
        row.innerHTML = `<span class="farm-row-name">📜 ${deps.esc(def.label)} Plan</span><span class="farm-note">${owned} owned</span>`;
        const btn = document.createElement('button');
        btn.className = 'settings-small-btn';
        btn.textContent = 'Place';
        btn.addEventListener('click', () => { if (window.FarmLayoutEditor?.openPlan) { window.FarmLayoutEditor.openPlan('barn', tier); return; } window.FarmProduction?.cancelPlacement(); _farmPlacementMode = { type: 'place', tier }; window.FarmPanel.render(); showFarmMap(); });
        row.appendChild(btn);
        customization.appendChild(row);
      });
    }
    const productionList = document.getElementById('farmProductionBuildingList') || list; // Production orders have their own category; construction remains in Plans & Layout.
    if (productionList !== list) productionList.replaceChildren();
    window.FarmProduction?.renderRows(productionList, customization);
  }

  // ── House Layout editor ─────────────────────────────────────────────
  // A full-screen "hidden tab" opened from the consolidated "House" row's
  // Edit Layout button — not a small popup. Mirrors the reference
  // hobunji_modular_farmhouse_join_demo's own Exterior 3D viewport: a
  // locked (no orbit/rotate) top-down orthographic camera over the live
  // farm scene, and you MOVE a piece by dragging it directly in that
  // viewport instead of arming a mode and clicking a separate flat 2D map.
  // Actions with no natural drag gesture (select/build/rotate a
  // piece, place a new owned deed) live in the side panel instead.
  let _houseLayoutSelectedId = null;         // piece id whose actions show in the side panel
  let _houseLayoutPlacementMode = null;      // { type: 'placeHouseDeed', pieceKey } — armed by a Deeds Place button, consumed by the next plain (non-drag) tap
  let _houseLayoutDrag = null;               // { entry, moved, grabDX, grabDZ, candidateCol, candidateRow, isWholeHouse } while a pointer is down on a piece
  let _houseLayoutFeatureMode = null;        // 'entrance' | 'chimney' | 'remove' — armed by an Architecture toggle button, consumed by the next plain (non-drag) tap; stays armed across multiple taps (unlike deed placement) so placing several fixtures doesn't need re-arming each time
  let _layoutCancelPointer = null; // Closing/switching editors releases captured gestures before another building is opened.
  let _layoutAdapter = null; // Barn-specific data/actions use the same house modal, renderer, and pointer handlers.
  const HOUSE_LAYOUT_MARGIN = 2;
  function _ownHouseLayoutPieces() {
    const homeId = window.FarmAccess?.householdHomeId?.() || null; // Default editor represents the current character's residence.
    if (window.FarmAccess?.ownsHome && !window.FarmAccess.ownsHome(homeId)) return [];
    return deps.getHousePieces().filter(piece => (piece.homeId || null) === homeId);
  }
  function _layoutPieces() { return _layoutAdapter ? _layoutAdapter.getPieces() : _ownHouseLayoutPieces(); }
  const _layoutCursor = { active: false, col: 0, row: 0, carry: null, direction: '', nextMove: 0, confirmDown: false, cancelDown: false }; // Shared by farm/house/barn top-down controller editing; pointer handling remains independent.
  const LAYOUT_CURSOR_INITIAL_REPEAT = 380; // Matching ControllerUI's first held-direction repeat.
  const LAYOUT_CURSOR_REPEAT = 140; // Matching ControllerUI's subsequent tile steps.

  function openHouseLayoutModal(adapter = null) {
    const modal = document.getElementById('houseLayoutModal');
    if (!modal) return;
    closeHouseLayoutModal();
    _layoutAdapter = adapter;
    _houseLayoutSelectedId = adapter?.selectedId || null;
    _houseLayoutPlacementMode = adapter?.initialPlacement || null;
    _setLayoutCursorActive(false); // The previous editor must not leave its cursor/carry state behind.
    const title = adapter?.title || (_ownHouseLayoutPieces().some(piece => piece.homeId) ? 'Cabin Layout' : 'House Layout'); // Shared header reflects the currently edited building.
    modal.querySelector('.house-layout-title').textContent = title;
    const listTitle = modal.querySelector('.house-layout-side > .house-layout-section-title'); // Adapters name their own piece list (rooms, structures).
    if (listTitle) listTitle.textContent = adapter?.listTitle || 'Rooms';
    modal.setAttribute('aria-label', title);
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    const closeBtn = document.getElementById('houseLayoutClose');
    if (!document.getElementById('houseLayoutDebug')) {
      const debugBtn = document.createElement('button'); // Shared mobile-accessible diagnostics for either editor.
      debugBtn.id = 'houseLayoutDebug'; debugBtn.className = 'settings-small-btn'; debugBtn.textContent = 'Copy Layout Debug';
      debugBtn.addEventListener('click', async () => {
        const breeding = window.CropVarieties?.lastBreeding; // Most recently observed crop pairing, not fabricated ancestry for arbitrary saved seed stacks.
        const report = JSON.stringify({
          layout:window.FarmPanel.layoutEditorDebug(),farmColors:window.FarmWorldSettings?.current?.(),
          barn:_layoutAdapter ? (_layoutAdapter.debugSnapshot ? _layoutAdapter.debugSnapshot() : window.BarnIncubator?.debugSnapshot?.()) : null,
          waterClock: window.WaterSystem?.farmClockDebug?.(),
          cropGenealogy:{status:window.CropVarieties?.provenanceStatus || null,lastBreeding:breeding || null,
            lastChildRoutes:breeding ? window.CropVarieties?.provenanceFor?.(breeding.offspring) || null : null},
          breedingMateFollowing:window.FarmAnimals?.breedingFollowDebug?.() || null, // Existing mobile Copy Layout Debug now shows live world-only follower-to-leader bindings.
          livestockBirths:(deps?.loadWorldLivestock?.() || []).filter(entry=>entry.offspringProvenance)
            .slice(-20).map(entry=>({id:entry.id,species:entry.kind,provenance:entry.offspringProvenance})),
          stabledBirths:(deps?.getStable?.() || []).filter(entry=>entry.offspringProvenance)
            .slice(-20).map(entry=>({id:entry.id,species:entry.kind,provenance:entry.offspringProvenance})), // Transfer of a bred animal moves its genealogy with the animal into its new personal save owner.
        },null,2); // Existing phone Copy Layout Debug includes only bounded genealogy readbacks on demand.
        try { await navigator.clipboard.writeText(report); deps.showToast('Layout debug copied.', true); }
        catch (_) { window.prompt?.('Copy layout debug:', report); }
      });
      closeBtn.before(debugBtn);
    }
    if (closeBtn && !closeBtn.dataset.bound) {
      closeBtn.dataset.bound = '1';
      closeBtn.addEventListener('click', closeHouseLayoutModal);
    }
    if (!window.__houseLayoutResizeBound) {
      window.__houseLayoutResizeBound = true;
      window.addEventListener('keydown', event => {
        if (event.key === 'Escape' && modal.classList.contains('open')) {
          event.preventDefault();
          closeHouseLayoutModal();
        }
      });
      window.addEventListener('resize', () => {
        if (document.getElementById('houseLayoutModal')?.classList.contains('open')) _renderHouseLayout3d();
      });
    }
    renderHouseLayoutModal();
    if (_houseLayoutRafId === null) _houseLayoutTick();
  }
  function closeHouseLayoutModal() {
    const modal = document.getElementById('houseLayoutModal');
    if (!modal) return;
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    _houseLayoutPlacementMode = null;
    _houseLayoutFeatureMode = null;
    _layoutCancelPointer?.();
    _setLayoutCursorActive(false);
    _houseLayoutDrag = null;
    _houseLayoutSelectedId = null;
    _layoutAdapter = null;
    _hideGhost();
    if (_houseLayoutRafId !== null) { cancelAnimationFrame(_houseLayoutRafId); _houseLayoutRafId = null; }
  }

  // House pieces' own bounding box (every current piece, foundation or
  // built) plus a fixed margin, clamped to the farm's own bounds — defines
  // the 3D camera's framing.
  function _houseLayoutViewBounds() {
    const farm = _layoutAdapter?.kind === 'farm' ? window.FarmExpansion?.bounds : null;
    if (farm) return { col: farm.minCol, row: 0, w: farm.cols - farm.minCol, h: farm.rows };
    const pieces = _layoutAdapter?.getViewPieces?.() || _layoutPieces(); // Include possible addition positions when framing the shared editor.
    if (!pieces.length) return { col: 0, row: 0, w: Math.min(deps.COLS, 10), h: Math.min(deps.ROWS, 10) };
    let minC = Infinity, minR = Infinity, maxC = -Infinity, maxR = -Infinity;
    pieces.forEach(p => {
      minC = Math.min(minC, p.col); minR = Math.min(minR, p.row);
      maxC = Math.max(maxC, p.col + p.w); maxR = Math.max(maxR, p.row + p.h);
    });
    const limits = _layoutAdapter?.kind === 'barn' ? window.FarmExpansion?.bounds : null; // Barn editors must frame relocated structures; house rooms retain their original interior-coordinate domain.
    const margin = !_layoutAdapter && pieces.some(piece => piece.homeId) ? 4 : HOUSE_LAYOUT_MARGIN; // Frame the compact large-wing footprint.
    const col = Math.max(limits?.minCol ?? 0, minC - margin);
    const row = Math.max(0, minR - margin);
    const w = Math.min(limits?.cols ?? deps.COLS, maxC + margin) - col;
    const h = Math.min(limits?.rows ?? deps.ROWS, maxR + margin) - row;
    return { col, row, w, h };
  }

  // Locked-camera top-down orthographic view of the live farm scene, framed
  // on the house's current bounding box — reuses the same scene every other
  // farm/house rendering already lives in (deps.scene), so lighting,
  // terrain, and every other piece/building show up exactly as they do in
  // the real 3D world. Renderer/camera/overlay scene (for the drag-ghost
  // and selection outline — kept out of the real scene so they never affect
  // normal gameplay rendering) are created once and reused across opens.
  let _houseLayout3d = null;
  function _ensureHouseLayout3d() {
    if (_houseLayout3d) return _houseLayout3d;
    const canvas = document.getElementById('houseLayout3dCanvas');
    if (!canvas || !deps.scene || typeof THREE === 'undefined') return null;
    // The game's renderer kind (js/renderer-backend.js): this draws the live scene, whose materials are node materials under WebGPU.
    const renderer = window.HobunjiRenderer ? window.HobunjiRenderer.create({ canvas, antialias: true }) : new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.autoClear = false; // manual clear() once per frame, see _renderHouseLayout3d — lets the overlay scene draw over the real one without a second clear
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
    camera.up.set(0, 0, -1); // straight down would leave the default (0,1,0) up parallel to the view direction

    const overlayScene = new THREE.Scene();
    const ghostMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: 0xf9e28a, transparent: true, opacity: 0.4, depthTest: false })
    );
    ghostMesh.visible = false;
    overlayScene.add(ghostMesh);
    const selectBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false })
    );
    selectBox.visible = false;
    overlayScene.add(selectBox);
    const cursorBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(0.96, 0.08, 0.96)),
      new THREE.LineBasicMaterial({ color: 0x64e7ff, depthTest: false })
    ); // A one-ground-tile outline, independent of the selected building's bounding box.
    cursorBox.visible = false;
    overlayScene.add(cursorBox);

    // House pieces render with plain MeshLambertMaterial (see HousePieceGen.js)
    // and no emissive boost — the same "reads as a solid black blob under
    // anything but bright light" issue game.js's own floorMat() comment
    // documents for rock tiles, just never patched for house roofs/walls
    // since nobody used to stare at one from directly overhead for long.
    // Rather than touching that shared material (also used for every barn,
    // NPC house, and the real player house — changing it would restyle the
    // whole game), add a strong flat fill light scoped to just this editor's
    // own snapshot: added to deps.scene immediately before this renderer's
    // own render() call and removed immediately after (see
    // _renderHouseLayout3d), synchronously, so the main render loop never
    // observes it and gameplay lighting/mood is untouched.
    const fillLight = new THREE.AmbientLight(0xffffff, 1.1);

    _houseLayout3d = { renderer, camera, overlayScene, ghostMesh, selectBox, cursorBox, fillLight };
    return _houseLayout3d;
  }
  // Sizes the renderer to the viewport container's actual CSS size and
  // frames the locked top-down camera on the house's bounding box, fit to
  // whichever axis (width/height) is tighter for the container's aspect
  // ratio so the house is never cropped.
  function _resizeAndFrameHouseLayout3d() {
    const ctx3d = _ensureHouseLayout3d();
    if (!ctx3d) return null;
    const canvas = document.getElementById('houseLayout3dCanvas');
    const wrap = canvas?.parentElement;
    if (!wrap) return null;
    const w = Math.max(50, wrap.clientWidth), h = Math.max(50, wrap.clientHeight);
    if (canvas.width !== w || canvas.height !== h) ctx3d.renderer.setSize(w, h, false);
    const bounds = _houseLayoutViewBounds();
    const cx = bounds.col + bounds.w / 2, cz = bounds.row + bounds.h / 2;
    const aspect = w / h;
    let halfH = Math.max(3, bounds.h / 2 + 1), halfW = halfH * aspect;
    if (halfW < bounds.w / 2 + 1) { halfW = Math.max(3, bounds.w / 2 + 1); halfH = halfW / aspect; }
    const { camera } = ctx3d;
    camera.left = -halfW; camera.right = halfW; camera.top = halfH; camera.bottom = -halfH;
    camera.position.set(cx, 30, cz);
    camera.lookAt(cx, 0, cz);
    camera.updateProjectionMatrix();
    return bounds;
  }
  function _renderHouseLayout3d() {
    const ctx3d = _ensureHouseLayout3d();
    if (!ctx3d) return;
    _resizeAndFrameHouseLayout3d();
    const { renderer, camera, overlayScene, selectBox, cursorBox, fillLight } = ctx3d;
    cursorBox.visible = _layoutCursor.active;
    if (_layoutCursor.active) cursorBox.position.set(_layoutCursor.col + 0.5, 1.9, _layoutCursor.row + 0.5);
    const selected = _layoutPieces().find(p => p.id === _houseLayoutSelectedId);
    if (selected) {
      selectBox.visible = true;
      const sizeKey = `${selected.w},${selected.h}`; // Rebuild the selection outline only when its dimensions change.
      if (selectBox.userData.sizeKey !== sizeKey) {
        selectBox.geometry.dispose();
        const box = new THREE.BoxGeometry(selected.w, 1.6, selected.h); // Temporary source geometry for the shared selection edges.
        selectBox.geometry = new THREE.EdgesGeometry(box);
        box.dispose();
        selectBox.userData.sizeKey = sizeKey;
      }
      selectBox.position.set(selected.col + selected.w / 2, 0.8, selected.row + selected.h / 2);
    } else {
      selectBox.visible = false;
    }
    // Also skip fog for this pass: it's tuned for a close-up player-eye-level
    // camera, and this locked top-down one sits ~30 units above everything,
    // putting the whole house at roughly the same (fairly heavy) fog depth.
    // Both changes are undone synchronously right after this render call,
    // before any other code — including the main render loop's own frame —
    // can run, so neither the added light nor the disabled fog ever affects
    // the actual player view.
    const savedFog = deps.scene.fog;
    deps.scene.fog = null;
    deps.scene.add(fillLight);
    renderer.clear();
    let sleepRenderScope = false; // Acquired inside the protected block so a preparation failure cannot strand the temporary Farm-layout light/fog overrides.
    try {
      sleepRenderScope = window.AnimalSleepPresentation?.beginExternalRenderScope?.('farm-house-layout') === true; // This modal owns a separate renderer/RAF but draws the live farm scene, so it explicitly requests the same sleep presentation as gameplay.
      renderer.render(deps.scene, camera);
    } finally {
      if (sleepRenderScope) window.AnimalSleepPresentation?.endExternalRenderScope?.();
      deps.scene.remove(fillLight);
      deps.scene.fog = savedFog;
    }
    renderer.render(overlayScene, camera);
  }
  let _houseLayoutRafId = null;
  function _houseLayoutTick() {
    _renderHouseLayout3d();
    _houseLayoutRafId = requestAnimationFrame(_houseLayoutTick);
  }

  function _updateGhost(drag) {
    const ctx3d = _ensureHouseLayout3d();
    if (!ctx3d) return;
    let gw = drag.entry.w, gh = drag.entry.h, gCol = drag.candidateCol, gRow = drag.candidateRow;
    if (drag.isWholeHouse) {
      // Dragging any starter-tagged piece previews the WHOLE house cluster's
      // move (matches moveHouse, which relocates every starter piece
      // together), not just the one piece the pointer happens to be over.
      const dCol = drag.candidateCol - drag.entry.col, dRow = drag.candidateRow - drag.entry.row;
      let minC = Infinity, minR = Infinity, maxC = -Infinity, maxR = -Infinity;
      _layoutPieces().filter(p => p.pieceKey === 'starter').forEach(p => {
        minC = Math.min(minC, p.col); minR = Math.min(minR, p.row);
        maxC = Math.max(maxC, p.col + p.w); maxR = Math.max(maxR, p.row + p.h);
      });
      gCol = minC + dCol; gRow = minR + dRow; gw = maxC - minC; gh = maxR - minR;
    }
    if (_layoutAdapter && !drag.plan) {
      const preview = _layoutAdapter.resolveMove(drag.entry, gCol, gRow); // Barn wall snapping previews the same placement used on release.
      if (preview) { gCol = preview.col; gRow = preview.row; gw = preview.w; gh = preview.h; }
    }
    const { ghostMesh } = ctx3d;
    ghostMesh.geometry.dispose();
    ghostMesh.geometry = new THREE.BoxGeometry(gw, 0.2, gh);
    ghostMesh.position.set(gCol + gw / 2, 1.7, gRow + gh / 2);
    ghostMesh.visible = true;
    // Tint green/red for whether THIS exact drop would actually succeed —
    // reuses movePiece's own validity check (not a separate, looser
    // approximation) so the ghost's color can never disagree with what
    // releasing the pointer here actually does. Whole-house drags skip the
    // tint (stay gold) since there's no cheap non-mutating moveHouse check.
    if (!drag.isWholeHouse) {
      const valid = drag.plan ? drag.plan.valid : _layoutAdapter ? _layoutAdapter.canMove(drag.entry, drag.candidateCol, drag.candidateRow) : deps.canMovePieceTo(drag.entry.id, drag.candidateCol, drag.candidateRow);
      ghostMesh.material.color.set(valid == null ? 0xf9e28a : valid ? 0x8ef98a : 0xf95a5a); // null: the adapter can only validate on release.
    } else {
      ghostMesh.material.color.set(0xf9e28a);
    }
  }
  function _previewArmedPlan(world) {
    const preview = world && (_layoutAdapter?.previewPlacement?.(world, _houseLayoutPlacementMode)
      || (!_layoutAdapter && _houseLayoutPlacementMode?.type === 'placeHouseDeed'
        ? window.HousePieces?.previewDeedPlacement?.(_houseLayoutPlacementMode.pieceKey, Math.floor(world.x), Math.floor(world.z)) : null)); // The same snap and validation as confirm.
    if (!preview) return;
    const ghost = _houseLayout3d?.ghostMesh;
    const signature = [preview.col, preview.row, preview.w, preview.h, preview.valid].join(',');
    if (ghost?.visible && ghost.userData?.planSignature === signature) return; // Avoid allocating geometry on every mousemove over one tile.
    _updateGhost({ entry: preview, candidateCol: preview.col, candidateRow: preview.row, plan: preview });
    if (_houseLayout3d?.ghostMesh?.userData) _houseLayout3d.ghostMesh.userData.planSignature = signature;
  }
  function _hideGhost() {
    if (_houseLayout3d) _houseLayout3d.ghostMesh.visible = false;
  }

  // Locked orthographic top-down camera: any (ndcX,ndcY) unprojects to the
  // same world (X,Z) regardless of depth (parallel projection), so this is
  // an exact screen->ground conversion with no raycasting against real
  // geometry needed at all.
  function _screenToWorldXZ(clientX, clientY) {
    const ctx3d = _ensureHouseLayout3d();
    const canvas = document.getElementById('houseLayout3dCanvas');
    if (!ctx3d || !canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    const world = new THREE.Vector3(ndcX, ndcY, 0).unproject(ctx3d.camera);
    return { x: world.x, z: world.z };
  }
  function _housePieceAt(worldX, worldZ) {
    const pieces = _layoutPieces();
    for (let i = pieces.length - 1; i >= 0; i--) {
      const p = pieces[i];
      if (worldX >= p.col && worldX < p.col + p.w && worldZ >= p.row && worldZ < p.row + p.h) return p;
    }
    return null;
  }

  function _setLayoutCursorActive(active) {
    const enabled = !!active; // Only the open layout editor may own directional controller input.
    _layoutCursor.active = enabled;
    _layoutCursor.carry = null;
    _layoutCursor.direction = '';
    _layoutCursor.nextMove = 0;
    _hideGhost();
    const button = document.getElementById('houseLayoutCursorToggle'); // The same action is available to touch/keyboard as well as the controller.
    if (button) {
      button.textContent = enabled ? 'Tile Cursor Active · B to exit' : 'Use Tile Cursor (A)';
      button.setAttribute('aria-pressed', String(enabled));
    }
    if (!enabled) { _layoutCursor.confirmDown = false; _layoutCursor.cancelDown = false; }
    _renderHouseLayoutHint();
  }

  function _startLayoutCursor() {
    if (_layoutCursor.active) { _setLayoutCursorActive(false); return; }
    const bounds = _houseLayoutViewBounds(); // Start over the selected piece, or the center of this particular layout's visible area.
    const piece = _layoutPieces().find(p => p.id === _houseLayoutSelectedId) || _layoutPieces()[0];
    const targetCol = piece ? piece.col + Math.floor(piece.w / 2) : Math.floor(bounds.col + bounds.w / 2);
    const targetRow = piece ? piece.row + Math.floor(piece.h / 2) : Math.floor(bounds.row + bounds.h / 2);
    const farm = ['farm', 'barn'].includes(_layoutAdapter?.kind) ? window.FarmExpansion?.bounds : null;
    _layoutCursor.col = Math.max(farm?.minCol ?? 0, Math.min((farm?.cols ?? deps.COLS) - 1, targetCol));
    _layoutCursor.row = Math.max(0, Math.min((farm?.rows ?? deps.ROWS) - 1, targetRow));
    _setLayoutCursorActive(true);
    _layoutCursor.confirmDown = true; // The opening A press must be released before A can pick up a room.
    _layoutCursor.cancelDown = false;
    _previewArmedPlan({ x: _layoutCursor.col + .5, z: _layoutCursor.row + .5 });
  }

  function _commitHouseLayoutMove(drag) {
    let result;
    if (_layoutAdapter) result = _layoutAdapter.move(drag.entry, drag.candidateCol, drag.candidateRow);
    else if (drag.isWholeHouse) {
      const dCol = drag.candidateCol - drag.entry.col, dRow = drag.candidateRow - drag.entry.row;
      const starter = _layoutPieces().find(p => p.id === 'house_starter'); // Same anchor translation used for pointer and controller movement.
      result = starter ? deps.moveHouse(starter.col + dCol, starter.row + dRow) : { ok: false, message: 'House not found.' };
    } else result = deps.movePiece(drag.entry.id, drag.candidateCol, drag.candidateRow);
    deps.showToast(result.message, result.ok);
    renderHouseLayoutModal();
    renderFarmBuildings();
  }

  function _applyHouseLayoutTile(world) {
    if (_layoutAdapter && _houseLayoutPlacementMode) {
      if (!deps.hasFarmPermission('alterFarm')) return;
      const result = _layoutAdapter.place(world, _houseLayoutPlacementMode); // Existing structure-placement rules handle tap and controller equally.
      deps.showToast(result.message, result.ok);
      if (result.ok) {
        _hideGhost();
        _houseLayoutPlacementMode = null;
        _houseLayoutSelectedId = result.addition?.id || _houseLayoutSelectedId;
      }
      renderHouseLayoutModal();
      renderFarmBuildings();
      if (result.ok) renderFarmhandsSection();
      return;
    }
    if (_houseLayoutPlacementMode?.type === 'placeHouseDeed') {
      if (!deps.hasFarmPermission('alterFarm')) return;
      const result = deps.placeHouseDeed(_houseLayoutPlacementMode.pieceKey, Math.floor(world.x), Math.floor(world.z));
      deps.showToast(result.message, result.ok);
      if (result.ok) { _hideGhost(); _houseLayoutPlacementMode = null; _houseLayoutSelectedId = result.addition?.id || _houseLayoutSelectedId; }
      renderHouseLayoutModal();
      renderFarmBuildings();
      return;
    }
    if (_houseLayoutFeatureMode) {
      if (!deps.hasFarmPermission('alterFarm')) return;
      const col = Math.floor(world.x), row = Math.floor(world.z);
      const result = _houseLayoutFeatureMode === 'remove'
        ? deps.removeHouseFeatureAt(col, row)
        : deps.placeHouseFeature(col, row, world.x, world.z, _houseLayoutFeatureMode);
      deps.showToast(result.message, result.ok);
      renderHouseLayoutModal();
      return;
    }
    const piece = _housePieceAt(world.x, world.z);
    _houseLayoutSelectedId = piece ? piece.id : null;
    renderHouseLayoutModal();
  }

  function _stepLayoutCursor(dx, dy) {
    const farm = ['farm', 'barn'].includes(_layoutAdapter?.kind) ? window.FarmExpansion?.bounds : null;
    const col = Math.max(farm?.minCol ?? 0, Math.min((farm?.cols ?? deps.COLS) - 1, _layoutCursor.col + dx)); // Snap to authored farm grid, never fractional world space.
    const row = Math.max(0, Math.min((farm?.rows ?? deps.ROWS) - 1, _layoutCursor.row + dy));
    if (col === _layoutCursor.col && row === _layoutCursor.row) return;
    _layoutCursor.col = col;
    _layoutCursor.row = row;
    if (_layoutCursor.carry) {
      const drag = _layoutCursor.carry; // Preserve grab offset so picking up near a corner does not jump the structure.
      drag.candidateCol = col - drag.grabDX;
      drag.candidateRow = row - drag.grabDZ;
      _updateGhost(drag);
    } else _previewArmedPlan({ x: col + .5, z: row + .5 });
  }

  function _confirmLayoutCursor() {
    const world = { x: _layoutCursor.col + 0.5, z: _layoutCursor.row + 0.5 }; // Reuses the exact tap tile for selection, features and deed placement.
    if (_layoutCursor.carry) {
      const drag = _layoutCursor.carry;
      _layoutCursor.carry = null;
      _hideGhost();
      _commitHouseLayoutMove(drag);
      return;
    }
    if (_houseLayoutPlacementMode || _houseLayoutFeatureMode) { _applyHouseLayoutTile(world); return; }
    const piece = _housePieceAt(world.x, world.z);
    if (piece && !(!_layoutAdapter && piece.homeId && piece.pieceKey === 'starter') && piece.id === _houseLayoutSelectedId && deps.hasFarmPermission('alterFarm') && (!_layoutAdapter || _layoutAdapter.canDrag(piece))) {
      _layoutCursor.carry = {
        entry: piece, moved: true,
        grabDX: _layoutCursor.col - piece.col, grabDZ: _layoutCursor.row - piece.row,
        candidateCol: piece.col, candidateRow: piece.row,
        isWholeHouse: !_layoutAdapter && piece.id === 'house_starter',
      }; // A on an already selected building picks it up; A again drops using the existing move authority.
      _updateGhost(_layoutCursor.carry);
      _renderHouseLayoutHint();
      return;
    }
    _applyHouseLayoutTile(world);
  }

  function _cancelLayoutCursor() {
    if (_layoutCursor.carry) {
      _layoutCursor.carry = null;
      _hideGhost();
    } else if (_houseLayoutPlacementMode || _houseLayoutFeatureMode) {
      _houseLayoutPlacementMode = null;
      _houseLayoutFeatureMode = null;
      _hideGhost();
      renderHouseLayoutModal();
    } else _setLayoutCursorActive(false); // B hands focus back to the normal menu navigator without closing the editor.
    _renderHouseLayoutHint();
  }

  function _handleLayoutControllerFrame(frame, actionDown) {
    if (!_layoutCursor.active || !frame.focused || !frame.pad || window.ControllerUI?.activePanel?.() !== document.getElementById('houseLayoutModal')) return false;
    const digitalX = Number(actionDown('uiRight')) - Number(actionDown('uiLeft')); // Live remapped D-pad bindings take precedence over left stick.
    const digitalY = Number(actionDown('uiDown')) - Number(actionDown('uiUp'));
    const dx = digitalX || (Math.abs(frame.move.x) >= 0.5 ? Math.sign(frame.move.x) : 0);
    const dy = digitalY || (Math.abs(frame.move.y) >= 0.5 ? Math.sign(frame.move.y) : 0);
    const direction = dx + ',' + dy; // Held directions repeat by one tile; changes take effect immediately.
    if (dx || dy) {
      if (direction !== _layoutCursor.direction || frame.now >= _layoutCursor.nextMove) {
        _stepLayoutCursor(dx, dy);
        _layoutCursor.nextMove = frame.now + (direction !== _layoutCursor.direction ? LAYOUT_CURSOR_INITIAL_REPEAT : LAYOUT_CURSOR_REPEAT);
      }
    }
    _layoutCursor.direction = (dx || dy) ? direction : '';
    const confirm = actionDown('uiConfirm');
    const cancel = actionDown('uiCancel');
    if (confirm && !_layoutCursor.confirmDown) _confirmLayoutCursor();
    if (cancel && !_layoutCursor.cancelDown) _cancelLayoutCursor();
    _layoutCursor.confirmDown = confirm;
    _layoutCursor.cancelDown = cancel;
    return true; // Suppresses ControllerUI's spatial navigation/Confirm/Back only while the cursor owns the viewport.
  }

  function _handleLayoutCursorKey(event) {
    if (!_layoutCursor.active || document.getElementById('houseLayoutModal')?.classList.contains('open') !== true) return false;
    if (event.key === 'Tab') { _setLayoutCursorActive(false); return false; } // Keyboard users can move back to ordinary sidebar navigation.
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) return true;
    const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }; // Keyboard parity for debugging without a physical gamepad.
    if (steps[event.key]) _stepLayoutCursor(...steps[event.key]);
    else if (event.key === 'Enter' || event.key === ' ') _confirmLayoutCursor();
    else if (event.key === 'Escape') _cancelLayoutCursor();
    else return false;
    return true;
  }

  function _bindHouseLayoutPointer() {
    const canvas = document.getElementById('houseLayout3dCanvas');
    if (!canvas || canvas.dataset.pointerBound) return;
    canvas.dataset.pointerBound = '1';
    let ptrId = null, startX = 0, startY = 0;
    _layoutCancelPointer = () => {
      const captured = ptrId; // Release before a reopen so a lost pointerup cannot leave the next editor stuck.
      ptrId = null;
      if (captured !== null) { try { canvas.releasePointerCapture(captured); } catch (_) {} }
    };

    canvas.addEventListener('pointerdown', (e) => {
      if (ptrId !== null) return;
      if (_layoutCursor.active) _setLayoutCursorActive(false); // Direct touch/mouse input retakes the viewport without leaving a virtual cursor overlay.
      ptrId = e.pointerId; startX = e.clientX; startY = e.clientY;
      try { canvas.setPointerCapture(e.pointerId); } catch (_e) { /* degrade gracefully */ }
      if (_houseLayoutPlacementMode || _houseLayoutFeatureMode || !deps.hasFarmPermission('alterFarm')) return;
      const world = _screenToWorldXZ(e.clientX, e.clientY);
      const piece = world && _housePieceAt(world.x, world.z);
      if (!piece || (!_layoutAdapter && piece.homeId && piece.pieceKey === 'starter') || (_layoutAdapter && !_layoutAdapter.canDrag(piece))) return;
      _houseLayoutSelectedId = piece.id;
      _houseLayoutDrag = {
        entry: piece, moved: false,
        grabDX: world.x - piece.col, grabDZ: world.z - piece.row,
        candidateCol: piece.col, candidateRow: piece.row,
        // Only the main starter room (the house's fixed anchor) drags the
        // whole cluster — every other piece, including the starter annex,
        // moves independently (still validated to end up touching the rest
        // of the house, same as any bought piece).
        isWholeHouse: !_layoutAdapter && piece.id === 'house_starter',
      };
    });

    canvas.addEventListener('pointermove', (e) => {
      if (_houseLayoutPlacementMode && !_layoutCursor.active) _previewArmedPlan(_screenToWorldXZ(e.clientX, e.clientY));
      if (e.pointerId !== ptrId || !_houseLayoutDrag) return;
      if (!_houseLayoutDrag.moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return;
      _houseLayoutDrag.moved = true;
      const world = _screenToWorldXZ(e.clientX, e.clientY);
      if (!world) return;
      _houseLayoutDrag.candidateCol = Math.round(world.x - _houseLayoutDrag.grabDX);
      _houseLayoutDrag.candidateRow = Math.round(world.z - _houseLayoutDrag.grabDZ);
      _updateGhost(_houseLayoutDrag);
    });

    canvas.addEventListener('pointerup', (e) => {
      if (e.pointerId !== ptrId) return;
      ptrId = null;
      const drag = _houseLayoutDrag; _houseLayoutDrag = null;
      _hideGhost();
      if (drag && drag.moved) { _commitHouseLayoutMove(drag); return; }
      const world = _screenToWorldXZ(e.clientX, e.clientY);
      if (world) _applyHouseLayoutTile(world); // Mouse/touch and cursor share placement validation and selections.
    });

    canvas.addEventListener('pointercancel', (e) => {
      if (e.pointerId !== ptrId) return;
      ptrId = null; _houseLayoutDrag = null; _hideGhost();
    });
    canvas.addEventListener('lostpointercapture', () => {
      ptrId = null; _houseLayoutDrag = null; _hideGhost();
    });
  }

  function _renderHouseLayoutHint() {
    const hint = document.getElementById('houseLayoutHint');
    if (!hint) return;
    if (_layoutAdapter) {
      hint.textContent = !deps.hasFarmPermission('alterFarm') ? (_layoutAdapter.noPermissionHint || "Only the farm's owner (or a granted farmhand) can edit the barn.") : _layoutAdapter.getHint(_houseLayoutPlacementMode);
      if (_layoutCursor.active) hint.textContent += _layoutCursor.carry ? ' · Move with stick/D-pad · A drop · B cancel move' : ' · Stick/D-pad: tile · A select/pick up/place · B back';
      return;
    }
    const HOUSE_PIECE_CATALOG = deps.getHousePieceCatalog();
    const featureHints = {
      entrance: 'Tap an outer wall tile to place an entrance. Tap an existing one to swap it there instead.',
      chimney: 'Tap an outer wall tile to place a chimney — it derives a hearth on the wall behind it.',
      remove: 'Tap an entrance or chimney to remove it and store it for later.',
    };
    hint.textContent = !deps.hasFarmPermission('alterFarm') ? "Only the farm's owner (or a granted farmhand) can edit the house."
      : _houseLayoutPlacementMode ? `Tap where the ${HOUSE_PIECE_CATALOG[_houseLayoutPlacementMode.pieceKey]?.label || 'piece'} should go.`
      : _houseLayoutFeatureMode ? featureHints[_houseLayoutFeatureMode]
      : _ownHouseLayoutPieces().some(piece => piece.homeId) ? 'Drag an added room to move it. Select a room for building, rotation, or removal.'
      : 'Drag a room to move it. Tap a room to select it and see its options.';
    if (_layoutCursor.active) hint.textContent += _layoutCursor.carry ? ' · Move with stick/D-pad · A drop · B cancel move' : ' · Stick/D-pad: tile · A select/pick up/place · B back';
  }

  function _renderHouseLayoutPieceList() {
    const list = document.getElementById('houseLayoutPieceList');
    if (!list) return;
    list.innerHTML = '';
    _layoutPieces().forEach(p => {
      const row = document.createElement('div');
      row.className = 'house-layout-piece-row' + (p.id === _houseLayoutSelectedId ? ' selected' : '');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.setAttribute('data-key', p.id);
      const nameText = (_layoutAdapter ? _layoutAdapter.label(p) : deps.housePieceLabel(p)) + (p.stage === 'foundation' ? ' (foundation)' : '');
      row.innerHTML = `<span class="name">${_layoutAdapter ? (_layoutAdapter.icon?.(p) || '🪺') : '🏠'} ${deps.esc(nameText)}</span><span class="size">${p.w}×${p.h}</span>`;
      row.addEventListener('click', () => { _houseLayoutSelectedId = p.id; renderHouseLayoutModal(); });
      list.appendChild(row);
    });
  }

  function _renderHouseLayoutSelectedActions() {
    const wrap = document.getElementById('houseLayoutSelectedActions');
    if (!wrap) return;
    wrap.innerHTML = '';
    const entry = _layoutPieces().find(p => p.id === _houseLayoutSelectedId);
    if (!entry || !deps.hasFarmPermission('alterFarm')) return;
    const mk = (text, onClick) => {
      const btn = document.createElement('button');
      btn.className = 'settings-small-btn';
      btn.textContent = text;
      btn.addEventListener('click', onClick);
      wrap.appendChild(btn);
    };
    const afterAction = (result) => {
      deps.showToast(result.message, result.ok);
      renderHouseLayoutModal();
      renderFarmBuildings();
    };
    if (entry.homeId) {
      if (entry.stage === 'built') mk('Rotate Roof', () => afterAction(deps.rotateHouseRoof(entry.id)));
      if (entry.pieceKey === 'starter') return; // The starter retains the fixed exterior entrance.
      if (entry.stage === 'foundation') mk('Build', () => afterAction(deps.buildHousePiece(entry.id)));
      mk('Rotate 90°', () => afterAction(deps.rotateHousePiece(entry.id)));
      if (entry.stage === 'foundation') {
        mk('Cancel Foundation', () => afterAction(deps.demolishHousePiece(entry.id)));
      } else {
        // A second explicit action works with touch and controller without opening a native browser dialog.
        mk('Demolish Empty Room', () => {
          wrap.innerHTML = '';
          const note = document.createElement('div');
          note.textContent = 'Demolish this room? The used deed will not be refunded.';
          wrap.appendChild(note);
          mk('Confirm Demolition', () => afterAction(deps.demolishHousePiece(entry.id)));
          mk('Cancel', () => renderHouseLayoutModal());
        });
      }
      return;
    }
    if (entry.stage === 'foundation') {
      mk('Build', () => afterAction(deps.buildHousePiece(entry.id)));
      return;
    }
    // Roof rotation is separate from footprint rotation (Rotate 90° below):
    // it never touches col/row/w/h, so it can't fail a clear-ground/
    // touching check and works on every built piece — including the main
    // starter room, which footprint rotation (and moving on its own)
    // explicitly refuses. A piece's rotated roof is pinned from then on and
    // won't be pulled back by some OTHER piece moving nearby (see
    // house-pieces.js's _roofAxisDecision) — the main room is pinned to its
    // natural axis from the moment the farm is created, for the same reason.
    mk('Rotate Roof', () => afterAction(deps.rotateHouseRoof(entry.id)));
    if (entry.id === 'house_starter') {
      // The main starter room anchors the whole house — it (and every other
      // piece touching it) can only move together, via a drag starting from
      // any of them. Explain that instead of a dead Move/Rotate-footprint
      // button, so selecting it doesn't look broken/do-nothing.
      const note = document.createElement('div');
      note.style.cssText = 'font-size:11px;color:var(--muted);line-height:1.4;margin-top:4px;';
      note.textContent = 'This room anchors the house — drag it (or any attached room) to move the whole house together.';
      wrap.appendChild(note);
    } else {
      // The remaining rooms can be moved/rotated while staying connected to the house.
      mk('Rotate 90°', () => afterAction(deps.rotateHousePiece(entry.id)));
    }
  }

  function _renderHouseLayoutDeeds() {
    const wrap = document.getElementById('houseLayoutDeeds');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!deps.hasFarmPermission('alterFarm') || !_ownHouseLayoutPieces().length) return;
    const HOUSE_PIECE_CATALOG = deps.getHousePieceCatalog();
    const owned = Object.entries(HOUSE_PIECE_CATALOG).filter(([, def]) => def.deedItem && (deps.inventory[def.deedItem] || 0) > 0);
    if (!owned.length) return;
    const title = document.createElement('div');
    title.className = 'house-layout-section-title';
    title.textContent = 'Deeds';
    wrap.appendChild(title);
    owned.forEach(([pieceKey, def]) => {
      const count = deps.inventory[def.deedItem] || 0;
      const armed = _houseLayoutPlacementMode?.type === 'placeHouseDeed' && _houseLayoutPlacementMode.pieceKey === pieceKey;
      const row = document.createElement('div');
      row.className = 'farm-row';
      row.innerHTML = `<span class="farm-row-name">📜 ${deps.esc(def.label)}</span><span class="farm-note">${count} owned</span>`;
      const btn = document.createElement('button');
      btn.className = 'settings-small-btn';
      btn.textContent = armed ? 'Cancel' : 'Place';
      btn.addEventListener('click', () => {
        _houseLayoutPlacementMode = armed ? null : { type: 'placeHouseDeed', pieceKey };
        renderHouseLayoutModal();
      });
      row.appendChild(btn);
      wrap.appendChild(row);
    });
  }

  // Entrance/chimney placement toggles + the recovered-fixture inventory —
  // separate from per-piece Rooms/Deeds since a feature belongs to the
  // house as a whole (tap any exposed exterior tile, not a specific
  // selected room) rather than to whichever piece happens to be selected.
  function _renderHouseLayoutArchitecture() {
    const wrap = document.getElementById('houseLayoutArchitecture');
    if (!wrap) return;
    wrap.innerHTML = '';
    const rooms = _ownHouseLayoutPieces(); // The editor only exposes fixtures belonging to this residence.
    if (!deps.hasFarmPermission('alterFarm') || !rooms.length) return;
    const cabin = !!rooms[0].homeId;
    const title = document.createElement('div');
    title.className = 'house-layout-section-title';
    title.textContent = 'Architecture';
    wrap.appendChild(title);
    const toggles = document.createElement('div');
    toggles.className = 'house-layout-actions';
    (cabin ? [['chimney', '🧱 Chimney'], ['remove', '🗑 Remove']] : [['entrance', '🚪 Entrance'], ['chimney', '🧱 Chimney'], ['remove', '🗑 Remove']]).forEach(([mode, label]) => {
      const btn = document.createElement('button');
      btn.className = 'settings-small-btn';
      const armed = _houseLayoutFeatureMode === mode;
      btn.textContent = armed ? 'Cancel' : label;
      btn.addEventListener('click', () => {
        _houseLayoutFeatureMode = armed ? null : mode;
        renderHouseLayoutModal();
      });
      toggles.appendChild(btn);
    });
    wrap.appendChild(toggles);
    const fixtures = deps.getHouseFixtureInventory(rooms[0].homeId || null);
    if (fixtures.length) {
      const entranceCount = fixtures.filter(f => f.type === 'entrance').length;
      const chimneyCount = fixtures.filter(f => f.type === 'chimney').length;
      const note = document.createElement('div');
      note.className = 'farm-note';
      note.style.cssText = 'padding:4px 2px;';
      const parts = [];
      if (entranceCount) parts.push(`${entranceCount} entrance${entranceCount === 1 ? '' : 's'}`);
      if (chimneyCount) parts.push(`${chimneyCount} chimney${chimneyCount === 1 ? '' : 's'}`);
      note.textContent = `📦 In storage: ${parts.join(', ')} — placed first the next time you place that type.`;
      wrap.appendChild(note);
    }
  }

  function renderHouseLayoutModal() {
    _layoutAdapter?.refresh?.(); // Barn pieces/view bounds are refreshed on edits, not allocated every render frame.
    _bindHouseLayoutPointer();
    const cursorToggle = document.getElementById('houseLayoutCursorToggle'); // One persistent controller entry action, not recreated with the sidebar.
    if (cursorToggle && !cursorToggle.dataset.bound) {
      cursorToggle.dataset.bound = '1';
      cursorToggle.addEventListener('click', _startLayoutCursor);
    }
    _renderHouseLayoutHint();
    _renderHouseLayoutPieceList();
    if (_layoutAdapter) {
      _layoutAdapter.renderSidebar({
        selectedId: _houseLayoutSelectedId, mode: _houseLayoutPlacementMode,
        actions: document.getElementById('houseLayoutSelectedActions'),
        architecture: document.getElementById('houseLayoutArchitecture'),
        deeds: document.getElementById('houseLayoutDeeds'),
        arm: mode => { _houseLayoutPlacementMode = mode; _hideGhost(); renderHouseLayoutModal(); },
        select: id => { _houseLayoutSelectedId = id; },
        refresh: renderHouseLayoutModal,
      });
    } else {
      _renderHouseLayoutSelectedActions();
      _renderHouseLayoutArchitecture();
      _renderHouseLayoutDeeds();
    }
  }

  function stableBreedingCandidates(stable) {
    return stable.filter(entry => entry?.stowed !== true && entry?.lifeStage !== 'baby' && !window.AnimalGrowth?.isBaby?.(entry)); // Stowed animals and babies cannot be selected for breeding from the Farm tab.
  }

  // Builds one pickable livestock/stable row. `ref` identifies it for
  // breeding-pair selection. `onRename`/`onSell` are omitted (null) for
  // stable entries — untradeable, and renamed from the Stable tab instead;
  // this is a breeding-only view of the stable.
  function _buildStablePickRow(entry, ref, pairs, canManage, onRename, onSell) {
    const hasGenotype = !!(entry.genotype?.fur || entry.genotype?.base);
    const value = hasGenotype ? window.CreatureGenetics.sellValueFor(entry.genotype, entry.kind) : null;
    const babyPrice = entry.lifeStage === 'baby' ? window.LivestockNurseryGrid?.babyValueFor?.(entry)?.amount : null; // Farm roster quotes the same baby price as the Nursery.
    const pending = pairs.some(p => window.FarmAnimals.refsEqual(p.parentA, ref) || window.FarmAnimals.refsEqual(p.parentB, ref));
    const pickKey = `${ref.source}:${ref.id}`;
    const row = document.createElement('div');
    row.className = 'farm-row livestock-trait-row';
    row.dataset.farmSpecies = String(entry.kind || ''); // Shared by the Farm's species filter and both roster sort groups.
    row.dataset.farmSource = ref.source; // Distinguishes world livestock from personal-Stable breeding candidates.
    row.innerHTML =
      `<span class="farm-animal-thumb"><span class="farm-row-icon">${STABLE_KIND_ICONS[entry.kind] || '🦆'}</span></span>` +
      (canManage ? `<input type="checkbox" class="farm-pick" ${farmPairPicks.has(pickKey) ? 'checked' : ''} ${pending ? 'disabled' : ''}>` : '') +
      (onRename
        ? `<input class="farm-row-name" value="${deps.esc(entry.name || window.CreatureGenetics.defaultLivestockName(entry.kind))}" ${canManage ? '' : 'disabled'} maxlength="30">`
        : `<span class="farm-row-name" style="padding:2px 4px">${deps.esc(entry.name || window.CreatureGenetics.defaultLivestockName(entry.kind))}</span>`) +
      `<span class="farm-row-value${value ? ' tier-' + deps.esc(value.tier) : ''}">${value ? `${babyPrice ?? value.amount}g · ${deps.esc(value.tier)}` : 'Companion'}${pending ? ' · breeding…' : ''}</span>` +
      (onSell ? `<button class="settings-small-btn farm-sell-btn">Sell</button>` : '') +
      _livestockTraitsHtml(entry.genotype, entry.kind);
    window.InventoryStacks?.applyHeadIcon?.(row.querySelector('.farm-row-icon'), entry.kind, entry.genotype); // Reuses Nursery's cached genotype portrait.
    if (canManage) {
      if (onRename) row.querySelector('.farm-row-name').addEventListener('change', e => onRename(e.target.value));
      row.querySelector('.farm-pick').addEventListener('change', e => {
        if (e.target.checked) {
          const livestock = deps._loadWorldLivestock();
          for (const [key, other] of farmPairPicks) { // Picking another species starts the selection over.
            if (!window.FarmAnimals.sameSpecies(window.FarmAnimals.resolveBreedingParent(other, livestock)?.kind, entry.kind)) farmPairPicks.delete(key);
          }
          farmPairPicks.set(pickKey, ref);
          if (farmPairPicks.size > 2) farmPairPicks.delete(farmPairPicks.keys().next().value);
        } else farmPairPicks.delete(pickKey);
        renderFarmLivestock();
      });
    }
    if (onSell) row.querySelector('.farm-sell-btn').addEventListener('click', onSell);
    return row;
  }

  // ── Farm tab: processing-station status tiles ──────────────────
  // Color-coded by the same job state makeProcessingFurniture already
  // tracks — no separate status system, this just reads getJob()/
  // AGING_METHODS the same way its own getButtons() does, plus whether a
  // squeezing vat has livestock assigned (see assignLivestockToVat).
  const FARM_PROCESSOR_STATUS_COLORS = {
    idle: '#8f8878', working: '#c9a227', ready: '#5fbf6b', livestock: '#4a90d9',
  };
  // Shared by the Processors tile grid and the Layout glance canvas marker
  // — one status computation, read from the same job state
  // makeProcessingFurniture's own getButtons() already uses.
  function farmProcessorStatus(obj, livestock) {
    const def = deps.PROCESSING_FURNITURE_DEFS[obj.furnitureKey];
    if (!def) return { status: 'idle', label: 'Idle' };
    const isAging = deps.AGING_METHODS.has(def.method);
    const job = obj.getJob ? obj.getJob() : null;
    const list = livestock || (def.method === 'squeezing' ? deps._loadWorldLivestock() : null);
    const reserved = def.method === 'squeezing' ? window.DewVats.reservedInactiveVatWorker?.(obj.id) : null; // Display-only; never expose livestock controls for a saved child.
    const worker = def.method === 'squeezing' && list ? (window.DewVats.assignedWorkerForVat(obj.id, list)
      || (reserved ? { id: reserved.id, name: reserved.name || 'Another household', external: true } : null)) : null;
    if (job) {
      const currentHour = window.ItemProcessing?.gameHour?.(); // Used to report the same in-game deadline as the processor object.
      const baseHours = window.ItemProcessing?.baseProcessHours?.(def.method) || 1;
      const remainingHours = Number.isFinite(currentHour) && Number.isFinite(Number(job.readyAtGameHour)) && job.readyAtGameHour != null
        ? Math.max(0, Number(job.readyAtGameHour) - currentHour)
        : job.readyDay != null ? Math.max(0, (Number(job.readyDay) - deps.calendar.day) * 24)
        : Math.max(0, Number(job.legacyRemainingHours ?? job.durationHours) || baseHours);
      const label = isAging ? 'Aging' : def.name; // Keep vats, mills, racks and smokers distinguishable on the farm's mobile processor grid.
      return remainingHours > 0
        ? { status: 'working', label: `${label} — ${window.ItemProcessing?.formatProcessHours?.(remainingHours) || remainingHours.toFixed(1) + 'h'} left${worker ? ` · ${worker.name}` : ''}`, worker }
        : { status: 'ready', label: job.sharedDelivery || job.source === 'family' || job.source === 'family-chore' ? 'Ready for Farm Storage' : 'Ready to collect', worker };
    }
    if (worker) return { status: 'livestock', label: `Worked by ${worker.name}`, worker };
    return { status: 'idle', label: 'Idle' };
  }
  function renderFarmProcessors() {
    const grid = document.getElementById('farmProcessorsGrid');
    const note = document.getElementById('farmProcessorsNote');
    const summary = document.getElementById('farmProcessorsSummary');
    if (!grid) return;
    const processors = [...deps.processingFurnitureObjects];
    if (note) note.textContent = processors.length ? '' : 'No processing stations placed yet.';
    const livestock = deps._loadWorldLivestock();
    grid.innerHTML = '';
    const counts = { idle: 0, working: 0, ready: 0, livestock: 0 };
    processors.forEach(obj => {
      const def = deps.PROCESSING_FURNITURE_DEFS[obj.furnitureKey];
      if (!def) return;
      const { status, label, worker } = farmProcessorStatus(obj, livestock);
      counts[status] = (counts[status] || 0) + 1;
      const tile = document.createElement('div');
      tile.className = 'farm-processor-tile';
      tile.style.borderLeftColor = FARM_PROCESSOR_STATUS_COLORS[status];
      tile.innerHTML = `
        <div class="fp-top"><span class="fp-icon">${def.icon}</span><span class="fp-name">${def.name}</span></div>
        <div class="fp-status" style="color:${FARM_PROCESSOR_STATUS_COLORS[status]}">${deps.esc(label)}</div>
        <div class="fp-loc">at (${obj.col}, ${obj.row})</div>
      `;
      if (status === 'ready' && deps.hasFarmPermission('alterFarm')) {
        const btn = document.createElement('button');
        btn.className = 'settings-small-btn';
        btn.textContent = obj.storesToFarm?.() ? 'Store in Farm Storage' : 'Collect';
        btn.addEventListener('click', () => {
          const result = obj.onAction('obj_process_' + obj.furnitureKey);
          deps.showToast(result.message, result.ok);
          renderFarmProcessors(); renderFarmGridGlance(); renderFarmStoragePane();
        });
        tile.appendChild(btn);
      }
      if (worker && !worker.external && deps.hasFarmPermission('livestock')) { // Family work is cancelled through the child's existing command wheel, not a livestock API.
        const btn = document.createElement('button');
        btn.className = 'settings-small-btn';
        btn.textContent = 'Unassign';
        btn.addEventListener('click', () => {
          const result = window.DewVats.unassignFromVat(worker.id);
          deps.showToast(result.message, result.ok);
          renderFarmProcessors(); renderFarmLivestock();
        });
        tile.appendChild(btn);
      }
      grid.appendChild(tile);
    });
    if (summary) {
      summary.textContent = processors.length
        ? `${counts.working} working · ${counts.ready} ready to collect · ${counts.livestock} worker-assigned · ${counts.idle} idle`
        : '';
    }
  }

  // ── Farm tab: dropped dew piles ─────────────────────────────────
  // A dew pile is tile data, not a worldObjects entry (see dew-vats.js),
  // so it never shows up anywhere else in the menu — this is the only
  // place a player can see where their uumkao'ii dropped one without
  // having to walk the whole farm looking for a small sprite.
  function renderFarmDew() {
    const note = document.getElementById('farmDewNote');
    const list = document.getElementById('farmDewList');
    if (!list || !window.DewVats) return;
    const piles = window.DewVats.listPiles();
    if (note) note.textContent = piles.length ? `${piles.length} dew pile${piles.length === 1 ? '' : 's'} waiting to be dug up:` : 'No dew piles on the ground right now.';
    list.innerHTML = '';
    piles.forEach(p => {
      const def = deps.ITEM_DEFS[deps.dewItemKey(p.colorKey)];
      const row = document.createElement('div');
      row.className = 'farm-row';
      row.innerHTML =
        `<span class="farm-row-icon">${def?.icon || '💧'}</span>` +
        `<span class="farm-row-name" style="padding:2px 4px">${deps.esc(def?.label || (p.colorKey + ' dew'))}</span>` +
        `<span class="farm-note">at (${p.col}, ${p.row})</span>`;
      list.appendChild(row);
    });
  }

  // ── Farm tab: placed interactive furniture ──────────────────────
  // Decorative furniture placed directly on the farm (sittable pieces
  // register a worldObject; anything else — a statue, a crate stack —
  // only ever lived in interiorFurnitureObjects and otherwise never
  // appeared anywhere in the menu at all). Processing furniture already
  // gets its own dedicated section above, so it's left out here to avoid
  // listing every station twice.
  function renderFarmFurniture() {
    const note = document.getElementById('farmFurnitureNote');
    const list = document.getElementById('farmFurnitureList');
    if (!list) return;
    const pieces = deps.interiorFurnitureObjects.filter(o => o.area === 'farm');
    if (note) note.textContent = pieces.length ? '' : 'No furniture placed on the farm yet.';
    list.innerHTML = '';
    pieces.forEach(o => {
      const def = deps.DECORATIVE_FURNITURE_DEFS[o.key];
      if (!def) return;
      const row = document.createElement('div');
      row.className = 'farm-row';
      row.innerHTML =
        `<span class="farm-row-icon">${def.icon}</span>` +
        `<span class="farm-row-name" style="padding:2px 4px">${deps.esc(def.name)}</span>` +
        (def.sit ? `<span class="farm-note">Sittable</span>` : '') +
        `<span class="farm-note">at (${o.col}, ${o.row})</span>`;
      list.appendChild(row);
    });
  }

  // ── Farm tab: "Add Livestock" item picker ───────────────────────
  // Replaces the old "grab whichever LIVESTOCK_ITEM_KINDS key happens to
  // come first and the player owns at least 1 of" auto-pick with an
  // explicit list of every livestock crate/egg/baby actually in the bag,
  // so a player carrying more than one kind chooses which one hatches.
  function renderFarmAddLivestockPicker() {
    const list = document.getElementById('farmAddLivestockPicker');
    if (!list) return;
    const owned = Object.keys(deps.LIVESTOCK_ITEM_KINDS).filter(k => (deps.inventory[k] || 0) > 0);
    list.innerHTML = '';
    if (!owned.length) {
      list.appendChild(Object.assign(document.createElement('div'), { className: 'farm-note', textContent: 'No livestock crates, eggs, or babies in your bag.' }));
      return;
    }
    owned.flatMap(key => window.InventoryStacks.variants(key, deps.inventory[key])).forEach(stack => {
      const { key, count } = stack; // Each carried bloodline is independently selectable for the Nursery.
      const def = deps.ITEM_DEFS[key];
      const row = document.createElement('div');
      row.className = 'farm-row';
      row.innerHTML =
        `<span class="farm-row-icon">${def?.icon || '📦'}</span>` +
        `<span class="farm-row-name" style="padding:2px 4px">${deps.esc(def?.label || key)}</span>` +
        `<span class="farm-note">×${count}</span>` +
        `<button class="settings-small-btn">Add</button>`;
      window.InventoryStacks.applyHeadIcon(row.querySelector('.farm-row-icon'), deps.LIVESTOCK_ITEM_KINDS[key], stack.genotype, stack.variant);
      row.querySelector('button').dataset.farmGuideItem = key; // Tutorial identifies actual carried livestock item.
      row.querySelector('button').addEventListener('click', () => {
        const result = window.FarmAnimals.addFromItem(key, { inventoryVariant: stack.variant });
        deps.showToast(result.message, result.ok);
        if (result.ok) {
          renderFarmLivestock(); renderFarmGridGlance(); deps.buildInventoryGrid(); deps.refreshActionBar();
          renderFarmAddLivestockPicker();
        }
      });
      list.appendChild(row);
    });
  }

  let expandedLivestockId = null; // Keep the selected animal's management controls open across roster refreshes.
  // One labelled group of full-width choices in the Manage picker. Buttons rather
  // than a dropdown: every option stays visible and reachable with a d-pad.
  function _manageChoices(label, idPrefix, options, current, onPick) {
    const group = document.createElement('div');
    group.className = 'farm-manage-choices';
    group.appendChild(Object.assign(document.createElement('div'), { className: 'farm-note', textContent: label }));
    for (const option of options) {
      const button = document.createElement('button');
      const chosen = option.value === current;
      button.type = 'button';
      button.className = 'settings-small-btn';
      button.id = `${idPrefix}_${option.value || 'none'}`;
      button.textContent = (chosen ? '✓ ' : '') + option.text;
      button.disabled = !!option.disabled;
      button.setAttribute('aria-pressed', String(chosen));
      if (chosen) button.setAttribute('data-picker-current', '');
      button.addEventListener('click', () => { if (!chosen) onPick(option.value); });
      group.appendChild(button);
    }
    return group;
  }

  function renderFarmLivestock() {
    const list = document.getElementById('farmLivestockList');
    if (!list) return;
    const livestock = deps._loadWorldLivestock();
    const pairs = deps._loadWorldBreedingPairs();
    const canManage = deps.hasFarmPermission('livestock');
    const BARN_TIERS = deps.getBarnTiers();
    const farmBuildings = deps.getFarmBuildings();
    const stable = deps.getStable();
    const stableCandidates = stableBreedingCandidates(stable); // Only adult animals outside storage can be selected for Farm breeding.

    const owner = deps.isFarmOwner();
    const care = window.FarmAnimals?.livestockStatus?.(livestock.map(entry => entry.id)); // One batch read for the visible roster.
    list.innerHTML = '';
    let managePicker = null; // The animal whose Manage options are showing in the shared picker.
    if (!livestock.length) list.appendChild(Object.assign(document.createElement('div'), { className: 'farm-note', textContent: 'No livestock on the farm yet.' }));
    livestock.forEach(entry => {
      const queued = window.PendingAnimalSales?.pendingFor?.(entry); // Used by the roster's reversible shipping action.
      const row = _buildStablePickRow(
        entry, { source: 'world', id: entry.id }, pairs, queued ? false : canManage,
        queued ? null : name => renameLivestock(entry.id, name),
        queued ? null : () => sellLivestock(entry.id)
      );
      if (queued) {
        const status = document.createElement('span');
        status.className = 'farm-note';
        status.textContent = '📦 Queued for shipping pickup · ' + queued.price + 'g (no payment yet)';
        row.appendChild(status);
        if (canManage) {
          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'settings-small-btn';
          cancelBtn.textContent = 'Cancel Sale';
          cancelBtn.addEventListener('click', () => {
            const result = window.PendingAnimalSales.cancel(entry.id);
            deps.showToast(result.message, result.ok);
            if (result.ok) { renderFarmLivestock(); renderFarmGridGlance(); }
          });
          row.appendChild(cancelBtn);
        }
        list.appendChild(row);
        return; // While queued, barn, breeding, stable and farmhand transfers cannot change this animal.
      }

      // Ownership-transfer / marketplace row — owner gets move/stable-able/
      // offer-for-sale controls; a visiting farmhand gets Buy (if priced)
      // and Take to Stable (if the owner flagged this one stable-able).
      const extra = document.createElement('div');
      extra.className = 'farm-manage-options';
      const status = care?.get(entry.id);
      if (status) {
        const welfare = document.createElement('span'); welfare.className = 'farm-note';
        welfare.textContent = !status.housed ? 'Stasis' : (status.hasTrough ? status.feedDays + ' days of feed' : 'Needs trough')
          + (status.pettedToday ? ' · Petted' : ' · Needs attention') + (status.resourceReady ? ' · Collect' : '');
        row.appendChild(welfare);
      }
      const lineage = entry.offspringProvenance;
      if (lineage?.parents?.length) {
        const pedigree = document.createElement('div'); pedigree.className = 'farm-note'; // Birth-time snapshots, not guesses based on present-day appearance.
        const parents = lineage.parents.map(parent => livestock.find(animal => animal.id === parent.id)?.name || stable.find(animal => animal.id === parent.id)?.name || 'Recorded ' + parent.source + ' parent');
        pedigree.textContent = 'Born day ' + (lineage.birthDay ?? '?') + ' · ' + parents.join(' × ');
        extra.appendChild(pedigree);
      }
      if (canManage) {
        const houseOnly = window.SCRATCHBONES_CONFIG?.game?.livestock?.housing?.[entry.kind]; // Honeyfuzzle swarms live in their own house, never a barn.
        if (houseOnly) {
          const houseNote = document.createElement('span');
          houseNote.className = 'farm-note';
          houseNote.textContent = '🍯 Lives in its Honeyfuzzle House — manage it from the house on the farm map.';
          extra.appendChild(houseNote);
        } else {
          const barns = farmBuildings.filter(b => b.kind === 'barn' && b.stage === 'built' && (BARN_TIERS[b.tier]?.slots > 0 || entry.barnId === b.id)).map( // The baby Nursery has no adult slots.
            b => {
            const tier = BARN_TIERS[b.tier];
            const occupants = livestock.filter(l => l.barnId === b.id).length;
            return { value: b.id, text: `${tier.label} (${occupants}/${tier.slots})`, disabled: occupants >= tier.slots && entry.barnId !== b.id };
          });
          extra.appendChild(_manageChoices('Housing', 'farmBarn_' + entry.id, [{ value: '', text: '🌿 Outdoors (no barn)' }, ...barns], entry.barnId || '', barnId => {
            const result = barnId ? window.FarmAnimals.assignToBarn(entry.id, barnId) : window.FarmAnimals.unassignFromBarn(entry.id);
            deps.showToast(result.message, result.ok);
            renderFarmLivestock(); renderFarmGridGlance();
          }));
          extra.appendChild(Object.assign(document.createElement('div'), { className: 'farm-note', textContent: 'Adults without a barn keep roaming outside and lose happiness each night.' }));
        }
        if (entry.resourceReady) {
          const readyBadge = document.createElement('span');
          readyBadge.className = 'farm-note';
          readyBadge.textContent = '✅ Ready to collect — visit it on the farm';
          extra.appendChild(readyBadge);
        }
        // Squeezing-vat assignment — only meaningful for a housed Small
        // Uumkao'ii with a squeezable resource (see DewVats.vatCanAccept),
        // and only once it's actually housed (same gate as the cooldowns).
        if (entry.barnId && window.DewVats.vatCanAccept(entry.kind, entry.genotype)) {
          const vats = [...deps.processingFurnitureObjects].filter(o => deps.PROCESSING_FURNITURE_DEFS[o.furnitureKey]?.method === 'squeezing');
          const stations = vats.map(v => {
            const takenBy = window.DewVats.assignedWorkerForVat(v.id, livestock); // Children occupy the same exclusive worker slot as livestock.
            const reserved = window.DewVats.reservedInactiveVatWorker?.(v.id); // Detached children still occupy their assigned vat.
            const occupied = !!(reserved || takenBy && (takenBy.external || takenBy.id !== entry.id)); // External workers never share the animal's assignment slot.
            return { value: v.id, text: v.label + (occupied ? ` (worked by ${reserved?.name || takenBy?.name || "another household"})` : ''), disabled: occupied };
          });
          extra.appendChild(_manageChoices('Squeezing vat', 'farmVat_' + entry.id, [{ value: '', text: '🚫 No vat (drops a pile)' }, ...stations], entry.assignedVatId || '', vatId => {
            const result = vatId ? window.DewVats.assignToVat(entry.id, vatId) : window.DewVats.unassignFromVat(entry.id);
            deps.showToast(result.message, result.ok);
            renderFarmLivestock(); renderFarmProcessors();
          }));
        }
      }
      if (owner) {
        const moveBtn = document.createElement('button');
        moveBtn.className = 'settings-small-btn';
        moveBtn.id = 'farmMove_' + entry.id;
        moveBtn.textContent = '→ My Stable';
        moveBtn.title = 'Move into your personal stable (untradeable, leaves this farm)';
        moveBtn.addEventListener('click', () => moveLivestockToStable(entry.id));
        extra.appendChild(moveBtn);

        const stableableBtn = document.createElement('button');
        stableableBtn.type = 'button';
        stableableBtn.className = 'settings-small-btn';
        stableableBtn.id = 'farmStableable_' + entry.id;
        stableableBtn.textContent = `Farmhands may take it: ${entry.stableable ? 'Yes' : 'No'}`;
        stableableBtn.setAttribute('aria-pressed', String(!!entry.stableable));
        stableableBtn.addEventListener('click', () => setLivestockStableable(entry.id, !entry.stableable));
        extra.appendChild(stableableBtn);

        if (entry.forSale) {
          const cancelBtn = document.createElement('button');
          cancelBtn.className = 'settings-small-btn';
          cancelBtn.textContent = `For Sale: ${entry.forSale.price}g (Cancel)`;
          cancelBtn.id = 'farmSaleCancel_' + entry.id;
          cancelBtn.addEventListener('click', () => setLivestockForSale(entry.id, null));
          extra.appendChild(cancelBtn);
        } else {
          const priceInput = document.createElement('input');
          priceInput.type = 'number'; priceInput.min = '1'; priceInput.placeholder = 'Price';
          priceInput.className = 'farm-price-input';
          priceInput.id = 'farmPrice_' + entry.id;
          priceInput.setAttribute('aria-label', 'Sale price');
          const offerBtn = document.createElement('button');
          offerBtn.className = 'settings-small-btn';
          offerBtn.textContent = 'Offer for Sale';
          offerBtn.id = 'farmOffer_' + entry.id;
          offerBtn.addEventListener('click', () => {
            const price = Number(priceInput.value);
            if (!Number.isSafeInteger(price) || price < 1) { deps.showToast('Enter a whole price of at least 1g.', false); return; }
            setLivestockForSale(entry.id, price);
          });
          extra.appendChild(priceInput);
          extra.appendChild(offerBtn);
        }
      } else {
        if (entry.forSale) {
          const buyBtn = document.createElement('button');
          buyBtn.className = 'settings-small-btn';
          buyBtn.textContent = `Buy for ${entry.forSale.price}g`;
          buyBtn.addEventListener('click', () => buyLivestock(entry.id));
          extra.appendChild(buyBtn);
        }
        if (entry.stableable) {
          const takeBtn = document.createElement('button');
          takeBtn.className = 'settings-small-btn';
          takeBtn.textContent = 'Take to My Stable';
          takeBtn.addEventListener('click', () => takeStableableLivestock(entry.id));
          extra.appendChild(takeBtn);
        }
      }
      if (extra.children.length) {
        const manage = document.createElement('button');
        manage.className = 'settings-small-btn'; manage.type = 'button';
        manage.textContent = 'Manage';
        manage.setAttribute('aria-haspopup', 'dialog');
        manage.onclick = () => { expandedLivestockId = entry.id; renderFarmLivestock(); };
        manage.id = 'farmManage_' + entry.id;
        row.appendChild(manage);
        if (expandedLivestockId === entry.id) managePicker = livestockManageSpec(entry, extra, row.querySelector('.farm-note')?.textContent);
      }
      list.appendChild(row);
    });

    // Your own stable, offered as breeding-pair candidates on this farm —
    // untradeable, so no rename/Sell controls here (see the Stable tab).
    if (canManage && stableCandidates.length) {
      const charId = window.FarmAnimals.currentCharacterId();
      const header = document.createElement('div');
      header.className = 'farm-note';
      header.style.marginTop = '4px';
      header.textContent = 'Your Stable adults outside storage (breeding only — untradeable):';
      list.appendChild(header);
      stableCandidates.forEach(entry => {
        list.appendChild(_buildStablePickRow(
          entry, { source: 'stable', id: entry.id, characterId: charId }, pairs, canManage, null, null
        ));
      });
    }

    const addBtn = document.getElementById('farmAddLivestockBtn');
    if (addBtn) addBtn.disabled = !canManage;
    const pairBtn = document.getElementById('farmPairBtn');
    if (pairBtn) {
      pairBtn.disabled = !canManage;
      pairBtn.textContent = farmPairPicks.size === 2 ? 'Set Breeding Pair' : 'Find a Breeding Pair';
    }
    const note = document.getElementById('farmBreedingPairsNote');
    if (note) note.textContent = pairs.length ? `${pairs.length} pair${pairs.length === 1 ? '' : 's'} currently breeding:` : '';
    renderFarmBreedingPairsList(pairs, livestock);
    if (managePicker) window.FocusPicker?.open(managePicker);
    else window.FocusPicker?.close('farm-manage'); // Sold, moved or queued: nothing left to manage.
    window.FarmBreedingPicker?.refresh();
  }

  // Manage options open in the shared picker with the animal pinned above them,
  // instead of unfolding inside the roster and pushing the animal off screen.
  function livestockManageSpec(entry, options, welfare) {
    const name = entry.name || window.CreatureGenetics.defaultLivestockName(entry.kind);
    const value = entry.genotype?.fur || entry.genotype?.base ? window.CreatureGenetics.sellValueFor(entry.genotype, entry.kind) : null;
    return {
      key: 'farm-manage',
      owner: document.getElementById('farmLivestockList'),
      title: name,
      subtitle: [value ? `${value.amount}g · ${value.tier}` : null, welfare].filter(Boolean).join(' · '),
      returnFocusId: 'farmManage_' + entry.id,
      onClose: () => { expandedLivestockId = null; },
      media: el => {
        const icon = Object.assign(document.createElement('span'), { className: 'farm-row-icon', textContent: STABLE_KIND_ICONS[entry.kind] || '🦆' });
        window.InventoryStacks?.applyHeadIcon?.(icon, entry.kind, entry.genotype);
        el.appendChild(icon);
      },
      context: el => { el.innerHTML = _livestockTraitsHtml(entry.genotype, entry.kind); },
      body: el => el.appendChild(options),
    };
  }

  // Candidate list for FarmBreedingPicker: the same animals the roster offers.
  function breedingPickerCandidates() {
    const pairs = deps._loadWorldBreedingPairs();
    const characterId = window.FarmAnimals.currentCharacterId();
    const paired = ref => pairs.some(p => window.FarmAnimals.refsEqual(p.parentA, ref) || window.FarmAnimals.refsEqual(p.parentB, ref));
    const make = (entry, ref) => ({
      key: `${ref.source}:${ref.id}`, ref, entry, stable: ref.source === 'stable', paired: paired(ref),
      name: entry.name || window.CreatureGenetics.defaultLivestockName(entry.kind),
      value: entry.genotype?.fur || entry.genotype?.base ? window.CreatureGenetics.sellValueFor(entry.genotype, entry.kind).amount : 0,
    });
    return [
      ...deps._loadWorldLivestock()
        .filter(entry => entry.lifeStage !== 'baby' && !window.PendingAnimalSales?.pendingFor?.(entry))
        .map(entry => make(entry, { source: 'world', id: entry.id })),
      ...stableBreedingCandidates(deps.getStable()).map(entry => make(entry, { source: 'stable', id: entry.id, characterId })),
    ];
  }

  // Per-pair breeding detail — which two animals, and a live progress bar
  // (see FarmAnimals.tickBreedingProgress, which fills pair.progress by
  // the hour rather than once a day, sped up by the parents' hearts) —
  // previously this was just an aggregate "N pairs breeding" count with
  // no way to tell which animals were paired or how much longer to wait.
  function _pairParentLabel(ref, livestock) {
    const entry = window.FarmAnimals.resolveBreedingParent(ref, livestock);
    if (!entry) return '❓ (removed)';
    const icon = STABLE_KIND_ICONS[entry.kind] || '🦆';
    return `${icon} ${deps.esc(entry.name || window.CreatureGenetics.defaultLivestockName(entry.kind))}`;
  }
  function fertilityPotionInBag() {
    for (const [key, count] of Object.entries(deps.inventory || {})) {
      if (!(count > 0)) continue;
      const payload = window.AlchemySystem?.POTION_ITEMS?.[key] || window.AlchemySystem?.parseBrewedItemKey?.(key); // Reuses the exact alchemy recipe identity of saved or found bottles.
      const recipe = payload?.recipeId && window.AlchemySystem?.RECIPE_DEFS?.[payload.recipeId]; // Only the authored one-day livestock effect can shorten breeding.
      if (recipe?.useMode === 'livestock' && recipe.application === 'reduceBreedingDays') return key;
    }
    return null;
  }

  function renderFarmBreedingPairsList(pairs, livestock) {
    const list = document.getElementById('farmBreedingPairsList');
    if (!list) return;
    list.innerHTML = '';
    const fertilityKey = deps.hasFarmPermission('livestock') ? fertilityPotionInBag() : null; // Farm tab administration works even when one or both parents are personal-Stable animals.
    pairs.forEach(pair => {
      const pct = Math.max(0, Math.min(100, Math.round((pair.progress || 0) * 100)));
      const row = document.createElement('div');
      row.className = 'farm-row';
      row.style.flexWrap = 'wrap';
      row.innerHTML =
        `<span class="farm-row-name" style="padding:2px 4px;flex:1 0 100%">${_pairParentLabel(pair.parentA, livestock)} × ${_pairParentLabel(pair.parentB, livestock)}</span>` +
        `<div style="flex:1 0 100%;display:flex;align-items:center;gap:6px;padding:0 4px 2px;">` +
          `<div style="flex:1;height:6px;border-radius:3px;background:rgba(255,255,255,.12);overflow:hidden;"><div style="width:${pct}%;height:100%;background:#e08a3c;"></div></div>` +
          `<span class="farm-note" style="white-space:nowrap">${Number(pair.progress) >= 1 ? 'Ready — resolves this hour' : pct >= 100 ? 'Almost ready' : pct + '%'}</span>` +
        `</div>`;
      if (fertilityKey && !(Number(pair.progress) >= 1)) { // Do not hide Fertility when 99.5%+ merely rounds to 100%.
        const button = document.createElement('button'); // Pair-specific Farm action avoids requiring a physically spawned parent, including for Stable pairings.
        button.type = 'button';
        button.className = 'settings-small-btn';
        button.textContent = '🥚 Use Potion of Fertility';
        button.addEventListener('click', () => {
          const result = window.FarmAnimals.administerFertilityPotion(pair.id, fertilityKey);
          deps.showToast(result.message, !!result.ok);
          if (result.ok) renderFarmLivestock(); // Refresh both the progress bar and the remaining potion selection.
        });
        row.appendChild(button);
      }
      list.appendChild(row);
    });
  }

  function renameLivestock(id, name) {
    window.FarmAnimals.renameLivestock(id, name);
  }

  function sellLivestock(id) {
    if (!deps.hasFarmPermission('livestock')) return;
    const entry = deps._loadWorldLivestock().find(animal => animal.id === id);
    if (!entry) return;
    if (entry.lifeStage === 'baby') {
      const result = window.LivestockNurseryGrid?.sellBaby?.(id) || { ok: false, message: 'The Nursery sale system is not ready.' };
      deps.showToast(result.message, result.ok);
      if (result.ok) { renderFarmLivestock(); renderFarmGridGlance(); }
      return;
    }
    const value = window.CreatureGenetics.sellValueFor(entry.genotype, entry.kind);
    const amount = window.TownMine?.applySaleBonus?.(value.amount) ?? value.amount; // Freeze the quoted sale price when queued.
    const result = window.PendingAnimalSales?.queue?.(id, amount) || { ok: false, message: 'Animal shipping is not ready.' };
    deps.showToast(result.message, result.ok);
    if (result.ok) { renderFarmLivestock(); renderFarmGridGlance(); }
  }

  function setBreedingPair(refA, refB) {
    const say = (message, ok) => { if (!window.CoopFarmAnimals?.serving) deps.showToast(message, ok); return { ok, message }; };
    if (!deps.hasFarmPermission('livestock') || !refA || !refB || window.FarmAnimals.refsEqual(refA, refB)) return { ok: false, message: 'Pick two different animals.' };
    const pairs = deps._loadWorldBreedingPairs();
    if (pairs.some(pair => [pair.parentA, pair.parentB].some(ref => window.FarmAnimals.refsEqual(ref, refA) || window.FarmAnimals.refsEqual(ref, refB)))) {
      return say('One of those animals is already in a breeding pair.', false);
    }
    const livestock = deps._loadWorldLivestock();
    const parentA = window.FarmAnimals.resolveBreedingParent(refA, livestock);
    const parentB = window.FarmAnimals.resolveBreedingParent(refB, livestock);
    if (!parentA || !parentB) return say('One of those animals is no longer available to breed.', false);
    if (!window.FarmAnimals.sameSpecies(parentA.kind, parentB.kind)) {
      return say('Only animals of the same species can breed.', false);
    }
    if (window.CoopFarmAnimals?.isGuest()) { const asked = window.CoopFarmAnimals.pair(refA, refB); return say(asked.message, asked.ok); }
    pairs.push({ id: 'pair_' + Math.random().toString(36).slice(2, 10), parentA: refA, parentB: refB, startedDay: deps.calendar.day, progress: 0 });
    deps._saveWorldBreedingPairs(pairs);
    window.FarmAnimals.invalidateBreedingFollowCache?.(); // Pair follow behavior starts on the next farm AI tick.
    return say('Breeding pair set — track their progress bar in the Farm tab (keep them fed for a faster, luckier litter).', true);
  }

  // ── Farm livestock <-> personal stable transfers ────────────────────
  // Three ways a farm animal leaves world.livestock and becomes a
  // personal, untradeable stable companion: the owner moves their own
  // animal directly, a visiting farmhand buys one the owner priced for
  // sale, or a visiting farmhand takes one the owner flagged stable-able
  // (free). All three converge on the same removal + stabling shape.
  function _removeWorldLivestockAndCleanup(id) {
    const livestock = deps._loadWorldLivestock();
    const idx = livestock.findIndex(l => l.id === id);
    if (idx < 0 || livestock[idx].pendingAnimalSale) return null; // A queued animal can only leave through WorldMetaStore's atomic paid collection.
    const [entry] = livestock.splice(idx, 1);
    deps._saveWorldLivestock(livestock);
    const ref = { source: 'world', id };
    deps._saveWorldBreedingPairs(deps._loadWorldBreedingPairs().filter(p => !window.FarmAnimals.refsEqual(p.parentA, ref) && !window.FarmAnimals.refsEqual(p.parentB, ref)));
    removeLiveAnimalEntity(id);
    return entry;
  }
  function removeLiveAnimalEntity(livestockId) {
    const animal = [...deps.animalObjects].find(a => a.livestockId === livestockId);
    if (animal) {
      deps.worldObjects.delete(animal.col + ',' + animal.row);
      animal.reset && animal.reset();
      deps.animalObjects.delete(animal);
    }
  }
  function onAnimalSalesCollected(ids) {
    // WorldMetaStore has ALREADY committed the roster, breeding cleanup and
    // seller gold together. Only dispose the live views and stale selection
    // handles here; never perform a second persistence write.
    for (const id of ids || []) {
      farmPairPicks.delete('world:' + id);
      removeLiveAnimalEntity(id);
    }
  }

  function refreshGoldHud() {
    const amount = deps.spGold?.querySelector('#spGoldAmount'); // Update the live amount without detaching the wallet icon or currency suffix.
    if (amount) amount.textContent = deps.inventory.gold;
  }
  function _stableEntryFromLivestock(entry) {
    return {
      id: 'stable_' + Math.random().toString(36).slice(2, 10), kind: entry.kind, name: entry.name,
      lifeStage: entry.lifeStage === 'baby' ? 'baby' : 'adult', // Farm-to-Stable transfers must preserve Nursery babies rather than silently aging them.
      genotype: entry.genotype, aiType: deps.companionAiTypeForKind(entry.kind), level: 0, stabledAt: Date.now(),
      ...(entry.offspringProvenance ? {offspringProvenance:JSON.parse(JSON.stringify(entry.offspringProvenance))} : {}), // Preserve birth-time parent genomes through farm-to-Stable gifts, sales and owner transfers.
      ...(entry.swarmColor ? { swarmColor: entry.swarmColor } : {}), // A honeyfuzzle swarm keeps its color as a companion.
    };
  }
  function _addToOwnStable(stabledEntry) {
    deps.getStable().push(stabledEntry);
    const isBaby = stabledEntry.lifeStage === 'baby'; // Transferred baby companions cannot be equipped until grown.
    if (!isBaby) deps._autoAssignStableRole(stabledEntry);
    deps.saveStable();
    if (isBaby) window.AnimalBabyArrival?.requestName?.(stabledEntry, {
      scope: 'stable',
      commit: name => {
        const entry = deps.getStable()?.find(animal => animal.id === stabledEntry.id); // Character-scoped live Stable record may have been reloaded.
        if (!entry) return false;
        entry.name = name;
        deps.saveStable();
        return true;
      },
      refresh: () => window.FarmPanel?.renderStablePanel?.(),
    });
  }

  function moveLivestockToStable(id) {
    if (!deps.isFarmOwner()) return;
    const entry = _removeWorldLivestockAndCleanup(id);
    if (!entry) return;
    _addToOwnStable(_stableEntryFromLivestock(entry));
    deps.showToast(`${entry.name} moved to your stable.`, true);
    renderFarmLivestock(); renderFarmGridGlance();
  }

  function setLivestockStableable(id, val) {
    if (!deps.isFarmOwner()) return;
    const livestock = deps._loadWorldLivestock();
    const entry = livestock.find(l => l.id === id);
    if (!entry) return;
    entry.stableable = !!val;
    deps._saveWorldLivestock(livestock);
    renderFarmLivestock();
  }

  function setLivestockForSale(id, price) {
    if (!deps.isFarmOwner()) return;
    if (price != null && (!Number.isSafeInteger(price) || price < 1)) { deps.showToast('Enter a whole price of at least 1g.', false); return; }
    const livestock = deps._loadWorldLivestock();
    const entry = livestock.find(l => l.id === id);
    if (!entry) return;
    entry.forSale = price ? { price } : null;
    if (deps._saveWorldLivestock(livestock) === false) { deps.showToast('Could not save the sale offer.', false); return; }
    deps.showToast(price ? `${entry.name} offered for sale at ${price}g.` : `${entry.name} no longer for sale.`, true);
    renderFarmLivestock();
  }

  // Credits gold straight into the owner's per-world save data, even
  // though they aren't the one currently playing — everything lives in
  // one shared local save file, so this is the closest local simulation
  // of a real sale completing (see saveMemberWorldData's shape).
  function creditOwnerGold(amount) {
    const worldId = deps._tothalWorldId();
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      const world = (meta?.worlds || []).find(w => w.id === worldId);
      if (!world) return;
      const ownerId = world.ownerCharacterId;
      if (!world.members) world.members = {};
      if (!world.members[ownerId]) world.members[ownerId] = deps.defaultWorldMemberState();
      const memberInv = world.members[ownerId].nonGearInventory || (world.members[ownerId].nonGearInventory = {});
      memberInv.gold = (memberInv.gold || 0) + amount;
      localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
    } catch {}
  }

  function notAsGuest() { // The gold would have to reach the host's own bag.
    if (!window.CoopFarmAnimals?.isGuest()) return false;
    deps.showToast('You cannot buy animals while you are visiting a co-op farm yet.', false);
    return true;
  }
  function buyLivestock(id) {
    const livestock = deps._loadWorldLivestock();
    const target = livestock.find(l => l.id === id);
    if (!target?.forSale || notAsGuest()) return;
    const price = target.forSale.price;
    if ((deps.inventory.gold || 0) < price) { deps.showToast(`Not enough gold (need ${price}g).`, false); return; }
    const entry = _removeWorldLivestockAndCleanup(id);
    if (!entry) return;
    deps.inventory.gold -= price;
    creditOwnerGold(price);
    _addToOwnStable(_stableEntryFromLivestock(entry));
    deps.saveMemberWorldData();
    deps.showToast(`Bought ${entry.name} for ${price}g!`, true);
    refreshGoldHud();
    renderFarmLivestock(); renderFarmGridGlance();
  }

  // Free transfer of an owner-flagged "stable-able" animal into a
  // farmhand's own stable — gated purely by that per-animal flag rather
  // than the general 'livestock' permission, since the owner already
  // opted this specific animal in.
  function takeStableableLivestock(id) {
    const livestock = deps._loadWorldLivestock();
    const target = livestock.find(l => l.id === id);
    if (!target?.stableable) return;
    if (window.CoopFarmAnimals?.isGuest()) { // The host lets go of it first; it arrives with their answer.
      const asked = window.CoopFarmAnimals.take(id, given => _addToOwnStable(_stableEntryFromLivestock(given)));
      deps.showToast(asked.message, asked.ok);
      return;
    }
    const entry = _removeWorldLivestockAndCleanup(id);
    if (!entry) return;
    _addToOwnStable(_stableEntryFromLivestock(entry));
    deps.showToast(`${entry.name} moved to your stable.`, true);
    renderFarmLivestock(); renderFarmGridGlance();
  }

  // Host: a co-op farmhand takes one the owner marked (js/coop-farm-animals.js). It leaves this farm here and goes into
  // the stable in their window; nothing touches the host's own stable.
  function releaseStableableLivestock(id) {
    const target = deps._loadWorldLivestock().find(l => l.id === id);
    if (!target) return { ok: false, message: 'That animal is no longer on the farm.' };
    if (!target.stableable) return { ok: false, message: 'The owner no longer lets farmhands take that animal.' };
    const entry = _removeWorldLivestockAndCleanup(id);
    if (!entry) return { ok: false, message: 'That animal is waiting to be sold.' };
    farmPairPicks.delete('world:' + id);
    deps.showToast(`A farmhand took ${entry.name} into their stable.`, true);
    window.CoopFarmAnimals?.refreshViews();
    return { ok: true, message: `${entry.name} moved to your stable.`, entry };
  }

  function renderFarmStoragePane() {
    const locked = document.getElementById('farmStorageLocked');
    const body = document.getElementById('farmStorageBody');
    const canAccess = deps.hasFarmPermission('storage');
    if (locked) locked.hidden = canAccess;
    if (body) body.hidden = !canAccess;
    const controls = document.getElementById('farmStorageControls');
    if (controls) controls.hidden = !canAccess;
    if (!canAccess) return;

    const search = document.getElementById('farmStorageSearch'); // Shared filter across both sides.
    const quantity = document.getElementById('farmStorageQuantity');
    if (search) search.oninput = renderFarmStoragePane;
    const matches = label => !search?.value || String(label).toLowerCase().includes(search.value.trim().toLowerCase());
    const selectedQuantity = count => Math.min(count, Math.max(1, Math.floor(Number(quantity?.value) || 1)));
    const previousFocus = document.activeElement?.dataset?.farmStorageAction; // Preserve a controller's selected row/action on a Pack refresh.
    const focusTargets = new Map();
    const bindFocus = (button, side, key, grade, action) => {
      const id = JSON.stringify([side, key, grade.stars, grade.variant, action]);
      button.dataset.farmStorageAction = id; focusTargets.set(id, button);
    };
    const store = ensureStarterWindowsInFarmStorage();
    const food = window.CookingSystem; // Shared owner of exact grades and generated definitions.
    food?.hydrateStorageDefinitions?.(store);
    const bagList = document.getElementById('farmStorageBagList');
    if (bagList) {
      const keys = Object.keys(deps.inventory).filter(k => k !== 'gold' && deps.ITEM_DEFS[k] && matches(deps.ITEM_DEFS[k].label) && (deps.inventory[k] || 0) > 0).sort((a,b) => deps.ITEM_DEFS[a].label.localeCompare(deps.ITEM_DEFS[b].label));
      bagList.innerHTML = keys.length ? '' : '<div class="farm-note">Bag is empty.</div>';
      keys.forEach(k => {
        const def = deps.ITEM_DEFS[k];
        const variants = window.LivestockItemGenotypePersistence?.groupsFor?.(k, deps.inventory[k]);
        const grades = variants?.length ? variants.map(group => ({ ...group, stars: null })) : food?.isFarmFoodStock?.(store, k) ? food.availableQualityEntries(k) : []; // Each graded stack gets its own explicit transfer control.
        for (const grade of grades.length ? grades : [{ stars: null, count: deps.inventory[k] }]) {
          const row = document.createElement('div');
          row.className = 'farm-storage-row';
          row.innerHTML = `<span class="farm-row-icon">${def.icon}</span><span class="farm-row-value">${deps.esc(def.label)}${grade.stars == null ? '' : ' · ' + grade.stars + '★'} ×${grade.count}${grade.variant ? (grade.genotype ? ' · inherited' : ' · generic') : ''}</span><button class="settings-small-btn">Store</button><button class="settings-small-btn">All</button>`;
          const buttons = row.querySelectorAll('button');
          bindFocus(buttons[0], 'bag', k, grade, 'move'); bindFocus(buttons[1], 'bag', k, grade, 'all');
          buttons[0].addEventListener('click', () => depositToFarmStorage(k, selectedQuantity(grade.count), grade.stars, grade.variant));
          buttons[1].addEventListener('click', () => depositToFarmStorage(k, grade.count, grade.stars, grade.variant));
          if (grade.genotype) window.InventoryStacks?.applyHeadIcon?.(row.querySelector('.farm-row-icon'), deps.LIVESTOCK_ITEM_KINDS?.[k]?.kind || deps.LIVESTOCK_ITEM_KINDS?.[k], grade.genotype);
          bagList.appendChild(row);
        }
      });
    }
    const boxList = document.getElementById('farmStorageBoxList');
    if (boxList) {
      const keys = Object.keys(store).filter(k => !k.startsWith('__') && (store[k] || 0) > 0 && matches(deps.ITEM_DEFS[k]?.label || k)).sort((a,b) => (deps.ITEM_DEFS[a]?.label || a).localeCompare(deps.ITEM_DEFS[b]?.label || b));
      boxList.innerHTML = keys.length ? '' : '<div class="farm-note">Storage is empty.</div>';
      keys.forEach(k => {
        const def = deps.ITEM_DEFS[k] || { icon: '📦', label: k };
        const graded = food?.isFarmFoodStock?.(store, k); // Potion provenance remains with AlchemySystem.
        const variants = window.LivestockItemGenotypePersistence?.storageGroups?.(store, k);
        const grades = variants?.length ? variants.map(group => ({ ...group, stars: null })) : graded ? food.storageQualityEntries(store, k) : [];
        const label = graded ? food.storedFoodLabel(store, k) : def.label; // A conflicting legacy identity retains its own visible name.
        for (const grade of grades.length ? grades : [{ stars: null, count: store[k] }]) {
          const row = document.createElement('div');
          row.className = 'farm-storage-row';
          row.innerHTML = `<span class="farm-row-icon">${def.icon}</span><span class="farm-row-value">${deps.esc(label)}${grade.stars == null ? '' : ' · ' + grade.stars + '★'} ×${grade.count}${grade.variant ? (grade.genotype ? ' · inherited' : ' · generic') : ''}</span><button class="settings-small-btn">Take</button><button class="settings-small-btn">All</button>`;
          const buttons = row.querySelectorAll('button');
          bindFocus(buttons[0], 'storage', k, grade, 'move'); bindFocus(buttons[1], 'storage', k, grade, 'all');
          buttons[0].addEventListener('click', () => withdrawFromFarmStorage(k, selectedQuantity(grade.count), grade.stars, grade.variant));
          buttons[1].addEventListener('click', () => withdrawFromFarmStorage(k, grade.count, grade.stars, grade.variant));
          if (grade.genotype) window.InventoryStacks?.applyHeadIcon?.(row.querySelector('.farm-row-icon'), deps.LIVESTOCK_ITEM_KINDS?.[k]?.kind || deps.LIVESTOCK_ITEM_KINDS?.[k], grade.genotype);
          if (window.FurniturePlacer?.canPlaceFromStorage?.(k)) {
            const placeButton = document.createElement('button'); // Starts ordinary reticle placement directly from shared farm stock.
            placeButton.className = 'settings-small-btn';
            placeButton.textContent = 'Place';
            placeButton.addEventListener('click', () => window.FurniturePlacer.placeFromStorage(k));
            row.appendChild(placeButton);
          }
          boxList.appendChild(row);
        }
      });
    }
    if (previousFocus) {
      const [side] = JSON.parse(previousFocus);
      (focusTargets.get(previousFocus) || [...focusTargets].find(([id]) => JSON.parse(id)[0] === side)?.[1] || quantity)?.focus?.();
    }
  }

  function transferFarmStock(key, amount, direction, stars = null, variant = null) {
    if (!deps.hasFarmPermission('storage') || !Number.isSafeInteger(amount) || amount < 1 || key.startsWith('__') || key === 'gold') return;
    const store = deps._loadWorldStorage();
    const oldCount = deps.inventory[key]; // Both the count and exact key presence are restored if the commit fails.
    const held = Number(oldCount) || 0;
    const stored = Number(store[key]) || 0;
    const genes = window.LivestockItemGenotypePersistence;
    const groups = direction === 'deposit' ? genes?.groupsFor?.(key, held) : genes?.storageGroups?.(store, key);
    const selected = variant == null ? null : groups?.find(group => group.variant === variant);
    const room = Math.max(0, (window.InventoryStacks?.MAX_TOTAL || 9999) - held);
    const n = Math.min(amount, direction === 'deposit' ? held : Math.min(stored, room), selected?.count ?? amount);
    if (n <= 0 || (variant != null && !selected)) { deps.showToast?.('No stock available, or your bag is full.', false); return; }
    const commit = (next, expected) => {
      if (typeof deps.commitFoodStorage !== 'function') return false;
      const save = (value, baseline) => {
        const hides = window.AnimalHides;
        return hides?.commitFarmStorage ? hides.commitFarmStorage(key, n, direction, held, baseline, value, deps.commitFoodStorage) : deps.commitFoodStorage(value, baseline);
      };
      return genes?.commitStorageTransfer ? genes.commitStorageTransfer(key, n, direction, variant, expected, next, save) : save(next, expected);
    };
    const food = window.CookingSystem; // Reuse its exact grade and dynamic definition transaction.
    let result = !window.AnimalHides?.isHide?.(key) && food?.isFarmFoodStock?.(store, key) ? food.transferFarmFood(store, key, n, direction, commit, stars) : null;
    if (!result) {
      const next = { ...store };
      const alchemy = window.AlchemySystem;
      const potion = alchemy?.parseBrewedItemKey?.(key);
      const priorPotions = potion ? alchemy.serializePotionBatches?.() : null; // Restore exact recipe colors if saving fails.
      if (potion) {
        next.__alchemyPotionBatches = JSON.parse(JSON.stringify(store.__alchemyPotionBatches || {}));
        if (!alchemy.movePotionProvenance(key, n, direction, next.__alchemyPotionBatches, stored)) return;
      }
      if (direction === 'deposit') {
        deps.inventory[key] = held - n; deps.clampInventoryStack(key);
        next[key] = stored + n;
      } else {
        deps.inventory[key] = held + n; next[key] = stored - n;
        if (!next[key]) delete next[key];
      }
      let saved = false;
      try { saved = commit(next, store) === true; } catch (_) {}
      if (!saved) {
        if (oldCount === undefined) delete deps.inventory[key]; else deps.inventory[key] = oldCount;
        if (priorPotions) alchemy.restorePotionBatches?.(priorPotions, deps.inventory);
      }
      result = { ok: saved, message: saved ? '' : 'Could not save transfer; your stock was restored.' };
    }
    if (!result.ok) { deps.showToast?.(result.message, false); return; }
    renderFarmStoragePane(); deps.buildInventoryGrid(); deps.refreshActionBar();
    window.HudUpdate?.refreshItemScroll?.();
  }

  function depositToFarmStorage(key, amount, stars = null, variant = null) {
    transferFarmStock(key, amount, 'deposit', stars, variant);
  }
  function withdrawFromFarmStorage(key, amount, stars = null, variant = null) {
    transferFarmStock(key, amount, 'withdraw', stars, variant);
  }

  const FARMHAND_PERM_LABELS = { storage: 'Storage', plant: 'Plant', harvest: 'Harvest', placeFurniture: 'Furniture', alterFarm: 'Till/Dig', livestock: 'Livestock', wagon: 'Call wagon' };

  // Owner-only: manage farmhand grants. Reads hobunjiSaveMeta directly
  // (like _loadWorldLivestock() etc.) since farmhands/characters live
  // there, not on any live in-memory state.
  function renderFarmhandsSection() {
    const section = document.getElementById('farmhandsSection');
    if (!section) return;
    const owner = deps.isFarmOwner();
    section.hidden = !owner;
    if (!owner) return;

    let meta = null;
    try { meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null'); } catch {}
    const world = (meta?.worlds || []).find(w => w.id === deps._tothalWorldId());
    if (!world) return;

    const list = document.getElementById('farmhandsList');
    if (list) {
      const farmhands = world.farmhands || [];
      list.innerHTML = farmhands.length ? '' : '<div class="farm-note">No farmhands yet.</div>';
      farmhands.forEach(fh => {
        const char = (meta.characters || []).find(c => c.id === fh.characterId);
        const wrap = document.createElement('div');
        wrap.className = 'farm-row';
        wrap.style.flexWrap = 'wrap';
        wrap.innerHTML = `<span class="farm-row-value" style="flex:1 0 100%;font-size:12px;color:var(--text)">${deps.esc(char?.nickname || 'Unknown')}</span>`;
        const residence = world.members?.[fh.characterId]?.residence; // Resident's persistent cabin entitlement.
        const status = document.createElement('div');
        status.className = 'farm-note';
        const cabin = window.HousePieces?.cabinForHome?.(residence?.id);
        status.textContent = cabin ? 'Cabin established' : 'Starter cabin reserved';
        wrap.appendChild(status);
        if (!cabin && residence?.id) {
          const place = document.createElement('button');
          place.className = 'settings-small-btn';
          place.textContent = 'Place Cabin';
          place.onclick = () => {
            const result = window.FarmLayoutEditor?.openPlan?.('cabin', fh.characterId);
            if (!result?.ok) deps.showToast?.(result?.message || 'Layout editor is unavailable.', false);
          };
          wrap.appendChild(place);
        }
        Object.entries(FARMHAND_PERM_LABELS).forEach(([key, label]) => {
          const cell = document.createElement('div');
          cell.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:2px';
          cell.innerHTML =
            `<label class="settings-toggle" style="width:auto"><input type="checkbox" ${fh.permissions?.[key] ? 'checked' : ''}><span class="toggle-slider"></span></label>` +
            `<span style="font-size:9px;color:var(--muted)">${deps.esc(label)}</span>`;
          cell.querySelector('input').addEventListener('change', e => {
            const result = window.__hobunjiAddFarmhand(fh.characterId, { [key]: e.target.checked });
            if (!result.ok) { e.target.checked = !e.target.checked; deps.showToast?.(result.message, false); }
          });
          wrap.appendChild(cell);
        });
        const removeBtn = document.createElement('button');
        removeBtn.className = 'settings-small-btn';
        removeBtn.textContent = 'Return to Visitor';
        removeBtn.disabled = !!cabin; // Never strand a placed household.
        removeBtn.addEventListener('click', () => {
          const result = window.__hobunjiRemoveFarmhand(fh.characterId);
          if (!result.ok) deps.showToast?.(result.message, false);
          renderFarmhandsSection();
        });
        wrap.appendChild(removeBtn);
        list.appendChild(wrap);
      });
      // Vacant cabins are explicit building identities, not another grant.
      for (const vacant of world.vacantCabins || []) {
        const cabin = window.HousePieces?.cabinForHome?.(vacant.id);
        const row = document.createElement('div');
        row.className = 'farm-row';
        row.style.flexWrap = 'wrap';
        const label = document.createElement('span');
        label.className = 'farm-row-value';
        label.textContent = cabin ? `Unassigned cabin (${cabin.col}, ${cabin.row})` : 'Unassigned cabin (layout unavailable)';
        row.appendChild(label);
        const eligible = farmhands.filter(grant => {
          const residence = world.members?.[grant.characterId]?.residence;
          return residence?.placement !== 'placed' && !window.HousePieces?.cabinForHome?.(residence?.id);
        });
        if (cabin && eligible.length) {
          const target = document.createElement('select');
          for (const grant of eligible) {
            const option = document.createElement('option');
            option.value = grant.characterId;
            option.textContent = (meta.characters || []).find(person => person.id === grant.characterId)?.nickname || 'Farmhand';
            target.appendChild(option);
          }
          const assign = document.createElement('button');
          assign.className = 'settings-small-btn';
          assign.textContent = 'Assign intact cabin';
          assign.addEventListener('click', () => {
            const result = window.FarmAccess.assignVacantCabin(target.value,vacant.id);
            deps.showToast?.(result.ok ? 'Cabin assigned.' : result.message,result.ok);
            if (result.ok) renderFarmhandsSection();
          });
          row.append(target,assign);
        }
        if (cabin) {
          const demolish = document.createElement('button');
          demolish.className = 'settings-small-btn';
          demolish.textContent = 'Demolish empty cabin';
          demolish.addEventListener('click', () => {
            demolish.hidden = true;
            const note = document.createElement('div');
            note.className = 'farm-note';
            note.textContent = 'Remove all furnishings and wall decorations first. This removes every room and foundation; deeds are not refunded.';
            const confirm = document.createElement('button');
            confirm.className = 'settings-small-btn';
            confirm.textContent = 'Confirm demolition';
            confirm.onclick = () => {
              const result = window.HousePieces.demolishVacantCabin(vacant.id);
              deps.showToast?.(result.message,result.ok);
              if (result.ok) { renderFarmhandsSection(); renderFarmBuildings(); }
            };
            const cancel = document.createElement('button');
            cancel.className = 'settings-small-btn';
            cancel.textContent = 'Cancel';
            cancel.onclick = () => renderFarmhandsSection();
            row.append(note,confirm,cancel);
          });
          row.appendChild(demolish);
        } else {
          const retry = document.createElement('button');
          retry.className = 'settings-small-btn';
          retry.textContent = 'Check saved removal';
          retry.onclick = () => {
            window.FarmAccess.finalizeCabinDemolitions();
            renderFarmhandsSection();
          };
          row.appendChild(retry);
        }
        list.appendChild(row);
      }
      for (const [id,member] of Object.entries(world.members || {})) {
        const record = member.departure;
        if (!record || record.status === 'rehoused' || window.FarmMembership.roleOf(world,id) === 'farmhand') continue;
        const note = document.createElement('div');
        note.className = 'farm-note';
        const name = (meta.characters || []).find(person => person.id === id)?.nickname || 'Former farmhand';
        note.textContent = name + ': ' + (record.status === 'missing' ? 'Reported missing' : record.status === 'evicted' ? 'Evicted' : 'Returned (visitor)');
        list.appendChild(note);
      }
    }

    const select = document.getElementById('farmAddFarmhandSelect');
    if (select) {
      const full = (world.farmhands || []).length >= window.FarmMembership.MAX_FARMHANDS; // Accepted residents, not current online players.
      const candidates = full ? [] : (meta.characters || []).filter(c => window.FarmMembership.roleOf(world, c.id) === 'visitor' && world.members?.[c.id]?.departure?.status !== 'missing');
      select.innerHTML = candidates.length
        ? candidates.map(c => `<option value="${deps.esc(c.id)}">${deps.esc(c.nickname || 'Unnamed')}</option>`).join('')
        : `<option value="">${full ? 'All farmhand places taken' : 'No visitors awaiting acceptance'}</option>`;
      select.disabled = !candidates.length;
      const accept = document.getElementById('farmAddFarmhandBtn');
      if (accept) accept.disabled = !candidates.length;
    }
  }

  const STABLE_KIND_ICONS = { 'dabinggi-hound': '🐕', 'gar-wolf': '🐺', uumkaoii: '🦆', grehlr: '🦨', drenkirra: '🪿', honeyfuzzle: '🐝' };

  // Which of the stable's 3 equip slots a given stable-entry role occupies,
  // and the icon/label its row button shows — see stableEntryRole.
  const STABLE_ROLE_META = {
    mount: { icon: '🐴', label: 'Mount' },
    companion: { icon: '🐕', label: 'Companion' },
    shoulderPet: { icon: '🐿️', label: 'Shoulder pet' },
  };
  function activeStableIdForRole(role) {
    return role === 'mount' ? deps.getActiveMountId() : role === 'shoulderPet' ? deps.getActiveShoulderPetId() : deps.getActiveCompanionId();
  }
  function setActiveStableIdForRole(role, id) {
    if (role === 'mount') deps.setActiveMountId(id);
    else if (role === 'shoulderPet') deps.setActiveShoulderPetId(id);
    else deps.setActiveCompanionId(id);
  }

  function _safeTraitColor(value) {
    const normalized = String(value || '').trim(); // Used only in trait-chip swatch backgrounds.
    return /^#[0-9a-f]{6}$/i.test(normalized) ? normalized : '#777777';
  }

  // Full trait strip shared by farm livestock, breeding-only stable entries,
  // and the personal Stable tab. This intentionally keeps inheritance data
  // visible on mobile rather than hiding it in hover-only titles.
  function _livestockTraitsHtml(genotype, kind) {
    const traits = window.CreatureGenetics.genotypeTraits(kind, genotype); // Single normalized view of size/color/pattern genes.
    const size = traits.size; // Drives the prominent class/role badge.
    const sizeHtml = `<div class="farm-size-trait size-${deps.esc(size.sizeClass)}"><span class="farm-size-name">${deps.esc(size.label)}</span><span>${deps.esc(size.roleLabel)}</span>${size.isNonDefault ? '<b>Rare size</b>' : ''}</div>`; // Authored scale values stay behind the scenes; players only see the three size classes.
    const colorHtml = traits.colors.map(trait => {
      const color = _safeTraitColor(trait.color); // Validated before use in an inline background.
      return `<div class="farm-trait-chip"><i style="background:${color}"></i><span><strong>${deps.esc(trait.label)}</strong><small>${deps.esc(trait.colorName)}</small></span></div>`;
    }).join(''); // All permanent/base color regions remain individually named.
    const patternHtml = traits.patterns.map(trait => {
      const color = _safeTraitColor(trait.color); // Validated before use in an inline background.
      const copyText = `${trait.copies} cop${trait.copies === 1 ? 'y' : 'ies'} · ${trait.inheritance}`; // Exposes breeding behavior without a tooltip.
      const heading = trait.carrier ? `Carries ${trait.label}` : trait.label; // Distinguishes hidden recessive genes from visible masks.
      return `<div class="farm-trait-chip pattern${trait.carrier ? ' carrier' : ''}"><i style="background:${color}"></i><span><strong>${deps.esc(heading)}</strong><small>${deps.esc(trait.colorName)} · ${deps.esc(copyText)}</small></span></div>`;
    }).join(''); // Shows every expressed pattern and every hidden carrier.
    const plainHtml = genotype?.base && !traits.patterns.length ? '<div class="farm-trait-plain">No visible or carried patterns</div>' : ''; // Makes a plain coat explicit.
    return `<div class="farm-traits">${sizeHtml}<div class="farm-color-traits">${colorHtml}${patternHtml}${plainHtml}</div></div>`;
  }

  // Your personal companion collection — character-scoped, untradeable,
  // never tied to any farm. Rename, set the active occupant of whichever
  // of the 3 equip slots (mount/companion/shoulder pet) its Size makes it
  // eligible for (spawned via syncCompanionFromWhistle/updateCompanions
  // like the starter dabinggi-hound always has been), and see the level
  // stub for later.
  function renderStablePanel() {
    const list = document.getElementById('stableList');
    if (!list) return;
    const stable = deps.getStable();
    list.innerHTML = stable.length ? '' : '<div class="farm-note">Your stable is empty. Add an undeployed creature item from the Inventory tab.</div>';
    stable.forEach(entry => {
      const role = window.CreatureGenetics.stableEntryRole(entry);
      const roleMeta = STABLE_ROLE_META[role];
      const isActive = entry.id === activeStableIdForRole(role);
      const row = document.createElement('div');
      row.className = 'farm-row livestock-trait-row';
      row.innerHTML =
        `<button class="settings-small-btn farm-companion-btn${isActive ? ' active' : ''}" title="${isActive ? `Active ${roleMeta.label.toLowerCase()}` : `Set as ${roleMeta.label.toLowerCase()}`}">${roleMeta.icon}</button>` +
        `<span class="farm-row-icon">${STABLE_KIND_ICONS[entry.kind] || '🐾'}</span>` +
        `<input class="farm-row-name" value="${deps.esc(entry.name || window.CreatureGenetics.defaultLivestockName(entry.kind))}" maxlength="30">` +
        `<span class="farm-row-value">${deps.esc(roleMeta.label)} · Lv. ${entry.level || 0} <span style="opacity:.6">(leveling coming soon)</span></span>` +
        _livestockTraitsHtml(entry.genotype, entry.kind);
      row.querySelector('.farm-companion-btn').addEventListener('click', () => {
        setActiveStableIdForRole(role, isActive ? null : entry.id);
        deps.saveStable();
        renderStablePanel();
      });
      row.querySelector('.farm-row-name').addEventListener('change', e => {
        const trimmed = e.target.value.trim().slice(0, 30);
        if (!trimmed) return;
        entry.name = trimmed;
        deps.saveStable();
      });
      list.appendChild(row);
    });
  }

  window.FarmPanel = {
    ensureStarterFurnitureStorage: ensureStarterWindowsInFarmStorage,
    init,
    render: renderFarmPanel, setBreedingPair, releaseStableableLivestock,
    showMap: showFarmMap,
    renderStablePanel,
    renderFarmProcessors, refreshProductionViews, renderFamilyProgress, refreshVisibleFamilyProgress,
    onAnimalSalesCollected, // Mirrors atomically collected animals out of the farm scene without re-saving.
    activeStableIdForRole,
    openLayoutEditor: openHouseLayoutModal,
    closeLayoutEditor: closeHouseLayoutModal,
    handleLayoutControllerFrame: _handleLayoutControllerFrame, // ControllerUI delegates remapped input while the tile cursor is active.
    handleLayoutCursorKey: _handleLayoutCursorKey, // Keyboard-accessible cursor and Escape handling use the same state machine.
    refreshLayoutEditor: () => { if (document.getElementById('houseLayoutModal')?.classList.contains('open')) renderHouseLayoutModal(); },
    layoutEditorDebug: () => ({
      mostRecentChange: 'Farm, house and barn layout editors share a controller tile cursor with pick-up/drop and placement, retaining touch drag support.',
      editor: _layoutAdapter?.kind || 'house', selectedId: _houseLayoutSelectedId,
      open: !!document.getElementById('houseLayoutModal')?.classList.contains('open'),
      placing: _houseLayoutPlacementMode, draggingId: _houseLayoutDrag?.entry?.id || null,
      cursor: { active: _layoutCursor.active, col: _layoutCursor.col, row: _layoutCursor.row, carryingId: _layoutCursor.carry?.entry?.id || null }, // Mobile-visible diagnostics.
    }),
    cancelBarnPlacement: () => { _farmPlacementMode = null; },
  };
})();
