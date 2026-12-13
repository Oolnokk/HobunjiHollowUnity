'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const helperSource = fs.readFileSync('docs/js/controller-input.js', 'utf8');
const gameSource = fs.readFileSync('docs/game.js', 'utf8');
const uiSource = fs.readFileSync('docs/js/controller-ui-nav.js', 'utf8');
const probeSource = fs.readFileSync('docs/js/pixel-probe.js', 'utf8');
const indexSource = fs.readFileSync('docs/index.html', 'utf8');
const settingsSource = fs.readFileSync('docs/js/input-settings-panel.js', 'utf8'); // Used to guard controller listening and JSON export controls.
const musicSource = fs.readFileSync('docs/js/music-minigame.js', 'utf8'); // Used to ensure music buttons resolve semantic actions instead of fixed Gamepad indices.
const socialSource = fs.readFileSync('docs/js/social-action-wheel.js', 'utf8'); // Used to ensure non-ButtonN bindings work for the social wheel too.
const bindingsSource = fs.readFileSync('docs/js/input-bindings.js', 'utf8'); // Used to pin selector-action migration, mount preservation, and per-device defaults behavior.
const selectorSource = fs.readFileSync('docs/js/controller-selection-ui.js', 'utf8'); // Used to guard opener-based arch navigation and existing social wheel ownership.
const contextualPotionSource = fs.readFileSync('docs/js/mobile-potion-category-drag.js', 'utf8'); // Used to guard the quick-bandage grace window against pre-existing movement/look stick input.
const resetUiSource = fs.readFileSync('docs/js/input-default-reset-ui.js', 'utf8'); // Used to guarantee separate keyboard/controller reset buttons stay attached to their own Settings sections.
const actionLocksSource = fs.readFileSync('docs/js/character-action-locks.js', 'utf8'); // Used to verify controller helpers are parser-loaded before gameplay polling can consume the same inputs.
const loadoutUiSource = fs.readFileSync('docs/js/combat/combat-loadout-ui.js', 'utf8'); // Used to guard controller-confirmable attack swapping and focus continuity in the dynamic loadout pane.
const context = { window: {} }; // Receives the browser helper namespace for deterministic stick-response tests.
vm.runInNewContext(helperSource, context);
const { normalizeStick, pickActiveGamepad, isBindingPressed, getPressedBindingCodes } = context.window.ControllerInput;

assert.deepEqual(
  JSON.parse(JSON.stringify(normalizeStick(0.1, -0.1, 0.24, 1.25))),
  { x: 0, y: 0, magnitude: 0, rawMagnitude: Math.hypot(0.1, -0.1) },
  'small center drift is rejected radially',
);
const diagonal = normalizeStick(0.75, 0.75, 0.24, 1.25);
assert.ok(Math.abs(diagonal.x - diagonal.y) < 1e-9, 'diagonal direction is preserved');
assert.ok(diagonal.magnitude <= 1 && diagonal.magnitude > 0.9, 'outer diagonal throw stays strong and bounded');
const full = normalizeStick(1, 0, 0.24, 1.45);
assert.equal(full.x, 1, 'full horizontal throw still reaches full output');
assert.equal(full.y, 0, 'full horizontal throw does not introduce vertical drift');

const idlePreferred = { index: 0, connected: true, axes: [0, 0], buttons: [] };
const activeSecond = { index: 1, connected: true, axes: [0.8, 0], buttons: [] };
assert.equal(pickActiveGamepad([idlePreferred, activeSecond], 0).index, 1, 'deliberate input can take ownership from an idle preferred pad');
assert.equal(pickActiveGamepad([idlePreferred, activeSecond], 1).index, 1, 'active preferred pad keeps ownership');
assert.equal(pickActiveGamepad([null, idlePreferred, null], 0).index, 0, 'sparse browser gamepad slots are ignored safely');
assert.equal(pickActiveGamepad([null, undefined], 0), null, 'empty browser gamepad slots report no active controller');

