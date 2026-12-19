#!/usr/bin/env node
'use strict';
// Pixel-level smoke on the shipped Three.js bundles. Test direct GLSL and the
// WebGPU renderer's TSL-to-WebGL path; opt in to native WebGPU on capable hosts.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..'); // Locate the exact shipped bundles, not an npm Three version.
const runtime = path.join(root, 'docs/js/combat/lunge-trail-renderer.js');
const backends = process.env.REQUIRE_COMBAT_WEBGPU === '1' ? ['glsl', 'tsl-gl', 'tsl-gpu'] : ['glsl', 'tsl-gl'];

(async () => {
  for (const backend of backends) {
    const nativeGPU = backend === 'tsl-gpu'; // Native GPU execution is optional on headless CI hosts.
    const nodeMaterials = backend !== 'glsl';
    const browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args: nativeGPU
        ? ['--enable-unsafe-webgpu', '--use-angle=vulkan', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface']
        : ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    try {
      const page = await browser.newPage();
      const errors = []; // Collect renderer and shader errors even if the draw silently returns.
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.setContent('<!doctype html><body></body>');
      await page.addScriptTag({ path: path.join(root, 'docs/vendor/three', nodeMaterials ? 'three.webgpu.global.min.js' : 'three.global.min.js') });
      await page.addScriptTag({ path: runtime });
      const result = await page.evaluate(async ({ nodeMaterials, nativeGPU }) => {
        const size = 256; // Aligned row size for GPU readback.
        window.HobunjiRenderer = { nodeMaterials };
        const renderer = nodeMaterials
          ? new THREE.WebGPURenderer({ forceWebGL: !nativeGPU, antialias: false })
          : new THREE.WebGLRenderer({ antialias: false });
        renderer.setSize(size, size);
        document.body.appendChild(renderer.domElement);
        if (nodeMaterials) await renderer.init();
        if (nativeGPU && !renderer.backend.isWebGPUBackend) throw Error('Native WebGPU test fell back to WebGL');
        const target = nodeMaterials ? new THREE.RenderTarget(size, size) : new THREE.WebGLRenderTarget(size, size);
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0);
        const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, .1, 20);
        camera.position.set(0, 8, 0); camera.up.set(0, 0, -1); camera.lookAt(0, 0, 0);
        const config = { outer: .28, inner: .19, life: .6, opacity: .85, grow: .8 };
        for (const [i, z] of [-.85, .85].entries()) {
          CombatLungeTrails.emit(scene, -.85, 0, z, 0xff0000, config);
          CombatLungeTrails.emit(scene, .85, 0, z, 0x00ffff, config);
        }
        // Render into an explicit target: no dependence on presentation/screenshot timing.
        async function capture(dt) {
          CombatLungeTrails.update(dt);
          renderer.setRenderTarget(target);
          renderer.render(scene, camera);
          let pixels;
          if (nodeMaterials) pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
          else {
            pixels = new Uint8Array(size * size * 4);
            renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
          }
          const counts = [0, 0, 0, 0]; // One populated quadrant per stamp, independent of readback row direction.
          let peak = 0, redPixels = 0, cyanPixels = 0, total = 0;
          for(let y=0;y<size;y++)for(let x=0;x<size;x++){
            const offset = (y*size+x)*4, r = pixels[offset], g = pixels[offset+1], b = pixels[offset+2];
            const intensity = Math.max(r,g,b);
            if (intensity < 8) continue;
            peak = Math.max(peak,intensity); total++; counts[(y>=size/2?2:0)+(x>=size/2?1:0)]++;
            if (r > g*2 && r > b*2) redPixels++;
            if (g > r*2 && b > r*2) cyanPixels++;
          }
          return { counts, peak, redPixels, cyanPixels, total, debug:CombatLungeTrails.debugSnapshot(), meshes:scene.children.length };
        }
        try {
          const early = await capture(.05), middle=await capture(.25), gone=await capture(.4);
          return { early, middle, gone };
        } finally { renderer.setRenderTarget(null); target.dispose(); renderer.dispose(); }
      }, { nodeMaterials, nativeGPU });
      assert.deepEqual(errors, [], backend + ': no shader/page errors');
      assert.equal(result.early.meshes, 1, backend + ': one batched mesh');
      assert.equal(result.early.debug.activeStamps, 4);
      assert(result.early.counts.every(count => count > 30), backend + ': each instance draws visible pixels');
      assert(result.early.redPixels > 60 && result.early.cyanPixels > 60, backend + ': distinct per-instance tint');
      assert(result.middle.total > result.early.total, backend + ': GPU grows the ring footprint');
      assert(result.middle.peak < result.early.peak, backend + ': GPU decreases opacity');
      assert.equal(result.middle.debug.attributeWrites, result.early.debug.attributeWrites, backend + ': no stationary attribute rewrite');
      assert.equal(result.gone.total, 0, backend + ': no remaining ring pixels after expiry');
      assert.equal(result.gone.meshes, 0, backend + ': empty batch detaches');
      console.log(backend + ' lunge stamps: 4 visible colored instances, GPU growth/fade, no expired pixels');
    } finally { await browser.close(); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
