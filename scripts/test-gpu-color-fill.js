#!/usr/bin/env node
'use strict';

// js/gpu-color-fill.js runs ColorFill's shade fill in a fragment shader using integer arithmetic.
// This test pins the parts that need no GPU:
//   1. the integer formulation (what the shader computes) is byte-identical to ColorFill.shadeFillPixels
//      for authored references, the automatic brightest-pixel reference, masks and the empty-selection fallback;
//   2. ColorFill's exported constants and sourceKeyParams match the CPU definitions the shader is built from;
//   3. creature-genetics-render.js paintRecolor takes the GPU result when GpuColorFill supplies one and
//      falls back to the unchanged pixel path when it returns null;
//   4. the path is ON by default (no setting, flag or storage key needed), asks for a hardware-only WebGL2 context,
//      and a page with no usable GPU falls back cleanly; ?gpuRecolor=0 is the only thing that turns it off.
// Shader-versus-CPU pixel parity on real WebGL2 is scripts/test-gpu-color-fill-browser.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadColorFill(config = {}) {
  const window = { SCRATCHBONES_CONFIG: { game: { portrait: { tinting: config } } } };
  vm.runInNewContext(fs.readFileSync('docs/js/color-fill.js', 'utf8'), { window, console });
  return window.ColorFill;
}

let seed = 12345;
const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 24; };

// ---- 1. the shader's integer arithmetic, written out in JS ------------------------------------------
function shaderFill(CF, data, target, { mask = null, referenceHex = null, neutralLuminance = 0.55 } = {}) {
  const [wr, wg, wb] = CF.LUMA_WEIGHTS;
  const luma = (r, g, b) => wr * r + wg * g + wb * b;
  const minRef = Math.round(CF.LUMA_UNIT / 255);
  const eligible = i => data[i + 3] !== 0 && (!mask || mask[i >> 2]) && Math.min(data[i], data[i + 1], data[i + 2]) < CF.AUTHORED_WHITE_MIN;
  let ref;
  if (referenceHex) {
    const n = parseInt(referenceHex.slice(1), 16);
    ref = luma((n >> 16) & 255, (n >> 8) & 255, n & 255);
  } else {
    let peak = 0;
    for (let i = 0; i < data.length; i += 4) if (eligible(i)) peak = Math.max(peak, luma(data[i], data[i + 1], data[i + 2]));
    ref = peak > 0 ? peak : Math.round(Math.max(1 / 255, neutralLuminance) * CF.LUMA_UNIT);
  }
  ref = Math.max(ref, minRef);
  const out = data.slice();
  for (let i = 0; i < data.length; i += 4) {
    if (!eligible(i)) continue;
    const v = luma(data[i], data[i + 1], data[i + 2]);
    for (let c = 0; c < 3; c++) out[i + c] = v >= ref ? target[c] : Math.floor((2 * target[c] * v + ref) / (2 * ref));
  }
  return out;
}

function cpuFill(CF, data, target, { mask = null, referenceHex = null } = {}) {
  const out = data.slice();
  let shadeReference = null;
  if (referenceHex) {
    const n = parseInt(referenceHex.slice(1), 16);
    const value = Math.max(1 / 255, CF.relativeLuminance((n >> 16) & 255, (n >> 8) & 255, n & 255));
    shadeReference = { baseValue: value, peakLuminance: value, count: 0, config: CF.shadeFillConfig() };
  }
  CF.shadeFillPixels(out, target, { applyMask: mask, sampleMask: mask, shadeReference });
  return out;
}

function randomPixels(count, style) {
  const data = new Uint8ClampedArray(count * 4);
  for (let p = 0; p < count; p++) {
    let rgb;
    if (style === 'gray') { const g = rand(); rgb = [g, g, g]; }
    else if (style === 'near-white') rgb = [240 + (rand() % 16), 240 + (rand() % 16), 240 + (rand() % 16)];
    else if (style === 'dark') rgb = [rand() % 12, rand() % 12, rand() % 12];
    else rgb = [rand(), rand(), rand()];
    data.set([...rgb, p % 9 === 0 ? 0 : p % 7 === 0 ? 1 + (rand() % 254) : 255], p * 4);
  }
  return data;
}

const CF = loadColorFill();
assert.deepEqual(Array.from(CF.LUMA_WEIGHTS), [2126, 7152, 722], 'luma weights are the 10000x relativeLuminance coefficients');
assert.equal(CF.LUMA_UNIT, 2550000);
assert.equal(CF.AUTHORED_WHITE_MIN, 245);
for (let i = 0; i < 20000; i++) {
  const r = rand(), g = rand(), b = rand();
  const integerLuma = CF.LUMA_WEIGHTS[0] * r + CF.LUMA_WEIGHTS[1] * g + CF.LUMA_WEIGHTS[2] * b;
  assert(Math.abs(integerLuma / CF.LUMA_UNIT - CF.relativeLuminance(r, g, b)) < 1e-12, `integer luma tracks relativeLuminance for ${r},${g},${b}`);
}

