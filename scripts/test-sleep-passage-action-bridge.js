'use strict';

const assert = require('node:assert/strict'); // Deterministic assertions for the farmhouse-bed compatibility bridge.
const fs = require('node:fs'); // Reads the shipped bridge and bootstrap source.
const path = require('node:path'); // Resolves repository-relative paths.
const vm = require('node:vm'); // Executes the browser bridge against a small fake DOM/input surface.

const root = path.resolve(__dirname, '..');
const bridgeSource = fs.readFileSync(path.join(root, 'docs/js/sleep-passage-action-bridge.js'), 'utf8');
const controllerBridgeSource = fs.readFileSync(path.join(root, 'docs/js/controller-modern-flow-bridge.js'), 'utf8'); // Verifies controller Sleep is claimed before legacy gameplay dispatch.
const loaderSource = fs.readFileSync(path.join(root, 'docs/js/combat/combat-config-loader.js'), 'utf8');

assert.doesNotThrow(() => new vm.Script(bridgeSource), 'sleep passage action bridge parses');
assert.doesNotThrow(() => new vm.Script(controllerBridgeSource), 'controller modern-flow bridge parses');
assert.match(loaderSource, /sleep-passage-action-bridge\.js\?v=[A-Za-z0-9_.-]+/, 'runtime bootstrap loads the bed sleep bridge with a cache-busted URL');
assert.match(controllerBridgeSource, /function tryOpenBedSleep\(frame\)[\s\S]*?openSharedSleepPassage/, 'controller bridge routes rendered bed Sleep through the shared passage bridge');
assert.match(controllerBridgeSource, /if \(tryOpenBedSleep\(frame\)\) return;/, 'controller bed Sleep is claimed before generic gameplay action dispatch');

function makeButton(id, label, key, action = 'obj_interact') {
  const button = {
    id,
    dataset: { action },
    textContent: `[${key}] ${label}`,
    classList: { contains: () => false },
    querySelector(selector) {
      if (selector === '.abt-label') return { textContent: label };
      if (selector === '.abt-key') return { textContent: `[${key}]` };
      return null;
    },
    closest(selector) { return selector === 'button' ? button : null; },
  };
  return button;
}

const listeners = { window: {}, document: {} };
const buttons = new Map();
let opened = [];
const plain = value => JSON.parse(JSON.stringify(value)); // The bridge runs in its own vm realm; compare data, not prototypes.
let contexts = []; // What each open handed CalendarSystem as the passage's initiating context.
const TARGET_BED = Object.freeze({ id: 'decor_bed1', key: 'basicBed', areaId: 'interior', col: 4, row: 3, ownerPieceId: 'room_1' }); // The bed the Sleep button targets.
let passageOpen = false; // Mirrors whether the shared Sleep modal has replaced the bed action after pointer/key release.
const arcCalls = { openTool: 0, openItem: 0, close: 0, scrollTool: [], scrollItem: [] }; // Verifies E/Q hold selectors survive early Sleep interception.
const documentStub = {
  baseURI: 'https://example.test/docs/',
  head: { appendChild() {} },
  createElement() { return { dataset: {}, addEventListener() {} }; },
  getElementById(id) { return buttons.get(id) || null; },
  querySelector(selector) { return selector === '.time-passage-backdrop.open' && passageOpen ? {} : null; },
  addEventListener(type, handler) { listeners.document[type] = handler; },
};
const windowStub = {
  CalendarSystem: {
    openTimePassage(kind, context) {
      opened.push(kind);
      contexts.push(context ?? null);
      passageOpen = true;
      return true;
    },
  },
  _desktopSelectionArc: {
    openTool() { arcCalls.openTool += 1; },
    openItem() { arcCalls.openItem += 1; },
    close() { arcCalls.close += 1; },
    scrollTool(direction) { arcCalls.scrollTool.push(direction); },
    scrollItem(direction) { arcCalls.scrollItem.push(direction); },
  },
  addEventListener(type, handler) { listeners.window[type] = handler; },
  removeEventListener(type, handler) { if (listeners.window[type] === handler) delete listeners.window[type]; },
};

