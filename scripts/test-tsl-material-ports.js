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
  load(context, 'docs/js/node-material-ports.js');
  load(context, 'docs/js/outline-node-materials.js');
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
  const { HobunjiNodePorts, OutlineNodeMaterials } = makeContext(false);
  const plain = new THREE.MeshBasicMaterial();
  HobunjiNodePorts.mapAlphaOnly(plain);
  assert.equal(plain.hobunjiNodePort, undefined, 'WebGL: ports leave built-in materials alone');
  assert.equal(OutlineNodeMaterials.enabled(THREE), false);
}

// ── WebGPURenderer choice: node materials with the same uniforms ──
const context = makeContext(true);
const { THREE, OutlineCompositeMaterial, SkyDomeNodeMaterials, GrassBillboardNodeMaterials, MergedWaterRenderer } = context;
assert.ok(THREE.TSL && THREE.WebGPURenderer, 'WebGPU bundle carries TSL');

const glsl = OutlineCompositeMaterial.createGlsl(THREE);
const node = OutlineCompositeMaterial.create(THREE);
assert.equal(node.isNodeMaterial, true, 'composite is a node material under WebGPURenderer');
assert.ok(node.fragmentNode && node.vertexNode, 'composite has its TSL graph');
const PAINT = ['uHobunjiPaintMode', 'tHobunjiPaint', 'uHobunjiPaintTexel']; // painterly-postprocess.js patches these into the GLSL; the TSL composite has them built in.
assert.deepEqual(Object.keys(node.uniforms).sort(), [...Object.keys(glsl.uniforms), ...PAINT].sort(), 'composite uniforms match the GLSL names');
assert.equal(node.userData.hobunjiPainterlyNode, true, 'painterly-postprocess.js recognises the TSL composite');
node.uniforms.uHobunjiPaintMode.value = 2;
node.uniforms.uHobunjiPaintTexel.value.set(1 / 640, 1 / 360);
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
  'uHobunjiWaterReplayClipScopes', 'uHobunjiMaterialCoverage']) assert.ok(water.uniforms[name], `water uniform ${name}`);
assert.equal(Object.prototype.toString.call(water.uniforms.uHobunjiWaterReplayClipScopes.value), '[object Float32Array]', 'clip scopes stay a packed Float32Array');
assert.equal(water.uniforms.uHobunjiWaterReplayClipScopes.value.length, 24);
water.uniforms.uHobunjiWaterReplayClipScopes.value[0] = 5;
water.uniforms.uHobunjiSurfaceOcclusionDepthOnly.value = 1;
water.uniforms.uTime.value = 3;
const waterTexture = new THREE.Texture();
water.uniforms.uWaterTexture.value = waterTexture; // The texture loader swaps the fallback pixel for the PNG.
assert.equal(water.uniforms.uWaterTexture.value, waterTexture);

// Compile the actual shipped water and slush material paths into WGSL, not
// just mock uniforms. No GPUDevice is available in this Node test; bind-group
// caching and feature detection are the same narrow stand-ins as the emitter
// shader check below. This tests generated code, NOT native pixels.
{
  const canvas={width:64,height:64,style:{},addEventListener(){},removeEventListener(){},getContext(){return null;}};
  const renderer=new THREE.WebGPURenderer({canvas});
  renderer._bindings={getSharedBindGroup:group=>group};
  renderer.hasFeature=()=>false;
  const scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera(50,1,.1,100);
  const wetMaterial=MergedWaterRenderer.createMaterial(THREE);
  const mesh=MergedWaterRenderer.createMesh(THREE,wetMaterial,[{col:0,row:0,surfaceY:.2,depth:.8}]);
  scene.add(mesh);
  function compile(mesh) {
    const builder=new THREE.WGSLNodeBuilder(mesh,renderer);
    builder.camera=camera; builder.scene=scene; builder.build();
    assert.match(builder.vertexShader,/@vertex/);
    assert.match(builder.fragmentShader,/@fragment/);
    return builder.fragmentShader;
  }
  const slushSource=fs.readFileSync(path.join(root,'docs/js/environment-surface-micro-plateau.js'),'utf8');
  const first=slushSource.indexOf('  function compileSlushCoverage(');
  const last=slushSource.indexOf('  function ensureSlushTexture()',first);
  assert(first>=0&&last>first);
  const texture=new THREE.DataTexture(new Uint8Array([128,128,128,255]),1,1,THREE.RGBAFormat);
  texture.minFilter=texture.magFilter=THREE.LinearFilter;
  const slush=new THREE.MeshBasicMaterial({transparent:true,depthWrite:false,side:THREE.DoubleSide,opacity:.5});
  const slushApi=new Function('window','materials','slushTexture','slushAlphaMask','SLUSH_MASK_TILES',
    'let materialCoverageEnabled=false;\n'+slushSource.slice(first,last)+'\nreturn {setMaterialCoverageEnabled,applySlushTexture};')(
      context,{slush},texture,texture,48);
  slushApi.applySlushTexture(slush);
  const geometry=new THREE.PlaneGeometry(1,1);
  try {
    for(const enabled of [false,true,false]){
      MergedWaterRenderer.setMaterialCoverageEnabled(enabled);
      slushApi.setMaterialCoverageEnabled(enabled);
      assert.equal(wetMaterial.depthWrite,enabled);
      assert.equal(wetMaterial.transparent,!enabled);
      assert.equal(wetMaterial.uniforms.uHobunjiMaterialCoverage.value,enabled?1:0);
      const waterShader=compile(mesh);
      assert.match(waterShader,/floor\( fragCoord\.xy \)/,'screen-pixel threshold is generated');
      assert.match(waterShader,/52\.9829189/);
      assert.match(waterShader,/discard;/);
      const nativeSlush=renderer.library.fromMaterial(slush);
      assert.equal(nativeSlush.alphaHash,enabled,'native conversion preserves coverage state');
      assert.equal(nativeSlush.depthWrite,enabled);
      assert.equal(nativeSlush.transparent,!enabled);
      const part=new THREE.Mesh(geometry,nativeSlush);
      scene.add(part);
      const shader=compile(part);
      assert.match(shader,/48\.0/,'existing world-grid mask remains in the shader');
      assert.equal(/discard;/.test(shader),enabled,'only material mode adds slush coverage rejection');
      scene.remove(part);
      nativeSlush.dispose();
    }
  } finally {
    MergedWaterRenderer.setMaterialCoverageEnabled(false);
    slushApi.setMaterialCoverageEnabled(false);
    mesh.geometry.dispose();wetMaterial.dispose();slush.dispose();geometry.dispose();texture.dispose();
  }
  console.log('Water and slush coverage: real r187 WGSL generation and live mode round trip passed.');
}

