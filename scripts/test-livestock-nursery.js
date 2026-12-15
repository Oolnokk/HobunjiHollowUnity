const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const welfareSource = fs.readFileSync('docs/js/outdoor-livestock-welfare.js', 'utf8');
const nurserySource = fs.readFileSync('docs/js/livestock-nursery.js', 'utf8');
assert(nurserySource.includes("const BABY_SCALE = 0.3125;"), 'baby scale is 31.25% of adult scale after the 25% size increase');
assert(nurserySource.includes("const BABY_SPEED_MULTIPLIER = 1.125;"), 'Nursery movement is 25% slower than the previous 1.5x multiplier');
assert(nurserySource.includes('GridTileAccessors?.getActiveScene?.()'), 'Nursery rendering uses the shared active-scene accessor');
assert(!nurserySource.includes('Combat.deps'), 'Nursery no longer reaches through Combat internals for its scene');
assert(nurserySource.includes('updateHeadRotation(pitchDeg, dt)'), 'baby heads track player elevation through the shared pitch seam');
assert(nurserySource.includes('updateHeadYaw(yawDeg, dt)'), 'baby heads track player direction through the shared yaw seam');
assert(nurserySource.includes("const names = ['idle', 'run1', 'run2'];"), 'baby swarm prepares authored run frames');

const livestock = [
  { id: 'stasis1', kind: 'grehlr', name: 'Stasis Baby', barnId: null, troughIndex: null, heartLevel: 2, genotype: { sizeClass: 'small' } },
  { id: 'legacy1', kind: 'grehlr', name: 'Legacy Roamer', col: 9, row: 9, heartLevel: 2, genotype: { sizeClass: 'medium' } },
];
const buildings = [];
const animalObjects = new Set();
const worldObjects = new Map();
let breedingPairs = [];
let saveCount = 0;
const barnTiers = { small: { slots: 2, label: 'Small Barn' } };

const FarmAnimals = {
  init(deps) { this.deps = deps; },
  canSpawnAt() { return true; },
  addFromItem() {
    const entry = { id: 'newbaby', kind: 'grehlr', name: 'New Baby', barnId: null, troughIndex: null, heartLevel: 2, genotype: { sizeClass: 'medium' } };
    livestock.push(entry);
    return { ok: true, message: 'New Baby added to the farm. It is waiting in stasis until you assign it to a barn.', entry };
  },
  assignToBarn(id, barnId) {
    const entry = livestock.find(item => item.id === id);
    entry.barnId = barnId;
    entry.troughIndex = 0;
    return { ok: true, message: 'Assigned.' };
  },
  respawnWorldLivestock() {},
  tickHearts() {
    for (const entry of livestock) if (entry.barnId) entry.heartLevel = (entry.heartLevel || 0) - 0.2;
  },
  tickResources() {
    const list = this.deps.loadWorldLivestock(); // Mirrors core FarmAnimals: production mutates the snapshot returned for this tick.
    for (const entry of list) if (entry.barnId) entry.resourceTicks = (entry.resourceTicks || 0) + 1;
    this.deps.saveWorldLivestock(list);
  },
  tickBreedingProgress() {
    livestock.push({ id: 'born', kind: 'grehlr', name: 'Born', barnId: null, troughIndex: null, heartLevel: 2, genotype: { sizeClass: 'small' } });
  },
  resolveBreedingParent(ref) { return livestock.find(item => item.id === ref.id) || null; },
  clearVatWorkerPose() {},
};

const FarmBuildings = {
  BARN_PIECES: { small: { file: 'config/pieces/barn-small.json', w: 4, h: 3 } },
  init(deps) { this.deps = deps; },
  canPlaceAt() { return true; },
  spawnEntry(entry) {
    const def = this.BARN_PIECES[entry.tier] || this.BARN_PIECES.small;
    entry.w = def.w;
    entry.h = def.h;
    entry._worldObj = {};
  },
  clearFootprint() {},
  findOpenTileNear() { return { col: 3, row: 3 }; },
  demolish(id) {
    const index = buildings.findIndex(entry => entry.id === id);
    if (index >= 0) buildings.splice(index, 1);
    return { ok: true, message: 'Barn demolished.' };
  },
};

const FarmTroughs = {
  init(deps) { this.deps = deps; },
  synthesizeBarnInteriorMapData() { return { name: 'Barn Interior' }; },
};

const FarmPanel = {
  init(deps) { this.deps = deps; },
  render() {},
};