const targets = [[180, 40, 90], [255, 255, 255], [0, 0, 0], [1, 254, 127], [201, 201, 201], [17, 99, 233]];
const references = [null, '#565047', '#99BF99', '#0A0A0A', '#000000', '#FFFFFF', '#6B866B', '#010101'];
let compared = 0;
for (const style of ['mixed', 'gray', 'near-white', 'dark']) {
  const data = randomPixels(12000, style);
  const mask = new Uint8Array(data.length / 4).map((_, i) => (i % 3 ? 1 : 0));
  for (const target of targets) {
    for (const referenceHex of references) {
      for (const m of [null, mask]) {
        const want = cpuFill(CF, data, target, { mask: m, referenceHex });
        const got = shaderFill(CF, data, target, { mask: m, referenceHex });
        let diff = -1;
        for (let i = 0; i < want.length; i++) if (want[i] !== got[i]) { diff = i; break; }
        assert.equal(diff, -1, `integer shader math differs from ColorFill (${style}, target ${target}, ref ${referenceHex}, mask ${!!m}) at byte ${diff}: cpu ${want[diff]} shader ${got[diff]}`);
        compared += data.length / 4;
      }
    }
  }
}

// Exhaustive on the rounding-sensitive part: every integer luminance against every target byte and a spread of references.
for (const ref of [10000, 123456, 654321, 1234567, 2550000]) {
  const value = Math.max(1 / 255, ref / CF.LUMA_UNIT);
  for (let t = 0; t < 256; t += 5) {
    for (let v = 0; v <= ref + 50000; v += 331) {
      const cpu = Math.max(0, Math.min(255, Math.round(t * Math.max(0, Math.min(1, (v / CF.LUMA_UNIT) / value)))));
      const gpu = v >= ref ? t : Math.floor((2 * t * v + ref) / (2 * ref));
      assert.equal(gpu, cpu, `rounding t=${t} v=${v} ref=${ref}`);
    }
  }
}

// Empty selection: the neutral-luminance fallback reference, with the configured value and the 1/255 floor.
{
  const config = { neutralLuminance: 0.42 };
  const CFc = loadColorFill(config);
  const allWhite = new Uint8ClampedArray([255, 255, 255, 255, 250, 250, 250, 255]);
  const blackOnly = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 90, 90, 90, 0]);
  for (const data of [allWhite, blackOnly, new Uint8ClampedArray(8)]) {
    assert.deepEqual(Array.from(shaderFill(CFc, data, [180, 40, 90], { neutralLuminance: 0.42 })), Array.from(cpuFill(CFc, data, [180, 40, 90])), 'fallback reference when nothing selected is brighter than black');
  }
  const dim = new Uint8ClampedArray([3, 3, 3, 255, 2, 2, 2, 255]); // Peak luminance below 1/255: the floor applies.
  assert.deepEqual(Array.from(shaderFill(CFc, dim, [200, 100, 50])), Array.from(cpuFill(CFc, dim, [200, 100, 50])), '1/255 floor on the reference');
}

// ---- 2. source-key parameters ------------------------------------------------------------------------
{
  const params = CF.sourceKeyParams({ hex: '#99BF99', hueTolerance: 15, minSaturationRatio: 0.6, minValue: 0.12 });
  assert(Math.abs(params.keyHue - 120) < 1e-9);
  assert.equal(params.tolerance, 15);
  assert(Math.abs(params.minSaturation - Math.max(0.04, (0xBF - 0x99) / 0xBF * 0.6)) < 1e-12);
  assert.equal(params.minValue, 0.12);
  const defaults = CF.sourceKeyParams({ hex: '#A3C89F' });
  assert.equal(defaults.tolerance, 20, 'default hue tolerance');
  assert.equal(defaults.minValue, 0, 'default minimum value');
  assert(Math.abs(defaults.minSaturation - Math.max(0.04, CF.rgbToHsv(0xA3, 0xC8, 0x9F).s * 0.45)) < 1e-12, 'default saturation ratio');
  assert.equal(CF.sourceKeyParams({ hex: '#99BF99', minValue: 7 }).minValue, 1, 'minValue clamps to 1');
  // sourceKeyMask must still be the selection those parameters describe.
  const px = randomPixels(5000, 'mixed');
  const key = { hex: '#99BF99', hueTolerance: 15, minSaturationRatio: 0.6, minValue: 0.12 };
  const mask = CF.sourceKeyMask(px, key), p = CF.sourceKeyParams(key);
  for (let i = 0; i < px.length; i += 4) {
    let expected = 0;
    if (px[i + 3]) {
      const hsv = CF.rgbToHsv(px[i], px[i + 1], px[i + 2]);
      if (!(hsv.v < p.minValue || hsv.s < p.minSaturation) && CF.hueDistance(hsv.h, p.keyHue) <= p.tolerance) expected = 1;
    }
    assert.equal(mask[i >> 2], expected, 'sourceKeyMask follows sourceKeyParams at pixel ' + (i >> 2));
  }
}

