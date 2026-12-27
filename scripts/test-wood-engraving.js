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
assert.strictEqual(window.WoodEngraving.cutPixels(data, wood, carved, width, height, { outline}), 400);
assert.strictEqual(red(15, 5), 0, 'outline pixels are black');
assert(red(15, 15) < red(23, 15), 'the middle of a mass is darker than its edge');
assert(red(15, 15) < 160, 'the middle stays darker than the wood');

const darkArt = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < darkArt.length; i += 4) darkArt.set([60, 50, 40, 255], i);
window.WoodEngraving.cutPixels(darkArt, wood, carved, width, height, {});
assert(darkArt[(15 * width + 15) * 4] < 60, 'dark wood is darkened too, never brightened');
assert.strictEqual(red(1, 1), 160, 'untouched wood is unchanged');
// Across a wide mass the mid-dark band covers more than the darkest core.
const flat = new Uint8ClampedArray(width * height * 4).fill(200);
window.WoodEngraving.cutPixels(flat, wood, carved, width, height);
const values = Array.from(carved.keys()).filter(p => carved[p]).map(p => flat[p * 4]);
const dark = values.filter(v => v < 190).length; // Halfway between the band (201) and the core (178).
assert(dark > 0 && values.length - dark > dark, `band ${values.length - dark} vs core ${dark}`);

// A generated line runs on through the sprite's soft ink edge, not into wood or air.
const ink = new Uint8ClampedArray([0, 0, 0, 255, 40, 36, 30, 255, 40, 36, 30, 255, 120, 100, 80, 255]);
assert.deepStrictEqual(Array.from(window.WoodEngraving.bridgeInk(Uint8Array.from([0, 0, 1, 0]), ink, new Uint8Array(4), 4, 3)), [1, 1, 1, 0]);

// The sprite's own lines are not carving edges: a fully cut cell beside ink has
// one even floor, with no lip or band along the ink.
const inked = new Uint8Array(width * height).fill(1);
for (let y = 0; y < height; y++) inked[y * width + 15] = 0;
const even = new Uint8ClampedArray(width * height * 4).fill(200);
window.WoodEngraving.cutPixels(even, inked, inked, width, height, {});
assert.strictEqual(new Set(Array.from(inked.keys()).filter(p => inked[p]).map(p => even[p * 4])).size, 1);
// Anti-aliased pixels between two wood shades are wood; tiny slivers aren't cut.
const blend = new Uint8ClampedArray(10 * 10 * 4);
for (let i = 0; i < blend.length; i += 4) blend.set([0x40, 0x3b, 0x36, 255], i);
blend.set([120, 110, 100, 255], 55 * 4);
assert.strictEqual(window.WoodEngraving.toolWoodMask(blend, ['#403b36'], 10)[55], 1);
const sliver = new Uint8Array(100); sliver[11] = 1;
assert.strictEqual(window.WoodEngraving.tidyCarving(sliver, new Uint8Array(100).fill(1), 10, 9)[11], 0);
// The step between band and core is feathered, not a hard edge.
assert(new Set(values).size > 4, 'no in-between tones');
// Painted shadows carry into a cut; painted highlights don't.
const art2 = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < art2.length; i += 4) art2.set([160, 120, 80, 255], i);
for (const [x, value] of [[2, 240], [14, 100], [16, 240]]) art2[(15 * width + x) * 4] = value;
window.WoodEngraving.cutPixels(art2, wood, carved, width, height);
const r2 = x => art2[(15 * width + x) * 4];
assert.strictEqual(r2(2), 240, 'uncarved wood is untouched');
assert(r2(15) - r2(14) >= 50, 'the 60-step shadow survives');
assert(Math.abs(r2(16) - r2(15)) <= 3, 'the highlight is planed away');
// Carve depth is a saved per-carving choice: deeper is darker, and it re-keys caches.
const { liftFor, depthOf, cacheKey } = window.WoodEngraving;
assert(liftFor({ depth: 100 }) < liftFor({}) && liftFor({}) < liftFor({ depth: 10 }));
assert.strictEqual(depthOf({ depth: 999 }), 100);
assert.strictEqual(depthOf({ depth: 'x' }), depthOf(null));
assert.notStrictEqual(cacheKey({ patternLibraryId: 'a', depth: 20 }), cacheKey({ patternLibraryId: 'a', depth: 80 }));
console.log('wood engraving: ok');

// Black ink is left out of the cell stencil, so it walls cells off from each other.
const art = new Uint8ClampedArray([90, 70, 50, 255, 0, 0, 0, 255, 40, 160, 170, 255, 90, 70, 50, 0]);
assert.deepStrictEqual(Array.from(window.WoodEngraving.cellStencil(art)).filter((_, i) => i % 4 === 3), [255, 0, 255, 0]);
console.log('wood engraving cells: ok');
