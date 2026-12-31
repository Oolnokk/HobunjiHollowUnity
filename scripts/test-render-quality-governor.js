#!/usr/bin/env node
'use strict';

// Executes docs/js/render-quality-governor.js: the pure controller with synthetic frame times, and the browser wiring in a vm
// sandbox with fake owners (held-replay x-ray, the outlines setting, Settings checkboxes, the frame scheduler).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { expandClassicScriptGroups } = require('./classic-script-group-index.js');

const source = fs.readFileSync(path.join(__dirname, '../docs/js/render-quality-governor.js'), 'utf8');

function load(extra = {}) {
  const registered = [];
  const win = {
    performance: { now: () => 0 },
    document: { hidden: false, getElementById: () => null },
    RuntimeFrameScheduler: { register: (id, fn, opts) => registered.push({ id, fn, opts }) },
    addEventListener: () => {},
    ...extra,
  };
  vm.runInNewContext(source, { window: win, globalThis: win }, { filename: 'render-quality-governor.js' });
  return { win, registered, api: win.RenderQualityGovernor };
}

// A fake look the controller can lower: tracks what the player sees.
function fakeTier(id, { on = true, available = true, effect = 0 } = {}) {
  const tier = { id, label: id, shown: on, lowered: 0, restored: 0, effect, available: () => available, isOn: () => tier.shown,
    lower() { tier.shown = false; tier.lowered++; }, restore() { tier.shown = true; tier.restored++; } };
  return tier;
}

// Feeds `ms` frames for `seconds`, with a frame time that depends on which tiers are lowered. Returns the clock after.
function run(controller, clock, seconds, frameMsFor) {
  const end = clock.t + seconds * 1000;
  while (clock.t < end) { const ms = frameMsFor(); clock.t += ms; controller.sample(ms, clock.t); }
}

(function controllerBehaviour() {
  const { api } = load();
  const make = tiers => api.createController(tiers);

  // 1. Sustained load lowers tiers one at a time, in order, and each effective tier is kept.
  {
    const tiers = [fakeTier('a'), fakeTier('b'), fakeTier('c')];
    const controller = make(tiers), clock = { t: 10000 };
    const cost = () => 70 - tiers.filter(t => !t.shown).length * 12; // Each lowered tier buys ~12 ms.
    run(controller, clock, 12, cost);
    assert.equal(tiers[0].shown, false, 'first tier lowered');
    assert.equal(tiers[1].shown, false, 'second tier lowered after the first proved effective');
    assert.equal(tiers[0].lowered, 1, 'a tier is lowered once, not every window');
    assert.deepEqual(Array.from(controller.snapshot().loweredTiers).slice(0, 2), ['a', 'b'], 'lowered in tier order'); // Array.from: the controller lives in another vm realm.
    run(controller, clock, 30, cost);
    assert.equal(tiers.every(t => !t.shown), true, 'all tiers lowered while the game stays above budget');
    assert.equal(controller.snapshot().ineffective, 0);
  }

  // 2. A tier that buys nothing (GPU-bound frame) is reverted at once and not retried for a while.
  {
    const tiers = [fakeTier('useless'), fakeTier('helps')];
    const controller = make(tiers), clock = { t: 10000 };
    const cost = () => (tiers[1].shown ? 66 : 50); // Only 'helps' changes anything.
    run(controller, clock, 25, cost);
    assert.equal(tiers[0].shown, true, 'the ineffective look is back');
    assert.equal(tiers[1].shown, false, 'the effective look stays lowered');
    assert.equal(controller.snapshot().ineffective, 1);
    assert.ok(controller.snapshot().blocked.includes('useless'));
    assert.equal(tiers[0].lowered, 1, 'not retried inside the block window');
  }

  // 3. Recovery probes with backoff: restore after ~12 s of headroom; if load returns at once, wait twice as long.
  {
    const tiers = [fakeTier('a')];
    const controller = make(tiers), clock = { t: 10000 };
    let load = 70;
    run(controller, clock, 12, () => (tiers[0].shown ? load : 30)); // Lowering the tier brings 70 ms down to 30.
    assert.equal(tiers[0].shown, false);
    run(controller, clock, 20, () => 20); // Comfortable.
    assert.equal(tiers[0].shown, true, 'restored after sustained headroom');
    assert.equal(controller.snapshot().recoveries, 1);
    const before = controller.snapshot().recoverNeededWindows;
    run(controller, clock, 12, () => (tiers[0].shown ? load : 30)); // Load returns immediately.
    assert.equal(tiers[0].shown, false, 'lowered again');
    assert.ok(controller.snapshot().recoverNeededWindows > before, 'premature recovery doubles the wait');
  }

  // 4. Hitches, tiers the player already disabled, and unavailable tiers do not count.
  {
    const tiers = [fakeTier('off', { on: false }), fakeTier('missing', { available: false }), fakeTier('real')];
    const controller = make(tiers), clock = { t: 10000 };
    for (let i = 0; i < 100; i++) { clock.t += 900; controller.sample(900, clock.t); } // 900 ms hitches are never "sustained load".
    assert.equal(controller.snapshot().windows, 0, 'hitch frames are discarded');
    run(controller, clock, 10, () => 70);
    assert.equal(tiers[0].lowered, 0, 'a look the player already turned off is not "lowered"');
    assert.equal(tiers[1].lowered, 0);
    assert.equal(tiers[2].lowered, 1, 'the first tier that is actually showing is the one lowered');
    assert.ok(controller.snapshot().alreadyOff >= 1);
  }

  // 5. Disabling restores everything immediately and stops acting.
  {
    const tiers = [fakeTier('a'), fakeTier('b')];
    const controller = make(tiers), clock = { t: 10000 };
    run(controller, clock, 12, () => 70 - tiers.filter(t => !t.shown).length * 10);
    assert.ok(tiers.some(t => !t.shown));
    controller.setEnabled(false);
    assert.equal(tiers.every(t => t.shown), true, 'every look restored on disable');
    run(controller, clock, 20, () => 90);
    assert.equal(tiers.every(t => t.shown), true, 'a disabled governor never lowers anything');
  }

  // 6. A tier that throws does not take the controller down.
  {
    const bad = fakeTier('bad'); bad.lower = () => { throw new Error('boom'); };
    const good = fakeTier('good');
    const controller = make([bad, good]), clock = { t: 10000 };
    run(controller, clock, 10, () => 70);
    assert.equal(good.lowered, 1, 'next tier is tried when one fails');
    assert.match(String(controller.snapshot().lastError), /boom/);
  }
})();

