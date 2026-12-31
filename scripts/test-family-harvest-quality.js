#!/usr/bin/env node
'use strict';

// Executes the actual quality/harvest closures extracted from the shipped game.js.
// No separate fake implementation of the harvesting algorithm is permitted here.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const game = fs.readFileSync(path.join(__dirname, '../docs/game.js'), 'utf8');

// Exact production function extraction: failing anchors intentionally fail the test
// when future refactors move or alter these authorities.
function extractFunction(startMarker, endMarker, stripPrefix = '') {
  const start = game.indexOf(startMarker);
  assert.ok(start >= 0, 'game.js contains the authoritative ' + startMarker.trim());
  const end = game.indexOf(endMarker, start);
  assert.ok(end > start, 'game.js has the expected function boundary for ' + startMarker.trim());
  const code = game.slice(start + stripPrefix.length, end + (stripPrefix ? '\n        }'.length : 0)).trim();
  return code;
}

const recorded = []; // Captures real processing quality-bucket writes.
const inventory = {}; // Directly shared with both extracted production functions.
let processingRerolls = 0; // Detects player-skill quality accidentally applied to family goods.
const processingContext = {
  inventory, PROCESSING_METHOD_CLASSES: { squeezing: 'quick' },
  window: {
    SkillSystem: { rollProcessingQuality: () => { processingRerolls++; return 5; } },
    PerkSystem: { rank: () => 0 },
    GameRandom: { random: () => 0.99 },
    ItemProcessing: { ensureProcessedItemDef() {} },
    InventoryStacks: { MAX_TOTAL: 999 },
    CookingSystem: { addQualityStock(item, stars, count) { const amount = Math.min(count, 999 - (inventory[item] || 0)); inventory[item] = (inventory[item] || 0) + amount; if (amount) recorded.push({ item, stars, count: amount }); return amount; } },
  },
};
const addProcessedOutputs = vm.runInNewContext(
  extractFunction('      function resolveProcessedBatch(', '\n      function makeProcessingFurniture(') + '\naddProcessedOutputs;', processingContext);

assert.match(game, /addProcessedOutputs\(finished\.outputs, finished\.inputStars, def\.method, finished\.yieldMultiplier, finished\.source === 'family' \|\| finished\.source === 'family-chore', finished\.collectionPlan\)/,
  'timed vat completions pass their saved family source through to the quality resolver');
assert.equal(addProcessedOutputs([{ key: 'milk' }], 1, 'squeezing', 2, true), 1,
  'family toddler output remains 1★ despite a 5★ player-processing roll');
assert.equal(inventory.milk, 2, 'family worker still doubles squeezing quantity');
assert.deepEqual(recorded.at(-1), { item: 'milk', stars: 1, count: 2 }, 'quality bucket records actual 1★ family output');
assert.equal(processingRerolls, 0, 'family output never invokes player processing mastery');
assert.equal(addProcessedOutputs([{ key: 'milk' }], 2, 'squeezing', 1, false), 5,
  'ordinary processing retains the existing player quality reroll');
assert.equal(processingRerolls, 1, 'ordinary processing still calls player mastery once');

