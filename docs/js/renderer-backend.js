// Renderer backend: the one place that decides which three.js renderer the
// game draws with. index.html picks the bundle from ?renderer= (or
// localStorage hobunjiRenderer) and records the choice in
// window.__hobunjiRendererChoice:
//   'webgl'        -> THREE.WebGLRenderer (default; the r128-compatible path)
//   'webgpu'       -> THREE.WebGPURenderer (WebGPU, or its own WebGL2 backend
//                     on browsers without WebGPU)
//   'webgpu-webgl' -> THREE.WebGPURenderer forced onto its WebGL2 backend
// WebGPURenderer runs only node materials (TSL); the game's GLSL
// (ShaderMaterial / onBeforeCompile) is being ported in stage 2 of
// docs/architecture/webgpu-migration.md, so expect missing effects there.
//
// WebGPURenderer needs an async init() before it can draw. The bundle's
// subclass skips render()/clear() until then, so callers create it
// synchronously exactly like a WebGLRenderer and may await ready().
(() => {
  'use strict';
  if (window.HobunjiRenderer) return;
  const THREE = window.THREE;
  const requested = window.__hobunjiRendererChoice || 'webgl';
  const choice = requested !== 'webgl' && typeof THREE?.WebGPURenderer === 'function' ? requested : 'webgl';
  const readyByRenderer = new WeakMap();

  function isWebGPU(renderer) {
    return !!renderer?.isWebGPURenderer;
  }

  // params: the WebGLRenderer options the caller would have passed.
  function create(params = {}) {
    if (choice === 'webgl') {
      const renderer = new THREE.WebGLRenderer(params);
      readyByRenderer.set(renderer, Promise.resolve(renderer));
      return renderer;
    }
    const renderer = new THREE.WebGPURenderer({
      canvas: params.canvas,
      antialias: !!params.antialias,
      alpha: !!params.alpha,
      depth: params.depth !== false,
      stencil: params.stencil !== false, // WebGLRenderer's default: stencil-masked passes (held objects, ruin occlusion) need the canvas bit too.
      forceWebGL: choice === 'webgpu-webgl',
    });
    // Same output as the compat WebGLRenderer (r128-compat item 2): colors are
    // authored for linear output, so no sRGB encode on the canvas.
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    const ready = renderer.init().then(() => {
      console.info(`[HobunjiRenderer] WebGPURenderer ready (${renderer.backend?.isWebGPUBackend ? 'WebGPU' : 'WebGL2'} backend)`);
      return renderer;
    }, error => {
      console.error('[HobunjiRenderer] WebGPURenderer init failed', error);
      throw error;
    });
    readyByRenderer.set(renderer, ready);
    return renderer;
  }

  function ready(renderer) {
    return readyByRenderer.get(renderer) || Promise.resolve(renderer);
  }

  // Which backend actually draws: 'webgl', 'webgpu' or 'webgpu-webgl2' (WebGPURenderer on its fallback).
  function backendOf(renderer) {
    if (!isWebGPU(renderer)) return 'webgl';
    return renderer.backend?.isWebGPUBackend ? 'webgpu' : 'webgpu-webgl2';
  }

  // True when the game renderer runs node materials only (any WebGPURenderer
  // choice, including its WebGL2 backend): material factories with a TSL port
  // (js/outline-composite-material.js, js/sky-dome-node-materials.js) build that.
  const nodeMaterials = choice !== 'webgl';

  window.HobunjiRenderer = { choice, requested, nodeMaterials, create, ready, isWebGPU, backendOf };
})();
