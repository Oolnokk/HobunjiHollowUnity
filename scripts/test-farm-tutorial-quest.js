#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

// Execute the real quest store, activity bus, tutorial and log read model;
// the fixtures only replace the game world's existing dependency interfaces.
const window = {
  __hobunjiGameStarted: true,
  __hobunjiPlayerProfile: { worldId: 'test-world', characterId: 'owner', isWorldOwner: true },
  FarmExpansion: { bounds: { minCol: -1, cols: 3, rows: 2 } },
  CalendarSystem: { currentSeason: () => ({ name: 'Stormtide' }) },
  OpeningStoryCutscene: { readProgress: () => opening, hasCompletedFarmTour: () => tour, isRunning: () => running },
  LivestockNursery: { adultCount: () => 0, adultCapacity: () => 2, isBaby: animal => animal?.lifeStage === 'baby' },
  ItemProcessing: { dewItemKey: color => color + 'Dew' },
  addEventListener() {},
};
const context = vm.createContext({ window, console, performance, queueMicrotask, document: { querySelectorAll: () => [], querySelector: () => null, getElementById: () => null }, CustomEvent: class {} });
function load(name) { vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs/js/', name + '.js'), 'utf8'), context, { filename: name }); }
let opening = '', tour = false, running = false, rejected = false, writes = 0, storageWrites = 0, barnWrites = 0;
let stock = {}, livestock = [], buildings = [], day = 3;
const inventory = {};
const tile = type => ({ type });
const grid = [Object.assign([tile('grass'), tile('grass'), tile('grass')], { '-1': tile('grass') }), [tile('grass'), tile('grass'), tile('grass')]];
const itemDefs = { ongyumsSeeds: { label: 'Ongyums Seeds' }, ongyums: { label: 'Ongyums' } };
load('quest-progress-store'); load('activity-events'); load('farm-tutorial'); load('tasks-panel');
const store = window.QuestProgressStore, tutorial = window.FarmTutorial, tasks = window.TasksPanel;
store.init({ saveMemberWorldData: () => { writes++; return !rejected; } });
tutorial.init({ inventory, cropData: { ongyums: { seedKey: 'ongyumsSeeds', cropKey: 'ongyums' } }, itemDefs,
  tileTypes: { TRENCH:'trench', TILLED:'tilled', RAISED:'raised' }, getGrid: () => grid,
  loadLivestock: () => livestock, loadStorage: () => stock, saveStorage: next => { stock = next; storageWrites++; return true; },
  getBuildings: () => buildings, getDay: () => day,
  ensureBarn: () => {
    const existing = buildings.find(b => b.stage === 'built' && !b.nursery);
    if (existing) return { ok:true, entry:existing };
    const entry = { id:'barn', tier:'small', kind:'barn', stage:'built', troughs:[{ slots:Array(7).fill(null) }] };
    buildings.push(entry); barnWrites++; return { ok:true, entry, created:true };
  } });
tasks.init({ getQuestProgress: store.snapshot, inventory, ITEM_DEFS: itemDefs });
const sync = () => tutorial.sync(performance.now(), true);
const step = () => store.getState(tutorial.ID).progress.step;
const expect = id => { sync(); assert.equal(step(), id, JSON.stringify(tutorial.debugSnapshot())); };
const emit = (type, detail) => { window.HobunjiActivityEvents.emit(type, detail); sync(); };

sync(); assert.equal(store.getState(tutorial.ID).status, 'not_started');
opening = 'complete'; running = true; sync(); assert.equal(store.getState(tutorial.ID).status, 'not_started');
running = false; expect('entrance'); assert.equal(storageWrites, 0);
tour = true; expect('seeds'); assert.equal(barnWrites, 1); assert.equal(stock.__farmTutorialBarnV1, 1); assert.equal(buildings[0].tier, 'small'); assert.equal(stock.ongyumsSeeds, 6); assert.equal(stock.uumkaoiiEgg, 1); assert.equal(stock.growthTonic, 1);
inventory.ongyumsSeeds = 6; stock.ongyumsSeeds = 0; expect('egg');
inventory.uumkaoiiEgg = 1; stock.uumkaoiiEgg = 0; expect('trench');
grid[0][-1] = tile('trench'); expect('till'); // Purchased negative western coordinates work.
grid[1][0] = tile('tilled'); expect('till'); // Diagonal is not adjoining.
grid[0][0] = tile('tilled'); expect('plant');
grid[0][0].crop = 'ongyums'; expect('inspectWater');
emit('farm_water_inspected', { crop: false }); expect('inspectWater');
emit('farm_water_inspected', { crop: 'ongyums' }); expect('mulch');
emit('farm_mulch_gathered', { amount: 2 }); expect('raise');
grid[0][1] = tile('raised'); expect('release');
delete inventory.uumkaoiiEgg;
livestock = [{ id: 'u', name: 'Test Uumkao’ii', kind: 'uumkaoii', lifeStage: 'baby', barnId: null }];
expect('tonic');
inventory.growthTonic = 1; expect('grow');
livestock[0].lifeStage = 'adult'; expect('grow'); // Must be housed too.
livestock[0].barnId = 'barn'; livestock[0].troughIndex = 0; delete inventory.growthTonic;
expect('harvest');
emit('crop_harvested', { cropKey:'ongyums', area:'other' }); expect('harvest');
inventory.ongyums = 2; emit('crop_harvested', { cropKey:'ongyums', area:'farm' }); expect('fodder');
inventory.plantFodder = 99; expect('fodder'); // Free fodder isn't production.
rejected = true; emit('farm_fodder_produced', { amount: 2 }); assert.equal(step(), 'fodder');
rejected = false; expect('fill'); // The rejected save is retried, not discarded.
buildings[0].troughs[0].slots[0] = 'plantFodder'; expect('fill');
buildings[0].troughs[0].slots[1] = 'plantFodder'; expect('pet');
emit('animal_petted', { farm: true, kind: 'uumkaoii', livestockId: 'other' }); expect('pet');
emit('animal_petted', { farm: true, kind: 'uumkaoii', livestockId: 'u' }); expect('waitDew');
grid[1][2].dewPile = 'blue'; expect('digDew');
delete grid[1][2].dewPile; inventory.blueDew = 1;
emit('farm_dew_dug', { itemKey: 'blueDew' }); expect('ship');
// Reload the authoritative member record; the correct dew key survives.
const saved = JSON.parse(JSON.stringify(store.snapshot()));
store.restore(saved); expect('ship');
emit('farm_item_shipped', { itemKey: 'redDew', amount: 1 }); expect('ship');
emit('farm_item_shipped', { itemKey: 'blueDew', amount: 1 });
assert.equal(store.getState(tutorial.ID).status, 'completed');
assert.equal(storageWrites, 1); assert.equal(barnWrites, 1);
const afterComplete = writes; sync(); assert.equal(writes, afterComplete);

// Separate old save: tour already complete, never replay or duplicate stock.
window.__hobunjiPlayerProfile = { worldId: 'old', characterId: 'owner', isWorldOwner: true };
store.restore({}); stock = { ongyumsSeeds: 3, uumkaoiiEgg: 2, growthTonic: 4 }; livestock = []; buildings = [{ id:'ranch-barn', kind:'barn', tier:'medium', stage:'built' }];
for (const key of Object.keys(inventory)) delete inventory[key];
delete grid[0][0].crop; // An old farm with nothing planted still starts at seeds.
expect('seeds'); assert.equal(stock.ongyumsSeeds, 3); assert.equal(stock.uumkaoiiEgg, 2); assert.equal(stock.growthTonic, 4);
assert.equal(storageWrites, 2); assert.equal(barnWrites, 1); assert.equal(buildings.length, 1); assert.equal(stock.__farmTutorialBarnV1, 1);
// A planted farm with every seed already in the ground is not sent back for more.
grid[0][0].crop = 'ongyums'; expect('egg');
delete grid[0][0].crop; store.setStatus(tutorial.ID, 'active', { step: 'inspectWater' }); expect('inspectWater');
assert.match(tutorial.menuStatus().objective, /^Plant a crop again/);
tutorial.setPaused(true); assert.equal(tutorial.isPaused(), true);
tutorial.setPaused(false); assert.equal(tutorial.isPaused(), false);

// Tracking is a max-three member preference independent of the story stage.
for (let i = 1; i <= 4; i++) store.setStatus('req'+i, 'available', { kind:'request', npcName:'NPC'+i, items:[{itemKey:'ongyums',qty:2}] });
assert.equal(tasks.trackedObjectives().length, 3);
assert.equal(tasks.trackedObjectives()[0].id, tutorial.ID);
assert.equal(tasks.setTracked('req4', true), false);
assert.equal(tasks.setTracked('req1', false), true);
assert.equal(tasks.setTracked('req4', true), true);
assert.deepEqual(Array.from(tasks.trackedIds()), [tutorial.ID, 'req2', 'req4']);
store.setStatus('req2', 'completed'); assert.equal(tasks.trackedObjectives().length, 2);
store.restore(JSON.parse(JSON.stringify(store.snapshot()))); assert.deepEqual(Array.from(tasks.trackedIds()), [tutorial.ID, 'req4']);

// Farmhand and preview sessions cannot grant the owner's tutorial.
window.__hobunjiPlayerProfile = { worldId:'other', characterId:'guest', isWorldOwner:false };
store.restore({}); sync(); assert.equal(store.getState(tutorial.ID).status, 'not_started');
console.log('Farm tutorial: complete sequence, recovery, legacy enrollment, one-time grants and three tracked quests passed.');