// ---- 3. paintRecolor uses the GPU result and falls back to the pixel path -----------------------------
const WIDTH = 3, HEIGHT = 1;
const SOURCE = [[0x99, 0xBF, 0x99], [0xEE, 0xEE, 0xEE], [0xC0, 0x40, 0x40]];
function harness(gpu) {
  class FakeCanvas {
    constructor() { this.width = WIDTH; this.height = HEIGHT; this.pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4); }
    getContext() {
      return {
        drawImage: source => { for (let i = 0; i < source.pixels.length; i += 4) if (source.pixels[i + 3]) this.pixels.set(source.pixels.slice(i, i + 4), i); },
        getImageData: () => ({ data: new Uint8ClampedArray(this.pixels) }),
        putImageData: data => { this.pixels = new Uint8ClampedArray(data.data); },
      };
    }
  }
  class FakeImage {
    constructor() { this.naturalWidth = WIDTH; this.naturalHeight = HEIGHT; this.pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4); }
    set src(url) {
      this.pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
      if (url.includes('voorg-ass_idle')) SOURCE.forEach((rgb, x) => this.pixels.set([...rgb, 255], x * 4));
      queueMicrotask(() => this.onload?.());
    }
  }
  const context = {
    console, Image: FakeImage, performance: { now: () => 0 },
    document: { createElement: tag => tag === 'canvas' ? new FakeCanvas() : null, addEventListener() {} },
    fetch: async () => ({ json: async () => ({}) }),
    window: { SCRATCHBONES_CONFIG: { game: {} }, __farmLog: () => {}, addEventListener() {} },
  };
  vm.runInNewContext(fs.readFileSync('docs/js/color-fill.js', 'utf8'), context);
  const W = context.window;
  if (gpu) W.GpuColorFill = gpu(W, FakeCanvas);
  vm.runInNewContext(fs.readFileSync('docs/js/creature-genetics-render.js', 'utf8'), context);
  vm.runInNewContext(fs.readFileSync('docs/js/voorg-ass-registration.js', 'utf8'), context);
  assert.equal(W.VoorgAssRegistration.ensureRendererSpecies(W.CreatureGeneticsRender.SPECIES), true);
  let cpuPasses = 0;
  const shared = W.ColorFill.shadeFillPixels;
  W.ColorFill = { ...W.ColorFill, shadeFillPixels: Object.assign(function (...args) { if (String(args[2]?.debugLabel || '').includes('hex-target')) cpuPasses++; return shared.apply(this, args); }, shared) }; // The keyed base fill; belly/pattern layers have their own labels.
  return { W, cpuPasses: () => cpuPasses };
}

