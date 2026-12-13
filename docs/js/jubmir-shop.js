(() => {
  'use strict';

  // Jubmir the traveling trader — daily hound eggs plus one copy of each combat
  // manual, world-scoped (one shared stock record per day, like a real trader
  // visiting the whole village rather than per-character copies).
  // Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern as its shop-panel siblings (js/bounty-board.js,
  // js/procedural-tasks.js). _tothalWorldId and _shopStock stay behind in
  // game.js on purpose — both are shared across every save-scoped shop and
  // loot-pool system, not owned by Jubmir alone — and come in through deps.
  let deps = null;
  let stagedStock = null; // Only during an atomic purchase; captured into the same world as the member inventory.
  function init(injectedDeps) { deps = injectedDeps; }
  function captureStagedStock(world) {
    if (!stagedStock) return;
    if (world.id !== stagedStock.worldId) throw new Error('Jubmir stock world changed during purchase');
    world.jubmirStock = stagedStock.stock;
  }

  function _loadJubmirStock() {
    const worldId = deps.tothalWorldId();
    if (!worldId) return null;
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      return (meta?.worlds || []).find(w => w.id === worldId)?.jubmirStock ?? null;
    } catch { return null; }
  }

  function _saveJubmirStock(stock) {
    const worldId = deps.tothalWorldId();
    if (!worldId) return;
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      const world = (meta?.worlds || []).find(w => w.id === worldId);
      if (!world) return;
      world.jubmirStock = stock;
      localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
    } catch {}
  }

  // The egg and every specific combat manual come from the same authored
  // Jubmir goods pool. The fallback only keeps the historical egg available
  // while shop-stock.json is still loading.
  function _jubmirGoods() {
    const goods = deps.getShopStock().jubmirWares?.goods; // Used as the authoritative visible stock list for this visit day.
    return Array.isArray(goods) && goods.length ? goods : [_jubmirEggEntry()];
  }
  function _jubmirEggEntry() {
    return (deps.getShopStock().jubmirWares?.goods || []).find(e => e.key === 'dabinggiHoundEgg') || {
      key: 'dabinggiHoundEgg', icon: '🥚', name: 'Dabinggi-hound Egg',
      desc: "A rare, non-native find. Matches Jubmir's hounds; two or three restocked daily.",
      price: 200, givesGenotype: 'dabinggi-hound', restockDays: 1, maxPerRestock: 3,
    };
  }

  // Jubmir's authored hounds share a genotype; one daily batch of two or three.
  // Preserve purchase counts from both legacy stock shapes.
  function getJubmirStock() {
    let stock = _loadJubmirStock();
    if (!stock || stock.day !== deps.calendar.day) {
      stock = { day: deps.calendar.day, purchasedByKey: {} };
    }
    if (!stock.eggQuantity || !stock.eggGenotype || !stock.purchasedByKey) {
      stock.purchasedByKey ||= stock.purchased ? { dabinggiHoundEgg: 1 } : {};
      stock.eggQuantity ||= 2 + Math.floor(Math.random() * 2); // Fixed for this visit, not per shop open.
      stock.eggGenotype = window.JubmirDabinggiHounds?.makeJubmirHoundGenotype?.() || null;
      _saveJubmirStock(stock);
    }
    return stock;
  }

  function stockCap(entry, stock) {
    return entry.key === 'dabinggiHoundEgg' ? (stock.eggGenotype ? stock.eggQuantity : 0) : Math.max(1, Number(entry.maxPerRestock) || 1);
  }

  function purchaseLimit(entry, stock = getJubmirStock()) {
    const remaining = Math.max(0, stockCap(entry, stock) - (Number(stock.purchasedByKey[entry.key]) || 0));
    return window.ShopQuantity.max(deps.inventory, { price: entry.price, grants: { [entry.key]: 1 },
      limit: entry.abilityId || entry.givesGenotype ? Math.min(remaining, 1) : remaining });
  }

  function buyJubmirGood(entry, quantity = 1) {
    const stock = getJubmirStock();
    const purchased = Number(stock.purchasedByKey[entry.key]) || 0; // Used to enforce this goods entry's authored daily stock cap.
    const maxPerRestock = stockCap(entry, stock); // Used as the maximum copies Jubmir carries today.
    if (purchased >= maxPerRestock) { deps.showToast("Jubmir's sold out of that for today.", false); return; }
    if (entry.abilityId && window.TechniqueScrolls?.isUnlocked?.(entry.abilityId)) { deps.showToast(`${entry.name}: you already know that technique.`, false); return; }
    const gold = deps.inventory.gold || 0;
    if (!window.ShopQuantity.valid(quantity, purchaseLimit(entry, stock))) { deps.showToast('Not enough ganang, stock or inventory space.', false); return; }
    const owned = deps.inventory[entry.key] || 0;
    const lineage = window.LivestockItemGenotypePersistence;
    if (entry.givesGenotype && (!stock.eggGenotype || typeof lineage?.commitAcquisition !== 'function')) {
      deps.showToast('Egg lineage is not ready yet.', false);
      return;
    }
    deps.inventory[entry.key] = owned + quantity;
    deps.inventory.gold = gold - entry.price * quantity;
    stock.purchasedByKey[entry.key] = purchased + quantity;
    if (entry.givesGenotype) {
      let committed = false;
      try {
        stagedStock = { worldId: deps.tothalWorldId(), stock };
        committed = lineage.commitAcquisition(entry.key, stock.eggGenotype, () => deps.saveMemberWorldData()) === true;
      } finally { stagedStock = null; }
      if (!committed) {
        deps.inventory[entry.key] = owned;
        deps.inventory.gold = gold;
        stock.purchasedByKey[entry.key] = purchased;
        deps.showToast('Could not save that egg purchase. Try again.', false);
        return;
      }
    } else _saveJubmirStock(stock);
    deps.showToast(`Bought ${quantity}× ${entry.name} from Jubmir!`, true);
    renderJubmirShopPage();
    deps.buildInventoryGrid();
    if (!entry.givesGenotype) deps.saveMemberWorldData(); // Egg acquisition already committed the complete snapshot.
  }

  function renderJubmirShopPage() {
    const goldEl = document.getElementById('jmGoldDisplay');
    if (goldEl) goldEl.innerHTML = `${deps.inventory.gold || 0}<span class="wallet-unit">g</span>`;
    const list = document.getElementById('jubmirShopList');
    if (!list) return;
    list.innerHTML = '';
    const stock = getJubmirStock();
    for (const entry of _jubmirGoods()) {
      if (!window.ConditionRegistry.entryEligible(entry, deps.lootShopWorldState())) continue;
      const purchased = Number(stock.purchasedByKey[entry.key]) || 0; // Used to render this entry's remaining daily stock.
      const waiting = !!entry.givesGenotype && !stock.eggGenotype; // A late feature load is not sold-out stock.
      const soldOut = purchased >= stockCap(entry, stock); // Used to disable a depleted goods row.
      const learned = !!entry.abilityId && !!window.TechniqueScrolls?.isUnlocked?.(entry.abilityId); // Used to avoid selling a manual whose only purpose is already fulfilled.
      if (entry.abilityId) window.TechniqueScrolls?.ensureManualItemDef?.(entry.abilityId);
      const row = document.createElement('div');
      row.className = 'shop-row';
      row.innerHTML = `
        <div class="sh-icon">${entry.icon || '📦'}</div>
        <div class="sh-info">
          <div class="sh-name">${deps.esc(entry.name)}</div>
          <div class="sh-desc">${learned ? 'Already learned.' : waiting ? 'Egg lineage is still loading. Reopen the shop shortly.' : soldOut ? 'Sold out — Jubmir will have more tomorrow.' : deps.esc(entry.desc || '')}${entry.givesGenotype && !soldOut ? ` In stock: ${stockCap(entry, stock) - purchased}` : ''}</div>
          <div class="sh-price">${entry.price}g</div>
        </div>
        <button class="shop-buy-btn" ${soldOut || learned ? 'disabled' : ''}>${learned ? 'Learned' : waiting ? 'Loading' : soldOut ? 'Sold Out' : 'Buy'}</button>
      `;
      if (!soldOut && !learned) window.ShopQuantity.attach(row.querySelector('button'), {
        maximum: () => purchaseLimit(entry, stock), price: entry.price, showControls: !entry.abilityId && !entry.givesGenotype && Number(entry.maxPerRestock) > 1,
        purchase: quantity => buyJubmirGood(entry, quantity) });
      list.appendChild(row);
    }
  }

  window.JubmirShop = {
    init,
    render: renderJubmirShopPage,
    getStock: getJubmirStock,
    captureStagedStock,
  };
})();
