#!/usr/bin/env node
'use strict';
// The shipped CoopFarmObjects in a host and a guest window joined by a plain message queue. The farm (furniture, barns,
// animals) is a stand-in that counts what is built and taken down; what is sent, and what a guest rebuilds, is real.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'docs/js/coop-farm-objects.js'), 'utf8');
const same = (a, b, note) => assert.equal(JSON.stringify(a), JSON.stringify(b), note);
let nowMs = 1000;

function makeWindow(isHost) {
  const log = [], fields = {}, sent = [], worldObjects = new Map(), stations = new Set(), decor = [], animals = new Set(), player = { x: 5, y: 5, vx: 0, vy: 0 };
  const t = { log, fields, sent, worldObjects, stations, decor, animals, player, barns: [], production: [], area: 'farm', whole: true, revision: 1, solid: () => false, inventory: 0, pack: {}, stored: null,
    house: { pieces: [{ id: 'house_starter', col: 1, row: 1 }], fixtures: [], partitions: null }, box: { col: 2, row: 2, w: 1, h: 1, moveTo(c, r) { this.col = c; this.row = r; } } };
  worldObjects.set('2,2', t.box);
  const sections = [{ id: 'home' }];
  const w = {
    __hobunjiGameStarted: true, __hobunjiPlayerProfile: { worldId: 'w1' },
    HobunjiStorageQuota: { getSaveMetaRevision: () => t.revision },
    WorldMetaStore: { readField: (_, name) => fields[name] && structuredClone(fields[name]), saveField: (_, name, value) => { fields[name] = structuredClone(value); t.revision++; return true; } },
    FarmExpansion: { bounds: { sections }, restore(state) { log.push('land'); this.bounds = { sections: [...sections, ...state.open.map(id => ({ id }))] }; } },
    FarmEditor: {
      placedRecords: () => (t.whole ? { furniture: [...stations].map(s => ({ key: s.furnitureKey, col: s.col, row: s.row, rotYDeg: s.rot, ...(s.job ? { job: s.job } : {}) })), decor: decor.map(d => d.record),
        buildings: t.barns.map(({ live, ...b }) => b), production: t.production, house: t.house, objects: { sellCrate: [t.box.col, t.box.row], supplyBox: null, birdCoop: null } } : null),
      demolishedCabins: () => [], saveFarmLayout: () => { t.saves = (t.saves || 0) + 1; }, whileRestoring: work => work(), isRestoringLayout: () => false, storePlaced: records => { t.stored = structuredClone(records); },
      restoreHousePieces: ({ housePieces }) => { t.house = { ...t.house, pieces: housePieces }; log.push('house'); }, rebuildInterior: () => log.push('rooms'),
      restoreDecorRecord: record => { decor.push({ id: record.id, record }); log.push('+' + record.id); },
    },
    FarmhouseRoomPlanner: { restore() {} }, HousePieces: { loadFixtureInventory() {} }, MessengerCoop: { restore() {} }, FarmTroughs: { refreshVisual: id => log.push('trough ' + id) },
    FarmBuildings: { removeShared: id => { t.barns = t.barns.filter(b => b.id !== id); log.push('-' + id); }, spawnEntry: b => log.push('+' + b.id), refreshConnections() {} },
    FarmProduction: { applyShared: (set, gone) => { t.production = t.production.filter(p => !gone.includes(p.id) && !set.some(s => s.id === p.id)).concat(set); } },
    FarmAnimals: {
      clearVatWorkerPose() {}, setHerdFollowed: value => { t.followed = value; }, followTo: (a, col, row, home) => { a.col = col; a.row = row; a._barnHome = home; },
      removeLive: id => { for (const a of animals) if (a.livestockId === id) { animals.delete(a); log.push('-' + id); } },
      respawnWorldLivestock: () => { for (const r of fields.livestock || []) if (r.barnId && ![...animals].some(a => a.livestockId === r.id)) { animals.add({ livestockId: r.id, col: 0, row: 0 }); log.push('+' + r.id); } },
    },
    FarmAccess: { ownCabinHomeId: () => t.cabin || null },
    BarnIncubator: { reload: () => log.push('incubators') },
  };
  const ctx = { window: w, performance: { now: () => nowMs }, console, structuredClone };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  t.station = (key, col, row, rot = 0, job = null) => ({ id: 'processor_' + key, furnitureKey: key, col, row, rot, job, setSharedJob(next) { this.job = next; log.push('batch'); }, getJob() { return this.job; },
    takeGuestLoad({ itemKey, work, characterId, job: sent }) { if (this.job) return { ok: false, message: 'busy' }; this.job = { inputStars: sent.inputStars, outputs: [{ key: itemKey + 'Flour' }], work, ...(sent.coopOwner ? { coopOwner: characterId } : {}) }; return { ok: true }; },
    takeGuestCollect({ characterId, emptied }) { if (!this.job || (emptied && this.job.coopOwner !== characterId)) return { ok: false, message: 'no' }; this.job = null; t.delivered = (t.delivered || 0) + (emptied ? 0 : 1); return { ok: true, message: emptied ? '' : 'stored' }; }, reset: () => log.push('-' + key) });
  w.CoopFarmObjects.init({
    TILE: 10, worldObjects, processingFurnitureObjects: stations, interiorFurnitureObjects: decor, animalObjects: animals, PROCESSING_FURNITURE_DEFS: { vat: {}, mill: {} }, DECORATIVE_FURNITURE_DEFS: { stool: {}, lamp: {} },
    furnitureHomeId: record => record.ownerPieceId || null, giveIngredient: (key, stars) => { t.pack[key + stars] = (t.pack[key + stars] || 0) + 1; }, takeGoods: (key, stars, count) => { t.pack[key + stars] = (t.pack[key + stars] || 0) - count; },
    giveFurniture: (key, count) => { t.bag = t.bag || {}; t.bag[key] = (t.bag[key] || 0) + count; },
    getPlayer: () => player, getCurrentArea: () => t.area, getFarmBuildings: () => t.barns, getShippingBox: () => t.box, getSupplyBox: () => null, setSupplyBox() {},
    makeProcessingFurniture: (col, row, key, job, rot) => { log.push('+' + key); return t.station(key, col, row, rot, job); },
    disposeDecorativeFurniture: (obj, refund) => { decor.splice(decor.indexOf(obj), 1); if (refund) t.inventory++; log.push('-' + obj.id); },
    unregisterSavedWallMount() {}, openFarmSection: section => log.push('open ' + section.id), canStandAt: (x, y) => !t.solid(Math.floor(x / 10), Math.floor(y / 10)),
    isMovingBetweenAreas: () => false, leaveBuilding: () => { t.area = 'farm'; log.push('left'); }, leaveHouse() {}, discardBarnInteriors: () => log.push('barn rooms'), refreshActionBar() {}, showToast: m => { t.toast = m; }, debugLog() {},
  });
  w.CoopFarmObjects.begin({ isHost, peers: () => new Map([['peer', 1]]).keys(), areaOf: () => 'farm', send: body => sent.push(structuredClone(body)) });
  return Object.assign(t, { api: w.CoopFarmObjects, w, save: (name, value) => w.WorldMetaStore.saveField('w1', name, value) });
}

