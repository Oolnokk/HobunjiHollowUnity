#!/usr/bin/env node
'use strict';
// Run: node scripts/test-skeeri-native-eye-glow.js
// Native Skeeri cards (farm pens, Nursery, perched companions, shoulder pets,
// portraits) are drawn by CreatureGeneticsRender.composeFrame, not the flying
// rig. They must show the bird's dyed, glowing eye instead of the authored
// #7F00FF marker, and the composite cache must distinguish eye colors.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function readRgbaPng(filename) {
  const file = fs.readFileSync(path.join(root, 'docs', filename));
  let width = 0, height = 0; const compressed = [];
  for (let offset = 8; offset < file.length;) {
    const length = file.readUInt32BE(offset), kind = file.toString('ascii', offset + 4, offset + 8);
    const data = file.subarray(offset + 8, offset + 8 + length);
    if (kind === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); assert.equal(data[9], 6); }
    else if (kind === 'IDAT') compressed.push(data);
    offset += 12 + length;
    if (kind === 'IEND') break;
  }
  const scan = zlib.inflateSync(Buffer.concat(compressed)), stride = width * 4;
  const pixels = new Uint8ClampedArray(width * height * 4);
  let position = 0, prior = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = scan[position++], line = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const left = i >= 4 ? line[i - 4] : 0, up = prior[i], ul = i >= 4 ? prior[i - 4] : 0;
      let p = 0;
      if (filter === 1) p = left; else if (filter === 2) p = up; else if (filter === 3) p = (left + up) >> 1;
      else if (filter === 4) { const g = left + up - ul, a = Math.abs(g - left), b = Math.abs(g - up), c = Math.abs(g - ul); p = a <= b && a <= c ? left : b <= c ? up : ul; }
      line[i] = (scan[position++] + p) & 255;
    }
    pixels.set(line, y * stride); prior = line;
  }
  return { width, height, pixels };
}

// Minimal pixel-accurate 2D context for exactly the operations paintEyeGlow
// uses. Blur is approximated as identity (the halo then equals the core),
// which still proves the halo is additive, dyed and clipped to the bird.
class Canvas {
  constructor() { this.width = 0; this.height = 0; this._px = null; }
  get pixels() { return this._px ||= new Uint8ClampedArray(this.width * this.height * 4); }
  getContext() {
    const owner = this;
    return this._ctx ||= {
      filter: 'none', globalAlpha: 1, globalCompositeOperation: 'source-over',
      save() { this._saved = [this.globalAlpha, this.globalCompositeOperation]; },
      restore() { [this.globalAlpha, this.globalCompositeOperation] = this._saved; },
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: () => ({ data: new Uint8ClampedArray(owner.pixels) }),
      putImageData(image) { owner.pixels.set(image.data); },
      drawImage(source) {
        if (!source?.pixels) return; // Stub images in the compositor section carry no pixels.
        const dst = owner.pixels, src = source.pixels, op = this.globalCompositeOperation, ga = this.globalAlpha;
        for (let i = 0; i < dst.length; i += 4) {
          const sa = src[i + 3] / 255 * ga, da = dst[i + 3] / 255;
          if (op === 'destination-in') { dst[i + 3] = Math.round(dst[i + 3] * sa); continue; }
          if (op === 'lighter') {
            for (let c = 0; c < 3; c++) dst[i + c] = Math.min(255, Math.round(dst[i + c] * da + src[i + c] * sa) / Math.max(1e-6, Math.min(1, da + sa)));
            dst[i + 3] = Math.min(255, Math.round((da + sa) * 255));
            continue;
          }
          const oa = sa + da * (1 - sa); // source-over
          if (!oa) continue;
          for (let c = 0; c < 3; c++) dst[i + c] = Math.round((src[i + c] * sa + dst[i + c] * da * (1 - sa)) / oa);
          dst[i + 3] = Math.round(oa * 255);
        }
      },
    };
  }
}
const document = { createElement: tag => { assert.equal(tag, 'canvas'); return new Canvas(); } };

