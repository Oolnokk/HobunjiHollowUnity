// Dev-only gate for unfinished wilderness zones.
// Loaded before game.js so input capture can stop a blocked entrance before the runtime transition handler receives it.
(() => {
  'use strict';

  if (window.DevZoneGate?.installed) return;

  const BLOCKED_ZONE_IDS = new Set(['map_eastern_mire']); // Used to identify unfinished zone destinations that require Dev Mode.
  const TRAVEL_ACTION_IDS = Object.freeze(['interact', 'dodge', 'action1', 'action2', 'action3', 'action4', 'action5']); // Used to match every configured input that can execute a highlighted world transition.
  const TRAVEL_BUTTON_IDS = new Set(['dodgeBtn', 'btnAction1', 'btnAction2', 'btnAction3', 'btnItemAction1', 'btnItemAction2']); // Used to match the current five visible action-arch buttons plus the context/dodge button.
  const TOAST_TEXT = 'That zone is under construction.'; // Used for the blocked-entry toast requested for non-dev play.
  const TOAST_MS = 2200; // Used to match the existing game's short toast lifetime.
  let toastTimer = 0; // Used to replace the previous hide timer when the player retries an entrance.
  let controllerAttemptDown = false; // Used to emit one toast per controller press instead of once per polling frame.

  function devModeEnabled() {
    const devModeToggle = document.getElementById('settingDevMode'); // Existing authoritative Settings checkbox mirrored from the game's s_devMode state.
    return !!devModeToggle?.checked;
  }

  function pendingBlockedTransition() {
    if (devModeEnabled()) return null;
    let transition = null; // Used to hold the game's currently highlighted map-transition descriptor.
    try { transition = window.__climbDebug?.getPendingSpotTransition?.() || null; } catch (_) {}
    if (!transition || transition.target !== 'zone' || !BLOCKED_ZONE_IDS.has(transition.targetMapId)) return null;
    return transition;
  }

  function showConstructionToast() {
    const toast = document.getElementById('toast'); // Existing toast element reused instead of introducing a second notification surface.
    if (!toast) return;
    toast.textContent = TOAST_TEXT;
    toast.classList.remove('ok');
    toast.classList.add('fail', 'show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toast.classList.remove('show', 'fail');
      toastTimer = 0;
    }, TOAST_MS);
  }

  function blockEvent(event, source) {
    const transition = pendingBlockedTransition(); // Used to ensure unrelated interact inputs remain untouched.
    if (!transition) return false;
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();
    showConstructionToast();
    window.__farmLog?.(`[dev-zone-gate] blocked ${source} entry into ${transition.targetMapId}; Dev Mode is off.`, 'info', 'world');
    return true;
  }

  function inputConfig() {
    return window.SCRATCHBONES_CONFIG?.game?.input || {};
  }

  function defaultActionBinding(actionId, device) {
    const action = (inputConfig().actions || []).find(entry => entry?.id === actionId); // Used to resolve the shipped binding when the player has not remapped it.
    return action?.[device] || null;
  }

  function savedInputBindings() {
    const config = inputConfig(); // Used to locate the same input-binding storage key as the live game.
    try { return JSON.parse(localStorage.getItem(config.storageKey || 'scratchbones.inputBindings.v1') || 'null') || {}; }
    catch (_) { return {}; }
  }

  function currentBindings() {
    return window.InputBindings?.getCurrentBindings?.() || savedInputBindings(); // Fallback only before live bindings initialize.
  }

  function actionBinding(actionId, device, bindings = currentBindings()) {
    return bindings?.[device]?.[actionId] || defaultActionBinding(actionId, device);
  }

  function actionForDesktopCode(code) {
    const bindings = currentBindings(); // One authoritative read for all semantic actions.
    return TRAVEL_ACTION_IDS.find(actionId => actionBinding(actionId, 'desktop', bindings) === code) || null;
  }

  function pointerIsTravelControl(event) {
    const button = event.target instanceof Element ? event.target.closest('button') : null; // Used to recognize the mobile context/action controls without swallowing menu clicks.
    return !!button && TRAVEL_BUTTON_IDS.has(button.id);
  }

  window.addEventListener('keydown', event => {
    if (event.repeat || !actionForDesktopCode(event.code)) return;
    blockEvent(event, `desktop:${event.code}`);
  }, true);

  document.addEventListener('pointerdown', event => {
    if (!pointerIsTravelControl(event)) return;
    blockEvent(event, `pointer:${event.target?.id || 'action'}`);
  }, true);

  document.addEventListener('click', event => {
    if (!pointerIsTravelControl(event)) return;
    if (pendingBlockedTransition()) blockEvent(event, `click:${event.target?.id || 'action'}`);
  }, true);

  function neutralizeControllerBinding(buttons, axes, binding, source) {
    if (!binding) return false;
    const buttonMatch = /^Button(\d+)$/.exec(binding); // Used to map configured ButtonN bindings onto Gamepad.buttons indices.
    let wasDown = false; // Used to report whether this binding represented the player's current attempt.
    let buttonIndex = -1; // Used for normal buttons and the named trigger aliases below.
    if (buttonMatch) buttonIndex = Number(buttonMatch[1]);
    else if (binding === 'LeftTrigger') buttonIndex = 6;
    else if (binding === 'RightTrigger') buttonIndex = 7;
    if (buttonIndex >= 0 && buttons[buttonIndex]) {
      const button = source.buttons[buttonIndex]; // Check the original pad even when another alias masked this button.
      wasDown = !!button?.pressed || Number(button?.value) > 0.5;
      buttons[buttonIndex] = { pressed: false, touched: false, value: 0 };
      return wasDown;
    }
    const axisIndex = binding === 'RightStickLeft' || binding === 'RightStickRight' ? 2
      : binding === 'RightStickUp' || binding === 'RightStickDown' ? 3
      : -1; // Used to neutralize configured right-stick action bindings while leaving movement axes alone.
    if (axisIndex >= 0) {
      const axisValue = Number(source.axes?.[axisIndex] || 0); // Used to detect a directional action press before neutralizing that axis.
      wasDown = binding === 'RightStickLeft' || binding === 'RightStickUp' ? axisValue <= -0.55 : axisValue >= 0.55;
      axes[axisIndex] = 0;
    }
    return wasDown;
  }

  function installControllerGate() {
    const input = window.ControllerInput;
    if (!input?.registerPadFilter) return false;
    input.registerPadFilter('dev-zone-gate', gamepads => {
      const transition = pendingBlockedTransition();
      if (!transition) {
        controllerAttemptDown = false;
        return gamepads;
      }
      if (!gamepads.length) { controllerAttemptDown = false; return gamepads; }
      const bindings = currentBindings(); // Read live remaps once, not persisted JSON for every action on every pad.
      const travelBindings = TRAVEL_ACTION_IDS.map(actionId => actionBinding(actionId, 'controller', bindings));
      let anyAttemptDown = false;
      const gatedPads = gamepads.map(gamepad => {
        const buttons = Array.from(gamepad.buttons || []);
        const axes = Array.from(gamepad.axes || []);
        for (const binding of travelBindings) {
          if (neutralizeControllerBinding(buttons, axes, binding, gamepad)) anyAttemptDown = true;
        }
        return input.projectPad(gamepad, {buttons,axes});
      });
      if (anyAttemptDown && !controllerAttemptDown) {
        showConstructionToast();
        window.__farmLog?.(`[dev-zone-gate] blocked controller entry into ${transition.targetMapId}; Dev Mode is off.`, 'info', 'world');
      }
      controllerAttemptDown = anyAttemptDown;
      return gatedPads;
    });
    return true;
  }

  const controllerGateInstalled = installControllerGate(); // Exposed in getDebug() so controller coverage can be checked without devtools.
  window.DevZoneGate = Object.freeze({
    installed: true,
    blockedZoneIds: Object.freeze([...BLOCKED_ZONE_IDS]),
    getDebug: () => ({
      devMode: devModeEnabled(),
      pendingTransition: pendingBlockedTransition(),
      controllerGateInstalled,
      desktopBindings: Object.fromEntries(TRAVEL_ACTION_IDS.map(actionId => [actionId, actionBinding(actionId, 'desktop')])),
      controllerBindings: Object.fromEntries(TRAVEL_ACTION_IDS.map(actionId => [actionId, actionBinding(actionId, 'controller')])),
      recentChange: 'Eastern Mire still requires Dev Mode; Western Slope is open in normal play.',
    }),
  });

  window.__farmLog?.('[dev-zone-gate] initialized: Eastern Mire is Dev Mode-only; Western Slope is open in normal play.', 'info', 'world');
})();
