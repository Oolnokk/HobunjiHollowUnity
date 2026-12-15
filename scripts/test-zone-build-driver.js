#!/usr/bin/env node
'use strict';
// ZoneBuildDriver (js/zone-build-driver.js): one resumable build per key, run to completion in one call or one phase per call,
// never built twice, never resuming a generator that is mid-execution. Executes the shipped module.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ctx = { window: {}, console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs/js/zone-build-driver.js'), 'utf8'), ctx);
const { create } = ctx.window.ZoneBuildDriver;
const plain = value => JSON.parse(JSON.stringify(value)); // The module's own objects come from another realm.

// A build that logs each phase and finishes with a result carrying its arguments.
function makeBuild(log, { failAt = null, phases = 3, cached = null } = {}) {
  return function* (key, a, b) {
    log.push(`start:${key}`);
    if (cached?.has(key)) return cached.get(key);
    for (let i = 1; i <= phases; i++) {
      if (failAt === i) throw new Error(`boom:${i}`);
      log.push(`phase${i}:${key}`);
      yield;
    }
    const info = { key, a, b };
    cached?.set(key, info);
    return info;
  };
}

assert.throws(() => create({}), /needs makeStages/, 'makeStages is required'); // Matched by message: the error comes from the vm's realm, so instanceof would not hold.
assert.throws(() => create({ makeStages: 5 }), /needs makeStages/);
assert.ok(Object.isFrozen(ctx.window.ZoneBuildDriver) && Object.isFrozen(create({ makeStages: makeBuild([]) })), 'the public surface is frozen');

// ── run(): with nothing in flight it is the old single function ──────────────────────────────────────────────
{
  const log = [];
  const driver = create({ makeStages: makeBuild(log) });
  const info = driver.run('zoneA', 4, 5);
  assert.deepEqual(plain(info), { key: 'zoneA', a: 4, b: 5 }, 'returns the generator result with the caller\'s arguments');
  assert.deepEqual(log, ['start:zoneA', 'phase1:zoneA', 'phase2:zoneA', 'phase3:zoneA'], 'every phase ran, in order, synchronously');
  assert.equal(driver.isPending('zoneA'), false, 'a synchronous build is never left registered');
  assert.equal(plain(driver.snapshot()).completed, 1);
}

// ── step(): one phase per call, finishing with the result ────────────────────────────────────────────────────
{
  const log = [];
  const driver = create({ makeStages: makeBuild(log) });
  assert.deepEqual(plain(driver.step('zoneA')), { done: false }, 'the first call runs the first phase and returns');
  assert.deepEqual(log, ['start:zoneA', 'phase1:zoneA']);
  assert.equal(driver.isPending('zoneA'), true);
  assert.equal(driver.step('zoneA').done, false);
  assert.equal(driver.step('zoneA').done, false);
  assert.deepEqual(log, ['start:zoneA', 'phase1:zoneA', 'phase2:zoneA', 'phase3:zoneA'], 'one phase per call, no restart');
  const last = driver.step('zoneA');
  assert.equal(last.done, true);
  assert.deepEqual(plain(last.value), { key: 'zoneA' });
  assert.equal(driver.isPending('zoneA'), false, 'finished builds are released');
}

// ── run() while a stepped build is part-way finishes THAT build: a zone is never built twice ─────────────────
{
  const log = [], adopted = [];
  const driver = create({ makeStages: makeBuild(log), onAdopt: (key, info, a, b) => adopted.push([key, info.key, a, b]) });
  driver.step('zoneA'); driver.step('zoneA');
  const info = driver.run('zoneA', 7, 8);
  assert.deepEqual(log, ['start:zoneA', 'phase1:zoneA', 'phase2:zoneA', 'phase3:zoneA'], 'one generator, started once, finished by the synchronous caller');
  assert.deepEqual(plain(info), { key: 'zoneA' }, 'the result is the stepped build\'s (it started without the caller\'s arguments)');
  assert.deepEqual(plain(adopted), [['zoneA', 'zoneA', 7, 8]], 'the caller is told it adopted a build, with ITS arguments, so it can apply them (arrival focus)');
  assert.equal(driver.isPending('zoneA'), false);
  assert.equal(plain(driver.snapshot()).adopted, 1);
  driver.run('zoneB');
  assert.equal(adopted.length, 1, 'an ordinary synchronous run is not an adoption');
}

// ── Different keys are independent ───────────────────────────────────────────────────────────────────────────
{
  const log = [];
  const driver = create({ makeStages: makeBuild(log) });
  driver.step('A'); driver.step('B');
  assert.deepEqual(plain(driver.snapshot().pending).map(p => [p.key, p.phases]), [['A', 1], ['B', 1]]);
  driver.run('A');
  assert.equal(driver.isPending('B'), true, 'finishing A leaves B alone');
}

