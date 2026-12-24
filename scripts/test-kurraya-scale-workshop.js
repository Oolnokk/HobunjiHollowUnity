#!/usr/bin/env node
'use strict';
// Runs the Scale Workshop's naming model and the Music Lab's bar strum / 32nd grid drawing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const window = {};
vm.runInNewContext(read('docs/tools/kurraya-music-lab/scale-workshop.js'),{window});
vm.runInNewContext(read('docs/js/picking-patterns.js'),{window});
const model = window.ScaleWorkshop;
const plain = value => JSON.parse(JSON.stringify(value));

assert.equal(new Set(model.CATALOGUE.map(entry => entry.steps.join(' '))).size,model.CATALOGUE.length,'every note set has one name entry');
for (const entry of model.CATALOGUE) assert.deepEqual(plain(model.normalizeSteps(entry.steps)),plain(entry.steps),`${entry.name} is rooted and ascending`);
const major = model.identify([11,9,7,5,4,2]);
assert.equal(major.exact.name,'Major (Ionian)');
assert.deepEqual(plain(major.gaps),[2,2,1,2,2,2,1]);
assert.ok(major.rotations.some(item => item.start === 9 && item.entry.name === 'Natural Minor (Aeolian)'),'relative minor shares the notes');
const odd = model.identify([0,1,2,7]);
assert.equal(odd.exact,null);
assert.ok(model.identify([0,2,4,5,7,9]).near.some(item => item.entry.name === 'Major (Ionian)' && item.added[0] === 11),'suggests the note to add');
assert.equal(model.normalizeSaved([{name:'Two notes',steps:[7]},{name:'Mine',steps:[3,7]},{name:'Mine',steps:[4,7]}]).length,1,'needs three notes and a unique name');

const drawn = window.PickingPatterns.describe([[60]],8,{'mel':60},24,8);
assert.equal(drawn.steps.length,24);
assert.ok(drawn.steps.every(cell => cell.voices.includes('mel')),'a 32nd tremolo fills every step of the finer grid');
console.log('Kurraya Scale Workshop and fine-grid drawing checks passed.');