// Exercise the actual small-processor factory: manual player input, family
// input, aging and timed jobs all use this persisted state machine.
let gameHour = 10, allowLayout = true, vatWorker = null, allowStorage = true, rejectClear = false;
let shared = {}; // Independent persisted world stock; never touches processorInventory.
const processorInventory = {}, processorQuality = [];
const processorWindow = {
  ...processingContext.window,
  ItemProcessing: {
    ensureProcessedItemDef() {},
    gameHour: () => gameHour,
    getProcessingOutputs: (_method, key) => key === 'fruit' ? [{ key:'juice', label:'Juice' }] : null,
    formatProcessHours: hours => hours + 'h'
  },
  FarmEditor: { saveFarmLayout: () => allowLayout && !rejectClear },
  RomanceFamily: { rollWorkQuality: () => 2, isFamilyWorkUnavailable: id => id === 'carried' },
  DewVats: { assignedWorkerForVat: () => vatWorker },
  CookingSystem: { addQualityStock(item, stars, count) { const amount = Math.min(count, 999 - (processorInventory[item] || 0)); processorInventory[item] = (processorInventory[item] || 0) + amount; if (amount) processorQuality.push([item, stars, amount]); return amount; } },
  PerkSystem: { rank: () => 5 },
  LootRolling: { starRatingText: n => n+'★' },
  HudUpdate: { refreshItemScroll() {} }
};
// Production delivery receipt helper executes with the same storage callback as the processor.
const productionSource = fs.readFileSync(path.join(__dirname, '../docs/js/farm-production.js'), 'utf8');
const helper = productionSource.slice(productionSource.indexOf('  function familyStorageAccess('), productionSource.indexOf('  function smallStation('));
processorWindow.CookingSystem.stageStorageOutput = (next, key, stars, count) => {
  next[key] = (next[key] || 0) + count;
  next.grades = { ...next.grades, [stars]: (next.grades?.[stars] || 0) + count };
  return true;
};
processorWindow.FarmProduction = new Function('window', 'deps', 'let lastError; ' + helper +
  'return {createSharedDelivery,creditSharedDelivery,forgetSharedDelivery};')(processorWindow, {
  hasFarmPermission: () => true, loadStorage: () => JSON.parse(JSON.stringify(shared)),
  saveStorage(next) { if (!allowStorage) return false; shared = JSON.parse(JSON.stringify(next)); return true; },
});
const factory = vm.runInNewContext(
  extractFunction('      function resolveProcessedBatch(', '\n      function placeProcessingFurniture(') + '\nmakeProcessingFurniture;', {
    window: processorWindow, inventory: processorInventory,
    PROCESSING_METHOD_CLASSES: {mashing:'quick',barrelAging:'aging',squeezing:'quick'},
    PROCESSING_FURNITURE_DEFS: {
      pestle: {method:'mashing',name:'Pestle',icon:'P'},
      barrel: {method:'barrelAging',name:'Barrel',icon:'B'},
      vat: {method:'squeezing',name:'Vat',icon:'V'},
      tea: {method:'teaGrinding',name:'Tea',icon:'T',specialMode:'teaGrinder'}
    },
    PROCESSING_SFX_KEY: {}, AGING_METHODS: new Set(['barrelAging']),
    AUTHORED_FURNITURE_KEYS: new Set(), PROCESS_BURST_S: 1.2,
    ITEM_DEFS: {fruit:{label:'Fruit'}}, scene: {add(){}},
    buildFurnitureVisual: () => ({position:{set(){}},rotation:{}}),
    farmSurfaceYAtWorld:()=>0, _markOutline(){}, _markFurnitureEdgeId(){},
    baseProcessingHours:()=>1, hasFarmPermission:()=>true, saveMemberWorldData(){},
    showToast(){}, buildInventoryGrid(){}, refreshActionBar(){},
  });
const pestle = factory(1,1,'pestle');
allowLayout=false;
assert.equal(pestle.startFamilyJob('fruit','worker').ok,false);
assert.equal(pestle.getJob(),null,'failed timed job save leaves no batch');
allowLayout=true;
assert.equal(pestle.startFamilyJob('fruit','worker').ok,true);
assert.equal(pestle.getJob().inputStars,2);
assert.equal(pestle.startFamilyJob('fruit','worker').ok,false,'busy station cannot accept second batch');
gameHour=12; pestle.update(1);
assert.equal(processorInventory.juice,undefined,'ready family batch is not auto-collected');
assert.equal(pestle.familyReady(),true);
processorInventory.juice=999;
allowStorage=false;
assert.equal(pestle.collectFamilyJob().ok,false);
assert.ok(pestle.getJob(),'rejected shared write retains timed batch');
assert.equal(shared.juice,undefined);
allowStorage=true;allowLayout=false;
assert.equal(pestle.collectFamilyJob().ok,false);
assert.ok(pestle.getJob(),'failed final layout write retains receipt and timed batch');
assert.equal(shared.juice,1);
const savedPestle = JSON.parse(JSON.stringify(pestle.getJob()));
allowLayout=true;
const reloadedPestle = factory(1,1,'pestle',savedPestle);
assert.equal(reloadedPestle.collectFamilyJob().ok,true);
assert.equal(shared.juice,1,'already-credited receipt prevents duplicate output after reload');
assert.equal(reloadedPestle.getJob(),null);
assert.equal(processorInventory.juice,999,'full Pack does not prevent family delivery');
assert.equal(shared.grades[2],1,'family processing uses family usefulness, not player perks');
const barrel = factory(2,2,'barrel');allowLayout=false;
assert.equal(barrel.startFamilyJob('fruit','worker').ok,false);
assert.equal(barrel.getJob(),null,'failed aging job save leaves no batch');
allowLayout=true;assert.equal(barrel.startFamilyJob('fruit','worker').ok,true);
gameHour=14;allowLayout=false;assert.equal(barrel.collectFamilyJob().ok,false);
assert.ok(barrel.getJob(),'failed aging collection retains saved batch');
allowLayout=true;assert.equal(barrel.collectFamilyJob().ok,true);
assert.equal(shared.juice,2);
assert.equal(processorInventory.juice,999);
const vat=factory(3,3,'vat');
assert.equal(vat.startFamilyJob('fruit','worker').ok,false,'vat requires a dedicated stomper');
vatWorker={id:'carried',familyWorker:true};assert.equal(vat.startFamilyJob('fruit','worker').ok,false);
vatWorker={id:'available',familyWorker:true};assert.equal(vat.startFamilyJob('fruit','worker').ok,true);
assert.equal(factory(4,4,'tea').familyEligible,false,'three-input tea recipes remain manual');

