'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadModules(extra = {}) {
  const window = { ...extra };
  const context = vm.createContext({ window, structuredClone, console });
  for (const file of ['wagon-liveries', 'wagon-draft-swap', 'wagon-reins-menu']) {
    vm.runInContext(read('docs/js/vehicles/' + file + '.js'), context);
  }
  return window;
}

const record = () => ({
  id: 'wagon_1', name: 'Wagon 1', livestockId: 'farm_1',
  finish: { sides: 'dye_red', wheels: 'dye_blue' },
  paint: { sides: { patternId: 'stars', dyeId: 'dye_gold' } },
  overpass: { left: { patternId: 'waves', pattern: { motif: 'w' }, dyeId: null } },
  cargo: [{ id: 'cask', kind: 'shattercask' }],
});

test('livery snapshot carries only finish/paint/overpass and materializes motifs', () => {
  const { WagonLiveries } = loadModules();
  const snapshot = WagonLiveries.snapshotOf(record(), id => ({ motif: id }));
  assert.deepEqual(Object.keys(snapshot).sort(), ['finish', 'overpass', 'paint']);
  assert.equal(snapshot.paint.sides.pattern.motif, 'stars');
  assert.equal(snapshot.overpass.left.pattern.motif, 'w');
  snapshot.finish.sides = 'mutated';
  assert.equal(record().finish.sides, 'dye_red');
});

test('temporary livery never mutates the wagon record (save isolation)', () => {
  const { WagonLiveries } = loadModules();
  const wagon = record();
  const before = structuredClone(wagon);
  const worn = WagonLiveries.applyToRecord(wagon, { finish: { sides: 'dye_green' }, paint: {}, overpass: {} });
  assert.equal(worn.finish.sides, 'dye_green');
  assert.equal(worn.livestockId, 'farm_1');
  assert.deepEqual(wagon, before);
  // Reverting is just dropping the override: the record is byte-identical.
  assert.equal(JSON.stringify(wagon), JSON.stringify(before));
});

test('collection normalization: corrupt slot empties, others survive, newer version read-only', () => {
  const { WagonLiveries } = loadModules();
  const collection = WagonLiveries.normalizeCollection({
    version: 1,
    slots: [{ name: 'A', finish: { sides: 'x' } }, 'garbage', null, { name: 'B' }, { name: 'C' }, { name: 'overflow' }],
  });
  assert.equal(collection.slots.length, 5);
  assert.equal(collection.slots[0].name, 'A');
  assert.equal(collection.slots[1], null);
  assert.equal(collection.slots[3].name, 'B');
  assert.equal(WagonLiveries.usedCount(collection), 3);
  assert.equal(WagonLiveries.normalizeCollection({ version: 99, slots: [] }).readOnly, true);
  assert.equal(WagonLiveries.normalizeCollection(null).slots.every(slot => slot === null), true);
});

test('livery CRUD through CharacterMetaSave with cap, rename, duplicate, delete, rollback', () => {
  let stored = null, failWrites = false;
  const window = loadModules({
    CharacterMetaSave: {
      META_KEY: 'meta',
      update(mutator) {
        if (failWrites) return false;
        const character = { id: 'c1', wagonLiveries: stored };
        mutator(character, {});
        stored = character.wagonLiveries;
        return true;
      },
    },
    __hobunjiPlayerProfile: { characterId: 'c1' },
  });
  // readRaw reads localStorage; provide it via the vm global in a second load.
  const context = vm.createContext({
    window, structuredClone, console,
    localStorage: { getItem: () => JSON.stringify({ characters: [{ id: 'c1', wagonLiveries: stored }] }) },
  });
  vm.runInContext(read('docs/js/vehicles/wagon-liveries.js'), context);
  const L = window.WagonLiveries;

  for (let i = 0; i < 5; i++) assert.equal(L.saveCurrent(record()).ok, true);
  assert.equal(L.saveCurrent(record()).ok, false); // Cap of 5.
  assert.equal(L.collection().slots.filter(Boolean).length, 5);
  assert.equal(L.rename(0, '  Crimson  ').livery.name, 'Crimson');
  assert.equal(L.rename(0, '   ').ok, false);
  assert.equal(L.duplicate(0).ok, false); // Full.
  assert.equal(L.remove(4).ok, true);
  assert.equal(L.duplicate(0).livery.name, 'Crimson copy');
  const overwritten = L.overwrite(1, { finish: { bed: 'dye_black' }, paint: {}, overpass: {} });
  assert.equal(overwritten.livery.finish.bed, 'dye_black');
  failWrites = true;
  assert.equal(L.remove(0).ok, false); // Rollback: nothing deleted.
  assert.equal(L.collection().slots[0].name, 'Crimson');
});