// 1) The real SkeeriRuins.paintEyeGlow on the real perched sprite.
const ruinsWindow = { FlyingAnimalRig: { normalize: value => value, create: () => ({}) } };
vm.runInNewContext(read('docs/js/skeeri-ruins.js'), { window: ruinsWindow, document, console });
const ruins = ruinsWindow.SkeeriRuins;
assert.equal(typeof ruins.paintEyeGlow, 'function', 'SkeeriRuins exposes the native eye pass');

const canvasFrom = png => { const c = Object.assign(new Canvas(), { width: png.width, height: png.height }); c.pixels.set(png.pixels); return c; };
const sprite = readRgbaPng(ruins.SPRITES.perched);
assert.throws(() => ruins.paintEyeGlow(canvasFrom(sprite), '#00ffff'), /loading/, 'no eyeless card is cached while the eye layers load');
const layers = ruins.prepareEyeLayers(canvasFrom(readRgbaPng(ruins.EYES.planebent)), canvasFrom(readRgbaPng(ruins.EYES.natural)));
assert(layers.planebent.irisPixels > 1000, 'planebent eye layer carries a dyeable iris');
assert.equal(layers.natural.irisPixels, 0, 'natural eye layer stays authored gray (no dye marker)');
// Reference: eyeless body with the marker-form eye layer on top (what the card holds before dyeing).
const reference = canvasFrom(sprite); reference.getContext().drawImage(layers.planebent);
const card = canvasFrom(sprite);
const eyeHex = '#00ffff', eye = [0, 255, 255];
const marked = ruins.paintEyeGlow(card, eyeHex);
assert(marked > 1000 && marked < 2500, 'every authored eye-layer iris pixel is dyed (' + marked + ')');
let purple = 0, dyed = 0, alphaChanged = 0, outsideBird = 0;
for (let i = 0; i < card.pixels.length; i += 4) {
  const [r, g, b, a] = reference.pixels.subarray(i, i + 4), out = card.pixels.subarray(i, i + 4);
  if (out[3] !== a) alphaChanged++;
  if (!a) { if (out[3]) outsideBird++; continue; }
  const k = b > r && b > g && g <= 12 && Math.abs(r - 127 * Math.max(r, g, b) / 255) <= 10 ? Math.max(r, g, b) / 255 : 0; // Same #7F00FF marker rule as the runtime.
  if (k) {
    for (let c = 0; c < 3; c++) assert(out[c] >= Math.round(eye[c] * k), 'eye core is at least its shaded dye');
    assert(out[0] < 40, 'cyan eye has no leftover purple/red channel');
    dyed++;
  }
  if (out[3] && out[2] > out[0] + 60 && out[1] < 20 && out[0] > 40) purple++;
}
assert.equal(dyed, marked);
assert.equal(purple, 0, 'no #7F00FF marker purple survives on a native card');
assert.equal(alphaChanged, 0, 'glow never changes the silhouette or opacity');
assert.equal(outsideBird, 0, 'halo is clipped to the bird, not a translucent bubble');
assert.equal(ruins.paintEyeGlow(card, 'not-a-color'), 0, 'malformed eye color leaves the card untouched');
// Natural birds: the authored gray eye, undyed and unglowing.
const plain = canvasFrom(sprite); ruins.paintEyeGlow(plain, '#402010', { natural: true });
const plainRef = canvasFrom(sprite); plainRef.getContext().drawImage(layers.natural);
assert.deepEqual(Array.from(plain.pixels), Array.from(plainRef.pixels), 'natural card = body + authored eye, no dye or halo');
let gray = 0; for (let i = 0; i < plain.pixels.length; i += 4) { const [r, g, b, a] = plain.pixels.subarray(i, i + 4); if (a && r === g && g === b && r > 120) gray++; }
assert(gray > 1000, 'natural eye iris stays gray (' + gray + ')');