(function browserWiring() {
  // Fake owners the real tiers drive. Frame cost depends on what is lowered, like the real game (arena fight, 12 grunts).
  const xray = { animals: true, enemies: false, player: true };
  let outlines = true;
  let outlineWrites = 0; // Count every attempt to override the manual outline preference.
  const checkboxes = {};
  let worldFrames = 0, area = 'town', covered = false;
  const { win, registered, api } = load({
    HeldObjectRenderOrder: { getActorXrayEnabled: g => xray[g], setActorXrayEnabled: (g, v) => { xray[g] = v !== false; return xray[g]; } },
    __hobunjiFurnitureDebug: { get outlinesSetting() { return outlines; }, setOutlines: v => { outlineWrites++; outlines = !!v; } },
    WorldRenderPipeline: { frameCount: () => worldFrames },
    GridTileAccessors: { getCurrentArea: () => area },
    LoadingScreenRuntime: { coversWorld: () => covered },
    document: { hidden: false, getElementById: id => (id in checkboxes ? { checked: checkboxes[id] } : null) },
  });
  assert.equal(registered.length, 1, 'registers exactly one scheduler subscriber');
  assert.equal(registered[0].id, 'render-quality-governor');
  assert.equal(registered[0].opts.phase, 'post-game');
  assert.deepEqual(Array.from(api.snapshot().tiers), ['animal-xray', 'condition-streaks', 'player-xray']);
  const tick = registered[0].fn;
  const cost = () => 90 - (xray.animals ? 0 : 12) - (xray.player ? 0 : 10);
  let t = 1000;
  const play = (seconds, { render = true, frameMs = null } = {}) => {
    const end = t + seconds * 1000;
    while (t < end) { t += frameMs ?? cost(); if (render) worldFrames++; tick({ timestamp: t }); }
  };
  const reset = () => { api.setEnabled(false); api.setEnabled(true); xray.animals = true; xray.player = true; outlines = true; for (const k of Object.keys(checkboxes)) delete checkboxes[k]; };

  play(1, { frameMs: 16 }); // The first frames only establish the clock and the area.
  play(8);
  assert.equal(xray.animals, false, 'animal x-ray is the first look lowered');
  assert.equal(outlines, true, 'outlines are not touched before the cheaper look has been judged');
  play(40);
  assert.equal(outlines, true, 'sustained load must never disable depth outlines');
  assert.equal(outlineWrites, 0, 'governor never invokes the outline setter');
  assert.equal(xray.player, false, 'the player\'s own x-ray is the last resort');
  assert.equal(xray.enemies, false, 'enemy x-ray is never touched (it ships off)');

  // Disabling restores every look through the real owners.
  api.setEnabled(false);
  assert.deepEqual({ ...xray, outlines }, { animals: true, enemies: false, player: true, outlines: true }, 'disable puts every owner back');
  play(20);
  assert.deepEqual({ ...xray, outlines }, { animals: true, enemies: false, player: true, outlines: true }, 'a disabled governor changes nothing');

  // Frames that did not render the world (menu throttle), covered frames and hidden-tab frames are not samples.
  reset();
  play(1, { frameMs: 16 });
  const windows = api.snapshot().windows;
  play(20, { render: false, frameMs: 90 });
  covered = true; play(20, { frameMs: 90 }); covered = false;
  win.document.hidden = true; play(20, { frameMs: 90 }); win.document.hidden = false;
  assert.equal(api.snapshot().windows, windows, 'unrendered, covered and hidden frames never complete a window');
  assert.equal(outlines && xray.animals && xray.player, true, 'and so lower nothing');

  // A look the player already turned off is not "lowered"; a choice made while lowered is respected on restore.
  reset();
  play(1, { frameMs: 16 });
  xray.animals = false; checkboxes['settingActorXray-animals'] = false; // The player runs without animal x-ray already.
  play(40);
  assert.equal(outlines, true, 'outlines remain enabled under sustained load');
  assert.equal(xray.animals, false, 'a look the player disabled stays disabled');
  assert.equal(xray.player, false, 'eligible player replay still responds to load');
  checkboxes['settingActorXray-player'] = false; // A manual preference change while the replay is lowered.
  outlines = false; checkboxes.settingOutlines = false; // Manual outline choice remains authoritative.
  api.restoreAll();
  assert.equal(xray.player, false, 'restore respects the manual replay preference');
  assert.equal(outlines, false, 'restore never re-enables manually disabled outlines');
  outlines = true; checkboxes.settingOutlines = true;
  api.restoreAll();
  assert.equal(outlines, true, 'restore never disables manually enabled outlines');
  assert.equal(outlineWrites, 0, 'no outline writes across lowering, restoration or disabling');

  // Area changes discard the window: shader compiles and texture uploads are not sustained load.
  reset();
  play(1, { frameMs: 16 });
  const start = api.snapshot().windows;
  for (let i = 0; i < 60; i++) { area = i % 2 ? 'town' : 'farm'; play(0.09, { frameMs: 90 }); }
  assert.equal(api.snapshot().windows, start, 'alternating areas never complete a window');
  assert.equal(outlines && xray.animals && xray.player, true);
  area = 'town';
})();

(function shippedWiring() {
  const page = expandClassicScriptGroups();
  const governor = page.indexOf('js/render-quality-governor.js');
  const settings = page.indexOf('js/render-optimization-settings.js');
  const pipeline = page.indexOf('js/world-render-pipeline.js');
  assert.ok(governor > 0, 'the governor ships in the effective script list');
  assert.ok(pipeline > 0 && pipeline < governor && governor < settings, 'it loads after the pipeline and before the Settings registry that exposes it');
  const settingsSource = fs.readFileSync(path.join(__dirname, '../docs/js/render-optimization-settings.js'), 'utf8');
  assert.match(settingsSource, /id: 'adaptiveRenderQuality'[\s\S]{0,700}RenderQualityGovernor\.setEnabled/, 'Settings exposes the switch');
  const pipelineSource = fs.readFileSync(path.join(__dirname, '../docs/js/world-render-pipeline.js'), 'utf8');
  assert.match(pipelineSource, /frameCount: \(\) => stats\.frames/, 'pipeline exposes the world-frame counter the governor reads');
})();

console.log('Render quality governor test passed');
