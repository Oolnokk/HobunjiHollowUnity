'use strict';

// Exercise real decoded samples and HRTF output, not just mocked play() or
// "paused=false". The isolated scene supplies the same actor/area inputs as
// game.js; all resource, spatial, media and mix code is the shipped code.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { resolve, extname } = require('node:path');
const { chromium } = require('playwright');
const root = resolve(__dirname, '../docs'); // Read-only server for shipped assets.
const modules = [
  'docs/config/scratchbones-config.js', 'docs/js/audio-mix.js', 'docs/js/condition-registry.js',
  'docs/js/music-system.js', 'docs/js/audio-system.js', 'docs/js/combat/resource-system.js',
];
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/wind-test.html') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<button id="unlock">Start audio</button>');
    return;
  }
  const file = resolve(root, '.' + pathname);
  if (!file.startsWith(root + '/')) { res.writeHead(403).end(); return; }
  try {
    const data = await readFile(file);
    res.setHeader('Content-Type', ({ '.js': 'application/javascript', '.ogg': 'audio/ogg',
      '.mp3': 'audio/mpeg', '.json': 'application/json' })[extname(file)] || 'application/octet-stream');
    res.end(data);
  } catch (_) { res.writeHead(404).end(); }
});

async function run() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.HOBUNJI_CHROMIUM_PATH || undefined,
      args: ['--no-sandbox'], ignoreDefaultArgs: ['--mute-audio'] });
    const page = await browser.newPage();
    const errors = []; // Actual uncaught script failures should not look like silent audio.
    page.on('pageerror', err => errors.push(err.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/wind-test.html');
    await page.evaluate(() => {
      window.readNativeVolume = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume').get;
    });
    for (const file of modules) await page.addScriptTag({ url: '/' + file.slice(5) });
    await page.evaluate(() => {
      window.__hobunjiGameStarted = true;
      window.area = 'map_i_dev_random_ruin';
      const player = window.p = { x: 64, y: 64, health: 100, maxHealth: 100, stamina: 100,
        maxStamina: 100, footing: 100, worldY: 0 };
      window.target = { ...player, x: 64 * 5, areaId: area };
      window.RuntimeFrameScheduler = { register(name, cb) {
        if (name === 'combat-spatial-listener') window.updateDirections = cb;
      } };
      window.Combat = { deps: { player, hostileObjects: new Set([target]) } };
      // Keep real wind configuration; do not preload unrelated effects in the isolated scene.
      SCRATCHBONES_CONFIG.game.audio = { enabled: true, bgs: SCRATCHBONES_CONFIG.game.assets.audio.bgs };
      const common = { player, TILE: 64, getCurrentArea: () => area, worldSurfaceY: () => 0,
        getActorWorldY: actor => actor.worldY };
      Music.init({ ...common, getGameStarted: () => true, getPaused: () => false, getHour: () => 12,
        getWorkspaceMaps: () => [], isPlayerInCombat: () => false, _isZoneArea: () => false,
        calendar: { day: 1, isRaining: false }, clamp: (v, min, max) => Math.max(min, Math.min(max, v)) });
      AudioSystem.init(common);
      ResourceSystem.initEntity(target);
      ResourceSystem.initEntity(player);
      document.querySelector('#unlock').addEventListener('click', async () => {
        const ctx = window._footstepAudioCtx || new AudioContext();
        window._footstepAudioCtx = ctx;
        await ctx.resume();
        // Measure what stereo speakers receive, not the master's raw channel layout.
        // A splitter uses discrete channels: a mono master would otherwise read
        // as left-only even though the native destination duplicates mono to both ears.
        const { master, realDestination } = ctx.__hobunjiMix;
        const speakerMix = ctx.createGain(); // Test-only mirror of destination channel conversion.
        speakerMix.channelCount = realDestination.channelCount;
        speakerMix.channelCountMode = 'explicit';
        speakerMix.channelInterpretation = realDestination.channelInterpretation;
        if (speakerMix.channelCount !== 2 || speakerMix.channelInterpretation !== 'speakers') {
          throw new Error('Stereo speaker output required for directional audio test');
        }
        const split = ctx.createChannelSplitter(2);
        master.connect(speakerMix);
        speakerMix.connect(split);
        const analysers = [ctx.createAnalyser(), ctx.createAnalyser()];
        analysers.forEach((analyser, i) => { analyser.fftSize = 2048; split.connect(analyser, i); });
        window.sample = () => analysers.map(analyser => {
          const pcm = new Float32Array(analyser.fftSize);
          analyser.getFloatTimeDomainData(pcm);
          return Math.sqrt(pcm.reduce((sum, v) => sum + v * v, 0) / pcm.length);
        });
        window.timer = setInterval(() => {
          Music.updateFurnitureSfxSources();
          window.updateDirections?.({ timestamp: performance.now() });
        }, 16);
        ResourceSystem.addAffliction(target, 'windblownStamina', 50);
      });
    });
    await page.click('#unlock'); // Trusted gesture is required for actual media playback.
    const waitForSignal = () => page.waitForFunction(() =>
      window.sample && Math.max(...sample()) > .002 &&
      Music.getMusicDebugState().windblownSources[0]?.currentTime > .05, null, { timeout: 10000 });
    async function measure(label) {
      const sum = [0, 0]; // Integrate several PCM windows so one quiet gust isn't mistaken for silence.
      for (let i = 0; i < 10; i++) {
        await page.waitForTimeout(100);
        const rms = await page.evaluate(() => sample());
        sum[0] += rms[0] / 10; sum[1] += rms[1] / 10;
      }
      console.log(label, sum, await page.evaluate(() => Music.getMusicDebugState().windblownSources));
      return sum;
    }
    await waitForSignal();
    const right = await measure('ruin, right');
    assert(right[1] > .005 && right[1] > right[0] * 1.15, 'real output is audible and stronger on the right');
    await page.evaluate(() => { target.x = p.x - 4 * 64; });
    await page.waitForTimeout(300); // Existing directional updater ramps the moving panner.
    const left = await measure('ruin, left');
    assert(left[0] > .005 && left[0] > left[1] * 1.15, 'real output follows the actor across the listener');
    await page.evaluate(() => { target.x = p.x; target.worldY = 12; });
    await page.waitForTimeout(300);
    const far = await measure('stacked floor');
    assert(Math.max(...far) < .0001, 'separate shaft floor is silent');
    await page.evaluate(() => { target.worldY = 0; }); // No fresh hit or resource tick.
    await waitForSignal();
    for (const area of ['map_i_town_mine_f_1', 'map_i_den_banubu']) {
      await page.evaluate(area => {
        HobunjiAudioMix.setAreaLoading(1);
        window.area = target.areaId = area;
        HobunjiAudioMix.setAreaLoading(0);
      }, area);
      await waitForSignal();
      assert(Math.max(...await measure(area)) > .005, 'afflicted actor remains audible in destination');
    }
    // Verify that lowering the effects bus does not multiply a routed element
    // a second time by the HTML volume shim.
    const captured = await page.evaluate(() => {
      HobunjiAudioMix.setLevel('effects', .25);
      const media = new Audio();
      media.volume = .8;
      const before = readNativeVolume.call(media);
      const input = _footstepAudioCtx.createMediaElementSource(media);
      const after = readNativeVolume.call(media);
      input.disconnect();
      HobunjiAudioMix.setLevel('effects', 1);
      return { before, after };
    });
    assert(Math.abs(captured.before - .2) < .001 && Math.abs(captured.after - .8) < .001, 'captured media obeys the effects bus only once');
    await page.evaluate(() => ResourceSystem.removeAffliction(target, 'windblownStamina', 100));
    await page.waitForTimeout(300);
    assert(Math.max(...await measure('cleanse')) < .0001, 'cleanse removes actual output');
    await page.evaluate(() => ResourceSystem.addAffliction(p, 'windblownStamina', 20));
    await waitForSignal();
    const self = await measure('local player');
    assert(Math.min(...self) > .005 && Math.abs(self[0] - self[1]) < .005, 'own-body wind is centered and audible');
    assert.deepEqual(errors, [], 'no uncaught browser errors');
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
