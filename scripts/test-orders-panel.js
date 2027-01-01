'use strict';
// Orders tab lifecycle: unread letter -> read letter -> accepted active order. No Completed tab.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');

const index = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8');
const pack = index.indexOf('id="invTabPack"'), orders = index.indexOf('id="invTabOrders"'), gear = index.indexOf('id="invTabGear"');
assert.ok(pack > 0 && orders > pack && gear > orders, 'Orders tab sits between Pack and Gear');
for (const sub of ['active', 'unread', 'read']) assert.ok(index.includes(`data-ord-subtab="${sub}"`), sub + ' subtab exists');
assert.ok(!index.includes('data-ord-subtab="completed"'), 'no Completed subtab');

let mailLetters = [
  { id: 'trade-order-1', title: 'Order letter', from: 'Jubmir', read: false },
  { id: 'story-1', title: 'Story letter', from: 'Someone', read: true },
];
let openOffers = [{ id: 'offer1', letterId: 'trade-order-1', container: 'barrel' }];
const records = {
  q1: { status: 'available', progress: { kind: 'request', npcName: 'Banubu', items: [{ itemKey: 'milk', qty: 3 }], rewardGold: 50, deadlineDay: 4 } },
  q2: { status: 'available', progress: { kind: 'story', title: 'Story' } },
  q3: { status: 'offered', progress: { kind: 'favor', npcName: 'Pending' } },
}; // Mutable live save snapshot used to exercise refreshes.
const containers = [{ id: 'b1', title: 'Barrel of milk', container: 'barrel', desc: 'Fill it', pointId: 'depot', ready: false }];
const window = {
  MailDelivery: { letters: () => mailLetters },
  TradeBarrels: { openOffers: () => openOffers },
  BurdenDeliveries: { listed: () => containers, directions: () => 'Harugasirri Depot' },
  QuestProgressStore: { snapshot: () => records },
  ProceduralTasks: { rewardPreview: () => ({ gold: 100, favor: 2, onTime: true }) },
  NpcCraftingCommissionDelivery: { requirementText: () => 'Light patterned scarf for Jubmir. Primary: green.', isReady: () => true },
  NpcCraftingCommissionGenerator: { rewardQuote: () => ({ gold: 120, favor: 6, motes: 2 }) },
  BountyBoard: { RANK_LABELS: ['Outlaw'], markers: new Map([['q5', true]]) },
};
const handlers = new Map(); // Captures both delegated pointer clicks and controller previews.
const bodyClasses = new Set(); // Real pulse class is derived from visible unread entries.
const body = { classList: { contains: name => bodyClasses.has(name), toggle: (name, enabled) => enabled ? bodyClasses.add(name) : bodyClasses.delete(name) } };
let markup = '', rowWrites = 0, rowButtons = [], focusedId = null;
const listNode = {
  get innerHTML() { return markup; },
  set innerHTML(value) {
    markup = value; rowWrites++;
    rowButtons = Array.from(value.matchAll(/data-ord-select="([^"]+)"/g), match => {
      const attrs = new Map();
      return { dataset: { ordSelect: match[1] }, getAttribute: name => attrs.get(name) || null,
        setAttribute: (name, val) => attrs.set(name, val), focus: () => { focusedId = match[1]; } };
    });
  },
  querySelectorAll: () => rowButtons,
}; // Preserves row identity and counts rebuilds, like the actual list's innerHTML boundary.
const nodes = {
  invOrdersSection: { dataset: {}, addEventListener: (name, fn) => handlers.set(name, fn) },
  invOrdersList: listNode,
  invOrdersBadge: { textContent: '', hidden: true },
  invOrdersDetail: { innerHTML: '', scrollTop: 0 },
};
const context = { window, document: { readyState: 'complete', body, getElementById: id => nodes[id] || rowButtons.find(button => id === 'ord-select-' + button.dataset.ordSelect) || null, querySelectorAll: () => [], addEventListener() {} }, console, setTimeout: fn => fn() };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'docs/js/orders-panel.js'), 'utf8'), context);
const panel = window.OrdersPanel;
assert.equal(panel.unreadLetters().length, 1, 'order starts as an unread letter');
assert.equal(nodes.invOrdersBadge.textContent, '1');
assert.ok(bodyClasses.has('mail-unread-present'));
assert.equal(panel.readLetters()[0].id, 'story-1');
mailLetters[0].read = true;
assert.equal(panel.unreadLetters().length, 0, 'reading moves it to Read');
assert.equal(panel.readLetters().length, 2);
panel.render();
assert.equal(nodes.invOrdersBadge.hidden, true);
assert.ok(!bodyClasses.has('mail-unread-present'));
openOffers = []; // Accepted: the letter became an active order.
assert.equal(panel.letters().length, 1, 'accepted order letter leaves the letter lists');
assert.equal(panel.activeOrders()[0].title, 'Barrel of milk', 'accepted order shows under Active');
assert.equal(panel.activeOrders().map(order => order.id).join(','), 'b1,q1',
  'Active includes accepted requests, excludes story quests and unaccepted offers');