const context = {
  window: {
    FarmAnimals,
    FarmBuildings,
    FarmTroughs,
    FarmPanel,
    RuntimeFrameScheduler: { register() {}, unregister() {} },
    Music: { isNightTime() { return false; } },
    CreatureGenetics: { creatureSizeScale() { return { x: 1, y: 1 }; } },
    SCRATCHBONES_CONFIG: { game: { livestock: { animalWidths: { grehlr: 1.7 } } } },
  },
  console,
  navigator: {},
  document: {
    readyState: 'complete',
    body: null,
    getElementById() { return null; },
    addEventListener() {},
  },
  MutationObserver: undefined,
  requestAnimationFrame() { return 1; },
  cancelAnimationFrame() {},
  queueMicrotask,
  Math,
  Number,
  Object,
  Array,
  Set,
  Map,
  Promise,
  String,
  RegExp,
  JSON,
  Date,
};
context.window.window = context.window;
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/js/rig-transform-layers.js','utf8'), context);
vm.runInContext(welfareSource, context, { filename: 'outdoor-livestock-welfare.js' });
vm.runInContext(nurserySource, context, { filename: 'livestock-nursery.js' });

const animalDeps = {
  loadWorldLivestock: () => livestock,
  saveWorldLivestock: () => { saveCount++; },
  _loadWorldBreedingPairs: () => breedingPairs,
  _saveWorldBreedingPairs: value => { breedingPairs = value; },
  hasFarmPermission: () => true,
  animalObjects,
  worldObjects,
  getFarmBuildings: () => buildings,
  getCurrentArea: () => 'farm',
  getPlayerFaceTarget: () => ({ x: 1, z: 1, worldY: 1 }),
  player: { x: 0, y: 0 },
  TILE: 48,
  COLS: 60,
  ROWS: 50,
  CREATURE_DB: { grehlr: { spriteAspect: 0.75 } },
  showToast() {},
};
const buildingDeps = {
  getFarmBuildings: () => buildings,
  getBarnTiers: () => barnTiers,
  COLS: 60,
  ROWS: 50,
  saveFarmLayout() {},
  saveMemberWorldData() {},
  hasFarmPermission: () => true,
  enterBuilding() {},
  setFarmLivestockFocusBarnId() {},
  openMenu() {},
};

const namingRequests = []; // Captures deployment and natural-birth naming invitations.
context.window.AnimalBabyArrival = { requestName(entry, options) { namingRequests.push({ entry, options }); } };
context.window.FarmAnimals.init(animalDeps);
context.window.FarmBuildings.init(buildingDeps);
context.window.FarmTroughs.init({});
context.window.FarmPanel.init({});

let snapshot = context.window.LivestockNursery.debugSnapshot();
assert.equal(snapshot.babies.length, 1, 'explicit former-stasis records migrate to Nursery babies');
assert.equal(snapshot.adults, 1, 'legacy free-roaming records remain adults');
assert.equal(snapshot.farmBabyInventoryCollapsed, true, 'Nursery starts collapsed');
context.window.LivestockNursery.toggleFarmInventory();
assert.equal(context.window.LivestockNursery.debugSnapshot().farmBabyInventoryCollapsed, false, 'enhanced header can open the authoritative Nursery inventory');
context.window.LivestockNursery.toggleFarmInventory();
assert.equal(context.window.LivestockNursery.debugSnapshot().farmBabyInventoryCollapsed, true, 'enhanced header can close the authoritative Nursery inventory again');
assert.equal(context.window.LivestockNursery.debugSnapshot().babies.length, 1, 'disclosure changes never remove saved babies');

context.window.FarmAnimals.respawnWorldLivestock();
const nursery = buildings.find(entry => entry.id === 'farm_nursery');
assert(nursery, 'the free Nursery is seeded onto the farm');
assert.equal(nursery.stage, 'built', 'the free Nursery starts fully built');
assert.equal(nursery.tier, 'nursery', 'Nursery owns a dedicated non-adult-housing tier');
assert.equal(nursery.w, 3, 'Nursery is exactly three tiles wide');
assert.equal(nursery.h, 2, 'Nursery is exactly two tiles deep');
const rotationContext = { window: {} }; // Load the real coordinate helpers without initializing the renderer.
vm.createContext(rotationContext);
vm.runInContext(fs.readFileSync('docs/js/farm-buildings.js','utf8'), rotationContext);
FarmBuildings.rotateRect = rotationContext.window.FarmBuildings.rotateRect;
FarmBuildings.rotateSide = rotationContext.window.FarmBuildings.rotateSide;
nursery.rot = 1;
context.window.LivestockNursery.ensureBuilding();
assert.deepEqual([nursery.w,nursery.h],[2,3],'Nursery menu refresh preserves rotated footprint');
const rotatedNursery = context.window.FarmTroughs.synthesizeBarnInteriorMapData('map_i_barn_farm_nursery');
assert.deepEqual([rotatedNursery.cols,rotatedNursery.rows],[5,6]);
assert.equal(rotatedNursery.exits[0].direction,'east');
assert(rotatedNursery.exits[0].tiles.every(([col])=>col===0),'Nursery entrance follows its exterior rotation');
nursery.rot = 0;
context.window.LivestockNursery.ensureBuilding();
assert.equal(barnTiers.nursery.slots, 0, 'Nursery contributes no adult barn capacity');

