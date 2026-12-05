// Entry for docs/vendor/three/three.webgpu.global.min.js — loaded instead of
// the default bundle when the game runs with ?renderer=webgpu (see
// js/renderer-backend.js and docs/architecture/webgpu-migration.md). Same
// namespace as the default bundle plus WebGPURenderer, the node materials and
// TSL (THREE.TSL). three/webgpu and three share three.core.js, so classes such
// as Mesh are the same objects in both halves.
import * as WEBGPU from 'three/webgpu';
import { publishThree } from './namespace.js';

const { PMREMGenerator: WebGPUPMREMGenerator, WebGPURenderer: BaseWebGPURenderer, ...webgpu } = WEBGPU;

// render()/clear() throw until the async backend init() resolves. The game
// creates its renderer synchronously and starts drawing straight away, so
// frames before the backend is ready are skipped instead (only the loading
// screen is up then). renderer.init() is started by js/renderer-backend.js.
class WebGPURenderer extends BaseWebGPURenderer {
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
