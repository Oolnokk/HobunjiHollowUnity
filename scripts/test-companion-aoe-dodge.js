#!/usr/bin/env node
// Runs the real companion AoE dodge against stub threat owners.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let flasks = [];
const context = { window: { AlchemyFlasks: { pendingSplashes: () => flasks } }, performance: { now: () => 0 }, Math };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/companion-aoe-dodge.js'), 'utf8'), context);
const api = context.window.CompanionAoeDodge;
let wallX = Infinity;
api.init({ TILE: 64, canOccupy: x => x < wallX, sweptMove: (x, y, nx, ny, ok) => {
  let cx = x, cy = y;
  for (let i = 1; i <= 64; i++) { const px = x + (nx - x) * i / 64, py = y + (ny - y) * i / 64; if (!ok(px, py)) break; cx = px; cy = py; }
  return { x: cx, y: cy };
} });

const master = {}, stranger = {};
const pet = extra => ({ id: 'p', areaId: 'farm', health: 10, stamina: 0, x: 660, y: 640, ...extra });
const splash = (source, extra) => [{ id: 'f' + Math.random(), area: 'farm', source, masterThrow: true, x: 10, z: 10, radius: 2, ...extra }];
const distance = c => Math.hypot(c.x - 640, c.y - 640) / 64;
const run = (c, seconds) => { for (let t = 0; t < seconds; t += 1 / 60) api.update(c, 1 / 60, master); };

flasks = splash(master);
let c = pet();
assert(api.update(c, 1 / 60, master)?.handled, "master's throw is dodged on the first frame, with no Stamina");
run(c, 1);
assert(distance(c) >= 2.4, 'ends clear of the splash');
assert.strictEqual(api.update(c, 1 / 60, master), null);
const edge = { x: c.x, y: c.y };
c.x = 640; c.y = 640;
assert(api.keepOut(c, edge.x, edge.y), 'ordinary movement cannot walk back in');

flasks = splash(stranger);
c = pet({ stamina: 50 });
assert.strictEqual(api.update(c, 1 / 60, master), null, 'other throws need a reaction delay');
run(c, 1);
assert(distance(c) >= 2.4);

flasks = splash(stranger);
c = pet(); run(c, 1);
assert(distance(c) < 1, 'no Stamina, no dodge for a stranger\'s blast');

c = pet({ stamina: 50, banditCompanion: true }); run(c, 1);
assert(distance(c) < 1, 'enemy pets ignore other blasts');

flasks = splash(master); wallX = 700;
c = pet(); run(c, 1);
assert(distance(c) >= 2.4 && c.x < 700, 'picks a route around terrain');

c = pet({ prone: true }); run(c, 1);
assert.strictEqual(c.x, 660, 'a knocked-down animal cannot roll');

context.window.PersistentGroundFire = { intersects: (area, x) => x >= 11 };
c = pet({ x: 720 });
assert(api.keepOut(c, 660, 640), 'does not step into burning ground');
assert.strictEqual(c.x, 660);

flasks = [];
context.window.PersistentGroundFire = {
  intersects: (area, x, z) => Math.hypot(x - 10, z - 10) < 2,
  patchesAt: (area, x, z) => Math.hypot(x - 10, z - 10) < 2 ? [{ id: 'fire', area, x: 10, z: 10, radius: 2.5, hazard: true }] : [],
};
c = pet();
run(c, 2);
assert(distance(c) >= 2, 'runs out of fire it is standing in, without Stamina');
context.window.PersistentGroundFire = null;

assert.strictEqual(api.update(pet(), 1 / 60, master), null);
console.log('companion AoE dodge OK');
