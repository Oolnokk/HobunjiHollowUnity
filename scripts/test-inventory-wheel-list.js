#!/usr/bin/env node
'use strict';
// Runs js/inventory-wheel-list.js (the item wheel's list, extracted from game.js): a valid list is reused across
// frames without re-running the eligibility checks, and is rebuilt when the owned keys, a definition, the catalog,
// the held item or the eligibility provider change, when REFRESH_MS has passed, and every frame with the
// cross-frame reuse switched off. Also checks game.js delegates to it and index.html loads it first.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let clock = 0;
const eligibilityCalls = [];
const win = { ItemProcessing: { isWheelEligible: key => { eligibilityCalls.push(key); return !key.startsWith('mat'); } } };
win.window = win;
vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs/js/inventory-wheel-list.js'), 'utf8'),
  vm.createContext({ window: win, performance: { now: () => clock }, Map, Object }), { filename: 'inventory-wheel-list.js' });
const W = win.InventoryWheelList;

const ITEM_DEFS = { seedA: { icon: 'a', label: 'Seed A' }, foodB: { icon: 'b', label: 'Food B' }, matC: { icon: 'c', label: 'Mat C' } };
const inventory = { gold: 50, seedA: 2, foodB: 1, matC: 5 };
const inventoryItems = [{ key: 'seedA', label: 'SEED A' }, { key: 'foodB', label: 'FOOD B' }];
let held = null, frame = 1;
W.init({ inventory, ITEM_DEFS, inventoryItems, getInventoryStackKeys: () => Object.keys(inventory).filter(k => k !== 'gold' && (inventory[k] || 0) > 0),
  getManualHeldItem: () => held, getFrameSerial: () => frame });
const keysOf = list => list.map(item => item.key);
const builds = () => W.snapshot().builds;

let list = W.getStackItems();
assert.deepEqual(keysOf(list), ['seedA', 'foodB'], 'owned, wheel-eligible stacks; gold and ineligible items left out');
assert.equal(list[0], inventoryItems[0], 'catalog entries are returned as is');
assert.equal(builds(), 1);
assert.equal(eligibilityCalls.length, 3);

// Next frames, nothing changed: reused without a single eligibility check.
for (let i = 0; i < 5; i++) { frame++; clock += 16; assert.equal(W.getStackItems(), list, 'same list object across frames'); }
assert.equal(builds(), 1, 'no rebuild while every input is unchanged');
assert.equal(eligibilityCalls.length, 3, 'and no eligibility checks');
assert.equal(W.snapshot().crossFrameReuses, 5);

// A count change that keeps the item owned does not change the list.
inventory.seedA = 1; frame++; clock += 16;
assert.equal(W.getStackItems(), list);
// Each input that can change the list rebuilds it at once.
const rebuildsOn = (label, change, undo) => {
  const before = builds(); change(); frame++; clock += 16;
  const next = W.getStackItems();
  assert.equal(builds(), before + 1, label + ' rebuilds the list');
  undo?.(); frame++; clock += 16; W.getStackItems();
  return next;
};
assert.deepEqual(keysOf(rebuildsOn('a newly owned item', () => { ITEM_DEFS.seedD = { icon: 'd', label: 'Seed D' }; inventory.seedD = 1; }, null)), ['seedA', 'foodB', 'seedD']);
assert.equal(W.getStackItems().find(item => item.key === 'seedD').label, 'SEED D', 'an item missing from the catalog gets a generated entry');
rebuildsOn('the last of an item used up', () => { inventory.foodB = 0; }, () => { inventory.foodB = 1; });
rebuildsOn('a replaced definition', () => { ITEM_DEFS.seedA = { ...ITEM_DEFS.seedA }; }, null);
rebuildsOn('a catalog change', () => { inventoryItems.push({ key: 'matC', label: 'MAT C' }); }, null);
rebuildsOn('a new manually held item', () => { held = { kind: 'clothing', uid: 1 }; }, null);
const provider = win.ItemProcessing.isWheelEligible;
rebuildsOn('a replaced eligibility provider', () => { win.ItemProcessing.isWheelEligible = key => provider(key); }, null);

