// Entry for docs/vendor/three/three.webgpu.global.min.js, loaded instead of
// the default bundle only for ?renderer=webgpu (see docs/index.html and
// docs/js/renderer-backend.js). Adds WebGPURenderer, the node materials and
// TSL to the same window.THREE namespace.
import * as WEBGPU from 'three/webgpu';
import { publishThree } from './namespace.js';

// three/webgpu re-exports all of three's core; only PMREMGenerator differs
// (a node-based one). Keep the WebGL one under the usual name.
const { PMREMGenerator: WebGPUPMREMGenerator, WebGPURenderer: BaseWebGPURenderer, ...webgpu } = WEBGPU;

class WebGPURenderer extends BaseWebGPURenderer {
  constructor(parameters) {
    super(parameters);
    // Materials WebGPURenderer cannot run (GLSL ShaderMaterial /
    // RawShaderMaterial) are not drawn: three would substitute an empty
    // NodeMaterial that ignores their custom attributes. Each skipped material is counted here until its port to
    // TSL lands (docs/architecture/webgpu-migration.md, stage 2).
    this.hobunjiSkippedMaterials = new Map();
    const supported = new WeakMap();
    this.setRenderObjectFunction((object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) => {
      // WebGLRenderer silently skips a geometry with nothing to draw (the game keeps empty placeholder geometries in the
      // scene); WebGPURenderer would issue the draw anyway, and on some drivers that loses the device.
      if (!geometry.attributes.position && !geometry.index && !material.positionNode) return;
      let ok = supported.get(material);
      if (ok === undefined) {
        ok = !!material.isNodeMaterial || this.library.getMaterialNodeClass(material.type) !== null;
        supported.set(material, ok);
        if (!ok) {
          const key = `${material.type}:${material.name || object.name || object.type}`;
          if (!this.hobunjiSkippedMaterials.has(key)) console.warn(`[WebGPURenderer] not drawn until ported to TSL: ${key}`);
          this.hobunjiSkippedMaterials.set(key, (this.hobunjiSkippedMaterials.get(key) || 0) + 1);
        }
      }
      if (ok) this.renderObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
    });
  }

  // render() and clear() throw before the async init() resolves; the game
  // creates its renderer synchronously, so skip frames until it is ready.
  render(scene, camera) {
    if (this._initialized === false) return undefined;
    return super.render(scene, camera);
  }

  clear(color, depth, stencil) {
    if (this._initialized === false) return undefined;
    return super.clear(color, depth, stencil);
  }
}

publishThree({ ...webgpu, WebGPURenderer, WebGPUPMREMGenerator }, 'webgpu');