test('draft eligibility and swap geometry keep animals out of the shafts', () => {
  const { WagonDraftSwap } = loadModules();
  assert.equal(WagonDraftSwap.eligibility({ id: 'a' }, 'mount').ok, true);
  assert.equal(WagonDraftSwap.eligibility({ id: 'a', stowed: true }, 'mount').ok, false);
  assert.equal(WagonDraftSwap.eligibility({ id: 'a', baby: true }, 'mount').ok, false);
  assert.equal(WagonDraftSwap.eligibility({ id: 'a' }, 'companion').ok, false);
  const plan = WagonDraftSwap.plan({ x: 10, z: 10, heading: 0 }, 1);
  assert.ok(plan.runOffTarget.x > 10 && plan.runOffTarget.z > 10); // Forward-side veer.
  assert.ok(plan.spawn.x > 10 && plan.spawn.z < 10); // Opposite front quadrant.
  assert.ok(plan.staging.x > 10 && plan.staging.z < 10);
});

test('swap controller: simultaneous run-off/run-in, hitch, resume, timeout, cancel', () => {
  const { WagonDraftSwap } = loadModules();
  const entities = new Map();
  const despawned = [];
  let hitched = null;
  const host = {
    positionOf: e => entities.get(e),
    moveEntity: (e, at) => entities.set(e, { ...at }),
    despawn: e => { despawned.push(e); entities.delete(e); },
    hitchSlot: () => ({ x: 11.2, z: 10 }),
    onHitch: (e, descriptor, resume) => { hitched = { e, descriptor, resume }; },
  };
  const controller = WagonDraftSwap.createController(host);
  entities.set('out', { x: 11.2, z: 10 });
  entities.set('in', WagonDraftSwap.plan({ x: 10, z: 10, heading: 0 }, 1).spawn);
  assert.equal(controller.begin({
    outgoing: 'out', incoming: 'in', descriptor: { stableId: 'm1', kind: 'uumkaoii', name: 'Pip' },
    pose: { x: 10, z: 10, heading: 0 }, resumeCruise: true, side: 1,
  }), true);
  assert.equal(controller.busy(), true);
  let result = null;
  for (let i = 0; i < 600 && result !== 'hitched'; i++) result = controller.update(1 / 30, { x: 10, z: 10, heading: 0 });
  assert.equal(result, 'hitched');
  assert.equal(hitched.e, 'in');
  assert.equal(hitched.resume, true);
  assert.deepEqual(entities.get('in'), { x: 11.2, z: 10 });
  for (let i = 0; i < 200 && controller.runOffCount; i++) controller.update(1 / 30, { x: 10, z: 10, heading: 0 });
  assert.deepEqual(despawned, ['out']);

  // Timeout snaps a stuck run-in to the slot; cancel despawns everything.
  entities.set('in2', { x: 100, z: 100 });
  controller.begin({ outgoing: null, incoming: 'in2', descriptor: { kind: 'x', name: 'X' }, pose: { x: 10, z: 10, heading: 0 }, side: -1 });
  controller.update(WagonDraftSwap.TIMEOUT + 0.1, { x: 10, z: 10, heading: 0 });
  assert.equal(hitched.e, 'in2');
  entities.set('in3', { x: 20, z: 20 });
  controller.begin({ outgoing: null, incoming: 'in3', descriptor: { kind: 'x', name: 'X' }, pose: { x: 10, z: 10, heading: 0 }, side: 1 });
  controller.cancel();
  assert.equal(controller.busy(), false);
  assert.ok(despawned.includes('in3'));
});

test('reins menu rows: restore, eligibility reasons, livery revert', () => {
  const window = loadModules();
  const rows = window.WagonReinsMenu.buildDraftRows({
    farmName: 'Bess', overrideId: 'm1', canSwap: true, stowedCount: 0,
    mounts: [
      { entry: { id: 'm1', kind: 'uumkaoii', name: 'Pip' }, role: 'mount', label: 'Uumkaoii' },
      { entry: { id: 'm2', kind: 'uumkaoii', name: 'Pup', baby: true }, role: 'mount', label: 'Uumkaoii' },
    ],
  });
  assert.equal(rows[0].disabled, false);
  assert.equal(rows[1].disabled, true); // Already hitched.
  assert.match(rows[2].reason, /baby/);
  const liveries = window.WagonReinsMenu.buildLiveryRows({
    collection: { slots: [{ id: 'l1', name: 'Crimson', finish: { sides: 'dye_red' } }, null, null, null, null] },
    tempId: 'l1', dyeHex: () => '#f00',
  });
  assert.equal(liveries[0].disabled, false); // Revert available.
  assert.equal(liveries[1].disabled, true); // Wearing.
  assert.equal(liveries[1].swatches.join(','), '#f00');
});

