#!/usr/bin/env node
'use strict';
// Real Chromium/WebGL check for the r128 compat patch to three's WebGLAttributes
// (scripts/three-vendor/r128-source-patches.mjs): geometry whose attribute and
// index arrays were created in another realm (an iframe, as the ruin generator
// does for path-brick and furniture UVs) must upload and draw. r128 never
// checked the array's constructor; r187 does `array instanceof Float32Array`
// and threw "Unsupported buffer data format" every frame, which failed the
// random-ruin smoke on the WebGL renderer.
const assert = require('node:assert/strict');
const path = require('node:path');
let chromium; // The CI-installed Playwright browser; absent locally means a browser-only skip.
try { ({ chromium } = require('playwright')); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip: playwright not installed (browser-only test)');
  process.exit(0);
}
const bundle = process.env.THREE_BUNDLE || path.resolve(__dirname, '..', 'docs', 'vendor', 'three', 'three.global.min.js');

(async () => {
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    const page = await browser.newPage({ viewport: { width: 64, height: 64 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack || error.message));
    await page.setContent('<!doctype html><body style="margin:0"><canvas id="c" width="64" height="64"></canvas></body>');
    await page.addScriptTag({ path: bundle });
    const result = await page.evaluate(() => {
      const frame = document.createElement('iframe');
      document.body.appendChild(frame);
      const foreign = frame.contentWindow;
      const f32 = values => { const a = new foreign.Float32Array(values.length); a.set(values); return a; };
      const u16 = values => { const a = new foreign.Uint16Array(values.length); a.set(values); return a; };
      const position = f32([-1, -1, 0, 3, -1, 0, -1, 3, 0]); // One triangle covering the whole viewport.
      const uv = f32([0, 0, 2, 0, 0, 2]);
      const index = u16([0, 1, 2]);
      const extra = u16([1, 2, 3, 4, 5, 6]); // A foreign Uint16 attribute (skinIndex-like).
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geometry.setAttribute('skinIndex', new THREE.BufferAttribute(extra, 2));
      geometry.setIndex(new THREE.BufferAttribute(index, 1));
      const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), preserveDrawingBuffer: true });
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0xff0000 })));
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 1;
      let thrown = null;
      try { renderer.render(scene, camera); } catch (error) { thrown = String(error.message).slice(0, 120); }
      const gl = renderer.getContext();
      const pixel = new Uint8Array(4);
      gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return { foreignRealm: !(uv instanceof Float32Array) && !(index instanceof Uint16Array), thrown, pixel: Array.from(pixel) };
    });
    assert.deepEqual(errors, [], 'no page errors');
    assert.equal(result.foreignRealm, true, 'fixture arrays really come from another realm');
    assert.equal(result.thrown, null, 'a foreign-realm attribute array renders instead of throwing');
    assert.ok(result.pixel[0] > 200 && result.pixel[1] < 40 && result.pixel[2] < 40, 'the triangle was drawn: ' + result.pixel);
    console.log('three foreign-realm attribute arrays upload and draw on WebGLRenderer');
  } finally {
    await browser?.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