const host = makeWindow(true), guest = makeWindow(false);
const deliver = () => { for (const m of host.sent.splice(0)) { if (m.k === 'w:farm') guest.api.receive(m); else guest.api.onHerd(m); } };
const tick = () => { nowMs += 1100; host.api.frame(nowMs, true); deliver(); guest.api.frame(nowMs, false); const done = guest.log.splice(0); host.log.length = 0; return done; };
const piece = (id, extra = {}) => ({ id, record: { id, key: id, col: 1, row: 1, ...extra } });

// Joining: the guest's copy is brought to the host's state, and only what differs is touched.
host.decor.push(piece('bed'), piece('table'), piece('chair', { tableId: 'table' })); host.stations.add(host.station('vat', 4, 4));
guest.decor.push(piece('bed'), piece('old')); host.barns.push({ id: 'barn1', kind: 'barn', tier: 'small', col: 6, row: 6, troughs: [] });
host.save('livestock', [{ id: 'cow', kind: 'nelk', barnId: 'barn1', heartLevel: 1 }]);
guest.api.receive(JSON.parse(JSON.stringify(host.api.everything()))); host.sent.length = 0;
let done = guest.log.splice(0);
for (const step of ['-old', '+table', '+chair', '+vat', '+barn1', '+cow']) assert.ok(done.includes(step), step);
assert.ok(!done.includes('+bed') && !done.includes('house'), 'what already matches is left alone');
same(guest.stored.decor.map(d => d.id).sort(), ['bed', 'chair', 'table']);
assert.equal(guest.worldObjects.get('4,4')?.furnitureKey, 'vat');
tick();

