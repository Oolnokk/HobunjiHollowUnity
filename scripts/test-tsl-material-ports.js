// WebGPU stage 2 (docs/architecture/webgpu-migration.md): the TSL ports of GLSL
// materials must build from the WebGPU bundle and keep the GLSL version's
// `uniforms` API, since game code writes `material.uniforms.X.value` either way.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
function load(context, rel) {
  const file = path.join(root, rel);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
}
function makeContext(nodeMaterials) {
  const context = { console, navigator: {}, self: {} };
  context.window = context;
  vm.createContext(context);
  load(context, 'docs/vendor/three/three.webgpu.global.min.js');
  context.HobunjiRenderer = { nodeMaterials };
  load(context, 'docs/js/outline-composite-material.js');
  load(context, 'docs/js/sky-dome-node-materials.js');
  return context;
}

// ── WebGL choice: the GLSL materials, untouched ──
{
  const { THREE, OutlineCompositeMaterial, SkyDomeNodeMaterials } = makeContext(false);
  assert.equal(OutlineCompositeMaterial.create(THREE).isShaderMaterial, true, 'WebGL keeps the GLSL composite');
  assert.equal(OutlineCompositeMaterial.createCopy(THREE).isShaderMaterial, true, 'WebGL keeps the GLSL copy');
  assert.equal(SkyDomeNodeMaterials.enabled(THREE), false);
}

// ── WebGPURenderer choice: node materials with the same uniforms ──
const { THREE, OutlineCompositeMaterial, SkyDomeNodeMaterials } = makeContext(true);
assert.ok(THREE.TSL && THREE.WebGPURenderer, 'WebGPU bundle carries TSL');

const glsl = OutlineCompositeMaterial.createGlsl(THREE);
const node = OutlineCompositeMaterial.create(THREE);
assert.equal(node.isNodeMaterial, true, 'composite is a node material under WebGPURenderer');
assert.ok(node.fragmentNode && node.vertexNode, 'composite has its TSL graph');
assert.deepEqual(Object.keys(node.uniforms).sort(), Object.keys(glsl.uniforms).sort(), 'composite uniforms match the GLSL names');
assert.equal(node.depthTest, false);
assert.equal(node.depthWrite, false);
// Writes the render pipeline makes every frame.
node.uniforms.uCameraNear.value = 0.5;
assert.equal(node.uniforms.uCameraNear.value, 0.5);
node.uniforms.uTexel.value.set(1 / 640, 1 / 360);
node.uniforms.uDepthFogColor.value.setRGB(0.2, 0.3, 0.4);
node.uniforms.uOutlineClipToWorld.value.identity();
const rt = new THREE.RenderTarget(4, 4, { depthTexture: new THREE.DepthTexture(4, 4) });
assert.equal(node.uniforms.tColor.value, null, 'an unset texture reads back as null, like the GLSL uniform');
node.uniforms.tColor.value = rt.texture;
node.uniforms.tSceneDepth.value = rt.depthTexture;
assert.equal(node.uniforms.tColor.value, rt.texture);
assert.equal(node.uniforms.tSceneDepth.value, rt.depthTexture);
node.uniforms.tColor.value = null; // Pipeline restores may write null; the last real texture stays bound.
assert.equal(node.uniforms.tColor.value, rt.texture);

const copy = OutlineCompositeMaterial.createCopy(THREE);
assert.equal(copy.isNodeMaterial, true);
assert.equal(copy.depthTest, false);
copy.uniforms.tSource.value = rt.texture;
assert.equal(copy.uniforms.tSource.value, rt.texture);

// Sky dome: names sky-dome.js writes each frame (updateSkyColors, syncScreenSkyUniforms, updateClouds).
const screen = ['uSkyResolution', 'uSkyProjectionScale', 'uSkyCenterU'];
const sky = SkyDomeNodeMaterials.sky(THREE);
assert.equal(sky.isNodeMaterial, true);
assert.equal(sky.side, THREE.BackSide);
assert.equal(sky.depthTest, false);
for (const name of [...screen, 'uTop', 'uMid', 'uBottom', 'uNight', 'uStars']) assert.ok(sky.uniforms[name], `sky uniform ${name}`);
sky.uniforms.uTop.value.setRGB(1, 0, 0);
sky.uniforms.uSkyResolution.value.set(640, 360);
sky.uniforms.uNight.value = 0.5;

const atlas = new THREE.Texture();
const cloud = SkyDomeNodeMaterials.cloud(THREE, atlas);
assert.equal(cloud.transparent, true);
assert.equal(cloud.depthWrite, false);
for (const name of [...screen, 'uMap', 'uOffset', 'uBrightness', 'uOpacity', 'uSunUV', 'uSunLight', 'uMoonUV', 'uMoonLight']) assert.ok(cloud.uniforms[name], `cloud uniform ${name}`);
assert.equal(cloud.uniforms.uMap.value, atlas, 'rebuildClouds disposes uMap.value');

const eroded = SkyDomeNodeMaterials.erodedDepthMask(THREE, new THREE.DataTexture(new Uint8Array(4), 2, 2, THREE.RedFormat), 0.12);
const nineTap = SkyDomeNodeMaterials.depthMask(THREE, atlas, new THREE.Vector2(1 / 2048, 1 / 1024), 1.5, 0.12);
for (const mask of [eroded, nineTap]) {
  assert.equal(mask.colorWrite, false, 'cloud depth masks write depth only');
  assert.equal(mask.depthWrite, true);
  assert.equal(mask.uniforms.uCutoff.value, 0.12);
  assert.ok(mask.uniforms.uOffset.value.isVector2);
}
assert.ok(eroded.uniforms.uMask.value, 'setErodedCloudMasks disposes uMask.value');

SkyDomeNodeMaterials.setLayerDepth(THREE, cloud, 1 - 4 / 65535);
assert.ok(cloud.vertexNode, 'sky layer depth becomes a vertexNode');

console.log('tsl material ports: ok');
