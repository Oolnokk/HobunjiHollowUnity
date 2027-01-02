(() => {
  'use strict';

  // Shipping Box (daily cutoff + deferred settlement) and Supply Box. All
  // Shipping Box-specific tuning lives in shipping-box-config.js; this module
  // owns mutable shipping inventory/accounting state and the farm service API.
  let deps = null;
  let farmPanelDeps = null;
  let shippingBoxInstance = null;
  let shippingMoveArmed = false;
  let farmBuildingsObserver = null;
  let shippingLifecycleTimer = 0;
  let lastObservedDay = null;
  let lastKnownArea = null;
  let lifecycleBusy = false;
  const pendingSaleCounts = Object.create(null);

  function config() {
    if (!window.ShippingBoxConfig) throw new Error('ShippingBoxConfig must load before FarmCrates.init');
    return window.ShippingBoxConfig;
  }
  const objectCfg = () => config().object;
  const lifecycleCfg = () => config().lifecycle;
  const inventoryCfg = () => config().inventory;
  const farmUiCfg = () => config().farmUi;
  const actionCfg = () => config().actions;
  const interactionCfg = () => config().interactionUi;

  function footprintSize() {
    const fp = objectCfg().footprint;
    return {
      width: Math.max(1, Math.round(Number(fp.width))),
      height: Math.max(1, Math.round(Number(fp.height))),
    };
  }

  function footprintKeys(col, row) {
    const { width, height } = footprintSize();
    const keys = [];
    for (let dz = 0; dz < height; dz++) for (let dx = 0; dx < width; dx++) keys.push(`${col + dx},${row + dz}`);
    return keys;
  }

  function init(injectedDeps) {
    config();
    deps = injectedDeps;
    lastObservedDay = currentCutoffDay();
    installFarmPanelShippingIntegration();
    installShippingPlacementGuard();
    installShippingLifecycle();
  }

  // Sale value of one unit, or undefined if the box won't take it; shares ShippingPanel's rule (crop table, then the item's own sellPrice).
  function shipPrice(key) {
    return window.ShippingPanel?.getShipPrice?.(key) ?? deps.BASE_PRICES[key];
  }

  function currentCalendarDay() {
    const life = lifecycleCfg();
    return Math.max(Number(life.minCalendarDay), Math.floor(Number(deps?.calendar?.day) || Number(life.minCalendarDay)));
  }

  function currentCutoffDay() {
    const day = currentCalendarDay();
    const fraction = Number(deps?.calendar?.time01); // Gameplay day rolls at 06:00; the civil midnight cutoff is eighteen hours into it.
    return day + (Number.isFinite(fraction) && fraction >= 18 / 24 ? 1 : 0);
  }

  function pendingSaleTotal() {
    return Object.values(pendingSaleCounts).reduce((sum, value) => sum + Math.max(0, Number(value) || 0), 0);
  }

  function clearPendingSales() {
    Object.keys(pendingSaleCounts).forEach(key => { delete pendingSaleCounts[key]; });
  }

  function currentArea() {
    const panelArea = farmPanelDeps?.getCurrentArea?.();
    if (panelArea) return panelArea;
    return window.__climbDebug?.getCurrentArea?.() || null;
  }

  function isFarmContext(area) {
    return lifecycleCfg().farmContextAreas.includes(area);
  }

  function captureMidnightCutoff() {
    const day = currentCutoffDay();
    if (lastObservedDay == null) { lastObservedDay = day; return false; }
    if (day < lastObservedDay) {
      lastObservedDay = day;
      clearPendingSales();
      return false;
    }
    if (day === lastObservedDay) return false;

    const bin = shippingBoxInstance?.getContents?.() || {};
    Object.entries(bin).forEach(([key, count]) => {
      const available = Math.max(0, Number(count) || 0);
      const alreadyPending = Math.max(0, Number(pendingSaleCounts[key]) || 0);
      const newlyEligible = Math.max(0, available - alreadyPending);
      if (newlyEligible > 0) pendingSaleCounts[key] = alreadyPending + newlyEligible;
    });
    lastObservedDay = day;
    return true;
  }

  function settlePendingShippingSale(reason = lifecycleCfg().reasons.default) {
    if (lifecycleBusy) return { sold: 0, earned: 0 };
    lifecycleBusy = true;
    try {
      captureMidnightCutoff();
      try {
        window.PendingAnimalSales?.settle?.(reason); // Animal sale collection shares the shipping cutoff and never needs a second timer.
      } catch (error) {
        window.__farmLog?.('Animal sale collection failed: ' + String(error?.message || error), 'livestock'); // Mobile-visible diagnostics without interrupting item shipping.
        console.error('[FarmCrates] animal collection failed', error);
      }
      if (!shippingBoxInstance || pendingSaleTotal() < 1) return { sold: 0, earned: 0 };

      const bin = shippingBoxInstance.getContents();
      const before = shippingBoxInstance.snapshot(); // Keep item, grade, coat and ingredient records together on a failed sale.
      const previousGold = deps.inventory.gold;
      let sold = 0;
      let earned = 0;
      const soldParts = [];
      for (const [key, pending] of Object.entries(pendingSaleCounts)) {
        const qty = Math.max(0, Math.min(Number(pending) || 0, Number(bin[key]) || 0));
        if (qty < 1) { delete pendingSaleCounts[key]; continue; }
        const hideSale = window.AnimalHides?.isHide?.(key) ? window.AnimalHides.consume(key, qty, 'shipping', shipPrice(key) || 1, bin[key], null, { eligibleCount: qty }) : null; // The actual deposited coats determine the sale price.
        if (hideSale && !hideSale.ok) continue;
        const foodSale = hideSale ? null : shippingBoxInstance.consumeFood(key, qty);
        if (foodSale && !foodSale.ok) continue;
        delete pendingSaleCounts[key];
        if (!foodSale) bin[key] -= qty;
        window.AlchemySystem?.reconcilePotionContainer?.(key, shippingBoxInstance?.getPotionProvenance?.(), bin[key]); // Sold bottles must leave the shipping stock's ingredient ledger.
        sold += qty;
        const subtotal = hideSale ? hideSale.total : foodSale ? foodSale.total : qty * (shipPrice(key) || 0);
        earned += window.TownMine?.applySaleBonus?.(subtotal) ?? subtotal; // Town Value sale bonus after individual valuation.
        soldParts.push((deps.itemIconForKey(key) || key) + '×' + qty);
      }
      if (sold < 1) return { sold: 0, earned: 0 };

      deps.inventory.gold = (deps.inventory.gold || 0) + earned;
      if (deps.saveMemberWorldData() === false) {
        if (previousGold === undefined) delete deps.inventory.gold; else deps.inventory.gold = previousGold;
        shippingBoxInstance.restore(before);
        window.__farmLog?.('Shipping sale could not be saved; all stock was restored.', 'error');
        return { sold: 0, earned: 0 };
      }
      const ui = interactionCfg();
      const line = `Day ${currentCalendarDay()} ${ui.deliveryLogLabel} — ${soldParts.join(' ')} = ${earned}g (${reason})`;
      const deliveryLog = deps.getDeliveryLog();
      deliveryLog.unshift({ type: ui.deliveryLogType, text: line });
      while (deliveryLog.length > Number(lifecycleCfg().deliveryLogLimit)) deliveryLog.pop();
      deps.showToast(`${objectCfg().icon} ${ui.saleToastPrefix}${earned}g`, true);
      shippingBoxInstance.refreshVisual?.();
      if (deps.getMenuOpen()) deps.buildInventoryGrid();
      if (window.ShippingPanel?.isOpen?.()) deps.buildShippingTransferUI();
      return { sold, earned };
    } finally {
      lifecycleBusy = false;
    }
  }

  function shippingLifecyclePulse() {
    if (!deps) return;
    const life = lifecycleCfg();
    const crossedMidnight = captureMidnightCutoff();
    const area = currentArea();

    if (life.resolveIfAlreadyAwayAtMidnight && (crossedMidnight || !lastKnownArea) && area && !isFarmContext(area)) {
      settlePendingShippingSale(life.reasons.alreadyAway); // A saved sale can be due when loading while already away.
    }
    if (lastKnownArea && isFarmContext(lastKnownArea) && area && !isFarmContext(area)) {
      settlePendingShippingSale(life.reasons.leftFarm);
    }
    if (area) lastKnownArea = area;
  }

  function installShippingLifecycle() {
    if (shippingLifecycleTimer) return;
    const life = lifecycleCfg();
    window.addEventListener(life.timePassageEvent, event => {
      const kind = event?.detail?.kind;
      if (!life.resolveOnTimePassageKinds.includes(kind) || !(Number(event.detail.actualHours) > 0)) return; // A passage cancelled before its first hour moved nothing, so it settles nothing.
      captureMidnightCutoff();
      settlePendingShippingSale(kind);
    });
    shippingLifecycleTimer = window.setInterval(shippingLifecyclePulse, Number(life.pollMs));
  }

  function patchFarmPanel(panel) {
    if (!panel?.init || panel.__shippingBoxFarmUiPatched) return;
    const originalInit = panel.init.bind(panel);
    panel.init = function shippingAwareFarmPanelInit(injectedDeps, ...rest) {
      farmPanelDeps = injectedDeps;
      const result = originalInit(injectedDeps, ...rest);
      bindFarmBuildingUiHooks();
      return result;
    };
    panel.__shippingBoxFarmUiPatched = true;
  }

  function installFarmPanelShippingIntegration() {
    if (window.FarmPanel) {
      patchFarmPanel(window.FarmPanel);
      if (window.ShippingBoxConfig) bindFarmBuildingUiHooks();
      return;
    }
    const descriptor = Object.getOwnPropertyDescriptor(window, 'FarmPanel');
    if (descriptor && !descriptor.configurable) return;
    const previousGet = descriptor?.get;
    const previousSet = descriptor?.set;
    let value = descriptor?.value;
    Object.defineProperty(window, 'FarmPanel', {
      configurable: true,
      get() { return previousGet ? previousGet.call(window) : value; },
      set(next) {
        if (previousSet) previousSet.call(window, next);
        else value = next;
        patchFarmPanel(previousGet ? previousGet.call(window) : value);
      },
    });
  }

  function rectsOverlap(aCol, aRow, aW, aH, bCol, bRow, bW, bH) {
    return aCol < bCol + bW && aCol + aW > bCol && aRow < bRow + bH && aRow + aH > bRow;
  }

  function installShippingPlacementGuard() {
    const buildings = window.FarmBuildings;
    if (!buildings?.canPlaceAt || buildings.__shippingBoxPlacementGuarded) return;
    const originalCanPlaceAt = buildings.canPlaceAt.bind(buildings);
    buildings.canPlaceAt = function shippingAwareCanPlaceAt(col, row, w, h, excludeId) {
      if (!originalCanPlaceAt(col, row, w, h, excludeId)) return false;
      const box = shippingBoxInstance;
      if (!box || (excludeId instanceof Set ? excludeId.has(box.id) : excludeId === box.id)) return true;
      const fp = footprintSize();
      return !rectsOverlap(col, row, w, h, box.col, box.row, fp.width, fp.height);
    };
    buildings.__shippingBoxPlacementGuarded = true;
  }

  function bindFarmBuildingUiHooks() {
    if (!window.ShippingBoxConfig || !document.body) return;
    const ui = farmUiCfg();
    const list = document.getElementById(ui.listId);
    const canvas = document.getElementById(ui.canvasId);
    if (list && !farmBuildingsObserver) {
      farmBuildingsObserver = new MutationObserver(() => ensureShippingFarmBuildingRow());
      farmBuildingsObserver.observe(list, { childList: true });
    }
    if (canvas && !canvas.dataset.shippingMoveBound) {
      canvas.dataset.shippingMoveBound = '1';
      canvas.addEventListener('click', event => {
        if (!shippingMoveArmed) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const rect = canvas.getBoundingClientRect();
        const grid = farmPanelDeps?.getGrid?.() || [];
        const px = canvas.width / Math.max(1, grid?.[0]?.length || 1);
        const py = canvas.height / Math.max(1, grid.length || 1);
        const col = Math.floor((event.clientX - rect.left) * (canvas.width / rect.width) / px);
        const row = Math.floor((event.clientY - rect.top) * (canvas.height / rect.height) / py);
        const result = moveShippingBoxFromFarmPanel(col, row);
        (farmPanelDeps?.showToast || deps?.showToast)?.(result.message, result.ok);
        if (result.ok) shippingMoveArmed = false;
        window.FarmPanel?.render?.();
        ensureShippingFarmBuildingRow();
      }, true);
    }
    ensureShippingFarmBuildingRow();
  }

  function syncShippingMoveUi() {
    const ui = farmUiCfg();
    const canvas = document.getElementById(ui.canvasId);
    const note = document.getElementById(ui.noteId);
    const cancelBtn = document.getElementById(ui.cancelButtonId);
    if (shippingMoveArmed) {
      if (canvas) canvas.style.cursor = ui.cursor;
      if (note) note.textContent = ui.placementPrompt;
      if (cancelBtn) {
        cancelBtn.hidden = false;
        cancelBtn.onclick = () => {
          shippingMoveArmed = false;
          window.FarmPanel?.render?.();
          ensureShippingFarmBuildingRow();
        };
      }
    } else {
      if (canvas) canvas.style.cursor = '';
      if (note && note.textContent === ui.defaultBuildingNote) note.textContent = ui.combinedBuildingNote;
    }
  }

  function ensureShippingFarmBuildingRow() {
    if (!window.ShippingBoxConfig) return;
    const ui = farmUiCfg();
    const object = objectCfg();
    const list = document.getElementById(ui.listId);
    if (!list || !shippingBoxInstance) return;
    let row = list.querySelector(`[data-farm-building-kind="${ui.rowKind}"]`);
    if (!row) {
      const fp = footprintSize();
      row = document.createElement('div');
      row.className = ui.rowClass;
      row.dataset.farmBuildingKind = ui.rowKind;
      row.innerHTML = `<span class="${ui.nameClass}">${object.icon} ${object.label}</span><span class="${ui.noteClass}">${fp.width}×${fp.height}</span>`;
      if (farmPanelDeps?.hasFarmPermission?.(inventoryCfg().permissions.alterFarm)) {
        const btn = document.createElement('button');
        btn.className = ui.moveButtonClass;
        btn.type = 'button';
        btn.dataset[ui.moveButtonDataKey] = '1';
        btn.textContent = ui.moveButtonText;
        btn.addEventListener('click', () => window.FarmLayoutEditor?.open?.(shippingBoxInstance.id));
        const editRow = document.createElement('div'); // Shipping relocation belongs to customization; its status stays with Buildings.
        editRow.className = ui.rowClass; editRow.textContent = object.label; editRow.appendChild(btn);
        (document.getElementById('farmBuildingCustomizationList') || row).appendChild(editRow);
      }
      const firstPlan = [...list.children].find(child => child.textContent?.trim?.().startsWith(ui.planPrefix));
      list.insertBefore(row, firstPlan || null);
    }
    syncShippingMoveUi();
  }

  function moveShippingBoxFromFarmPanel(col, row) {
    const ui = farmUiCfg();
    const box = shippingBoxInstance;
    const worldObjects = farmPanelDeps?.worldObjects;
    if (!box || !worldObjects) return { ok: false, message: ui.messages.notReady };
    if (!Number.isFinite(col) || !Number.isFinite(row)) return { ok: false, message: ui.messages.invalidTile };
    installShippingPlacementGuard();
    const fp = footprintSize();
    if (!window.FarmBuildings?.canPlaceAt?.(col, row, fp.width, fp.height, box.id)) return { ok: false, message: ui.messages.noFit };

    footprintKeys(box.col, box.row).forEach(key => { if (worldObjects.get(key) === box) worldObjects.delete(key); });
    box.moveTo(col, row);
    footprintKeys(box.col, box.row).forEach(key => worldObjects.set(key, box));
    window._farmEditor?.save?.();
    deps.saveMemberWorldData();
    return { ok: true, message: ui.messages.moved };
  }

  function colorValue(value) {
    if (typeof value === 'number') return value;
    return parseInt(String(value).replace('#', ''), 16);
  }

  function makeFallbackPart(definition) {
    const [sx, sy, sz] = definition.size;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(Number(sx), Number(sy), Number(sz)),
      new THREE.MeshLambertMaterial({ color: colorValue(definition.color) }),
    );
    mesh.position.set(...definition.position.map(Number));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.shippingLocalPosition = mesh.position.clone();
    deps.scene.add(mesh);
    return mesh;
  }

  function makeSellCrate(col, row) {
    const object = objectCfg();
    const fallbackCfg = object.fallback;
    const bin = Object.fromEntries(Object.keys(deps.BASE_PRICES).map(key => [key, 0]));
    const potionProvenance = {}; // Companion ingredient ledger; no non-item keys in bin.
    let foodLedger = {}; // Cooking-owned exact quality buckets and dynamic food definitions.
    const foodLots = {}; // FIFO grade batches retain the cutoff's physical deposit ordering.
    const clone = value => JSON.parse(JSON.stringify(value));
    const replace = (target, value) => { for (const key of Object.keys(target)) delete target[key]; Object.assign(target, clone(value || {})); };
    const foodStock = () => ({ ...bin, __foodStock: foodLedger });
    const foodApi = () => window.CookingSystem;
    const foodTracked = key => foodApi()?.isFarmFoodStock?.(foodStock(), key) && !window.AnimalHides?.isHide?.(key);
    const appendLot = (key, stars, amount) => {
      if (amount <= 0) return;
      const lots = foodLots[key] || (foodLots[key] = []);
      const last = lots[lots.length - 1];
      if (last?.stars === stars) last.amount += amount; else lots.push({ stars, amount });
    };
    function foodPlan(key, amount) {
      const groups = new Map(); // Group the oldest physical units by grade, at most five distinct groups.
      let left = amount;
      for (const lot of foodLots[key] || []) {
        const take = Math.min(left, lot.amount);
        if (take > 0) groups.set(lot.stars, (groups.get(lot.stars) || 0) + take);
        left -= take; if (!left) break;
      }
      return left ? null : [...groups].map(([stars, amount]) => ({ stars, amount }));
    }
    function removeLotGrade(key, stars, amount) {
      const lots = foodLots[key] || []; // Remove earliest matching grade without disturbing other deposits.
      for (const lot of lots) {
        if (lot.stars !== stars || amount <= 0) continue;
        const take = Math.min(amount, lot.amount); lot.amount -= take; amount -= take;
      }
      foodLots[key] = lots.filter(lot => lot.amount > 0);
      if (!foodLots[key].length) delete foodLots[key];
    }
    function consumeFood(key, qty) {
      if (!foodTracked(key)) return null;
      const plan = foodPlan(key, qty);
      if (!plan) return { ok: false };
      const next = foodStock();
      let total = 0;
      for (const group of plan) {
        if (!foodApi().takeStorageQuality(next, key, group.amount, group.stars)) return { ok: false };
        total += Math.round(group.amount * (shipPrice(key) || 0) * foodApi().valueMultiplierForStars(group.stars));
      }
      for (const group of plan) removeLotGrade(key, group.stars, group.amount);
      bin[key] = next[key]; foodLedger = next.__foodStock;
      return { ok: true, total };
    }

    const position = { col, row };
    const furniture = window.ProceduralFurniture;
    const sourceRecipe = furniture?.CATALOG?.[fallbackCfg.sourceCatalogKey];
    const parts = [];

    if (sourceRecipe?.length >= 2 && furniture?.buildPartMesh) {
      sourceRecipe.forEach(part => {
        const stretched = {
          ...part,
          transform: {
            ...part.transform,
            x: (Number(part.transform?.x) || 0) * Number(fallbackCfg.stretchX),
            sx: Math.max(Number(fallbackCfg.minScale), (Number(part.transform?.sx) || Number(fallbackCfg.minScale)) * Number(fallbackCfg.stretchX)),
          },
        };
        const partMesh = furniture.buildPartMesh(stretched, colorValue(fallbackCfg.baseColor));
        partMesh.userData.shippingLocalPosition = partMesh.position.clone();
        parts.push(partMesh);
        deps.scene.add(partMesh);
      });
    } else {
      parts.push(makeFallbackPart(fallbackCfg.body), makeFallbackPart(fallbackCfg.lid), makeFallbackPart(fallbackCfg.lock));
    }

    const mesh = parts[0];
    const lid = parts[1] || null;
    const latch = parts[2] || null;
    const movableParts = [mesh, lid].filter(Boolean);
    if (latch && lid) {
      const latchLocal = latch.userData.shippingLocalPosition;
      const lidLocal = lid.userData.shippingLocalPosition;
      deps.scene.remove(latch);
      lid.add(latch);
      latch.position.set(latchLocal.x - lidLocal.x, latchLocal.y - lidLocal.y, latchLocal.z - lidLocal.z);
    }

    function syncVisualTransform(lidLift = 0) {
      const surfaceType = deps.TileType[object.surfaceTileTypeKey];
      const groundY = deps.tileSurfaceY(surfaceType);
      const center = object.centerOffset;
      const centerX = position.col + Number(center.x);
      const centerZ = position.row + Number(center.z);
      movableParts.forEach((partMesh, index) => {
        const local = partMesh.userData.shippingLocalPosition;
        const lift = index > 0 ? lidLift : 0;
        partMesh.position.set(centerX + local.x, groundY + local.y + lift, centerZ + local.z);
      });
    }

    function occupiedLift() {
      return totalItems() > 0 ? Number(object.lidLiftWhenOccupied) : 0;
    }

    function totalItems() {
      return Object.values(bin).reduce((sum, value) => sum + value, 0);
    }

    function contentsStr() {
      const contents = Object.entries(bin)
        .filter(([, value]) => value > 0)
        .map(([key, value]) => deps.itemIconForKey(key) + '×' + value);
      return contents.length ? contents.join(' ') : interactionCfg().labels.emptyContents;
    }

    function moveTo(nextCol, nextRow) {
      if (Number.isFinite(Number(nextCol))) position.col = Math.round(Number(nextCol));
      if (Number.isFinite(Number(nextRow))) position.row = Math.round(Number(nextRow));
      syncVisualTransform(occupiedLift());
      return { col: position.col, row: position.row };
    }

    syncVisualTransform();
    const fp = footprintSize();
    const actions = actionCfg();
    const interaction = interactionCfg();
    const labels = interaction.labels;
    const messages = interaction.messages;
    const styles = interaction.styles;

    const worldObject = {
      id: object.id,
      type: object.type,
      w: fp.width,
      h: fp.height,
      mesh,
      lid,
      latch,
      contentsStr,
      label: `${object.icon} ${object.label}`,
      get col() { return position.col; },
      set col(value) { moveTo(value, position.row); },
      get row() { return position.row; },
      set row(value) { moveTo(position.col, value); },
      moveTo,
      refreshVisual() { syncVisualTransform(occupiedLift()); },
      getPendingSaleTotal: pendingSaleTotal,
      getPendingSaleCountFor: key => Math.max(0, Number(pendingSaleCounts[key]) || 0), // Shipping preview matches the actual midnight-eligible withdrawal order.
      getMidnightCutoffDay: () => lastObservedDay,
      getButtons() {
        const item = deps.getActiveInventoryItem();
        const btns = [];
        if (item && shipPrice(item.key) !== undefined) {
          const count = deps.inventory[item.key] || 0;
          btns.push({
            icon: item.icon,
            label: count > 0 ? interaction.shipVerb + item.icon : labels.emptyFastAction,
            action: actions.deposit,
            style: styles.primary,
            allowed: count > 0,
          });
        }
        const total = totalItems();
        btns.push({
          icon: object.icon,
          label: total > 0 ? labels.openOccupied : labels.openEmpty,
          action: actions.open,
          style: total > 0 ? styles.secondary : styles.primary,
          allowed: true,
        });
        return btns;
      },
      onAction(action) {
        if (action === actions.deposit) {
          const item = deps.getActiveInventoryItem();
          if (!item || shipPrice(item.key) === undefined) return { ok: false, message: labels.cannotDeposit };
          const qty = deps.inventory[item.key] || 0;
          if (qty < 1) return { ok: false, message: messages.noItemPrefix + item.label + messages.noItemSuffix };
          if (!worldObject.depositItem(item.key, 1)) return { ok: false, message: 'Could not ship this item.' };
          return { ok: true, message: messages.depositedPrefix + item.icon + messages.depositedSuffix };
        }
        if (action === actions.legacyOpen || action === actions.open) {
          if (window.ShippingPanel?.open?.()) return { ok: true, message: contentsStr() };
          deps.openMenu(actions.fallbackMenu);
          return { ok: true, message: contentsStr() };
        }
        return { ok: false, message: labels.unknownAction };
      },
      getContents() { return bin; },
      snapshot() {
        return clone({ contents: Object.fromEntries(Object.entries(bin).filter(([, count]) => count > 0)),
          potionProvenance, foodLedger, foodLots, pending: pendingSaleCounts, lastObservedDay,
          hides: window.AnimalHides?.serializeShipping?.() || {} });
      },
      restore(saved) {
        replace(bin, { ...Object.fromEntries(Object.keys(deps.BASE_PRICES).map(key => [key, 0])), ...Object.fromEntries(Object.entries(saved?.contents || {}).filter(([key, count]) => !key.startsWith('__') && Number.isSafeInteger(count) && count > 0)) });
        replace(potionProvenance, saved?.potionProvenance);
        foodLedger = clone(saved?.foodLedger || {});
        replace(foodLots, saved?.foodLots);
        replace(pendingSaleCounts, Object.fromEntries(Object.entries(saved?.pending || {}).filter(([key, count]) => count > 0 && count <= (bin[key] || 0))));
        lastObservedDay = Number.isSafeInteger(saved?.lastObservedDay) ? saved.lastObservedDay : currentCutoffDay();
        window.AnimalHides?.restoreShipping?.(saved?.hides, bin);
        foodApi()?.hydrateStorageDefinitions?.(foodStock());
        syncVisualTransform(occupiedLift());
      },
      consumeFood,
      foodQuote(key, amount) {
        const groups = foodPlan(key, amount);
        return groups ? groups.reduce((total, group) => total + Math.round(group.amount * (shipPrice(key) || 0) * foodApi().valueMultiplierForStars(group.stars)), 0) : null;
      },
      getPotionProvenance() { return potionProvenance; }, // Allows midnight sales to reconcile the non-inventory recipe records.
      getTotalItems() { return totalItems(); },
      depositItem(key, qty) {
        if (shipPrice(key) === undefined || !Number.isSafeInteger(qty) || qty < 1) return 0;
        captureMidnightCutoff(); // Classify existing lots before a new deposit can join them.
        // Living juveniles must use the farm/stable or intentional animal sale; generic shipment cannot sell an inherited lineage.
        if (window.SCRATCHBONES_CONFIG?.game?.livestock?.itemKinds?.[key]) return 0;
        const moved = Math.max(0, Math.min(qty, deps.inventory[key] || 0));
        if (moved < 1) return 0;
        if (foodTracked(key)) {
          const stock = foodStock();
          const previous = new Map(foodApi().storageQualityEntries(stock, key).map(group => [group.stars, group.count]));
          const result = foodApi().transferFarmFood(stock, key, moved, 'deposit', next => {
            const before = worldObject.snapshot();
            for (const group of foodApi().storageQualityEntries(next, key)) appendLot(key, group.stars, group.count - (previous.get(group.stars) || 0));
            bin[key] = next[key]; foodLedger = next.__foodStock;
            if (deps.saveMemberWorldData() === false) { worldObject.restore(before); return false; }
            return true;
          });
          if (!result?.ok) return 0;
          syncVisualTransform(occupiedLift());
          window.HobunjiActivityEvents?.emit('farm_item_shipped', { itemKey: key, amount: moved });
          return moved;
        }
        const before = worldObject.snapshot(), packHides = window.AnimalHides?.serialize?.(), packPotions = window.AlchemySystem?.serializePotionBatches?.(); // Exact rollback state for non-food transfers.
        const originalCount = deps.inventory[key]; // Source count must include the units being moved for legacy/untracked hide handling.
        const hideMove = window.AnimalHides?.isHide?.(key) ? window.AnimalHides.transfer(key, moved, 'pack', 'shipping', originalCount, shipPrice(key)) : null;
        if (hideMove && !hideMove.ok) return 0;
        if (window.AlchemySystem?.parseBrewedItemKey?.(key) && !window.AlchemySystem.movePotionProvenance(key, moved, 'deposit', potionProvenance, bin[key] || 0)) return 0;
        deps.inventory[key] -= moved; deps.clampInventoryStack(key);
        bin[key] = (bin[key] || 0) + moved;
        if (deps.saveMemberWorldData() === false) {
          deps.inventory[key] = originalCount;
          if (packHides) window.AnimalHides.restore(packHides, deps.inventory);
          if (packPotions) window.AlchemySystem.restorePotionBatches?.(packPotions, deps.inventory);
          worldObject.restore(before); return 0;
        }
        syncVisualTransform(Number(object.lidLiftWhenOccupied));
        window.HobunjiActivityEvents?.emit('farm_item_shipped', { itemKey: key, amount: moved });
        return moved;
      },
      withdrawItem(key, qty) {
        if (!deps.hasFarmPermission(inventoryCfg().permissions.withdraw) || !Number.isSafeInteger(qty) || qty < 1) return 0;
        captureMidnightCutoff();
        // Bound the move by how much room is actually left in the pack stack
        // (not just how much is in the box) — moved is what's both taken out
        // of the box AND added to the pack below. Clamping only the deposit
        // side (inventory[key] to the bag ceiling) after already removing the full
        // qty from bin used to vanish the overflow: it left the box, but the
        // pack stack was already at/near its cap, so it never arrived there.
        const room = Math.max(0, window.InventoryStacks.MAX_TOTAL - (deps.inventory[key] || 0)); // Past 999 the pack shows another stack (js/inventory-stacks.js).
        const moved = Math.max(0, Math.min(qty, bin[key] || 0, room));
        if (moved < 1) return 0;
        if (foodTracked(key)) {
          const eligible = Math.min(moved, pendingSaleCounts[key] || 0);
          // Withdraw pending units first; never cross the cutoff in an individual grade transaction.
          const groups = foodPlan(key, eligible || moved);
          if (!groups) return 0;
          let returned = 0;
          for (const group of groups) {
            const result = foodApi().transferFarmFood(foodStock(), key, group.amount, 'withdraw', next => {
              const before = worldObject.snapshot();
              bin[key] = next[key]; foodLedger = next.__foodStock;
              removeLotGrade(key, group.stars, group.amount);
              const pending = Math.max(0, (pendingSaleCounts[key] || 0) - group.amount);
              if (pending) pendingSaleCounts[key] = pending; else delete pendingSaleCounts[key];
              if (deps.saveMemberWorldData() === false) { worldObject.restore(before); return false; }
              return true;
            }, group.stars);
            if (!result?.ok) break;
            returned += group.amount;
          }
          if (returned === eligible && eligible > 0 && returned < moved) returned += worldObject.withdrawItem(key, moved - returned);
          syncVisualTransform(occupiedLift()); return returned;
        }
        const before = worldObject.snapshot(), packHides = window.AnimalHides?.serialize?.(), packPotions = window.AlchemySystem?.serializePotionBatches?.();
        const packCount = deps.inventory[key]; // Preserve exact bag key presence on a rejected save.
        const originalCount = bin[key]; // The Shipping Box owns the source counts until the return succeeds.
        const hideMove = window.AnimalHides?.isHide?.(key) ? window.AnimalHides.transfer(key, moved, 'shipping', 'pack', originalCount, shipPrice(key), { pendingFirst: pendingSaleCounts[key] || 0 }) : null;
        if (hideMove && !hideMove.ok) return 0;
        if (window.AlchemySystem?.parseBrewedItemKey?.(key) && !window.AlchemySystem.movePotionProvenance(key, moved, 'withdraw', potionProvenance, bin[key] || 0)) return 0;
        bin[key] -= moved;
        if ((pendingSaleCounts[key] || 0) > 0) {
          pendingSaleCounts[key] = Math.max(0, pendingSaleCounts[key] - moved);
          if (pendingSaleCounts[key] < 1) delete pendingSaleCounts[key];
        }
        deps.inventory[key] = (deps.inventory[key] || 0) + moved;
        if (deps.saveMemberWorldData() === false) {
          if (packCount === undefined) delete deps.inventory[key]; else deps.inventory[key] = packCount;
          if (packHides) window.AnimalHides.restore(packHides, deps.inventory);
          if (packPotions) window.AlchemySystem.restorePotionBatches?.(packPotions, deps.inventory);
          worldObject.restore(before); return 0;
        }
        syncVisualTransform(occupiedLift());
        return moved;
      },
      tick() {
        shippingLifecyclePulse();
        syncVisualTransform(occupiedLift());
      },
      reset() {
        Object.keys(bin).forEach(key => { bin[key] = 0; });
        Object.keys(potionProvenance).forEach(key => { delete potionProvenance[key]; }); // A reset Shipping Box cannot retain phantom bottle batches.
        clearPendingSales();
        foodLedger = {}; replace(foodLots, {});
        window.AnimalHides?.clearShipping?.(); // Reset the transit records whenever the in-memory Shipping Box resets.
        lastObservedDay = currentCutoffDay();
        syncVisualTransform();
      },
    };

    shippingBoxInstance = worldObject;
    installShippingPlacementGuard();
    ensureShippingFarmBuildingRow();
    return worldObject;
  }

  // Supply Box is an older, separate farm service and intentionally keeps its
  // existing values here; ShippingBoxConfig only owns the new Shipping system.
  function makeSupplyBox(col, row) {
    const mat  = new THREE.MeshLambertMaterial({ color: 0x2060c0 });
    const geo  = new THREE.BoxGeometry(0.7, 0.55, 0.7);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.position.set(col + 0.5, deps.tileSurfaceY(deps.TileType.GRASS) + 0.28, row + 0.5);
    deps.scene.add(mesh);

    const lidMat = new THREE.MeshLambertMaterial({ color: 0x4080e0 });
    const lid = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.08, 0.72), lidMat);
    lid.position.set(col + 0.5, deps.tileSurfaceY(deps.TileType.GRASS) + 0.56, row + 0.5);
    deps.scene.add(lid);

    const qtys = {};
    deps.SUPPLY_CATALOG.forEach(it => { qtys[it.key] = 0; });
    return {
      id: 'supply_box', type: 'supply_box', col, row, mesh, lid,
      label: '📦 Supply Box',
      getButtons() { return [{ icon: '📦', label: 'Order', action: 'obj_open_shop', style: 'primary', allowed: true }]; },
      onAction(action) {
        if (action === 'obj_open_shop') {
          deps.openMenu('supplies');
          return { ok: true, message: 'Opened supply ordering.' };
        }
        if (action.startsWith('obj_buy_')) {
          const key = action.slice(8);
          const item = deps.SUPPLY_CATALOG.find(it => it.key === key);
          if (!item) return { ok: false, message: 'Unknown item.' };
          if (item.comingSoon) return { ok: false, message: item.name + ' purchases are coming soon.' };
          const qty = qtys[key] || 0;
          if (qty < 1) return { ok: false, message: 'Select a quantity first.' };
          const cost = item.price * qty;
          if ((Number(deps.inventory.gold) || 0) < cost) return { ok: false, message: 'Not enough gold. Need ' + cost + 'g.' };
          deps.inventory.gold -= cost;
          const orderId = 'supply_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10); // Durable receipt identity prevents duplicate deliveries after reload.
          deps.getPendingOrders().push({ id: orderId, key, qty, arrivalDay: deps.calendar.day + 1, item });
          qtys[key] = 0;
          return { ok: true, message: 'Ordered ' + qty + '× ' + item.name + ' for ' + cost + 'g. Arrives tomorrow.' };
        }
        return { ok: false, message: 'Unknown action.' };
      },
      getQtys() { return qtys; },
      reset() { Object.keys(qtys).forEach(k => { qtys[k] = 0; }); },
    };
  }

  installFarmPanelShippingIntegration();

  window.FarmCrates = {
    init,
    makeSellCrate,
    makeSupplyBox,
    settlePendingShippingSale,
    getPendingShippingTotal: pendingSaleTotal,
    getShippingConfig: config,
    getShippingBox: () => shippingBoxInstance,
    serializeShipping: () => shippingBoxInstance?.snapshot() || null,
    restoreShipping: saved => shippingBoxInstance?.restore(saved),
    moveShippingBox: moveShippingBoxFromFarmPanel,
  };
})();