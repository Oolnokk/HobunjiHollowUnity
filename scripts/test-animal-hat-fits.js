'use strict';

// Committed animal hat fits (hatAttachment in the creature bestiary), authored in the
// Animal Head Rig Painter's Hats tab with the head-frame model. Runs the real runtime
// (normalizer, loader, projection, compositor) against the real bestiary, sprite PNGs and
// hat catalog art.
//
// Why these invariants:
//  * Hats keep their authored size relative to a standard head and scale with the animal's head
//    (`headWidth`), so a headband hugs the head and a kasa is ~2x as wide on every species.
//  * The hat is baked into the creature sprite canvas, and both the in-world plane and the
//    head-rig weight maps are tied to that canvas' exact size. A hat that spills past the canvas
//    is clipped, it can never grow the canvas. So no obtainable hat may leave it.
//  * The brow point is where the hat's art pivot sits, so it must be on the animal in every frame
//    (idle + run), or the hat floats away from the head while moving.
//  * Back layers are drawn behind the animal and front layers over it, through one shared
//    transform so the two stay registered.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '..');
const docs = path.join(root, 'docs');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const plain = value => JSON.parse(JSON.stringify(value)); // Objects from the vm realm have a foreign prototype; compare them as plain data.

function decodeRgbaPng(file) { // 8-bit, non-interlaced RGBA is what every sprite and hat layer here uses.
  const png = fs.readFileSync(file);
  assert.equal(png.toString('ascii', 1, 4), 'PNG', `PNG signature: ${file}`);
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  assert.equal(png[24], 8, `8-bit PNG required: ${file}`);
  assert.equal(png[25], 6, `RGBA PNG required: ${file}`);
  assert.equal(png[28], 0, `non-interlaced PNG required: ${file}`);
  const idat = [];
  for (let at = 8; at + 12 <= png.length;) {
    const length = png.readUInt32BE(at), type = png.toString('ascii', at + 4, at + 8);
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
    if (type === 'IEND') break;
  }
  const data = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4, alpha = new Uint8Array(width * height);
  let prior = Buffer.alloc(stride), offset = 0;
  for (let row = 0; row < height; row++) {
    const filter = data[offset++], current = Buffer.alloc(stride);
    for (let col = 0; col < stride; col++) {
      const left = col >= 4 ? current[col - 4] : 0, up = prior[col], upLeft = col >= 4 ? prior[col - 4] : 0;
      let prediction = 0;
      if (filter === 1) prediction = left;
      else if (filter === 2) prediction = up;
      else if (filter === 3) prediction = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - upLeft);
        prediction = a <= b && a <= c ? left : b <= c ? up : upLeft;
      } else assert.equal(filter, 0, `PNG filter ${filter} unsupported: ${file}`);
      current[col] = (data[offset + col] + prediction) & 255;
    }
    for (let x = 0; x < width; x++) alpha[row * width + x] = current[x * 4 + 3];
    offset += stride;
    prior = current;
  }
  return { width, height, alpha };
}

// A hat that merely touches the canvas edge loses its outermost pixels to rounding, so keep a small gap.
const EDGE_MARGIN_PX = 3;

const assetPath = url => path.join(docs, 'assets', String(url).replace(/^\.?\/?(?:assets\/)?/, ''));

// Same hat enumeration as the Hats tab's "Load hat catalog" (hat-tab.js).
function catalogHatLayers() {
  const base = path.join(docs, 'config/cosmetics');
  const index = readJson(path.join(base, 'index.json'));
  const layers = new Map();
  for (const entry of index.entries || []) {
    if (!/appearance::hat::|\/hat\/|hat|helmet|helm|circlet|headband|kasa/.test((entry.id + ' ' + entry.path).toLowerCase())) continue;
    const json = readJson(path.join(base, entry.path));
    const parts = json?.parts?.head?.layers || json?.parts?.hat?.layers || {};
    for (const layer of Object.values(parts)) {
      const url = layer?.image?.url;
      if (url && !layers.has(url)) layers.set(url, { url, entry: entry.id, frame: layer.image.frame || null });
    }
  }
  return [...layers.values()];
}

