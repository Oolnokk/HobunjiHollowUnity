'use strict';

const assert = require('node:assert/strict'); // Used for deterministic regression assertions below.
const fs = require('node:fs'); // Used to read the shipped module source under test.
const path = require('node:path'); // Used to resolve the repository-relative review module path.
const vm = require('node:vm'); // Used to execute the browser module in a minimal window-shaped sandbox.

const reviewPath = path.join(__dirname, '..', 'docs', 'js', 'day-progress-review.js'); // Shipped review module parsed and exercised below.
const source = fs.readFileSync(reviewPath, 'utf8'); // Current review module source parsed and exercised below.
const storage = new Map(); // In-memory localStorage replacement used by the module's boot path.
const windowStub = { // Minimal browser-like global required for the module's pure helper surface.
  localStorage: {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
  },
  addEventListener() {},
  __hobunjiPlayerProfile: { worldId: 'test-world' },
};
const documentStub = { // DOM lookups return no UI because these tests cover the pure classification/math seams.
  getElementById() { return null; },
  querySelector() { return null; },
  documentElement: {},
};
const context = { // VM globals matching browser primitives referenced during module initialization.
  window: windowStub,
  document: documentStub,
  console,
  setTimeout,
  clearTimeout,
  Object,
  Math,
  Number,
  String,
  JSON,
  Set,
  WeakSet,
  Promise,
};

new vm.Script(source, { filename: 'day-progress-review.js' });
vm.runInNewContext(source, context, { filename: 'day-progress-review.js' });
const test = windowStub.DayProgressReview?._test; // Public test-only pure helpers exported by the module.
assert(test, 'DayProgressReview exposes its pure regression helpers');

assert.equal(test.rewardBucket('currency', '+24g'), 'money', 'gold-style currency is classified as Money');
assert.equal(test.rewardBucket('currency', '+3 Motes of Prowess'), 'motes', 'Motes of Prowess remain a distinct currency row');
assert.equal(test.rewardBucket('masteryXp', '+2 Hatchet Mastery'), 'masteryXp', 'mastery XP uses its own review bucket');
assert.equal(test.rewardBucket('skillXp', '+5 Farming XP'), 'skillXp', 'ordinary skill XP stays in the skill bucket');
assert.equal(test.rewardBucket('skillXp', '+5 Brindle Mount XP'), 'petXp', 'mount XP is split into the pet-XP review bucket');
assert.equal(test.rewardBucket('skillXp', '+4 Miri Shoulder Pet XP'), 'petXp', 'shoulder-pet XP is split into the pet-XP review bucket');
assert.equal(test.rewardBucket('skillXp', '+6 Kzubu Companion XP'), 'petXp', 'animal-companion XP is split into the pet-XP review bucket');
assert.equal(test.rewardBucket('loot', '+2 Pine Log'), 'items', 'positive loot is classified as received items');

assert.deepEqual(
  JSON.parse(JSON.stringify(test.parseRewardText('+1,250 Farming XP'))),
  { positive: true, amount: 1250, label: 'Farming XP', text: '+1,250 Farming XP' },
  'reward parser preserves labels while accepting comma-separated amounts',
);
assert.deepEqual(
  JSON.parse(JSON.stringify(test.parseRewardText('Pine Log x12'))),
  { positive: true, amount: 12, label: 'Pine Log', text: 'Pine Log x12' },
  'reward parser accepts trailing item counts',
);
assert.equal(test.parseRewardText('-2 Pine Log').positive, false, 'losses are not misreported as received-item gains');

assert.equal(test.representedHour(0), 6, 'continuous review clock begins at the 06:00 raw-day rollover');
assert.equal(test.representedHour(0.75), 24, 'time01 0.75 is continuous hour 24 even though the public full-day clock displays 00:00');
assert.equal(test.representedHour(0.875), 27, 'post-midnight hours stay continuous through the raw 06:00 rollover boundary');
assert.equal(test.crossesCivilMidnight(23.99, 24.01), true, 'continuous natural drift crossing represented midnight opens the review');
assert.equal(test.crossesCivilMidnight(23, 24), true, 'one-hour sleep/wait step from 23:00 to midnight opens the review');
assert.equal(test.crossesCivilMidnight(22, 23), false, 'ordinary pre-midnight clock movement does not open the review');
assert.equal(test.crossesCivilMidnight(24, 25), false, 'post-midnight clock movement does not re-open the same review');
assert.equal(test.rapportConversion(37, 0.10), 4, 'Rapport conversion uses the same Math.round behavior as NpcRapport.settle');
assert.equal(test.rapportConversion(4, 0.10), 0, 'sub-half Favor conversion rounds to zero exactly like the social bridge');