vm.runInNewContext(fs.readFileSync(path.join(root,'docs/js/world-action-input-claims.js'),'utf8'), {window:windowStub,document:documentStub,console});
vm.runInNewContext(bridgeSource, {
  window: windowStub,
  document: documentStub,
  URL,
  Object,
  Number,
  String,
  RegExp,
  Date,
  console,
  setTimeout,
  clearTimeout,
}, { filename: 'sleep-passage-action-bridge.js' });

const bridge = windowStub.HobunjiSleepPassageActionBridge;
assert.equal(bridge?.version, 5, 'bridge installs current farmhouse sleep interception');
bridge.setSleepTargetProvider(() => TARGET_BED); // game.js registers the real one: the interactable under the reticle.

const f3Sleep = makeButton('btnAction3', 'Sleep', 'F3');
buttons.set('btnAction3', f3Sleep);
assert.equal(bridge._test.buttonShowsSleep(f3Sleep), true, 'Sleep world action is recognized');
assert.equal(bridge._test.displayedKeyCode(f3Sleep), 'F3', 'Sleep uses its displayed physical key instead of assuming E');

function inputEvent(code, target = null, extra = {}) {
  return {
    code,
    target,
    repeat: false,
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true; },
    stopImmediatePropagation() { this.stopped = true; },
    ...extra,
  };
}

const f3Down = inputEvent('F3');
listeners.window.keydown(f3Down);
assert.equal(f3Down.prevented, true, 'non-E Sleep key is captured before legacy game input');
assert.equal(f3Down.stopped, true, 'legacy whole-day sleep handler cannot receive captured Sleep press');
assert.deepEqual(opened, [], 'shared passage waits for key release like the existing tap behavior');

const f3Up = inputEvent('F3');
listeners.window.keyup(f3Up);
assert.deepEqual(opened, ['sleep'], 'releasing the displayed Sleep key opens CalendarSystem shared Sleep passage');
assert.deepEqual(plain(contexts.at(-1)), { bed: TARGET_BED }, 'non-E bed Sleep hands CalendarSystem the bed the button targets');

opened = [];
passageOpen = false;
contexts = [];
buttons.clear();
const eSleep = makeButton('btnAction1', 'Sleep', 'E');
buttons.set('btnAction1', eSleep);
const eDown = inputEvent('KeyE');
listeners.window.keydown(eDown);
assert.equal(eDown.prevented, true, 'default E Sleep is captured by the parser-time bridge before legacy sleepInBed');
assert.equal(eDown.stopped, true, 'default E Sleep cannot leak to the legacy whole-night handler');
assert.deepEqual(opened, [], 'E Sleep also waits for release');
const eUp = inputEvent('KeyE');
listeners.window.keyup(eUp);
assert.deepEqual(opened, ['sleep'], 'releasing E opens the shared Sleep duration passage');
assert.deepEqual(plain(contexts.at(-1)), { bed: TARGET_BED }, 'E bed Sleep hands over the same bed');

assert.equal(listeners.window.wheel, undefined, 'page wheel scrolling never waits on Sleep input while nothing is armed');
opened = [];
passageOpen = false;
contexts = [];
const eHoldDown = inputEvent('KeyE');
listeners.window.keydown(eHoldDown);
const wheel = inputEvent('', null, { deltaY: 1 });
listeners.window.wheel(wheel);
assert.equal(wheel.prevented, true, 'wheel during held E remains owned by the selector flow');
assert.equal(arcCalls.openTool, 1, 'held E still opens the tool selection arc');
assert.deepEqual(arcCalls.scrollTool, [-1], 'held E wheel still scrolls the tool selection arc');
const eHoldUp = inputEvent('KeyE');
listeners.window.keyup(eHoldUp);
assert.equal(arcCalls.close, 1, 'releasing held E closes the selection arc');
assert.equal(listeners.window.wheel, undefined, 'the non-passive wheel listener is removed once no Sleep key is armed');
assert.deepEqual(opened, [], 'holding E for tool selection never sleeps');
assert.deepEqual(contexts, [], 'tool selection opens nothing and hands nothing over');

