// Runs the vendored three.js bundle (docs/vendor/three/three.global.min.js) and
// checks the r128 compatibility layer it carries. See
// docs/architecture/webgpu-migration.md; rebuild with scripts/three-vendor.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const bundlePath = path.join(root, 'docs/vendor/three/three.global.min.js');
const context = { console, navigator: {}, self: {} };
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(bundlePath, 'utf8'), context, { filename: bundlePath });
const THREE = context.THREE;

assert.ok(THREE, 'bundle publishes window.THREE');
assert.ok(Number(THREE.REVISION) >= 160, 'bundle is a current three.js');
assert.equal(typeof THREE.GLTFLoader, 'function', 'GLTFLoader is bundled');
assert.equal(typeof THREE.TransformControls, 'function', 'TransformControls is bundled');
assert.equal(typeof THREE.OrbitControls, 'function', 'OrbitControls is bundled (preview scenes reuse this three.js copy)');
const compat = THREE.__hobunjiR128Compat;
assert.ok(compat && compat.version >= 1, 'compat layer installed');

// Mutable namespace: game modules replace these at runtime.
const OriginalMesh = THREE.Mesh;
THREE.Mesh = function Replaced() {};
assert.notEqual(THREE.Mesh, OriginalMesh, 'THREE is a mutable object');
THREE.Mesh = OriginalMesh;

// 1-3: colors as authored, linear output, encoding mapped onto colorSpace.
assert.equal(THREE.ColorManagement.enabled, false);
assert.equal(new THREE.Color(0x808080).r, 128 / 255, 'hex colors are not linearized');
const texture = new THREE.Texture();
assert.equal(texture.encoding, THREE.LinearEncoding);
texture.encoding = THREE.sRGBEncoding;
assert.equal(texture.colorSpace, compat.realSrgbColorSpace, 'sRGBEncoding requests sRGB decoding');
assert.equal(texture.encoding, THREE.sRGBEncoding);
texture.encoding = THREE.LinearEncoding;
assert.equal(texture.colorSpace, THREE.NoColorSpace);
assert.ok('outputEncoding' in THREE.WebGLRenderer.prototype, 'renderer.outputEncoding is mapped');
// 3b: scene.autoUpdate is the r128 name of matrixWorldAutoUpdate; matrix-reuse passes rely on it.
const autoScene = new THREE.Scene();
assert.equal(autoScene.autoUpdate, true, 'scene.autoUpdate reads matrixWorldAutoUpdate');
autoScene.autoUpdate = false;
assert.equal(autoScene.matrixWorldAutoUpdate, false, 'turning scene.autoUpdate off stops the per-render matrix walk');

// 4: legacy lights.
assert.equal(new THREE.PointLight(0xffffff, 1).decay, 1, 'r128 point light decay default');
assert.equal(new THREE.SpotLight(0xffffff, 1).decay, 1, 'r128 spot light decay default');
const lights = THREE.ShaderChunk.lights_pars_begin;
assert.match(lights, /directionalLight\.color \* PI/);
assert.match(lights, /pointLight\.color \* PI/);
assert.match(lights, /ambientLightColor \* PI/);
assert.match(lights, /pow\( saturate\( - lightDistance \/ cutoffDistance \+ 1\.0 \), decayExponent \)/, 'r128 range falloff');

// 5: shader-patch vocabulary.
assert.match(THREE.ShaderChunk.uv_pars_fragment, /#define vUv vMapUv/);
assert.match(THREE.ShaderChunk.uv_pars_vertex, /#define uvTransform mapTransform/);
assert.match(THREE.ShaderChunk.common, /#define mapTexelToLinear/);

// 6: a resized image reallocates its texture.
const canvasLike = { width: 4, height: 4 };
const resizable = new THREE.Texture(canvasLike);
let disposed = 0;
resizable.addEventListener('dispose', () => disposed++);
resizable.needsUpdate = true;
resizable.needsUpdate = true;
assert.equal(disposed, 0, 'same size keeps the GPU texture');
canvasLike.width = 8;
resizable.needsUpdate = true;
assert.equal(disposed, 1, 'new size disposes the GPU texture');

// 7: NaN-hidden instances are never hit.
const bricks = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 2);
bricks.setMatrixAt(0, new THREE.Matrix4().makeScale(NaN, NaN, NaN));
bricks.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, 0));
bricks.updateMatrixWorld(true);
const ray = new THREE.Raycaster(new THREE.Vector3(-3, 0.1, 0.05), new THREE.Vector3(1, 0, 0));
const hits = ray.intersectObject(bricks, false);
assert.ok(hits.length > 0, 'the visible instance is still hit');
assert.ok(hits.every(hit => Number.isFinite(hit.distance) && hit.instanceId === 1), 'no NaN hits from hidden instances');

