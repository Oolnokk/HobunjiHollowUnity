'use strict';
const assert = require('node:assert/strict'); // Assertions for real composer queue behavior.
const fs = require('node:fs'); // Read the shipped compositor, not a duplicate scheduler.
const vm = require('node:vm'); // Execute the production queue in a minimal browser-like context.

const source = fs.readFileSync('docs/js/creature-genetics-render.js', 'utf8'); // Authoritative animal colors/patterns compositor.
const start = source.indexOf('  function safePrefetchPlayerPetFrameAssets('); // Reuses the real scheduler without recreating its implementation.
const stop = source.indexOf('  async function composeFrameNow(', start); // Substitutes only the heavyweight canvas renderer.
assert(start >= 0 && stop > start, 'animal renderer must contain the priority queue');
const scheduler = source.slice(start, stop); // Includes the exact queue priorities, fairness and promotion code.

function harness(failFrame = null, failPrefetch = false, blockFrame = null) {
  const calls = []; // Records the order complete animal frames are actually composed.
  const prefetch = []; // Records which owned pets have their artwork loaded early.
  let releaseImage;
  const image = { fetchPriority: 'auto' }; // Simulates an already-pending source image.
  const imageGate = new Promise(resolve => { releaseImage = resolve; });
  const context = { calls, prefetch, failFrame, failPrefetch, blockFrame, image, imageGate, Date, Promise, console, window: {} }; // No DOM or real network needed for scheduling.
  vm.runInNewContext(
    [
      "function genotypeSignature(kind, genes) { return genes?.sig || 'same'; }",
      "function eyeStateKey(state) { return state ? 'b' : 'o'; }",
      "function prefetchPlayerPetFrameAssets(kind, frame) { prefetch.push(kind + '/' + frame); if (failPrefetch) throw new Error('optional image lookup unavailable'); }",
      "const pendingImages = new Map([['blocked.png',image]]);",
      "function docsUrl(url) { return url; }",
      "function loadImage() { return imageGate; }",
      "async function composeFrameNow(kind, frame) { calls.push(frame); if (frame === blockFrame) await loadComposeImage('blocked.png'); if (frame === failFrame) throw new Error('incomplete colors or patterns'); return frame; }",
      scheduler,
      "globalThis.api = { composeFrame, promoteFrame, snapshot: () => ({ pending: composePending, active: composeActive, pixelPriority: activeComposePriority, failures: composeFailures, petStarts: composePetStarts, promotions: composePromotions }) };",
    ].join('\n'),
    context,
    { filename: 'creature-genetics-render.js (real scheduler)' },
  );
  return { ...context, api: context.api, releaseImage };
}

