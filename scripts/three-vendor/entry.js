// Entry for docs/vendor/three/three.global.min.js — see scripts/three-vendor/README.md.
//
// The game is ~1000 classic <script> files that read a global `THREE`, and
// three.js stopped shipping a global (UMD) build in r160. This entry bundles
// the ES-module build into one classic script that publishes `window.THREE`
// as a plain, mutable object (game modules replace THREE.WebGLRenderer,
// THREE.Mesh and THREE.CanvasTexture at runtime, which a frozen ES-module
// namespace would refuse), plus the two addons the game used to load from
// three's removed examples/js folder.
//
// It also carries the r128 compatibility layer (./r128-compat.js) so the
// upgrade does not change how anything looks. That layer is transitional:
// docs/architecture/webgpu-migration.md tracks removing it.
import * as THREE_MODULE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TransformControls as BaseTransformControls } from 'three/addons/controls/TransformControls.js';
import { installR128Compat } from './r128-compat.js';

const THREE = Object.assign({}, THREE_MODULE);

// r128's examples/js TransformControls was itself the Object3D you added to
// the scene, named so editor raycasts could skip it. The module version keeps
// its gizmo under getHelper(); keep the old name on that helper.
class TransformControls extends BaseTransformControls {
  constructor(camera, domElement) {
    super(camera, domElement);
    this.getHelper().name = 'TransformControls';
  }
}

THREE.GLTFLoader = GLTFLoader;
THREE.TransformControls = TransformControls;

installR128Compat(THREE);

window.THREE = THREE;
