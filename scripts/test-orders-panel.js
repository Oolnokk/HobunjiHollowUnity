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
let openOffers = [{ id: 'offer1', letterId: 'trade-order-1' }];
const window = {
  MailDelivery: { letters: () => mailLetters },
  TradeBarrels: { openOffers: () => openOffers },
  BurdenDeliveries: { listed: () => [{ id: 'b1', title: 'Barrel of milk', desc: 'Fill it', ready: false }] },
  QuestProgressStore: { snapshot: () => ({
    q1: { status: 'available', progress: { kind: 'request', npcName: 'Banubu', items: [{ itemKey: 'milk', qty: 3 }], rewardGold: 50 } },
    q2: { status: 'available', progress: { kind: 'story', title: 'Story' } },
    q3: { status: 'offered', progress: { kind: 'favor', npcName: 'Pending' } },
  }) },
};
const context = { window, document: { readyState: 'complete', getElementById: () => null, querySelectorAll: () => [], addEventListener() {} }, console };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'docs/js/orders-panel.js'), 'utf8'), context);
const panel = window.OrdersPanel;
assert.equal(panel.unreadLetters().length, 1, 'order starts as an unread letter');
assert.equal(panel.readLetters()[0].id, 'story-1');
mailLetters[0].read = true;
assert.equal(panel.unreadLetters().length, 0, 'reading moves it to Read');
assert.equal(panel.readLetters().length, 2);
openOffers = []; // Accepted: the letter became an active order.
assert.equal(panel.letters().length, 1, 'accepted order letter leaves the letter lists');
assert.equal(panel.activeOrders()[0].title, 'Barrel of milk', 'accepted order shows under Active');
assert.equal(panel.activeOrders().map(order => order.id).join(','), 'b1,q1',
  'Active includes accepted requests, excludes story quests and unaccepted offers');

const keyItems = fs.readFileSync(path.join(root, 'docs/js/key-item-system.js'), 'utf8');
assert.ok(keyItems.includes("!definition.id.startsWith('mail:')"), 'letters no longer render in Key Items');
console.log('orders panel: lifecycle and tab structure ok');
