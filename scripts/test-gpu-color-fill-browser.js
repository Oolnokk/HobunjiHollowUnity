#!/usr/bin/env node
'use strict';

// Real WebGL2 pixels for js/gpu-color-fill.js against ColorFill on the game's own animal sprites and base masks:
// masked, hue-keyed, authored-reference and brightest-pixel (automatic) references, image and canvas sources,
// texture reuse on a repeat fill, and the refusal paths. Needs Playwright + Chromium (software GL is fine here:
// the test opts in with configure({ allowSoftware: true }); production refuses software GL).
//   node scripts/test-gpu-color-fill-browser.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); } catch (_) {
  try { process.env.NODE_PATH = '/opt/node22/lib/node_modules'; require('module').Module._initPaths(); ({ chromium } = require('playwright')); } catch (error) {
    console.log('SKIP gpu-color-fill browser parity: playwright is not installed');
    process.exit(0);
  }
}
const docs = path.resolve(__dirname, '..', 'docs');
const executablePath = fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined;

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/blank.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>gpu</title><body></body>'); return; }
  const file = path.resolve(docs, '.' + url);
  if (!file.startsWith(docs + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  const types = { '.json': 'application/json', '.png': 'image/png', '.js': 'text/javascript' };
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' });
  fs.createReadStream(file).pipe(res);
});

const GREHLR_KEY = { hex: '#99BF99', hueTolerance: 15, minSaturationRatio: 0.6, minValue: 0.12 };
const CASES = [
  { name: 'gar-wolf idle, base mask + authored reference', url: 'assets/creaturesprites/gar-wolf_idle.png', maskKind: 'gar-wolf', frame: 'idle', ref: '#565047', color: '#B35A3A' },
  { name: 'gar-wolf run2, base mask + brightest-pixel reference', url: 'assets/creaturesprites/gar-wolf_run2.png', maskKind: 'gar-wolf', frame: 'run2', ref: null, color: '#6A8F4C' },
  { name: 'dabinggi-hound idle, base mask + authored reference', url: 'assets/creaturesprites/dabinggi-hound_idle.png', maskKind: 'dabinggi-hound', frame: 'idle', ref: '#585E5D', color: '#D8C27A' },
  { name: 'grehlr idle, hue key + authored reference', url: 'assets/creaturesprites/grehlr_idle.png', key: GREHLR_KEY, ref: '#99BF99', color: '#C25B8A' },
  { name: 'grehlr run2, hue key + brightest-pixel reference', url: 'assets/creaturesprites/grehlr_run2.png', key: GREHLR_KEY, ref: null, color: '#3B6FC2' },
  { name: 'gar-wolf idle, whole sprite + brightest-pixel reference', url: 'assets/creaturesprites/gar-wolf_idle.png', ref: null, color: '#C9A227' },
];