const bestiaryFile = path.join(docs, 'config/creatures/hobunji-creature-bestiary.json');
const bestiary = readJson(bestiaryFile);
const byId = new Map(bestiary.creatures.map(record => [record.id, record]));

// Runtime under test, loaded the way the Hats tab / game load it.
const runtimeSource = fs.readFileSync(path.join(docs, 'js/animal-npc-headwear.js'), 'utf8');
const VARIANT_BASE = { 'grehlr-den-mother': 'grehlr', 'drenkirra-den-mother': 'drenkirra', 'gar-wolf-alpha': 'gar-wolf' };
const ops = []; // Recorded canvas calls from the compositor.
let matrix = [1, 0, 0, 1, 0, 0];
const matrixStack = [];
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const recordingContext = (record = true) => ({
  save: () => matrixStack.push(matrix.slice()),
  restore: () => { matrix = matrixStack.pop(); },
  translate: (x, y) => { matrix = mul(matrix, [1, 0, 0, 1, x, y]); },
  rotate: a => { matrix = mul(matrix, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]); },
  scale: (x, y) => { matrix = mul(matrix, [x, 0, 0, y, 0, 0]); },
  transform: (...m) => { matrix = mul(matrix, m); },
  drawImage: (source, ...args) => { if (record) ops.push({ source, args, matrix: matrix.slice() }); },
  set imageSmoothingEnabled(_) {},
});
const makeContext = (extra = {}) => ({
  window: { HobunjiAnimalHeadRigSpecies: { baseSpeciesFor: id => VARIANT_BASE[id] || id }, ...(extra.window || {}) },
  document: {
    currentScript: { src: 'https://example.test/docs/js/animal-npc-headwear.js' },
    // Scratch canvases the runtime reads pixels back from (willReadFrequently) aren't the composited output, so they aren't recorded.
    createElement: () => { const canvas = { width: 0, height: 0 }; canvas.getContext = (_type, options) => recordingContext(!options?.willReadFrequently); return canvas; },
  },
  fetch: async () => ({ ok: true, json: async () => bestiary }),
  URL, console, ...(extra.globals || {}),
});
const load = extra => {
  const context = makeContext(extra);
  vm.createContext(context);
  vm.runInContext(runtimeSource, context, { filename: 'animal-npc-headwear.js' });
  return context;
};
const context = load();
const hats = context.window.AnimalNpcHeadwear;
assert(hats, 'runtime hat adapter must register');
const { HAT_CANVAS } = hats;

// Obtainable hats only (the runtime says which ones are offered for animals).
const catalog = catalogHatLayers().filter(layer => hats.isHatForAnimals(layer.entry)).map(layer => ({ ...layer, png: decodeRgbaPng(assetPath(layer.url)) }));
assert(catalog.length >= 15, `expected the obtainable hat art, found ${catalog.length} layers`);
assert(!catalog.some(layer => /citywatch/.test(layer.url)), 'the citywatch helmet cannot be obtained in game and is not fitted to animals');
assert(!hats.isHatForAnimals('citywatch_helmet'), 'unobtainable hats are not offered for animals');
assert(hats.isHatForAnimals('kenk_riverlandskasa_wide') && hats.isHatForAnimals('appearance::hat::bowlkasa'));

const rigged = bestiary.creatures.filter(record => record.headRig);
assert(rigged.length >= 11, 'bestiary lists the head-rigged species');