// The dedicated family stomper also delivers automatically at completion, without a chore claim.
const dedicated = factory(7,7,'vat');
assert.ok(dedicated.startTimedJob({ outputs: [{key:'juice',label:'Juice'}], inputStars: 1, source:'family', yieldMultiplier:2 }).ok);
gameHour += 2; dedicated.update(1);
assert.equal(dedicated.getJob(),null);
assert.equal(shared.juice,4);
assert.equal(shared.grades[1],2);
assert.equal(processorInventory.juice,999);

// Manual and livestock batches must also retain their exact completed yield until it fits.
let manualRolls = 0; // Blocked collection and reload must not reroll the product.
processorWindow.SkillSystem = { rollProcessingQuality: () => { manualRolls++; return 4; } };
processorWindow.GameRandom = { random: () => 0 }; // Guaranteed extra output at rank five.
const fullManual = factory(5,5,'pestle');
processorInventory.juice = 998; // One free slot, but this batch actually produced two.
assert(fullManual.startTimedJob({ outputs: [{key:'juice',label:'Juice'}], inputStars: 3, inputLabel:'Fruit', source:'manual' }).ok);
gameHour += 2; fullManual.update(1);
assert.equal(processorInventory.juice,998);
assert.equal(fullManual.getJob().collectionPlan.units,2);
assert.equal(fullManual.getJob().collectionPlan.stars,4);
assert.equal(fullManual.getJob().awaitingCollection,true);
assert.equal(manualRolls,1);
for (let i=0;i<20;i++) fullManual.update(1);
assert.equal(manualRolls,1,'blocked batch never retries the roll in the frame loop');
const readySnapshot = JSON.parse(JSON.stringify(fullManual.getJob())); // Simulates saving a completed batch while the Pack is full.
const reloadedManual = factory(5,5,'pestle',readySnapshot);
assert.equal(reloadedManual.onAction('obj_process_pestle').ok,false);
processorInventory.juice=997;
assert.equal(reloadedManual.onAction('obj_process_pestle').ok,true);
assert.equal(processorInventory.juice,999);
assert.equal(reloadedManual.getJob(),null);
assert.equal(manualRolls,1);
assert.deepEqual(processorQuality.at(-1),['juice',4,2]);
const readyAging = factory(6,6,'barrel',{kind:'aging',outputs:[{key:'juice',label:'Juice'}],inputStars:3,inputLabel:'Fruit',readyAtGameHour:gameHour-1});
assert.equal(readyAging.onAction('obj_process_barrel').ok,false);
assert.ok(readyAging.getJob());
processorInventory.juice=997;
assert.equal(readyAging.onAction('obj_process_barrel').ok,true);
assert.equal(processorInventory.juice,999);
assert.equal(manualRolls,2,'aging collection rolls once as well');

