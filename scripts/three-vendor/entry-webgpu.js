// Entry for docs/vendor/three/three.webgpu.global.min.js, loaded instead of
// the default bundle only for ?renderer=webgpu (see docs/index.html and
// docs/js/renderer-backend.js). Adds WebGPURenderer, the node materials and
// TSL to the same window.THREE namespace.
import * as WEBGPU from 'three/webgpu';
import { publishThree } from './namespace.js';

// three/webgpu re-exports all of three's core; only PMREMGenerator differs
// (a node-based one). Keep the WebGL one under the usual name.
const { PMREMGenerator: WebGPUPMREMGenerator, WebGPURenderer: BaseWebGPURenderer, ...webgpu } = WEBGPU;

// r128 legacy lights for node materials (r128-compat.js item 4b does it for the
// GLSL chunks): every light colour carries a factor of PI. The legacy distance
// falloff is a build-time patch (r128-source-patches.mjs).
{
  const updateAnalytic = webgpu.AnalyticLightNode.prototype.update;
  webgpu.AnalyticLightNode.prototype.update = function hobunjiLegacyLightUpdate(frame) {
    const result = updateAnalytic.call(this, frame);
    this.color.multiplyScalar(Math.PI);
    return result;
  };
  const updateHemisphere = webgpu.HemisphereLightNode.prototype.update;
  webgpu.HemisphereLightNode.prototype.update = function hobunjiLegacyHemisphereUpdate(frame) {
    const result = updateHemisphere.call(this, frame); // Sky colour: AnalyticLightNode above.
    this.groundColorNode.value.multiplyScalar(Math.PI);
    return result;
  };
}

// Resolves now, or when a hidden document is shown again.
function whenVisible() {
  if (typeof document === 'undefined' || !document.hidden) return Promise.resolve();
  return new Promise(resolve => {
    const shown = () => { if (document.hidden) return; document.removeEventListener('visibilitychange', shown); resolve(); };
    document.addEventListener('visibilitychange', shown);
  });
}

// Pipeline and shader reuse. three releases a render pipeline, and its shader
// modules, the moment no render object uses it. The game's depth replays
// (held-object compositor, PNG-plane occluder, score-note actor depth) flip
// colorWrite/depthWrite/depthFunc/stencil on the same materials every frame
// and restore them afterwards, so each flip released the other state's
// pipeline and the next frame compiled it again: hundreds of
// createShaderModule calls a second in a still farmhouse. WebGL keeps its
// programs, so it never paid this. Releases are parked instead, and only made
// once a pipeline or program has stayed unused for PIPELINE_IDLE_MS; one that
// is asked for again in the meantime is found in three's own caches and
// revived. Swept from render() at most once a second.
const PIPELINE_IDLE_MS = 10000;
const PIPELINE_SWEEP_MS = 1000;
function deferPipelineReleases(pipelines) {
  if (!pipelines || pipelines.hobunjiDeferredRelease) return pipelines?.hobunjiDeferredRelease || null;
  const releasePipeline = pipelines._releasePipeline;
  const releaseProgram = pipelines._releaseProgram;
  if (typeof releasePipeline !== 'function' || typeof releaseProgram !== 'function') return null;
  const parked = new Map(); // pipeline or program -> [time parked, real release]
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  pipelines._releasePipeline = function hobunjiParkPipeline(pipeline) { parked.set(pipeline, [now(), releasePipeline]); };
  pipelines._releaseProgram = function hobunjiParkProgram(program) { parked.set(program, [now(), releaseProgram]); };
  const state = { parked, released: 0, revived: 0, lastSweep: 0 };
  state.sweep = (force = false) => {
    const t = now();
    if (!force && t - state.lastSweep < PIPELINE_SWEEP_MS) return;
    state.lastSweep = t;
    // Pipelines before programs: a pipeline's release must not find its programs gone.
    for (const pass of [false, true]) {
      for (const [item, [at, release]] of parked) {
        if ((release === releaseProgram) !== pass) continue;
        if (item.usedTimes > 0) { parked.delete(item); state.revived++; continue; }
        if (!force && t - at < PIPELINE_IDLE_MS) continue;
        parked.delete(item);
        release.call(pipelines, item);
        state.released++;
      }
    }
  };
  pipelines.hobunjiDeferredRelease = state;
  return state;
}