// ── A build that is already complete (a cached scene) is done on its first step ──────────────────────────────
{
  const log = [], cached = new Map([['zoneA', { key: 'zoneA', hit: true }]]);
  const driver = create({ makeStages: makeBuild(log, { cached }) });
  const result = driver.step('zoneA');
  assert.equal(result.done, true);
  assert.equal(result.value.hit, true);
  assert.equal(driver.isPending('zoneA'), false, 'nothing is left registered for a build that finished immediately');
  assert.deepEqual(log, ['start:zoneA']);
}

// ── A throwing phase clears the record; the next call starts over ────────────────────────────────────────────
{
  const log = [];
  let failAt = 2;
  const driver = create({ makeStages: (key, ...args) => makeBuild(log, { failAt })(key, ...args) });
  driver.step('zoneA');
  assert.throws(() => driver.step('zoneA'), /boom:2/);
  assert.equal(driver.isPending('zoneA'), false, 'a failed build is not left half-registered');
  failAt = null;
  log.length = 0;
  assert.equal(driver.step('zoneA').done, false);
  assert.deepEqual(log, ['start:zoneA', 'phase1:zoneA'], 'the retry is a fresh build');
  failAt = 1;
  assert.throws(() => driver.run('zoneB'), /boom:1/, 'a synchronous build propagates its error');
  assert.equal(driver.isPending('zoneB'), false);
  assert.equal(plain(driver.snapshot()).failed, 2);
}

// ── Re-entrancy: a lookup from INSIDE the build never resumes the generator that is executing ────────────────
{
  const log = [];
  let driver, nestedResult, nestedStep, entered = false;
  function* nesting(key) {
    log.push(`start:${key}`);
    yield;
    if (!entered) {
      entered = true;                      // set first: the independent inner build below runs this same code
      nestedStep = driver.step(key);       // inside the running phase: reported as nested, nothing resumed
      nestedResult = driver.run(key);      // inside the running phase: an independent build, as the old function did
    }
    yield;
    return { key, depth: log.length };
  }
  driver = create({ makeStages: key => nesting(key) });
  assert.doesNotThrow(() => { driver.step('zoneA'); driver.step('zoneA'); });
  assert.equal(nestedStep.done, false);
  assert.equal(nestedStep.nested, true, 'a step from inside the build is refused rather than resuming a running generator');
  assert.equal(nestedResult.key, 'zoneA', 'a run from inside the build completes on its own');
  assert.equal(driver.step('zoneA').done, true, 'and the outer build still finishes');
  assert.equal(driver.isPending('zoneA'), false);
  assert.ok(plain(driver.snapshot()).nested >= 2);
}

// ── createPhaseCollector: a stepped build registers what its PHASES built, not what landed in the gaps ─────────
{
  const { createPhaseCollector } = ctx.window.ZoneBuildDriver;
  const node = (name, userData = {}) => ({ name, userData, children: [], add(child) { this.children.push(child); return child; },
    traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); } });
  const pickers = { occlusion: o => (o.userData.cameraObstacle ? o : undefined), canopy: o => o.userData.canopyClamp, cull: o => (o.userData.cullSphere ? o : undefined) };
  const names = list => Array.from(list, o => o.name ?? o); // Array.from: the module's arrays are from another realm, so .map would be too

  const scene = node('scene');
  scene.add(node('light'));
  const old = scene.add(node('oldGroup'));            // exists before the build starts
  const collector = createPhaseCollector(scene, pickers);
  collector.begin();
  scene.add(node('tree1', { cullSphere: { x: 0 } }));
  old.add(node('nestedRuin', { cameraObstacle: true })); // added during the phase, UNDER an older group
  scene.add(node('bush', { canopyClamp: 'canopy-1' }));
  collector.end();
  assert.deepEqual(names(collector.found.cull), ['tree1']);
  assert.deepEqual(names(collector.found.occlusion), ['nestedRuin'], 'a descendant of an older group, added by the phase, is found');
  assert.deepEqual(plain(collector.found.canopy), ['canopy-1'], 'pickers can return a value other than the object');

  // Between phases the game keeps running and an asset finishes loading: a path-brick chunk carries a cullSphere and a ruin piece
  // is a camera obstacle. Neither was built by a phase, so neither is registered (the one-task build never registers them either).
  scene.add(node('PathBrickSurfaceChunk', { cullSphere: { x: 1 } }));
  old.add(node('lateRuinPiece', { cameraObstacle: true }));
  collector.begin();
  scene.add(node('tree2', { cullSphere: { x: 2 } }));
  collector.end();
  collector.end(); // idempotent: a repeated end() cannot register the same object twice
  assert.deepEqual(names(collector.found.cull), ['tree1', 'tree2'], 'the late chunk is excluded; the second phase\'s tree is included once');
  assert.deepEqual(names(collector.found.occlusion), ['nestedRuin'], 'the late ruin piece is excluded');

  // Sensitivity: without the begin() snapshot the late arrivals WOULD be registered, which is the regression this guards.
  const careless = createPhaseCollector(scene, pickers);
  careless.end();
  assert.ok(names(careless.found.cull).includes('PathBrickSurfaceChunk'), 'a collector that never snapshotted would pick up the late path-brick chunk');
}

console.log('zone build driver tests passed');