// Run the real family-grid callback instead of a stub in test-npc-farm-plots.
const tile = { type: 'tilled', crop: 'needlegrain', cropAge: 4, cropReady: true, fertilized: true };
const grid = [[], [null, tile]];
let farmStock = {}; // Persisted farm-wide produce counts and per-grade buckets.
let allowFarmStock = true, allowFarmLayout = true; // Independent save failure injection.
let farmLayout = null; // Persistent layout bytes; tests can recreate the editor across a simulated crash.
let allowWindowBackup = true; // Optional sidecar failure must not invalidate a committed primary.
let farmClock = 0; // Scheduler retry time independent of elapsed gameplay.
let persisted = 0; // A successful harvest persists both shared storage and the farm tile.
let dirty = 0; // Real tiles must be invalidated for rendered crop removal.
const harvestContext = {
  grid, inventory, TileType: { TILLED: 'tilled', RAISED: 'raised', GRASS: 'grass', WEEDS: 'weeds', TRENCH: 'trench', ROCK: 'rock' },
  CropType: { NONE: '' },
  cropData: { needlegrain: { cropKey: 'needlegrain', seedKey: 'needlegrainSeeds' } },
  _loadWorldStorage: () => JSON.parse(JSON.stringify(farmStock)),
  _saveWorldStorage: next => { if (!allowFarmStock) return false; farmStock = JSON.parse(JSON.stringify(next)); persisted++; return true; },
  hasFarmPermission: () => true,
  currentArea: 'farm', markTileDirty: () => { dirty++; },
  saveMemberWorldData: () => { throw new Error('Farm harvest must not save or modify the Pack'); },
  window: {
    FarmPlotEditor: { plots: () => [{ id: 'field1', kind: 'till', tiles: [[1, 1]] }] },
    InventoryStacks: { MAX_TOTAL: 999 },
    CookingSystem: { stageStorageOutput(next, item, stars, count) {
      next[item] = (next[item] || 0) + count;
      next.grades = { ...next.grades, [item]: { ...next.grades?.[item], [stars]: (next.grades?.[item]?.[stars] || 0) + count } };
      return true;
    } },
    RomanceFamily: { rollWorkQuality: id => id === 'toddler1' ? 1 : 2 },
    WaterSystem: { recomputeWater() {} },
    __hobunjiGameStarted: true, __hobunjiPlayerProfile: { worldId: 'farm' },
    HousePieces: { getFixtureInventory: () => [] }, addEventListener() {},
    FormatUtils: { clamp: (n, a, b) => Math.min(b, Math.max(a, n)) },
  },
};
// Use the real editor and processor receipt protocol, not a mocked harvest transaction.
const editorSource = fs.readFileSync(path.join(__dirname, '../docs/js/farm-editor.js'), 'utf8');
const harvestWindow = harvestContext.window;
const farmStorage = {
  getItem(key) { return key.startsWith('hobunji_farm_layout_v3') ? farmLayout : null; },
  setItem(key, value) {
    if (!key.startsWith('hobunji_farm_layout_v3')) { if (!allowWindowBackup) throw new Error('backup quota'); return; }
    if (!allowFarmLayout) throw new Error('layout quota');
    farmLayout = value; persisted++;
  },
  removeItem() { if (!allowWindowBackup) throw new Error('backup quota'); },
};
harvestWindow.FarmProduction = new Function('window', 'deps', 'let lastError; ' + helper +
  'return {familyStorageAccess,createSharedDelivery,creditSharedDelivery,forgetSharedDelivery,forgetSharedDeliveries};')(harvestWindow, {
  hasFarmPermission: () => true, loadStorage: harvestContext._loadWorldStorage, saveStorage: harvestContext._saveWorldStorage,
});
function reloadFarmEditor(restore = false) {
  const clock = class extends Date { static now() { return farmClock; } };
  vm.runInNewContext(editorSource, { window: harvestWindow, localStorage: farmStorage, Date: clock, console: { error() {} } });
  harvestWindow.FarmEditor.init({
    getGrid: () => grid, getPlayerData: () => ({ worldId: 'farm' }), getShippingBoxObject: () => null, getSupplyBoxObject: () => null,
    COLS: 2, ROWS: 2, TileType: harvestContext.TileType, CropType: harvestContext.CropType,
    createDayOneTile: () => ({ type: 'grass' }), processingFurnitureObjects: [], interiorFurnitureObjects: [],
    getHousePieces: () => [], getFarmBuildings: () => [], getWorldRoutes: () => [], getWorldNpcPaths: () => [],
    getWorldTransitions: () => [], threeContainer: { addEventListener() {} }, debugLog() {},
  });
  if (restore) harvestWindow.FarmEditor.applyFarmLayoutToGrid(JSON.parse(farmLayout));
}
reloadFarmEditor();
const marker = '        applyFarmJob: ';
const callback = extractFunction(marker, '\n        },\n      });', marker);
const applyFarmJob = vm.runInNewContext('(' + callback + ')', harvestContext);