// Real producer shapes: commissions have no items; bounties have a captain/zone;
// barrels outrank crates even if the crate was accepted first.
containers.unshift({ id: 'crate', title: 'Crate of tools', container: 'crate' });
records.q4 = { status: 'available', progress: { kind: 'favor', npcName: 'Kzubug', commission: { type: 'clothing', articleLabel: 'Scarf' }, items: [] } };
records.q5 = { status: 'available', progress: { kind: 'bounty', captainName: 'Red Claw', zoneId: 'forest', tier: 0, rewardGold: 90 } };
records.q6 = { status: 'available', progress: { kind: 'delivery', title: 'Tea for the Chief', pointId: 'depot', need: 3, done: 1, reward: { gold: 250, items: { milk: 5 } } } };
records.q7 = { status: 'available', progress: { kind: 'request', hidden: true, items: [] } };
const inventory = { milk: 2 };
panel.bindDeps({ ITEM_DEFS: { milk: { label: 'Moot Milk' } }, WMAP_ZONE_LABELS: { forest: 'Cloud Forest' }, inventory });
assert.equal(panel.activeOrders().map(order => order.id).join(','), 'b1,crate,q1,q4,q5,q6');
const byId = id => panel.activeOrders().find(order => order.id === id);
assert.equal(byId('q1').title, '3× Moot Milk');
assert.match(byId('q1').detail, /have 2/);
assert.match(byId('q1').detail, /100g \+ 2 Favor/);
assert.match(byId('q1').detail, /day 4/);
assert.equal(byId('q1').ready, false);
inventory.milk = 3;
assert.equal(byId('q1').ready, true);
assert.equal(byId('q4').title, 'Craft: Scarf');
assert.match(byId('q4').detail, /Primary: green/);
assert.match(byId('q4').detail, /2 Motes of Craft/);
assert.equal(byId('q4').ready, true);
assert.match(byId('q5').detail, /Defeat Red Claw in Cloud Forest/);
assert.match(byId('q5').detail, /marked on the map/);
assert.match(byId('q6').detail, /1\/3 delivered/);
assert.match(byId('q6').detail, /250g \+ 5× Moot Milk/);
assert.match(byId('b1').detail, /Harugasirri Depot/);
records.bad = { status: 'available', progress: { kind: 'favor', npcName: 'Broken legacy commission', commission: { type: 'clothing' } } };
const requirementText = window.NpcCraftingCommissionDelivery.requirementText;
window.NpcCraftingCommissionDelivery.requirementText = task => { if (task.id === 'bad') throw new Error('invalid saved requirements'); return requirementText(task); };
assert.equal(byId('bad').ready, false);
assert.equal(byId('bad').subtitle, 'Order details unavailable');
assert.equal(byId('q1').title, '3× Moot Milk', 'a malformed legacy record does not suppress valid orders');
delete records.bad;
window.NpcCraftingCommissionDelivery.requirementText = requirementText;