test('garage applyLivery writes current livery only through edit()', () => {
  const window = loadModules();
  let wagons = [record()];
  const context = vm.createContext({ window, structuredClone, console });
  vm.runInContext(read('docs/js/vehicles/wagon-garage.js'), context);
  window.VehicleDefs = { wagon: { maxOwned: 3, cost: {} }, draftFor: () => ({}) };
  window.WagonGarage.init({
    loadWagons: () => structuredClone(wagons),
    saveWagons: list => { wagons = list; return true; },
    loadLivestock: () => [], canManage: () => true, canSummon: () => true,
    inventory: {}, itemLabel: k => k, creatureLabel: k => k, isMountable: () => false,
    showToast() {}, clampInventoryStack() {}, buildInventoryGrid() {}, saveMemberWorldData() {},
  });
  const result = window.WagonGarage.applyLivery('wagon_1', { finish: { sides: 'dye_green' }, paint: {}, overpass: {} });
  assert.equal(result.ok, true);
  assert.equal(wagons[0].finish.sides, 'dye_green');
  assert.equal(wagons[0].livestockId, 'farm_1');
  assert.equal(wagons[0].cargo.length, 1);
  const preview = window.WagonGarage.preview(wagons[0], { livery: { finish: { sides: 'dye_pink' }, paint: {}, overpass: {} } });
  assert.equal(preview.finish.sides, 'dye_pink');
  assert.equal(wagons[0].finish.sides, 'dye_green');
});

test('audit fold: busy ids cover incoming and run-off animals', () => {
  const { WagonDraftSwap } = loadModules();
  const entities = new Map([['out', { x: 11, z: 10 }], ['in', { x: 20, z: 5 }]]);
  const controller = WagonDraftSwap.createController({
    positionOf: e => entities.get(e),
    moveEntity: (e, at) => entities.set(e, { ...at }),
    despawn: e => entities.delete(e),
    hitchSlot: () => ({ x: 11.2, z: 10 }),
    onHitch() {},
  });
  controller.begin({
    outgoing: 'out', outgoingId: 'm-out', incoming: 'in',
    descriptor: { stableId: 'm-in', kind: 'uumkaoii', name: 'Pip' },
    pose: { x: 10, z: 10, heading: 0 }, side: 1,
  });
  assert.equal(controller.busyIds().sort().join(','), 'm-in,m-out');
  controller.cancel();
  assert.equal(controller.busyIds().length, 0);
  assert.equal(WagonDraftSwap.spawnCandidates({ x: 0, z: 0, heading: 0 }, 1).length, 4);
});

test('audit fold: deep corrupt normalization, empty slot, duplicate ids, overflow read-only', () => {
  const { WagonLiveries } = loadModules();
  const collection = WagonLiveries.normalizeCollection({
    version: 1,
    slots: [
      {},
      { id: 'same', name: 'A', finish: { sides: 123, bed: 'dye_x' }, paint: { sides: { patternId: 5, dyeId: 'dye_y', pattern: { motifDataUrl: 'x'.repeat(300000) } } } },
      { id: 'same', name: 'B', finish: { sides: 'dye_z' } },
      null, null,
      { id: 'overflow', name: 'C' },
    ],
  });
  assert.equal(collection.slots[0], null);
  assert.equal(JSON.stringify(collection.slots[1].finish), JSON.stringify({ bed: 'dye_x' }));
  assert.equal(collection.slots[1].paint.sides.patternId, undefined);
  assert.equal(collection.slots[1].paint.sides.pattern, undefined); // Oversized motif dropped.
  assert.notEqual(collection.slots[1].id, collection.slots[2].id);
  assert.equal(collection.readOnly, true); // Six slots: never truncated by a write.
});

test('audit fold: collection reads only the profile character, never a fallback', () => {
  const stored = { version: 1, slots: [{ id: 'l1', name: 'Theirs', finish: { sides: 'dye_red' } }, null, null, null, null] };
  const load = profile => {
    const window = loadModules({ __hobunjiPlayerProfile: profile });
    const context = vm.createContext({
      window, structuredClone, console,
      localStorage: { getItem: () => JSON.stringify({ characters: [{ id: 'c1', wagonLiveries: stored }, { id: 'c2' }] }) },
    });
    vm.runInContext(read('docs/js/vehicles/wagon-liveries.js'), context);
    return window.WagonLiveries;
  };
  assert.equal(load({ characterId: 'c1' }).count(), 1);
  assert.equal(load({ characterId: 'c2' }).count(), 0);
  assert.equal(load({}).count(), 0);
  assert.equal(load(null).count(), 0);
});

test('audit fold: customMotifId snapshots embed the resident motif; cargo is not cloned', () => {
  const window = loadModules({ MotifStore: { peekMotif: id => (id === 'motif1' ? 'data:image/png;base64,AAA' : null), loadMotif: async () => null } });
  const snapshot = window.WagonLiveries.snapshotOf({
    finish: {}, overpass: {},
    paint: { sides: { patternId: 'custom', pattern: { customMotifId: 'motif1' } } },
  }, null);
  assert.equal(snapshot.paint.sides.pattern.motifDataUrl, 'data:image/png;base64,AAA');
  const wagon = record();
  const worn = window.WagonLiveries.applyToRecord(wagon, snapshot);
  assert.equal(worn.cargo, wagon.cargo); // Shared by reference, not deep-cloned.
  assert.notEqual(worn.paint, wagon.paint);
});
