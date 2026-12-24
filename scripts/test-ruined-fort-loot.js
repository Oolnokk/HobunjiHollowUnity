#!/usr/bin/env node
'use strict';
// Ruined fort loot: what an armory may roll, how shelf stock is arranged, and
// that looted weapons stay out of the forge's unlocks.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = file => fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8');
const window = {};
vm.runInNewContext(read('js/ruined-fort-loot.js'), { window, console });
const loot = window.RuinedFortLoot;

// Weapons: one, sometimes two in the best forts; never Hachutu or Porakaneki arms.
const seen = {}, counts = {};
for (let seed = 1; seed <= 6000; seed++) {
  const tier = 4 + seed % 4, rolls = loot.weaponRolls(seed * 2654435761 >>> 0, tier);
  assert(rolls.length === 1 || (rolls.length === 2 && tier >= 6), `tier ${tier}: ${rolls.length} weapons`);
  counts[tier + ':' + rolls.length] = true;
  for (const w of rolls) {
    seen[w.shape] = (seen[w.shape] || 0) + 1;
    assert(!/hachutu|porakaneki/i.test(w.shape), w.shape);
    if (w.shape === 'dagger' || w.shape === 'fishingmace') assert.strictEqual(w.place, 'table', `${w.shape} only lies on tables`);
    else if (w.place !== 'table') assert.strictEqual(w.place, /^(fishingspear|bshuakauitl|plainsSword)$/.test(w.shape) ? 'rack' : 'hook', w.shape);
  }
}
assert(counts['7:2'] && !counts['5:2']);
for (const [common] of loot.COMMON) for (const rare of loot.RARE) assert(seen[common] > seen[rare] * 2, `${common} is commoner than ${rare}`);
assert(!loot.SHAPE_WEIGHTS.some(([shape]) => /hachutu|porakaneki/i.test(shape)));

// Heaps rise toward the middle; clusters stay side by side on the board.
let n = 0;
const rng = () => { n = (n * 1103515245 + 12345) % 2147483648; return n / 2147483648; };
for (let run = 0; run < 200; run++) {
  const heap = loot.heap(3 + run % 4, rng);
  for (let i = 1; i < heap.length; i++) assert(heap[i].normal > heap[i - 1].normal, 'each piece lies on the last');
  assert(Math.hypot(heap[heap.length - 1].u, heap[heap.length - 1].v) < 0.001, 'the top piece is in the middle');
  assert(Math.hypot(heap[0].u, heap[0].v) > 0.035, 'the first is at the edge');
  for (const at of loot.cluster(2 + run % 3, rng)) assert(Math.abs(at.u) < 0.09 && Math.abs(at.v) < 0.06, 'cluster stays in its slot');
}

for (const art of ['bottle_potion', 'bottle_wine', 'cheese', 'garlink_bunch', 'jar_liquid', 'ongyum', 'ore', 'pile_dew', 'pile_needlegrain', 'pouch', 'powder', 'throwing_flask'])
  assert(loot.stands('x', { spriteIcon: art + '.png' }), art + ' stands');
for (const art of ['berries', 'fish_mossfin', 'heftroot', 'ingot', 'mushroom', 'scroll', 'scroll_binding', 'stone_tablet'])
  assert(!loot.stands('x', { spriteIcon: art + '.png' }), art + ' stacks');
assert(!loot.stands('drenkirraMeatJerky', {}) && loot.stands('windrootBulb', {}));

// Clustered things face any way, stay on the board and never pass through each other.
const bounds = { u0: -0.45, u1: 0.45, v0: -0.12, v1: 0.125 }, yaws = [];
for (let run = 0; run < 200; run++) {
  const pieces = [-0.33, -0.11, 0.11, 0.33].flatMap(u => loot.cluster(3, rng).map(at => ({ u: u + at.u, v: at.v, half: 0.06 })));
  const placed = loot.settle(pieces, rng, bounds).filter(Boolean);
  assert(placed.length >= 7, `only ${placed.length} fit`);
  const flat = placed.map(({ u, v, half, yaw }) => {
    const x = Math.cos(yaw * Math.PI / 180) * half, z = -Math.sin(yaw * Math.PI / 180) * half;
    yaws.push(yaw);
    for (const end of [v - z, v + z]) assert(end >= bounds.v0 - 1e-9 && end <= bounds.v1 + 1e-9, 'on the board');
    return [u - x, v - z, u + x, v + z];
  });
  flat.forEach((a, i) => flat.slice(i + 1).forEach(b => assert(!crosses(a, b), 'painted sprites cross')));
}
function crosses(a, b) {
  const side = (s, x, y) => Math.sign((s[2] - s[0]) * (y - s[1]) - (s[3] - s[1]) * (x - s[0]));
  return side(a, b[0], b[1]) * side(a, b[2], b[3]) < 0 && side(b, a[0], a[1]) * side(b, a[2], a[3]) < 0;
}
// Only paint counts: a low thing may pass under the clear part of another's margin.
const low = Array(24).fill([0, 0.04]), high = Array(24).fill([0.1, 0.2]);
const two = [{ u: 0, v: 0, half: 0.1, columns: low }, { u: 0, v: 0, half: 0.1, columns: high }];
assert.strictEqual(loot.settle(two, () => 0.5, bounds).filter(Boolean).length, 2, 'different heights share a spot');
assert.strictEqual(loot.settle([two[0], two[0]], () => 0.5, bounds).filter(Boolean).length, 1, 'painted pieces do not');
assert(loot.variation('bottle_potion.png') < 0.05 && loot.variation('mushroom.png') === loot.variation(undefined));
assert(loot.variation('pouch.png') >= 0.35 && loot.variation('mushroom.png') < 0.2, 'pouches differ the most');
for (const pile of ['pile_needlegrain', 'pile_dew', 'powder']) assert.strictEqual(loot.variation(pile + '.png'), loot.variation('pouch.png'), pile);
assert(yaws.some(y => y > 90 && y < 270) && yaws.some(y => y < 90), 'facing is random');

// A standing thing rests on its widest unbroken row, the lowest of equals.
const rows = ['..##..', '######', '######', '##.###', '..##..'];
const pixels = new Uint8ClampedArray(6 * rows.length * 4);
rows.join('').split('').forEach((c, i) => { pixels[i * 4 + 3] = c === '#' ? 255 : 0; });
assert.strictEqual(loot.baseRow(pixels, 6, rows.length), 2);

// Looted weapons teach neither smithing shapes nor modular pieces.
for (const file of ['js/weapon-trust-visits.js', 'js/modular-weapons.js']) assert(read(file).includes('foundWeapons'), file);
console.log('ruined fort loot ok');