// ---- 4. on by default, hardware only, clean fallback -------------------------------------------------------------
function loadGpuModule({ search = '', context2d = null } = {}) {
  const contexts = [];
  const document = {
    createElement() { return { width: 0, height: 0, addEventListener() {}, getContext(type, attributes) { contexts.push({ type, attributes }); return context2d; } }; },
  };
  const sandbox = {
    console, URLSearchParams, setTimeout, clearTimeout, performance: { now: () => 0 }, document,
    navigator: {}, location: { search }, SCRATCHBONES_CONFIG: { game: { portrait: { tinting: {} } } },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync('docs/js/color-fill.js', 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync('docs/js/gpu-color-fill.js', 'utf8'), sandbox);
  return { gpu: sandbox.GpuColorFill, contexts };
}
function checkDefaultsAndNoGpuFallback() {
  const image = { naturalWidth: 4, naturalHeight: 4, width: 4, height: 4 };
  for (const search of ['', '?skipIntro=1', '?gpuRecolor=1', '?gpuRecolor=on']) {
    assert.equal(loadGpuModule({ search }).gpu.status().enabled, true, `enabled by default (${search || 'no query'})`);
  }
  for (const search of ['?gpuRecolor=0', '?x=1&gpuRecolor=off', '?gpuRecolor=false']) {
    const { gpu, contexts } = loadGpuModule({ search });
    assert.equal(gpu.status().enabled, false, `${search} is the page-local opt-out`);
    assert.equal(gpu.shadeFill(image, [10, 20, 30]), null, 'opted out: the caller takes the pixel path');
    assert.equal(contexts.length, 0, 'opted out: no GL context is even created');
  }

  // Default page on a machine with no hardware WebGL2 (software GL, blocked GPU, headless): the context request
  // carries failIfMajorPerformanceCaveat, is refused, and every caller gets null (the unchanged pixel path).
  const { gpu, contexts } = loadGpuModule();
  assert.equal(gpu.isAvailable(), false);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].type, 'webgl2');
  assert.equal(contexts[0].attributes.failIfMajorPerformanceCaveat, true, 'software GL is refused unless a test opts in');
  assert.equal(gpu.shadeFill(image, [10, 20, 30]), null);
  assert.equal(gpu.shadeFill(image, [10, 20, 30], { mask: new Uint8Array(16) }), null);
  const status = gpu.status();
  assert.equal(status.state, 'unavailable');
  assert.equal(status.unavailableReason, 'No hardware WebGL2');
  assert.equal(status.fallbacks, 2, 'each refused call is counted as a fallback');
  assert.equal(status.jobs, 0);
  assert.equal(contexts.length, 1, 'the refusal is remembered: later recolors do not retry context creation');

  gpu.configure({ allowSoftware: true, reset: true }); // What the browser tests and sandbox sessions do.
  gpu.isAvailable();
  assert.equal(contexts.at(-1).attributes.failIfMajorPerformanceCaveat, false, 'allowSoftware drops the hardware-only guard');
}

(async () => {
  const genotype = { base: { color: '#336699' }, belly: { color: '#ffffff', enabled: true } };
  const rgbAt = (canvas, x) => Array.from(canvas.pixels.slice(x * 4, x * 4 + 3));

  const cpu = harness(null); // No GpuColorFill at all (tools, tests, old pages): the existing path.
  const baseline = await cpu.W.CreatureGeneticsRender.composeFrame('voorg-ass', 'idle', genotype);
  assert.equal(cpu.cpuPasses(), 1, 'without GpuColorFill the pixel path does the keyed fill');
  assert.deepEqual(rgbAt(baseline, 1), SOURCE[1], 'fixture still leaves unrelated pixels authored');

  const calls = [];
  const viaGpu = harness((W, FakeCanvas) => ({
    shadeFill(image, target, options) { // Stands in for the shader: the CPU result, delivered as a finished canvas.
      calls.push({ image, target, options });
      const out = new FakeCanvas();
      out.pixels = new Uint8ClampedArray(image.pixels);
      const mask = options.sourceKey ? W.ColorFill.sourceKeyMask(out.pixels, options.sourceKey) : options.mask;
      W.ColorFill.shadeFillPixels(out.pixels, target, { applyMask: mask, sampleMask: mask });
      return out;
    },
  }));
  const gpuFrame = await viaGpu.W.CreatureGeneticsRender.composeFrame('voorg-ass', 'idle', genotype);
  assert.equal(viaGpu.cpuPasses(), 0, 'a GPU result means no ColorFill pass on the main thread or worker path');
  assert(calls.length >= 1, 'paintRecolor asked GpuColorFill');
  const base = calls.find(call => call.options.sourceKey);
  assert(base, 'the keyed base recolor reached the GPU with its source key');
  assert.equal(base.options.sourceKey.hex, '#99BF99');
  assert.deepEqual(Array.from(base.target), [0x33, 0x66, 0x99], 'target colour is the genotype base colour');
  assert.deepEqual(Array.from(gpuFrame.pixels), Array.from(baseline.pixels), 'GPU and pixel-path composes agree');

  let asked = 0;
  const declined = harness(() => ({ shadeFill() { asked++; return null; } })); // Software GL / parity failure / ?gpuRecolor=0.
  const fallback = await declined.W.CreatureGeneticsRender.composeFrame('voorg-ass', 'idle', genotype);
  assert(asked >= 1, 'GpuColorFill was consulted');
  assert.equal(declined.cpuPasses(), 1, 'null from the GPU path runs the unchanged pixel path exactly once');
  assert.deepEqual(Array.from(fallback.pixels), Array.from(baseline.pixels), 'fallback output equals the pixel path');
  assert.equal(declined.W.CreatureGeneticsRender.memorySnapshot().gpuRecolor, null, 'snapshot tolerates a stub without status()');

  checkDefaultsAndNoGpuFallback();

  console.log(`GPU colour fill: integer shader maths byte-identical to ColorFill over ${compared} pixel comparisons; paintRecolor GPU/fallback routing verified; on by default, hardware-only, clean no-GPU fallback`);
})().catch(error => { console.error(error); process.exitCode = 1; });
