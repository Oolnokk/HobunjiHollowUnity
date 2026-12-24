// Action-arch readability layer.
//
// Adds two deliberately separate text treatments to gameplay arch controls:
// 1) a short centered meaning label over non-attack item/tool/utility icons;
// 2) the live configured binding for the player's last-used input device at
//    the icon's lower-right, positioned like a downward/rightward exponent.
//    The centered label uses the same white-text + heavy black cutout-outline
//    language as combo numerals.
(() => {
  'use strict';

  if (window.ArchButtonLabels?.installed) return;

  const ACTION_SLOT_BY_BUTTON_ID = Object.freeze({
    btnAction1: 'action1',
    btnAction2: 'action2',
    btnAction3: 'action3',
    btnItemAction1: 'action4',
    btnItemAction2: 'action5',
  }); // Maps the five rendered action buttons to their configurable physical action slots.
  const FIXED_BINDING_ACTION_BY_BUTTON_ID = Object.freeze({
    dodgeBtn: 'dodge',
    jumpBtn: 'jump',
    crouchBtn: 'crouch',
    btnWeaponSwitch: 'weaponSwitch',
    toolBtn: 'toolSelect',
    btnCombatInput: 'combatInput',
    btnCallMount: 'toggleMount',
    btnPerceptionMode: 'perceptionMode',
    btnUtilityMenu: 'utilityMenu',
    btnSocialActions: 'socialWheel',
    btnSwapTarget: 'swapTarget',
  }); // Maps permanent arch controls to the same semantic actions exposed in Settings.
  const FIXED_MEANING_BY_BUTTON_ID = Object.freeze({
    dodgeBtn: 'DODGE',
    jumpBtn: 'JUMP',
    crouchBtn: 'CROUCH',
    btnWeaponSwitch: 'SWAP',
    toolBtn: 'EQUIP',
    btnCombatInput: '', // The tactic HUD owns the centered icon/fraction.
    btnCallMount: 'MOUNT',
    btnPerceptionMode: 'SENSE',
    btnUtilityMenu: 'UTILITY',
    btnSocialActions: 'SOCIAL',
    btnSwapTarget: 'TARGET',
    btnAmmoSelect: 'AMMO',
    potionBtn: 'POTION',
  }); // Keeps permanent-symbol wording short enough to remain legible across the icon itself.
  const ATTACK_ACTION_IDS = new Set([
    'cut', 'slash', 'stab', 'strike', 'attack', 'quick_attack', 'charged_attack',
    'flurry_attack', 'defensive_attack', 'melee_attack', 'ranged_attack',
  ]); // Prevents centered meaning text from being added to combat attacks; their existing combat icon treatment stays untouched.
  const DECORATED_SELECTOR = [
    '#dodgeBtn',
    '#jumpBtn',
    '#crouchBtn',
    '#toolSelect button',
    '#actionStack button',
    '#btnAmmoSelect',
    '#potionBtn',
  ].join(','); // Limits the observer/refresh work to gameplay arch controls rather than every button on the page.

  let refreshQueued = false; // Coalesces action-bar rebuilds and remap events into one animation-frame decoration pass.
  let observer = null; // Exposed in diagnostics so mobile testing can confirm dynamic action-bar rebuilds are being watched.
  let lastRenderedInputDevice = null; // Used to refresh lower-right bindings only when the game's canonical last-input device actually changes.
  let inputDeviceWatcherStarted = false; // Prevents duplicate requestAnimationFrame device watchers if install paths are re-entered.

  function injectStyles() {
    if (document.getElementById('archButtonLabelStyles')) return;
    const style = document.createElement('style'); // Owns only the two text overlays and suppression of the older top-corner desktop badge.
    style.id = 'archButtonLabelStyles';
    style.textContent = `
      /* held-seed-desktop-capture still maintains this legacy badge for routing
         diagnostics; visually replace it with the unified live badge below. */
      #actionStack .abt-key { display:none !important; }

      .arch-meaning-label,
      .arch-input-binding {
        position:absolute;
        z-index:12;
        pointer-events:none;
        user-select:none;
        -webkit-user-select:none;
        color:#fff;
        font-family:'KhymeryyanRomanLetters+Numbers',sans-serif;
        font-weight:normal;
        line-height:1;
        white-space:nowrap;
        paint-order:stroke fill;
        -webkit-font-smoothing:antialiased;
        text-rendering:geometricPrecision;
        overflow:visible;
      }

      /* Visually matches the combo numeral's destination-out halo: the broad,
         dark stroke covers/cuts through whatever PNG/SVG/emoji sits beneath,
         then the white glyph is painted on top. */
      .arch-meaning-label {
        left:50%;
        right:auto;
        top:50%;
        width:max-content;
        max-width:none;
        transform:translate(-50%, -50%);
        text-align:center;
        font-size:clamp(18.375px, calc(0.4746875 * var(--col)), 27.5625px);
        letter-spacing:-0.055em;
        -webkit-text-stroke:2.8px rgba(0,0,0,.96);
        text-shadow:0 0 2px #000, 0 0 3px #000;
      }
      #btnSwapTarget .arch-meaning-label {
        color:#b8b8b8;
        font-size:clamp(22.05px, calc(0.569625 * var(--col)), 33.075px);
      }
      #btnSwapTarget.active .arch-meaning-label { color:#ff6873; }
      #btnSwapTarget:not(.active):not(.abt-hidden) .arch-meaning-label {
        animation:mobile-target-available-pulse 1.8s ease-in-out infinite;
      }
      @keyframes mobile-target-available-pulse {
        0%, 100% { opacity:1; }
        50% { opacity:.55; }
      }
      @media (prefers-reduced-motion:reduce) {
        #btnSwapTarget .arch-meaning-label { animation:none !important; }
      }
      .arch-meaning-label.long { font-size:clamp(16.84375px, calc(0.4134375 * var(--col)), 24.5px); }
      .arch-meaning-label.very-long { font-size:clamp(15.3125px, calc(0.3521875 * var(--col)), 21.4375px); letter-spacing:-0.085em; }

      /* Mirrored counterpart to a top-right exponent: the binding hangs from
         the lower-right edge of the icon/button instead of sitting underneath. */
      .arch-input-binding {
        right:1%;
        bottom:1%;
        transform:translate(30%, 30%);
        width:max-content;
        max-width:none;
        text-align:right;
        font-size:clamp(16.84375px, calc(0.3828125 * var(--col)), 24.5px);
        letter-spacing:-0.07em;
        -webkit-text-stroke:2.3px rgba(0,0,0,.96);
        text-shadow:0 0 2px #000, 0 0 3px #000;
      }

      #toolSelect,
      #actionStack,
      #toolSelect button,
      #dodgeBtn,
      #actionStack button,
      #btnAmmoSelect,
      #potionBtn { overflow:visible !important; }
    `;
    document.head.appendChild(style);
  }

  function currentBindings() {
    return window.InputBindings?.getCurrentBindings?.() || null;
  }

  function defaultBinding(device, actionId) {
    const defaults = window.InputBindings?.getDefaultBindings?.(device); // Used only during boot or when a live binding map has not been initialized yet.
    if (defaults && Object.prototype.hasOwnProperty.call(defaults, actionId)) return defaults[actionId];
    const action = window.SCRATCHBONES_CONFIG?.game?.input?.actions?.find(entry => entry?.id === actionId); // Final authored fallback for early parser-time refreshes.
    return action?.[device] ?? null;
  }

  function bindingFor(device, actionId) {
    if (!actionId) return null;
    const live = currentBindings()?.[device]; // Used so Settings remaps update the badge immediately without reloading the game.
    if (live && Object.prototype.hasOwnProperty.call(live, actionId)) return live[actionId];
    return defaultBinding(device, actionId);
  }

  function compactDesktopBinding(code) {
    if (!code) return '';
    const pieces = String(code).split('+').map(piece => piece.trim()).filter(Boolean); // Used to preserve modifier chords while removing verbose browser-code prefixes.
    return pieces.map(piece => {
      if (piece === 'Shift') return '⇧';
      if (piece === 'Control' || piece === 'Ctrl') return '⌃';
      if (piece === 'Alt') return '⌥';
      if (piece === 'Meta') return '⌘';
      if (piece === 'Space') return 'SPC';
      if (piece === 'Enter') return 'ENT';
      if (piece === 'Escape') return 'ESC';
      if (piece === 'Comma') return ',';
      if (piece === 'Period') return '.';
      if (piece.startsWith('Key')) return piece.slice(3).toUpperCase();
      if (piece.startsWith('Digit')) return piece.slice(5);
      if (piece === 'ArrowUp') return '↑';
      if (piece === 'ArrowDown') return '↓';
      if (piece === 'ArrowLeft') return '←';
      if (piece === 'ArrowRight') return '→';
      if (piece.startsWith('Mouse')) return `M${Number(piece.slice(5)) + 1}`;
      return piece.replace(/^Button/, 'B').toUpperCase();
    }).join('');
  }

  function compactControllerBinding(code) {
    if (!code) return '';
    const sharedLabel = window.InputBindings?.buttonLabel?.(code); // Uses the same Xbox 360 labels as prompts and Settings, shortened only to fit the arch badge.
    if (sharedLabel) return sharedLabel.replace(/^D-pad /, 'D').replace(/ Click$/, '').replace(/\s+/g, '').toUpperCase();
    const labels = {
      Button0: 'A', Button1: 'B', Button2: 'X', Button3: 'Y',
      Button4: 'LB', Button5: 'RB', Button6: 'LT', Button7: 'RT', Button8: 'BACK', Button9: 'START',
      Button10: 'LS', Button11: 'RS', Button12: 'D↑', Button13: 'D↓',
      Button14: 'D←', Button15: 'D→', Button16: 'GUIDE', LeftTrigger: 'LT', RightTrigger: 'RT',
      RightStickLeft: 'RS←', RightStickRight: 'RS→', RightStickUp: 'RS↑', RightStickDown: 'RS↓',
    }; // Standard Gamepad labels keep configured controller bindings readable in a subscript-sized marker.
    return labels[code] || String(code).replace(/^Button/, 'B').toUpperCase();
  }

  function currentInputDevice() {
    const canonical = window.ActionPromptUI?.getLastInputDevice?.(); // Reuses game.js's keyboard/mouse/touch/controller switching state instead of maintaining a second detector here.
    if (canonical === 'controller' || canonical === 'desktop' || canonical === 'touch') return canonical;
    return window.matchMedia?.('(pointer: fine)')?.matches ? 'desktop' : 'touch';
  }

  function bindingText(actionId) {
    if (!actionId) return '';
    const device = currentInputDevice(); // Controls which single configured binding is shown in the lower-right badge.
    if (device === 'touch') return '';
    if (device === 'controller') return compactControllerBinding(bindingFor('controller', actionId)) || '—';
    return compactDesktopBinding(bindingFor('desktop', actionId)) || '—';
  }

  function bindingActionForButton(button) {
    if (button?.dataset?.worldInput) return button.dataset.worldInput;
    if (!button?.id) return null;
    return FIXED_BINDING_ACTION_BY_BUTTON_ID[button.id]
      || ACTION_SLOT_BY_BUTTON_ID[button.id]
      || null;
  }

  function normalizedText(value) {
    return String(value || '').replace(/[_/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function visibleActionLabel(button) {
    return normalizedText(
      button?.querySelector?.('.abt-label, .ts-lbl, .arc-label')?.textContent
      || button?.getAttribute?.('aria-label')
      || button?.title
      || ''
    );
  }

  function isAttackButton(button) {
    if (!button) return false;
    if (button.classList?.contains('combat-dual-input') || button.dataset?.combatSlot) return true;
    const action = normalizedText(button.dataset?.action).toLowerCase().replace(/\s+/g, '_'); // Used for the brief frame before combat decoration classes are applied.
    return ATTACK_ACTION_IDS.has(action);
  }

  function compactMeaning(value) {
    const text = normalizedText(value).toUpperCase(); // Used to preserve the actual visible action wording rather than inventing a second action vocabulary.
    if (!text) return '';
    const stripped = text
      .replace(/^HOLD (TO )?/, '')
      .replace(/^TAP (TO )?/, '')
      .replace(/^SELECT /, '')
      .replace(/^USE /, 'USE ')
      .trim(); // Removes interaction-instruction boilerplate that does not describe what the icon itself means.
    if (stripped.length <= 16) return stripped;
    const words = stripped.split(' '); // Used to keep long generated labels readable without shrinking them into illegibility.
    if (words.length > 1 && words[0].length <= 12) return words[0];
    return stripped.slice(0, 15);
  }

  function meaningForButton(button) {
    if (!button || button.id==='btnCombatInput' || isAttackButton(button)) return '';
    if(button.id==='toolBtn'&&window.Shattercasks?.toolArchAction?.()==='pickup')return window.Shattercasks?.heldBurdenInfo?.()?'STOW':'PICK UP';
    const fixed = FIXED_MEANING_BY_BUTTON_ID[button.id];
    if (fixed) return fixed;
    if (!button.closest?.('#actionStack')) return '';
    return compactMeaning(visibleActionLabel(button));
  }

  function ensureTextOverlay(button, className, text) {
    let overlay = [...(button?.children || [])].find(child => child.classList?.contains(className)) || null; // Direct-child lookup avoids confusing labels embedded inside dynamically rebuilt icon hosts.
    if (!text) {
      overlay?.remove?.();
      return null;
    }
    if (!overlay) {
      overlay = document.createElement('span'); // Used as the stable presentation layer that survives icon-host replacement by action-arch-icons.js.
      overlay.className = className;
      overlay.setAttribute('aria-hidden', 'true');
      button.appendChild(overlay);
    }
    if (overlay.textContent !== text) overlay.textContent = text;
    return overlay;
  }

  function decorateButton(button) {
    if (!button) return;
    const meaning = meaningForButton(button); // Centered only for non-attack actions per the player's request.
    const meaningOverlay = ensureTextOverlay(button, 'arch-meaning-label', meaning);
    if (meaningOverlay) {
      const long = meaning.length > 8 && meaning.length <= 12; // Controls the intermediate font size without redundant class mutations.
      const veryLong = meaning.length > 12; // Controls the smallest label font size.
      // DOMTokenList.toggle can enqueue a class mutation even when the token is unchanged.
      // Our own observer watches class, so only write when the desired state differs.
      if (meaningOverlay.classList.contains('long') !== long) meaningOverlay.classList.toggle('long', long);
      if (meaningOverlay.classList.contains('very-long') !== veryLong) meaningOverlay.classList.toggle('very-long', veryLong);
    }

    const bindingAction = bindingActionForButton(button); // Used independently of meaning text so attack buttons can still show their configured physical input.
    const binding = bindingText(bindingAction);
    ensureTextOverlay(button, 'arch-input-binding', binding);
    // decorateButton() reruns on every refresh() pass, and a dataset write goes
    // through setAttribute under the hood, which (confirmed with a live DOM
    // attribute-modified breakpoint on #btnAction1 while chasing this) queues a
    // real attribute mutation even when the value is unchanged. Harmless to any
    // OTHER observer (data-arch-binding-action isn't in anyone's attributeFilter),
    // but still a real per-frame write for no reason once the value settles.
    if (bindingAction) { if (button.dataset.archBindingAction !== bindingAction) button.dataset.archBindingAction = bindingAction; }
    else if (button.dataset.archBindingAction !== undefined) delete button.dataset.archBindingAction;
  }

  function refresh() {
    refreshQueued = false;
    document.querySelectorAll(DECORATED_SELECTOR).forEach(decorateButton);
  }

  function queueRefresh() {
    if (refreshQueued) return;
    refreshQueued = true;
    requestAnimationFrame(refresh);
  }

  const INPUT_DEVICE_POLL_MS = 250; // The last-used input device (mouse vs gamepad) rarely changes; no per-frame precision needed.

  function watchInputDevice() {
    const device = currentInputDevice();
    if (device !== lastRenderedInputDevice) {
      lastRenderedInputDevice = device;
      queueRefresh();
    }
  }

  function startInputDeviceWatcher() {
    if (inputDeviceWatcherStarted || typeof setInterval !== 'function') return;
    inputDeviceWatcherStarted = true;
    setInterval(watchInputDevice, INPUT_DEVICE_POLL_MS);
  }

  function debugSnapshot() {
    return [...document.querySelectorAll(DECORATED_SELECTOR)].map(button => ({
      id: button.id || null,
      action: button.dataset?.action || null,
      attack: isAttackButton(button),
      meaning: button.querySelector?.(':scope > .arch-meaning-label')?.textContent || null,
      bindingAction: button.dataset?.archBindingAction || null,
      binding: button.querySelector?.(':scope > .arch-input-binding')?.textContent || null,
      inputDevice: currentInputDevice(),
    }));
  }

  function install() {
    injectStyles();
    window.addEventListener('hobunji-input-bindings-changed', queueRefresh);
    window.addEventListener('hobunji-input-bindings-reset', queueRefresh);
    window.addEventListener('hobunjiPlayerReady', queueRefresh);
    // Every button DECORATED_SELECTOR can match lives under #arcContainer (the
    // static action-arc anchor in index.html), so watching document.body's entire
    // subtree used to mean any unrelated DOM change anywhere on the page -- a HUD
    // element ticking, a settings row updating, anything -- queued a full
    // decorate() pass over every action button for no reason. #arcContainer is
    // present in the static markup from load, so it's always available here; the
    // document.body fallback only guards a markup change removing/renaming it.
    const watchRoot = document.getElementById('arcContainer') || document.body;
    observer = new MutationObserver(queueRefresh); // Watches contextual item/tool actions because refreshActionBar rebuilds their icon/label contents frequently.
    observer.observe(watchRoot, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-action', 'data-world-input', 'data-combat-slot', 'aria-label', 'class', 'title'],
    });
    startInputDeviceWatcher();
    queueRefresh();
  }

  window.ArchButtonLabels = {
    installed: true,
    refresh: queueRefresh,
    getDebug: debugSnapshot,
    getInputDevice: currentInputDevice,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
})();