#!/usr/bin/env node
'use strict';
// Carved masses darken toward their middles and keep a solid black outline.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/wood-engraving.js'), 'utf8'), { window, Uint8Array, Float32Array });

const width = 30, height = 30;
const data = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < data.length; i += 4) data.set([160, 120, 80, 255], i);
const wood = new Uint8Array(width * height).fill(1);
const carved = new Uint8Array(width * height);
for (let y = 5; y < 25; y++) for (let x = 5; x < 25; x++) carved[y * width + x] = 1;
const outline = new Uint8Array(width * height);
outline[5 * width + 15] = 1;

const red = (x, y) => data[(y * width + x) * 4];
assert.strictEqual(window.WoodEngraving.cutPixels(data, wood, carved, width, height, { outline, rim: 1, band: 4 }), 400);
assert.strictEqual(red(15, 5), 0, 'outline pixels are black');
assert(red(15, 15) < red(23, 15), 'the middle of a mass is darker than its edge');
assert(red(6, 15) < red(23, 15), 'the upper-left wall is deepest in shadow');
assert(red(23, 15) < 160, 'even the edge is darker than the wood');

const darkArt = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < darkArt.length; i += 4) darkArt.set([60, 50, 40, 255], i);
window.WoodEngraving.cutPixels(darkArt, wood, carved, width, height, { rim: 1, band: 4 });
assert(darkArt[(15 * width + 15) * 4] < 60, 'dark wood is darkened too, never brightened');
assert.strictEqual(red(1, 1), 160, 'untouched wood is unchanged');
// Across a wide mass the mid-dark band covers more than the darkest core.
const flat = new Uint8ClampedArray(width * height * 4).fill(200);
window.WoodEngraving.cutPixels(flat, wood, carved, width, height, { rim: 1, band: 4 });
const tally = {};
for (let y = 12; y < 25; y++) for (let x = 12; x < 25; x++) { const v = flat[(y * width + x) * 4]; tally[v] = (tally[v] || 0) + 1; }
assert(tally[150] > tally[100] && tally[100] > 0, `band ${tally[150]} vs core ${tally[100]}`);

// The band sits halfway between the art's darkest shade and the deep cut.
const shaded = new Uint8ClampedArray(width * height * 4).fill(200);
for (let y = 0; y < height; y++) for (let x = 0; x < 4; x++) shaded.fill(120, (y * width + x) * 4, (y * width + x) * 4 + 3);
window.WoodEngraving.cutPixels(shaded, wood, carved, width, height, { rim: 1, band: 4 });
const seen = new Set();
for (let y = 10; y < 25; y++) for (let x = 10; x < 25; x++) seen.add(shaded[(y * width + x) * 4]);
const deep = Math.min(...seen);
assert([...seen].some(v => Math.abs(v - (120 + deep) / 2) <= 2), `no midpoint tone in ${[...seen]}`);
// The sprite's own lines are not carving edges: a fully cut cell beside ink has
// one even floor, with no lip or band along the ink.
const inked = new Uint8Array(width * height).fill(1);
for (let y = 0; y < height; y++) inked[y * width + 15] = 0;
const even = new Uint8ClampedArray(width * height * 4).fill(200);
window.WoodEngraving.cutPixels(even, inked, inked, width, height, { rim: 1, band: 4 });
assert.strictEqual(new Set(Array.from(inked.keys()).filter(p => inked[p]).map(p => even[p * 4])).size, 1);
console.log('wood engraving: ok');

// The art's own highlight is muted inside a cut and left alone outside it.
const art2 = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < art2.length; i += 4) art2.set([160, 120, 80, 255], i);
for (const x of [2, 15]) art2[(15 * width + x) * 4] = 240;
window.WoodEngraving.cutPixels(art2, wood, carved, width, height, { rim: 1, band: 4 });
assert.strictEqual(art2[(15 * width + 2) * 4], 240);
assert(art2[(15 * width + 15) * 4] - art2[(15 * width + 14) * 4] < 60, 'an 80-step highlight is softened');

// Black ink is left out of the cell stencil, so it walls cells off from each other.
const art = new Uint8ClampedArray([90, 70, 50, 255, 0, 0, 0, 255, 40, 160, 170, 255, 90, 70, 50, 0]);
assert.deepStrictEqual(Array.from(window.WoodEngraving.cellStencil(art)).filter((_, i) => i % 4 === 3), [255, 0, 255, 0]);
console.log('wood engraving cells: ok');
