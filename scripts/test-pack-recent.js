'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/game.js','utf8'); // Exercises the production history owner and category filter.
const start = source.indexOf('      function createPackRecent() {');
const end = source.indexOf('      window.PackRecent = createPackRecent();',start);
assert(start >= 0 && end > start);
const createPackRecent = vm.runInNewContext(source.slice(start,end) + '\ncreatePackRecent');
const recent = createPackRecent(); // Simulates one world member.
const old = {uid:'old',label:'Old coat'}, fresh = {uid:'fresh',label:'New coat'};
recent.restore([], [old]);
recent.observeClothing([old]);
assert.equal(recent.has('clothing','old'), false, 'Existing saves are not marked newly acquired');
recent.record('item','ore');
recent.record('item','gold');
recent.observeClothing([old,fresh]);
recent.record('item','wood');
recent.record('item','ore');
assert.equal(recent.rank('item','ore'),0,'Reacquisition moves the item to the front');
assert.equal(recent.rank('item','wood'),1);
assert.equal(recent.rank('clothing','fresh'),2);
assert.equal(recent.has('item','gold'),false);
assert.equal(recent.hasMatchingClothing([old,fresh],{matches:(_,def)=>def.label==='New coat'}),true);
const saved = JSON.parse(JSON.stringify(recent.snapshot([old,fresh]))); // Same plain JSON shape as the save.
const restored = createPackRecent();
restored.restore(saved,[old,fresh],{ore:2,wood:1});
const stale = createPackRecent();
stale.restore(saved,[old],{wood:1});
assert.equal(stale.has('item','ore'),false,'Stale saved item identities are discarded');
assert.equal(stale.has('clothing','fresh'),false,'Stale saved garment identities are discarded');
const order = createPackRecent();
const live = [old];
order.restore([],live);
live.push(fresh);
order.observeClothing(live,true);
order.record('item','ore');
order.observeClothing(live,true);
assert.equal(order.rank('item','ore'),0,'Later item stays ahead of an earlier garment');
assert.equal(order.rank('clothing','fresh'),1);
assert.equal(restored.rank('item','ore'),0);
assert.equal(restored.rank('clothing','fresh'),2);
restored.observeClothing([old]);
assert.equal(restored.has('clothing','fresh'),false,'Removed garments disappear');
restored.forget('item','ore');
assert.equal(restored.has('item','ore'),false,'Consumed stacks disappear');
for(let i=0;i<40;i++) restored.record('item','item'+i);
assert.equal(restored.snapshot().length,32,'History stays bounded');
assert.equal(restored.rank('item','item39'),0);
assert.equal(restored.has('item','item0'),false);
const cStart=source.indexOf('      function matchesPackCategory(cat, key) {');
const cEnd=source.indexOf('      // The item wheel',cStart);
const getKeys=vm.runInNewContext(source.slice(cStart,cEnd)+'\ngetInventoryStackKeys',{
  ITEM_DEFS:{wood:{label:'Wood',cat:'material'},ore:{label:'Ore',cat:'material'},fish:{label:'Fish',cat:'material'}},
  inventory:{wood:1,ore:2,fish:3},inventoryItems:[{key:'wood'},{key:'ore'},{key:'fish'}],window:{PackRecent:recent}
});
assert.deepEqual(Array.from(getKeys('recent')),['ore','wood'],'Pack Recent shows only owned acquired types, newest first');
assert.deepEqual(Array.from(getKeys('all')),['wood','ore','fish'],'Other filters keep catalog order');
console.log('Pack acquisition history, filtering, removal, save roundtrip and bound passed');