// Nothing changed: nothing is sent or rebuilt.
same(tick(), []); assert.equal(host.sent.length, 0);

// Moving a table sets its chairs again; nothing is refunded.
host.decor.find(d => d.id === 'table').record = { ...piece('table').record, col: 9 };
done = tick(); for (const step of ['-table', '-chair', '+table', '+chair']) assert.ok(done.includes(step), step);
assert.ok(!done.includes('+bed')); assert.equal(guest.inventory, 0); assert.equal(guest.decor.length, 3);

// A batch or a filled trough changes in place; a turned station is set again.
const vat = [...host.stations][0]; vat.job = { outputs: [{ key: 'wine' }] }; same(tick(), ['batch']);
assert.equal([...guest.stations][0].job.outputs[0].key, 'wine');
host.barns[0].troughs = [{ slots: ['plantFodder'] }]; same(tick(), ['trough barn1']);
vat.rot = 90; same(tick(), ['-vat', '+vat']); assert.equal(guest.stations.size, 1);

// A station moved onto the place another one left.
host.stations.add(host.station('mill', 5, 4)); tick();
const mill = [...host.stations][1]; host.stations.delete(vat); mill.col = 4; tick();
same([...guest.stations].map(s => [s.furnitureKey, s.col]), [['mill', 4]]); assert.equal(guest.worldObjects.get('4,4')?.furnitureKey, 'mill'); assert.ok(!guest.worldObjects.has('5,4'));

// Hearts and the like leave the animal standing; a new home sets it again.
host.save('livestock', [{ id: 'cow', kind: 'nelk', barnId: 'barn1', heartLevel: 2 }]); same(tick(), []); assert.equal(guest.fields.livestock[0].heartLevel, 2);
host.save('livestock', [{ id: 'cow', kind: 'nelk', barnId: 'barn1' }, { id: 'pig', kind: 'moot', barnId: 'barn1' }]); same(tick(), ['+pig']);
host.save('livestock', [{ id: 'pig', kind: 'moot', barnId: 'barn1' }]); same(tick(), ['-cow']);

// The herd stands where the host's does, and the guest's own animals stop deciding for themselves.
host.animals.add({ livestockId: 'pig', col: 7, row: 8, _barnHome: false }); tick(); tick();
same([...guest.animals].map(a => [a.col, a.row]), [[7, 8]]); assert.equal(guest.followed, true);
nowMs += 5000; guest.api.frame(nowMs, false); assert.equal(guest.followed, false, 'a silent host lets go of them');

// A barn built over the guest: moved to free ground. One they are inside: shown out, and its rooms made again.
host.barns.push({ id: 'barn2', kind: 'barn', tier: 'small', col: 0, row: 0, troughs: [] }); guest.solid = (c, r) => c >= 0 && c < 2 && r >= 0 && r < 2;
tick(); assert.ok(!guest.solid(Math.floor(guest.player.x / 10), Math.floor(guest.player.y / 10)), 'freed'); guest.solid = () => false;
guest.area = 'map_i_barn_barn1'; host.barns[1].col = 3; done = tick(); assert.equal(guest.area, 'map_i_barn_barn1', 'another barn is none of their business'); assert.ok(!done.includes('barn rooms'));
host.barns.shift(); done = tick(); assert.ok(done.includes('left') && done.includes('barn rooms')); same(guest.barns.map(b => b.id), ['barn2']);

// The shipping box moves with the farm; rooms follow the host.
host.box.moveTo(8, 8); tick(); same([guest.box.col, guest.box.row], [8, 8]); assert.equal(guest.worldObjects.get('8,8'), guest.box); assert.ok(!guest.worldObjects.has('2,2'));
host.house = { ...host.house, pieces: [{ id: 'house_starter', col: 3, row: 1 }] }; done = tick(); assert.ok(done.indexOf('house') >= 0 && done.indexOf('rooms') > done.indexOf('house'));

// New land is announced before the next tiles go out.
host.save('farmExpansion', { open: ['ne'] }); host.w.FarmExpansion.bounds = { sections: [] };
host.api.beforeTiles(); assert.equal(host.sent[0]?.k, 'w:farm'); same(host.sent[0].whole.expansion, { open: ['ne'] }); deliver(); assert.ok(guest.log.includes('open ne'));

