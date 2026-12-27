'use strict';
// A sight ray samples supports many times in one instant: each surface works out its bounds once per sweep,
// with the same answers, and never carries them over to the next instant.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const context = { console, performance: { now: () => 0 } };
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs/js/dynamic-surfaces.js'), 'utf8'), context);
const api = context.DynamicSurfaces;
let reads = 0, left = 0;
api.registerSurface({ id: 'lift', bounds: () => { reads++; return { minX: left, maxX: left + 2, minZ: 0, maxZ: 2 }; }, topY: 1 });
const samples = () => [0.5, 1, 1.5, 3].map(x => api.sampleSupport(x, 1)?.y ?? null);
const plain = samples();
assert.deepEqual(plain, [1, 1, 1, null]);
assert.equal(reads, 4);
reads = 0;
assert.deepEqual(api.sweep(samples), plain);
assert.equal(reads, 1);
left = 2.5; // Moved: the next sweep and plain samples both see it.
assert.deepEqual(api.sweep(samples), [null, null, null, 1]);
assert.deepEqual(samples(), [null, null, null, 1]);
assert.throws(() => api.sweep(() => { throw new Error('x'); }));
left = 0;
assert.deepEqual(samples(), plain, 'an error does not leave stale bounds behind');
console.log('dynamic surface sweep: ok');