// The review is a hold point REGISTERED on the world clock, not a second clock writer / passage runner: no time01 accessor, no
// capture-phase hijack of the Sleep/Wait Confirm button. Execute the registered gate the way CalendarSystem calls it.
const gates = [];
windowStub.CalendarSystem = { init() {}, registerClockGate(gate) { gates.push(gate); return () => {}; } };
assert.equal(gates.length, 1, 'the module registers exactly one clock gate when CalendarSystem appears');
const gate = gates[0];
assert.equal(gate.id, 'day-progress-review');
let playerBusy = true; // A busy player (menu/dialogue/combat): a natural review waits.
windowStub.CalendarSystem.init({ calendar: { day: 5, time01: 0.5 }, MORNING_HOUR: 6, NIGHT_HOUR: 30, isReviewBlocked: () => playerBusy });
const cavePrompts = []; // advanceCaveMidnight runs at the start of every real review request: proof one was requested.
windowStub.WildlifeSpawn = { advanceCaveMidnight(day) { cavePrompts.push(day); return []; } };
const frame = (fromHour, toHour) => ({ day: 5, fromTime01: (fromHour - 6) / 24, toTime01: (toHour - 6) / 24, fromHour, toHour, minutes: (toHour - fromHour) * 60 });
assert.equal(gate.natural(frame(15.6, 15.84)), false, 'an ordinary natural frame is never held');
assert.equal(gate.natural(frame(23.99, 24.01)), true, 'a natural frame that would cross midnight is held (the clock stays pinned until the review is done)');
assert.equal(cavePrompts.length, 0, 'a busy player (menu/dialogue/combat) is not interrupted: the clock waits at the boundary and retries');
playerBusy = false; // The module keeps these deps; later checks in this file expect an idle player.
const passageStep = (kind, fromHour, toHour, wrapsDay = false) => ({ kind, source: kind, day: 5, fromTime01: (fromHour - 6) / 24, toTime01: (toHour - 6) / 24, fromHour, toHour, wrapsDay });
let gateChecksDone = false; // The async checks below must really finish: an unresolved await would otherwise exit 0 silently.
process.on('exit', () => { if (!gateChecksDone) { console.error('day-progress-review clock gate checks did not complete'); process.exitCode = 1; } });
(async () => {
  await null; // An async function runs synchronously up to its first await: yield so the rest of this file's synchronous cave checks have finished reassigning WildlifeSpawn.
  windowStub.WildlifeSpawn = { advanceCaveMidnight(day) { cavePrompts.push(day); return []; }, caveReviewStatuses: () => [] }; // Observe the review request (the synchronous cave checks above use their own WildlifeSpawn).
  const pending = step => Promise.resolve(gate.beforePassageHour(step)).catch(() => {}); // The presentation layer is absent here; the request itself is what is observable.
  await pending(passageStep('dev', 23, 24));
  await pending(passageStep('blackout', 23, 24));
  assert.equal(cavePrompts.length, 0, 'dev skips and blackouts never open the review');
  await pending(passageStep('sleep', 21, 22));
  await pending(passageStep('wait', 29.5, 30.5, true));
  assert.equal(cavePrompts.length, 0, 'a step that does not contain midnight, or wraps to the next raw day, does not either');
  const awaited = gate.beforePassageHour(passageStep('sleep', 23, 24)); // The review stays open until the player continues, so this promise is the review itself: do not await it here.
  assert.equal(cavePrompts.length, 1, 'the Sleep/Wait hour that crosses midnight requests the review before the hour is advanced');
  assert.equal(typeof awaited.then, 'function', 'and hands CalendarSystem a promise to await');
  assert.equal(gate.natural(frame(15.6, 15.84)), true, 'while that review is open even an ordinary natural frame is held: the clock stays pinned until Continue');
  gateChecksDone = true;
  console.log('day-progress-review clock gate passed');
})().catch(error => { console.error(error); process.exitCode = 1; });

console.log('day-progress-review regression tests passed');

windowStub.WildlifeSpawn = { caveReviewStatuses: () => ['Whispering Stone Cave will collapse in 2 days','Hidden Moon Cave is about to collapse','Broken Thorn Cave has collapsed','<Unsafe> Cave has collapsed'] }; // Runtime cave status provider used by real snapshot and HTML rendering.
const caveSnapshot = test.buildReviewSnapshot({ source:'debug-current' });
assert.equal(caveSnapshot.caves.length,4,'day review includes entered cave lifecycle statuses');
const caveHtml = test.buildReviewHtml(caveSnapshot);
assert(caveHtml.includes('Whispering Stone Cave will collapse in 2 days'));
assert(caveHtml.includes('Hidden Moon Cave is about to collapse'));
assert(caveHtml.includes('Broken Thorn Cave has collapsed'));
assert(caveHtml.includes('&lt;Unsafe&gt; Cave has collapsed'),'cave names are HTML escaped');

