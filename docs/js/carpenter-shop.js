(() => {
  'use strict';

  // Carpenter's shop: sells barn plans (see BARN_TIERS, game.js), modular
  // barn additions (shop-stock carpenterBarnPlans.additions), house piece
  // deeds (see HOUSE_PIECE_CATALOG, game.js), and furniture blueprints
  // (see FURNITURE_BLUEPRINT_CATALOG). Same shape as the General Store's
  // goods list, just its own catalogs. Extracted out of game.js following
  // the same window.<Namespace> + init(deps) pattern as its sibling shop
  // modules. getBarnTiers()/getHousePieceDeeds() are getters since
  // _applyLoadedShopStock (game.js) reassigns BARN_TIERS/
  // HOUSE_PIECE_CATALOG wholesale once docs/config/shops/shop-stock.json
  // loads. Barn additions deliberately stay in their own shop-stock pool so
  // they never leak into the farmhouse deed catalog/editor.
  let deps = null;
  function init(injectedDeps) {
    // food-processing.js loads before this module but game.js initializes the
    // shop before DOMContentLoaded. Register processing blueprints here so a
    // deferred wrapper can never miss the carpenter's real production init.
    window.HobunjiFoodProcessing?.ensureBlueprint?.(injectedDeps?.FURNITURE_BLUEPRINT_CATALOG);
    deps = injectedDeps;
  }

  // Larger barn/incubator plans are a Town Value perk: a def's optional
  // minTownValue (shop-stock.json) hides nothing, but locks the Buy button
  // until the town has grown. Farm presets still hand out any tier.
  function _townValueLock(def) {
    const required = Number(def?.minTownValue) || 0;
    const current = Number(window.TownMine?.getTownValue?.()) || 0;
    return current < required ? required : 0;
  }
  function _refuseLocked(def) {
    const required = _townValueLock(def);
    if (!required) return false;
    deps.showToast(`Dzibim won't build that until the town has grown (Town Value ${required}).`, false);
    return true;
  }
  function _buyButtonHtml(def, dataAttr) {
    const required = _townValueLock(def);
    return required
      ? `<button class="shop-buy-btn" disabled title="Requires Town Value ${required}">🔒 TV ${required}</button>`
      : `<button class="shop-buy-btn" ${dataAttr}>Buy</button>`;
  }

  // Physical copies are read once; learned designs remain available without
  // carrying paper. Block purchases for either a held copy or a learned design.
  function ownsBlueprint(bp) {
    if ((Number(deps.inventory[bp?.key]) || 0) > 0) return true;
    return !!window.CraftingPanel?.ownsBlueprint?.(bp) || !!(bp?.masteryUnlockId && window.CraftingMasterySystem?.hasUnlock?.(bp.masteryUnlockId));
  }

  function _barnAdditions() {
    return window.LootRolling?.getShopStock?.()?.carpenterBarnPlans?.additions || {};
  }

  function planLimit(def, key) {
    return window.ShopQuantity.max(deps.inventory, { price: def.price, grants: { [key]: 1 } });
  }

  function bindPlanBuy(button, def, key, purchase) {
    window.ShopQuantity.attach(button, { maximum: () => _townValueLock(def) ? 0 : planLimit(def, key), price: def.price, purchase });
  }

  function buyBarnPlan(tier, quantity = 1) {
    const tierDef = deps.getBarnTiers()[tier];
    if (!tierDef?.planItem || _refuseLocked(tierDef)) return;
    const gold = deps.inventory.gold || 0;
    if (!window.ShopQuantity.valid(quantity, planLimit(tierDef, tierDef.planItem))) { deps.showToast('Not enough ganang or plan space.', false); return; }
    deps.inventory.gold = gold - tierDef.price * quantity;
    deps.inventory[tierDef.planItem] = (deps.inventory[tierDef.planItem] || 0) + quantity;
    deps.showToast(`Bought ${quantity}× ${tierDef.label} plan!`, true);
    renderCarpenterShopPage();
    deps.buildInventoryGrid();
    deps.saveMemberWorldData();
  }

  // Generic configured barn additions. An addition owns only an inventory
  // plan item here; its feature module decides how/where that plan is placed
  // and consumed. This keeps the carpenter independent of Incubator logic and
  // lets future barn rooms use the same stock shape without new shop code.
  function buyBarnAddition(additionKey, quantity = 1) {
    const def = _barnAdditions()[additionKey];
    if (!def?.planItem || _refuseLocked(def)) return;
    const gold = deps.inventory.gold || 0;
    if (!window.ShopQuantity.valid(quantity, planLimit(def, def.planItem))) { deps.showToast('Not enough ganang or plan space.', false); return; }
    deps.inventory.gold = gold - def.price * quantity;
    deps.inventory[def.planItem] = (deps.inventory[def.planItem] || 0) + quantity;
    deps.showToast(`Bought ${quantity}× ${def.label}!`, true);
    renderCarpenterShopPage();
    deps.buildInventoryGrid();
    deps.saveMemberWorldData();
  }

  // House piece deeds — bought here instead of built outright; place the
  // owned deed touching the existing house from the Farm tab, then interact
  // with the resulting foundation to build (see js/house-pieces.js).
  function buyHousePieceDeed(pieceKey, quantity = 1) {
    const def = deps.getHousePieceDeeds()[pieceKey];
    if (!def?.deedItem || _refuseLocked(def)) return;
    const gold = deps.inventory.gold || 0;
    if (!window.ShopQuantity.valid(quantity, planLimit(def, def.deedItem))) { deps.showToast('Not enough ganang or plan space.', false); return; }
    deps.inventory.gold = gold - def.price * quantity;
    deps.inventory[def.deedItem] = (deps.inventory[def.deedItem] || 0) + quantity;
    deps.showToast(`Bought ${quantity}× ${def.label}!`, true);
    renderCarpenterShopPage();
    deps.buildInventoryGrid();
    deps.saveMemberWorldData();
  }

  // Furniture blueprints — bought here instead of the finished piece (no
  // more direct General Store/mail-order furniture purchase); build the
  // actual furniture from an owned blueprint plus wood/stone at the
  // Inventory's Crafting tab (see game.js's renderCraftingPanel/
  // craftFurnitureFromBlueprint).
  function buyFurnitureBlueprint(blueprintKey) {
    const bp = deps.FURNITURE_BLUEPRINT_CATALOG.find(b => b.key === blueprintKey);
    if (!bp || bp.moteOnly || bp.masteryUnlockId) return;
    if (ownsBlueprint(bp)) { deps.showToast(`You already own the ${bp.name} blueprint.`, false); return; }
    const gold = deps.inventory.gold || 0;
    if (gold < bp.price) { deps.showToast('Not enough ganang.', false); return; }
    deps.inventory.gold = gold - bp.price;
    deps.inventory[bp.key] = Math.min(window.InventoryStacks.MAX_TOTAL, (deps.inventory[bp.key] || 0) + 1);
    deps.showToast(`Bought a ${bp.name} blueprint!`, true);
    renderCarpenterShopPage();
    deps.buildInventoryGrid();
    deps.saveMemberWorldData();
  }

  function renderFarmExpansions(list) {
    const expansion = window.FarmExpansion;
    if (!expansion) return;
    const header = document.createElement('div');
    header.className = 'shop-section-label';
    header.textContent = 'Farm Expansions';
    list.appendChild(header);
    const options = expansion.options(); // Only land sharing a cliff face with the farm can be purchased.
    if (expansion.active || !options.length || !deps.isFarmOwner()) {
      const status = document.createElement('div');
      status.className = 'shop-row';
      status.textContent = expansion.active ? `Excavation underway · ${expansion.remainingHours()} in-game hours remaining`
        : !options.length ? 'All six farm sections are open.' : 'The farm owner can commission an expansion.';
      list.appendChild(status);
      return;
    }
    for (const section of options) {
      const row = document.createElement('div');
      row.className = 'shop-row';
      row.innerHTML = `
        <div class="sh-icon">⛏️</div>
        <div class="sh-info">
          <div class="sh-name">${deps.esc(section.name)} Section</div>
          <div class="sh-desc">Dzibim and Nashkha clear the adjoining cliff in three in-game days.</div>
          <div class="sh-price">${expansion.price.toLocaleString()}g</div>
        </div>
        <button class="shop-buy-btn" type="button">Expand</button>
      `;
      const button = row.querySelector('button');
      button.disabled = (Number(deps.inventory.gold) || 0) < expansion.price;
      button.addEventListener('click', () => {
        const result = expansion.buy(section.id);
        deps.showToast(result.message, result.ok);
        if (result.ok) deps.buildInventoryGrid();
        renderCarpenterShopPage();
      });
      list.appendChild(row);
    }
  }

  function renderCarpenterShopPage() {
    const goldEl = document.getElementById('cpGoldDisplay');
    if (goldEl) goldEl.innerHTML = `${deps.inventory.gold || 0}<span class="wallet-unit">g</span>`;
    const list = document.getElementById('carpenterShopList');
    if (!list) return;
    list.innerHTML = '';
    const world = deps.lootShopWorldState();
    renderFarmExpansions(list);
    window.WagonUI?.renderShop(list, renderCarpenterShopPage);

    const planHdr = document.createElement('div');
    planHdr.className = 'shop-section-label';
    planHdr.textContent = '🏚 Barn Plans';
    list.appendChild(planHdr);

    Object.entries(deps.getBarnTiers()).filter(([, def]) => window.ConditionRegistry.entryEligible(def, world)).forEach(([tier, def]) => {
      const owned = deps.inventory[def.planItem] || 0;
      const row = document.createElement('div');
      row.className = 'shop-row';
      row.innerHTML = `
        <div class="sh-icon">🏚</div>
        <div class="sh-info">
          <div class="sh-name">${deps.esc(def.label)} Plan</div>
          <div class="sh-desc">Houses up to ${def.slots} livestock. Owned: ${owned}${_townValueLock(def) ? ` · Requires Town Value ${_townValueLock(def)}` : ''}</div>
          <div class="sh-price">${def.price}g each</div>
        </div>
        ${_buyButtonHtml(def, `data-tier="${tier}"`)}
      `;
      bindPlanBuy(row.querySelector('[data-tier]'), def, def.planItem, quantity => buyBarnPlan(tier, quantity));
      list.appendChild(row);
    });

    window.FarmProduction?.renderShop(list, deps);
    const additions = Object.entries(_barnAdditions()).filter(([, def]) => window.ConditionRegistry.entryEligible(def, world));
    if (additions.length) {
      const additionHdr = document.createElement('div');
      additionHdr.className = 'shop-section-label';
      additionHdr.textContent = '🪚 Barn Additions';
      list.appendChild(additionHdr);
      additions.forEach(([additionKey, def]) => {
        const owned = deps.inventory[def.planItem] || 0;
        const row = document.createElement('div');
        row.className = 'shop-row';
        row.innerHTML = `
          <div class="sh-icon">${deps.esc(def.icon || '🪚')}</div>
          <div class="sh-info">
            <div class="sh-name">${deps.esc(def.label)}</div>
            <div class="sh-desc">${deps.esc(def.desc || 'A modular addition for a barn.')} Owned: ${owned}${_townValueLock(def) ? ` · Requires Town Value ${_townValueLock(def)}` : ''}</div>
            <div class="sh-price">${def.price}g each</div>
          </div>
          ${_buyButtonHtml(def, `data-barn-addition="${deps.esc(additionKey)}"`)}
        `;
        bindPlanBuy(row.querySelector('[data-barn-addition]'), def, def.planItem, quantity => buyBarnAddition(additionKey, quantity));
        list.appendChild(row);
      });
    }

    const deedHdr = document.createElement('div');
    deedHdr.className = 'shop-section-label';
    deedHdr.textContent = '🏗 House Deeds';
    list.appendChild(deedHdr);

    Object.entries(deps.getHousePieceDeeds()).filter(([, def]) => window.ConditionRegistry.entryEligible(def, world)).forEach(([pieceKey, def]) => {
      const owned = deps.inventory[def.deedItem] || 0;
      const row = document.createElement('div');
      row.className = 'shop-row';
      row.innerHTML = `
        <div class="sh-icon">🏗</div>
        <div class="sh-info">
          <div class="sh-name">${deps.esc(def.label)}</div>
          <div class="sh-desc">A ${def.w}×${def.h} room, placed touching your house from the Farm tab. Owned: ${owned}</div>
          <div class="sh-price">${def.price}g each</div>
        </div>
        ${_buyButtonHtml(def, `data-deed="${pieceKey}"`)}
      `;
      bindPlanBuy(row.querySelector('[data-deed]'), def, def.deedItem, quantity => buyHousePieceDeed(pieceKey, quantity));
      list.appendChild(row);
    });

    const bpHdr = document.createElement('div');
    bpHdr.className = 'shop-section-label';
    bpHdr.textContent = '📜 Furniture Blueprints';
    list.appendChild(bpHdr);

    deps.FURNITURE_BLUEPRINT_CATALOG.filter(bp => !bp.moteOnly && !bp.masteryUnlockId && window.ConditionRegistry.entryEligible(bp, world)).forEach(bp => {
      const learned = !!window.CraftingPanel?.ownsBlueprint?.(bp); // Permanent character/world lesson shown separately from a physical blueprint in the Pack.
      const inPack = (Number(deps.inventory[bp.key]) || 0) > 0; // Purchased but unread lessons remain visible as an actionable Pack item.
      const owned = learned || inPack;
      const lessonHint = learned ? 'Learned permanently.' : inPack ? 'In Pack — select and Read to learn.' : 'Buy, then Read from your Pack to learn.';
      const row = document.createElement('div');
      row.className = 'shop-row';
      row.innerHTML = `
        <div class="sh-icon">${bp.icon}</div>
        <div class="sh-info">
          <div class="sh-name">${deps.esc(bp.name)} Blueprint</div>
          <div class="sh-desc">Build with ${deps.esc(window.CraftingPanel.furnitureCostDescription(bp))} in the Crafting tab. ${deps.esc(lessonHint)}</div>
          <div class="sh-price">${bp.price}g</div>
        </div>
        <button class="shop-buy-btn" data-bp="${bp.key}" ${owned ? 'disabled' : ''}>${learned ? 'Learned' : inPack ? 'In Pack' : 'Buy'}</button>
      `;
      if (!owned) row.querySelector('[data-bp]')?.addEventListener('click', () => buyFurnitureBlueprint(bp.key));
      list.appendChild(row);
    });
  }

  window.CarpenterShop = {
    init,
    render: renderCarpenterShopPage,
  };
})();
