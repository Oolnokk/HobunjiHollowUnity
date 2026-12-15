// Renderer-neutral occlusion queries (window.HobunjiOcclusionQueries).
//
// js/actor-render-occlusion.js and js/distant-scenery-view-cull.js draw small
// proxy boxes against the world's depth buffer and ask the GPU whether any
// sample passed. On WebGLRenderer that is a WebGL2 query begun and ended
// around each proxy's draw. WebGPURenderer has no raw GL: an object with
// `occlusionTest = true` gets a query of its own, and the results come back
// later. The bundle (scripts/three-vendor/entry-webgpu.js) reports them as a
// per-object list through renderer.hobunjiOcclusionListeners.
//
// Usage, the same on both renderers:
//   const q = HobunjiOcclusionQueries.forRenderer(renderer); // null: no queries, fail open
//   const handle = q.create();
//   q.track(proxy, handle);          // before renderer.render(proxyScene, camera)
//   proxy.onBeforeRender = () => q.begin(handle);
//   proxy.onAfterRender = () => q.end(handle);
//   renderer.render(proxyScene, camera);
//   q.submitted();
//   ... later frames: q.result(handle) -> null (not ready) | true (samples passed) | false (fully hidden)
//   q.release(handle);
//   q.flush(renderer, camera);       // once per frame, after the probes, in the same render-target slot
//
// WebGPU quirks this hides:
// - A render resolves the previous query batch on its camera and target, not
//   its own. flush() renders a one-box sentinel when a batch would otherwise
//   wait for the next probe render.
// - Results name objects, and the proxies are reused, so batches are matched
//   to results in submission order.
// - An answer that never comes reads as "visible" after RESULT_TIMEOUT_MS.
(() => {
  'use strict';
  if (window.HobunjiOcclusionQueries) return;

  const RESULT_TIMEOUT_MS = 2000;

  const webglAdapters = new WeakMap(); // gl context -> adapter
  const webgpuAdapters = new WeakMap(); // renderer -> adapter

  function webglAdapter(gl) {
    let adapter = webglAdapters.get(gl);
    if (adapter) return adapter;
    const target = gl.ANY_SAMPLES_PASSED_CONSERVATIVE || gl.ANY_SAMPLES_PASSED;
    if (!target) return null;
    adapter = {
      kind: 'webgl2',
      create() {
        const query = gl.createQuery();
        if (!query) throw new Error('create-query-failed');
        return { query, started: false, done: false, passed: true };
      },
      track() {},
      begin(handle) {
        if (!handle || handle.started || handle.done) return;
        gl.beginQuery(target, handle.query);
        handle.started = true;
      },
      end(handle) {
        if (!handle?.started) return;
        gl.endQuery(target);
        handle.started = false;
      },
      // Close a query left open by a render that threw between its hooks.
      abort(handle) { if (handle?.started) { try { gl.endQuery(target); } catch (_) {} handle.started = false; } },
      submitted() {},
      result(handle) {
        if (!handle) return true;
        if (handle.done) return handle.passed;
        if (!gl.getQueryParameter(handle.query, gl.QUERY_RESULT_AVAILABLE)) return null;
        handle.passed = !!gl.getQueryParameter(handle.query, gl.QUERY_RESULT);
        handle.done = true;
        return handle.passed;
      },
      release(handle) { if (handle?.query) { try { gl.deleteQuery(handle.query); } catch (_) {} handle.query = null; } },
      flush() {},
      snapshot() { return { kind: 'webgl2' }; },
    };
    webglAdapters.set(gl, adapter);
    return adapter;
  }

  function webgpuAdapter(renderer) {
    let adapter = webgpuAdapters.get(renderer);
    if (adapter) return adapter;
    const queue = []; // Submitted batches, oldest first: { entries: Map(proxy -> handle), sentinel }
    let open = null; // Batch being filled for the next render.
    let lastWasSentinel = true; // Whether the latest occlusion render was the sentinel.
    const stats = { batches: 0, resolved: 0, mismatched: 0, sentinels: 0, timeouts: 0 };
    let sentinelScene = null, sentinel = null;

    const settle = (batch, objects, passed) => {
      for (const [proxy, handle] of batch.entries) {
        const index = objects ? objects.indexOf(proxy) : -1;
        handle.done = true;
        handle.passed = index < 0 ? true : passed[index] !== false; // A proxy that was not drawn stays visible.
      }
    };
    renderer.hobunjiOcclusionListeners.add((objects, passed) => {
      // Results arrive in submission order. Skip (fail open) any batch whose
      // proxies are not the ones this result names.
      while (queue.length) {
        const batch = queue.shift();
        const matches = objects.every(object => object === undefined || batch.entries.has(object) || object === sentinel);
        if (matches && (batch.entries.size || batch.sentinel)) {
          settle(batch, objects, passed);
          stats.resolved++;
          return;
        }
        settle(batch, null, null);
        stats.mismatched++;
      }
    });

    // Queries in flight on a lost device never answer: read them as visible
    // now rather than after the timeout, and start clean on the rebuilt one.
    renderer.hobunjiDeviceListeners?.add(event => {
      if (event.type !== 'lost') return;
      for (const batch of queue) settle(batch, null, null);
      if (open) settle(open, null, null);
      queue.length = 0; open = null; lastWasSentinel = true;
      stats.deviceLosses = (stats.deviceLosses || 0) + 1;
    });

    adapter = {
      kind: 'webgpu',
      create() { return { done: false, passed: true, submittedAt: 0 }; },
      track(proxy, handle) {
        if (!open) open = { entries: new Map(), sentinel: false };
        proxy.occlusionTest = true;
        open.entries.set(proxy, handle);
      },
      begin() {},
      end() {},
      abort() {},
      submitted() {
        if (!open) return;
        const now = performance.now();
        for (const handle of open.entries.values()) handle.submittedAt = now;
        queue.push(open);
        open = null;
        lastWasSentinel = false;
        stats.batches++;
      },
      result(handle) {
        if (!handle) return true;
        if (handle.done) return handle.passed;
        if (handle.submittedAt && performance.now() - handle.submittedAt > RESULT_TIMEOUT_MS) {
          handle.done = true; handle.passed = true; stats.timeouts++;
          return true;
        }
        return null;
      },
      release(handle) { if (handle) handle.done = true; },
      // The latest real batch resolves only when another occlusion render
      // follows on the same camera and target: draw the sentinel box.
      flush(rendererNow, camera) {
        if (lastWasSentinel || !queue.length || !camera || rendererNow !== renderer) return;
        const T = window.THREE;
        if (!sentinelScene) {
          sentinelScene = new T.Scene();
          (sentinelScene.userData ||= {}).hobunjiOutlineSequenceNeutral = true;
          sentinel = new T.Mesh(new T.BoxGeometry(0.001, 0.001, 0.001),
            new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: true, fog: false, toneMapped: false }));
          sentinel.name = 'occlusion_query_flush_sentinel';
          sentinel.frustumCulled = false;
          sentinel.occlusionTest = true;
          sentinelScene.add(sentinel);
        }
        const previousAutoClear = renderer.autoClear;
        const previousShadows = renderer.shadowMap?.autoUpdate;
        try {
          renderer.autoClear = false;
          if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;
          renderer.render(sentinelScene, camera);
          queue.push({ entries: new Map(), sentinel: true });
          lastWasSentinel = true;
          stats.sentinels++;
        } finally {
          renderer.autoClear = previousAutoClear;
          if (renderer.shadowMap) renderer.shadowMap.autoUpdate = previousShadows;
        }
      },
      snapshot() { return { kind: 'webgpu', queued: queue.length, ...stats }; },
    };
    webgpuAdapters.set(renderer, adapter);
    return adapter;
  }

  function forRenderer(renderer) {
    if (!renderer) return null;
    if (renderer.isWebGPURenderer) {
      // Only the WebGPU backend reports per-object results (the bundle patch);
      // the WebGL2 fallback backend gets no queries, so culling fails open.
      if (renderer.backend?.hobunjiReportsOcclusion !== true) return null;
      if (!renderer.hobunjiOcclusionListeners) return null;
      return webgpuAdapter(renderer);
    }
    if (!renderer.capabilities?.isWebGL2 || typeof renderer.getContext !== 'function') return null;
    const gl = renderer.getContext();
    if (!gl?.createQuery || !gl.beginQuery || !gl.endQuery || !gl.getQueryParameter) return null;
    return webglAdapter(gl);
  }

  window.HobunjiOcclusionQueries = Object.freeze({ forRenderer, RESULT_TIMEOUT_MS });
})();
