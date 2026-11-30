'use strict';

// Committed animal hat fits (hatAttachment in the creature bestiary), authored in the
// Animal Head Rig Painter's Hats tab. Runs the real runtime normalizer / loader against
// the real bestiary, sprite PNGs and hat catalog art.
//
// Why these invariants:
//  * The hat is baked into the creature sprite canvas, and both the in-world plane and
//    the head-rig weight maps are tied to that canvas' exact size. A hat that spills past
//    the canvas is clipped, it can never grow the canvas. So no catalog hat may leave it.
//  * The anchor is the point the hat's art pivot sits on, so it must be on the animal in
//    every frame (idle + run), or the hat floats away from the head while moving.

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
      if (url && !layers.has(url)) layers.set(url, { url, entry: entry.id });
    }
  }
  return [...layers.values()];
}

function opaqueCrop(png) { // Same >= 8 alpha crop the runtime and the workbench use.
  let x0 = png.width, y0 = png.height, x1 = -1, y1 = -1;
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
    if (png.alpha[y * png.width + x] < 8) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

const bestiaryFile = path.join(docs, 'config/creatures/hobunji-creature-bestiary.json');
const bestiary = readJson(bestiaryFile);
const byId = new Map(bestiary.creatures.map(record => [record.id, record]));

// Runtime under test, loaded the way the Hats tab / game load it.
const runtimeSource = fs.readFileSync(path.join(docs, 'js/animal-npc-headwear.js'), 'utf8');
const VARIANT_BASE = { 'grehlr-den-mother': 'grehlr', 'drenkirra-den-mother': 'drenkirra', 'gar-wolf-alpha': 'gar-wolf' };
const context = {
  window: { HobunjiAnimalHeadRigSpecies: { baseSpeciesFor: id => VARIANT_BASE[id] || id } },
  document: { currentScript: { src: 'https://example.test/docs/js/animal-npc-headwear.js' } },
  fetch: async () => ({ ok: true, json: async () => bestiary }),
  URL, console,
};
vm.createContext(context);
vm.runInContext(runtimeSource, context, { filename: 'animal-npc-headwear.js' });
const hats = context.window.AnimalNpcHeadwear;
assert(hats, 'runtime hat adapter must register');

const catalog = catalogHatLayers().map(layer => {
  const png = decodeRgbaPng(assetPath(layer.url));
  return { ...layer, png, crop: opaqueCrop(png) };
});
assert(catalog.length >= 10, `expected the hat catalog art, found ${catalog.length} layers`);

const rigged = bestiary.creatures.filter(record => record.headRig);
assert(rigged.length >= 11, 'bestiary lists the head-rigged species');

(async () => {
  for (const record of rigged) {
    const id = record.id;
    const raw = record.hatAttachment;
    assert(raw, `${id}: head-rigged species needs an authored hatAttachment (Animal Head Rig Painter → Hats tab)`);
    const fit = plain(hats.normalizeAttachment(raw));
    assert.deepEqual(fit, raw, `${id}: hatAttachment must be stored exactly as the Hats tab serializes it`);
    assert.equal(fit.enabled, true, `${id}: hats are enabled`);

    const frames = [['idle', record.sprites.idle], ...(record.sprites.run || []).map((p, i) => [`run${i + 1}`, p])];
    for (const [frame, sprite] of frames) {
      const png = decodeRgbaPng(assetPath(sprite));
      const ax = Math.min(png.width - 1, Math.floor(fit.anchor.x * png.width));
      const ay = Math.min(png.height - 1, Math.floor(fit.anchor.y * png.height));
      assert(png.alpha[ay * png.width + ax] >= 128, `${id} ${frame}: hat anchor must sit on the animal, not in empty space`);
      if (frame !== 'idle') continue;

      // Mirror of drawAttachedLayer(): crop → width×aspect×heightScale about the art anchor, rotated + skewed about the anchor.
      const rot = fit.rotationDeg * Math.PI / 180, cos = Math.cos(rot), sin = Math.sin(rot), skew = Math.tan(fit.skewXDeg * Math.PI / 180);
      for (const layer of catalog) {
        const { crop, png: hat } = layer;
        const drawW = fit.width * png.width, drawH = drawW * crop.h / crop.w * fit.heightScale;
        let minX = Infinity, minY = Infinity, maxX = -Infinity;
        for (let y = 0; y < crop.h; y++) for (let x = 0; x < crop.w; x++) {
          if (hat.alpha[(crop.y + y) * hat.width + crop.x + x] < 8) continue;
          let px = (x / crop.w - fit.artAnchor.x) * drawW * (fit.flipX ? -1 : 1);
          const py = (y / crop.h - fit.artAnchor.y) * drawH;
          px += skew * py;
          const X = fit.anchor.x * png.width + px * cos - py * sin;
          const Y = fit.anchor.y * png.height + px * sin + py * cos;
          if (X < minX) minX = X; if (X > maxX) maxX = X; if (Y < minY) minY = Y;
        }
        assert(minY >= EDGE_MARGIN_PX && minX >= EDGE_MARGIN_PX && maxX <= png.width - EDGE_MARGIN_PX,
          `${id}: catalog hat ${layer.url} reaches the sprite canvas edge (top ${minY.toFixed(1)}px, left ${minX.toFixed(1)}px, right ${(png.width - maxX).toFixed(1)}px; need ${EDGE_MARGIN_PX}px) and would be clipped`);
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

  console.log(`animal hat fits ok: ${rigged.length} species × ${catalog.length} catalog hat layers, no clipping`);
})().catch(error => { console.error(error); process.exit(1); });
