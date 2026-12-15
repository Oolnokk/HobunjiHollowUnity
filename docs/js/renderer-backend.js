// Renderer backend: the one place that decides which three.js renderer the
// game draws with. index.html picks the bundle from ?renderer= (or
// localStorage hobunjiRenderer) and records the choice in
// window.__hobunjiRendererChoice:
//   'webgl'        -> THREE.WebGLRenderer (classic compatibility path)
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

  // Draw-hook sentinels: tiny colorless meshes that exist only so their
  // onBeforeRender runs in render order (hand/forearm/dance/yawn pose sync,
  // dance camera sampling, bandage arm roll). Each was a real draw submission
  // in every pass that drew its character (about four per NPC, six on the
  // player), the largest avoidable share of the main pass in a busy town.
  // Both renderers call object.onBeforeRender and only then the per-object
  // draw (WebGPU: this._renderObjectDirect, re-read every render; WebGL:
  // this.renderBufferDirect), so an instance-level wrapper keeps every hook,
  // its order and its per-pass calls, and skips only the submission.
  // Mark a sentinel with markDrawHookOnly(mesh).
  const drawHookOnlyStats = { skipped: 0 };
  function markDrawHookOnly(mesh) {
    if (mesh) (mesh.userData ||= {}).hobunjiDrawHookOnly = true;
    return mesh;
  }
  function installDrawHookOnlySkip(renderer) {
    const key = renderer?.isWebGPURenderer ? '_renderObjectDirect' : 'renderBufferDirect';
    const objectArg = renderer?.isWebGPURenderer ? 0 : 4; // WebGL: (camera, scene, geometry, material, object, group).
    const draw = renderer?.[key];
    if (typeof draw !== 'function' || draw.hobunjiDrawHookOnlySkip) return;
    const wrapped = function hobunjiSkipDrawHookOnly(...args) {
      if (args[objectArg]?.userData?.hobunjiDrawHookOnly === true) { drawHookOnlyStats.skipped++; return undefined; }
      return draw.apply(this, args);
    };
    wrapped.hobunjiDrawHookOnlySkip = true;
    renderer[key] = wrapped;
  }

  function isWebGPU(renderer) {
    return !!renderer?.isWebGPURenderer;
  }

  // params: the WebGLRenderer options the caller would have passed.
  function create(params = {}) {
    if (choice === 'webgl') {
      const renderer = new THREE.WebGLRenderer(params);
      installDrawHookOnlySkip(renderer);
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
    installDrawHookOnlySkip(renderer);
    const ready = renderer.init().then(() => {
      window.RendererBuildCounters?.install?.(renderer); // First-use shader/pipeline build counters for Pixel Probe.
      renderer.hobunjiDeviceListeners?.add?.(event=>{if(event.type==='restored')window.RendererBuildCounters?.install?.(renderer);}); // Recovery creates fresh managers on the same renderer.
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

  // Actual initialized backend; distinguish pending initialization and missing renderer.
  function backendOf(renderer) {
    if (!renderer) return 'unavailable';
    if (!isWebGPU(renderer)) return 'webgl';
    if (renderer.backend?.isWebGPUBackend && renderer.backend.device) return 'webgpu';
    if (renderer.backend?.gl) return 'webgpu-webgl2';
    return 'pending';
  }

  // True when the game renderer runs node materials only (any WebGPURenderer
  // choice, including its WebGL2 backend): material factories with a TSL port
  // (js/outline-composite-material.js, js/sky-dome-node-materials.js) build that.
  const nodeMaterials = choice !== 'webgl';

  // Reads a canvas rectangle (canvas pixels, top-left origin) as RGBA bytes,
  // top row first: Promise<Uint8Array>.
  // WebGL (and WebGPURenderer's WebGL2 fallback backend): gl.readPixels of the
  // default framebuffer, already settled; between frames it needs
  // preserveDrawingBuffer. WebGPU: copies the canvas's current texture. Call it
  // in the task that drew the frame (right after a render, or once
  // afterNextFrame() resolves): once the frame is presented the canvas hands
  // out a fresh, blank texture.
  function readPixels(renderer, x, y, width = 1, height = 1) {
    const canvas = renderer?.domElement;
    if (!canvas) return Promise.reject(new Error('renderer has no canvas'));
    x = Math.max(0, Math.min(canvas.width - 1, Math.floor(x)));
    y = Math.max(0, Math.min(canvas.height - 1, Math.floor(y)));
    width = Math.max(1, Math.min(canvas.width - x, Math.floor(width)));
    height = Math.max(1, Math.min(canvas.height - y, Math.floor(height)));
    const device = isWebGPU(renderer) ? renderer.backend?.device : null;
    if (!device) {
      const gl = isWebGPU(renderer) ? renderer.backend?.gl : renderer.getContext?.();
      if (!gl?.readPixels) return Promise.reject(new Error('no readable context'));
      const rows = new Uint8Array(width * height * 4);
      gl.readPixels(x, canvas.height - y - height, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rows);
      const out = new Uint8Array(rows.length), stride = width * 4; // GL rows run bottom-up.
      for (let row = 0; row < height; row++) out.set(rows.subarray((height - 1 - row) * stride, (height - row) * stride), row * stride);
      return Promise.resolve(out);
    }
    const context = renderer.backend.context || renderer.getContext?.();
    const texture = context?.getCurrentTexture?.();
    if (!texture) return Promise.reject(new Error('no canvas texture'));
    const bytesPerRow = Math.ceil(width * 4 / 256) * 256; // WebGPU copy rows are 256-byte aligned.
    const buffer = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture, origin: { x, y } }, { buffer, bytesPerRow }, { width, height });
    device.queue.submit([encoder.finish()]);
    const bgra = /^bgra/.test(texture.format);
    return buffer.mapAsync(GPUMapMode.READ).then(() => {
      const src = new Uint8Array(buffer.getMappedRange());
      const out = new Uint8Array(width * height * 4);
      for (let row = 0; row < height; row++) {
        for (let i = 0; i < width; i++) {
          const s = row * bytesPerRow + i * 4, d = (row * width + i) * 4;
          out[d] = src[s + (bgra ? 2 : 0)]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + (bgra ? 0 : 2)]; out[d + 3] = src[s + 3];
        }
      }
      return out;
    }).finally(() => { try { buffer.unmap(); } catch (_) {} buffer.destroy(); });
  }

  // Resolves inside a requestAnimationFrame callback queued now. The game
  // loop's callback for that frame was queued earlier, so it has drawn by then
  // and the frame is not yet presented: readPixels()/captureCanvas() see it.
  function afterNextFrame() {
    return new Promise(resolve => requestAnimationFrame(resolve));
  }

  // The canvas as something drawImage/toDataURL can read: the canvas itself
  // on WebGL, a 2D copy of the current frame on WebGPU (same timing rules as
  // readPixels).
  function captureCanvas(renderer) {
    const canvas = renderer?.domElement;
    if (!canvas) return Promise.reject(new Error('renderer has no canvas'));
    if (!renderer.backend?.device || !isWebGPU(renderer)) return Promise.resolve(canvas);
    return readPixels(renderer, 0, 0, canvas.width, canvas.height).then(bytes => {
      const copy = document.createElement('canvas');
      copy.width = canvas.width; copy.height = canvas.height;
      copy.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(bytes.buffer), canvas.width, canvas.height), 0, 0);
      return copy;
    });
  }

  // Waits until the GPU has finished the work submitted so far. WebGL: a 1x1
  // readPixels stalls until then and the promise is already settled.
  // WebGPU: resolves when the queue reports it (no stall, so the CPU keeps
  // going meanwhile). Null when neither is available.
  function gpuDone(renderer) {
    if (isWebGPU(renderer)) {
      const queue = renderer.backend?.device?.queue;
      if (queue?.onSubmittedWorkDone) return queue.onSubmittedWorkDone();
      const gl = renderer.backend?.gl; // WebGPURenderer's WebGL2 fallback backend.
      if (gl?.finish) { gl.finish(); return Promise.resolve(); }
      return null;
    }
    const gl = renderer?.getContext?.();
    if (!gl?.readPixels) return null;
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return Promise.resolve();
  }

  // Human-readable GPU/context line for debug reports.
  function describeContext(renderer) {
    const backend = backendOf(renderer); // Shared backend identity for on-demand diagnostics.
    if (backend === 'webgpu') {
      const info = renderer.backend?.device?.adapterInfo || renderer.backend?.adapter?.info;
      const gpu = info ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') : '';
      return { gpu: gpu || '(adapter info unavailable)', context: `WebGPURenderer (${backendOf(renderer)} backend)` };
    }
    if (backend === 'pending') return { gpu: '(adapter not ready)', context: 'WebGPURenderer (pending)' };
    const fallback = backend === 'webgpu-webgl2'; // Inspect the existing fallback context, not a new canvas.
    const gl = fallback ? renderer.backend.gl : renderer?.getContext?.();
    if (!gl) return null;
    const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
    return {
      gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '(unavailable — extension not exposed)',
      context: `${fallback ? 'WebGPURenderer (webgpu-webgl2 backend) ' : ''}${fallback || (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext) ? 'WebGL2' : 'WebGL1'}  DEPTH_BITS=${gl.getParameter(gl.DEPTH_BITS)}  STENCIL_BITS=${gl.getParameter(gl.STENCIL_BITS)}`,
    };
  }

  // Dev/test: lose the renderer's GPU device the way a driver reset does, to
  // exercise the rebuild in scripts/three-vendor/entry-webgpu.js. WebGPU: the
  // device is destroyed and the loss reported (three ignores the 'destroyed'
  // reason a plain destroy() gives). WebGL (either renderer): the context is
  // lost and restored restoreAfterMs later.
  function simulateDeviceLoss(renderer, { restoreAfterMs = 500 } = {}) {
    const device = isWebGPU(renderer) ? renderer.backend?.device : null;
    if (device) {
      device.destroy();
      renderer.onDeviceLost({ api: 'WebGPU', message: 'simulated device loss', reason: 'unknown' });
      return true;
    }
    const gl = isWebGPU(renderer) ? renderer.backend?.gl : renderer?.getContext?.();
    const ext = gl?.getExtension?.('WEBGL_lose_context');
    if (!ext) return false;
    ext.loseContext();
    setTimeout(() => ext.restoreContext(), restoreAfterMs);
    return true;
  }

  // { status: 'ok' | 'recovering' | 'failed' | 'disposed', losses, recoveries, ... } on WebGPURenderer; null otherwise.
  function deviceState(renderer) {
    return renderer?.hobunjiDeviceState ? { ...renderer.hobunjiDeviceState } : null;
  }

  // Three r187's native geometry/attribute managers own these GPU buffers.
  // Register disposal before uploading anything; never allocate a parallel
  // buffer or fake a render pass. Restrict to the audited genuine WebGPU backend.
  const PROP_UPLOAD_MIN_BYTES = 256 * 1024; // Small proxies are cheaper to publish normally.
  // One admission per lane per gameplay browser frame, shared between terrain
  // and props. Reserve the next frame for a denied owner to prevent starvation.
  const preparationLanes = new WeakMap(); // Renderer lifetime owns both gates; no retained scene or geometry.
  function claimPreparationFrame(renderer,lane,owner) {
    const frame=window.RuntimeFrameScheduler?.frameId?.(); // The existing browser-frame clock, not render-pass count.
    if(!renderer||!Number.isSafeInteger(frame)||frame<=0)return true;
    let gates=preparationLanes.get(renderer);
    if(!gates){gates={};preparationLanes.set(renderer,gates);}
    let gate=gates[lane];
    if(!gate)gate=gates[lane]={frame:-1,used:null,reserved:null,next:null};
    if(gate.frame!==frame){
      gate.reserved=gate.frame===frame-1?gate.next:null;
      gate.frame=frame;gate.used=null;gate.next=null;
    }
    if(gate.used||(gate.reserved&&gate.reserved!==owner)){
      if(gate.used!==owner)gate.next=owner;
      return false;
    }
    gate.used=owner;
    return true;
  }

  function claimRenderPreparation(owner) {
    return claimPreparationFrame(window.__hobunjiGameRenderer,'cpu',owner);
  }

  function createPropUpload(renderer, geometry, owner='prop') {
    const backend = renderer?.backend, geometries = renderer?._geometries, attributes = renderer?._attributes;
    const device = backend?.device; // A job is tied to this exact device and native manager generation.
    if (String(THREE?.REVISION) !== '187' || !renderer?.isWebGPURenderer || renderer._initialized !== true
      || !backend?.isWebGPUBackend || !device || typeof device.pushErrorScope !== 'function' || typeof device.popErrorScope !== 'function' || renderer._isDeviceLost || renderer.hobunjiDisposed
      || typeof geometries?.initGeometry !== 'function' || typeof geometries.has !== 'function'
      || typeof attributes?.update !== 'function' || typeof attributes.has !== 'function'
      || typeof attributes.delete !== 'function' || typeof attributes.data?.delete !== 'function'
      || typeof backend.getBufferAttribute !== 'function' || typeof backend.has !== 'function' || typeof backend.get !== 'function' || typeof backend.delete !== 'function'
      || !geometry?.isBufferGeometry || geometries.has(geometry)) return null;
    const entries = Object.values(geometry.attributes).map(attr => ({attr,type:1})); // r187 AttributeType.VERTEX.
    if (geometry.index) entries.push({attr:geometry.index,type:2}); // r187 AttributeType.INDEX.
    if (!entries.length || entries.some(({attr,type})=>!attr?.isBufferAttribute || attr.isInterleavedBufferAttribute
      || attr.isStorageBufferAttribute || attr.isInstancedBufferAttribute || attr.normalized
      || backend.getBufferAttribute(attr)!==attr
      || (type===1 ? !(attr.array instanceof Float32Array) : !(attr.array instanceof Uint16Array || attr.array instanceof Uint32Array))
      || !attr.array.byteLength || attributes.has(attr))) return null;
    const bytes = entries.reduce((sum,e)=>sum+e.attr.array.byteLength,0);
    if(bytes<PROP_UPLOAD_MIN_BYTES) return null;
    const current = () => renderer._initialized===true && !renderer._isDeviceLost && !renderer.hobunjiDisposed
      && renderer.backend===backend && backend.device===device && renderer._geometries===geometries && renderer._attributes===attributes
      && (!renderer.hobunjiDeviceState || renderer.hobunjiDeviceState.status==='ok');
    if(!current())return null;
    // Registration installs Three's geometry dispose listener for *all* attributes,
    // including ones pre-uploaded but never drawn.
    geometries.initGeometry(geometry);
    let cursor=0, pending=null, failure=null; // Error-scope results are observed on later renders; callbacks never publish or retain the scene.
    return {
      bytes, current, failure:()=>failure, // Read-only status for urgent fallback; never submits work.
      step() {
        if(!current())return {cancelled:true};
        if(failure)throw failure;
        if(pending)return {waiting:true,bytes:0};
        if(cursor>=entries.length)return {done:true,bytes:0};
        if(!claimPreparationFrame(renderer,'gpu',owner))return {deferred:true,bytes:0}; // Admission delay is not a driver error-scope wait.
        const {attr,type}=entries[cursor];
        const scopes=[]; // Pop every pushed scope synchronously, before returning to the game's render pipeline.
        try {
          for(const filter of ['out-of-memory','internal','validation']) { device.pushErrorScope(filter); scopes.push(filter); }
          attributes.update(attr,type); // Native cache entry, memory counters and GPU buffer ownership.
        } catch(error) {
          // r187 Attributes.update creates a cache entry *before* allocating the
          // buffer. A failed allocation leaves an incomplete entry that would
          // otherwise throw during geometry.dispose and skip remaining buffers.
          if (attributes.has(attr) && attributes.get(attr).version===undefined) {
            attributes.data.delete(attr);
            if (backend.has(attr)) { try { backend.get(attr).buffer?.destroy(); } finally { backend.delete(attr); } }
            renderer.info?.destroyAttribute?.(attr);
          }
          throw error;
        } finally {
          const results=[];
          while(scopes.length){scopes.pop();try{results.push(device.popErrorScope());}catch(error){failure=error;}}
          if(results.length){
            pending=Promise.all(results).then(errors=>{const error=errors.find(Boolean);if(error)failure=new Error(String(error.message||error));},error=>{failure=error;}).finally(()=>{pending=null;});
          }
        }
        cursor++;
        return {done:false,bytes:attr.array.byteLength}; // Final publication waits for the last attribute's error-scope result.
      },
    };
  }

  function createArrivalGeometryUpload(renderer, geometry) {
    const backend = renderer?.backend, geometries = renderer?._geometries, attributes = renderer?._attributes;
    const device = backend?.device; // A job is tied to this exact device and native manager generation.
    if (String(THREE?.REVISION) !== '187' || !renderer?.isWebGPURenderer || renderer._initialized !== true
      || !backend?.isWebGPUBackend || !device || typeof device.pushErrorScope !== 'function' || typeof device.popErrorScope !== 'function' || renderer._isDeviceLost || renderer.hobunjiDisposed
      || typeof geometries?.initGeometry !== 'function' || typeof geometries.has !== 'function'
      || typeof attributes?.update !== 'function' || typeof attributes.has !== 'function'
      || typeof attributes.delete !== 'function' || typeof attributes.data?.delete !== 'function'
      || typeof backend.getBufferAttribute !== 'function' || typeof backend.has !== 'function' || typeof backend.get !== 'function' || typeof backend.delete !== 'function'
      || !geometry?.isBufferGeometry) return null;
    const entries = Object.values(geometry.attributes).map(attr => ({attr,type:1})); // r187 AttributeType.VERTEX.
    if (geometry.index) entries.push({attr:geometry.index,type:2}); // r187 AttributeType.INDEX.
    if (!entries.length || entries.some(({attr,type})=>!attr?.isBufferAttribute || attr.isInterleavedBufferAttribute
      || attr.isStorageBufferAttribute || attr.isInstancedBufferAttribute || attr.normalized
      || backend.getBufferAttribute(attr)!==attr
      || (type===1 ? !(attr.array instanceof Float32Array) : !(attr.array instanceof Uint16Array || attr.array instanceof Uint32Array))
      || !attr.array.byteLength)) return null;
    const bytes = entries.reduce((sum,e)=>sum+e.attr.array.byteLength,0);
    const current = () => renderer._initialized===true && !renderer._isDeviceLost && !renderer.hobunjiDisposed
      && renderer.backend===backend && backend.device===device && renderer._geometries===geometries && renderer._attributes===attributes
      && (!renderer.hobunjiDeviceState || renderer.hobunjiDeviceState.status==='ok');
    if(!current())return null;
    // Registration installs Three's geometry dispose listener for *all* attributes,
    // including ones pre-uploaded but never drawn.
    if (!geometries.has(geometry)) geometries.initGeometry(geometry);
    let cursor=0, pending=null, failure=null; // Error-scope results are observed on later renders; callbacks never publish or retain the scene.
    return {
      bytes, current,
      step() {
        if(!current())return {cancelled:true};
        if(failure)throw failure;
        if(pending)return {waiting:true,bytes:0};
        if(cursor>=entries.length)return {done:true,bytes:0};
        const {attr,type}=entries[cursor];
        if (attributes.has(attr)) { cursor++; return {done:false,bytes:0}; } // Previously drawn attributes stay owned by Three.
        let submittedEntry=null; // Only remove the exact native cache entry created by this submission.
        const scopes=[]; // Pop every pushed scope synchronously, before returning to the game's render pipeline.
        try {
          for(const filter of ['out-of-memory','internal','validation']) { device.pushErrorScope(filter); scopes.push(filter); }
          attributes.update(attr,type); // Native cache entry, memory counters and GPU buffer ownership.
          submittedEntry=attributes.get(attr);
        } catch(error) {
          // r187 Attributes.update creates a cache entry *before* allocating the
          // buffer. A failed allocation leaves an incomplete entry that would
          // otherwise throw during geometry.dispose and skip remaining buffers.
          if (attributes.has(attr) && attributes.get(attr).version===undefined) {
            attributes.data.delete(attr);
            if (backend.has(attr)) { try { backend.get(attr).buffer?.destroy(); } finally { backend.delete(attr); } }
            renderer.info?.destroyAttribute?.(attr);
          }
          throw error;
        } finally {
          const results=[];
          while(scopes.length){scopes.pop();try{results.push(device.popErrorScope());}catch(error){failure=error;}}
          if(results.length){
            pending=Promise.all(results).then(errors=>{const error=errors.find(Boolean);if(error)failure=new Error(String(error.message||error));},error=>{failure=error;}).finally(()=>{
              if(failure&&current()&&submittedEntry&&attributes.has(attr)&&attributes.get(attr)===submittedEntry){
                try { attributes.delete(attr); } catch(error) { console.warn('[residency] failed GPU attribute cleanup',error); }
              }
              pending=null;
            });
          }
        }
        cursor++;
        return {done:false,bytes:attr.array.byteLength}; // Final publication waits for the last attribute's error-scope result.
      },
    };
  }

  // Run only under the opaque loader. The manager owns the actual geometry's
  // buffers, including disposal on later terrain edits; no parallel buffers.
  function* warmStaticGeometry(renderer, geometries, allGeometries=geometries) {
    if (backendOf(renderer)!=='webgpu' || String(THREE?.REVISION)!=='187')
      throw Error('GPU warmup requires native Three r187 WebGPU');
    const owners=new Map(), shared=new Set(); // Detect geometry wrappers that share native attributes.
    for(const geometry of allGeometries){
      for(const attr of [geometry.index,...Object.values(geometry.attributes||{})]){
        if(!attr)continue;
        if(owners.has(attr)&&owners.get(attr)!==geometry){shared.add(geometry);shared.add(owners.get(attr));}
        else owners.set(attr,geometry);
      }
    }
    owners.clear();
    const iterator=geometries.values(), active=[]; // Bounded parallel error-scope waits; at most one step per job per browser frame.
    let exhausted=false;
    while(!exhausted||active.length){
      const start=performance.now(), completed=[];
      while(!exhausted&&active.length<12&&performance.now()-start<8){
        const next=iterator.next();
        if(next.done){exhausted=true;break;}
        const upload=shared.has(next.value)?null:createArrivalGeometryUpload(renderer,next.value);
        if(!upload){completed.push('skipped');continue;}
        active.push(upload);
      }
      for(let i=active.length-1;i>=0;i--){
        if(performance.now()-start>=8)break;
        const result=active[i].step();
        if(result.cancelled)throw Error('renderer changed during GPU warmup');
        if(result.done){active.splice(i,1);completed.push('uploaded');}
      }
      yield completed; // Caller's frame driver waits before any further submissions.
    }
  }

  window.HobunjiRenderer = { choice, requested, nodeMaterials, create, ready, isWebGPU, backendOf, readPixels, afterNextFrame, captureCanvas, gpuDone, describeContext, simulateDeviceLoss, deviceState, markDrawHookOnly, drawHookOnlyStats, createPropUpload, claimRenderPreparation, warmStaticGeometry };
})();