opened = [];
passageOpen = false;
buttons.clear();
const qSleep = makeButton('btnAction2', 'Sleep', 'Q');
buttons.set('btnAction2', qSleep);
const nested = { closest: selector => selector === 'button' ? qSleep : null };
const pointerDown = inputEvent('', nested, { type: 'pointerdown' });
listeners.document.pointerdown(pointerDown);
assert.equal(pointerDown.prevented, true, 'bed pointer press is captured before legacy pointer handlers');
assert.deepEqual(opened, [], 'pointer press alone does not open Sleep');
const pointerUp = inputEvent('', nested, { type: 'pointerup' });
listeners.document.pointerup(pointerUp);
assert.equal(pointerUp.prevented, true, 'bed pointer release is captured before legacy pointer handlers');
assert.deepEqual(opened, ['sleep'], 'bed pointer release opens the shared Sleep passage');
assert.deepEqual(plain(contexts.at(-1)), { bed: TARGET_BED }, 'pointer bed Sleep hands over the bed');
const trailingClick = inputEvent('', nested, { type: 'click' });
listeners.document.click(trailingClick);
assert.equal(trailingClick.prevented, true, 'trailing click stays consumed after pointerup opened the modal');
assert.equal(trailingClick.stopped, true, 'trailing click cannot reach legacy sleepInBed after the modal opens');
assert.deepEqual(opened, ['sleep'], 'trailing click does not double-open Sleep');

passageOpen = false;
buttons.clear();
const inspect = makeButton('btnAction1', 'Inspect', 'E', 'obj_interact');
buttons.set('btnAction1', inspect);
const unrelatedClick = inputEvent('', { closest: () => inspect });
listeners.document.click(unrelatedClick);
assert.equal(unrelatedClick.prevented, false, 'non-Sleep interactions remain untouched');
assert.deepEqual(opened, ['sleep'], 'non-Sleep interactions never open passage');

console.log('farmhouse bed shared Sleep passage regression passed');

