'use strict';

// Exercise the actual popup drawing and reward queue with a font-aware canvas
// stand-in, independent of GPU/browser setup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/world-popup-text.js', 'utf8');
function between(start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  assert(a >= 0 && b > a, 'popup source extraction boundaries must exist');
  return source.slice(a, b);
}

async function main() {
  const commands = []; // Captures outline/fill fonts and positions.
  const ctx = {
    font: '',
    measureText(text) { return { width: text.length * (this.font.includes('TankanScript') ? 20 : 10) }; },
    strokeText(text, x, y) { commands.push({ method: 'stroke', text, x, y, font: this.font }); },
    fillText(text, x, y) { commands.push({ method: 'fill', text, x, y, font: this.font, glow: this.shadowBlur }); },
  };
  const THREE = {
    CanvasTexture: class { constructor(canvas) { this.canvas = canvas; } },
    PlaneGeometry: class {},
    Mesh: class { constructor() { this.scale = { setScalar() {} }; this.userData = {}; } },
  };
  const spawned = []; // Captures reward order and font readiness.
  const scene = { id: 'test-scene' };
  let resolveFont;
  const fontReady = new Promise(resolve => { resolveFont = resolve; });
  const loadedFaces = [];
  const requestedUrls = [];
  const context = {
    window: {},
    document: {
      fonts: { add(face) { loadedFaces.push(face); } },
      createElement() { return { getContext: () => ctx }; },
    },
    FontFace: class {
      constructor(family, url) { this.family = family; requestedUrls.push(url); }
      load() { return fontReady.then(() => this); }
    },
    URL,
    queueMicrotask,
    state: {
      deps: { THREE, playerRoot: {}, getActiveScene: () => scene },
      settings: { colors: { currency: '#ffe181' } },
      pending: [], flushQueued: false,
    },
    POPUP_FONT_FAMILY: 'KhymeryyanRomanLetters+Numbers',
    TANKAN_FONT_FAMILY: 'TankanScript',
    TANKAN_FONT_URL: 'assets/hud/tankanscript_rotated_flipped_horiz.otf',
    tankanScriptSrc: 'https://example.test/docs/js/world-popup-text.js?fixture=popup',
    tankanFontPromise: null,
    tankanFontState: 'idle',
    POPUP_RENDER_ORDER: 1200,
    PRIORITY: { currency: 3, loot: 4 },
    popupTextMaterial: () => ({}),
    spawn(entry) { spawned.push({ ...entry, fontLoaded: loadedFaces.length === 1 }); },
  };
  vm.createContext(context);
  vm.runInContext(
    between('  function ensureTankanFont()', '  const _avatarRootCache') +
    between('  function popupCurrencyRuns(', '  // Same canvas metrics/stroke') +
    between('  let bonusRewardDepth = 0;', '  function showFamilyUsefulness(') +
    '\nthis.testApi = { makePlane, queueReward, ensureTankanFont, flushRewards };',
    context,
  );
  const api = context.testApi;

  api.queueReward('loot', '+2 Pine Log');
  api.queueReward('currency', '+24g', { bonusReward: true });
  await Promise.resolve();
  assert.equal(spawned.length, 0, 'first currency batch waits for the font rather than baking Roman g');
  await Promise.resolve();
  assert(requestedUrls[0].includes('/docs/assets/hud/tankanscript_rotated_flipped_horiz.otf'), 'editor and game resolve the same font');
  resolveFont();
  await api.ensureTankanFont();
  await Promise.resolve();
  assert.equal(spawned.length, 2);
  assert.equal(spawned[0].kind, 'currency', 'currency and loot retain their priority');
  assert.equal(spawned[0].bonusReward, true);
  assert.equal(spawned[0].scene, scene, 'deferred rewards retain original scene');
  assert(spawned.every(entry => entry.fontLoaded), 'font registered before canvas is baked');
  assert.equal(requestedUrls.length, 1, 'share font request');

  const result = api.makePlane('+24g', 'currency', { worldHeight: 1, textAlign: 'left' }, null, true);
  const fills = commands.filter(command => command.method === 'fill');
  const strokes = commands.filter(command => command.method === 'stroke');
  assert.equal(fills.length, 2);
  assert.equal(fills[0].text, '+24');
  assert(fills[0].font.includes('KhymeryyanRomanLetters+Numbers'));
  assert.equal(fills[1].text, 'g');
  assert(fills[1].font.includes('TankanScript'));
  assert.equal(fills[1].x, fills[0].x + 30, 'glyph follows measured Roman number width');
  assert.equal(strokes[1].x, fills[1].x, 'outline and fill must align');
  assert.equal(strokes[1].font, fills[1].font);
  assert.equal(fills[1].glow, 14, 'bonus reward glow survives font split');
  assert.equal(result.texture.canvas.width, 102, 'canvas includes both font widths and halo padding');

  commands.length = 0;
  api.makePlane('10 goats', 'loot', { worldHeight: 1, textAlign: 'center' });
  assert.equal(commands.length, 2, 'ordinary text stays on original single-run path');
  assert(commands.every(command => command.font.includes('KhymeryyanRomanLetters+Numbers')));
  console.log('currency popup font loading and mixed-font rendering: ok');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