const added = context.window.FarmAnimals.addFromItem('grehlrCrate');
assert.equal(added.entry.lifeStage, 'baby', 'new livestock enters the Nursery as a baby');
assert.equal(added.entry.barnId, null, 'new babies are not assigned to barns');
assert.equal(namingRequests.length, 1, 'Nursery deployment queues the focus-borrowing baby naming prompt');
assert.equal(namingRequests[0].options.scope, 'nursery');
assert.equal(namingRequests[0].options.commit('Nini'), true, 'accepting an edited Nursery name saves it');
assert.equal(livestock.find(entry => entry.id === 'newbaby').name, 'Nini');

let grow = context.window.LivestockNursery.growBaby('newbaby');
assert.equal(grow.ok, false, 'Grow Up is blocked without adult barn capacity');

const barn = { id: 'barn1', kind: 'barn', tier: 'small', stage: 'built', col: 10, row: 10, w: 4, h: 3, _worldObj: {} };
buildings.push(barn);
const queuedBaby = livestock.find(entry => entry.id === 'newbaby'); // Ensures the public growth method enforces sale locks independently of UI buttons.
context.window.PendingAnimalSales = { pendingFor: entry => entry?.pendingAnimalSale || null };
queuedBaby.pendingAnimalSale = { price: 75, eligibleDay: 5 };
grow = context.window.LivestockNursery.growBaby('newbaby');
assert.equal(grow.ok, false, 'a queued baby cannot grow even when the barn has room');
assert.equal(queuedBaby.lifeStage, 'baby', 'a blocked growth attempt preserves life stage');
delete queuedBaby.pendingAnimalSale;
grow = context.window.LivestockNursery.growBaby('newbaby');
assert.equal(grow.ok, true, 'Grow Up succeeds when total adult barn capacity has space');
assert.equal(added.entry.lifeStage, 'adult', 'Grow Up is a one-way life-stage transition');
assert.equal(added.entry.barnId, 'barn1', 'a grown adult moves into the first open regular barn');

const liveAnimal = { livestockId: 'newbaby', col: 4, row: 4, wx: 4.5, wz: 4.5, reset() {} };
animalObjects.add(liveAnimal);
worldObjects.set('4,4', liveAnimal);
const outdoors = context.window.FarmAnimals.unassignFromBarn('newbaby');
assert.equal(outdoors.ok, true, 'adult livestock can be unhoused');
assert.equal(added.entry.lifeStage, 'adult', 'unhoused livestock remains adult');
assert.equal(added.entry.barnId, null, 'unhoused adults live outdoors rather than re-entering Nursery storage');

const happinessBefore = added.entry.heartLevel;
context.window.FarmAnimals.tickHearts();
assert(added.entry.heartLevel < happinessBefore, 'unhoused adults lose happiness on the nightly heart tick');
assert.equal(added.entry.outdoorNeglectNights, 1, 'first outdoor night records one visible neglect step');
assert.equal(added.entry.outdoorProductionLocked, true, 'first outdoor night locks further production');
assert.equal(added.entry.barnId, null, 'nightly outdoor tick never persists its temporary housing sentinel');

const resourceTicksBefore = added.entry.resourceTicks || 0;
context.window.FarmAnimals.tickResources();
assert.equal(added.entry.resourceTicks || 0, resourceTicksBefore, 'unhoused adults do not advance resource production after sleeping outside');
assert.equal(added.entry.barnId, null, 'resource tick never persists its temporary production blocker');