// One render list, and so one LightsNode, per camera layer mask. three keeps a
// single LightsNode per scene and sets on it whatever lights the camera's
// layers can see on that render() call. The game renders the same scene with
// the same camera on other layer masks (PNG-plane occluder depth, outline
// mask, held-object replays), and those see no lights; so the shared node's
// key changed back and forth inside every frame, and each object drawn in
// both passes had its render object, node state and bind groups thrown away
// and rebuilt (about a dozen PNG planes a frame in the farmhouse). With a list
// per mask each pass keeps its own LightsNode and its own cached render
// objects, which is what WebGL's per-program light state amounted to.
function keyRenderListsByLayers(renderLists) {
  if (!renderLists || renderLists.hobunjiLayerKeyed) return;
  renderLists.hobunjiLayerKeyed = true;
  const get = renderLists.get, dispose = renderLists.dispose;
  let byScene = new WeakMap(); // scene -> camera -> Map(mask -> { lighting, list })
  let RenderList = null;
  renderLists.get = function hobunjiLayerKeyedRenderList(scene, camera, lighting) {
    const mask = (camera?.layers?.mask ?? 1) >>> 0;
    let byCamera = byScene.get(scene);
    if (!byCamera) byScene.set(scene, byCamera = new WeakMap());
    let byMask = byCamera.get(camera);
    if (!byMask) byCamera.set(camera, byMask = new Map());
    let entry = byMask.get(mask);
    if (!entry || entry.lighting !== lighting) {
      if (!RenderList) RenderList = get.call(this, scene, camera, lighting).constructor; // three does not export it.
      const list = new RenderList(lighting, scene, camera);
      if (typeof lighting?.createNode === 'function') list.lightsNode = lighting.createNode();
      byMask.set(mask, entry = { lighting, list });
    }
    entry.list.frameId = this._frameId;
    this._activeLists.add(entry.list);
    return entry.list;
  };
  renderLists.dispose = function hobunjiLayerKeyedDispose() {
    byScene = new WeakMap();
    return dispose.call(this);
  };
}

function patchOcclusionReports(backend, listeners) {
  if (!backend?.hobunjiReportsOcclusion && backend?.isWebGPUBackend && typeof backend.resolveOccludedAsync === 'function' && typeof backend.getOcclusionData === 'function') {
    backend.hobunjiReportsOcclusion = true;
    backend.resolveOccludedAsync = async function hobunjiResolveOccludedAsync(renderContext) {
      const occlusionData = this.getOcclusionData(renderContext);
      const { currentOcclusionQueryBuffer: buffer, currentOcclusionQueryObjects: objects } = occlusionData;
      if (!buffer || !objects) return;
      occlusionData.currentOcclusionQueryObjects = null;
      occlusionData.currentOcclusionQueryBuffer = null;
      const occluded = new WeakSet();
      const samplesPassed = new Array(objects.length);
      try {
        await buffer.mapAsync(GPUMapMode.READ);
        const results = new BigUint64Array(buffer.getMappedRange());
        for (let i = 0; i < objects.length; i++) {
          if (objects[i] === undefined) continue;
          samplesPassed[i] = results[i] !== BigInt(0);
          if (!samplesPassed[i]) occluded.add(objects[i]);
        }
      } catch (error) {
        return; // Device lost or buffer destroyed: no result, so callers stay visible.
      } finally {
        try { buffer.destroy(); } catch (_) {}
      }
      occlusionData.occluded = occluded;
      for (const listener of listeners) {
        try { listener(objects, samplesPassed); } catch (error) { console.warn('[HobunjiRenderer] occlusion listener failed', error); }
      }
    };
  }
}

