'use strict';

// The Shipping Box must take anything with a sale value (fish, meat, jerky,
// smoked/dried goods...), not only the crop table in BASE_PRICES.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const window = { addEventListener() {} };
const context = vm.createContext({
  window,
  document: { readyState: 'loading', addEventListener() {}, getElementById() { return null; } },
  console,
});
for (const file of ['shipping-box-config.js', 'shipping-panel.js']) {
  vm.runInContext(fs.readFileSync(`docs/js/${file}`, 'utf8'), context, { filename: file });
}

const BASE_PRICES = { redberries: 5 };
const ITEM_DEFS = {
  redberries: { label: 'Redberries', sellPrice: 5 },
  rawFish: { label: 'Fish', cat: 'material', sellPrice: 12 },
  garWolfMeatJerky: { label: 'Gar-wolf Meat Jerky', cat: 'processed', sellPrice: 20 },
  garWolfMeatSmoked: { label: 'Smoked Gar-wolf Meat', cat: 'processed', sellPrice: 18 },
  needlegrainSeeds: { label: 'Seeds', cat: 'seed', sellPrice: 0 },
  kurrayaLike: { label: 'No price' },
  masteryTablet: { label: 'Mastery Tablet', cat: 'material', sellPrice: 140 },
  techniqueScroll: { label: 'Technique Scroll', cat: 'material', sellPrice: 90 },
  brewedPotion: { label: 'Brewed Potion', cat: 'processed', sellPrice: 24 },
  boundRelic: { label: 'Bound Relic', cat: 'material', sellPrice: 120 },
  questReward: { label: 'Unique quest station', cat: 'furniture', sellPrice: 0 },
};
const panel = window.ShippingPanel;
const inventory = { masteryTablet: 2, techniqueScroll: 1, brewedPotion: 3, boundRelic: 1, questReward: 1, gold: 0 }; // Tests actual merchant transfers without a browser UI.
let savedSales = 0; // Counts merchant persistence calls after a valid sale.
panel.init({ ITEM_DEFS, BASE_PRICES, inventory, clampInventoryStack() {}, buildInventoryGrid() {}, refreshItemScroll() {}, saveMemberWorldData() { savedSales++; } });