// The safety refresh: after REFRESH_MS the eligibility answers are rechecked a few per frame, without a rebuild...
let before = builds();
for (let i = 0; i < 8; i++) { inventory['matX' + i] = 1; ITEM_DEFS['matX' + i] = { icon: 'x', label: 'Mat X' + i }; }
frame++; W.getStackItems();
assert.equal(builds(), ++before);
frame++; clock += W.REFRESH_MS + 1;
let asked = eligibilityCalls.length;
W.getStackItems(); W.getStackItems();
assert.equal(eligibilityCalls.length, asked + 4, 'one bounded slice per frame');
for (let i = 0; i < 5; i++) { frame++; clock += 16; W.getStackItems(); }
assert.equal(eligibilityCalls.length, asked + Object.keys(inventory).length - 1, 'every owned item asked once, then rest');
assert.equal(builds(), before, 'unchanged answers rebuild nothing');
// ...and a changed answer (late-loaded data) rebuilds it.
let lateLoaded = false;
win.ItemProcessing.isWheelEligible = key => (key === 'matX7' && lateLoaded) || provider(key);
frame++; W.getStackItems(); before = builds(); lateLoaded = true;
clock += W.REFRESH_MS + 1;
for (let i = 0; i < 5; i++) { frame++; clock += 16; W.getStackItems(); }
assert.equal(builds(), before + 1, 'a changed eligibility answer rebuilds the list');
assert.ok(keysOf(W.getStackItems()).includes('matX7'));
// A label edited in place is picked up by the rare full rebuild.
before = builds(); frame++; clock += W.REBUILD_MS + 1; W.getStackItems();
assert.equal(builds(), before + 1, 'rebuilt once REBUILD_MS has passed');

// Within one frame the list is always reused (several consumers read it per frame).
before = builds(); frame++; clock += W.REBUILD_MS + 1;
W.getStackItems(); W.getStackItems(); W.getStackItems();
assert.equal(builds(), before + 1, 'one build per frame at most');

// Off (Settings / benchmark A/B): rebuilt every frame, as before.
assert.equal(W.setCrossFrameEnabled(false), false);
before = builds();
for (let i = 0; i < 3; i++) { frame++; clock += 16; W.getStackItems(); W.getStackItems(); }
assert.equal(builds(), before + 3, 'per-frame rebuild with cross-frame reuse off');
W.setCrossFrameEnabled(true);

// Revision-backed callers need no inventory enumeration on a hot read; unknown
// definitions are still discovered and add/remove operations invalidate within a frame.
let revision = 0, enumerations = 0;
const raw = { seedA: 2, unknown: 3, gold: 1 };
const tracked = new Proxy(raw, {
  ownKeys(target) { enumerations++; return Reflect.ownKeys(target); },
  set(target,key,value) { if ((target[key]>0)!==(value>0)) revision++; target[key]=value; return true; },
  deleteProperty(target,key) { if (target[key]>0) revision++; return Reflect.deleteProperty(target,key); },
});
W.init({inventory:tracked,ITEM_DEFS,inventoryItems,getInventoryStackKeys:()=>Object.keys(tracked).filter(k=>k!=='gold'&&ITEM_DEFS[k]&&tracked[k]>0),
  getManualHeldItem:()=>null,getFrameSerial:()=>frame,getMembershipRevision:()=>revision});
let cached=W.getStackItems(), enumerated=enumerations;
tracked.seedA=4;
assert.equal(W.getStackItems(),cached);
assert.equal(enumerations,enumerated,'count-only changes do not enumerate the proxy');
ITEM_DEFS.unknown={icon:'u',label:'Unknown'};
assert.ok(keysOf(W.getStackItems()).includes('unknown'),'late definition is visible within the same frame');
delete tracked.seedA;
assert.ok(!keysOf(W.getStackItems()).includes('seedA'),'same-frame deletion invalidates');
tracked.seedA=1;
assert.ok(keysOf(W.getStackItems()).includes('seedA'),'same-frame addition invalidates');
revision=NaN;
raw.seedA=0;
assert.ok(!keysOf(W.getStackItems()).includes('seedA'),'untrackable accessors retain live enumeration fallback');
// Wiring: game.js's delegation and init(deps) are executed by test-gorkunash-frame-costs.js; index.html loads it first.
const html = fs.readFileSync(path.join(__dirname, '../docs/index.html'), 'utf8');
assert.ok(html.indexOf('js/inventory-wheel-list.js?v=') > 0 && html.indexOf('js/inventory-wheel-list.js?v=') < html.indexOf('game.js?v='), 'loaded before game.js');
console.log('inventory wheel list: reused across frames, rebuilt on owned keys/definitions/catalog/held item/provider change, safety refresh, per-frame when off');
