'use strict';
const assert = require('node:assert/strict'); // Verifies shared generated texture lifetime during army rig retirement.
const fs = require('node:fs'); // Production module source.
const vm = require('node:vm'); // Browser-shaped test host.
const textures = []; // Captures real allocation/disposal decisions without a GPU.
let sourcePixels = [255, 255, 255, 255, 20, 20, 20, 128, 100, 50, 20, 0]; // Mutable portrait art simulates an expression change.
let recoloredPixels; // Capture the actual output of the production canvas pass.
class Color { constructor(r = 0.3, g = 0.8, b = 0.7) { this.setRGB(r, g, b); } setRGB(r, g, b) { Object.assign(this, { r, g, b }); return this; } copy(c) { return this.setRGB(c.r, c.g, c.b); } getHexString() { return '4fd9c6'; } }
class CanvasTexture { constructor(image) { this.image = image; this.disposals = 0; textures.push(this); } dispose() { this.disposals++; } }
const document = { createElement() { return { getContext() { return { drawImage() {}, getImageData() { return { data: new Uint8ClampedArray(sourcePixels) }; }, putImageData(pixels) { recoloredPixels = [...pixels.data]; } }; } }; } }; // Origin-clean canvas with light, dark and transparent texels.
const window = { THREE: { Color, CanvasTexture, Vector3: class {} } }; // Only the material pipeline is exercised.
vm.runInNewContext(fs.readFileSync('docs/js/ghostify.js', 'utf8'), { window, document, console });
const image = { width: 3, height: 1 }; // Shared authored source image, as with species hand/foot textures.
function actor(shade = 1, mapped = true) {
  const original = { map: mapped ? { image } : null, color: new Color(shade, shade, shade), onBeforeCompile() {}, customProgramCacheKey() { return "pantsOverlayMask"; }, dispose() {}, clone() { return { map: this.map, color: new Color(), emissive: new Color(), emissiveMap: null, emissiveIntensity: 0, dispose() {} }; } }; // Source material must remain owned by the normal avatar disposer.
  const mesh = { isMesh: true, material: original }; // Mesh whose material is replaced and restored.
  const root = { userData: {}, traverse(callback) { callback(mesh); } }; // Independent actor render root.
  return { original, mesh, root };
}
const a = actor(), b = actor(); // Two characters share the recolored map but not materials.
window.Ghostify.apply(a.root); window.Ghostify.apply(b.root);
assert.equal(textures.length, 1); assert.equal(a.mesh.material.map, b.mesh.material.map);
assert(recoloredPixels[1] > recoloredPixels[5], 'dark source detail stays darker than highlights');
assert.deepEqual([recoloredPixels[3], recoloredPixels[7], recoloredPixels[11]], [255, 128, 0], 'source alpha is unchanged');
assert.deepEqual(recoloredPixels.slice(8, 12), [100, 50, 20, 0], 'fully transparent texels are untouched');
assert.equal(a.mesh.material.emissiveMap, a.mesh.material.map, 'glow retains the same painted detail');
const oldMap = a.mesh.material.map; const oldHighlight = recoloredPixels[1];
sourcePixels = [45,45,45,255,20,20,20,128,100,50,20,0];
assert(window.Ghostify.refreshSourceTexture(a.original.map));
assert(recoloredPixels[1] < oldHighlight, 'updated source expression updates spectral luminance');
assert.equal(a.mesh.material.map,oldMap); assert.equal(b.mesh.material.map,oldMap); assert.equal(textures.length,1,'refresh does not allocate a new shared GPU texture');
assert.equal(window.Ghostify.refreshSourceTexture({image:{}}),false,'ordinary texture updates do not allocate spectral maps');
const dark = actor(0.05, false), light = actor(1, false); // Untextured procedural materials must also retain their relative brightness.
window.Ghostify.apply(dark.root); window.Ghostify.apply(light.root, { emissiveIntensity: 0 });
assert(dark.mesh.material.color.g < light.mesh.material.color.g);
assert(dark.mesh.material.emissive.g < light.mesh.material.emissive.g);
assert.equal(light.mesh.material.emissiveIntensity, 0, 'explicit zero emission is honored');
window.Ghostify.restore(dark.root); window.Ghostify.restore(light.root);
assert.equal(a.mesh.material.onBeforeCompile, a.original.onBeforeCompile, "spectral clothes preserve garment shaders");
assert.equal(a.mesh.material.customProgramCacheKey, a.original.customProgramCacheKey);
window.Ghostify.restore(a.root, { disposeTextures: true });
assert.equal(textures[0].disposals, 0, 'another ghost still owns the generated texture');
assert.equal(a.mesh.material, a.original);
window.Ghostify.restore(b.root, { disposeTextures: true });
assert.equal(textures[0].disposals, 1, 'last retiring actor releases the GPU map');
const c = actor(); // Rematerialization must not resurrect a disposed texture from the cache.
window.Ghostify.apply(c.root); assert.equal(textures.length, 2); assert.equal(c.mesh.material.map, textures[1]);
window.Ghostify.restore(c.root); // Ordinary reversible treatment intentionally retains its reusable cache.
assert.equal(textures[1].disposals, 0);
window.Ghostify.apply(c.root); assert.equal(textures.length, 2);
window.Ghostify.restore(c.root, { disposeTextures: true }); assert.equal(textures[1].disposals, 1);
window.Ghostify.restore(c.root, { disposeTextures: true }); assert.equal(textures[1].disposals, 1, 'repeated disposal is harmless');
console.log('Ghostify shared texture references, eviction, rematerialization and reversible cache passed.');
