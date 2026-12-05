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
  load(context, 'docs/js/grass-billboard-node-materials.js');
  load(context, 'docs/js/merged-water-renderer.js');
  return context;
}

// ── WebGL choice: the GLSL materials, untouched ──
{
  const { THREE, OutlineCompositeMaterial, SkyDomeNodeMaterials, GrassBillboardNodeMaterials, MergedWaterRenderer } = makeContext(false);
  assert.equal(GrassBillboardNodeMaterials.enabled(THREE), false);
  assert.equal(MergedWaterRenderer.createMaterial(THREE).isShaderMaterial, true, 'WebGL keeps the GLSL water');
  assert.equal(OutlineCompositeMaterial.create(THREE).isShaderMaterial, true, 'WebGL keeps the GLSL composite');
  assert.equal(OutlineCompositeMaterial.createCopy(THREE).isShaderMaterial, true, 'WebGL keeps the GLSL copy');
  assert.equal(SkyDomeNodeMaterials.enabled(THREE), false);
}

// ── WebGPURenderer choice: node materials with the same uniforms ──
const { THREE, OutlineCompositeMaterial, SkyDomeNodeMaterials, GrassBillboardNodeMaterials, MergedWaterRenderer } = makeContext(true);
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

// Grass and weed billboards share one uniforms object (vegetation-crop-rendering.js).
const tint = new THREE.Color(0.2, 0.5, 0.1);
const lodVector = new THREE.Vector3(12, 34, 0.35);
const grassUniforms = GrassBillboardNodeMaterials.uniforms(THREE, { texture: atlas, tint, lodVector });
const grass = GrassBillboardNodeMaterials.billboard(THREE, grassUniforms, { name: 'hobunjiSeasonalGrassBillboard' });
const weed = GrassBillboardNodeMaterials.billboard(THREE, grassUniforms, { name: 'hobunjiFarmWeedBillboard' });
assert.equal(grass.name, 'hobunjiSeasonalGrassBillboard', 'seasonal-vegetation-tint.js finds grass by name');
assert.equal(grass.uniforms, weed.uniforms, 'grass and weeds share live uniforms');
assert.ok(grass.positionNode && grass.fragmentNode, 'sway runs in positionNode');
assert.equal(grass.fog, true, 'grass takes scene fog');
for (const name of ['uGrassTex', 'uTint', 'uTime', 'uStrength', 'uDensity', 'uGrassLod', 'fogColor', 'fogDensity', 'fogNear', 'fogFar']) assert.ok(grass.uniforms[name], `grass uniform ${name}`);
assert.equal(grass.uniforms.uGrassLod.value, lodVector, 'setGrassDistanceLod() retunes the same vector');
assert.equal(grass.uniforms.uTint.value, tint, 'seasonal tint copies into the shared color');
grass.uniforms.uDensity.value = 0.4;
grass.uniforms.uTime.value = 12;
const glowMat = GrassBillboardNodeMaterials.glow(THREE, grass.uniforms, { color: new THREE.Color(1, 0, 0), alpha: 0.42 });
assert.equal(glowMat.uniforms.uTime, grass.uniforms.uTime, 'the weed highlight sways in lockstep');
assert.equal(glowMat.uniforms.uDensity, grass.uniforms.uDensity);
assert.equal(glowMat.blending, THREE.AdditiveBlending);
glowMat.uniforms.uColor.value.set('#ff2a1f');
glowMat.uniforms.uAlpha.value = 0.5;

// Merged water: held-object-render-order.js drives the replay-clip and depth-only slots.
const water = MergedWaterRenderer.createMaterial(THREE);
assert.equal(water.isNodeMaterial, true, 'water is a node material under WebGPURenderer');
assert.equal(water.name, 'merged_textured_water_material');
assert.equal(water.transparent, true);
assert.equal(water.depthWrite, false);
for (const name of ['uTime', 'uWaterTexture', 'uDeepColor', 'uShallowColor', 'uOpacity', 'uHobunjiSurfaceOcclusionDepthOnly',
  'uHobunjiSurfaceOcclusionDepthAlphaThreshold', 'uHobunjiWaterReplayClipScopeCount', 'uHobunjiWaterReplayClipRadius',
  'uHobunjiWaterReplayClipScopes']) assert.ok(water.uniforms[name], `water uniform ${name}`);
assert.equal(Object.prototype.toString.call(water.uniforms.uHobunjiWaterReplayClipScopes.value), '[object Float32Array]', 'clip scopes stay a packed Float32Array');
assert.equal(water.uniforms.uHobunjiWaterReplayClipScopes.value.length, 24);
water.uniforms.uHobunjiWaterReplayClipScopes.value[0] = 5;
water.uniforms.uHobunjiSurfaceOcclusionDepthOnly.value = 1;
water.uniforms.uTime.value = 3;
const waterTexture = new THREE.Texture();
water.uniforms.uWaterTexture.value = waterTexture; // The texture loader swaps the fallback pixel for the PNG.
assert.equal(water.uniforms.uWaterTexture.value, waterTexture);

console.log('tsl material ports: ok');