assert.equal(panel.getShipPrice('redberries'), 5, 'crop table price still wins');
assert.equal(panel.getShipPrice('rawFish'), 12, 'raw fish ships at its own sellPrice');
assert.equal(panel.getShipPrice('garWolfMeatJerky'), 20, 'jerky ships');
assert.equal(panel.getShipPrice('garWolfMeatSmoked'), 18, 'smoked meat ships');
assert.equal(panel.getShipPrice('needlegrainSeeds'), undefined, 'zero-value items stay unshippable');
assert.equal(panel.getShipPrice('kurrayaLike'), undefined, 'items without a price stay unshippable');
assert.equal(panel.getShipPrice('missing'), undefined, 'unknown keys stay unshippable');
assert.equal(panel.canShipKey('rawFish'), true);
assert.equal(panel.canShipKey('needlegrainSeeds'), false);
const sellKeys = panel.getSellableInventory().map(item => item.key); // Both store and shipping use this price authority.
for (const key of ['masteryTablet', 'techniqueScroll', 'brewedPotion', 'boundRelic']) assert.ok(sellKeys.includes(key), key + ' is offered for resale');
assert.ok(!sellKeys.includes('questReward'), 'quest-only, zero-priced items stay protected');
const one = panel.sellInventoryAtStore('masteryTablet', 1); // Sell only one duplicate and retain the other for reading.
assert.equal(one.moved, 1);
assert.equal(one.earned, 140);
assert.equal(inventory.masteryTablet, 1);
assert.equal(inventory.gold, 140);
assert.equal(savedSales, 1);
assert.equal(panel.sellInventoryAtStore('questReward', 1).moved, 0, 'protected quest items cannot be sold');
assert.equal(inventory.questReward, 1);

  // Large catalog, repeated sales: no unrelated rarity quotes or hidden Pack rebuild.
  const priceCalls = [];
  const bigDefs = {
    a: { label: 'A', sellPrice: 7 }, b: { label: 'B', sellPrice: 9 },
    ...Object.fromEntries(Array.from({ length: 20000 }, (_, i) => ['unowned' + i, { sellPrice: 10 }])),
  };
  const bigPack = { a: 3, b: 5, gold: 0 };
  let packBuilds = 0, hudRefreshes = 0, saves = 0;
  window.ItemAcquisitionRarity = { sellPrice(key, price) { priceCalls.push(key); return price; } };
  panel.init({ ITEM_DEFS: bigDefs, BASE_PRICES: {}, inventory: bigPack,
    clampInventoryStack() {}, buildInventoryGrid() { packBuilds++; },
    refreshItemScroll() { hudRefreshes++; }, saveMemberWorldData() { saves++; return true; } });
  assert.equal(panel.getSellableInventory().length, 2);
  assert.equal(priceCalls.join(','), 'a,b', 'never evaluate scarcity for unowned items');
  priceCalls.length = 0;

  class SaleElement {
    constructor() { this.children = []; this.nodes = new Map(); this.classList = { toggle() {} }; this.dataset = {}; }
    set innerHTML(value) { this.html = value; this.children.forEach(child => { child.parentElement = null; }); this.children = []; this.nodes.clear(); }
    get innerHTML() { return this.html; }
    get childElementCount() { return this.children.length; }
    appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
    remove() { this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
    querySelector(selector) {
      if (!this.nodes.has(selector)) this.nodes.set(selector, new SaleElement());
      return this.nodes.get(selector);
    }
    addEventListener(type, handler) { this[type] = handler; }
  }
  const list = new SaleElement(), wallet = new SaleElement(), sellTab = new SaleElement();
  sellTab.dataset.generalStoreCat = 'sell';
  Object.assign(context.document, {
    getElementById(id) {
      return ({ generalStoreList: list, gsGoldDisplay: wallet, generalStoreSellStyles: {} })[id] || null;
    },
    querySelector() { return null; },
    querySelectorAll(selector) { return selector === '.general-store-tab' ? [sellTab] : []; },
    createElement() { return new SaleElement(); },
  });
  window.__shippingBoxWorldInstalled = true; // World bootstrap is outside this DOM fixture.
  vm.runInContext(fs.readFileSync('docs/js/general-store.js', 'utf8'), context, { filename: 'general-store.js' });
  window.GeneralStore.init({ inventory: bigPack, lootShopWorldState: () => ({}),
    getGeneralStoreCatalog: () => [], esc: String, showToast() {} });
  window.GeneralStore.render();
  sellTab.onclick();
  assert.equal(list.children.length, 2);
  assert.equal(priceCalls.join(','), 'a,b');
  const [rowA, rowB] = list.children;
  priceCalls.length = 0;
  rowA.querySelector('.gs-sell-one').click();
  assert.equal(bigPack.a, 2);
  assert.equal(bigPack.gold, 7);
  assert.equal(list.children[0], rowA, 'partial sales retain the sold row and its controls');
  assert.equal(list.children[1], rowB, 'unrelated rows retain identity');
  assert.ok(rowA.querySelector('.sh-price').textContent.includes('2 '));
  assert.ok(wallet.innerHTML.startsWith('7<'));
  assert.equal(priceCalls.join(','), 'a,a', 'one transaction quote and one remaining-stack quote');
  assert.equal(packBuilds, 0);
  assert.equal(hudRefreshes, 1);
  assert.equal(saves, 1);
  priceCalls.length = 0;
  rowA.querySelector('.gs-sell-stack').click();
  assert.equal(bigPack.a, 0);
  assert.equal(bigPack.gold, 21);
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0], rowB, 'stack sale removes only its own row');
  assert.equal(priceCalls.join(','), 'a', 'depleted row needs no remaining price quote');
  rowB.querySelector('.gs-sell-stack').click();
  assert.equal(bigPack.b, 0);
  assert.equal(bigPack.gold, 66);
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].className, 'gs-sell-empty');
  assert.ok(wallet.innerHTML.startsWith('66<'));
  assert.equal(packBuilds, 0);
  assert.equal(hudRefreshes, 3);
  assert.equal(saves, 3);
  assert.equal(window.GeneralStore.debugSnapshot().lastSale.moved, 5);
  // Shared API retains normal Pack refresh for other callers.
  bigPack.a = 1;
  assert.equal(panel.sellInventoryAtStore('a', 1).earned, 7);
  assert.equal(packBuilds, 1);
  assert.equal(saves, 4);
  // A stale detached control must not sell newly acquired items after a list rebuild.
  bigPack.a = 3;
  rowA.querySelector('.gs-sell-one').click();
  assert.equal(bigPack.a, 3);
  assert.equal(saves, 4);
  // A still-visible stale row is reconciled even when the inventory changed externally.
  window.GeneralStore.render();
  const staleRow = list.children[0];
  bigPack.a = 0;
  staleRow.querySelector('.gs-sell-stack').click();
  assert.equal(list.children[0].className, 'gs-sell-empty');
  assert.equal(saves, 4);
  assert.equal(window.GeneralStore.debugSnapshot().lastSale.saveFailed, false);
  assert.equal(typeof window.GeneralStore.debugSnapshot().lastSale.saveMs, 'number');


  // Run the actual quality and hide owners, not stubs, with a Town Value multiplier.
  window.HobunjiCookingData = { items: {}, recipes: [], categoryLabels: {}, itemNameTokenOverrides: {},
    processingTiers: {}, effectLabels: {}, effectPrefixVariants: {}, identityNameRules: {} };
  function fakeCookingElement() {
    return { classList: { add() {}, remove() {}, contains() { return false; } },
      setAttribute() {}, addEventListener() {}, appendChild() {}, querySelector() { return fakeCookingElement(); },
      querySelectorAll() { return []; }, focus() {} };
  }
  const cookingDocument = { getElementById() { return null; }, querySelector() { return null; },
    addEventListener() {}, createElement: fakeCookingElement, body: { appendChild() {} } };
  const cookingContext = vm.createContext({ window, document: cookingDocument, performance: { now: () => 0 }, console });
  vm.runInContext(fs.readFileSync('docs/js/cooking-system.js', 'utf8'), cookingContext);
  vm.runInContext(fs.readFileSync('docs/js/animal-hides.js', 'utf8'), cookingContext);
  const mixed = { berries: 5, garWolfHide: 3, gold: 0 };
  const mixedDefs = { berries: { label: 'Berries', sellPrice: 20, cookingDefaultStars: 3 },
    garWolfHide: { label: 'Hide', sellPrice: 26 } };
  const clamp = key => { if (mixed[key] <= 0) delete mixed[key]; };
  const Cooking = window.CookingSystem, Hides = window.AnimalHides;
  Cooking.init({ inventory: mixed, ITEM_DEFS: mixedDefs, clampInventoryStack: clamp, inventoryItems: [] });
  Cooking.recordItemQuality('berries', 2, 2);
  Cooking.recordItemQuality('berries', 5, 3);
  Hides.restore({ pack: { garWolfHide: [{ itemKey: 'garWolfHide', sellPrice: 117 },
    { itemKey: 'garWolfHide', sellPrice: 26 }] } }, mixed);
  window.TownMine = { applySaleBonus: amount => Math.round(amount * 1.15) };
  const receipts = []; // Verify saves capture both the payment and the mutated provenance.
  panel.init({ inventory: mixed, ITEM_DEFS: mixedDefs, BASE_PRICES: {}, clampInventoryStack: clamp,
    buildInventoryGrid() { throw new Error('hidden Pack was rebuilt'); }, refreshItemScroll() {},
    saveMemberWorldData() { receipts.push({ gold: mixed.gold, berries: mixed.berries,
      hides: Hides.serialize().pack.garWolfHide?.length || 0 }); return true; } });
  assert.equal(panel.getSellableInventory('garWolfHide')[0].totalPrice, Math.round(169 * 1.15));
  assert.equal(panel.sellInventoryAtStore('berries', 1, { refreshPack: false }).earned, 20);
  assert.equal(Cooking.availableQualityEntries('berries').find(group => group.stars === 5).count, 3);
  assert.equal(panel.sellInventoryAtStore('berries', 'stack', { refreshPack: false }).earned, 130);
  assert.equal(mixed.berries, undefined);
  assert.equal(panel.sellInventoryAtStore('garWolfHide', 1, { refreshPack: false }).earned, 30);
  assert.equal(Hides.serialize().pack.garWolfHide.length, 2, 'generic tied cheapest hide sells before recorded specimen');
  assert.equal(panel.getSellableInventory('garWolfHide')[0].totalPrice, Math.round(143 * 1.15));
  assert.equal(panel.sellInventoryAtStore('garWolfHide', 'stack', { refreshPack: false }).earned, 164);
  assert.equal(mixed.garWolfHide, undefined);
  assert.equal(Hides.serialize().pack.garWolfHide, undefined);
  assert.equal(mixed.gold, 344);
  assert.equal(receipts.length, 4);
  assert.equal(receipts[0].berries, 4);
  assert.equal(receipts[3].gold, mixed.gold);
  assert.equal(receipts[3].hides, 0);

console.log('shipping box item pricing ok');