// A host farm that is loading or not whole never reads as "everything was removed".
host.whole = false; host.decor.length = 0; same(tick().filter(step => step.startsWith('-')), []); assert.equal(guest.decor.length, 3);

// A guest's own cabin: what they place, move and take away reaches the host's farm and stays as they left it.
host.whole = true; host.decor.length = 0; tick();
const home = 'home:bo', cabin = (id, extra = {}) => piece(id, { key: 'stool', area: 'interior', ownerPieceId: home, ...extra });
host.decor.push(cabin('bedside')); guest.cabin = home; tick(); tick();
const change = work => { work(guest.decor); guest.api.noteLayoutSaved(); nowMs += 20; guest.api.frame(nowMs, false); };
const answer = (builtHome = home) => {
  for (const m of guest.sent.splice(0)) if (m.k === 'w:home') host.api.takeHome('bo', builtHome, m);
  for (const m of host.sent.splice(0)) { if (m.k === 'w:homeDone') guest.api.onHomeDone(m); else if (m.k === 'w:farm') guest.api.receive(m); }
};
const ids = t => t.decor.map(d => d.id + d.record.col).sort(), put = (d, next) => { const i = d.findIndex(o => o.id === next.id); if (i < 0) d.push(next); else d[i] = next; };
guest.api.noteLayoutSaved(); guest.api.frame(nowMs += 20, false); assert.equal(guest.sent.length, 0, 'a save without a change tells nothing');
change(d => d.push(cabin('mine'))); guest.log.length = 0; answer();
same(ids(host), ['bedside1', 'mine1']); assert.ok(host.saves >= 1); same(guest.log, [], 'the guest keeps the piece it built'); assert.equal(guest.api.debug().pending, 0); assert.equal(guest.api.takeSaveRequest(), true);
change(d => { put(d, cabin('mine', { col: 5 })); d.splice(d.findIndex(o => o.id === 'bedside'), 1); }); answer(); same(ids(host), ['mine5']); same(ids(guest), ['mine5']); assert.equal(guest.bag, undefined, 'nothing is given twice');

// Something else changes on the farm before the host has heard of it: the piece in between stays.
change(d => d.push(cabin('late'))); host.decor.push(piece('lamp')); nowMs += 1100; host.api.frame(nowMs, true); deliver(); same(ids(guest), ['lamp1', 'late1', 'mine5']); answer(); same(ids(host), ['lamp1', 'late1', 'mine5']);

// Not their home (any more), somebody else's piece, or not furniture: the host's farm stands and the bag follows.
change(d => d.push(cabin('no'))); answer(null); same(ids(host), ['lamp1', 'late1', 'mine5']); same(ids(guest), ids(host)); same(guest.bag, { stool: 1 }); assert.ok(guest.toast);
change(d => d.splice(d.findIndex(o => o.id === 'late'), 1)); answer(null); same(ids(guest), ids(host)); same(guest.bag, { stool: 0 }, 'a piece that stays is not in the bag as well');
host.api.takeHome('bo', home, { seq: 9, gone: ['lamp'], set: [{ ...piece('lamp').record, key: 'stool', area: 'interior', ownerPieceId: home }, cabin('x', { key: 'toString' }).record, cabin('y', { ownerPieceId: 'home:cy' }).record, cabin('z', { col: 'a' }).record, null] });
same(ids(host), ['lamp1', 'late1', 'mine5']); assert.equal(host.sent.at(-1).refused, 6); host.sent.length = 0;

// The connection drops before the host heard: after coming back the piece is in the bag again.
change(d => d.push(cabin('lost'))); guest.sent.length = 0; guest.api.end();
guest.api.begin({ isHost: false, hostId: 'h', peers: () => [].values(), areaOf: () => null, send: body => guest.sent.push(structuredClone(body)) });
guest.api.receive(JSON.parse(JSON.stringify(host.api.everything()))); host.sent.length = 0;
same(ids(guest), ids(host)); same(guest.bag, { stool: 1 }); assert.equal(guest.api.debug().pending, 0);

// The host's farm is loading: the change waits.
change(d => d.push(cabin('wait'))); host.whole = false; answer(); assert.ok(!ids(host).includes('wait1')); host.whole = true; host.api.frame(nowMs += 20, true); answer(); assert.ok(ids(host).includes('wait1')); assert.equal(guest.api.debug().pending, 0);