assert.equal(applyFarmJob('harvest', 1, 1, 'needlegrain', 'incorrectField', 'toddler1'), false,
  'a stale plot cannot harvest someone else’s field');
assert.equal(applyFarmJob('harvest', 1, 1, 'needlegrain', 'field1', null), false,
  'player-unsupported delegated harvests cannot bypass worker attribution');
assert.equal(applyFarmJob('harvest', 1, 1, 'needlegrain', 'field1', 'toddler1'), true);
assert.equal(farmStock.needlegrain, 1, 'real delegated harvest increments shared Farm Storage');
assert.equal(inventory.needlegrain, undefined, 'delegated crops never enter the Pack');
assert.deepEqual(farmStock.grades.needlegrain, { 1: 1 },
  'toddler harvests grade at exactly 1★');
assert.equal(tile.crop, '', 'harvest clears live crop from its tile');
assert.equal(tile.fertilized, false, 'harvest consumes fertilizer and crop state');
assert.ok(dirty > 0 && persisted >= 2, 'harvest invalidates the mesh and persists');
assert.equal(applyFarmJob('harvest', 1, 1, 'needlegrain', 'field1', 'toddler1'), false,
  'the same harvest cannot be credited twice');

tile.crop = 'needlegrain'; tile.cropReady = true;
assert.equal(applyFarmJob('harvest', 1, 1, 'needlegrain', 'field1', 'spouse1'), true);
assert.deepEqual(farmStock.grades.needlegrain, { 1: 1, 2: 1 },
  'spouse harvests use the 2★ default usefulness level');

tile.crop = 'needlegrain'; tile.cropReady = true;
inventory.needlegrain = 999;
assert.equal(applyFarmJob('harvest', 1, 1, 'needlegrain', 'field1', 'toddler1'), true,
  'full Pack cannot block a delegated harvest');
assert.equal(farmStock.needlegrain, 3);
assert.equal(inventory.needlegrain, 999);

tile.crop = 'needlegrain'; tile.cropReady = true; tile.fertilized = true;
allowFarmLayout = false;
assert.equal(applyFarmJob('harvest', 1, 1, 'needlegrain', 'field1', 'toddler1'), false);
assert.equal(farmStock.needlegrain, 3, 'layout rejection occurs before any output credit');
assert.equal(tile.crop, 'needlegrain'); assert.equal(tile.cropReady, true); assert.equal(tile.fertilized, true);
assert.deepEqual(farmStock.grades.needlegrain, { 1: 2, 2: 1 });
allowFarmLayout = true; allowFarmStock = false;
assert.equal(applyFarmJob('harvest', 1, 1, 'needlegrain', 'field1', 'toddler1'), true, 'harvest successfully enters a durable delivery queue');
assert.equal(farmStock.needlegrain, 3);
assert.equal(tile.crop, '');
assert.equal(JSON.parse(farmLayout).pendingFamilyHarvests.length, 1);
reloadFarmEditor(true); // Interrupted before storage write: saved farm still contains the pending delivery.
allowFarmStock = true;
farmClock += 5000; harvestWindow.FarmEditor.flushFamilyHarvests();
assert.equal(farmStock.needlegrain, 4, 'reloaded pending harvest credits exactly once');
assert.deepEqual(farmStock.grades.needlegrain, { 1: 3, 2: 1 });
reloadFarmEditor(true); // Interrupted after storage write but before receipt retirement.
farmClock += 5000; harvestWindow.FarmEditor.flushFamilyHarvests();
assert.equal(farmStock.needlegrain, 4, 'persisted credit cannot be duplicated after another reload');
allowFarmLayout = false;
assert.equal(harvestWindow.FarmEditor.saveFarmLayout(), false);
assert.equal(JSON.parse(farmLayout).pendingFamilyHarvests.length, 1, 'failed retirement retains the receipt and pending record');
allowFarmLayout = true; allowWindowBackup = false;
assert.equal(harvestWindow.FarmEditor.saveFarmLayout(), true, 'optional backup failure cannot change the primary commit result');
assert.equal(JSON.parse(farmLayout).pendingFamilyHarvests, undefined);
assert.equal(farmStock.__familyProcessingReceipts, undefined);
allowWindowBackup = true;

