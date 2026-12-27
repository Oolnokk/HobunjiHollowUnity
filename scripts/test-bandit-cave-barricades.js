// Cave barricade staging: walls must really seal the deeper stages off.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '../docs/js/bandit-cave-barricades.js'), 'utf8'), sandbox);
const { partition, stageSpawns } = sandbox.window.BanditCaveBarricades;

// Four rooms joined by two-tile corridors, entrance at the west end.
const tiles = [];
for (let col = 0; col < 41; col++) for (let row = 0; row < 8; row++) {
  if ((col >= 8 && col < 12 || col >= 19 && col < 23 || col >= 30 && col < 33) && row !== 3 && row !== 4) continue;
  tiles.push({ col, row });
}
const layout = partition({ tiles, entrance: { col: 0, row: 3 }, blockedKeys: new Set() });
assert.strictEqual(layout.stages.length, 4, 'three walls make four stages');
const key = t => t.col + ',' + t.row;
const walled = new Set(layout.walls.map(key)), floor = new Set(tiles.map(key));
const reach = new Set(['0,3']), queue = [{ col: 0, row: 3 }];
for (const t of queue) for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
  const n = { col: t.col + dc, row: t.row + dr }, k = key(n);
  if (floor.has(k) && !walled.has(k) && !reach.has(k)) { reach.add(k); queue.push(n); }
}
assert(layout.stages[0].every(t => reach.has(key(t))), 'front stage is open to the entrance');
assert(layout.stages.slice(1).flat().every(t => !reach.has(key(t))), 'deeper stages are sealed');
const spawns = stageSpawns(layout, (list, count) => list.slice(-count));
assert.strictEqual(spawns.length, 10, 'the whole gang is placed');
assert(!spawns[0].post && layout.stages[3].some(t => key(t) === key(spawns[0])), 'captain waits deepest, not on a wall');
assert.strictEqual(spawns.filter(s => s.post).length, 4, 'two shooters on the first wall, one on each behind');
const small = spawns.slice(0, 5); // The smallest gang.
assert(small.filter(s => !s.post && layout.stages[0].some(t => key(t) === key(s))).length >= 2, 'a small gang still has a front line');
for (const s of layout.stages) assert(s.length >= tiles.length * 0.12, 'no sliver stages');
console.log('bandit cave barricades OK');
