'use strict';
const assert = require('node:assert/strict'); // Optional portrait art must stop probing; required art must still recover.
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/portrait-utils.js', 'utf8');

function makeContext(behavior) {
  const requests = [];
  let now = 1000;
  class ImageMock {
    constructor() { this.width = this.naturalWidth = 4; this.height = this.naturalHeight = 4; }
    set src(url) {
      requests.push(url);
      assert.equal(this.crossOrigin, 'anonymous');
      const action = behavior(url);
      if (action === 'hang') return; // Never settles: an awaited optional mouth would stall the portrait.
      queueMicrotask(() => action === 'ok' ? this.onload() : this.onerror());
    }
  }
  class Clock extends Date { static now() { return now; } }
  const ctx2d = new Proxy({}, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'getImageData') return (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
      if (prop === 'measureText') return () => ({ width: 10 });
      return () => {};
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  const makeCanvas = () => ({ width: 200, height: 200, style: {}, getContext: () => ctx2d });
  const window = { location: { href: 'https://game.test/docs/index.html' }, SCRATCHBONES_CONFIG: { game: {} } };
  const context = vm.createContext({
    window, URL, Image: ImageMock, Date: Clock, console: { warn() {}, log() {} },
    document: { baseURI: window.location.href, createElement: makeCanvas },
  });
  vm.runInContext(source, context);
  return { context, window, requests, advance: ms => { now += ms; }, makeCanvas };
}

async function optionalCapAndKnownMissing() {
  let offline = true;
  const env = makeContext(() => offline ? 'fail' : 'ok');
  const loadOptional = () => vm.runInContext("loadImg('optional-blink.png', { optional: true })", env.context);
  for (let attempt = 0; attempt < 3; attempt++) {
    await assert.rejects(loadOptional(), /Failed to load portrait asset/);
    env.advance(30000); // Past every backoff step, so only the attempt cap can stop the next probe.
  }
  const cappedCount = env.requests.length;
  assert.ok(cappedCount > 0 && cappedCount <= 6, 'three optional attempts, each trying at most the two serving roots');
  for (let frame = 0; frame < 50; frame++) {
    await assert.rejects(loadOptional(), /Failed to load portrait asset/);
    env.advance(30000);
  }
  assert.equal(env.requests.length, cappedCount, 'optional art is a permanent session negative after 3 attempts');

  offline = false; // A later required caller for the same path must not be poisoned by the optional negative.
  const recovered = await vm.runInContext("loadImg('optional-blink.png')", env.context);
  assert.ok(recovered, 'required load recovers after optional cap');

  const beforeKnown = env.requests.length;
  for (const relPath of [
    'portraitsprites/expressions/mouth/yap_mashtz_m.png',
    'fightersprites/engh-sho-f/head_harlyao_f.png',
    'fightersprites/engh-sho-f/./head_harlyao_f.png',
    'fightersprites/engh-sho-m/untinted_regions/ur-head-behind_omgurku_m.png',
  ]) {
    await assert.rejects(vm.runInContext(`loadImg(${JSON.stringify(relPath)})`, env.context), /Failed to load portrait asset/);
    await assert.rejects(vm.runInContext(`loadImg(${JSON.stringify(relPath)}, { optional: true })`, env.context), /Failed to load portrait asset/);
  }
  assert.equal(env.requests.length, beforeKnown, 'known-missing art is never probed on any candidate root/mirror');

  assert.equal(vm.runInContext("_getMouthSpriteUrl('yap', 'mashtzarr', 'male')", env.context), null,
    'mashtz male yap is not generated');
  assert.equal(vm.runInContext("_getMouthSpriteUrl('yap', 'mammakhbuur', 'male')", env.context), null);
  assert.match(vm.runInContext("_getMouthSpriteUrl('neutral', 'mashtzarr', 'male')", env.context), /neutral_mashtz_m\.png$/);
  assert.match(vm.runInContext("_getMouthSpriteUrl('yap', 'engh-sho', 'male')", env.context), /yap_engh_m\.png$/);
}

async function mouthDoesNotBlockRender() {
  const env = makeContext(url => url.includes('/expressions/mouth/') ? 'hang' : 'ok');
  const canvas = env.makeCanvas();
  const profile = {
    fighter: { id: 'test-mao', speciesId: 'mao-ao', gender: 'male', headUrl: 'head.png', bodyLayers: [], urLayers: [] },
    bodyColors: {},
  };
  env.window.__profile = profile;
  env.window.__canvas = canvas;
  const render = vm.runInContext('renderProfile(window.__canvas, window.__profile, { forceEyesOpen: true })', env.context);
  const outcome = await Promise.race([
    render.then(() => 'rendered'),
    new Promise(resolve => setTimeout(() => resolve('blocked'), 500)),
  ]);
  assert.equal(outcome, 'rendered', 'uncached optional mouth is skipped + load triggered, not awaited');
  assert.ok(env.requests.some(url => url.includes('neutral_mao-ao_m.png')), 'mouth load was triggered in background');
  assert.equal(canvas.hobunjiPortraitIncomplete, true, 'kept composite redraws once the mouth arrives');
}

async function donorFallbackStillWorks() {
  const env = makeContext(url => url.includes('head_harlyao_f') ? 'fail' : 'ok');
  const canvas = env.makeCanvas();
  env.window.__canvas = canvas;
  env.window.__profile = {
    fighter: {
      id: 'test-harlyao', speciesId: 'harlyao', gender: 'female',
      headUrl: 'fightersprites/engh-sho-f/head_harlyao_f.png',
      headFallbackUrls: ['donor-head.png'], bodyLayers: [], urLayers: [],
    },
    bodyColors: {},
  };
  await vm.runInContext('renderProfile(window.__canvas, window.__profile, { forceEyesOpen: true })', env.context);
  assert.ok(!env.requests.some(url => url.includes('head_harlyao_f')), 'known-missing head itself is not probed');
  assert.ok(env.requests.some(url => url.includes('donor-head.png')), 'donor fallback still loads');
}

(async () => {
  await optionalCapAndKnownMissing();
  await mouthDoesNotBlockRender();
  await donorFallbackStillWorks();
  console.log('portrait optional image loading: cap, known-missing, non-blocking mouth and donor fallback passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
