#!/usr/bin/env node
'use strict';

// Upgrade ore from below the unlocked mine tier (wilderness caves and chests).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(fs.readFileSync('docs/js/metal-reinforcement.js', 'utf8'), { window });
const reforge = window.MetalReinforcement;

assert.equal(reforge.rollLowerTierOreKey(() => 0, 1), null, 'nothing below mine tier 1');
assert.equal(reforge.rollLowerTierOreDrop('banditChest', () => 0, 1), null);
for (let tier = 2; tier <= 10; tier++) {
  for (const roll of [0, 0.5, 0.999999]) {
    const key = reforge.rollLowerTierOreKey(() => roll, tier);
    assert(reforge.MATERIAL_BY_KEY[key].mineTier < tier, `${key} must be below mine tier ${tier}`);
  }
}
for (const source of ['banditChest', 'buriedChest']) {
  const { chance, quantity } = reforge.LOWER_ORE_DROPS[source];
  assert.equal(reforge.rollLowerTierOreDrop(source, () => chance, 5), null, source + ' misses at its chance');
  const drop = reforge.rollLowerTierOreDrop(source, () => 0, 5);
  assert.equal(drop.itemKey, 'ore_phosphorus');
  assert.equal(drop.quantity, quantity[0]);
}
assert(reforge.LOWER_ORE_DROPS.buriedChest.chance <= 0.1, 'buried treasure ore stays rare');

// Every source is actually wired to the shared roll.
const read = name => fs.readFileSync(`docs/js/${name}.js`, 'utf8');
assert.match(read('cave-site-system'), /addLowerUpgradeOre\(mapData,/);
assert.match(read('bandit-camps'), /rollLowerTierOreDrop\?\.\('banditChest'/);
assert.match(read('wild-treasure'), /rollLowerTierOreDrop\?\.\('buriedChest'/);
console.log('lower-tier upgrade ore drops: ok');