// Generic Interact (controller A) bypasses the action-slot bridge and calls
// the actual furniture callback. Exercise that production callback too.
const gameSource = fs.readFileSync(path.join(__dirname, '../docs/game.js'), 'utf8');
const bedStart = gameSource.indexOf('function makePlacedBedInteractable(');
const bedEnd = gameSource.indexOf('function getInteriorInteractableAt(', bedStart);
assert.ok(bedStart >= 0 && bedEnd > bedStart);
let ownedBedHome = null; // The actual bed callback uses the active household's authority.
const bedCallback = vm.runInNewContext('(' + gameSource.slice(bedStart, bedEnd).trim() + ')', {
  window: { FarmAccess: { ownsHome: id => id === ownedBedHome }, HobunjiSleepPassageActionBridge: bridge, FarmAnimals: { isHarvesting: () => false }, Mounts: { rideState: 'none' } },
  sitInteraction: false, dialogueOpen: false, furnitureHomeId: obj => obj.homeId || null,
});
for (const key of ['basicBed', 'doubleBed', 'bedroll']) {
  passageOpen = false;
  opened = [];
  const result = bedCallback({ key }, 'interior').onAction('obj_interact');
  assert.equal(result.ok, true);
  assert.deepEqual(opened, ['sleep'], key + ' generic Interact opens the duration selector');
  assert.equal(contexts.at(-1)?.bed?.key, key, 'the bed interactable passes its own descriptor (not whatever the provider says)');
}
passageOpen = false;
assert.equal(bedCallback({ key: 'basicBed', homeId: 'home:resident' }, 'interior').onAction('obj_interact').ok, false);
ownedBedHome = 'home:resident';
bedCallback({ key: 'basicBed', homeId: 'home:resident' }, 'interior').onAction('obj_interact');
assert.equal(contexts.at(-1)?.bed?.homeId, 'home:resident', 'the actual cabin bed identity reaches the sleep bridge');
assert.doesNotMatch(gameSource, /function (?:sleepInBed|performSleepToMorning|bedSleepGate)\(/, 'no legacy automatic morning skip remains in gameplay');


// Exercise the real generic Interact dispatch, not just its furniture callback.
const interactStart = gameSource.indexOf('function runInteractAction()');
const interactEnd = gameSource.indexOf('function cycleActiveTool(', interactStart);
assert.ok(interactStart >= 0 && interactEnd > interactStart);
let jumpCount = 0;
let quickDrinkActive = false; // Supplies the real Interact dispatcher's quick-potion ownership check.
let candidateReads = 0; // Confirms a blocked Interact does not even resolve a world target.
let offeredActions = []; // Varies the displayed input while exercising the real dispatch.
const dispatchContext = {
  window: { GameplayInputRouter: windowStub.GameplayInputRouter, HobunjiDrunkGameplayBridge: { isQuickPotionActive: () => quickDrinkActive } },
  computeActionButtons: () => { candidateReads++; return offeredActions; },
  performJumpAction: () => { jumpCount++; },
  activeAction: null,
  useActiveAction() { bedCallback({ key: 'basicBed' }).onAction(dispatchContext.activeAction); },
};
const runInteract = vm.runInNewContext('(' + gameSource.slice(interactStart, interactEnd) + ')', dispatchContext);
passageOpen = false;
opened = [];
quickDrinkActive = true;
runInteract();
assert.deepEqual(opened, [], 'active quick drink blocks generic bed Interact');
assert.equal(jumpCount, 0, 'blocked Interact does not jump');
assert.equal(candidateReads, 0, 'blocked Interact does not resolve a world target');
quickDrinkActive = false;
offeredActions = ['action1','action2','action3','interactA','interactB',undefined].map(inputAction => ({allowed:true,action:'obj_interact',inputAction}));
runInteract();
assert.deepEqual(opened, [], 'controller A cannot steal a prompt assigned to R2 or another input');
assert.equal(jumpCount, 1, 'controller A remains a Jump/Climb fallback');
offeredActions = [{allowed:true,action:'obj_interact',inputAction:'interact'}];
runInteract();
assert.deepEqual(opened, ['sleep'], 'an explicitly advertised legacy Interact can open the duration selector');
assert.equal(jumpCount, 1);
passageOpen = false;
opened = [];
offeredActions = [{allowed:true,action:'obj_interact',inputAction:'interact',worldInput:'interactA'}];
runInteract();
assert.deepEqual(opened, [], 'legacy Interact cannot steal a logically remapped world row');
assert.equal(jumpCount, 2);
contexts = [];
const originalOpen = windowStub.CalendarSystem.openTimePassage;
windowStub.CalendarSystem.openTimePassage = () => false;
assert.equal(bedCallback({ key: 'basicBed' }).onAction('obj_interact').ok, false, 'refused selector must not report success or skip time');
assert.equal('__hobunjiOwnedBedSleepPending' in windowStub, false, 'nothing global is ever armed, so a refused open cannot leak a bed into a later sleep');
windowStub.CalendarSystem.openTimePassage = originalOpen;
const blockedBed = makeButton('btnAction1', 'Sleep', 'E');
blockedBed.classList = { contains: name => name === 'blocked' };
assert.equal(bridge._test.buttonShowsSleep(blockedBed), false, 'blocked Sleep cannot be intercepted');
console.log('generic Interact and rejected Sleep regression passed');

// The bed travels with the request: an explicit bed beats the provider, and with neither there is simply no bed.
passageOpen = false; contexts = [];
bridge.openSharedSleepPassage({ bed: { ...TARGET_BED, id: 'decor_other' } });
assert.equal(contexts.at(-1).bed.id, 'decor_other', 'the bed passed with the request wins over the provider');
passageOpen = false; contexts = [];
bridge.setSleepTargetProvider(() => { throw new Error('provider failed'); });
bridge.openSharedSleepPassage();
assert.deepEqual(plain(contexts.at(-1)), { bed: null }, 'a failing provider yields no bed, never a stale one');
passageOpen = false; contexts = [];
bridge.setSleepTargetProvider(null);
bridge.openSharedSleepPassage();
assert.deepEqual(plain(contexts.at(-1)), { bed: null }, 'no provider and no bed: the sleep has no bed');
console.log('bed hand-off regression passed');

assert.doesNotMatch(gameSource, /BedLiePose\?\.(?:begin|update|isActive|debug|cancel)\b/, 'gameplay has no obsolete player bed presentation dependencies');