// Reagent plants and wind slabs (game.js, vegetation-crop-rendering.js).
const reagent = GrassBillboardNodeMaterials.reagentPlant(THREE, { texture: atlas, color: 0xaa33cc });
assert.ok(reagent.isNodeMaterial && reagent.positionNode && reagent.fragmentNode);
for (const name of ['uGrassTex', 'uTime', 'uStrength', 'uColor']) assert.ok(reagent.uniforms[name], `reagent uniform ${name}`);
assert.equal(reagent.uniforms.uGrassTex.value, atlas, 'perception-mask-renderer reads uGrassTex.value');
const slab = GrassBillboardNodeMaterials.windSlab(THREE, { color: 0x247c3c, phase: 1.5, height: 0.18 });
for (const name of ['uTime', 'uPhase', 'uStrength', 'uColor']) assert.ok(slab.uniforms[name], `slab uniform ${name}`);

// Onbeforecompile ports (js/node-material-ports.js).
const ports = context.HobunjiNodePorts;
assert.equal(ports.enabled(), true);
const glyph = new THREE.MeshBasicMaterial({ map: atlas });
const baseKey = glyph.customProgramCacheKey();
ports.mapAlphaOnly(glyph, 'decal-ink', 0);
assert.equal(glyph.hobunjiNodePort, true, 'ported materials are marked for the bundle');
assert.ok(Object.prototype.hasOwnProperty.call(glyph, 'setupDiffuseColor'));
assert.notEqual(glyph.customProgramCacheKey(), baseKey, 'a port joins the shader cache key');
const backdrop = new THREE.MeshBasicMaterial();
ports.clipPosition(backdrop, 'k', (builder, clip) => clip);
ports.fogDistance(backdrop, 'f', (builder, d) => d);
assert.ok(backdrop.setupVertex && backdrop.setupFog);
const ghost = new THREE.MeshBasicMaterial();
ports.copy(glyph, ghost);
assert.equal(ghost.setupDiffuseColor, glyph.setupDiffuseColor, 'copied variants carry the port');
const data = new WeakMap([[glyph, 7]]);
assert.equal(ports.lookup(data, ghost), 7, 'lookup resolves a copy to its source');
assert.equal(ports.ndcDepth({ renderer: { coordinateSystem: THREE.WebGPUCoordinateSystem } }, -1), 0);
assert.equal(ports.ndcDepth({ renderer: { coordinateSystem: THREE.WebGLCoordinateSystem } }, -1), -1);
const quad = ports.screenQuadMaterial('tLighting', atlas, { transparent: true });
assert.equal(quad.uniforms.tLighting.value, atlas);

