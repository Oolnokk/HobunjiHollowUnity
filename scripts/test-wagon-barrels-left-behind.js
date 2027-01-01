'use strict';
// A wagon called or sent home never takes the farm's barrels with it; they stay where it stood and go on the map.
const assert = require('node:assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
let store = {}, worldId = 'w';
const context = vm.createContext({ console, performance: { now: () => 0 }, Math, Date, JSON });
context.window = context;
for (const f of ['docs/js/persistent-burdens.js', 'docs/js/burden-deliveries.js']) vm.runInContext(read(f), context);
const saved = context.PersistentBurdens, deliveries = context.BurdenDeliveries;
const letters = [];
context.MailDelivery = { received: () => letters };
saved.init({ worldId: () => worldId, loadStore: () => store, saveStore: next => { store = next; return true; }, getArea: () => 'town' });
const told = [];
saved.registerKind('tradeBarrel', { onCamp: r => { r.sighting = 'letter-1'; told.push(r.id); } });
deliveries.init({ layout: () => ({ cols: 40, rows: 40 }) });
deliveries.registerPoint('p', { label: 'Post', resolve: () => ({ area: 'zoneA', x: 3, z: 4 }) });
deliveries.registerSource({ id: 's', match: r => r.kind === 'tradeBarrel' ? { pointId: 'p' } : null });
const record = saved.create({ kind: 'tradeBarrel', area: 'farm', x: 1, z: 1 });

assert.deepEqual([...deliveries.mapMarkers('zoneA')].map(m => m.label), ['Drop-off: Post'], 'shown as soon as the order is taken');
record.where = 'wagon';
assert.equal(saved.dropped(record.id, { area: 'zoneB', x: 10, z: 11 }), true);
assert.equal(record.where, 'ground');
assert.deepEqual([...deliveries.mapMarkers('zoneB')].map(m => [m.col, m.row]), [[10, 11]]);
assert.equal(store.__persistentBurdens.records[0].at.area, 'zoneB', 'the spot is saved');

saved.leaveAtCamp(record, { zoneId: 'zoneB', homeX: 5, homeY: 5, instance: { id: 'c1', site: { x: 20, y: 20, w: 2, h: 2 } } });
assert.deepEqual(told, [record.id], 'a move to a camp is reported');
assert.equal(deliveries.mapMarkers('zoneB').length, 0, 'not marked until the letter is in');
letters.push({ id: 'letter-1' });
assert.deepEqual([...deliveries.mapMarkers('zoneB')].map(m => [m.col, m.row]), [[21, 21]]);
console.log('ok - barrels left behind and stolen barrels are saved and marked');
