'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const requests = []; // Explicit completion order for asynchronous PNG decoding.
const paints = []; // Atlas half updates, independent of the GPU.
const warnings = []; // Failed texture requests remain diagnosable on mobile.
const tints = []; // Tracks actual porch-compatible shade fill versus ordinary body tint.
class Color {
  getHSL(target) { Object.assign(target, { h: 0.1, s: 0.4, l: 0.4 }); }
  setHSL() { return this; }
  getHexString() { return 'aa8866'; }
}
class Material { constructor(opts) { Object.assign(this, opts); } }
class Lambert extends Material {}
class Basic extends Material {}
const THREE = { Color, MeshLambertMaterial: Lambert, MeshBasicMaterial: Basic,
  CanvasTexture: class { constructor(image) { this.image = image; this.colorSpace = ''; } },
  SRGBColorSpace: 'srgb', DoubleSide: 2, ClampToEdgeWrapping: 1, LinearFilter: 1 };
const window = {
  parseHexColor: () => ({ r: 139, g: 101, b: 64 }),
  getPortraitTintingConfig: () => ({}),
  getShadeFillCanvas: (img, key, tint) => { tints.push(tint.mode); return img; },
  getBodyTintedCanvas: img => { tints.push('body'); return img; },
  __farmLog: msg => warnings.push(msg),
};
const context = { window, URL, location: { href: 'https://example.test/docs/index.html' },
  document: { currentScript: { src: 'https://example.test/docs/js/wood-cut-surfaces.js' }, createElement() {
    return { getContext: () => ({ fillRect() {}, drawImage: (image, x) => paints.push(x) }) };
  } }, Image: class { set src(url) { requests.push({ url, image: this }); } },
  setInterval: () => 0, setTimeout: () => 0, clearInterval() {} };
vm.runInNewContext(fs.readFileSync('docs/js/wood-cut-surfaces.js', 'utf8'), context);
const wood = window.WoodCutSurfaces;
const entrance = wood.makeLogAtlasMaterial(THREE, '#8b6540', 'entranceWood'); // Actual production atlas creation.
assert(entrance instanceof Lambert);
assert.equal(entrance.map.colorSpace, 'srgb');
assert.equal(requests.length, 2);
assert(requests[0].url.endsWith('/assets/textures/wavy_surface.png'));
assert(requests[1].url.endsWith('/assets/textures/log.png'));
requests[0].image.onload();
assert.equal(entrance.userData.logWallTextureStatus.bark, 'loaded-shade-fill');
assert.equal(entrance.userData.logWallTextureStatus.cut, 'loading');
assert.deepEqual(paints, [0]);
requests[1].image.onerror();
assert.equal(entrance.userData.logWallTextureStatus.cut, 'load-failed');
assert(warnings[0].includes('log.png'));
assert.deepEqual(tints, ['shadeFill']);
const ordinary = wood.makeLogAtlasMaterial(THREE, '#8b6540');
assert(ordinary instanceof Basic, 'ordinary generated wood keeps its unlit finish');
requests[2].image.onload();
requests[3].image.onload();
assert.equal(ordinary.userData.logWallTextureStatus.bark, 'loaded-body-tint');
assert.equal(ordinary.userData.logWallTextureStatus.cut, 'loaded-body-tint');
assert.deepEqual(paints, [0, 0, 256]);
window.getShadeFillCanvas = () => { throw new Error('tint dependency unavailable'); };
const recovered = wood.makeLogAtlasMaterial(THREE, '#8b6540', 'entranceWood');
requests[4].image.onload();
requests[5].image.onload();
assert.equal(recovered.userData.logWallTextureStatus.bark, 'loaded-body-tint-fallback');
assert.equal(recovered.userData.logWallTextureStatus.cut, 'loaded-body-tint-fallback');
assert.deepEqual(paints, [0, 0, 256, 0, 256], 'decoded textures survive a throwing shade-fill helper');
console.log('IKMC textured log finish and independent atlas loading passed.');
