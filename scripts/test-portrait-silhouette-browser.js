#!/usr/bin/env node
'use strict';

// png-plane-avatar.js draws each avatar's rear face as a black silhouette of the portrait. It used to do that with
// getImageData + a JS loop zeroing r/g/b + putImageData on every portrait refresh; it is now one source-in
// composite. Real Chromium canvas pixels: the result must equal the old loop for every alpha level, with and
// without the horizontal flip. Needs Playwright + Chromium.
//   node scripts/test-portrait-silhouette-browser.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  try { process.env.NODE_PATH = '/opt/node22/lib/node_modules'; require('module').Module._initPaths(); ({ chromium } = require('playwright')); } catch (error) {
    console.log('SKIP portrait silhouette browser check: playwright is not installed');
    process.exit(0);
  }
}
const docs = path.resolve(__dirname, '..', 'docs');
const executablePath = fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined;
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/blank.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>s</title><body></body>'); return; }
  const file = path.resolve(docs, '.' + url);
  if (!file.startsWith(docs + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': path.extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

server.listen(0, '127.0.0.1', async () => {
  let browser;
  try {
    browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error.message || error)));
    await page.goto(`http://127.0.0.1:${server.address().port}/blank.html`);
    await page.addScriptTag({ url: `http://127.0.0.1:${server.address().port}/js/png-plane-avatar.js` });
    const result = await page.evaluate(() => {
      const make = (w, h) => {
        const source = document.createElement('canvas'); source.width = w; source.height = h;
        const ctx = source.getContext('2d', { willReadFrequently: true });
        const image = ctx.createImageData(w, h);
        for (let i = 0; i < w * h; i++) image.data.set([(i * 37) & 255, (i * 91) & 255, (i * 13) & 255, i % 256], i * 4); // Every alpha level, varied colour.
        ctx.putImageData(image, 0, 0);
        return source;
      };
      const out = {};
      for (const flipX of [false, true]) {
        const source = make(64, 48);
        const got = PNGPlaneAvatar.makeVariantCanvas(source, { flipX, blackSilhouette: true });
        // The previous implementation, verbatim, on the plain flipped variant.
        const reference = PNGPlaneAvatar.makeVariantCanvas(source, { flipX });
        const rctx = reference.getContext('2d', { willReadFrequently: true });
        const data = rctx.getImageData(0, 0, reference.width, reference.height);
        for (let i = 0; i < data.data.length; i += 4) { data.data[i] = 0; data.data[i + 1] = 0; data.data[i + 2] = 0; }
        rctx.putImageData(data, 0, 0);
        const a = got.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, got.width, got.height).data;
        const b = rctx.getImageData(0, 0, reference.width, reference.height).data;
        let differing = 0, coloured = 0, alphaMismatch = 0;
        for (let i = 0; i < a.length; i += 4) {
          if (a[i] || a[i + 1] || a[i + 2]) coloured++;
          if (a[i + 3] !== b[i + 3]) alphaMismatch++;
          if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) differing++;
        }
        out[flipX ? 'flipped' : 'plain'] = { differing, coloured, alphaMismatch, pixels: a.length / 4 };
      }
      // A same-size redraw into an existing canvas (the periodic refresh path) must also come out black, not accumulate.
      const target = document.createElement('canvas');
      const source = make(32, 32);
      PNGPlaneAvatar.drawVariantCanvas(target, source, { blackSilhouette: true });
      const second = make(32, 32); second.getContext('2d').clearRect(0, 0, 16, 32);
      PNGPlaneAvatar.drawVariantCanvas(target, second, { blackSilhouette: true });
      const t = target.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, 32, 32).data;
      out.redraw = { clearedLeftHalf: Array.from({ length: 16 }, (_, x) => t[x * 4 + 3]).every(v => v === 0), allBlack: Array.from(t).every((v, i) => i % 4 === 3 || v === 0), compositeReset: target.getContext('2d').globalCompositeOperation };
      return out;
    });
    for (const key of ['plain', 'flipped']) {
      assert.equal(result[key].differing, 0, `${key}: silhouette differs from the per-pixel loop in ${result[key].differing} of ${result[key].pixels} pixels`);
      assert.equal(result[key].coloured, 0, `${key}: no colour survives`);
    }
    assert.ok(result.redraw.clearedLeftHalf && result.redraw.allBlack, 'same-size redraw is clean: ' + JSON.stringify(result.redraw));
    assert.equal(result.redraw.compositeReset, 'source-over', 'the composite mode is restored for later draws');
    assert.deepEqual(errors, [], errors.join(' | '));
    console.log('Portrait silhouette composite equals the per-pixel loop (plain, flipped, redraw)');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
    server.close();
  }
});
