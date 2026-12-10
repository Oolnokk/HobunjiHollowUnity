'use strict';
const assert = require('node:assert/strict'); // Checks sharing and material-version behavior on real runtime functions.
const fs = require('node:fs'); // Loads owner code.
const vm = require('node:vm'); // Avoids booting unrelated farm UI.
async function main() {
  let uploads = 0; // Counts GPU texture objects created for concurrent consumers.
  let composes = 0; // Counts actual asynchronous compositing requests.
  let resolveCanvas; // Keeps concurrent callers pending together.
  const context = { window: { CreatureGeneticsRender: { genotypeSignature: () => 'same', composeFrame: () => { composes++; return new Promise(resolve => { resolveCanvas = resolve; }); } } }, THREE: { CanvasTexture: class { constructor() { uploads++; this.repeat = this.offset = { set() {} }; } } } }; // Texture-only farm fixture.
  vm.runInNewContext(fs.readFileSync('docs/js/creature-texture-cache.js', 'utf8'), context);
  const source = fs.readFileSync('docs/js/farm-animals.js', 'utf8'); // Actual implementation with independent cache state.
  vm.runInNewContext(source.slice(source.indexOf('  const _farmGenotypeTexCache'), source.indexOf('  function _tickFarmAnimalBlink')) + '\nwindow.apply = _applyGenotypeCompositeTexture;', context);
  function avatar() { return { group: { children: ['_front_plane', '_back_plane'].map(name => ({ name, material: { map: {}, needsUpdate: false } })) } }; }
  const first = avatar(); // First animal requesting the shared signature.
  const second = avatar(); // Second animal requesting it before the first finishes.
  const requests = [context.window.apply(first, 'wolf', 'idle', {}, false), context.window.apply(second, 'wolf', 'idle', {}, false)]; // Concurrent same-key calls used to leak a pair.
  assert.equal(composes, 1);
  resolveCanvas({ width: 64, height: 64 });
  assert.deepEqual(await Promise.all(requests), [true, true]);
  assert.equal(uploads, 2);
  assert.equal(first.group.children[0].material.map, second.group.children[0].material.map);
  assert.equal(first.group.children[0].material.needsUpdate, false, 'frame changes must not rebuild shader programs');
  await context.window.apply(first, 'wolf', 'idle', {}, false);
  assert.equal(uploads, 2, 'cache hit uploads nothing');
  const removed = avatar();
  const originalMap = removed.group.children[0].material.map;
  const late = context.window.apply(removed, 'wolf', 'run1', {}, false);
  context.window.CreatureTextureCache.releaseOwner(removed);
  resolveCanvas({ width: 64, height: 64 });
  assert.equal(await late, false, 'late loads cannot rebind a disposed avatar');
  assert.equal(removed.group.children[0].material.map, originalMap);

  const recolor = fs.readFileSync('docs/js/creature-genetics-render.js', 'utf8'); // Tests the CPU cache independently of canvas rendering.
  const cacheContext = {}; // Exposes only the actual cache helpers.
  vm.runInNewContext(recolor.slice(recolor.indexOf('  const _recolorCache'), recolor.indexOf('  async function recoloredBase')) + '\nthis.cache = _recolorCache; this.put = rememberRecolor; this.get = cachedRecolor;', cacheContext);
  const retained = { canvas: { width: 10, height: 10 } }; // A live caller may retain an evicted value safely.
  cacheContext.put('old', retained);
  for (let i = 0; i < 95; i++) cacheContext.put(String(i), {});
  cacheContext.get('old');
  cacheContext.put('new', {});
  assert.equal(cacheContext.cache.size, 96);
  assert.equal(cacheContext.cache.has('old'), true, 'recent use survives eviction');
  assert.equal(cacheContext.cache.has('0'), false);
  for (let i = 0; i < 200; i++) cacheContext.put('next' + i, {});
  assert.equal(cacheContext.cache.size, 96);
  assert.equal(retained.canvas.width, 10, 'eviction never clears canvases still referenced by live visuals');
  // A single native-size Grehlr layer (3000 x 2250 x 4 = 27 MB) is larger
  // than the default 24 MiB cache. Its completion must not discard useful art.
  const cacheSource = recolor.slice(recolor.indexOf('  const _recolorCache'), recolor.indexOf('  async function recoloredBase'));
  function recolorHarness(search = '', profile = {}) {
    const env = { Promise, URLSearchParams, location: { search }, ...profile }; // Use the caller's Promise realm so the production resolution handler runs before the awaited assertion.
    vm.runInNewContext(cacheSource + '\nthis.api = { cache: _recolorCache, put: rememberRecolor, get: cachedRecolor, budget: RECOLOR_CACHE_BYTES, stats: recolorStats, bytes: () => recolorBytes };', env);
    return env.api;
  }
  const small = recolorHarness(); // Uses production cache helpers, not simulated cache logic.
  const keep = Promise.resolve({ width: 1024, height: 1024 });
  small.put('useful', keep);
  await keep;
  const huge = Promise.resolve({ width: 3000, height: 2250 });
  small.put('grehlr', huge);
  assert.equal(await huge.then(image => image.width), 3000, 'large art remains intact for its consumer');
  assert.equal(small.cache.has('grehlr'), false, 'over-budget entry is not retained');
  assert.equal(small.get('useful'), keep, 'oversized completion does not flush the useful cache');
  assert.equal(small.bytes(), 4 * 1024 * 1024);
  assert.equal(small.stats.oversized, 1);
  assert.equal(small.stats.oversizedBytes, 27000000);
  assert.equal(small.stats.evictions, 0);
  assert.equal(small.stats.hits, 1);
  assert.equal(small.stats.misses, 2);
  const desktop = recolorHarness('?recolorCacheMiB=96');
  desktop.put('grehlr', huge);
  await huge;
  assert.equal(desktop.budget, 96 * 1024 * 1024);
  assert.equal(desktop.get('grehlr'), huge);
  assert.equal(desktop.bytes(), 27000000);
  assert.equal(desktop.stats.peakBytes, 27000000);
  for (const input of ['0', '-1', '129', 'Infinity', '24.5', 'foo', '']) {
    assert.equal(recolorHarness('?recolorCacheMiB=' + input).budget, 24 * 1024 * 1024);
  }
  const pc8 = { navigator: {deviceMemory:8}, matchMedia:()=>({matches:false}) };
  const pc4 = { navigator: {deviceMemory:4}, matchMedia:()=>({matches:false}) };
  const phone8 = { navigator: {deviceMemory:8}, matchMedia:()=>({matches:true}) };
  assert.equal(recolorHarness('', pc8).budget,128*1024*1024);
  assert.equal(recolorHarness('', pc4).budget,24*1024*1024);
  assert.equal(recolorHarness('', phone8).budget,24*1024*1024);
  assert.equal(recolorHarness('?recolorCacheMiB=48', pc8).budget,48*1024*1024);
  for (const [profile,expected] of [[pc8,96],[pc4,24],[phone8,24]]) {
    const env={window:{}, ...profile};
    vm.runInNewContext(fs.readFileSync('docs/js/creature-texture-cache.js','utf8'),env);
    const cache=env.window.CreatureTextureCache.create('profile');
    assert.equal(cache.snapshot().unusedBudgetBytes,expected*1024*1024);
    assert.equal(cache.snapshot().unusedEntryLimit,expected===96?256:64);
  }
  const pressure = recolorHarness();
  const layer = Promise.resolve({width: 2048, height: 2048});
  pressure.put('first', layer); await layer;
  pressure.put('second', layer); await layer;
  assert.equal(pressure.cache.has('first'), false);
  assert.equal(pressure.cache.has('second'), true);
  assert.equal(pressure.stats.evictions, 1);
  assert.equal(pressure.bytes(), 16 * 1024 * 1024);
  console.log('Concurrent creature uploads, shader reuse, and bounded recolor retention passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