class WebGPURenderer extends BaseWebGPURenderer {
  constructor(parameters) {
    super(parameters);
    // Materials WebGPURenderer cannot run (GLSL ShaderMaterial /
    // RawShaderMaterial) are not drawn: three would substitute an empty
    // NodeMaterial that ignores their custom attributes. Each skipped material is counted here until its port to
    // TSL lands (docs/architecture/webgpu-migration.md, stage 2).
    this.hobunjiSkippedMaterials = new Map();
    // Built-in materials are drawn (three converts them to node materials) but
    // their GLSL onBeforeCompile patches are ignored. A material whose patch has
    // a TSL port says so with `hobunjiNodePort` (docs/js/node-material-ports.js);
    // the rest are counted here, the other half of the stage 2 to-do list.
    this.hobunjiIgnoredPatches = new Map();
    // WebGL's colour-mask lock (renderer.state.buffers.color.setMask/setLocked).
    // The held-object and PNG-occluder depth passes use it to draw depth only.
    // Without it they redrew the whole world for depth every frame. A locked mask
    // draws each object with colorWrite off, the same as WebGL's global mask.
    const colorMask = {
      mask: true,
      locked: false,
      setMask(mask) { if (!this.locked) this.mask = !!mask; },
      setLocked(locked) { this.locked = !!locked; },
      reset() { this.mask = true; this.locked = false; },
    };
    // WebGL's raw scissor state (renderer.state.scissor/setScissorTest) and
    // getCurrentViewport. The held-object replay clips itself to the held gear's
    // screen rectangle with these and drops everything outside it; without them
    // it ran full screen and redrew every visible object for depth. The rectangle
    // is in drawing-buffer pixels with WebGL's bottom-left origin; three's WebGPU
    // scissor is in logical pixels from the top-left. Like WebGL, the next
    // setRenderTarget() puts the renderer's own scissor back. Clears are not
    // clipped by it (WebGPU clears whole attachments), so a caller that needs a
    // clipped clear checks scissorClearsWholeTarget.
    const renderer = this;
    const bufferSize = new WEBGPU.Vector2();
    let saved = null; // { target, rect, test }: the scissor the raw state overrode, put back by setRenderTarget().
    const scissorOwner = () => {
      const target = renderer.getRenderTarget();
      if (!saved) {
        saved = target
          ? { target, rect: target.scissor.clone(), test: target.scissorTest }
          : { target: null, rect: renderer.getScissor(new WEBGPU.Vector4()), test: renderer.getScissorTest() };
      }
      return target;
    };
    this.state = {
      buffers: { color: colorMask },
      scissorClearsWholeTarget: true,
      scissor(rect) {
        const target = scissorOwner();
        const ratio = target ? 1 : renderer.getPixelRatio() || 1;
        const height = target ? target.height : renderer.getDrawingBufferSize(bufferSize).y;
        // One extra pixel each side: three floors the logical rectangle times the pixel ratio.
        const x = Math.max(0, rect.x - 1), top = Math.max(0, height - rect.y - rect.w - 1);
        if (target) target.scissor.set(x, top, rect.z + 2, rect.w + 2);
        else renderer.setScissor(x / ratio, top / ratio, (rect.z + 2) / ratio, (rect.w + 2) / ratio);
      },
      setScissorTest(test) {
        const target = scissorOwner();
        if (target) target.scissorTest = !!test;
        else renderer.setScissorTest(!!test);
      },
    };
    const setRenderTarget = this.setRenderTarget;
    this.setRenderTarget = function hobunjiSetRenderTarget(...args) {
      if (saved) {
        const { target, rect, test } = saved;
        saved = null;
        if (target) { target.scissor.copy(rect); target.scissorTest = test; }
        else { renderer.setScissor(rect); renderer.setScissorTest(test); }
      }
      return setRenderTarget.apply(this, args);
    };
    this.getCurrentViewport = function getCurrentViewport(target) {
      const renderTarget = this.getRenderTarget();
      if (renderTarget) return target.copy(renderTarget.viewport);
      return this.getViewport(target).multiplyScalar(this.getPixelRatio()).floor();
    };
    const renderObjectDirect = this._renderObjectDirect;
    this._renderObjectDirect = function hobunjiColorMaskedDraw(object, material, ...rest) {
      if (colorMask.mask || !material || material.colorWrite === false) return renderObjectDirect.call(this, object, material, ...rest);
      material.colorWrite = false;
      try { return renderObjectDirect.call(this, object, material, ...rest); } finally { material.colorWrite = true; }
    };
    this._handleObjectFunction = this._renderObjectDirect;
    // A texture marked for update with no image (a loader slot not filled yet)
    // throws in three's uploader and then leaves its binding without a GPU
    // texture; WebGLRenderer skips it. Give it three's loading path instead.
    this.hobunjiInitTextureGuard = () => {
      const textures = this._textures;
      if (!textures || textures.hobunjiNullImageGuard) return;
      const updateTexture = textures.updateTexture;
      textures.updateTexture = function hobunjiUpdateTexture(texture, options) {
        const source = texture?.source;
        if (source && source.data == null && texture.version > 0 && !texture.isRenderTargetTexture && !texture.isDepthTexture
          && !texture.isFramebufferTexture && !texture.isStorageTexture && !texture.isExternalTexture && !texture.isHTMLTexture) {
          // Marked for update with no image yet: upload nothing and bind the
          // default texture, like a texture still loading (version 0). The
          // update runs again once the image arrives and bumps the version.
          const version = texture.version;
          texture.version = 0;
          try { return updateTexture.call(this, texture, options); } finally { texture.version = version; }
        }
        return updateTexture.call(this, texture, options);
      };
      textures.hobunjiNullImageGuard = true;
    };
    // The start of each ignored patch's source, to find the file that installs it.
    this.hobunjiIgnoredPatchSources = new Map();
    const defaultOnBeforeCompile = webgpu.Material.prototype.onBeforeCompile;
    const supported = new WeakMap();
    // Rechecked whenever the material's version changes: a port may be installed after its first frame.
    const patchState = new WeakMap(); // material -> { version, key | null }
    const checkPatch = (object, material) => {
      const state = patchState.get(material);
      if (state && state.version === material.version) return;
      const ignored = material.onBeforeCompile !== defaultOnBeforeCompile && !material.hobunjiNodePort;
      const key = ignored ? `${material.type}:${material.name || object.name || object.type}` : null;
      if (state?.key && state.key !== key) {
        const left = this.hobunjiIgnoredPatches.get(state.key) - 1;
        if (left > 0) this.hobunjiIgnoredPatches.set(state.key, left);
        else this.hobunjiIgnoredPatches.delete(state.key);
      }
      if (key && state?.key !== key) {
        if (!this.hobunjiIgnoredPatches.has(key)) {
          console.warn(`[WebGPURenderer] GLSL patch ignored until ported to TSL: ${key}`);
          this.hobunjiIgnoredPatchSources.set(key, String(material.onBeforeCompile).slice(0, 240));
        }
        this.hobunjiIgnoredPatches.set(key, (this.hobunjiIgnoredPatches.get(key) || 0) + 1);
      }
      patchState.set(material, { version: material.version, key });
    };
    const isSupported = (material, label) => {
      let ok = supported.get(material);
      if (ok === undefined) {
        ok = !!material.isNodeMaterial || this.library.getMaterialNodeClass(material.type) !== null;
        supported.set(material, ok);
        if (!ok) {
          const key = `${material.type}:${material.name || label}`;
          if (!this.hobunjiSkippedMaterials.has(key)) console.warn(`[WebGPURenderer] not drawn until ported to TSL: ${key}`);
          this.hobunjiSkippedMaterials.set(key, (this.hobunjiSkippedMaterials.get(key) || 0) + 1);
        }
      }
      return ok;
    };
    // WebGPU needs every vertex attribute in a typed array of this realm it has
    // a vertex format for; WebGLRenderer uploads the others anyway.
    // Convert those once per geometry (and name them) instead of letting the
    // pipeline build throw mid-frame.
    this.hobunjiConvertedAttributes = new Map();
    const checkedGeometries = new WeakMap(); // geometry -> attribute count when checked
    const vertexArrays = [Float32Array, Uint32Array, Int32Array, Uint16Array, Int16Array, Uint8Array, Int8Array];
    const checkAttributes = (object, geometry) => {
      const names = Object.keys(geometry.attributes);
      if (checkedGeometries.get(geometry) === names.length) return;
      checkedGeometries.set(geometry, names.length);
      for (const name of names) {
        const attribute = geometry.attributes[name];
        const array = attribute?.isInterleavedBufferAttribute ? attribute.data?.array : attribute?.array;
        // three looks the vertex format up by constructor, so a typed array from another realm (iframe) fails too.
        if (!array || vertexArrays.includes(array.constructor) || (globalThis.Float16Array && array.constructor === globalThis.Float16Array)) continue;
        const key = `${geometry.name || object.name || object.type}:${name}:${array.constructor?.name}`;
        if (!this.hobunjiConvertedAttributes.has(key)) console.warn(`[WebGPURenderer] vertex attribute converted to Float32Array: ${key}`);
        this.hobunjiConvertedAttributes.set(key, (this.hobunjiConvertedAttributes.get(key) || 0) + 1);
        const converted = new Float32Array(array);
        if (attribute.isInterleavedBufferAttribute) attribute.data.array = converted;
        else attribute.array = converted;
        attribute.needsUpdate = true;
      }
    };
    // Occlusion query results (objects with occlusionTest) as a per-object
    // list, for docs/js/occlusion-queries.js. three only keeps a WeakSet of the
    // occluded objects of the latest resolution, which cannot say which
    // submission a result belongs to. This is three's own
    // WebGPUBackend.resolveOccludedAsync (r187), plus the notification. If
    // init() falls back to the WebGL2 backend this patch is left behind with
    // the WebGPU backend; the adapter checks the live backend's
    // hobunjiReportsOcclusion flag (a function name would not survive minifying).
    this.hobunjiOcclusionListeners = new Set();
    patchOcclusionReports(this.backend, this.hobunjiOcclusionListeners);
    // Device loss: see _onDeviceLost / hobunjiRecoverDevice below.
    this.hobunjiDeviceListeners = new Set();
    this.hobunjiDeviceState = { status: 'ok', losses: 0, recoveries: 0, failures: 0, lastLoss: null, lastError: null };
    this.hobunjiDisposed = false;
    this.hobunjiRecovery = null;
    const defaultOnBeforeRender = webgpu.Object3D.prototype.onBeforeRender;
    // The draw in progress, for drawObjectNow(): a hook running inside that
    // draw (onBeforeRender / onAfterRender) can add a draw to the same pass,
    // the WebGPU stand-in for WebGLRenderer.renderBufferDirect.
    this.hobunjiCurrentDraw = null;
    this.drawObjectNow = (object, material, scene, camera, group = null) => {
      const draw = this.hobunjiCurrentDraw, geometry = object?.geometry;
      if (!draw || !geometry || !material || !isSupported(material, object.name || object.type)) return false;
      checkAttributes(object, geometry);
      this._handleObjectFunction(object, material, scene, camera, draw.lightsNode, group, draw.clippingContext, draw.passId);
      return true;
    };
    const renderObjectInPass = (object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) => {
      const previous = this.hobunjiCurrentDraw;
      this.hobunjiCurrentDraw = { lightsNode, clippingContext, passId };
      try {
        this.renderObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      } finally {
        this.hobunjiCurrentDraw = previous;
      }
    };
    this.setRenderObjectFunction((object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) => {
      // WebGLRenderer silently skips a geometry with nothing to draw (the game keeps empty placeholder geometries in the
      // scene); WebGPURenderer would issue the draw anyway, and on some drivers that loses the device.
      if (!geometry.attributes.position && !geometry.index && !material.positionNode) return;
      checkAttributes(object, geometry);
      const override = material.allowOverride === true ? scene.overrideMaterial : null;
      if (override) {
        if (!isSupported(override, 'override')) return;
      } else {
        if (!isSupported(material, object.name || object.type)) return;
        if (!material.isNodeMaterial) checkPatch(object, material);
      }
      // WebGLRenderer passes object.onBeforeRender the material it draws with,
      // the override included; WebGPURenderer passes the object's own. The
      // game's outline hooks (per-mesh shell thickness, target cutouts) read
      // the override from that argument, so hand it over as WebGL does.
      const hook = override && object.onBeforeRender !== defaultOnBeforeRender ? object.onBeforeRender : null;
      if (!hook) {
        renderObjectInPass(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
        return;
      }
      const own = Object.prototype.hasOwnProperty.call(object, 'onBeforeRender');
      object.onBeforeRender = function hobunjiOverrideBeforeRender(renderer, s, c, g, m, gr) { return hook.call(this, renderer, s, c, g, override, gr); };
      try {
        renderObjectInPass(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      } finally {
        if (own) object.onBeforeRender = hook;
        else delete object.onBeforeRender;
      }
    });
  }

  // Device loss. three's default only logs and stops drawing for good; a WebGL
  // context comes back on its own but a WebGPU device never does. So the
  // renderer rebuilds itself in place: a new backend on the same canvas, then
  // three's init() again, which makes fresh managers. Every geometry, texture,
  // pipeline and render target re-uploads on its next draw from the CPU-side
  // data three keeps, and code holding this renderer keeps working. Frames are
  // skipped while it runs (render() below). Listeners in
  // hobunjiDeviceListeners get { type: 'lost' | 'restored' | 'failed' }.
  _onDeviceLost(info) {
    super._onDeviceLost(info);
    const state = this.hobunjiDeviceState;
    if (!state) return; // Lost before the constructor finished.
    state.losses++;
    state.lastLoss = { api: info?.api || null, reason: info?.reason || null, message: String(info?.message || ''), at: Date.now() };
    this.hobunjiNotifyDevice({ type: 'lost', info: state.lastLoss });
    if (!this.hobunjiDisposed) this.hobunjiRecoverDevice();
  }

  hobunjiNotifyDevice(event) {
    for (const listener of this.hobunjiDeviceListeners || []) {
      try { listener({ renderer: this, ...event }); } catch (error) { console.warn('[HobunjiRenderer] device listener failed', error); }
    }
  }

  hobunjiRecoverDevice() {
    if (this.hobunjiRecovery) return this.hobunjiRecovery;
    const state = this.hobunjiDeviceState;
    state.status = 'recovering';
    this.hobunjiRecovery = (async () => {
      const delays = WebGPURenderer.DEVICE_RETRY_DELAYS_MS;
      for (let attempt = 0; attempt < delays.length && !this.hobunjiDisposed; attempt++) {
        await new Promise(resolve => setTimeout(resolve, delays[attempt]));
        // Chrome can drop the GPU while the tab is in the background and only
        // bring it back once the tab is shown: do not spend attempts before then.
        await whenVisible();
        if (this.hobunjiDisposed) break;
        try {
          await this.hobunjiRebuildBackend();
          state.status = 'ok';
          state.recoveries++;
          state.lastError = null;
          console.info(`[HobunjiRenderer] device restored (${this.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2'} backend, attempt ${attempt + 1})`);
          this.hobunjiNotifyDevice({ type: 'restored', attempt: attempt + 1 });
          return true;
        } catch (error) {
          state.lastError = String(error?.message || error);
          console.warn(`[HobunjiRenderer] device restore attempt ${attempt + 1} failed: ${state.lastError}`);
        }
      }
      state.status = this.hobunjiDisposed ? 'disposed' : 'failed';
      if (!this.hobunjiDisposed) {
        state.failures++;
        // One more round the next time the tab is shown (after a hide).
        if (typeof document !== 'undefined') {
          const retry = () => {
            if (document.hidden) return;
            document.removeEventListener('visibilitychange', retry);
            if (!this.hobunjiDisposed && this.hobunjiDeviceState.status === 'failed') this.hobunjiRecoverDevice();
          };
          document.addEventListener('visibilitychange', retry);
        }
        console.error('[HobunjiRenderer] could not restore the graphics device; reload the page to draw again');
        this.hobunjiNotifyDevice({ type: 'failed', error: state.lastError });
      }
      return false;
    })().finally(() => { this.hobunjiRecovery = null; });
    return this.hobunjiRecovery;
  }

  async hobunjiRebuildBackend() {
    const old = this.backend;
    const canvas = this.domElement;
    if (old.isWebGLBackend) {
      // A WebGL context is restored by the browser (three prevents the
      // default on webglcontextlost); getContext() then hands back the same,
      // now working, context.
      if (old.gl?.isContextLost?.()) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { canvas.removeEventListener('webglcontextrestored', done); reject(new Error('WebGL context not restored')); }, 20000);
          function done() { clearTimeout(timer); resolve(); }
          canvas.addEventListener('webglcontextrestored', done, { once: true });
        });
      }
      canvas.removeEventListener('webglcontextlost', old._onContextLost);
    }
    // The old backend is dropped, not disposed: its device is gone, and
    // WebGLBackend.dispose() would lose the context again.
    const parameters = { ...old.parameters, canvas };
    delete parameters.device;
    delete parameters.context;
    const backend = new old.constructor(parameters);
    const fallback = this._getFallback;
    this._getFallback = null; // The canvas already has a context of this backend's kind.
    this.backend = backend;
    this._initialized = false;
    this._initPromise = null;
    this._isDeviceLost = false;
    this._frameBufferTargets.clear(); // Output targets belong to the old device; three recreates them on demand.
    try {
      await this.init();
    } catch (error) {
      this._initPromise = null;
      this._isDeviceLost = true;
      throw error;
    } finally {
      this._getFallback = fallback;
    }
    patchOcclusionReports(backend, this.hobunjiOcclusionListeners);
  }

  dispose() {
    this.hobunjiDisposed = true;
    return super.dispose();
  }

  // render() and clear() throw before the async init() resolves; the game
  // creates its renderer synchronously, so skip frames until it is ready.
  render(scene, camera) {
    if (this._initialized === false) return undefined;
    this.hobunjiInitTextureGuard();
    deferPipelineReleases(this._pipelines)?.sweep(); // Managers are new after a device rebuild.
    keyRenderListsByLayers(this._renderLists);
    return super.render(scene, camera);
  }

  clear(color, depth, stencil) {
    if (this._initialized === false) return undefined;
    return super.clear(color, depth, stencil);
  }
}

WebGPURenderer.DEVICE_RETRY_DELAYS_MS = [250, 1000, 3000, 8000, 15000];

publishThree({ ...webgpu, WebGPURenderer, WebGPUPMREMGenerator }, 'webgpu');
