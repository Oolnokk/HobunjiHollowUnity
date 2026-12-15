// Shared by both bundles (entry.js, entry-webgpu.js): builds the mutable
// window.THREE the game reads, with the two addons it used from three's old
// examples/js folder, OrbitControls (for the avatar preview scenes, so the page
// never loads a second three.js), BufferGeometryUtils (for the hidden foliage
// generator page, for the same reason) and the r128 compatibility layer. See README.md.
import * as THREE_MODULE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { TransformControls as BaseTransformControls } from 'three/addons/controls/TransformControls.js';
import { installR128Compat } from './r128-compat.js';

// r128's examples/js TransformControls was itself the Object3D you added to
// the scene, named so editor raycasts could skip it. The module version keeps
// its gizmo under getHelper(); keep the old name on that helper.
class TransformControls extends BaseTransformControls {
  constructor(camera, domElement) {
    super(camera, domElement);
    this.getHelper().name = 'TransformControls';
  }
}

// `extra` is merged over the core module (the WebGPU bundle adds
// WebGPURenderer, node materials and TSL). Game modules replace
// THREE.WebGLRenderer, THREE.Mesh and THREE.CanvasTexture at runtime, which a
// frozen ES-module namespace would refuse, so THREE is a plain object.
export function publishThree(extra = {}, renderer = 'webgl') {
  const THREE = Object.assign({}, THREE_MODULE, extra);
  THREE.GLTFLoader = GLTFLoader;
  THREE.TransformControls = TransformControls;
  THREE.OrbitControls = OrbitControls;
  THREE.BufferGeometryUtils = BufferGeometryUtils; // For the hidden foliage-generator page (js/foliage-furniture-renderer.js).
  installR128Compat(THREE);
  THREE.__hobunjiRendererBundle = renderer;
  window.THREE = THREE;
  return THREE;
}