// --- the compositor: back behind the animal, front over it, one shared transform -----------------
async function compositeOrder() {
  class FakeImage {
    constructor() { this.naturalWidth = this.width = HAT_CANVAS.width; this.naturalHeight = this.height = HAT_CANVAS.height; }
    set src(value) { this.path = value; queueMicrotask(() => this.onload?.()); }
  }
  const fakeContext = load({
    globals: { Image: FakeImage },
    window: { NpcAvatarPreview: { ensurePortraitCosmetics: async () => ({
      optionCache: new Map([['two-layer-hat', { id: 'two-layer-hat', layers: [
        { url: './assets/test-front.png', pos: 'front' }, { url: './assets/test-back.png', pos: 'back' }] }]]) }) } },
  });
  const api = fakeContext.window.AnimalNpcHeadwear;
  const animal = { width: 400, height: 200 };
  ops.length = 0; matrix = [1, 0, 0, 1, 0, 0];
  const attachment = { fit: 'head-frame', anchor: { x: .3, y: .4 }, headWidth: .2, rotationDeg: -10, bend: 12 };
  await api.composeWithHat(animal, 'test-kind', 'two-layer-hat', { attachment });
  const sources = ops.map(op => op.source === animal ? 'animal' : String(op.source.path).includes('back') ? 'back' : 'front');
  const firstFront = sources.indexOf('front'), lastBack = sources.lastIndexOf('back');
  assert(sources.includes('back') && sources.includes('front'), 'both the back and the front hat layer are used');
  assert(lastBack < sources.indexOf('animal'), 'back layers are drawn behind the animal');
  assert(firstFront > sources.indexOf('animal'), 'front layers are drawn over the animal');
  const stripOps = layer => ops.filter(op => String(op.source.path || '').includes(layer)).map(op => ({ args: op.args, matrix: op.matrix }));
  assert.deepEqual(stripOps('back'), stripOps('front'), 'front and back layers share one frame, so they stay registered');
  assert(stripOps('front').length === HAT_CANVAS.width, 'a warped hat is drawn as one column per hat-canvas pixel');
  assert(api.getDebug().lastHatId === 'two-layer-hat');
}

// --- drawHeadFrameLayer must land pixels where hatPointToSprite says (the clip check relies on it) ---
function drawMatchesProjection() {
  const W = 1000, H = 500;
  for (const flipX of [false, true]) {
    const a = hats.normalizeAttachment({ fit: 'head-frame', anchor: { x: .31, y: .42 }, headWidth: .17, heightScale: .7, skewXDeg: 9,
      skewYDeg: -6, bend: 21, taper: .35, rotationDeg: -13, flipX });
    ops.length = 0; matrix = [1, 0, 0, 1, 0, 0];
    hats.drawHeadFrameLayer(recordingContext(), { width: HAT_CANVAS.width, height: HAT_CANVAS.height }, a, W, H);
    assert.equal(ops.length, HAT_CANVAS.width);
    for (const column of [0, 37, 96, 150, 233]) {
      const { args, matrix: m } = ops[column];
      const [, , , , dx, dy, dw, dh] = args;
      const top = apply(m, dx + dw / 2, dy), bottom = apply(m, dx + dw / 2, dy + dh);
      const x = column + .5;
      const expectTop = hats.hatPointToSprite(a, W, H, x, 0), expectBottom = hats.hatPointToSprite(a, W, H, x, HAT_CANVAS.height);
      for (const [got, want] of [[top, expectTop], [bottom, expectBottom]])
        assert(Math.hypot(got.x - want.x, got.y - want.y) < 1e-6, `column ${column} (flipX ${flipX}) is drawn where hatPointToSprite puts it`);
    }
    // Unwarped hats take the single-drawImage path and must agree too.
    const plainFit = hats.normalizeAttachment({ fit: 'head-frame', anchor: { x: .4, y: .3 }, headWidth: .2, heightScale: .8, rotationDeg: 5, flipX });
    ops.length = 0; matrix = [1, 0, 0, 1, 0, 0];
    hats.drawHeadFrameLayer(recordingContext(), { width: HAT_CANVAS.width, height: HAT_CANVAS.height }, plainFit, W, H);
    assert.equal(ops.length, 1);
    const [, , , , dx, dy, dw, dh] = ops[0].args;
    for (const [px, py, cx, cy] of [[dx, dy, 0, 0], [dx + dw, dy + dh, HAT_CANVAS.width, HAT_CANVAS.height]]) {
      const got = apply(ops[0].matrix, px, py), want = hats.hatPointToSprite(plainFit, W, H, cx, cy);
      assert(Math.hypot(got.x - want.x, got.y - want.y) < 1e-6, 'single-draw path agrees with hatPointToSprite');
    }
  }
}