server.listen(0, '127.0.0.1', async () => {
  const base = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({ executablePath, args: ['--no-sandbox', '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error.message || error)));
    await page.goto(base + '/blank.html');
    await page.addScriptTag({ url: base + '/js/color-fill.js' });
    await page.addScriptTag({ url: base + '/js/gpu-color-fill.js' });

    // Production refuses software GL (it is slower than the pixel worker) before anything else happens.
    const refusal = await page.evaluate(() => ({ available: GpuColorFill.isAvailable(), status: GpuColorFill.status() }));
    if (refusal.available) console.log('note: this Chromium reports hardware WebGL2; the software-refusal check is not applicable');
    else assert.match(refusal.status.unavailableReason || '', /hardware WebGL2|WebGL2 unavailable/, 'software GL refused without the opt-in: ' + JSON.stringify(refusal.status));
    await page.evaluate(() => GpuColorFill.configure({ allowSoftware: true, reset: true }));
    const ready = await page.evaluate(() => ({ available: GpuColorFill.isAvailable(), status: GpuColorFill.status() }));
    if (!ready.available) { console.log('SKIP gpu-color-fill browser parity: no WebGL2 in this Chromium: ' + JSON.stringify(ready.status.unavailableReason)); process.exit(0); }
    assert.equal(ready.status.selfTestPassed, true, 'start-up parity check passed: ' + JSON.stringify(ready.status));

    for (const c of CASES) {
      const r = await page.evaluate(async c => {
        const load = u => new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = () => rej(new Error('load ' + u)); i.src = u; });
        const img = await load('/' + c.url);
        const w = img.naturalWidth, h = img.naturalHeight;
        let mask = null;
        if (c.maskKind) {
          const enc = (await (await fetch('/config/creature-base-masks.json')).json())[c.maskKind][c.frame];
          if (enc.width !== w || enc.height !== h) return { skipped: `mask ${enc.width}x${enc.height} != sprite ${w}x${h}` };
          mask = new Uint8Array(w * h);
          for (let i = 0; i + 1 < enc.runs.length; i += 2) mask.fill(1, enc.runs[i], enc.runs[i] + enc.runs[i + 1]);
        }
        const rgb = [1, 3, 5].map(i => parseInt(c.color.slice(i, i + 2), 16));
        // The pixel path exactly as paintRecolor runs it, minus the worker hop (identical arithmetic).
        const cpuCanvas = document.createElement('canvas'); cpuCanvas.width = w; cpuCanvas.height = h;
        const ctx = cpuCanvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, w, h);
        const flags = c.key ? ColorFill.sourceKeyMask(data.data, c.key) : mask;
        let shadeReference = null;
        if (c.ref) {
          const n = parseInt(c.ref.slice(1), 16);
          const v = Math.max(1 / 255, ColorFill.relativeLuminance((n >> 16) & 255, (n >> 8) & 255, n & 255));
          shadeReference = { baseValue: v, peakLuminance: v, count: 0, referenceHex: c.ref, config: ColorFill.shadeFillConfig() };
        }
        ColorFill.shadeFillPixels(data.data, rgb, { applyMask: flags, sampleMask: flags, shadeReference });
        ctx.putImageData(data, 0, 0);
        const want = ctx.getImageData(0, 0, w, h).data;
        const options = { mask: c.key ? null : mask, sourceKey: c.key || null, sourceReferenceHex: c.ref };
        const before = GpuColorFill.status();
        const out = GpuColorFill.shadeFill(img, rgb, options);
        if (!out) return { failed: GpuColorFill.status() };
        const got = out.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
        let opaque = 0, opaqueWrong = 0, translucent = 0, translucentWrong = 0, transparentWrong = 0;
        for (let i = 0; i < want.length; i += 4) {
          const a = want[i + 3];
          if (got[i + 3] !== a) { transparentWrong++; continue; }
          if (a === 255) { opaque++; if (got[i] !== want[i] || got[i + 1] !== want[i + 1] || got[i + 2] !== want[i + 2]) opaqueWrong++; }
          else if (a === 0) { if (got[i] || got[i + 1] || got[i + 2]) transparentWrong++; }
          else {
            translucent++;
            for (let k = 0; k < 3; k++) if (Math.abs(Math.round(got[i + k] * a / 255) - Math.round(want[i + k] * a / 255)) > 1) { translucentWrong++; break; }
          }
        }
        const again = GpuColorFill.shadeFill(img, rgb, options); // Same sprite, same mask: textures are reused.
        const after = GpuColorFill.status();
        return { w, h, opaque, opaqueWrong, translucent, translucentWrong, transparentWrong, repeatOk: !!again, sourceHits: after.sourceHits - before.sourceHits, maskHits: after.maskHits - before.maskHits, sameSize: out.width === w && out.height === h };
      }, c);
      if (r.skipped) { console.log('  skip ' + c.name + ': ' + r.skipped); continue; }
      assert.ok(!r.failed, c.name + ' fell back to the CPU path: ' + JSON.stringify(r.failed));
      assert.equal(r.opaqueWrong, 0, `${c.name}: ${r.opaqueWrong} of ${r.opaque} opaque pixels differ from ColorFill`);
      assert.equal(r.transparentWrong, 0, `${c.name}: alpha / transparent pixels differ`);
      assert.ok(r.translucentWrong <= Math.max(2, r.translucent * 0.0005), `${c.name}: ${r.translucentWrong} of ${r.translucent} translucent pixels beyond one premultiplied level`);
      assert.ok(r.repeatOk && r.sameSize && r.sourceHits >= 1, `${c.name}: repeat fill reuses the uploaded sprite (${JSON.stringify(r)})`);
      console.log(`  ok ${c.name}: ${r.opaque} opaque pixels exact, ${r.translucent} translucent within 1 level`);
    }

    // Canvas sources (item icons, composed layers) and tiny / refused inputs.
    const misc = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 4; c.height = 2;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#99BF99'; ctx.fillRect(0, 0, 4, 2);
      const fromCanvas = GpuColorFill.shadeFill(c, [200, 50, 50], {});
      const px = fromCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, 4, 2).data;
      const empty = document.createElement('canvas'); empty.width = 0; empty.height = 0;
      const tooBig = document.createElement('canvas'); tooBig.width = 70000; tooBig.height = 1;
      const wrongMask = GpuColorFill.shadeFill(c, [1, 2, 3], { mask: new Uint8Array(3) });
      return { px: Array.from(px.slice(0, 4)), empty: GpuColorFill.shadeFill(empty, [1, 2, 3], {}), tooBig: GpuColorFill.shadeFill(tooBig, [1, 2, 3], {}), wrongMask, status: GpuColorFill.status() };
    });
    assert.deepEqual(misc.px, [200, 50, 50, 255], 'a canvas of the reference colour becomes exactly the target');
    assert.equal(misc.empty, null, 'an empty canvas is declined, not an error');
    assert.equal(misc.tooBig, null, 'an unsupported size is declined');
    assert.equal(misc.wrongMask, null, 'a mask of the wrong size is declined');
    assert.equal(misc.status.state, 'ready', 'declined inputs do not disable the GPU path');

    // A/B switch and release.
    const off = await page.evaluate(() => { GpuColorFill.configure({ enabled: false, reset: true }); const c = document.createElement('canvas'); c.width = c.height = 2; const r = GpuColorFill.shadeFill(c, [1, 2, 3], {}); const s = GpuColorFill.status(); GpuColorFill.configure({ enabled: true, reset: true }); return { r, state: s.state, reason: s.unavailableReason }; });
    assert.equal(off.r, null, 'disabled path returns null so callers use the pixel worker');
    assert.match(off.reason, /disabled/);
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('GPU colour fill browser parity passed');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
    server.close();
  }
});
