#!/usr/bin/env node
'use strict';
// Tool sprites: each keyed master's baked PNG is exactly that master in the
// default shades, every default is a real catalog dye of the right family, and
// the keys in each master are the materials its entry declares.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const root = path.resolve(__dirname, '..');
const window = {};
const run = file => vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), { window, console });
run('docs/js/tool-material-keys.js');
const game = { window };
game.window.window = window;
run('docs/config/scratchbones-config.js');
const materials = window.ToolMaterials;
const catalog = window.SCRATCHBONES_CONFIG.game.dyes.catalog;

function rgba(file) { // 8-bit RGB / RGBA, non-interlaced: what the bake writes.
  const data = fs.readFileSync(file);
  let width, height, channels;
  const idat = [];
  for (let at = 8; at < data.length;) {
    const size = data.readUInt32BE(at), type = data.toString('ascii', at + 4, at + 8), body = data.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); assert.strictEqual(body[8], 8, file); channels = { 2: 3, 6: 4 }[body[9]]; assert(channels && !body[12], file); }
    if (type === 'IDAT') idat.push(body);
    at += size + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = width * channels, out = new Uint8ClampedArray(width * height * 4);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0, b = previous[i], c = i >= channels ? previous[i - channels] : 0;
      const p = a + b - c, paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      row[i] = (row[i] + [0, a, b, (a + b) >> 1, paeth][filter]) & 255;
    }
    for (let x = 0; x < width; x++) out.set([row[x * channels], row[x * channels + 1], row[x * channels + 2], channels === 4 ? row[x * channels + 3] : 255], (y * width + x) * 4);
    previous = row;
  }
  return { width, height, out };
}

for (const [name, entry] of Object.entries(materials.SPRITES)) {
  const sprite = 'assets/toolsprites/' + (name.startsWith('weapon') ? 'modular_pieces/' : '') + name + '.png';
  for (const [material, shade] of Object.entries(entry)) {
    const dye = catalog.find(candidate => candidate.id === shade.id);
    assert(dye && dye.hex === shade.hex, `${name}: ${shade.id} matches the catalog`);
    assert(({ wood: ['varnish'], grip: ['leather', 'cloth'], fiber: ['fiber'] })[material].includes(dye.group || 'cloth'), `${name}: ${material} shade family`);
  }
  const master = rgba(path.join(root, 'docs', materials.keyedPath(sprite))), baked = rgba(path.join(root, 'docs', sprite));
  assert.strictEqual(materials.keyedPath(sprite), sprite.replace('toolsprites/', 'toolsprites/keyed/'), name);
  for (const material of Object.keys(materials.KEYS)) {
    let count = 0;
    materials.forEachShade(master.out, material, p => { if (master.out[p * 4 + 3] >= 128) count++; });
    assert.strictEqual(count > 400, !!entry[material], `${name}: ${material} pixels match the declaration (${count})`);
  }
  materials.recolor(master.out, sprite, {});
  assert.deepStrictEqual([master.width, master.height], [baked.width, baked.height], name);
  for (let i = 0; i < master.out.length; i += 4) {
    if (!master.out[i + 3] && !baked.out[i + 3]) continue;
    for (let c = 0; c < 4; c++) assert.strictEqual(baked.out[i + c], master.out[i + c], `${name}: stale bake, run scripts/bake-tool-sprites.py`);
  }
}
console.log('tool material art: ok');