const bindingPadButtons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })); // Used to verify symbolic button/trigger lookup without a browser Gamepad object.
bindingPadButtons[0] = { pressed: true, value: 1 };
bindingPadButtons[6] = { pressed: false, value: 0.7 };
const bindingPad = { buttons: bindingPadButtons, axes: [0, 0, -0.8, 0.9] }; // Used to cover ordinary buttons, trigger aliases, and right-stick directional actions.
assert.equal(isBindingPressed(bindingPad, 'Button0'), true, 'ordinary ButtonN bindings resolve through the shared controller helper');
assert.equal(isBindingPressed(bindingPad, 'LeftTrigger'), true, 'trigger aliases resolve through the shared controller helper');
assert.equal(isBindingPressed(bindingPad, 'RightStickLeft'), true, 'right-stick directional actions resolve through the shared controller helper');
assert.equal(isBindingPressed(bindingPad, 'RightStickDown'), true, 'vertical right-stick directional actions resolve through the shared controller helper');
assert.ok(getPressedBindingCodes(bindingPad).includes('Button0'), 'controller listening reports supported pressed bindings');
assert.ok(getPressedBindingCodes(bindingPad).includes('LeftTrigger'), 'controller listening reports trigger aliases');

const persistedResets = []; // Captures reset saves so tests prove each device reset persists through the normal storage path.
const resetEvents = []; // Captures semantic binding-change/reset events so runtime HUD consumers are refreshed after a bulk reset.
const resetContext = {
  window: {
    addEventListener() {},
    dispatchEvent(event) { resetEvents.push({ type: event.type, detail: event.detail }); },
  },
  localStorage: {
    getItem() { return null; },
    setItem(_key, value) { persistedResets.push(JSON.parse(value)); },
  },
  setInterval() { return 1; },
  CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
}; // Runs InputBindings independently of the browser/game closure so reset isolation can be asserted directly.
vm.runInNewContext(fs.readFileSync('docs/js/world-action-input-claims.js','utf8'), resetContext);
vm.runInNewContext(bindingsSource, resetContext);
const resetApi = resetContext.window.InputBindings; // Exercises the same public API used by the Settings reset buttons.
const resetDefaults = {
  storageKey: 'controller-reset-test',
  actions: [
    { id: 'interact', label: 'Interact', desktop: 'KeyE', controller: 'Button0' },
    { id: 'toolSelect', label: 'Tool Select', desktop: 'KeyT', controller: 'Button10' },
  ],
  desktop: { interact: 'KeyE', toolSelect: 'KeyT' },
  controller: { interact: 'Button0', toolSelect: 'Button10' },
  modeShifts: [
    { id: 'desktop-q', label: 'Desktop Held Q', device: 'desktop', button: 'KeyQ', bindings: { WheelUp: 'interact' } },
    { id: 'controller-custom-default', label: 'Controller Default Shift', device: 'controller', button: 'Button5', bindings: { RightStickLeft: 'interact' } },
  ],
}; // Supplies distinct authored defaults for both devices and their mode shifts.
const liveResetBindings = {
  desktop: { interact: 'KeyZ', toolSelect: 'KeyY', staleDesktop: 'KeyP' },
  controller: { interact: 'Button9', toolSelect: 'Button3', staleController: 'Button2' },
  modeShifts: [
    { id: 'desktop-custom', label: 'Desktop Custom', device: 'desktop', button: 'KeyH', bindings: { WheelDown: 'interact' } },
    { id: 'controller-custom', label: 'Controller Custom', device: 'controller', button: 'Button4', bindings: { RightStickRight: 'interact' } },
  ],
}; // Starts both devices deliberately different from defaults so cross-device mutation is easy to detect.
resetApi.init({ INPUT_DEFAULTS: resetDefaults });
resetApi.init({ INPUT_DEFAULTS: resetDefaults, getInputBindings: () => liveResetBindings });
const controllerBeforeKeyboardReset = JSON.stringify(liveResetBindings.controller); // Must remain byte-for-byte unchanged by a keyboard-only reset.
assert.equal(resetApi.resetDeviceToDefaults('desktop'), true, 'keyboard reset succeeds through the shared binding API');
assert.equal(liveResetBindings.desktop.interact, 'KeyE', 'keyboard reset restores authored desktop bindings');
assert.equal(liveResetBindings.desktop.toolSelect, 'KeyT', 'keyboard reset restores all desktop action defaults');
assert.equal(Object.prototype.hasOwnProperty.call(liveResetBindings.desktop, 'staleDesktop'), false, 'keyboard reset removes stale desktop-only saved actions');
assert.equal(JSON.stringify(liveResetBindings.controller), controllerBeforeKeyboardReset, 'keyboard reset does not alter controller bindings');
assert.ok(liveResetBindings.modeShifts.some(shift => shift.id === 'desktop-q'), 'keyboard reset restores desktop default mode shifts');
assert.ok(liveResetBindings.modeShifts.some(shift => shift.id === 'controller-custom'), 'keyboard reset preserves controller mode shifts');