// Crossbred varieties may only be registered lazily; NPCs must resolve them just like player harvesting.
let varietyEnsures = 0; // Tracks whether the production callback consults the crop variety registry.
harvestContext.window.CropVarieties = { ensure(key) {
  varietyEnsures++;
  if (key === 'crossbred_needlegrain') {
    harvestContext.cropData[key] = { cropKey: 'crossbredHarvest', seedKey: 'crossbredSeeds' };
    return true;
  }
  return false;
} };
tile.crop = 'crossbred_needlegrain'; tile.cropReady = true;
assert.equal(applyFarmJob('harvest', 1, 1, 'crossbred_needlegrain', 'field1', 'toddler1'), true,
  'family harvest resolves a dynamically registered crossbred variety');
assert.equal(farmStock.crossbredHarvest, 1, 'crossbred goods are deposited in Farm Storage');
assert.equal(inventory.crossbredHarvest, undefined);
assert.equal(varietyEnsures, 1, 'variety registry is only consulted for missing crop definitions');
assert.deepEqual(farmStock.grades.crossbredHarvest, { 1: 1 },
  'crossbred goods preserve the toddler worker’s quality');

console.log('ok - actual game.js family harvest and processing quality');

// Detached planning is side-effect-free, preserves frozen yields, and cannot
// overwrite a busy/escrowed station or bypass a vat's dedicated worker.
const detached = factory(8,8,'pestle');
const detachedBefore = JSON.stringify(shared);
allowLayout=false;
const planned = detached.planInactiveFamilyJob('fruit',1,true);
assert.equal(planned.inputStars,1);
assert.equal(planned.readyAtGameHour,gameHour+1);
assert.equal(detached.getJob(),null);
assert.equal(JSON.stringify(shared),detachedBefore);
assert.equal(detached.canApplyInactiveFamilyJob(planned),true);
detached.applyInactiveFamilyJob(planned);
assert.equal(detached.canApplyInactiveFamilyJob(planned),false);
assert.equal(detached.planInactiveFamilyCollection(),null);
gameHour+=2;
const priorRolls=manualRolls;
assert.deepEqual(JSON.parse(JSON.stringify(detached.planInactiveFamilyCollection())),[{key:'juice',label:'Juice',stars:1,count:1}]);
assert.equal(manualRolls,priorRolls);
assert.equal(JSON.stringify(shared),detachedBefore);
assert.equal(detached.canApplyInactiveFamilyJob(null),true);
detached.applyInactiveFamilyJob(null);
assert.equal(detached.getJob(),null);
const frozen=factory(9,9,'barrel',{kind:'aging',outputs:[{key:'juice',label:'Juice'}],inputStars:2,readyAtGameHour:gameHour-1,collectionPlan:{stars:4,units:3}});
assert.equal(frozen.planInactiveFamilyCollection()[0].stars,4);
assert.equal(frozen.planInactiveFamilyCollection()[0].count,3);
const escrow=factory(9,10,'barrel',{kind:'aging',outputs:[{key:'juice',label:'Juice'}],inputStars:2,readyAtGameHour:gameHour-1,sharedDelivery:{id:'existing'}});
assert.equal(escrow.inactiveFamilyJobKind(),null);
assert.equal(escrow.canApplyInactiveFamilyJob(null),false);
const idleVat=factory(9,11,'vat');
assert.equal(idleVat.planInactiveFamilyJob('fruit',2,false),null);
assert.equal(idleVat.planInactiveFamilyJob('fruit',2,true).inputStars,2);
assert.equal(factory(9,12,'tea').planInactiveFamilyJob('fruit',2,true),null);
allowLayout=true;
console.log('Detached small processor plans: no active perks, escrow, eligibility, clock, and no planning-side writes passed.');