async function checkPriorities() {
  const h = harness(); // Source-executed single-job priority behavior.
  const jobs = [
    h.api.composeFrame('wolf', 'wild1', { sig: 'w1' }),
    h.api.composeFrame('wolf', 'wild2', { sig: 'w2' }),
    h.api.composeFrame('wolf', 'owned', { sig: 'p' }, false, { priority: 'pet' }),
    h.api.composeFrame('wolf', 'farm', { sig: 'f' }, false, { priority: 'farm' }),
  ];
  assert.equal((await Promise.all(jobs)).join(','), 'wild1,wild2,owned,farm', 'each consumer receives its own correct composition');
  assert.equal(h.calls.join(','), 'owned,farm,wild1,wild2', 'complete pet appearance outranks farm animals and wildlife');
  assert.equal(h.prefetch.join(','), 'wolf/owned', 'prefetch only player-owned appearance art');
  assert.equal(h.api.snapshot().pending, 0);
  assert.equal(h.api.snapshot().active, 0);
}
async function checkFairness() {
  const h = harness(); // No farm/wildlife starvation during many pet requests.
  const jobs = [];
  for (let i = 1; i <= 5; i++) jobs.push(h.api.composeFrame('wolf', 'pet' + i, { sig: 'p' + i }, false, 'pet'));
  jobs.push(h.api.composeFrame('wolf', 'wild', { sig: 'w' }));
  await Promise.all(jobs);
  assert.equal(h.calls.join(','), 'pet1,pet2,pet3,pet4,wild,pet5', 'four-pet burst gives non-pet work a fairness turn');
}
async function checkPromotionAndRetry() {
  const h = harness('bad'); // A wild request upgraded by a pet must not be composited twice.
  const jobs = [
    h.api.composeFrame('wolf', 'wild', { sig: 'w' }),
    h.api.composeFrame('wolf', 'promoted', { sig: 'p' }),
    h.api.composeFrame('wolf', 'bad', { sig: 'b' }),
  ];
  assert.equal(h.api.promoteFrame('wolf', 'promoted', 'p', false, 'pet'), true);
  assert.equal(h.api.promoteFrame('wolf', 'promoted', 'p', false, 'pet'), false, 'second promotion does not duplicate/reorder completed request');
  const settled = await Promise.allSettled(jobs);
  assert.equal(h.calls.join(','), 'promoted,wild,bad');
  assert.equal(settled[2].status, 'rejected', 'failed composite must reject instead of caching incomplete patterns');
  assert.equal(settled[0].status, 'fulfilled');
  assert.equal(h.api.snapshot().failures, 1);
  assert.equal(h.api.snapshot().promotions, 1);
  assert.equal(h.prefetch.join(','), 'wolf/promoted', 'promoting an in-flight wildlife request begins the required pet pattern downloads');
  assert.equal(h.api.snapshot().pending, 0, 'failed work always releases the queue');
}
async function checkOptionalPrefetchFailure() {
  const h = harness(null, true); // Source-art discovery is advisory; a missing CDN file must not strand a pet's compositor job.
  const jobs = [
    h.api.composeFrame('wolf', 'wild', { sig: 'w' }),
    h.api.composeFrame('wolf', 'promoted', { sig: 'p' }),
    h.api.composeFrame('wolf', 'owned', { sig: 'pet' }, false, { priority: 'pet' }),
  ];
  assert.equal(h.api.promoteFrame('wolf', 'promoted', 'p', false, 'pet'), true,
    'an optional prefetch failure must not prevent wild-to-pet queue promotion');
  const frames = await Promise.all(jobs); // Both direct and promoted pet work still reaches the canonical renderer.
  assert.equal(frames.join(','), 'wild,promoted,owned');
  assert.equal(h.calls.join(','), 'promoted,owned,wild', 'an earlier promoted pet retains FIFO order ahead of a later pet request');
  assert.equal(h.api.snapshot().pending, 0);
  assert.equal(h.api.snapshot().failures, 0, 'only actual pixel-compose failures count as failures');
}
async function checkDistanceAndInitialAppearance() {
  const h = harness();
  const req = (frame, options) => h.api.composeFrame('wolf', frame, {sig:frame}, false, options);
  const jobs = [req('far', {distanceSquared:10000}), req('farm', {priority:'farm',distanceSquared:64}),
    req('near', {distanceSquared:4}), req('pet-animation','pet'),
    req('companion',{priority:'pet-initial',distanceSquared:1}), req('shoulder',{priority:'pet-initial',distanceSquared:0}),
    req('shared',{distanceSquared:1000})];
  assert.equal(h.api.promoteFrame('wolf','shared','shared',false,{distanceSquared:2}),true);
  await Promise.all(jobs);
  assert.equal(h.calls.join(','),'shoulder,companion,pet-animation,shared,near,farm,far');
  assert.equal(h.api.snapshot().pending,0);
}
async function checkVisibleInitialAppearance() {
  const h=harness();
  const req=(frame,priority,distanceSquared)=>h.api.composeFrame('animal',frame,{sig:frame},false,{priority,distanceSquared});
  const jobs=[req('distant','normal',90000),req('extra-run','pet',1),
    req('near-far','near-initial',500),req('near-close','near-initial',25),
    req('companion','pet-initial',1),req('shoulder-idle','shoulder-initial',0),req('shoulder-run','shoulder-initial',0)];
  await Promise.all(jobs);
  assert.equal(h.calls.join(','),'shoulder-idle,shoulder-run,companion,near-close,distant,near-far,extra-run','required shoulder frames and near first appearances come before extra animation, with a fairness turn');
  assert.equal(h.api.snapshot().pending,0);
}
async function checkActiveImagePromotionAndInitialFairness() {
  const h = harness(null, false, 'blocked');
  const blocked = h.api.composeFrame('animal','blocked',{sig:'blocked'});
  await Promise.resolve();
  assert.equal(h.image.fetchPriority,'auto');
  assert.equal(h.api.promoteFrame('animal','blocked','blocked',false,'pet-initial'),true,'a consumer can promote an already-running shared wildlife texture');
  assert.equal(h.image.fetchPriority,'high');
  assert.equal(h.api.promoteFrame('animal','blocked','blocked',false,'pet-initial'),false,'repeated active promotion is idempotent');
  const shoulder = h.api.composeFrame('animal','shoulder',{sig:'s'},false,'shoulder-initial');
  assert.equal(h.image.fetchPriority,'high','urgent arrival promotes exact in-flight image of its serial dependency');
  h.releaseImage();
  await Promise.all([blocked,shoulder]);
  assert.equal(h.calls.join(','),'blocked,shoulder','joining an active texture never starts a second composition');
  const dependency = harness(null,false,'wild');
  const wild = dependency.api.composeFrame('animal','wild',{sig:'w'});
  await Promise.resolve();
  const owned = dependency.api.composeFrame('animal','owned',{sig:'p'},false,'shoulder-initial');
  assert.equal(dependency.image.fetchPriority,'high','a different running wildlife dependency is promoted too');
  dependency.releaseImage();
  await Promise.all([wild,owned]);
  const f = harness();
  const jobs = [];
  for(let i=0;i<8;i++)jobs.push(f.api.composeFrame('animal','initial'+i,{sig:String(i)},false,'shoulder-initial'));
  jobs.push(f.api.composeFrame('animal','old-animation',{sig:'old'},false,'pet'));
  await Promise.all(jobs);
  assert.equal(f.calls[4],'old-animation','continuous initial requests do not starve an older animation');
}
async function checkAnimationDependency() {
  const h=harness(null,false,'blocked');
  const blocked=h.api.composeFrame('animal','blocked',{sig:'w'});
  await Promise.resolve();
  assert.equal(h.api.snapshot().pixelPriority,0);
  const owned=h.api.composeFrame('animal','owned',{sig:'p'},false,'pet');
  assert.equal(h.api.snapshot().pixelPriority,2,'animation inherits the active serial dependency');
  assert.equal(h.image.fetchPriority,'auto','only initial art raises network priority');
  h.releaseImage();
  await Promise.all([blocked,owned]);
  assert.equal(h.api.snapshot().pixelPriority,0,'donation expires when the job settles');
}
(async () => {
  await checkAnimationDependency();
  await checkActiveImagePromotionAndInitialFairness();
  await checkVisibleInitialAppearance();
  await checkDistanceAndInitialAppearance();
  await checkPriorities();
  await checkFairness();
  await checkPromotionAndRetry();
  await checkOptionalPrefetchFailure();
  console.log('Animal colors, patterns, pet-first scheduling, fairness, promotion and retry passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
