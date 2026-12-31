// Combat input — tap-vs-hold detection for the weapon tool's two inputs
// (desktop left/right click, mobile's two weapon action-bar buttons), and
// dispatch into whichever ability the player's loadout has bound to the
// resulting slot (tap1/tap2/hold1/hold2).
//
// Tap/hold disambiguation: on press, start a timer. If released before
// HOLD_THRESHOLD_S, it's a tap — fires at release, so quick taps never pay
// any added latency. If still held when the threshold passes, the bound
// hold ability starts immediately and keeps updating every frame until
// release ends it.
(() => {
  "use strict";
  if (!window.Combat?.loadout) { console.error('combat-input.js requires combat-core.js + combat-loadout.js to load first'); return; }

  const BASE_HOLD_THRESHOLD_S = 0.24; // Authored weapon-action timing before the player's shared adjustment.
  function holdThresholdS() {
    return (window.InputHoldTiming?.thresholdMs?.(BASE_HOLD_THRESHOLD_S * 1000) ?? BASE_HOLD_THRESHOLD_S * 1000) / 1000;
  }
  const STALLED_PRESS_SETTLE_MS = 50; // Lets queued release events catch up before a backdated press triggers a held attack; only affects delayed presses.
  const AUTO_TARGET_STORAGE_KEY = 'hobunjiMobileAutoTargetEnabled'; // Compatibility key; enabled state is never restored automatically.
  const MOBILE_AUTO_TARGET_AVAILABLE = false; // Temporarily disables player-selectable mobile assist without deleting lock-on infrastructure.
  let autoTargetEnabled = false; // Targeting requires an explicit tap or hold in this session.
  let autoTargetControl = null; // Cached Settings checkbox synchronized with runtime state.

  function makeSlotState() {
    return {
      down: false, downAt: 0, deliveredAtMs: 0, holding: false, // deliveredAtMs lets the hold threshold await a delayed physical release after a browser stall.
      lastTransition: null, lastTransitionAtMs: 0, lastQueuedAtMs: null, lastQueueWaitMs: null, // Input handoff timestamps for mobile diagnostics.
      pressDeliveryLagMs: 0, releaseDeliveryLagMs: 0, // Measured physical-event delivery lag shown in getState() for mobile diagnostics.
      alignmentRequest: null, // Cancel handle for an offensive hold that is still aligning before windup.
      holdAbility: null, // Ability captured at the hold threshold so loadout swaps cannot change the pending action.
      holdStarted: false, // Distinguishes a real hold windup from one still waiting for alignment.
      releaseQueued: false, // Preserves an early release until transient alignment completes.
    };
  }
  const slots = { 1: makeSlotState(), 2: makeSlotState() };
  const queuedAttacks = new Map(); // One shared pending offensive start across both weapon inputs; first accepted input owns the buffer.
  let lastAlignmentHandoff = { phase: 'idle', startedAtMs: 0, releasedAtMs: 0 };

  function now() {
    return performance.now() / 1000;
  }

  // Browser input Event.timeStamp is the physical event's monotonic timestamp,
  // which may predate its JavaScript delivery when a long render blocks the UI
  // thread. Controller polls have no event timestamp and use arrival time.
  function inputTimeMs(phase, physicalEvent = null) {
    const receivedAtMs = performance.now(); // Fallback for gamepads, non-event callers and clocks from an incompatible origin.
    const event = physicalEvent; // Only an explicitly routed physical event may backdate a combat press; frame-polled controllers use arrival time.
    const eventType = String(event?.type || '');
    const acceptable = phase === 'press'
      ? /^(keydown|mousedown|pointerdown|touchstart)$/.test(eventType)
      : /^(keyup|mouseup|pointerup|touchend)$/.test(eventType);
    if (!acceptable) return receivedAtMs;
    let stampedAtMs = Number(event.timeStamp); // Used only for bounded historical onset/release calculations.
    if (stampedAtMs > 1e12 && Number.isFinite(performance.timeOrigin)) stampedAtMs -= performance.timeOrigin;
    return Number.isFinite(stampedAtMs) && stampedAtMs >= 0
      && stampedAtMs <= receivedAtMs + 8 && receivedAtMs - stampedAtMs <= 5000
      ? Math.min(stampedAtMs, receivedAtMs) : receivedAtMs;
  }

  function isAutoTargetEnabled() {
    return MOBILE_AUTO_TARGET_AVAILABLE && !window.matchMedia?.('(pointer: fine)').matches && autoTargetEnabled;
  }

  function autoTargetSettingsSnapshot() {
    return {
      available: MOBILE_AUTO_TARGET_AVAILABLE,
      enabled: isAutoTargetEnabled(),
      preferenceEnabled: autoTargetEnabled,
      mobileOnly: true,
      defaultEnabled: false,
      storageKey: AUTO_TARGET_STORAGE_KEY,
      controlMounted: !!autoTargetControl,
    };
  }

  function setAutoTargetEnabled(enabled, options = {}) {
    const nextEnabled = MOBILE_AUTO_TARGET_AVAILABLE && !!enabled; // Normalized preference used by the attack-alignment gate and Settings checkbox.
    const persist = options.persist !== false; // Allows regression/debug callers to change runtime state without writing browser storage.
    const changed = autoTargetEnabled !== nextEnabled; // Emits a targeting transition only when the preference actually changes.
    autoTargetEnabled = nextEnabled;
    if (autoTargetControl) autoTargetControl.checked = autoTargetEnabled;
    if (persist) {
      try { localStorage.setItem(AUTO_TARGET_STORAGE_KEY, autoTargetEnabled ? 'true' : 'false'); }
      catch (_) {}
    }
    if (changed) window.dispatchEvent(new CustomEvent('hobunji-auto-target-change'));
    return isAutoTargetEnabled();
  }

  function mountAutoTargetSetting() {
    if (!MOBILE_AUTO_TARGET_AVAILABLE) return false;
    if (window.matchMedia?.('(pointer: fine)').matches) return false;
    const existingControl = document.getElementById('settingMeleeAutoTarget'); // Reuses an already-mounted control if Settings rerenders around this module.
    if (existingControl) {
      autoTargetControl = existingControl;
      autoTargetControl.checked = autoTargetEnabled;
      return true;
    }

    const settingsPane = document.querySelector('#mpSettings .settings-pane'); // Existing Settings column that receives the Combat section.
    if (!settingsPane) return false;
    const cameraZoomRow = document.getElementById('settingZoom')?.closest('.settings-row') || null; // Stable Camera-section row used only as an insertion anchor.
    const cameraSectionTitle = cameraZoomRow?.previousElementSibling || null; // Existing Camera heading kept after the injected Combat section.
    const insertBefore = cameraSectionTitle?.parentElement === settingsPane ? cameraSectionTitle : null; // Falls back to appending if Settings markup changes.

    const sectionTitle = document.createElement('div'); // Combat heading visually groups the new player-facing targeting preference.
    sectionTitle.className = 'settings-section-title';
    sectionTitle.style.marginTop = '10px';
    sectionTitle.textContent = 'Combat';

    const row = document.createElement('label'); // Standard Settings row matching the existing toggle presentation and controller navigation hooks.
    row.className = 'settings-row';
    row.innerHTML = '<div class="settings-label">' +
      '<div class="settings-name">Auto-target</div>' +
      '<div class="settings-desc">Mobile only. Starts off and switches off when combat ends or your weapon is put away. Gradually turns the camera toward your target, more slowly up close. Drag heavy or ranged attack buttons to aim manually. Tap TARGET to toggle; hold and drag to choose prey or an enemy.</div>' +
      '</div>' +
      '<span class="settings-toggle"><input type="checkbox" id="settingMeleeAutoTarget"><span class="toggle-slider"></span></span>';

    settingsPane.insertBefore(sectionTitle, insertBefore);
    settingsPane.insertBefore(row, insertBefore);
    autoTargetControl = row.querySelector('#settingMeleeAutoTarget');
    if (!autoTargetControl) return false;
    autoTargetControl.checked = autoTargetEnabled;
    autoTargetControl.addEventListener('change', () => setAutoTargetEnabled(autoTargetControl.checked));
    return true;
  }

  // Read-only state bridge for HUD presentation. Gameplay still owns every
  // transition below; callers cannot mutate the internal slot objects.
  function getState(slotIndex) {
    const s = slots[slotIndex];
    if (!s) return null;
    return {
      slotIndex,
      down: s.down,
      holding: s.holding,
      holdStarted: s.holdStarted,
      alignmentPending: !!s.alignmentRequest,
      releaseQueued: s.releaseQueued,
      attackQueued: queuedAttacks.has(slotIndex),
      downForS: s.down ? Math.max(0, now() - s.downAt) : 0,
      pressDeliveryLagMs: s.pressDeliveryLagMs,
      releaseDeliveryLagMs: s.releaseDeliveryLagMs,
      holdThresholdS: holdThresholdS(),
      lastTransition: s.lastTransition, lastTransitionAtMs: s.lastTransitionAtMs,
      lastQueuedAtMs: s.lastQueuedAtMs, lastQueueWaitMs: s.lastQueueWaitMs,
    };
  }

  // Announces only real state-machine transitions so the arch coin-flip can
  // happen on the same frame the input becomes a hold on every device.
  function emitState(slotIndex, reason) {
    const s = slots[slotIndex];
    if (!s) return;
    const atMs = performance.now(); // Only transitions, never a new polling loop.
    s.lastTransition = reason;
    s.lastTransitionAtMs = atMs;
    if (reason === 'attack-queued') { s.lastQueuedAtMs = atMs; s.lastQueueWaitMs = null; }
    if (reason === 'attack-dequeued' && s.lastQueuedAtMs !== null) s.lastQueueWaitMs = Math.max(0, atMs - s.lastQueuedAtMs);
    const detail = getState(slotIndex);
    detail.reason = reason;
    window.dispatchEvent(new CustomEvent('hobunji-combat-input-state', { detail }));
  }

  // Legacy fallback for tap slots only: fires the weapon tool's existing
  // cut/slash swing exactly as it behaved before any loadout ability claimed
  // that slot. There's no equivalent legacy behavior for hold slots, since
  // the weapon tool never had a hold action before this system existed.
  function legacyTapFallback(slotIndex) {
    const deps = window.Combat.deps;
    if (!deps?.fireLegacyWeaponAction) return;
    deps.fireLegacyWeaponAction(slotIndex);
  }

  function abilityForId(abilityId) {
    return abilityId ? window.Combat.abilities.get(abilityId) : null;
  }

  // Same choke point, for the Footing/impact stagger lockout (see combat-
  // core.js's isStaggered/beginStagger, set from game.js's damagePlayer) —
  // reeling from a hit blocks starting any weapon action, tap or hold alike
  // (combo/quick-attack/charged-breaker/flurry/counter-shield's riposte also
  // each carry their own isStaggered guard at their actual attack-commit
  // point, since a hold ability like Charged Breaker can still be staggered
  // AFTER startHold already passed this check but before it releases).
  function echoReplaying() {
    return !!window.FeyHypedAttacks?.isReplaying?.(window.Combat?.deps?.player);
  }

  function blockedByActionLock(ignoreEcho = false) {
    return !!(window.WagonPrototype?.seated || window.CharacterActionLocks?.isLocked?.('player', 'actions') || window.CharacterActionLocks?.isLocked?.('player', 'tools') || window.PlayerDowned?.isDowned?.() || window.Mounts?.rideState === 'climbLeap'
      || (!ignoreEcho && echoReplaying()) || window.BattleTactics?.ownsAttackWindup?.()); // Two Hyper-speed swings must finish consecutively without another input starting in the second swing. // Scripted cliff-crossing must not run a foot lunge through the mounted loadout. // A downed player cannot start melee abilities (js/player-downed.js); the ranged weapon bypasses Combat.input.
  }

  function blockedByStagger() {
    const deps = window.Combat.deps;
    if (!window.Combat.isStaggered(deps?.player)) return false;
    deps?.showToast?.("Staggered!", false);
    return true;
  }

  function attackStartDelayS() {
    return window.Combat.attackStartDelayS?.() ?? window.CombatVocalizations?.attackStartDelayS?.() ?? 0; // Compatibility for isolated older editor hosts.
  }

  function runAfterAttackAlignment(callback, slotIndex, slotId) {
    if(window.BattleTactics?.hookOwnsAttacks?.())return null;
    if (queuedAttacks.size) dropStaleQueuedAttacks(); // Expired or invalid reservations must not swallow the next deliberate input.
    if (queuedAttacks.size) {
      // Even if the gate just cleared between frames, the reserved input runs first.
      emitState(slotIndex, 'attack-buffer-full');
      return null;
    }
    if (attackStartDelayS() > 0) {
      const deps = window.Combat.deps; // Capture equipment context so a delayed action cannot use a replacement weapon.
      const request = { // Accept during any phase; dispatch only when the existing attack gate clears.
        callback,
        queuedAtMs: now() * 1000,
        slotId, // Identifies the reserved tap or hold, independently of registry object identity.
        abilityId: window.Combat.loadout.getSlot(slotId),
        weaponKey: deps?.currentWeaponKey?.(),
        mounted: !!window.Combat.loadout?.isMounted?.(),
        cancel() {
          if (queuedAttacks.get(slotIndex) !== request) return;
          queuedAttacks.delete(slotIndex);
          const s = slots[slotIndex]; // A canceled pending hold owns no later release.
          if (s?.alignmentRequest === request) {
            s.alignmentRequest = null;
            s.releaseQueued = false;
            s.holdAbility = null;
          }
        },
      };
      queuedAttacks.set(slotIndex, request);
      emitState(slotIndex, 'attack-queued');
      return request;
    }

    if (!isAutoTargetEnabled()) {
      const bypassedAtMs = performance.now(); // Diagnostic timestamp proving the attack skipped target acquisition rather than aligning invisibly.
      lastAlignmentHandoff = { phase: 'disabled-bypass', startedAtMs: bypassedAtMs, releasedAtMs: bypassedAtMs };
      callback();
      return null;
    }
    if (window.Combat.loadout?.isMounted?.()) {
      const bypassedAtMs = performance.now(); // Mounted strikes retain direct rider steering, with no on-foot alignment requests.
      lastAlignmentHandoff = { phase: 'mounted-bypass', startedAtMs: bypassedAtMs, releasedAtMs: bypassedAtMs };
      callback();
      return null;
    }
    const requestAlignment = window.Combat.deps?.requestMeleeAttackAlignment;
    if (!requestAlignment) { callback(); return null; }
    let attackStarted = false;
    let alignmentCancelled = false; // Prevents an obsolete asynchronous alignment callback from starting a newer press.
    const startAttackOnce = () => {
      if (attackStarted || alignmentCancelled) return;
      attackStarted = true;
      lastAlignmentHandoff = { phase: 'windup-started', startedAtMs: performance.now(), releasedAtMs: 0 };
      callback();
    };
    const handle = requestAlignment(startAttackOnce);
    if (!handle?.runAttack) {
      if (attackStarted) lastAlignmentHandoff = { phase: 'immediate', startedAtMs: performance.now(), releasedAtMs: performance.now() };
      return handle || null;
    }
    const finishAlignment = handle.runAttack.bind(handle);
    const cancelAlignment = handle.cancel?.bind(handle);
    let releaseQueued = false;
    lastAlignmentHandoff = { phase: 'aligning', startedAtMs: 0, releasedAtMs: 0 };
    handle.runAttack = () => {
      if (releaseQueued || alignmentCancelled) return;
      releaseQueued = true;
      startAttackOnce();
      requestAnimationFrame(() => {
        if (alignmentCancelled) return;
        lastAlignmentHandoff = { phase: 'released-after-windup', startedAtMs: lastAlignmentHandoff.startedAtMs, releasedAtMs: performance.now() };
        finishAlignment();
      });
    };
    handle.cancel = () => {
      alignmentCancelled = true;
      lastAlignmentHandoff = { phase: 'cancelled', startedAtMs: lastAlignmentHandoff.startedAtMs, releasedAtMs: performance.now() };
      cancelAlignment?.();
    };
    return handle;
  }

  function fireTap(slotIndex) {
    if (window.GameplayInputRouter?.isAttackBlocked?.()) return; // Shared context ownership outranks every tap-slot attack, including delayed legacy attacks.
    window.BandageSystem?.cancel?.('attack');
    if (blockedByActionLock() || blockedByStagger() || window.Combat.deps?.player?.prone) return;
    if(window.BattleTactics?.hookOwnsAttacks?.()){if(slotIndex===1)window.BattleTactics.startHookThrow();return;}
    const slotId = 'tap' + slotIndex;
    const abilityId = window.Combat.loadout.getSlot(slotId); // Stable identity checked when the queued tap commits.
    const ability = abilityForId(abilityId);
    if (!ability?.onTap && window.Combat.loadout?.isMounted?.()) return; // An empty mounted slot cannot reserve the shared offensive buffer.
    runAfterAttackAlignment(() => {
      if (window.BattleTactics?.hookOwnsAttacks?.() || blockedByActionLock() || blockedByStagger() || window.Combat.deps?.player?.prone || window.GameplayInputRouter?.isAttackBlocked?.() || window.Combat.loadout.getSlot(slotId) !== abilityId) return;
      if (ability?.onTap) ability.onTap({ slotIndex, slotId });
      else if (!window.Combat.loadout?.isMounted?.()) legacyTapFallback(slotIndex); // An empty mounted slot never triggers an ordinary cut/slash as a fallback.
    }, slotIndex, slotId);
  }

  function startHold(slotIndex, fromHeldUpdate = false) {
    const s = slots[slotIndex];
    if (!s || blockedByActionLock() || blockedByStagger() || window.GameplayInputRouter?.isAttackBlocked?.()) return;
    if(window.BattleTactics?.hookOwnsAttacks?.()){if(slotIndex===1)window.BattleTactics.startHookThrow();return;}
    const slotId = 'hold' + slotIndex;
    const abilityId = window.Combat.loadout.getSlot(slotId); // Captures the held technique without relying on repeated lookup object identity.
    const ability = abilityForId(abilityId);
    s.holdAbility = ability;
    s.holdStarted = false;
    s.releaseQueued = false;
    const start = () => {
      s.alignmentRequest = null;
      if (window.BattleTactics?.hookOwnsAttacks?.() || blockedByActionLock() || blockedByStagger() || window.Combat.deps?.player?.prone || (!s.down && !s.releaseQueued) || !ability?.onHoldStart || window.GameplayInputRouter?.isAttackBlocked?.() || window.Combat.loadout.getSlot(slotId) !== abilityId) {
        s.holdAbility = null;
        s.releaseQueued = false;
        return;
      }
      s.holdStarted = true;
      ability.onHoldStart({ slotIndex, slotId });
      if (s.releaseQueued) endHold(slotIndex); // Use the normal finally-protected release cleanup, including when a callback throws.
      else if (fromHeldUpdate && s.down && ability.updateOnHoldStart) updateHold(slotIndex, 0); // Live holds can commit on the threshold frame; a release-only reconstruction must not pay for a strike.
    };
    if (ability?.category === 'offensiveHold') {
      let resolvedSynchronously = false;
      const handle = runAfterAttackAlignment(() => { resolvedSynchronously = true; start(); }, slotIndex, slotId);
      if (!resolvedSynchronously) {
        s.alignmentRequest = handle;
        if (!handle) s.holdAbility = null; // A rejected second hold owns no pending ability.
      }
    } else {
      start();
    }
  }

  function updateHold(slotIndex, dt) {
    const s = slots[slotIndex];
    if (!s?.holdStarted) return;
    const slotId = 'hold' + slotIndex;
    s.holdAbility?.onHoldUpdate?.({ slotIndex, slotId }, dt);
  }

  function endHold(slotIndex, cancelled = false) {
    const s = slots[slotIndex];
    if (!s) return;
    const slotId = 'hold' + slotIndex;
    if (s.alignmentRequest && !s.holdStarted) {
      s.releaseQueued = true;
      return;
    }
    if (s.holdStarted) {
      const finish = cancelled ? (s.holdAbility?.onHoldCancel || s.holdAbility?.onHoldEnd) : s.holdAbility?.onHoldEnd; // Canceled holds use cleanup without release attacks when the ability supports it.
      try {
        finish?.({ slotIndex, slotId, cancelled });
      } finally {
        s.holdStarted = false;
        s.releaseQueued = false;
        s.holdAbility = null;
      }
    }
    s.holdStarted = false;
    s.releaseQueued = false;
    s.holdAbility = null;
  }

  // Call on pointerdown/touch-start for the given slot (1 or 2).
  function pressStart(slotIndex, physicalEvent = null) {
    if (window.GameplayInputRouter?.isAttackBlocked?.()) return; // No attack state and no bandage cancellation on a context-owned press.
    window.BandageSystem?.cancel?.('attack');
    const s = slots[slotIndex];
    if (window.WagonPrototype?.seated) window.WagonPrototype.noteSeatedMelee?.(); // Prompt to stand; never auto-stand.
    if (!s || s.down || blockedByActionLock() || window.Combat.deps?.player?.prone) return;
    if (queuedAttacks.size) dropStaleQueuedAttacks();
    if (queuedAttacks.has(slotIndex) && s.alignmentRequest === queuedAttacks.get(slotIndex)) {
      emitState(slotIndex, 'attack-buffer-full'); // A new press cannot displace a released but reserved offensive hold.
      return;
    }
    const pressedAtMs = inputTimeMs('press', physicalEvent); // The same event timestamp follows the input through delayed frame processing.
    s.down = true;
    s.downAt = pressedAtMs / 1000;
    s.deliveredAtMs = performance.now(); // A press queued behind a stalled frame must not start a hold before its queued release has a chance to arrive.
    s.pressDeliveryLagMs = Math.max(0, performance.now() - pressedAtMs);
    s.holding = false;
    s.alignmentRequest?.cancel?.();
    s.alignmentRequest = null;
    s.holdAbility = null;
    s.holdStarted = false;
    s.releaseQueued = false;
    emitState(slotIndex, 'press-start');
  }

  // Call on pointerup/touch-end for the given slot.
  function pressEnd(slotIndex, physicalEvent = null) {
    const s = slots[slotIndex];
    if (!s || !s.down) return;
    if (/^(pointercancel|touchcancel|lostpointercapture)$/.test(String(physicalEvent?.type || ''))) {
      abortPress(slotIndex); // Losing physical ownership must never turn a canceled touch or pointer into a melee attack.
      return;
    }
    if (blockedByActionLock(s.holdStarted && !s.holdAbility?.onHoldCancel) || window.GameplayInputRouter?.isAttackBlocked?.()) { abortPress(slotIndex); return; }
    const releasedAtMs = inputTimeMs('release', physicalEvent); // The real release time disambiguates holds when a frame could not run.
    s.releaseDeliveryLagMs = Math.max(0, performance.now() - releasedAtMs);
    try {
      if (!s.holding && releasedAtMs / 1000 - s.downAt >= holdThresholdS()) {
        s.holding = true; // A full physical hold cannot become a tap merely because the frame update stalled.
        emitState(slotIndex, 'hold-threshold-on-release');
        startHold(slotIndex); // Reuse the existing alignment/ability ownership and cancel rules, never synthesize a tap.
      }
      if (s.holding) endHold(slotIndex);
      else fireTap(slotIndex);
    } finally {
      s.down = false;
      s.holding = false;
      emitState(slotIndex, 'press-end');
    }
  }

  // Disarms a press without firing a tap or release attack. Equipment
  // stowing uses the same cancellation cleanup as physical input loss.
  function cancelPress(slotIndex) {
    // Disarming a started hold must also release the ability's stance/windup.
    abortPress(slotIndex);
  }

  // Ends an already-started hold, but never turns a canceled pending press
  // into a tap. Used when the browser loses ownership of the physical input.
  function abortPress(slotIndex) {
    queuedAttacks.get(slotIndex)?.cancel();
    const s = slots[slotIndex];
    if (!s || (!s.down && !s.holdStarted && !s.alignmentRequest)) return;
    try {
      if (s.holdStarted) endHold(slotIndex, true);
    } finally {
      try {
        s.alignmentRequest?.cancel?.();
      } finally {
        s.alignmentRequest = null;
        s.down = false;
        s.holding = false;
        s.holdAbility = null;
        s.holdStarted = false;
        s.releaseQueued = false;
        emitState(slotIndex, 'press-abort');
      }
    }
  }

  function abortAllPresses() {
    try { abortPress(1); }
    finally { abortPress(2); }
  }

  // A buffered start belongs to the swing it was queued behind: drop it once the
  // weapon is no longer out (tool switch, held bag item) or it has waited far
  // longer than any attack (e.g. queued at a doorway, then Combat.update paused
  // inside an interior), so it can never land as an invisible hit later.
  const QUEUED_ATTACK_MAX_AGE_MS = 4000;
  function dropStaleQueuedAttacks() {
    const deps = window.Combat.deps;
    const tool = deps?.getActiveTool?.(); // Hosts without the dep (headless harnesses) are treated as weapon-out.
    const heldMode = deps?.getHeldMode?.(); // Explicitly stowed equipment is not a live attack context.
    const weaponOut = (tool === undefined || tool === 'weapon') && heldMode !== 'item' && heldMode !== 'none';
    const nowMs = now() * 1000;
    for (const [slotIndex, request] of [...queuedAttacks]) {
      if (weaponOut && request.weaponKey === deps?.currentWeaponKey?.()
          && request.mounted === !!window.Combat.loadout?.isMounted?.()
          && request.abilityId === window.Combat.loadout.getSlot(request.slotId)
          && nowMs - request.queuedAtMs <= QUEUED_ATTACK_MAX_AGE_MS) continue;
      request.cancel();
      emitState(slotIndex, 'attack-queue-dropped');
    }
  }

  // Ticked once per frame from Combat.update(dt) (wired in combat-core.js).
  function update(dt) {
    if (blockedByActionLock(true) || ((slots[1].down || slots[2].down || queuedAttacks.size > 0) && window.GameplayInputRouter?.isAttackBlocked?.())) {
      abortAllPresses(); // A context appearing during an existing tap/hold cancels that physical input permanently until a fresh press.
      for (const request of [...queuedAttacks.values()]) request.cancel(); // A buffered swing cannot fire later after the contextual prompt disappears.
      return;
    }
    if (window.Combat.deps?.player?.prone || window.Combat.isStaggered(window.Combat.deps?.player)) {
      abortAllPresses();
      return;
    }
    if (echoReplaying()) {
      // Replay owns the next swing, not the original physical hold. Cancel only unstarted presses.
      for (const slotIndex of [1, 2]) {
        if (!slots[slotIndex].holdStarted) abortPress(slotIndex);
      }
      return;
    }
    if (queuedAttacks.size) dropStaleQueuedAttacks();
    if (queuedAttacks.size && !(attackStartDelayS() > 0)) {
      const [slotIndex, request] = queuedAttacks.entries().next().value; // Drain one start per frame so it can establish its own duration gate.
      queuedAttacks.delete(slotIndex);
      const wasPendingHold = slots[slotIndex]?.alignmentRequest === request; // Transfer cancellation ownership if the buffered hold now needs target alignment.
      const alignment = runAfterAttackAlignment(request.callback, slotIndex, request.slotId);
      if (wasPendingHold && slots[slotIndex].alignmentRequest === request) slots[slotIndex].alignmentRequest = alignment;
      emitState(slotIndex, 'attack-dequeued');
    }
    for (const slotIndex of [1, 2]) {
      const s = slots[slotIndex];
      if (!s.down) continue;
      if (window.Combat.deps?.player?.prone) {
        abortPress(slotIndex);
        continue;
      }
      if (!s.holding) {
        const settleMs = Math.min(STALLED_PRESS_SETTLE_MS, s.pressDeliveryLagMs); // Live player-selected hold timing; stalled physical presses retain their event-reconciliation grace.
        if (now() - s.downAt >= holdThresholdS() && performance.now() - s.deliveredAtMs >= settleMs) {
          s.holding = true;
          emitState(slotIndex, 'hold-threshold');
          startHold(slotIndex, true);
        }
      } else {
        updateHold(slotIndex, dt);
      }
    }
  }

  window.Combat.input = {
    get HOLD_THRESHOLD_S() { return holdThresholdS(); },
    pressStart,
    pressEnd,
    cancelPress,
    abortPress,
    abortAllPresses,
    fireTap,
    getState,
    hasPendingAttack: () => queuedAttacks.size>0||slots[1].down||slots[2].down||!!slots[1].alignmentRequest||!!slots[2].alignmentRequest||slots[1].holdStarted||slots[2].holdStarted, // Shared reservation check, no snapshot allocation.
    queueSnapshot: () => [...queuedAttacks.keys()],
    clearQueuedAttacks: () => { for (const request of [...queuedAttacks.values()]) request.cancel(); },
    autoTargetAvailable: MOBILE_AUTO_TARGET_AVAILABLE,
    isAutoTargetEnabled,
    setAutoTargetEnabled,
    autoTargetSettingsSnapshot,
    mountAutoTargetSetting,
    alignmentHandoffSnapshot: () => ({ ...lastAlignmentHandoff }),
    update,
  };

  // Piggyback on the existing per-frame Combat.update(dt) hook rather than
  // asking game.js for a second one.
  const _coreUpdate = window.Combat.update;
  window.Combat.update = function (dt) {
    _coreUpdate(dt);
    update(dt);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountAutoTargetSetting, { once: true });
  } else {
    mountAutoTargetSetting();
  }

  // A lost release must not leave a defensive stance or charging heavy alive.
  window.addEventListener('blur', abortAllPresses);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) abortAllPresses();
  });
})();