// 11: instanced/skinned meshes are bounded by their base geometry, as in r128.
bricks.boundingSphere = null;
bricks.computeBoundingSphere();
assert.ok(Number.isFinite(bricks.boundingSphere.radius), 'a NaN-hidden instance cannot poison the bounds');
assert.equal(bricks.boundingSphere.radius, bricks.geometry.boundingSphere.radius);
const far = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 1);
far.setMatrixAt(0, new THREE.Matrix4().makeTranslation(40, 0, 0));
far.updateMatrixWorld(true);
far.computeBoundingSphere(); // Geometry-only sphere at the origin: must not reject the far instance.
const farHits = new THREE.Raycaster(new THREE.Vector3(30, 0.1, 0.05), new THREE.Vector3(1, 0, 0)).intersectObject(far, false);
assert.equal(farHits.length > 0 && farHits[0].instanceId, 0, 'every instance is raycast, with no whole-mesh rejection');

// 9: THREE.SRGBColorSpace is hidden from game code (it did not exist in r128).
assert.equal(THREE.SRGBColorSpace, THREE.NoColorSpace);
assert.ok(!THREE.SRGBColorSpace, 'guards like `if (THREE.SRGBColorSpace)` skip, as under r128');

// 10: swapping a clone's image leaves the original alone.
const original = new THREE.Texture({ width: 2, height: 2 });
const clone = original.clone();
assert.equal(clone.source, original.source, 'clones still share an untouched source');
clone.image = { width: 4, height: 4 };
assert.equal(original.image.width, 2, 'original keeps its image');
assert.equal(clone.image.width, 4);
let swapDisposed = 0;
const uploaded = new THREE.Texture({ width: 2, height: 2 });
uploaded.addEventListener('dispose', () => swapDisposed++);
uploaded.image = { width: 2, height: 2 };
assert.equal(swapDisposed, 0, 'a never-uploaded texture swaps its image without a GPU release');
uploaded.needsUpdate = true;
const before = uploaded.source;
uploaded.image = { width: 2, height: 2 };
assert.equal(swapDisposed, 1, 'an uploaded texture releases its GPU texture (with the old Source) before taking a new image');
assert.notEqual(uploaded.source, before);
uploaded.image = uploaded.image;
assert.equal(swapDisposed, 1, 'assigning the same image changes nothing');

