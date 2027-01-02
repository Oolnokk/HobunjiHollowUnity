#!/usr/bin/env node
'use strict';

// Cold tool thumbnails must preserve authored opaque bounds and bottom-edge
// crop placement when their scan is optimized. The test uses the real module.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/equipment-panel.js', 'utf8');
const width = 7, height = 9; // Tiny source exercises opaque pixels at opposite corners of the trim.
const rgba = new Uint8ClampedArray(width * height * 4);
for (const [x, y] of [[1, 2], [3, 8]]) rgba[(y * width + x) * 4 + 3] = 255;

const canvases = []; // Captures which canvas is source versus final 128px thumbnail.
const document = {
  createElement(tag) {
    assert.equal(tag, 'canvas');
    const drawCalls = [];
    const transforms = []; // Captures the thumbnail affine transform for corner containment checks.
    const canvas = {
      width: 0, height: 0, drawCalls, transforms,
      getContext(type) {
        assert.equal(type, '2d');
        return {
          drawImage: (...args) => drawCalls.push(args),
          setTransform: (...args) => transforms.push(args),
          getImageData: () => ({ data: rgba }),
        };
      },
      toDataURL: () => 'data:image/png;base64,test',
    };
    canvases.push(canvas);
    return canvas;
  },
};
let clock = 100; // Deterministic clock makes the thumbnail performance diagnostic testable.
const window = {};
vm.runInNewContext(source, { window, document, performance: { now: () => clock++ } }, { filename: 'equipment-panel.js' });
const tool = window.EquipmentPanel;
const image = { width, height };

assert.equal(tool.squareToolIcon(image), 'data:image/png;base64,test');
assert.equal(canvases[0].width, width);
assert.equal(canvases[1].width, 128);
assert.deepEqual(canvases[1].drawCalls[0].slice(1), [1, 6, 3, 3, 0, 0, 128, 128],
  'ordinary tools crop the bottommost square at the same opaque bounds as before');
assert.deepEqual(JSON.parse(JSON.stringify(tool.getIconDebug().lastFrame)), { left: 1, right: 3, top: 2, bottom: 8, side: 3 },
  'mobile diagnostics report the correct opaque bounds');
assert.equal(tool.getIconDebug().lastTrimMs, 1);

tool.squareToolIcon(image, { flute: true });
assert.deepEqual(canvases[3].drawCalls[0].slice(1), [1, 2, 3, 7, 40, 8, 48, 112],
  'flute thumbnails keep their full authored height and original scale');
assert.equal(tool.getIconDebug().slowestTrimMs, 1);
tool.squareToolIcon(image, { weapon:true });
assert.deepEqual(canvases[5].drawCalls[0].slice(1), [1, 2, 3, 7, 1, 2, 3, 7], 'weapon frame draws the entire source ink, including the previously cropped handle');
const [a,b,c,d,e,f] = canvases[5].transforms[0]; // Verify every occupied pixel corner, not just the source rectangle.
assert(a > 0 && b === -a && c === a && d === a, 'diagonal is exactly 45 degrees counterclockwise, without distortion');
const corners = [[1,2],[3,8]].flatMap(([x,y]) => [[x,y],[x+1,y],[x,y+1],[x+1,y+1]]);
const transformed = corners.map(([x,y]) => [a*x+c*y+e,b*x+d*y+f]);
for (const axis of [0,1]) {
  const lo = Math.min(...transformed.map(point => point[axis])), hi = Math.max(...transformed.map(point => point[axis]));
  assert(lo >= 2-1e-8 && hi <= 126+1e-8, 'every opaque corner stays inside the frame');
  assert(Math.abs(lo+hi-128)<1e-8, 'actual visible pixels are centered after rotation');
}
assert(Math.abs(Math.max(...transformed.map(point=>point[0]))-126)<1e-8, 'longest rotated opaque extent fits tightly');
assert.equal(tool.getIconDebug().lastFrame.rotationDegrees,-45);
console.log('tool icon crop parity, complete rotated weapon and mobile timing diagnostics passed');
