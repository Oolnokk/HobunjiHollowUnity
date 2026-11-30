#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const directory = path.join(__dirname, '../docs/config/furniture-authored'); // Source assets used by the real furniture runtime.
const keys = new Set(['burdenPlinth', 'looseCrate', 'crateStack', 'lifeTotem', 'wallTorch', 'mineLadder', 'campfire', 'shattercaskBlasting', 'keyStatue', 'keyStatueDispenser', 'artifactPedestal', 'stonePedestal', 'witchBombCeilingTube', 'hronalWitchBomb', 'tothalWitchBomb', 'kanthicWitchBomb']);
for (const file of fs.readdirSync(directory)) {
  if (/^ruin.*\.json$/.test(file)) keys.add(file.slice(0, -5)); // Cover future ruin assets as well.
}
let checked = 0; // Number of visible compositor-owned parts checked.
for (const key of keys) {
  const asset = JSON.parse(fs.readFileSync(path.join(directory, key + '.json'), 'utf8'));
  for (const part of asset.parts) {
    if (!part.materialTexture && key !== 'mineLadder') continue; // Preserve liquid, invisible proxy and color-only special-effect materials.
    assert.strictEqual(part.materialLighting, 'unlit', key + ':' + part.id + ' must use compositor lighting');
    checked++;
  }
}
assert(checked > 50, 'Expected broad authored ruin coverage');
console.log('PASS cave compositor materials: ' + checked + ' authored parts');