// 2) Registration installs the compositor hooks, keyed on the bird's eye dye.
const W = {
  SCRATCHBONES_CONFIG: { game: { livestock: {}, creatureGenetics: {} } },
  CreatureGeneticsRender: { SPECIES: {} },
  SkeeriRuins: { paletteFor: ruins.paletteFor, paintEyeGlow: (canvas, hex) => { W.painted.push(hex); return 1; } },
  painted: [],
};
vm.runInNewContext(read('docs/js/skeeri-livestock-registration.js'), { window: W, console, localStorage: { getItem: () => null, setItem() {} } });
W.SkeeriLivestockRegistration.register({ CREATURE_DB: {} });
const spec = W.CreatureGeneticsRender.SPECIES.skeeri;
assert.equal(typeof spec.finishComposite, 'function');
spec.finishComposite({}, { base: { color: '#592424' }, skeeriEyes: '#ff6666' }, 'idle');
assert.deepEqual(W.painted, ['#ff6666'], 'native card uses the saved Skeeri eye dye');
assert.notEqual(spec.signatureExtra({ skeeriEyes: '#ff6666' }), spec.signatureExtra({ skeeriEyes: '#ff6666', skeeriTradition: 'natural' }), 'natural and planebent eyes never share a cached card');
assert.equal(spec.signatureExtra({ skeeriEyes: '#ff6666', skeeriTradition: 'natural' }), spec.signatureExtra({ skeeriEyes: '#00ffff', skeeriTradition: 'natural' }), 'natural eyes ignore the eye dye');
assert.notEqual(spec.signatureExtra({ skeeriEyes: '#ff6666' }), spec.signatureExtra({ skeeriEyes: '#00ffff' }),
  'birds differing only in eye color never share a cached composite');
const legacy = { base: { color: '#592424' }, skeeriTradition: 'tothal' };
assert.equal(W.SkeeriLivestockRegistration.paletteForGenotype(legacy, 'actor-1').eyes,
  W.SkeeriLivestockRegistration.eyeHexForGenotype(legacy), 'a bird without saved eyes shows the same eye on its rig and native card');

// 3) The shared compositor runs the species pass and folds it into the cache key.
const finished = [];
const renderEnv = {
  window: { ColorFill: { shadeFillPixels() {} }, __farmLog() {} },
  document: { createElement: () => Object.assign(new Canvas(), { width: 2, height: 1 }) },
  Image: class { constructor() { this.naturalWidth = 2; this.naturalHeight = 1; } set src(v) { queueMicrotask(() => this.onload?.()); } },
  performance: { now: () => 0 },
  fetch: async () => ({ ok: true, json: async () => ({}) }),
};
vm.runInNewContext(read('docs/js/creature-genetics-render.js'), renderEnv, { filename: 'creature-genetics-render.js' });
const compositor = renderEnv.window.CreatureGeneticsRender;
compositor.SPECIES.skeeri = { ...spec, finishComposite: (canvas, genotype, frame) => finished.push({ canvas, eyes: genotype.skeeriEyes, frame }) };
const genes = { base: { color: '#592424' }, skeeriEyes: '#ff6666' };
assert.match(compositor.genotypeSignature('skeeri', genes), /finish:eyes:#ff6666/);
assert.notEqual(compositor.genotypeSignature('skeeri', genes), compositor.genotypeSignature('skeeri', { ...genes, skeeriEyes: '#00ffff' }));
(async () => {
  const out = await compositor.composeFrame('skeeri', 'run1', genes, false);
  assert.equal(finished.length, 1, 'composeFrame runs the Skeeri eye pass');
  assert.equal(finished[0].canvas, out, 'the pass edits the returned card');
  assert.equal(finished[0].eyes, '#ff6666');
  assert.equal(finished[0].frame, 'run1');
  console.log('Native Skeeri dyed eye glow, compositor hook and cache signature PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