// Exercise the actual review request to prove the lifecycle uses the civil-midnight gate, not the 06:00 day callback.
const requestSource = source.slice(source.indexOf('  function requestMidnightReview('),source.indexOf('  function sampleSnapshot(')); // Real request function executed with lightweight presentation stand-ins.
const midnightCalls = []; // Captures the midnight ordinal supplied before the snapshot is shown.
const requestContext = { window:{WildlifeSpawn:{advanceCaveMidnight(day){midnightCalls.push(day);return ['Test Cave has collapsed'];}}}, loadState(){}, syncLedgerDay(){}, currentDayKey:()=> 'world:14', civilOrdinal:()=>14, state:{reviewedDayKey:null}, activeReviewPromise:null, reviewInterruptionBlocked:()=>false, buildReviewSnapshot:meta=>meta, showSnapshot:snapshot=>snapshot, log(){} }; // Snapshot stand-ins avoid unrelated DOM animation in the gate regression.
vm.runInNewContext(requestSource+'result=requestMidnightReview({source:"natural"});',requestContext);
assert.deepEqual(midnightCalls,[15],'review advances the arriving civil midnight exactly once');
assert.equal(requestContext.result.caveStatuses[0],'Test Cave has collapsed','the same midnight result is displayed in the review');

// Blocked natural requests neither finalize cave deadlines nor freeze a premature snapshot.
requestContext.reviewInterruptionBlocked = () => true;
midnightCalls.length = 0;
vm.runInNewContext(requestSource+'result=requestMidnightReview({source:"natural"});',requestContext);
assert.equal(midnightCalls.length, 0, 'blocked review leaves cave deadlines untouched until it opens');
windowStub.Fishing = { state: { active: true, phase: 'waiting' } };
assert.equal(test.reviewInterruptionBlocked(), true, 'waiting for a bite blocks interruption');
windowStub.Fishing.state.phase = 'caught';
assert.equal(test.reviewInterruptionBlocked(), true, 'catch showoff also blocks interruption');
windowStub.Fishing.state = null;
windowStub.ControllerUI = { isActive: () => true };
assert.equal(test.reviewInterruptionBlocked(), true, 'open controller menus block interruption');
windowStub.ControllerUI.isActive = () => false;
assert.equal(test.reviewInterruptionBlocked(), false, 'review can resume after activity closes');
const guardSource = source.slice(source.indexOf('  function reviewInterruptionBlocked('), source.indexOf('  function requestMidnightReview(')); // Executes the injected gameplay guard as shipped.
const guardContext = { window: {}, calendarDeps: { isReviewBlocked: () => true } }; // Combat/menu ownership is provided by the live game closure.
vm.runInNewContext(guardSource, guardContext);
assert.equal(guardContext.reviewInterruptionBlocked(), true, 'gameplay combat/menu guard defers review');
guardContext.calendarDeps.isReviewBlocked = () => false;
assert.equal(guardContext.reviewInterruptionBlocked(), false, 'review unblocks when combat and menus finish');

// Input shield: events aimed outside the open review must never reach the dialogue/cutscene underneath.
const shieldSource = source.slice(source.indexOf('  function installReviewInputShield('), source.indexOf('  function gainRows(')); // Executes the shield as shipped.
const shieldListeners = {}; // type -> capture handler registered on window.
const reviewRootStub = { classList: { contains: name => name === 'open' }, contains: node => node === reviewInside };
const reviewInside = { id: 'inside' };
const continueStub = { classList: { contains: () => false } };
const shieldContext = {
  REVIEW_ROOT_ID: 'review-root',
  activeReviewPromise: {},
  fastForwardReveal: false,
  finishActiveReview() { shieldContext.finished = true; },
  document: { getElementById: id => (id === 'review-root' ? reviewRootStub : id === 'dayReviewContinue' ? continueStub : null) },
  window: { addEventListener(type, handler) { shieldListeners[type] = handler; } },
};
vm.runInNewContext(`${shieldSource}\ninstallReviewInputShield();`, shieldContext);
const fakeEvent = (type, key, target) => ({ type, key, target, stopped: false, preventDefault() {}, stopImmediatePropagation() { this.stopped = true; } });
const escape = fakeEvent('keydown', 'Escape', {});
shieldListeners.keydown(escape);
assert.equal(escape.stopped, true, 'Escape outside the review is swallowed so it cannot close the dialogue below');
assert.equal(vm.runInContext('fastForwardReveal', vm.createContext(shieldContext)), true, 'Escape while revealing only fast-forwards the review');
const outsideClick = fakeEvent('click', undefined, {});
shieldListeners.click(outsideClick);
assert.equal(outsideClick.stopped, true, 'clicks outside the review are swallowed');
const insideClick = fakeEvent('click', undefined, reviewInside);
shieldListeners.click(insideClick);
assert.equal(insideClick.stopped, false, 'events inside the review still work');
shieldContext.activeReviewPromise = null;
const idleKey = fakeEvent('keydown', 'Escape', {});
shieldListeners.keydown(idleKey);
assert.equal(idleKey.stopped, false, 'with no review active the shield passes input through');