// Objects from another three.js copy (no Object3D.intersectsFrustum) are culled by their bounds instead of throwing.
const bundleSource = fs.readFileSync(bundlePath, 'utf8');
assert.match(bundleSource, /typeof \w+\.intersectsFrustum\s*==\s*["']function["']/, 'renderer culling tolerates foreign objects');
const foreign = { geometry: new THREE.BoxGeometry(1, 1, 1), matrixWorld: new THREE.Matrix4() };
const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().makeOrthographic(-2, 2, 2, -2, -2, 2));
assert.equal(frustum.intersectsObject(foreign), true, 'the fallback works on a geometry-only object');

// PNGPlaneAvatar.loadThreeModules() hands preview scenes this same copy on the game page.
const avatarSource = fs.readFileSync(path.join(root, 'docs/js/png-plane-avatar.js'), 'utf8');
assert.match(avatarSource, /shared\?\.__hobunjiR128Compat && typeof shared\.OrbitControls === 'function'\) return \{ THREE: shared/);

// Frozen portraits must restore the real renderer's skinning discriminator before live neck turns.
// Exercise the production draw hooks against the vendored Three mesh, not a shadow implementation.
function avatarSection(start, end) {
  const a = avatarSource.indexOf(start), b = avatarSource.indexOf(end, a);
  assert.ok(a >= 0 && b > a, 'frozen portrait regression source section exists');
  return avatarSource.slice(a, b);
}
const frozenSource = [
  avatarSection('  function savePortraitPose(', '  function bakePortrait('),
  avatarSection('  function isPortraitHeadForward(', '  function frozenPoseFor('),
  avatarSection('  function frozenMaterialsMatch(', '  function prepareFrozenPortraits('),
  avatarSection('  function beginFrozenDraw(', '  window.RenderHooks?.register({'),
].join('\n');
for (const inheritedFlag of [false, true]) {
  const source = new THREE.PlaneGeometry(1, 1); // Original live mesh restored by the draw hook.
  const material = new THREE.MeshBasicMaterial();
  material.skinning = true;
  const mesh = new THREE.SkinnedMesh(source, material);
  assert.equal(Object.hasOwn(mesh, 'isSkinnedMesh'), true, 'r187 constructor owns the skinning flag');
  if (inheritedFlag) { // Model r128's prototype flag while retaining the real mesh and bones.
    Object.setPrototypeOf(mesh, Object.create(Object.getPrototypeOf(mesh), {
      isSkinnedMesh: { value: true, writable: true, configurable: true },
    }));
    delete mesh.isSkinnedMesh;
  }
  mesh.skeleton = new THREE.Skeleton(Array.from({ length: 10 }, () => new THREE.Bone()));
  const neck = mesh.skeleton.bones[8]; // Current humanoid neck index.
  const baked = new THREE.PlaneGeometry(1, 1); // Stand-in for the already-baked rigid geometry.
  const attributes = ['position', 'uv', 'normal', 'skinIndex', 'skinWeight'].map(name => source.attributes[name]);
  const cache = {
    source, skeleton: mesh.skeleton, start: source.drawRange.start, count: source.drawRange.count,
    attributes, versions: attributes.map(attribute => attribute?.version),
    index: source.index, indexVersion: source.index?.version, current: new Float64Array(100),
  };
  const pose = { geometry: baked, values: new Float64Array(100) };
  const entry = { mesh, cache, animal: false, pose, source, originalMaterial: material, materials: [material] };
  const frozenContext = {
    frozenCandidates: [entry], frozenDraws: [], frozenMaterials: new Map(), sharedPortraitMaterials: new WeakSet(),
    NECK_BONE: 8, POSE_EPSILON: 1e-6,
  };
  vm.runInNewContext(frozenSource, frozenContext);
  frozenContext.savePortraitPose(mesh, pose.values);
  const draw = { scene: new THREE.Scene(), camera: new THREE.Camera() };
  for (let i = 0; i < 2; i++) {
    frozenContext.beginFrozenDraw(draw);
    assert.equal(mesh.geometry, baked, 'neutral NPC uses the frozen optimization');
    assert.equal(mesh.isSkinnedMesh, false, 'baked draw is unskinned');
    frozenContext.endFrozenDraw();
    assert.equal(mesh.geometry, source, 'draw cleanup returns original geometry');
    assert.equal(mesh.isSkinnedMesh, true, 'live mesh retains the renderer skinning discriminator');
    assert.equal(Object.hasOwn(mesh, 'isSkinnedMesh'), !inheritedFlag, 'original flag ownership is restored');
    assert.equal(material.skinning, true, 'legacy material flag is restored');
  }
  neck.rotation.y = 0.5; // A real neck turn after two frozen frames.
  frozenContext.beginFrozenDraw(draw);
  assert.equal(frozenContext.frozenDraws.length, 0, 'turned head is not eligible for the rigid cache');
  assert.equal(mesh.geometry, source, 'turned head keeps the original skinned geometry');
  assert.equal(mesh.isSkinnedMesh, true, 'current renderer selects the live skinning path');
  frozenContext.endFrozenDraw();
  source.dispose(); baked.dispose(); material.dispose(); mesh.skeleton.dispose();
}

// 13. A transparent double-sided material draws once, as in r128 (not back then front).
const twoSided = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide });
assert.equal(twoSided.forceSinglePass, true, 'transparent DoubleSide is single-pass by default');
twoSided.forceSinglePass = false;
assert.equal(twoSided.forceSinglePass, true, 'assignments keep the r128 single pass');
assert.equal(twoSided.clone().forceSinglePass, true);
twoSided.userData.hobunjiTwoPassTransparent = true;
assert.equal(twoSided.forceSinglePass, false, 'explicit opt-in to the two-pass order');
assert.equal(compat.singlePassTransparent, true);

console.log('three vendor compat: ok (r' + THREE.REVISION + ')');