panel.render();
assert.match(nodes.invOrdersDetail.innerHTML, /Barrel of milk/);
const press = (kind, id) => handlers.get('click')({ target: { closest: selector => selector === `[data-ord-${kind}]` ? { dataset: { ['ord' + kind[0].toUpperCase() + kind.slice(1)]: id } } : null } });
const writesBeforeFocus = rowWrites;
const focus = id => handlers.get('hobunji-controller-focus')({ target: { closest: selector => selector === '[data-ord-select]' ? rowButtons.find(button => button.dataset.ordSelect === id) : null } });
focus('q4');
assert.match(nodes.invOrdersDetail.innerHTML, /Primary: green/);
assert.equal(rowWrites, writesBeforeFocus, 'controller navigation updates only selection and sidebar, not the row DOM');
assert.equal(rowButtons.find(button => button.dataset.ordSelect === 'q4').getAttribute('aria-pressed'), 'true');
assert.equal(rowButtons.find(button => button.dataset.ordSelect === 'b1').getAttribute('aria-pressed'), 'false');
press('select', 'q1');
assert.match(nodes.invOrdersDetail.innerHTML, /Moot Milk/);
press('select', 'q4');
assert.equal(rowWrites, writesBeforeFocus, 'pointer selection also preserves row identity');
panel.render();
assert.equal(panel.debugSnapshot().selectedId, 'q4', 'selection survives refresh');
records.q4.status = 'completed';
panel.render();
assert.equal(panel.debugSnapshot().selectedId, 'b1', 'removed selection falls back to first active entry');
assert.equal(panel.focusSelection(), true);
assert.equal(focusedId, 'b1');
mailLetters = [
  { id: 'story-2', title: 'Story', from: 'Someone', body: 'Other mail', read: false },
  { id: 'trade-order-2', title: 'Crate order', from: 'Jubmir', body: 'Tools', read: false },
  { id: 'trade-order-3', title: 'Barrel order', from: 'Jubmir', body: 'Milk & fish', read: false },
];
openOffers = [
  { id: 'crateOffer', letterId: 'trade-order-2', container: 'crate' },
  { id: 'barrelOffer', letterId: 'trade-order-3', container: 'barrel', amount: 25, expires: 10 },
];
panel.setSubtab('unread');
assert.equal(panel.unreadLetters()[0].id, 'trade-order-3');
assert.match(nodes.invOrdersDetail.innerHTML, /Milk &amp; fish/);
assert.match(nodes.invOrdersDetail.innerHTML, /25 per barrel/);
assert.match(nodes.invOrdersDetail.innerHTML, /Accept by day 10/);
assert.equal(nodes.invOrdersBadge.textContent, '3');
assert.match(nodes.invOrdersDetail.innerHTML, /data-ord-accept="barrelOffer"/);
press('select', 'story-2');
assert.match(nodes.invOrdersDetail.innerHTML, /Other mail/);
assert.doesNotMatch(nodes.invOrdersDetail.innerHTML, /data-ord-accept/);
window.MailDelivery.open = id => { mailLetters.find(letter => letter.id === id).read = true; };
press('letter', 'story-2');
assert.equal(panel.readLetters()[0].id, 'story-2');
press('select', 'trade-order-3');
window.TradeBarrels.accept = id => { assert.equal(id, 'barrelOffer'); openOffers = openOffers.filter(offer => offer.id !== id); return { ok: true }; };
press('accept', 'barrelOffer');
assert.equal(panel.debugSnapshot().subtab, 'active');
assert.ok(!panel.letters().some(letter => letter.id === 'trade-order-3'));
assert.equal(nodes.invOrdersBadge.textContent, '1');
openOffers = []; // Expired crate: saved letter remains unread but must not pulse.
panel.render();
assert.equal(nodes.invOrdersBadge.hidden, true);
assert.ok(!bodyClasses.has('mail-unread-present'), 'expired/accepted unread letters cannot keep the mail pulse alive');
mailLetters.push({ id: 'trade-order-4', title: 'Barrel order', from: 'Jubmir', read: true });
mailLetters.push({ id: 'trade-order-5', title: 'Crate order', from: 'Jubmir', read: true });
openOffers = [{ id: 'crateRead', letterId: 'trade-order-5', container: 'crate' }, { id: 'barrelRead', letterId: 'trade-order-4', container: 'barrel' }];
assert.equal(panel.readLetters()[0].id, 'trade-order-4', 'read barrel offers outrank other letters too');
assert.ok(index.includes('id="invOrdersDetail"'), 'selected entry has a dedicated sidebar');

const keyItems = fs.readFileSync(path.join(root, 'docs/js/key-item-system.js'), 'utf8');
assert.ok(keyItems.includes("!definition.id.startsWith('mail:')"), 'letters no longer render in Key Items');
console.log('orders panel: lifecycle and tab structure ok');
