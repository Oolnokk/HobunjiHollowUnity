#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
require('../docs/tools/clothing-species-fit/headband-spline-fit.js');
require('../docs/tools/clothing-species-fit/curve-bend.js');
const { warp, bend } = globalThis.ClothingCurveBend;

const W = 41, H = 41, image = new Uint8ClampedArray(W * H * 4);
for (let x = 0; x < W; x++) image.set([255, 255, 255, 255], (20 * W + x) * 4); // One-pixel band on row 20.
image.set([9, 8, 7, 255], (2 * W + 5) * 4); // A far-off pixel that must never move.
const line = y => Array.from({ length: 7 }, (_, i) => ({ x: i / 6, y: y / (H - 1) }));
const alpha = (data, y, x = 20) => data[(y * W + x) * 4 + 3];

assert.deepEqual(warp(image, W, H, line(20), line(20), 10, 1), image, 'an unmoved curve leaves the sprite untouched');
assert.deepEqual(warp(image, W, H, line(20), line(16), 10, 0), image, 'zero weight does nothing');
const full = warp(image, W, H, line(20), line(16), 10, 1);
assert.equal(alpha(full, 16), 255, 'full weight carries the band onto the new curve');
assert.equal(alpha(full, 20), 0, 'the band leaves its old row');
assert.equal(alpha(full, 2, 5), 255, 'pixels outside the radius stay put');
const half = warp(image, W, H, line(20), line(16), 10, 0.5);
assert.equal(alpha(half, 16), 0);
assert(alpha(half, 18) > 0, 'half weight moves the band about half way');
const flipped = new Uint8ClampedArray(W * H * 4);
for (let y = 0; y < H; y++) flipped.set([255, 255, 255, 255], (y * W + 20) * 4); // Vertical band in column 20.
const side = bend(flipped, W, H, line(20), line(16), 10, 1, true);
assert.equal(side[(20 * W + 16) * 4 + 3], 255, 'a top-to-bottom band bends sideways');
assert.equal(side[(20 * W + 20) * 4 + 3], 0);
console.log('Curve bend radius and weight passed.');