// Outline overrides: names the outline hooks duck-type on.
const outline = context.OutlineNodeMaterials;
const shellMat = outline.shell(THREE);
assert.equal(shellMat.side, THREE.BackSide);
assert.equal(shellMat.depthFunc, THREE.LessDepth);
assert.equal(shellMat.fog, true, 'the shell takes scene fog');
assert.ok(shellMat.uniforms.uThickness && shellMat.vertexNode);
shellMat.uniforms.uThickness.value = 0.004;
const targetMat = outline.target(THREE, 0x14f22e);
assert.ok(targetMat.uniforms.uColor && targetMat.uniforms.uThickness && targetMat.uniforms.uTargetUsesAlphaMap);
assert.equal(targetMat.userData.hobunjiTargetAlphaAware, true);
targetMat.uniforms.uColor.value.set('#f21f14');
const idMat = outline.materialId(THREE);
idMat.uniforms.uIdColor.value.copy(new THREE.Color(0.25, 0.5, 0.75));
assert.equal(idMat.uniforms.uIdColor.value.g, 0.5, 'stampSeamIdColor copies into the shared colour');
const fill = outline.targetFill(THREE);
assert.equal(fill.blending, THREE.AdditiveBlending);
assert.equal(fill.userData.hobunjiTargetAlphaFill, true);
const src = new THREE.MeshBasicMaterial({ map: atlas, alphaTest: 0.5 });
assert.equal(outline.sourceMaterial({ renderer: { _currentSourceMaterial: src }, material: targetMat }), src);

console.log('tsl material ports: ok');

/* Actual shipped r187 emitter rather than a stand-in for Sprite/TSL. */
{
  load(context, 'docs/js/authored-furniture-runtime.js');
  const authored=context.AuthoredFurniture;
  const campfire=JSON.parse(fs.readFileSync(path.join(root,'docs/config/furniture-authored/campfire.json'),'utf8'));
  const source=campfire.particleEmitters.find(record=>record.type==='fire'); // Canonical shared fire asset.
  assert(source);
  const fixture={...source,attachedPartId:null,position:{x:0,y:0,z:0},emissionOrigins:[{x:-.5,y:0,z:0},{x:.5,y:0,z:0}],rate:4,lifetime:2,radius:0,spread:.001,colorA:'#ff0000',colorB:'#0000ff'};
  const group=new THREE.Group(), scene=new THREE.Scene(); scene.add(group);
  const visual=authored.createEmitterVisual(group,fixture,8);
  const sprite=visual.points, material=sprite.material, geometry=sprite.geometry;
  assert(sprite.isSprite&&material.isPointsNodeMaterial);
  assert.equal(group.children.length,1);
  assert.equal(sprite.count,0);
  const pos=geometry.getAttribute('emitterPosition'), color=geometry.getAttribute('emitterColor');
  assert(pos.isInstancedBufferAttribute&&color.isInstancedBufferAttribute);
  assert.equal(material.positionNode.value,pos);
  assert.equal(material.colorNode.value,color);
  assert.equal(material.positionNode.instanced,true);
  assert.equal(material.colorNode.instanced,true);
  visual.update(.5,true,{size:.2});
  assert.equal(sprite.count,2); assert.equal(material.size,.2);
  assert(pos.version>0&&color.version>0,'real buffer versions advance for GPU upload');
  assert(Math.abs(pos.getX(0)+.5)<.01&&Math.abs(pos.getX(1)-.5)<.01);
  assert(Math.abs(color.getX(0)-.75)<.001&&Math.abs(color.getZ(0)-.25)<.001,'authored color gradient');
  // Build actual WGSL. Only bind-group caching is replaced because Node has no GPUDevice.
  const canvas={width:64,height:64,style:{},addEventListener(){},removeEventListener(){},getContext(){return null;}};
  const renderer=new THREE.WebGPURenderer({canvas});
  renderer._bindings={getSharedBindGroup:group=>group};
  for(const camera of [new THREE.PerspectiveCamera(50,1,.1,100),new THREE.OrthographicCamera(-2,2,2,-2,.1,100)]){
    const builder=new THREE.WGSLNodeBuilder(sprite,renderer);
    builder.camera=camera; builder.scene=scene; builder.build();
    assert.match(builder.vertexShader,/@vertex/);
    assert.match(builder.vertexShader,/@location\(\s*1\s*\).*vec3<f32>/,'particle position input');
    assert.match(builder.vertexShader,/@location\(\s*2\s*\).*vec3<f32>/,'particle color input');
    assert.match(builder.fragmentShader,/@fragment/);
    assert.match(builder.fragmentShader,/DiffuseColor/);
  }
  visual.update(2.1,false);
  assert.equal(sprite.count,0); assert.equal(sprite.visible,false);
  let geometryDisposals=0,materialDisposals=0;
  geometry.addEventListener('dispose',()=>geometryDisposals++);
  material.addEventListener('dispose',()=>materialDisposals++);
  visual.dispose();
  assert.equal(group.children.length,0);
  assert.equal(geometryDisposals,1); assert.equal(materialDisposals,1);
  assert.notEqual(geometry,new THREE.Sprite().geometry,'shared sprite quad not disposed');
  console.log('Canonical fire: real Three r187 node material, instanced attributes, WGSL camera variants and disposal passed.');
}
