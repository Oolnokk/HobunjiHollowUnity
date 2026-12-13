'use strict';
// Render pass budget: a real-game frame must not quietly grow more native renders, draws, triangles or scene nodes.
//
// Why this exists: docs/architecture/aaa-architecture-comparison.md and performance-investigation-log.md show the game is
// submission-bound on one thread, and that every new feature has so far been free to add another render() call or a few
// hundred draws ("anything that adds a render adds a full traversal"). Counts from software GL transfer to a real GPU
// (times do not), so the budget is enforced on counts taken from WorldRenderPipeline.captureFrame()/lastCapture().
//
// Scenarios use the Dev Testing Arena (an empty flat zone) with explicit clear weather, an ordinary Stormtide date,
// and a start clear of the permanent pond's water-replay radius, so the dry baseline does not depend on weather
// or the camera/animation overlap with the pond. The real pond and all render features remain enabled:
//   empty arena, then +6 and +12 bandit grunts. A grunt's marginal cost is asserted separately because that is the
//   multiplier the log keeps finding (draws/triangles/nodes per armed humanoid).
//
// How tight each ceiling is depends on how deterministic the metric is. Measured over four runs on the commit that added
// this test (28 Nov 2026, software GL, 640x360):
//   empty arena            identical every run: 10 renders / 89 draws / 99.7k triangles / 175 nodes  -> ~15-20% headroom
//   scene nodes per grunt  ~97-103 (the test waits for each grunt to exist and requires exactly 6 and 12) -> ~15-25% headroom
//   draws / triangles with grunts swing ~2x between runs (spawn positions and what is in view: 12 grunts gave 261-458 draws),
//   so those ceilings are generous (~30% over the highest median seen) and only catch gross regressions.
// When a change legitimately needs more, raise the number here IN THE SAME CHANGE and say why in the commit; do not loosen it
// to get green. To retune: RENDER_BUDGET_REPORT_ONLY=1 prints medians without enforcing budgets.
// Needs Chromium + playwright; three comes from CDN unless HOBUNJI_THREE_TEST_ROOT points at a `three@0.128.0` install.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
let chromium;
try { ({ chromium } = require('playwright')); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip: playwright not installed (browser-only test)');
  process.exit(0);
}

const BUDGET = Object.freeze({
  // Per scenario: ceilings for the median of SAMPLES captured world frames. `renders` = native renderer.render calls (every pass).
  'arena-empty': { renders: 11, draws: 100, triangles: 115000, nodes: 205 },
  'arena+6-grunts': { renders: 15, draws: 400, triangles: 330000, nodes: 920 }, // Seen: 780-800 nodes with exactly 6 grunts.
  'arena+12-grunts': { renders: 16, draws: 600, triangles: 480000, nodes: 1600 }, // Seen: 1,334-1,376 nodes with exactly 12.
  // Marginal cost of one armed grunt, from (12 grunts - empty) / 12.
  perGrunt: { draws: 48, triangles: 30000, nodes: 130 }, // Highest medians seen: 36.7 draws, 23.5k triangles, 104 nodes (9 living grunts, 29 Nov).
});