const rehoused = context.window.FarmAnimals.assignToBarn('newbaby', 'barn1');
assert.equal(rehoused.ok, true, 'outdoor adult can be returned to a real barn');
context.window.FarmAnimals.tickResources();
assert.equal(added.entry.resourceTicks || 0, resourceTicksBefore, 'rehousing does not unlock production before a barn night');
context.window.FarmAnimals.tickHearts();
assert.equal(added.entry.outdoorProductionLocked, false, 'one barn night clears the outdoor production lock');
assert.equal(added.entry.outdoorNeglectNights, 0, 'one barn night clears accumulated outdoor visual steps');
context.window.FarmAnimals.tickResources();
assert.equal(added.entry.resourceTicks || 0, resourceTicksBefore + 1, 'resource production resumes after the recovery barn night');

const protectedResult = context.window.FarmBuildings.demolish(nursery.id);
assert.equal(protectedResult.ok, false, 'the free Nursery cannot be demolished');
assert(buildings.includes(nursery), 'failed Nursery demolition leaves the building in place');

added.entry.barnId = 'barn1';
const demolished = context.window.FarmBuildings.demolish('barn1');
assert.equal(demolished.ok, true, 'ordinary barns remain demolishable');
assert.equal(added.entry.barnId, null, 'demolishing a barn unhoused its adults instead of deleting them');

context.window.FarmAnimals.tickBreedingProgress(1);
assert.equal(livestock.find(entry => entry.id === 'born').lifeStage, 'baby', 'newborns immediately become Nursery babies');
assert.equal(namingRequests.length, 2, 'breeding-created Nursery babies receive a name prompt too');
assert.equal(namingRequests[1].options.commit('Bobo'), true, 'newborn name edits persist to world livestock');
assert.equal(livestock.find(entry => entry.id === 'born').name, 'Bobo');

snapshot = context.window.LivestockNursery.debugSnapshot();
assert.equal(snapshot.visibleLimit, 12, 'Nursery interior has a bounded visible swarm while storage stays unbounded');
assert.equal(snapshot.babyScale, 0.3125, 'debug snapshot reports the increased 31.25% baby scale');
assert.equal(snapshot.speedMultiplier, 1.125, 'debug snapshot reports the reduced 1.125x Nursery movement multiplier');
assert.equal(context.window.LivestockNursery.constants.NURSERY_VISIBLE_LIMIT, 12, 'public constants retain the 12-baby visual cap');
assert(saveCount > 0, 'Nursery transitions persist through the existing livestock save seam');

// Real saves parse a fresh livestock snapshot on each uncached read. Keep one
// adult outdoors while a housed adult advances production to prove the
// Nursery sentinel transaction does not discard the housed mutation.
const savedLoadWorldLivestock = animalDeps.loadWorldLivestock; // Restored after the fresh-snapshot persistence regression.
const savedSaveWorldLivestock = animalDeps.saveWorldLivestock; // Restored after the fresh-snapshot persistence regression.
let persistedTransactionLivestock = [ // Backing save blob used to simulate JSON parse/stringify semantics.
  { id: 'tx-outdoor', kind: 'grehlr', name: 'Outdoor Adult', lifeStage: 'adult', barnId: null, troughIndex: null, heartLevel: 2, resourceTicks: 0, genotype: { sizeClass: 'medium' } },
  { id: 'tx-housed', kind: 'grehlr', name: 'Housed Adult', lifeStage: 'adult', barnId: 'barn-tx', troughIndex: 0, heartLevel: 2, resourceTicks: 0, genotype: { sizeClass: 'medium' } },
];
buildings.push({ id: 'barn-tx', kind: 'barn', tier: 'small', stage: 'built', col: 20, row: 20, w: 4, h: 3, _worldObj: {} });
animalDeps.loadWorldLivestock = () => JSON.parse(JSON.stringify(persistedTransactionLivestock));
animalDeps.saveWorldLivestock = list => { persistedTransactionLivestock = JSON.parse(JSON.stringify(list)); };
context.window.FarmAnimals.tickResources();
const persistedOutdoor = persistedTransactionLivestock.find(entry => entry.id === 'tx-outdoor');
const persistedHoused = persistedTransactionLivestock.find(entry => entry.id === 'tx-housed');
assert.equal(persistedOutdoor.resourceTicks || 0, 0, 'outdoor adult remains production-blocked in a fresh-snapshot save');
assert.equal(persistedOutdoor.barnId, null, 'temporary outdoor sentinel never reaches the persisted fresh snapshot');
assert.equal(persistedHoused.resourceTicks, 1, 'housed production persists even when another adult lives outdoors and every load returns a fresh snapshot');
animalDeps.loadWorldLivestock = savedLoadWorldLivestock;
animalDeps.saveWorldLivestock = savedSaveWorldLivestock;

console.log('livestock Nursery regression tests passed');
