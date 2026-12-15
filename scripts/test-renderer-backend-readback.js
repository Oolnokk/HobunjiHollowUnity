'use strict';
// js/renderer-backend.js readback helpers: readPixels on WebGL (bottom-up rows
// flipped to top-down) and on WebGPU (256-byte row copies, BGRA swizzle), gpuDone.
const assert = require('assert');
const fs = require('fs');
const code = fs.readFileSync('docs/js/renderer-backend.js', 'utf8');

const win = { THREE: { WebGLRenderer: function () {} }, __hobunjiRendererChoice: 'webgl' };
const GPUBufferUsage = { COPY_DST: 8, MAP_READ: 1 }, GPUMapMode = { READ: 1 };
new Function('window', 'GPUBufferUsage', 'GPUMapMode', 'requestAnimationFrame', 'document', code)(win, GPUBufferUsage, GPUMapMode, cb => setTimeout(cb, 0), {});
const R = win.HobunjiRenderer;
assert(R.readPixels && R.afterNextFrame && R.captureCanvas && R.gpuDone && R.describeContext);

(async () => {
  // WebGL: a 4x3 canvas whose pixel (x, yFromBottom) has red = x, green = yFromBottom.
  const W = 4, H = 3;
  const gl = {
    RGBA: 1, UNSIGNED_BYTE: 2,
    readPixels(x, y, w, h, f, t, out) {
      for (let row = 0; row < h; row++) for (let i = 0; i < w; i++) out.set([x + i, y + row, 0, 255], (row * w + i) * 4);
    },
  };
  const webgl = { domElement: { width: W, height: H }, getContext: () => gl };
  const one = await R.readPixels(webgl, 1, 0); // Top row, top-left origin -> GL row H-1.
  assert.deepEqual(Array.from(one), [1, H - 1, 0, 255]);
  const rect = await R.readPixels(webgl, 0, 0, 2, 2);
  assert.deepEqual(Array.from(rect.slice(0, 4)), [0, 2, 0, 255], 'first row returned is the top row');
  assert.deepEqual(Array.from(rect.slice(8, 12)), [0, 1, 0, 255]);
  const clamped = await R.readPixels(webgl, 99, -5);
  assert.deepEqual(Array.from(clamped), [W - 1, H - 1, 0, 255], 'coordinates clamp to the canvas');
  assert.strictEqual(await R.captureCanvas(webgl), webgl.domElement, 'WebGL canvas is readable as is');
  assert(R.gpuDone(webgl) instanceof Promise);

  // WebGPU: copies the current canvas texture into a 256-byte-aligned buffer.
  let copied = null, destroyed = false;
  const texture = { format: 'bgra8unorm' };
  const device = {
    createBuffer({ size }) {
      const bytes = new Uint8Array(size);
      return { bytes, mapAsync: () => Promise.resolve(), getMappedRange: () => bytes.buffer, unmap() {}, destroy() { destroyed = true; } };
    },
    createCommandEncoder() {
      return {
        copyTextureToBuffer(src, dst, size) {
          copied = { src, dst, size };
          for (let row = 0; row < size.height; row++) for (let i = 0; i < size.width; i++) dst.buffer.bytes.set([10 + i, 20 + row, 30, 255], row * dst.bytesPerRow + i * 4); // B,G,R,A
        },
        finish: () => ({}),
      };
    },
    queue: { submit() {}, onSubmittedWorkDone: () => Promise.resolve('done') },
  };
  const webgpu = { isWebGPURenderer: true, domElement: { width: 100, height: 50 }, backend: { isWebGPUBackend: true, device, context: { getCurrentTexture: () => texture } } };
  const px = await R.readPixels(webgpu, 5, 7, 2, 2);
  assert.equal(copied.src.texture, texture);
  assert.deepEqual(copied.src.origin, { x: 5, y: 7 }, 'WebGPU texture origin is already top-left');
  assert.equal(copied.dst.bytesPerRow, 256);
  assert.deepEqual(Array.from(px.slice(0, 4)), [30, 20, 10, 255], 'BGRA swizzled to RGBA');
  assert.deepEqual(Array.from(px.slice(8, 12)), [30, 21, 10, 255], 'second row read from the aligned offset');
  assert(destroyed, 'staging buffer released');
  assert.equal(await R.gpuDone(webgpu), 'done');
  assert.equal(R.backendOf(webgpu), 'webgpu');
  assert.equal(R.describeContext(webgpu).context, 'WebGPURenderer (webgpu backend)');
  device.adapterInfo = { vendor: 'nvidia', description: 'GTX 1060' };
  assert.equal(R.describeContext(webgpu).gpu, 'nvidia GTX 1060');
  const fallbackGl = { DEPTH_BITS: 1, STENCIL_BITS: 2,
    getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 3 }),
    getParameter: key => ({ 1: 24, 2: 8, 3: 'ANGLE (GTX 1060)' })[key] }; // Actual fallback context diagnostics.
  const fallback = { isWebGPURenderer: true, backend: { gl: fallbackGl } };
  assert.equal(R.backendOf(fallback), 'webgpu-webgl2');
  assert.equal(R.describeContext(fallback).gpu, 'ANGLE (GTX 1060)');
  assert.match(R.describeContext(fallback).context, /webgpu-webgl2 backend.*DEPTH_BITS=24.*STENCIL_BITS=8/);
  const pending = { isWebGPURenderer: true, backend: { isWebGPUBackend: true } };
  assert.equal(R.backendOf(pending), 'pending');
  assert.match(R.describeContext(pending).context, /pending/);
  assert.equal(R.backendOf(null), 'unavailable');

  console.log('Renderer backend readback: WebGL row flip/clamp, WebGPU aligned copy + swizzle, gpuDone passed.');
})().catch(error => { console.error(error); process.exit(1); });