liveResetBindings.desktop.interact = 'KeyX';
liveResetBindings.modeShifts = [
  { id: 'desktop-after-keyboard-reset', label: 'Desktop Preserved', device: 'desktop', button: 'KeyJ', bindings: { WheelUp: 'interact' } },
  { id: 'controller-custom-2', label: 'Controller Custom 2', device: 'controller', button: 'Button4', bindings: { RightStickRight: 'interact' } },
];
const desktopBeforeControllerReset = JSON.stringify(liveResetBindings.desktop); // Must remain byte-for-byte unchanged by a controller-only reset.
assert.equal(resetApi.resetDeviceToDefaults('controller'), true, 'controller reset succeeds through the shared binding API');
assert.equal(liveResetBindings.controller.interact, 'Button0', 'controller reset restores authored controller bindings');
assert.equal(liveResetBindings.controller.toolSelect, 'Button10', 'controller reset restores all controller action defaults');
assert.equal(Object.prototype.hasOwnProperty.call(liveResetBindings.controller, 'staleController'), false, 'controller reset removes stale controller-only saved actions');
assert.equal(JSON.stringify(liveResetBindings.desktop), desktopBeforeControllerReset, 'controller reset does not alter keyboard bindings');
assert.ok(liveResetBindings.modeShifts.some(shift => shift.id === 'controller-custom-default'), 'controller reset restores controller default mode shifts');
assert.ok(liveResetBindings.modeShifts.some(shift => shift.id === 'desktop-after-keyboard-reset'), 'controller reset preserves desktop mode shifts');
assert.ok(persistedResets.length >= 2, 'both per-device resets save through localStorage');
assert.ok(resetEvents.some(event => event.type === 'hobunji-input-bindings-reset' && event.detail?.device === 'desktop'), 'keyboard reset broadcasts a device-specific refresh event');
assert.ok(resetEvents.some(event => event.type === 'hobunji-input-bindings-reset' && event.detail?.device === 'controller'), 'controller reset broadcasts a device-specific refresh event');

const gameplayCollisionBindings = liveResetBindings.controller; // Exercises contextual dispatch without reaching into game.js internals.
gameplayCollisionBindings.interact = 'Button0';
gameplayCollisionBindings.uiConfirm = 'Button0';
assert.equal(resetApi.resolveActionForButton('controller', 'Button0'), 'interact', 'generic gameplay dispatch ignores same-button menu context actions');
resetContext.window.Shattercasks={toolArchAction:()=> 'pickup'};
assert.equal(resetApi.resolveActionForButton('controller','Button10'),'toolSelect','Contextual pickup reaches gameplay through the actual resolver');
resetContext.window.Shattercasks.toolArchAction=()=>null;
assert.notEqual(resetApi.resolveActionForButton('controller','Button10'),'toolSelect','Ordinary Tool Select stays with the selector');
gameplayCollisionBindings.swapTarget = 'Button3';
const contextualDown = new Set(['Button3']);
assert.equal(resetApi.consumeControllerPress('swapTarget', contextualDown, new Set(), true), true, 'contextual controller press resolves from the configured binding');
assert.equal(contextualDown.has('Button3'), false, 'contextual press is consumed before generic gameplay dispatch');
const heldContextualDown = new Set(['Button3']);
assert.equal(resetApi.consumeControllerPress('swapTarget', heldContextualDown, new Set(['Button3']), true), false, 'held contextual binding does not re-edge-trigger');
assert.equal(heldContextualDown.has('Button3'), false, 'held contextual binding remains consumed while its context owns the input');

