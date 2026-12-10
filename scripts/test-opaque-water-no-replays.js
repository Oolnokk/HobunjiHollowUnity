'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const held = fs.readFileSync('docs/js/held-object-render-order.js', 'utf8');
const slush = fs.readFileSync('docs/js/environment-surface-micro-plateau.js', 'utf8');
const water = fs.readFileSync('docs/js/merged-water-renderer.js', 'utf8');
function block(src, start, end) {
  const a = src.indexOf(start), b = src.indexOf(end, a + start.length);
  assert(a >= 0 && b > a, start);
  return src.slice(a, b);
}
const makeFixture = new Function(
  block(held,'  function isWaterSurface(', '  function surfaceKindForObject(') +
  block(held,'  function forEachMaterial(', '  function prepareLight(') +
  block(held,'  function createWaterSurfaceSampler(', '  function renderOpaqueWithoutReplays(') +
  `
  let opaqueWaterNoReplays=false, lastSceneScan=new WeakMap(), classificationScheduled=false;
  const opaqueSurfaceMaterialStates=new Map(), retiredScenes=new WeakSet(), scene={isScene:true};
  const tintCoverRegistry={all:new Set()}, horizontalWaterRegistry={all:new Set()};
  const scanScene=()=>{}, collectVisible=r=>[...r.all].filter(m=>m.visible!==false);
  return {scene, registry:tintCoverRegistry.all, horizontal:horizontalWaterRegistry.all, setOpaqueWaterNoReplays, createWaterSurfaceSampler, applyOpaqueSurface, states:opaqueSurfaceMaterialStates};
  `);
const f=makeFixture();
const mat=(props={})=>({
  transparent:true, depthWrite:false, depthTest:true, opacity:0.65,userData:{}, ...props,
  addEventListener(_event,cb){this.disposeListener=cb;},
  removeEventListener(){delete this.disposeListener;}
});
const waterMat=mat({uniforms:{uHobunjiOpaqueSurface:{value:0}}});
const slushMat=mat({opacity:.75,userData:{environmentSurfaceMicroPlateauMaterial:'slush'}});
const unrelated=mat({opacity:.3});
const matrixWorld={elements:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]};
const wet={isMesh:true,visible:true,matrixWorld,material:waterMat,userData:{waterSurfaceRole:'local',
  hobunjiWaterTileFootprint:{bounds:[0,0,2,2],tiles:new Set(['0,0','1,1']),
  tileMaxY:new Map([['0,0',4],['1,1',2]]),tileSlopeY:new Map([['0,0',[0,2,1,4]]])}}};
const snow={isMesh:true,material:[slushMat,unrelated],userData:{environmentSurfaceMicroPlateau:true}};
f.registry.add(wet);f.registry.add(snow);f.horizontal.add(wet);
assert.equal(f.createWaterSurfaceSampler(f.scene)(.25,.75),1.5,'global water height works before opaque mode is enabled');
assert.equal(waterMat.transparent,true,'sampling alone does not change materials');
assert.equal(f.setOpaqueWaterNoReplays(true),true);
assert.equal(waterMat.transparent,false);assert.equal(waterMat.depthWrite,true);assert.equal(waterMat.uniforms.uHobunjiOpaqueSurface.value,1);
assert.equal(slushMat.userData.hobunjiOpaqueSlush,true);assert.equal(unrelated.transparent,true);
assert.equal(f.states.size,2);
const sample=f.createWaterSurfaceSampler(f.scene);
assert.equal(sample(.25,.75),1.5); // first triangle
assert.equal(sample(.75,.25),2); // second triangle
assert.equal(sample(1.5,1.5),2);assert.equal(sample(1.5,.5),null);
assert.equal(sample(-.1,.5),null);
const flood={isMesh:true,visible:true,matrixWorld,material:waterMat,userData:{waterSurfaceRole:'flood',
  hobunjiWaterTileFootprint:{bounds:[0,0,4,4],tiles:null,baselineMaxY:3,rectangles:[{col:2,row:2,width:1,height:1}]}}};
f.registry.add(flood);f.horizontal.add(flood);
const floodSample=f.createWaterSurfaceSampler(f.scene);
assert.equal(floodSample(2.5,2.5),3);assert.equal(floodSample(3.5,3.5),null);
assert.equal(floodSample(2.75,2.5),3,'same tile retains correct continuous height');
assert.equal(floodSample(1.5,.5),null,'dry bank does not become wet merely because its neighbor is');
assert.equal(floodSample(1.8,.6),null,'cached dry tile is still dry');
flood.visible=false;
assert.equal(f.createWaterSurfaceSampler(f.scene)(2.5,2.5),null,'hidden floods never move actors');
flood.visible=true;
// Exercise a mode round trip before texture loading, then load while opaque.
f.setOpaqueWaterNoReplays(false);
assert.equal(slushMat.opacity,.75,'untextured slush restores authored fallback');
assert.equal(slushMat.transparent,true);
assert.equal(slushMat.depthWrite,false);
f.setOpaqueWaterNoReplays(true);
slushMat.alphaMap={}; // Texture finished loading while the override was active.
f.setOpaqueWaterNoReplays(false);
assert.equal(waterMat.transparent,true);assert.equal(waterMat.depthWrite,false);assert.equal(waterMat.opacity,.65);
assert.equal(waterMat.uniforms.uHobunjiOpaqueSurface.value,0);
assert.equal(slushMat.userData.hobunjiOpaqueSlush,undefined);assert.equal(slushMat.opacity,1);
assert.equal(f.states.size,0);
assert.equal(f.createWaterSurfaceSampler(f.scene)(2.5,2.5),3,'switching back to translucent keeps the same surface');
f.setOpaqueWaterNoReplays(true);
waterMat.disposeListener();assert.equal(waterMat.transparent,true);assert.equal(f.states.has(waterMat),false);
f.setOpaqueWaterNoReplays(false);
const palette=slush.match(/const SLUSH_MUD_RGB = Object\.freeze\(\[[^\]]+\]\);/)[0];
const period=slush.match(/const SLUSH_MASK_TILES = \d+;/)[0];
const compile = new Function(palette+'\n'+period+'\n'+block(slush,'  function compileSlushMask(', '  function applySlushTexture(')+'\nreturn compileSlushMask;')();
for(const opaque of [true,false]){
  const shader={vertexShader:'#include <common>\n#include <begin_vertex>',fragmentShader:'#include <common>\n#include <alphamap_fragment>'};
  compile.call({userData:{hobunjiOpaqueSlush:opaque}},shader);
  assert.match(shader.vertexShader,/position\.xz \/ 48\.0/);
  assert.equal((shader.fragmentShader.match(/texture2D\(alphaMap, vSlushMaskUv\)/g)||[]).length,1,'one macro lookup drives color in both modes');
  assert.match(shader.fragmentShader,/diffuseColor\.rgb = mix\(.*slushMacro\.r\)/);
  assert.equal(shader.fragmentShader.includes('diffuseColor.a *= slushMacro.g'),!opaque,'only translucent mode uses the global alpha');
}
assert.match(water,/mix\(alpha, 1\.0, uHobunjiOpaqueSurface\)/);
assert.match(water,/mix\(alpha, 1, u\.uHobunjiOpaqueSurface\)/);
console.log('Opaque water/slush: material restore, disposal, exact wet triangles, dry holes, and shader variants passed');