// A guest at a processing station. load/empty are what js/game.js does before it tells this module.
host.stations.clear(); host.stations.add(host.station('mill', 20, 20)); tick();
const at = t => [...t.stations].find(s => s.col === 20 || s.col === 21), load = (key, extra = {}) => { at(guest).job = { inputStars: 4, outputs: [{ key: key + 'Flour' }], ...extra }; guest.api.stationLoaded(at(guest), key); };
let farmhand = 'bo';
const talk = (drop = 0) => { // drop 1: the request is lost, 2: the answer is.
  const asked = guest.sent.splice(0); if (drop === 1) return;
  for (const m of asked) if (m.k === 'w:work') host.api.takeWork('bo', farmhand, m);
  for (const m of host.sent.splice(0)) { if (m.k === 'w:farm') guest.api.receive(m); else if (m.k === 'w:workDone' && drop !== 2) guest.api.onWorkDone(m); }
};
const reconnect = () => { guest.api.end(); guest.api.begin({ isHost: false, hostId: 'h', peers: () => [].values(), areaOf: () => null, send: body => guest.sent.push(structuredClone(body)) }); guest.api.receive(JSON.parse(JSON.stringify(host.api.everything()))); host.sent.length = 0; };
load('corn'); assert.ok(at(guest).job.work); tick(); assert.ok(at(guest).job, 'still shown while the host has not answered');
talk(); assert.equal(at(host).job.work, at(guest).job.work); assert.equal(at(host).job.inputStars, 4); same(guest.pack, {}); assert.equal(guest.api.debug().asked, 0); assert.equal(guest.api.takeSaveRequest(), true);

// Ready: the host delivers it once, also after the station was moved and however often it is asked for.
at(host).col = 21; tick(); assert.equal(at(guest).col, 21);
guest.api.askStationDelivery(at(guest)); guest.api.askStationDelivery(at(guest)); talk(2); reconnect(); talk();
assert.equal(host.delivered, 1); assert.equal(at(host).job, null); assert.ok(!at(guest).job); assert.equal(guest.toast, 'stored');

// Refused: somebody was faster, or not a farmhand. The ingredient goes back once and the host's batch is shown.
at(host).job = { outputs: [{ key: 'wine' }], inputStars: 2 }; load('corn'); talk(); same(guest.pack, { corn4: 1 }); assert.equal(at(guest).job.outputs[0].key, 'wine');
at(host).job = null; tick(); farmhand = null; load('corn'); talk(); same(guest.pack, { corn4: 2 }); assert.ok(!at(guest).job); assert.equal(at(host).job, null); farmhand = 'bo';

// The connection drops with the request, or with the answer: it is asked again and runs once.
load('oat'); talk(1); reconnect(); assert.ok(at(guest).job); talk(); assert.equal(at(host).job.outputs[0].key, 'oatFlour'); at(host).job = null; tick();
load('rye'); talk(2); const running = at(host).job; reconnect(); talk(); assert.equal(at(host).job, running); same(guest.pack, { corn4: 2 }); assert.equal(at(guest).job.outputs[0].key, 'ryeFlour');
at(host).job = null; reconnect(); tick();

// A batch for their own bag: only they empty it. If it was gone, the goods go too.
load('hide', { coopOwner: 'bo' }); talk(); const mineNow = at(guest).job; at(guest).job = null; guest.api.stationEmptied(at(guest), mineNow); tick(); assert.ok(!at(guest).job, 'not refilled meanwhile'); talk(); assert.equal(at(host).job, null); same(guest.pack, { corn4: 2 });
load('hide', { coopOwner: 'bo' }); talk(); const gone = at(guest).job; at(host).job = null; at(guest).job = null; guest.api.stationEmptied(at(guest), gone); talk(); same(guest.pack, { corn4: 2, hideFlour4: -1 });

// A broken record does not stop the others.
const warn = console.warn; console.warn = () => {};
guest.api.receive({ set: { furniture: [{ key: '__proto__', col: 1, row: 1 }, null, 5, { key: 'vat', col: 12, row: 12 }], decor: 'x' }, gone: 7, whole: [] });
console.warn = warn; assert.ok([...guest.stations].some(s => s.col === 12)); assert.equal(guest.decor.length, host.decor.length);
console.log('coop farm objects: ok');
