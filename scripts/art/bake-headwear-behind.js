#!/usr/bin/env node
'use strict';
// One-shot art bake (re-runnable: always reads its inputs from BASE_REV):
//  1. every headband/circlet rear band is turned clockwise about the wearer's head;
//  2. Bzabag's rear helm band is warped (clothing-fitter seven-point spline) into a concave curve as deep as the rear headbands', repainted in the
//     faceguard's metal colours, and the cap's cloth is carried down to meet it (crown untouched).
// Usage: node scripts/art/bake-headwear-behind.js   (needs Playwright's Chromium for PNG pixel IO)
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
let chromium;
try { ({ chromium } = require('playwright')); } catch (_) { ({ chromium } = require('/opt/node22/lib/node_modules/playwright')); }

const ROOT = path.join(__dirname, '../..');
const HAT = 'docs/assets/cosmetics/clothes/hat/';
const BASE_REV = 'cabd278'; // Art as it was before this bake.
const DEGREES = 10; // Clockwise on screen (rear PNGs are shown unmirrored).
const HEAD_DROP = 22; // Head centre sits about this many sprite px below a band's own centre.
// Where each rear band sits after the turn, judged by eye against the species' skull in the portrait render:
// x/y slide it (sprite px), sx stretches it sideways about its own middle so the ends meet the silhouette.
const SEAT = {
  headband: { x: -6, y: 0, sx: 1 },
  kenk_headband_m: { x: -4, y: 4, sx: 1.06 },
  kenk_headband_f: { x: -3, y: 4, sx: 1.06 },
  mashtz_headband_m: { x: -5, y: 0, sx: 1 },
  tl_headband: { x: -6, y: 0, sx: 1.04 }, // Slagothim art; Mao-ao and Engh-sho headbands borrow it.
};
const ROTATE = Object.keys(SEAT).flatMap(name => [name + '_behind.png', name + '_behind_metal.png']);
// Rear PNG -> the source it is drawn from instead of itself. The shared metal circlet back is worn by the same heads that borrow
// the Slagothim headband, so it takes that shape (its own source sits 2px left of the cloth one, hence the extra slide).
const FROM = { 'headband_behind_metal.png': { source: 'tl_headband_behind_metal.png', seat: 'tl_headband', x: 2 } };
FROM['tl_headband_behind_metal.png'] = { source: 'tl_headband_behind_metal.png', seat: 'tl_headband', x: 2 };
const HELMS = [ // suffix of the Bzabag cap art, the front band it wore at the back, and the rear headband whose curve it now takes.
  { suffix: 'm', band: 'headband.png', curve: 'headband_behind.png' },
  { suffix: 'kenkari_m', band: 'headband_kenkari_m.png', curve: 'kenk_headband_m_behind.png' },
  { suffix: 'mashtz_m', band: 'mashtz_headband_m.png', curve: 'mashtz_headband_m_behind.png' },
];
const original = name => 'data:image/png;base64,' + execFileSync('git', ['show', `${BASE_REV}:${HAT}${name}`], { cwd: ROOT }).toString('base64');

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, 'docs/tools/clothing-species-fit/headband-spline-fit.js'), 'utf8') });
  const names = [...new Set([...ROTATE, ...HELMS.flatMap(h => [h.band, h.curve, `replica_bzabag's_helm-cap_${h.suffix}.png`])])];
  const sources = Object.fromEntries(names.map(name => [name, original(name)]));
  const output = await page.evaluate(async ({ sources, ROTATE, SEAT, FROM, HELMS, DEGREES, HEAD_DROP }) => {
    const spline = window.ClothingHeadbandSpline;
    const images = {};
    for (const [name, url] of Object.entries(sources)) { const img = new Image(); img.src = url; await img.decode(); images[name] = img; }
    const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
    const pixels = canvas => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const draw = img => { const c = canvasOf(img.width, img.height); c.getContext('2d').drawImage(img, 0, 0); return c; };
    const toCanvas = (data, w, h) => { const c = canvasOf(w, h); c.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0); return c; };
    const bounds = ({ data, width, height }) => {
      let x0 = width, y0 = height, x1 = 0, y1 = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] >= 64) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      return { x0, y0, x1, y1 };
    };
    const out = {}, rotated = {};
    for (const name of ROTATE) {
      const from = FROM[name], seat = SEAT[from ? from.seat : name.split('_behind')[0]];
      const img = images[from ? from.source : name], b = bounds(pixels(draw(img)));
      const px = (b.x0 + b.x1) / 2, py = (b.y0 + b.y1) / 2 + HEAD_DROP;
      const c = canvasOf(img.width, img.height), ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.translate(px + seat.x + (from?.x || 0), py + seat.y); ctx.scale(seat.sx, 1);
      ctx.rotate(DEGREES * Math.PI / 180); ctx.translate(-px, -py); ctx.drawImage(img, 0, 0);
      rotated[name] = c; out[name] = c.toDataURL();
    }
    for (const helm of HELMS) {
      const bandData = pixels(draw(images[helm.band])), capData = pixels(draw(images[`replica_bzabag's_helm-cap_${helm.suffix}.png`]));
      const { width: w, height: h } = bandData;
      const source = spline.trace(bandData.data, w, h), curve = spline.trace(pixels(rotated[helm.curve]).data, w, h);
      // The band's ends stay where the cap's edge already is; between them it follows one clean parabola with the rear
      // headband's sag (a traced profile carries every wobble of its art into the ink).
      const chord = (nodes, i) => nodes[0].y + (nodes[6].y - nodes[0].y) * (nodes[i].x - nodes[0].x) / (nodes[6].x - nodes[0].x);
      const sag = Math.max(...curve.map((p, i) => p.y - chord(curve, i)));
      const target = source.map((p, i) => {
        const t = (p.x - source[0].x) / (source[6].x - source[0].x);
        return { x: p.x, y: chord(source, i) + sag * 4 * t * (1 - t) };
      });
      // The band moves by spline.warp's column-shift mapping, sampled bilinearly so its ink stays smooth.
      const clamp01 = v => Math.max(0, Math.min(1, v));
      const along = (nodes, x) => {
        const u = x / (w - 1);
        let i = 0; while (i < spline.NODES - 2 && u > source[i + 1].x) i++;
        return spline.curveAt(nodes, i + clamp01((u - source[i].x) / (source[i + 1].x - source[i].x))).y * (h - 1);
      };
      const band = new Uint8ClampedArray(bandData.data.length);
      for (let x = 0; x < w; x++) {
        const shift = along(target, x) - along(source, x);
        for (let y = 0; y < h; y++) {
          const sy = y - shift;
          if (sy < 0 || sy > h - 1) continue;
          const a = Math.floor(sy), b = Math.min(h - 1, a + 1), f = sy - a;
          const pa = (a * w + x) * 4, pb = (b * w + x) * 4, alpha = bandData.data[pa + 3] * (1 - f) + bandData.data[pb + 3] * f;
          const dst = (y * w + x) * 4; band[dst + 3] = alpha;
          if (alpha) for (let c = 0; c < 3; c++) band[dst + c] = (bandData.data[pa + c] * bandData.data[pa + 3] * (1 - f) + bandData.data[pb + c] * bandData.data[pb + 3] * f) / alpha;
        }
      }
      // The cap is never warped: its crown and outline stay pixel for pixel. Inside the band's span only its dark front-view
      // underside is replaced, by carrying the cloth down to the band line (the band's own ink covers the edge).
      const cap = new Uint8ClampedArray(capData.data);
      const lit = i => cap[i + 3] > 200 && cap[i] * .299 + cap[i + 1] * .587 + cap[i + 2] * .114 > 85;
      const columns = [];
      for (let x = Math.ceil(source[0].x * (w - 1)); x <= Math.floor(source[6].x * (w - 1)); x++) {
        let first = 0; while (first < h && !lit((first * w + x) * 4)) first++;
        if (first >= h) continue; // Only ink or nothing in this column.
        let last = first; while (last + 1 < h && lit(((last + 1) * w + x) * 4)) last++;
        const split = Math.max(first, last - 2), at = (split * w + x) * 4;
        columns.push({ x, split, rgb: [cap[at], cap[at + 1], cap[at + 2]] });
      }
      columns.forEach((column, n) => {
        const near = columns.slice(Math.max(0, n - 6), n + 7); // Averaged across neighbours so the extended cloth has no streaks.
        const cloth = [0, 1, 2].map(c => near.reduce((sum, other) => sum + other.rgb[c], 0) / near.length);
        const edge = Math.round(along(target, column.x));
        for (let y = column.split + 1; y < h; y++) {
          const dst = (y * w + column.x) * 4;
          if (y <= edge) { cap.set(cloth, dst); cap[dst + 3] = 255; } else cap[dst + 3] = 0;
        }
      });
      // Repaint in the faceguard's teal (the metal recolour's source colour), keeping the shading and black ink.
      let brightest = 1;
      const luma = i => band[i] * .299 + band[i + 1] * .587 + band[i + 2] * .114;
      for (let i = 0; i < band.length; i += 4) if (band[i + 3] > 250) brightest = Math.max(brightest, luma(i));
      for (let i = 0; i < band.length; i += 4) {
        const k = Math.min(1, luma(i) / brightest * 1.08);
        band[i] = Math.round(0x4f * k); band[i + 1] = Math.round(0x6f * k); band[i + 2] = Math.round(0x6c * k);
      }
      out[`replica_bzabag's_helm-cap_${helm.suffix}_behind.png`] = toCanvas(cap, w, h).toDataURL();
      out[`replica_bzabag's_helm-band_${helm.suffix}_behind.png`] = toCanvas(band, w, h).toDataURL();
    }
    return out;
  }, { sources, ROTATE, SEAT, FROM, HELMS, DEGREES, HEAD_DROP });
  for (const [name, url] of Object.entries(output)) fs.writeFileSync(path.join(ROOT, HAT, name), Buffer.from(url.split(',')[1], 'base64'));
  await browser.close();
  console.log('Baked', Object.keys(output).length, 'PNGs');
})();
