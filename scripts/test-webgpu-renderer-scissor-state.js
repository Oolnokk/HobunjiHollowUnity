// The WebGPU bundle's renderer.state.scissor/setScissorTest and getCurrentViewport
// (scripts/three-vendor/entry-webgpu.js). The held-object replay passes WebGL's
// bottom-left, drawing-buffer-pixel rectangle; three's WebGPU scissor is top-left
// and in logical pixels (render targets: their own scissor, in pixels). The next
// setRenderTarget() restores the renderer's own scissor, as on WebGL.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const bundlePath = path.join(__dirname, '..', 'docs/vendor/three/three.webgpu.global.min.js');
const canvas = { width: 0, height: 0, style: {}, addEventListener() {}, removeEventListener() {}, getContext: () => null };
const context = { console, navigator: {}, self: {}, document: { createElementNS: () => canvas, createElement: () => canvas } };
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(bundlePath, 'utf8'), context, { filename: bundlePath });
const THREE = context.THREE;

const renderer = new THREE.WebGPURenderer({ canvas });
renderer.setPixelRatio(2);
renderer.setSize(400, 300, false); // Drawing buffer 800x600.
const state = renderer.state;
assert.equal(typeof state.scissor, 'function');
assert.equal(typeof state.setScissorTest, 'function');
assert.equal(state.scissorClearsWholeTarget, true, 'callers that need clipped clears are told they are not clipped');

const viewport = renderer.getCurrentViewport(new THREE.Vector4());
assert.deepEqual([viewport.x, viewport.y, viewport.z, viewport.w], [0, 0, 800, 600], 'current viewport in drawing-buffer pixels');

renderer.setScissor(1, 2, 3, 4); // The renderer's own scissor, which the raw state must give back.
// A 100x50 rectangle 10 px from the left and 20 px from the bottom of the drawing buffer.
state.scissor(new THREE.Vector4(10, 20, 100, 50));
state.setScissorTest(true);
const s = renderer.getScissor(new THREE.Vector4()).multiplyScalar(renderer.getPixelRatio());
// Top-left origin: top = 600 - 20 - 50 = 530, grown by one pixel each side.
assert.deepEqual([s.x, s.y, s.z, s.w], [9, 529, 102, 52]);
assert.equal(renderer.getScissorTest(), true);

renderer.setRenderTarget(null);
const restored = renderer.getScissor(new THREE.Vector4());
assert.deepEqual([restored.x, restored.y, restored.z, restored.w], [1, 2, 3, 4], 'setRenderTarget puts the renderer scissor back');
assert.equal(renderer.getScissorTest(), false);

// With a render target bound, the target's own scissor (pixels, no ratio) is used and restored.
const target = new THREE.RenderTarget(256, 128);
renderer.setRenderTarget(target);
state.scissor(new THREE.Vector4(0, 0, 64, 32));
state.setScissorTest(true);
assert.deepEqual([target.scissor.x, target.scissor.y, target.scissor.z, target.scissor.w], [0, 95, 66, 34]);
assert.equal(target.scissorTest, true);
renderer.setRenderTarget(target);
assert.deepEqual([target.scissor.x, target.scissor.y, target.scissor.z, target.scissor.w], [0, 0, 256, 128]);
assert.equal(target.scissorTest, false);
assert.equal(renderer.getScissorTest(), false, 'the canvas scissor is untouched by a target scissor');

console.log('ok - WebGPU renderer.state scissor maps WebGL rectangles and restores on setRenderTarget');