assert.match(gameSource, /if \(!gamepadState\.uiOwned\) releaseControllerGameplayInput\('released to menu'\)/, 'opening a menu releases held gameplay actions exactly once');
assert.match(gameSource, /if \(gamepadState\.primeButtonsOnResume\)[\s\S]{0,500}gamepadState\.previous = new Set\(down\)/, 'the button used to close a menu is primed instead of ghost-firing in gameplay');
assert.match(gameSource, /routeBoundGameplayPress\('controller', button, 'controller:' \+ button[\s\S]{0,700}routeGameplayInput\(null, 'release', 'controller:' \+ button\)/, 'controller releases remain paired with the action originally pressed across mode-shift changes');
assert.match(gameSource, /window\.HOBUNJI_CONTROLLER_STATUS = status/, 'controller state is exposed to in-game diagnostics');
assert.doesNotMatch(gameSource, /meleeAutoTargetToggle|meleeTargetPrev|meleeTargetNext/, 'removed persistent melee targeting has no gameplay input path');
assert.match(probeSource, /Controller: #\$\{controllerDebug\.index\}[\s\S]{0,260}owner=\$\{controllerDebug\.owner\}/, 'Pixel Probe includes controller identity and current input owner');
assert.match(uiSource, /function moveOrAdjust\(dir\)/, 'menu directional input uses the shared navigation path');
assert.match(loadoutUiSource, /combatLoadoutTile_[\s\S]{0,1800}selectedSlot = selectedSlot === slot\.id \? null : slot\.id/, 'each loadout slot is a controller-confirmable tile that opens its detail');
assert.match(loadoutUiSource, /combatLoadoutChoice_[\s\S]{0,800}setSlotChoice\(slot\.id, ability\.id/, 'slot detail exposes controller-confirmable technique choice buttons');
assert.match(loadoutUiSource, /const restoreFocusId = requestedFocusId \|\| focusedLoadoutControlId\(pane\)/, 'loadout rerenders remember the controller focus target before rebuilding the pane');
assert.match(loadoutUiSource, /restoreLoadoutControlFocus\(pane, restoreFocusId\)/, 'loadout rerenders reconnect controller focus to the replacement control instead of snapping back to the menu header');
assert.match(loadoutUiSource, /for \(const ability of abilities\)[\s\S]{0,200}combatLoadoutChoice_/, 'an empty slot with exactly one learned technique remains controller-equipable');
assert.match(loadoutUiSource, /Copy Loadout Controller Debug/, 'loadout controller diagnostics are copyable in dev mode without browser devtools');
assert.match(uiSource, /scrollStick[\s\S]{0,900}scrollTop \+=/, 'right stick scrolls long menu panes');
// Menu ownership is still announced while the gameplay loop is paused, but it
// is now declared through ControllerInput's registry, which emits the same
// hobunji-controller-owner-change event, instead of each module dispatching it.
assert.match(uiSource, /ControllerInput\?\.setOwner\?\.\('menu'\)/, 'the menu navigator declares menu ownership');
assert.match(
  fs.readFileSync('docs/js/controller-input.js', 'utf8'),
  /function setOwner[\s\S]{0,400}hobunji-controller-owner-change/,
  'the ownership registry still emits the owner-change event gameplay listens for',
);
assert.match(uiSource, /UI_ACTIONS = Object\.freeze\([\s\S]{0,300}uiOpenMenu/, 'menu confirm/cancel/tab/navigation actions are semantic configurable bindings');
assert.doesNotMatch(uiSource, /BTN_CONFIRM|BTN_CANCEL|BTN_TAB_PREV|BTN_TAB_NEXT|BTN_OPEN_MENU|BTN_DPAD_/, 'universal menu navigation no longer carries physical button constants');
assert.match(settingsSource, /listenForControllerInput/, 'controller rows can capture the next physical controller input');
assert.match(settingsSource, /Copy Keyboard Controls JSON/, 'keyboard controls can be copied as JSON');
assert.match(settingsSource, /Copy Controller Controls JSON/, 'controller controls can be copied as JSON');
assert.match(settingsSource, /isControllerListening/, 'menu navigation can stand down while a controller binding is being captured');
assert.match(resetUiSource, /Reset Keyboard to Defaults/, 'keyboard Settings section exposes its own Reset to Defaults button');
assert.match(resetUiSource, /Reset Controller to Defaults/, 'controller Settings section exposes its own Reset to Defaults button');
assert.match(resetUiSource, /resetDeviceToDefaults/, 'both Settings reset buttons delegate to the shared device-isolated reset API');
assert.match(resetUiSource, /window\.InputSettingsPanel\?\.render\?\.\(\)/, 'a successful reset immediately refreshes the visible binding rows');
// Asserted on the action argument rather than the source-parameter name, which
// changed from a raw Gamepad to the shared ControllerInput frame.
assert.match(musicSource, /controllerButton\(\w+, 'musicNote1'/, 'music note buttons use named configurable actions');
assert.match(musicSource, /controllerButton\(\w+, 'musicPause'/, 'music pause uses a named configurable action');
assert.doesNotMatch(musicSource, /controllerButton\(\w+,\s*\d+/, 'music button actions no longer pass fixed Gamepad indices');
// The wheel now reads the shared frame's per-code values, which run through the
// same ControllerInput decoder, so triggers and right-stick codes still resolve.
assert.match(socialSource, /frame\.isDown\(openCode\)/, 'social actions accept any supported configured controller binding, not just ButtonN');

assert.match(bindingsSource, /AUTOMATIC_SELECTION_ACTION_IDS = new Set\(\['toolSelect', 'itemSelect', 'utilityMenu', 'socialWheel'\]\)/, 'tool, item, utility, and social selectors are one automatic controller-selection class');
assert.match(bindingsSource, /id: 'itemSelect',[\s\S]{0,120}label: 'Item Select'/, 'Item Select is guaranteed to exist as a first-class controller action');
assert.match(bindingsSource, /id: 'toggleMount',[\s\S]{0,120}label: 'Call\/Dismiss Mount'/, 'Call/Dismiss Mount is guaranteed to remain a controller-configurable action');
assert.match(bindingsSource, /filter\(shift => shift\?\.id !== 'controller-left-bumper'\)/, 'the obsolete held-LB controller selector shift is migrated out of loaded and exported bindings');
assert.match(bindingsSource, /function resetDeviceToDefaults\(device\)/, 'binding core exposes one device-isolated defaults reset function');
assert.match(bindingsSource, /otherModeShifts[\s\S]{0,260}\(shift\.device \|\| 'desktop'\) !== device/, 'device reset preserves the opposite device mode shifts');
assert.match(bindingsSource, /String\(button\)\.startsWith\('RightStick'\)[\s\S]{0,180}reserved for navigating this wheel or arch/, 'selector opener actions cannot consume the stick directions they automatically own');
assert.match(bindingsSource, /targetContext === 'selection' && otherContext === 'gameplay'/, 'selector openers conflict with simultaneous gameplay actions instead of double-firing');
assert.match(bindingsSource, /function resolveActionForButton\(device, button, heldShift = null, worldAvailable = null\)/, 'generic gameplay action resolution is owned by InputBindings');
assert.match(bindingsSource, /function consumeControllerPress\(actionId, down, previous, active = true\)/, 'contextual controller edge/consumption is owned by InputBindings');

assert.match(selectorSource, /toolSelect:[\s\S]{0,100}open: 'openTool'[\s\S]{0,100}step: 'scrollTool'/, 'Tool Select drives the existing shared tool arch');
assert.match(selectorSource, /itemSelect:[\s\S]{0,100}open: 'openItem'[\s\S]{0,100}step: 'scrollItem'/, 'Item Select drives the existing shared item arch');
assert.match(selectorSource, /utilityMenu:[\s\S]{0,120}open: 'openUtilities'[\s\S]{0,100}step: 'scrollEntries'/, 'Utility Menu drives the existing shared utility arch');
assert.match(selectorSource, /socialWheel:[\s\S]{0,80}kind: 'social'/, 'Social Actions is routed through the same automatic selector ownership layer');
// Exercise the actual shared-frame selector, not just the opener classification.
function testArchHand(action, code, expected) {
  let now = 1000, subscriber, terminal, commits = 0;
  const steps = []; // Collects only real arch navigation calls from the installed adapter.
  const bindings = { [action]: code };
  const controller = {
    owner: 'gameplay', PRIORITY: { selection: 20 },
    subscribe(name, callback) { subscriber = callback; return () => {}; },
    setOwner(owner) { this.owner = owner; },
  };
  const w = {
    addEventListener() {},
    ControllerInput: controller,
    InputBindings: { getCurrentBindings: () => ({ controller: bindings }) },
    ControllerUI: { isActive: () => false },
    GameplayInputRouter: { routePhysical(id, phase, detail, callback) {
      if (phase === 'press') { terminal = callback; return callback(id, phase, detail); }
      const finish = terminal; terminal = null; return finish(action, phase, detail);
    } },
    SharedSelectionArch: {
      openTool() {}, openItem() {}, openUtilities() {},
      scrollTool(direction) { steps.push(direction); },
      scrollItem(direction) { steps.push(direction); },
      scrollEntries(direction) { steps.push(direction); },
      releaseSelection() { commits++; },
    },
  };
  vm.runInNewContext(selectorSource, { window: w, performance: { now: () => now } });
  const tick = (axes, held = true, fresh = false, elapsed = 10) => {
    now += elapsed;
    subscriber({ pad: { index: 0, axes }, now, pressed: new Set(fresh ? [code] : []), isDown: key => held && key === code });
  };
  w._desktopSelectionArc={entryControllerStick:()=> 'left'};
  tick([0,0,0,0], true, true);
  assert.equal(w.ControllerSelectionUI.getDebug().pendingAction,null,'a held world arch blocks a newly pressed independent selector');
  assert.equal(w.ControllerSelectionUI.getDebug().activeAction,null,'a held world arch cannot be replaced by an equipment selector');
  delete w._desktopSelectionArc;
  tick([0,0,0,0], true, true);
  tick([0,0,0,0], true, false, 400);
  assert.equal(w.ControllerSelectionUI.getDebug().selectionStick, expected);
  const left = expected === 'left';
  tick(left ? [0,0,1,0] : [1,0,0,0]); // The other stick alone cannot step.
  assert.deepEqual(steps, []);
  tick(left ? [-0.8,0,1,0] : [1,0,-0.8,0]); // Even a stronger opposing throw is ignored.
  assert.deepEqual(steps, [-1]);
  bindings[action] = left ? 'Button4' : 'Button0'; // Rebinding cannot change a live hold.
  tick(left ? [-0.8,0,1,0] : [1,0,-0.8,0], true, false, 340);
  assert.deepEqual(steps, [-1,-1]);
  tick([0,0,0,0]);
  tick(left ? [1,0,-1,0] : [-1,0,1,0]);
  assert.deepEqual(steps, [-1,-1,1]);
  tick([0,0,0,0], false);
  assert.equal(commits, 1);
  assert.equal(w.ControllerSelectionUI.getDebug().selectionStick, null);
}
for (const action of ['toolSelect','itemSelect','utilityMenu']) {
  for (const code of ['Button0','Button1','Button2','Button3','Button9','Button11','RightStickLeft','RightStickRight','RightStickUp','RightStickDown']) testArchHand(action, code, 'left');
  for (const code of ['Button4','Button5','Button6','Button7','Button8','Button10','Button12','Button13','Button14','Button15','LeftTrigger','RightTrigger']) testArchHand(action, code, 'right');
}
assert.match(gameSource, /potionAction3Press\.selectionStick = window\.ControllerSelectionUI\?\.stickForOpener\?\.\(source\)/, 'potion captures the actual physical opener');
assert.match(gameSource, /rangedAmmoAction2Press\.selectionStick = window\.ControllerSelectionUI\?\.stickForOpener\?\.\(source\)/, 'ammo captures the actual physical opener');
assert.match(gameSource, /toolSelectPress\.selectionStick = window\.ControllerSelectionUI\?\.stickForOpener\?\.\(source\)/, 'fallback tool hold captures the actual physical opener');
assert.match(gameSource, /const ammoStick = rangedAmmoAction2Press\.selectionStick === 'left' \? move : look/, 'ammo navigation only uses the assigned hand');
assert.match(gameSource, /const toolStick = toolSelectPress\.selectionStick === 'left' \? move : look/, 'fallback tool navigation only uses the assigned hand');

// Execute the real gameplay polling section for contextual arches, including the
// generic entries handler (which must not also browse the adventuring submenu).
const contextualStart = gameSource.indexOf("        let rightStickOwner = 'camera';");
const contextualEnd = gameSource.indexOf('        const heldControllerArch =', contextualStart);
assert(contextualStart >= 0 && contextualEnd > contextualStart);
const contextualSource = gameSource.slice(contextualStart, contextualEnd);
function testContextualArch(kind, hand, move, look, grace = false, entries = true, openerDown = true) {
  const calls = [];
  const makeHold = active => ({held:active, selectionStick:hand, lastScrollAt:0});
  const stick = values => ({x:values[0], y:values[1], rawMagnitude:Math.hypot(...values)});
  const scope = {
    heldOverflowSelection:kind==='overflow'?{stick:hand,lastScrollAt:0}:null,
    window: {_desktopSelectionArc:{
      entryMenuOpen:()=>entries,
      entryControllerStick:()=>kind==='world'?hand:null,
      entryControllerSource:()=>kind==='world'?'controller:Button2':null,
      scrollEntries:dir=>calls.push(['entries',dir]),
      scrollAmmo:dir=>calls.push(['ammo',dir]),
      scrollTool:dir=>calls.push(['tool',dir]),
    }, ControllerInput:{frame:()=>({isDown:()=>openerDown})}, ContextualPotionSelector:{isTapBandageWindowOpen:()=>grace}},
    rangedAmmoAction2Press:makeHold(kind==='ammo'),
    potionAction3Press:makeHold(kind==='potion'),
    toolSelectPress:makeHold(kind==='tool'),
    move:stick(move), look:stick(look), rx:look[0], ry:look[1],
    input:{x:move[0],y:move[1]}, controllerCameraX:look[0], controllerCameraY:look[1],
    INPUT_DEFAULTS:{axisPressThreshold:.55}, performance:{now:()=>1000},
    pollControllerInput:{},
  };
  vm.runInNewContext(contextualSource,scope);
  return {calls, movement:[scope.input.x,scope.input.y], camera:[scope.controllerCameraX,scope.controllerCameraY]};
}
for (const kind of ['ammo','potion','tool','overflow','world']) {
  const target = kind==='potion'||kind==='overflow'||kind==='world'?'entries':kind;
  assert.deepEqual(testContextualArch(kind,'left',[0,0],[1,0]).calls, [], kind+' ignores the unassigned right stick even in an entries submenu');
  assert.deepEqual(testContextualArch(kind,'right',[1,0],[0,0]).calls, [], kind+' ignores the unassigned left stick');
  assert.deepEqual(testContextualArch(kind,'left',[-.8,0],[1,0]).calls, [[target,-1]], kind+' left stick wins even against a stronger right stick');
  assert.deepEqual(testContextualArch(kind,'right',[1,0],[-.8,0]).calls, [[target,-1]], kind+' right stick wins even against a stronger left stick');
  assert.deepEqual(testContextualArch(kind,'left',[0,1],[0,-1]).calls, [[target,1]], kind+' preserves the dominant-axis convention');
  assert.deepEqual(testContextualArch(kind,'left',[1,0],[0,0]).movement,[0,0],kind+' consumes left-stick movement');
}
assert.deepEqual(testContextualArch('world','right',[1,0],[0,1]).movement,[0,0],'held world arch prevents movement out of interaction range even when right stick navigates');
assert.deepEqual(testContextualArch('world','left',[0,1],[1,0]).camera,[0,0],'held world arch prevents camera rotation while browsing');
assert.deepEqual(testContextualArch('world','left',[1,0],[0,0],false,true,false).calls,[],'the release frame cannot advance the highlighted destination');
assert.match(selectorSource,/entryControllerStick\?\.\(\)[\s\S]{0,240}return;/,'dedicated equipment selector cannot steal the world arch');
assert.match(gameSource,/hasPhysical\(source\)[\s\S]{0,260}entryControllerStick\?\.\(\)/,'existing physical release ownership is preserved and fresh gameplay presses are blocked');
const quickBandage = testContextualArch('potion','left',[1,0],[0,-1],true);
assert.deepEqual(quickBandage,{calls:[],movement:[1,0],camera:[0,-1]},'quick-bandage grace preserves movement and camera');
assert.deepEqual(testContextualArch('none','left',[0,0],[1,0]).calls,[['entries',1]],'a generic unheld entries arch still defaults to right stick');
assert.match(gameSource, /heldControllerArch && button\.startsWith\('RightStick'\)/, 'new virtual stick actions cannot double-dispatch during a held contextual selector');
assert.match(selectorSource, /const left = \{ x: axis\(pad, 0\), y: axis\(pad, 1\)[\s\S]{0,220}const right = \{ x: axis\(pad, 2\), y: axis\(pad, 3\)/, 'both left and right sticks provide full radial social-wheel navigation');
assert.match(contextualPotionSource, /isTapBandageWindowOpen[\s\S]{0,220}rootOpenedAt[\s\S]{0,220}!rootNavigated[\s\S]{0,220}TAP_BANDAGE_MAX_MS/, 'Potion Select exposes the untouched quick-bandage window without duplicating its timing constant in gameplay code');
assert.match(gameSource, /if \(!heldOverflowSelection && potionAction3Press\.held\) \{[\s\S]{0,320}isTapBandageWindowOpen\?\.\(\) === true[\s\S]{0,260}if \(!bandageTapWindowOpen\) \{[\s\S]{0,260}input\.x = 0; input\.y = 0;[\s\S]{0,760}const potionStick = potionAction3Press\.selectionStick === 'left' \? move : look[\s\S]{0,900}scrollEntries/, 'quick Potion Select taps preserve existing controller movement/look, while deliberate holds use only the opener-selected stick');
assert.match(selectorSource, /!isDown\(frame, state\.openerCode\)[\s\S]{0,120}endRoutedSelection\(true,'opener released'\)/, 'releasing a selector opener commits the current choice');
assert.match(selectorSource, /arch\?\.releaseSelection\?\.\(\)/, 'arch commits reuse the existing release-selection path');
assert.match(selectorSource, /SocialActionWheel\?\.close\?\.\(commit\)/, 'social-wheel commits reuse the existing wheel close/commit path');
// Gameplay polling still stands down while a wheel or arch owns the sticks, but
// via the explicit ownership registry rather than by replacing ControllerUI's
// isActive() with a wrapper that told every consumer a menu was open.
assert.doesNotMatch(selectorSource, /ui\.isActive = wrapped/, 'selector ownership must not be implemented by patching ControllerUI.isActive');
assert.match(selectorSource, /ControllerInput\?\.setOwner\?\.\(`selection:/, 'held selectors declare ownership through the shared registry');
assert.match(gameSource, /ControllerInput\?\.gameplaySuspended\?\.\(\)/, 'automatic selector ownership suppresses ordinary gameplay controller polling while a wheel or arch owns the sticks');
assert.match(selectorSource, /CharacterActionLocks\?\.acquire/, 'held controller selectors also suppress player movement/tools/actions through the shared lock registry');
assert.match(selectorSource, /showDebug/, 'controller selector ownership has an in-page debug surface for mobile testing');
assert.match(actionLocksSource, /controller-selection-ui\.js\?v=[A-Za-z0-9_.-]+/, 'the automatic selector adapter is parser-loaded with a cache-busted URL');
assert.match(actionLocksSource, /input-default-reset-ui\.js\?v=[A-Za-z0-9_.-]+/, 'the per-device reset-button helper is parser-loaded with a cache-busted URL');

assert.match(bindingsSource, /id: 'uiOpenMenu'[\s\S]{0,180}context: 'menu'/, 'menu open/close schema is owned by the controller binding module');
assert.match(bindingsSource, /id: 'musicNote1'[\s\S]{0,180}context: 'music'/, 'music controller schema is owned by the controller binding module');
assert.doesNotMatch(bindingsSource, /meleeAutoTargetToggle|meleeTargetPrev|meleeTargetNext/, 'removed melee target toggles and cycles are absent from the binding schema');
const controllerHelperIndex = indexSource.indexOf('js/controller-input.js?'); // Parser-order contract is version-agnostic so camera/game cache bumps cannot break this controller test.
const bindingsHelperIndex = indexSource.indexOf('js/input-bindings.js?');
const gameScriptIndex = indexSource.indexOf('game.js?');
assert.ok(controllerHelperIndex >= 0 && bindingsHelperIndex > controllerHelperIndex && gameScriptIndex > bindingsHelperIndex, 'controller helper/binding layers load before game.js');

console.log('Controller experience checks passed.');