(async () => {
  drawMatchesProjection();
  await compositeOrder();

  for (const record of rigged) {
    const id = record.id;
    const raw = record.hatAttachment;
    assert(raw, `${id}: head-rigged species needs an authored hatAttachment (Animal Head Rig Painter → Hats tab)`);
    assert.equal(raw.fit, 'head-frame', `${id}: fit must use the head-frame model so hats keep their proportion to the head`);
    const fit = plain(hats.normalizeAttachment(raw));
    assert.deepEqual(fit, raw, `${id}: hatAttachment must be stored exactly as the Hats tab serializes it`);
    assert.equal(fit.enabled, true, `${id}: hats are enabled`);

    const frames = [['idle', record.sprites.idle], ...(record.sprites.run || []).map((p, i) => [`run${i + 1}`, p])];
    for (const [frame, sprite] of frames) {
      const png = decodeRgbaPng(assetPath(sprite));
      const ax = Math.min(png.width - 1, Math.floor(fit.anchor.x * png.width));
      const ay = Math.min(png.height - 1, Math.floor(fit.anchor.y * png.height));
      assert(png.alpha[ay * png.width + ax] >= 128, `${id} ${frame}: hat brow point must sit on the animal, not in empty space`);
      if (frame !== 'idle') continue;

      for (const layer of catalog) {
        const { png: hat } = layer, f = layer.frame;
        const kx = HAT_CANVAS.width / (f ? f.width : hat.width), ky = HAT_CANVAS.height / (f ? f.height : hat.height);
        let minX = Infinity, minY = Infinity, maxX = -Infinity;
        for (let y = 0; y < hat.height; y++) for (let x = 0; x < hat.width; x++) {
          if (hat.alpha[y * hat.width + x] < 8) continue;
          const p = hats.hatPointToSprite(fit, png.width, png.height, (x - (f?.x || 0)) * kx, (y - (f?.y || 0)) * ky);
          if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y;
        }
        assert(minY >= EDGE_MARGIN_PX && minX >= EDGE_MARGIN_PX && maxX <= png.width - EDGE_MARGIN_PX,
          `${id}: ${layer.url} reaches the sprite canvas edge (top ${minY.toFixed(1)}px, left ${minX.toFixed(1)}px, right ${(png.width - maxX).toFixed(1)}px; need ${EDGE_MARGIN_PX}px) and would be clipped`);
      }
    }
  }

  // Species that share a sprite with an authored base species inherit that hat fit from the committed bestiary.
  for (const [variant, base] of Object.entries(VARIANT_BASE)) {
    assert(byId.has(variant), `${variant} is a bestiary record`);
    assert.equal(byId.get(variant).hatAttachment, undefined, `${variant} has no copy of ${base}'s fit to drift out of date`);
    const inherited = await hats.attachmentForKind(variant);
    assert.deepEqual(plain(inherited), plain(hats.normalizeAttachment(byId.get(base).hatAttachment)),
      `${variant} must inherit ${base}'s committed hat fit`);
  }
  assert.equal(hats.getDebug().lastAttachmentSource, 'authored');

  console.log(`animal hat fits ok: ${rigged.length} species × ${catalog.length} obtainable hat layers, none within ${EDGE_MARGIN_PX}px of the canvas edge`);
})().catch(error => { console.error(error); process.exit(1); });