const root = path.resolve(__dirname, '..');
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.glb': 'model/gltf-binary', '.css': 'text/css', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg' };
const server = http.createServer((req, res) => {
  const relative = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
  const absolute = path.resolve(root, relative);
  if (!absolute.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(absolute, (error, data) => {
    if (error) { res.writeHead(404); return res.end('Missing ' + relative); }
    res.setHeader('Content-Type', types[path.extname(absolute)] || 'application/octet-stream');
    res.end(data);
  });
});
async function closeBounded(browser) { // A wedged software-GL Chromium must not hold the process open after the result is known.
  try { await Promise.race([browser.close(), new Promise(resolve => setTimeout(resolve, 20000))]); } catch (_) { /* already closed */ }
}
function exitWithResult() { setImmediate(() => process.exit(process.exitCode || 0)); }

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 640, height: 360 } });
    const page = await context.newPage();
    const threeRoot = process.env.HOBUNJI_THREE_TEST_ROOT && path.resolve(process.env.HOBUNJI_THREE_TEST_ROOT);
    if (threeRoot) {
      await page.route('https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js',
        route => route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(threeRoot, 'build/three.min.js')) }));
      await page.route('https://unpkg.com/three@0.128.0/**', async route => {
        const relative = new URL(route.request().url()).pathname.replace('/three@0.128.0/', '');
        const file = path.resolve(threeRoot, relative);
        if (!file.startsWith(threeRoot + path.sep)) return route.abort();
        try { await route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(file) }); } catch (_) { await route.abort(); }
      });
    }
    await page.addInitScript(() => {
      window.__hobunjiPlayerProfile = { playerId: 'budget-test', characterId: 'budget-test', worldId: 'budget-test', worldLabel: 'Budget QA',
        worldOwnerCharacterId: 'budget-test', isWorldOwner: true, nickname: 'Budget QA', farmhandPermissions: {},
        appearance: { speciesId: 'mao-ao', gender: 'male', cosmetics: {} }, equippedCosmetics: [], appliedDyes: {}, nonGearInventory: {},
        packClothing: [], npcRelationships: {}, questProgress: {}, isNewWorld: false };
      localStorage.setItem('hobunjiOpeningStory.v1:budget-test', 'complete');
      localStorage.setItem('hobunjiOpeningStory.v1:budget-test:farm-tour', 'complete');
      localStorage.setItem('hobunjiDevMode', '1'); // Exposes the Dev Testing Arena and its spawner.
    });
    await page.route('**/config/npcs/hobunji-starter-npc-database.json*', route => {
      const database = JSON.parse(fs.readFileSync(path.join(root, 'docs/config/npcs/hobunji-starter-npc-database.json'), 'utf8'));
      database.npcs = []; // Scenario counts must not depend on authored town population.
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(database) });
    });
    const errors = [];
    page.on('pageerror', error => { errors.push(String(error)); console.error('game page error:', String(error)); });
    await page.goto('http://127.0.0.1:' + server.address().port + '/docs/index.html?skipIntro=1&skipRescue=1&skipMeeting=1',
      { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.__hobunjiGameStarted && window.WorldRenderPipeline && window.DevSpawner, null, { timeout: 180000 });
    await page.evaluate(() => window.HobunjiTitleScreen?.start?.());
    await page.waitForFunction(() => window.GridTileAccessors.getCurrentArea() === 'interior', null, { timeout: 120000 });

    // Software GL is slow enough for any load-driven quality governor to engage and change the very counts under test.
    await page.evaluate(() => window.RenderQualityGovernor?.setEnabled?.(false));
    // The original ceiling was measured in a dry arena. Natural Stormtide rain can change the wet-surface
    // workload during long software-GL runs. Pin the weather through its real owner before arena construction;
    // the permanent test pond, all render features and every budget ceiling remain untouched.
    const baseline = await page.evaluate(() => {
      const clock = window.CalendarSystem;
      const weather = window.WeatherFX;
      const restored = clock.restoreClock({ day: 7, time01: 0.25, source: 'render-budget-fixture' });
      weather.setDebugWeather('clear', 'render-budget-fixture');
      return { applied: restored.applied, season: clock.currentSeason().name,
        weather: weather.getDebugWeather(), owner: weather.getDebugWeatherOwner(), raining: weather.isRaining() };
    });
    assert.deepEqual(baseline, { applied: true, season: 'Stormtide', weather: 'clear', owner: 'render-budget-fixture', raining: false },
      'render budget must start on a known ordinary clear-weather date');
    await page.evaluate(async () => { await window.DevSpawner.teleportToDevArena(); });
    await page.waitForFunction(() => String(window.GridTileAccessors.getCurrentArea()).includes('dev_arena'), null, { timeout: 120000 });
    await page.waitForTimeout(8000);
    // Clear weather is not enough: the authored entry (row 9) borders the permanent pond's
    // inclusive 3-tile held-water replay neighborhood (pond occupies rows 3..5).
    // Move the player to row 11.5 through the real arena helper; retain the pond, waterfall,
    // camera, equipment and renderer. Grunts still spawn normally around this same player.
    const dryStart = await page.evaluate(() => {
      const arena = window.DevArenaPondDummy;
      const positioned = arena.standAtPond(5.5); // Bank gap beyond the 3-tile water replay radius, still inside the 18x18 arena.
      return { positioned, pond: arena.snapshot().pond, waterfall: arena.snapshot().waterfall };
    });
    assert.equal(dryStart.positioned, true, 'dry benchmark must position the player on the real arena floor');
    assert.equal(dryStart.pond, true, 'dry benchmark must retain the permanent pond');
    console.log('arena dry benchmark start:', JSON.stringify(dryStart));
    // Freeze hostile AI so spawned grunts stand where they spawn instead of fighting and dying mid-capture (CI once kept only
    // 7 of 12 alive). Frozen grunts still carry their weapons, so every draw/replay path a fight adds is still exercised.
    const frozen = await page.evaluate(() => window.DevInspectTools?.setEnemiesFrozen?.(true));
    assert.equal(frozen, true, 'dev mode froze enemy AI (DevInspectTools.setEnemiesFrozen)');

    // One captured frame is noisy (grunts animate, replay groups come and go: 12 grunts measured 264-458 draws frame to frame),
    // so each scenario takes SAMPLES frames and the budget applies to the median of each metric.
    const SAMPLES = 7;
    async function captureOnce() {
      const previous = await page.evaluate(() => window.WorldRenderPipeline.lastCapture()?.at ?? null);
      await page.evaluate(() => window.WorldRenderPipeline.captureFrame());
      await page.waitForFunction(prev => { const c = window.WorldRenderPipeline.lastCapture(); return !!c && c.completed && c.at !== prev; },
        previous, { timeout: 120000, polling: 250 });
      return page.evaluate(() => {
        const capture = window.WorldRenderPipeline.lastCapture();
        const passes = capture.passes;
        const weather = window.WeatherFX;
        const surface = window.EnvironmentSurfaceMicroPlateau.debugSnapshot();
        return { renders: passes.length, draws: passes.reduce((a, p) => a + (p.draws || 0), 0), triangles: passes.reduce((a, p) => a + (p.triangles || 0), 0),
          nodes: (capture.mainMatrixCensus || {}).nodes ?? null,
          weather: { forced: weather.getDebugWeather(), owner: weather.getDebugWeatherOwner(), raining: weather.isRaining(),
            season: window.CalendarSystem.currentSeason().name, surface: surface.mode },
          // Record the native submission signature so a repeat budget failure names the responsible pass/layer,
          // rather than merely reporting a larger aggregate render count.
          passTrace: passes.map(p => ({ pass: p.pass, layers: p.layers, target: p.target, draws: p.draws, triangles: p.triangles })) };
      });
    }
    const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
    async function capture(label) {
      const samples = [];
      for (let i = 0; i < SAMPLES; i++) {
        const sample = await captureOnce();
        assert.deepEqual(sample.weather, { forced: 'clear', owner: 'render-budget-fixture', raining: false, season: 'Stormtide', surface: 'none' },
          'dry render-budget fixture changed weather or accumulated snow/slush during ' + label);
        // The original empty ceiling is explicitly dry. Fail with the actual trace if a
        // water replay leaks back into this scenario instead of silently accepting/ignoring it.
        // Loaded scenarios still count every native submission, including legitimate wet replays.
        if (label === 'arena-empty') {
          assert(!sample.passTrace.some(p => p.layers?.some(layer => String(layer).includes('WATER_REPLAY'))),
            'dry empty arena unexpectedly requested water replay: ' + JSON.stringify(sample.passTrace));
        }
        samples.push(sample);
      }
      const result = {};
      for (const metric of ['renders', 'draws', 'triangles', 'nodes']) result[metric] = median(samples.map(s => s[metric]));
      const spread = metric => `${Math.min(...samples.map(s => s[metric]))}-${Math.max(...samples.map(s => s[metric]))}`;
      console.log(label.padEnd(16), JSON.stringify(result), 'range draws', spread('draws'), 'renders', spread('renders'));
      const traces = new Map(); // Group identical pass layouts; retain one full trace per distinct layout for CI diagnostics.
      for (const sample of samples) {
        const signature = JSON.stringify(sample.passTrace.map(({ pass, layers, target }) => [pass, layers, target]));
        if (!traces.has(signature)) traces.set(signature, { frames: 0, passes: sample.passTrace });
        traces.get(signature).frames++;
      }
      console.log('  capture conditions:', JSON.stringify(samples[0].weather), 'native pass layouts:', JSON.stringify([...traces.values()]));
      return result;
    }
    // The spawner is clicked through its UI; count the grunts that actually exist so per-grunt costs divide by the real number
    // (and so a spawner that stopped working fails here instead of silently shrinking the scenario).
    const gruntCount = () => page.evaluate(() => {
      const branch = (window.WorldRenderPipeline.sceneMatrixCensus()?.largestBranches || []).find(b => b.category === 'bandit_avatar_group');
      return branch ? branch.roots : 0;
    });
    const scenarios = {};
    const reportOnly = process.env.RENDER_BUDGET_REPORT_ONLY === '1'; // Retuning: skip budget assertions, not fixture validation.
    assert.equal(await gruntCount(), 0, 'empty arena must not contain bandit avatar roots');
    scenarios['arena-empty'] = await capture('arena-empty');
    await page.evaluate(() => document.getElementById('devSpawnBtn')?.click());
    await page.locator('[data-species="bandit:grunt"]').waitFor({ state: 'attached', timeout: 30000 });
    await page.evaluate(() => document.querySelector('[data-species="bandit:grunt"]').click());

    async function spawnOne(expected) {
      // Wait for the exact UI request, not a change in the scene census. A slow build can
      // complete between the last census poll and a retry, turning a retry into another spawn.
      const serial = await page.evaluate(() => {
        const before = window.DevSpawner.spawnSnapshot();
        const button = document.getElementById('devSpawnBtnAction');
        if (before.phase === 'pending' || !button || button.disabled) throw new Error('Arena spawn button is not ready');
        button.click();
        const after = window.DevSpawner.spawnSnapshot();
        if (after.serial !== (before.serial ?? 0) + 1 || after.selected !== 'bandit:grunt') {
          throw new Error('Expected one accepted grunt spawn request: ' + JSON.stringify(after));
        }
        return after.serial;
      });
      const deadline = Date.now() + 120000;
      let last;
      do {
        last = await page.evaluate(() => window.DevSpawner.spawnSnapshot());
        assert.equal(last.serial, serial, 'another request must not overlap the current grunt spawn');
        if (last.phase === 'failed') throw new Error('Arena grunt spawn failed: ' + last.error);
        if (last.phase === 'complete') {
          assert.equal(last.liveFromPanel, expected, 'one UI request must register exactly one grunt');
          assert.equal(await gruntCount(), expected, 'each registered grunt must have exactly one arena avatar root');
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      } while (Date.now() < deadline);
      throw new Error('Arena grunt spawn did not settle: ' + JSON.stringify(last));
    }
    for (let spawned = 1; spawned <= 12; spawned++) {
      await spawnOne(spawned);
      if (spawned === 6 || spawned === 12) {
        await page.waitForTimeout(6000);
        scenarios[`arena+${spawned}-grunts`] = await capture(`arena+${spawned}-grunts`);
        scenarios[`arena+${spawned}-grunts`].grunts = await gruntCount();
        console.log(`  grunts present after ${spawned} spawns:`, scenarios[`arena+${spawned}-grunts`].grunts);
      }
    }

    const failures = [];
    for (const [name, ceiling] of Object.entries(BUDGET)) {
      if (name === 'perGrunt') continue;
      const measured = scenarios[name];
      for (const metric of ['renders', 'draws', 'triangles', 'nodes']) {
        if (!(measured[metric] <= ceiling[metric])) failures.push(`${name}: ${metric} ${measured[metric]} > ceiling ${ceiling[metric]}`);
      }
    }
    const empty = scenarios['arena-empty'], twelve = scenarios['arena+12-grunts'];
    if (!reportOnly) {
      assert.equal(twelve.grunts, 12, `expected 12 grunts in the arena, found ${twelve.grunts}`);
      assert.equal(scenarios['arena+6-grunts'].grunts, 6, 'expected 6 grunts in the arena after six spawns');
    }
    for (const metric of ['draws', 'triangles', 'nodes']) {
      const perGrunt = (twelve[metric] - empty[metric]) / Math.max(1, twelve.grunts);
      console.log(`per grunt ${metric}`.padEnd(22), perGrunt.toFixed(1));
      if (!(perGrunt <= BUDGET.perGrunt[metric])) failures.push(`per grunt ${metric} ${perGrunt.toFixed(1)} > ceiling ${BUDGET.perGrunt[metric]}`);
    }
    if (reportOnly) { console.log('report only: not asserting', failures.length, 'ceiling(s)'); return; }
    assert.deepEqual(failures, [], 'render budget exceeded (see docs/architecture/aaa-architecture-comparison.md before raising a ceiling):\n  ' + failures.join('\n  '));
    assert.deepEqual(errors, [], 'capturing frames must not raise gameplay exceptions');
    console.log('Render pass budget browser test passed');
  } finally { await closeBounded(browser); server.close(); }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; }).finally(exitWithResult);
