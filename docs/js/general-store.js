(() => {
  'use strict';

  // Shared renderer for every shop pool that deliberately targets the
  // General Store menu surface. Funji's shop keeps clothing + store selling;
  // specialized shops reuse the same buying UI with their own configured goods.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; lastSale = null; }

  function shippingCfg() {
    if (!window.ShippingBoxConfig) throw new Error('ShippingBoxConfig must load before GeneralStore Shipping integration');
    return window.ShippingBoxConfig;
  }

  const DEFAULT_POOL_ID = 'generalStoreWares'; // Used only as the backwards-compatible fallback shop.
  let generalStoreActiveCategory = 'goods'; // Existing tab state; reset when moving between different shop pools.
  let lastRenderedPoolId = null; // Used to avoid carrying Clothing/Sell selection into a goods-only specialist shop.
  let lastSale = null; // Latest merchant click timing, available in the store debug snapshot.

  function shopStock() {
    return window.LootRolling?.getShopStock?.() || {};
  }

  function currentMapId() {
    return deps?.lootShopWorldState?.()?.maps || '';
  }

  // A dialogue openShop names its exact pool. Roaming sellers (Jubmir-style
  // traders, the Porakaneki chief) have no businessMaps, so the map lookup
  // below cannot find them; this hint wins while the player is still on the
  // map where the seller was talked to.
  let requestedPool = null; // { poolId, mapId }
  function requestPool(poolId) {
    requestedPool = poolId ? { poolId: String(poolId), mapId: currentMapId() } : null;
  }

  // Contextual Shop button: resolve the pool this seller authors (first
  // General-Store-surface pool listing them) so roaming sellers render their
  // own goods instead of falling back to Funji's.
  function requestPoolForSeller(npcId) {
    const match = Object.entries(shopStock()).find(([, shop]) => shop?.menuId === 'generalStore'
      && Array.isArray(shop?.dialogueAccess?.sellerIds) && shop.dialogueAccess.sellerIds.includes(npcId));
    requestPool(match ? match[0] : null);
    return match ? match[0] : null;
  }

  function activeShopState() {
    const stock = shopStock();
    const mapId = currentMapId();
    if (requestedPool && requestedPool.mapId === mapId && stock[requestedPool.poolId]?.menuId === 'generalStore') {
      const poolId = requestedPool.poolId;
      return { poolId, shop: stock[poolId], specialized: poolId !== DEFAULT_POOL_ID };
    }
    const matchesMap = ([, shop]) => shop?.menuId === 'generalStore'
      && Array.isArray(shop?.dialogueAccess?.businessMaps)
      && shop.dialogueAccess.businessMaps.includes(mapId);
    const match = Object.entries(stock).find(matchesMap);
    const poolId = match?.[0] || DEFAULT_POOL_ID;
    const shop = match?.[1] || stock[DEFAULT_POOL_ID] || {
      label: "Funji & Son's General Store",
      menuId: 'generalStore',
      goods: deps?.getGeneralStoreCatalog?.() || [],
    };
    return { poolId, shop, specialized: poolId !== DEFAULT_POOL_ID };
  }

  function getGeneralStoreCategoryLabel(category, state = activeShopState()) {
    if (state.specialized) return 'Goods';
    const store = shippingCfg().store;
    return ({ all: 'All', goods: 'Goods', clothing: 'Clothing', [store.categoryKey]: store.categoryLabel })[category] || 'General Store';
  }

  function ensureGeneralStoreSellUi() {
    const store = shippingCfg().store;
    const tabs = document.querySelector('.general-store-tab')?.parentElement;
    if (tabs && !tabs.querySelector(`[data-general-store-cat="${store.categoryKey}"]`)) {
      const sellTab = document.createElement('button');
      sellTab.className = 'supply-tab general-store-tab';
      sellTab.dataset.generalStoreCat = store.categoryKey;
      sellTab.type = 'button';
      sellTab.textContent = store.categoryLabel;
      const beforeTab = tabs.querySelector(`[data-general-store-cat="${store.insertBeforeCategoryKey}"]`);
      tabs.insertBefore(sellTab, beforeTab || null);
    }
    if (!document.getElementById('generalStoreSellStyles')) {
      const css = store.css;
      const style = document.createElement('style');
      style.id = 'generalStoreSellStyles';
      style.textContent = `
        #mpGeneralStore .gs-sell-actions { display:flex; flex:0 0 auto; gap:${css.actionGapPx}px; align-items:center; flex-wrap:wrap; justify-content:flex-end; }
        #mpGeneralStore .gs-sell-actions .shop-buy-btn { min-width:${css.buttonMinWidthPx}px; padding-inline:${css.buttonPaddingInlinePx}px; }
        #mpGeneralStore .gs-sell-empty { color:var(--muted); font-size:${css.emptyFontSizePx}px; padding:${css.emptyPaddingPx}px; text-align:center; border:1px dashed var(--border); border-radius:${css.emptyRadiusPx}px; }
        @media (max-width:${css.mobileBreakpointPx}px) { #mpGeneralStore .gs-sell-actions { flex-direction:column; align-items:stretch; } #mpGeneralStore .gs-sell-actions .shop-buy-btn { min-width:${css.mobileButtonMinWidthPx}px; } }
      `;
      document.head.appendChild(style);
    }
  }

  function bindGeneralStoreTabs(state = activeShopState()) {
    ensureGeneralStoreSellUi();
    if (lastRenderedPoolId !== state.poolId) {
      lastRenderedPoolId = state.poolId;
      generalStoreActiveCategory = 'goods';
    }

    const store = shippingCfg().store;
    document.querySelectorAll('.general-store-tab').forEach(btn => {
      const category = btn.dataset.generalStoreCat || 'goods';
      const allowed = !state.specialized || category === 'goods';
      btn.hidden = !allowed;
      if (!allowed && generalStoreActiveCategory === category) generalStoreActiveCategory = 'goods';
      btn.classList.toggle('active', allowed && category === generalStoreActiveCategory);
      btn.onclick = allowed ? () => {
        generalStoreActiveCategory = category;
        renderGeneralStorePage();
      } : null;
    });

    const tablist = document.querySelector('#mpGeneralStore .supply-tabs');
    if (tablist) tablist.setAttribute('aria-label', state.specialized ? `${state.shop.label || 'Shop'} category filters` : 'General store category filters');
    const sellTab = document.querySelector(`[data-general-store-cat="${store.categoryKey}"]`);
    if (sellTab && state.specialized) sellTab.hidden = true;
  }

  function configuredGrants(item) {
    const grants = Object.fromEntries(Object.entries(item?.gives || {}).map(([key, value]) => [key, Number(value)])); // Numeric grant counts also merge correctly with configured potion grants.
    if (item?.alchemyRecipeId && window.AlchemySystem?.ensureRecipeItemDef) {
      const potencyTier = Math.max(0, Number(item.alchemyPotencyTier) || 0); // Used to register the exact authored potion tier.
      const key = window.AlchemySystem.ensureRecipeItemDef(item.alchemyRecipeId, potencyTier);
      if (key) grants[key] = (grants[key] || 0) + Math.max(1, Number(item.quantity) || 1);
    }
    return grants;
  }

  function configuredQualityStars(item) {
    if (item?.qualityStars == null) return null;
    const authoredStars = Number(item.qualityStars); // Used to preserve explicitly authored shop-food quality instead of falling back to an item's normal quality later.
    return Number.isFinite(authoredStars) ? Math.max(1, Math.min(5, Math.round(authoredStars))) : null;
  }

  function addConfiguredGrant(key, value, qualityStars) {
    const requestedAmount = Math.max(0, Number(value) || 0); // Used to normalize shop grants before applying the bag's per-item ceiling.
    const previousAmount = Math.max(0, Number(deps.inventory[key]) || 0); // Used to measure how many units actually fit in the inventory stack.
    const nextAmount = Math.min(window.InventoryStacks.MAX_TOTAL, previousAmount + requestedAmount); // Used as the authoritative post-purchase stack count.
    const addedAmount = Math.max(0, nextAmount - previousAmount); // Used so quality buckets never record units rejected by the stack cap.
    deps.inventory[key] = nextAmount;
    if (addedAmount > 0) window.AlchemySystem?.recordPotionAcquisition?.(key, addedAmount); // Found/shop potions contribute their canonical three-reagent recipe.
    if (qualityStars != null && addedAmount > 0) window.CookingSystem?.recordItemQuality?.(key, qualityStars, addedAmount);
  }

  function ensureConfiguredGoodsDefs(item) {
    configuredGrants(item);
    window.AnimalGrowth?.ensureItemDef?.(deps); // Registers Growth Tonic from the animal-growth module when this shop exposes it.
  }

  // Optional barter component: { itemKey: qty } consumed alongside price.
  function tradeCostShortfall(item, quantity = 1) {
    return Object.entries(item?.tradeCost || {}).filter(([key, qty]) => (Number(deps.inventory[key]) || 0) < (Number(qty) || 0) * quantity);
  }

  function tradeCostText(item, quantity = 1) {
    const parts = Object.entries(item?.tradeCost || {}).map(([key, qty]) => `${Number(qty) * quantity}× ${deps.itemLabel?.(key) || key}`);
    return parts.join(', ');
  }

  function goodsLimit(item, grants = configuredGrants(item)) {
    return window.ShopQuantity.max(deps.inventory, { price: item.price, grants, tradeCost: item.tradeCost,
      limit: item.givesTool || item.givesTrinket ? 1 : undefined });
  }

  function buyGeneralStoreItem(item, quantity = 1) {
    const gold = deps.inventory.gold || 0;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || ((item.givesTool || item.givesTrinket) && quantity !== 1)) return;
    if ((item.givesTool || item.givesTrinket) && !window.ShopQuantity.valid(quantity, goodsLimit(item))) { deps.showToast('Not enough room or resources for that quantity.', false); return; }
    if (gold < (Number(item.price) || 0) * quantity) { deps.showToast('Not enough ganang.', false); return; }
    if (tradeCostShortfall(item, quantity).length) { deps.showToast(`You need ${tradeCostText(item)} per order to trade for that.`, false); return; }
    if (item.givesTool) {
      const gear = deps.getGearInventory?.(); // Store weapons belong to character gear, like smith-crafted weapons.
      const def = deps.TOOL_ITEM_DEFS?.[item.givesTool]; // Validate before charging or consuming barter goods.
      if (!gear || !def?.slots?.length) { deps.showToast('That tool is not available.', false); return; }
      if (gear.tools?.[item.givesTool]) { deps.showToast('You already own that tool.', false); return; }
      deps.inventory.gold = gold - (Number(item.price) || 0);
      for (const [key, qty] of Object.entries(item.tradeCost || {})) deps.inventory[key] = Math.max(0, (Number(deps.inventory[key]) || 0) - (Number(qty) || 0));
      if (!gear.tools) gear.tools = {};
      gear.tools[item.givesTool] = true;
      window.WeaponTrustVisits?.syncSmithingShapeUnlocks?.();
      deps.saveGearInventory?.();
      deps.refreshMetalToolWorldTexture?.(item.givesTool);
      deps.buildEquipmentSlots?.();
      deps.buildInventoryGrid();
      deps.saveMemberWorldData();
      deps.showToast('Bought ' + item.name + ' — its shape is available at the smithy!', true);
      renderGeneralStorePage();
      return;
    }
    if (item.givesTrinket) {
      // Trinkets are physical Pack stacks until explicitly registered.
      if (!window.TrinketSystem?.DEFINITIONS?.[item.givesTrinket]) { deps.showToast('That trinket is not available.', false); return; }
      if (!window.TrinketSystem.grant(item.givesTrinket, 'shop')) { deps.showToast('Could not add that trinket to your Pack.', false); return; }
      deps.inventory.gold = gold - (Number(item.price) || 0);
      for (const [key, qty] of Object.entries(item.tradeCost || {})) deps.inventory[key] = Math.max(0, (Number(deps.inventory[key]) || 0) - (Number(qty) || 0));
      deps.showToast(`Got ${item.name}! Transfer it to Gear from your Pack.`, true);
      renderGeneralStorePage();
      deps.buildInventoryGrid();
      deps.saveMemberWorldData();
      return;
    }
    const grants = configuredGrants(item);
    if (!Object.keys(grants).length) {
      deps.showToast('That shop item has no configured inventory grant.', false);
      return;
    }

    const qualityStars = configuredQualityStars(item); // Used for minimum-quality food staples without changing ordinary shop goods.
    if (!window.ShopQuantity.valid(quantity, goodsLimit(item, grants))) { deps.showToast('Not enough room or resources for that quantity.', false); return; }
    deps.inventory.gold = gold - (Number(item.price) || 0) * quantity;
    for (const [key, qty] of Object.entries(item.tradeCost || {})) deps.inventory[key] = Math.max(0, (Number(deps.inventory[key]) || 0) - (Number(qty) || 0) * quantity);
    Object.entries(grants).forEach(([key, value]) => addConfiguredGrant(key, Number(value) * quantity, qualityStars));
    deps.showToast('Bought ' + quantity + '× ' + item.name + '!', true);
    renderGeneralStorePage();
    deps.buildInventoryGrid();
    deps.refreshActionBar?.();
    deps.saveMemberWorldData();
  }

  function goodsForShop(state) {
    if (!state.specialized) return deps.getGeneralStoreCatalog();
    const goods = Array.isArray(state.shop.goods) ? state.shop.goods : [];
    // The potion shop also sells the day's random brews (js/town-shop-displays.js).
    return state.poolId === 'kunjiPotionWares' ? goods.concat(window.TownShopDisplays?.dailyPotionGoods?.() || []) : goods;
  }

  function renderGeneralStoreGoods(list, state = activeShopState()) {
    const world = deps.lootShopWorldState();
    goodsForShop(state).filter(item => window.ConditionRegistry.entryEligible(item, world)).forEach(item => {
      ensureConfiguredGoodsDefs(item);
      const trinket = item.givesTrinket ? window.TrinketSystem?.DEFINITIONS?.[item.givesTrinket] : null; // Shows the Attunement cost before buying.
      const trade = tradeCostText(item);
      const row = document.createElement('div');
      row.className = 'shop-row';
      row.innerHTML = `
        <div class="sh-icon">${item.icon}</div>
        <div class="sh-info">
          <div class="sh-name">${deps.esc?.(item.name) || item.name}${trinket ? ` <span title="Attunement cost">· Attunement ${trinket.attunementCost}</span>` : ''}</div>
          <div class="sh-desc">${deps.esc?.(item.desc) || item.desc}</div>
          <div class="sh-price">${Number(item.price) > 0 ? `${item.price}g` : ''}${trade ? `${Number(item.price) > 0 ? ' + ' : ''}${deps.esc?.(trade) || trade}` : ''}${trinket ? '' : ' each'}</div>
        </div>
        <button class="shop-buy-btn" type="button">Buy</button>
      `;
      const buy = row.querySelector('.shop-buy-btn'); // Used for either a repeatable order or a unique gear purchase.
      if (item.givesTool || item.givesTrinket) buy?.addEventListener('click', () => buyGeneralStoreItem(item));
      else {
        const grants = configuredGrants(item); // Avoids registering potion definitions on every arrow click.
        window.ShopQuantity.attach(buy, { maximum: () => Object.keys(grants).length ? goodsLimit(item, grants) : 0,
          price: item.price, describeCost: quantity => {
            const costs = []; // Show the entire order's gold and barter, not just the money portion.
            if (Number(item.price) > 0) costs.push(`${Number(item.price) * quantity}g`);
            const barter = tradeCostText(item, quantity);
            if (barter) costs.push(barter);
            return costs.join(' + ') || 'Free';
          }, purchase: quantity => buyGeneralStoreItem(item, quantity) });
      }
      list.appendChild(row);
    });
  }

  function sellPriceText(item, store) {
    return `${item.count} ${store.inPackText} · ${item.price}${store.eachText} · ${item.totalPrice ?? item.count * item.price}${store.stackValueText}`;
  }

  function appendSellEmpty(list, store) {
    const empty = document.createElement('div');
    empty.className = 'gs-sell-empty';
    empty.textContent = store.emptyMessage;
    list.appendChild(empty);
  }

  function refreshStoreWallet() {
    const goldEl = document.getElementById('gsGoldDisplay');
    if (goldEl) goldEl.innerHTML = `${deps.inventory.gold || 0}<span class="wallet-unit">g</span>`;
  }

  function sellGeneralStoreItem(item, quantity, row, list) {
    const store = shippingCfg().store;
    const now = () => window.performance?.now?.() ?? Date.now(); // Used to isolate the transaction and row update on a slow click.
    const started = now();
    if (row.parentElement !== list) return; // Detached controls from a prior render cannot initiate another sale.
    const result = window.ShippingPanel?.sellInventoryAtStore?.(item.key, quantity, { refreshPack: false });
    const soldAt = now();
    if (!result?.moved) deps.showToast(store.nothingToSellMessage, false);
    else deps.showToast(`${store.soldPrefix}${result.moved}× ${item.label}${store.soldForText}${result.earned}${store.goldSuffix}`, true);
    // No other inventory key changes during this synchronous sale. Leave unrelated rows,
    // their event listeners and scroll/focus state alone; requote the actual remaining stack.
    const remaining = window.ShippingPanel?.getSellableInventory?.(item.key)?.[0];
    if (remaining) row.querySelector('.sh-price').textContent = sellPriceText(remaining, store);
    else {
      row.remove();
      if (!list.childElementCount) appendSellEmpty(list, store);
    }
    refreshStoreWallet();
    const finished = now();
    if (!result?.moved) return; // Reconcile stale rows but retain the last successful transaction diagnostics.
    lastSale = { ...window.ShippingPanel?.getLastStoreSale?.(), key: item.key, moved: result.moved, earned: result.earned,
      transactionMs: soldAt - started, rowRefreshMs: finished - soldAt, totalMs: finished - started };
    if (lastSale.totalMs >= 50 || lastSale.saveFailed) window.__farmLog?.('[general-store] Sale timing: ' + JSON.stringify(lastSale), 'warn');
  }

  function renderGeneralStoreSell(list) {
    const store = shippingCfg().store;
    const sellable = window.ShippingPanel?.getSellableInventory?.() || [];
    if (!sellable.length) {
      appendSellEmpty(list, store);
      return;
    }
    sellable.forEach(item => {
      const row = document.createElement('div');
      row.className = 'shop-row';
      row.dataset.itemKey = item.key; // Existing controller focus recovery can identify retained rows by item key.
      row.innerHTML = `
        <div class="sh-icon">${item.icon}</div>
        <div class="sh-info">
          <div class="sh-name">${deps.esc(item.label)}</div>
          <div class="sh-desc">${deps.esc(item.desc || store.defaultDescription)}</div>
          <div class="sh-price">${sellPriceText(item, store)}</div>
        </div>
        <div class="gs-sell-actions">
          <button class="shop-buy-btn gs-sell-one" type="button">${store.sellOneLabel}</button>
          <button class="shop-buy-btn gs-sell-stack" type="button">${store.sellStackLabel}</button>
        </div>
      `;
      row.querySelector('.gs-sell-one')?.addEventListener('click', () => sellGeneralStoreItem(item, store.singleQuantity, row, list));
      row.querySelector('.gs-sell-stack')?.addEventListener('click', () => sellGeneralStoreItem(item, store.stackQuantityToken, row, list));
      list.appendChild(row);
    });
  }

  function generateDailyClothingStock(day) {
    const stock = [];
    const catalog = window.DyeSystem.getCatalog();
    const world = deps.lootShopWorldState();
    const allPieces = deps.getStoreClothingPieces();
    const eligible = allPieces.filter(piece => window.ConditionRegistry.entryEligible(piece, world));
    const pieces = eligible.length ? eligible : allPieces;
    const slots = deps.getGeneralStoreClothingSlots();
    for (let i = 0; i < slots; i++) {
      const piece   = pieces[Math.floor(deps.seededRandom(day * 97 + i * 31) * pieces.length)];
      const paletteA = window.ClothingDyeGroups?.palette(window.ClothingDyeGroups.groupFor(piece, 'A'), catalog) || catalog; // Primary material is selected by the article, not the shop.
      const paletteB = window.ClothingDyeGroups?.palette('cloth', catalog) || catalog;
      if (!paletteA.length || (piece.usesB && !paletteB.length)) continue;
      const dyeA = paletteA[Math.floor(deps.seededRandom(day * 53 + i * 71 + 13) * paletteA.length)];
      const dyeB = piece.usesB ? paletteB[Math.floor(deps.seededRandom(day * 113 + i * 43 + 7) * paletteB.length)] : null;
      const dyeLbl  = piece.usesB && dyeB ? (dyeA.label + ' & ' + dyeB.label) : dyeA.label;
      stock.push({
        uid: 'citem_gs_' + day + '_' + i,
        cosmeticId: piece.id,
        slot: piece.category,
        label: dyeLbl + ' ' + piece.label,
        baseLabel: piece.label,
        colorA: window.DyeSystem.toClothingColor(dyeA),
        colorB: window.DyeSystem.toClothingColor(dyeB),
        price: piece.price,
        sellPrice: Math.floor(piece.price * 0.4),
        sprite: deps.clothingSpriteForCosmetic(piece.id),
      });
    }
    return stock;
  }

  function renderGeneralStoreClothing(list) {
    const clothHdrEl = document.createElement('div');
    clothHdrEl.className = 'shop-section-label';
    clothHdrEl.textContent = '🧥 Today\'s Clothing  (rerolls each day)';
    list.appendChild(clothHdrEl);

    generateDailyClothingStock(deps.calendar.day).forEach(item => {
      const row = document.createElement('div');
      row.className = 'shop-row';
      row.innerHTML = `
        <div class="sh-icon">👘</div>
        <div class="sh-info">
          <div class="sh-name">${deps.esc(item.label)}</div>
          <div class="sh-desc">${item.slot.charAt(0).toUpperCase() + item.slot.slice(1)} — goes to pack inventory</div>
          <div class="sh-price">${item.price}g each</div>
        </div>
        <button class="shop-buy-btn gs-cloth-buy">Buy</button>
      `;
      const maximum = () => window.ShopQuantity.max(deps.inventory, { price: item.price, limit: 999 }); // Bounds literal clothing allocations per purchase.
      window.ShopQuantity.attach(row.querySelector('.gs-cloth-buy'), { maximum, price: item.price, purchase: quantity => {
        if (!window.ShopQuantity.valid(quantity, maximum())) { deps.showToast('Not enough ganang.', false); return; }
        const ownedClothing = deps.getPackClothing(); // Purchases are literal articles; the daily listing ID is not an instance ID.
        const used = new Set(ownedClothing.map(article => article?.uid)); // Avoid scanning the entire clothing pack for every purchased article.
        let purchaseSerial = 0; // Guarantees distinct UIDs even if time/random sources repeat.
        for (let i = 0; i < quantity; i++) {
          let purchasedUid;
          do {
            purchasedUid = item.uid + '_' + Date.now().toString(36) + '_' + (++purchaseSerial).toString(36) + '_' + Math.random().toString(36).slice(2, 10);
          } while (used.has(purchasedUid));
          used.add(purchasedUid);
          ownedClothing.push({ ...item, uid: purchasedUid });
        }
        deps.inventory.gold = (deps.inventory.gold || 0) - item.price * quantity;
        deps.showToast('Bought ' + quantity + '× ' + item.label + '!', true);
        renderGeneralStorePage(); deps.buildInventoryGrid(); deps.buildPackClothingSection();
        deps.saveMemberWorldData();
      } });
      list.appendChild(row);
    });
  }

  function renderGeneralStorePage() {
    const state = activeShopState();
    bindGeneralStoreTabs(state);
    const sectionTitle = document.getElementById('generalStoreSectionTitle');
    if (sectionTitle) sectionTitle.textContent = `${state.shop.label || 'Shop'} — ${getGeneralStoreCategoryLabel(generalStoreActiveCategory, state)}`;
    const list = document.getElementById('generalStoreList');
    refreshStoreWallet();
    if (!list) return;
    list.innerHTML = '';

    if (state.specialized) {
      renderGeneralStoreGoods(list, state);
      return;
    }
    if (generalStoreActiveCategory === 'goods' || generalStoreActiveCategory === 'all') renderGeneralStoreGoods(list, state);
    if (generalStoreActiveCategory === 'clothing' || generalStoreActiveCategory === 'all') renderGeneralStoreClothing(list);
    if (generalStoreActiveCategory === shippingCfg().store.categoryKey) renderGeneralStoreSell(list);
  }

  function debugSnapshot() {
    const state = activeShopState();
    return {
      mostRecentChange: 'Merchant sales refresh only the sold row and wallet, skip hidden Pack rendering, and keep immediate persistence.',
      lastSale,
      poolId: state.poolId,
      label: state.shop.label,
      mapId: currentMapId(),
      specialized: state.specialized,
      goods: goodsForShop(state).map(item => ({ key: item.key, name: item.name, price: item.price, qualityStars: configuredQualityStars(item), givesTool: item.givesTool || null, alchemyRecipeId: item.alchemyRecipeId || null })),
    };
  }

  window.GeneralStore = { init, render: renderGeneralStorePage, debugSnapshot, requestPool, requestPoolForSeller };
})();

// General Store is already loaded before game.js. Use that stable parser slot
// to load ShippingBoxConfig, then the separate world adapter, before game boot.
if (document.readyState === 'loading') {
  if (!window.ShippingBoxConfig) document.write('<script src="js/shipping-box-config.js?v=20261219haa3106f"></scr' + 'ipt>');
  if (!window.__shippingBoxWorldInstalled) document.write('<script src="js/shipping-box-world.js?v=20261105h93373ec"></scr' + 'ipt>');
}
