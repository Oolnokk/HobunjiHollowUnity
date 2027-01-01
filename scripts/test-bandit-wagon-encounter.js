'use strict';
// The random encounter roll in js/bandit-camps.js: when it sends a wagon, and what happens when it cannot.
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const test = require('node:test');

function setup({ share, room = true, roll = 0 }) {
  const hostileObjects = new Set(), log = { wagons: [], foot: 0 };
  const window = {
    BanditCombat: { loadGangConfig: async () => ({}), makeEntity: async () => { log.foot++; return { id: 'f' + log.foot, health: 1 }; } },
    EnemyWagons: {
      encounterShare: () => share,
      startEncounter: async tier => {
        log.wagons.push(tier);
        if (!room) return null;
        const members = [{ id: 'w' + log.wagons.length, health: 10, x: 0, y: 0 }]; members.forEach(c => hostileObjects.add(c));
        return { wagon: {}, members };
      },
    },
    __farmLog() {},
  };
  const context = vm.createContext({ window, document: { getElementById: () => null }, fetch: () => new Promise(() => {}), performance, console, setTimeout, clearTimeout });
  window.WildernessPlacementRules = require('../docs/js/wilderness-placement-rules.js');
  vm.runInContext(fs.readFileSync('docs/js/bandit-camps.js', 'utf8'), context, { filename: 'bandit-camps.js' });
  window.BanditCamps.init({ rnd: () => roll, TILE: 64, getCurrentArea: () => 'zone_a', isZoneArea: () => true, hostileObjects,
    companionObjects: new Set(), player: { x: 0, y: 0, vx: 50, vy: 0 }, clamp: (v, a, b) => Math.max(a, Math.min(b, v)), showToast() {}, debugLog() {} });
  const pass = async s => { for (let t = 0; t < s; t += 5) { window.BanditCamps.updateRandomEncounters(5); await new Promise(r => setImmediate(r)); } };
  return { log, hostileObjects, pass };
}

test('no wagon while the town is small', async () => {
  const g = setup({ share: 0 }); await g.pass(60); assert.equal(g.log.wagons.length, 0);
});
test('the share decides between a wagon and an ambush on foot', async () => {
  const g = setup({ share: 0.5, roll: 0.04 }); await g.pass(5); assert.equal(g.log.wagons.length, 1);
  const h = setup({ share: 0.03, roll: 0.04 }); await h.pass(5); assert.equal(h.log.wagons.length, 0);
});
test('one encounter at a time, with the usual quiet after it', async () => {
  const g = setup({ share: 1 }); await g.pass(60); assert.equal(g.log.wagons.length, 1);
  for (const c of g.hostileObjects) c.health = 0;
  await g.pass(95); assert.equal(g.log.wagons.length, 1, 'cooldown');
  await g.pass(20); assert.equal(g.log.wagons.length, 2);
});
test('no room for a wagon does not start or block anything', async () => {
  const g = setup({ share: 1, room: false }); await g.pass(15); assert.equal(g.log.wagons.length, 3);
});
