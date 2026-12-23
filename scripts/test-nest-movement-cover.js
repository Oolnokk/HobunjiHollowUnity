'use strict';
// A woven nest must never act as jump/support movement cover: its rim sat just above the
// ledge holding it and pinned anyone standing there.
// Run: node scripts/test-nest-movement-cover.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../docs/js/nearby-volume-collision.js'), 'utf8');
const body = source.slice(source.indexOf('  function movementCoverNear('), source.indexOf('  function debugVolumes('));
const node = () => ({ visible: true, parent: {}, userData: {} });
const candidates = ['nest', 'nestBranch', 'crate'].map(key => ({ key, node: node(), shape: 'circle', x: 0, z: 0, radius: 1 }));
const movementCoverNear = new Function('deps', 'cachedScene', 'rebuild', 'querySegmentCandidates',
  body + '\nreturn movementCoverNear;')({ getActiveScene: () => null }, null, () => {}, () => candidates);
assert.deepEqual(movementCoverNear(0, 0).map(c => c.key), ['crate']);
console.log('Nest movement cover PASS');
