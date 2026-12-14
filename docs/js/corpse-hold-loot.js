// Hold-to-loot for corpses that ask for it (entity.lootHoldSeconds > 0, e.g.
// cave catacomb skeletons from js/cave-site-system.js). Same input contract
// as the den-nest take and bandit-tent loot holds: the corpse's world object
// offers the 'corpse_hold_loot' action, a held interaction fills
// #corpseLootHud, and completing the hold runs the corpse's ordinary
// 'obj_loot_corpse' loot. Getting hit interrupts it until the button is
// released.
(() => {
  'use strict';

  const HOLD_ACTION = 'corpse_hold_loot';
  const REVIVE_KIND = 'companion_revive'; // Existing input-router policy for a physically captured pet or player rescue.
  const isDirectReviveTargetId = id => typeof id === 'string' && /^(?:companion|player)-revive:/.test(id);
  const TOTEM_KIND = 'companion_totem_revive'; // Recall has its own combat policy despite sharing the corpse timer.
  const HIVE_ACTION = 'hive_harvest'; // Separate routed world action; same timer/HUD as corpse holds.
  let deps = null; // { getActiveAction, getActionHeldDown, getAimedHoldCorpse, showToast }
  let holdT = 0; // Seconds held on the current target.
  let holdId = null; // World-object id being looted.
  let holdEpisode = null; // Downed episode captured by the current rescue gesture.
  let interrupted = false; // Set by a hit; cleared once the button is released.
  let hud = null; // { root, label, fill } resolved lazily.
  let hudVisible = false; // Tracked so idle frames make no DOM writes.
  let lastHudWidth = null; // Avoid identical style writes between displayed percentage steps.
  let activeKind = null; // The action whose continuous hold currently owns the progress timer.
  let routedPress = null; // Immutable router press identity: release/repress between ticks cannot carry progress.
  let blockedRoutedPress = null; // An interrupt before the first simulation tick still cancels that exact gesture.
  let lastResult = null; // Diagnostics.

  function init(injectedDeps) { deps = injectedDeps; }

  function hudEls() {
    if (!hud && typeof document !== 'undefined') {
      hud = { root: document.getElementById('corpseLootHud'), label: document.getElementById('corpseLootLabel'), fill: document.getElementById('corpseLootFill') };
    }
    return hud;
  }

  function hideHud() {
    if (!hudVisible) return;
    hudVisible = false;
    lastHudWidth = null;
    hudEls()?.root?.classList.remove('visible');
  }

  function showHud(label, pct) {
    const els = hudEls();
    if (!els?.root) return;
    if (!hudVisible) { hudVisible = true; els.root.classList.add('visible'); if (els.label) els.label.textContent = label; }
    const width = Math.min(100, Math.round(pct)) + '%';
    if (els.fill && lastHudWidth !== width) { els.fill.style.width = width; lastHudWidth = width; }
  }

  function reset() {
    holdT = 0;
    holdId = null;
    holdEpisode = null;
    hideHud();
  }

  function update(dt) {
    if (!deps) return;
    const router = window.GameplayInputRouter;
    const action = deps.getActiveAction();
    const hive = router?.getWorldContextPress?.(HIVE_ACTION) || null;
    const corpse = router?.getWorldContextPress?.(HOLD_ACTION) || null;
    const revive = corpse && isDirectReviveTargetId(corpse.holdTargetId) ? corpse : null; // Only a real Interact A/B press can claim combat revival.
    const press = hive || corpse; // A captured ordinary corpse hold also survives changes to the visible attack arch.
    const totem = corpse?.holdTargetId?.startsWith('companion-totem:'); // A recalled pet must not inherit a corpse's combat exemption.
    const kind = hive ? HIVE_ACTION : revive ? REVIVE_KIND : totem ? TOTEM_KIND : HOLD_ACTION;
    const held = !!press || (!router?.getWorldContextPress && kind === HOLD_ACTION && action === HOLD_ACTION && !!deps.getActionHeldDown()); // Only an actual world press owns a production hold; standalone legacy adapters can still exercise the timer.
    if (activeKind !== kind || routedPress !== press) {
      if (activeKind) router?.canContinueHold?.(activeKind, false);
      reset(); interrupted = false; activeKind = kind; routedPress = press;
    }
    const holdAllowed = router?.canContinueHold?.(kind, held) ?? held;
    if (!held) { interrupted = false; blockedRoutedPress = null; }
    if (held && (!holdAllowed || (press && blockedRoutedPress === press))) interrupted = true;
    const target = holdAllowed && !interrupted
      ? (kind === HIVE_ACTION ? deps.getAimedHoldHive?.() : kind === REVIVE_KIND ? deps.getAimedHoldRevive?.(press.holdTargetId) : (corpse || action === HOLD_ACTION) ? deps.getAimedHoldCorpse() : null) : null;
    // Every routed hold captures its target before the first update; stale aim, locks and target changes cancel until release.
    if (press && (!press.holdTargetId || target?.id !== press.holdTargetId)) {
      interrupted = true; reset(); return;
    }
    if (!target || (kind === HOLD_ACTION && (target.type === 'companion_revive' || target.type === 'player_revive' || target.type === TOTEM_KIND))) { // Ordinary corpse presses cannot acquire a pet or totem.
      if (holdId !== null || hudVisible) reset(); return;
    }
    if (holdId !== target.id) {
      holdId = target.id; holdEpisode = target.reviveEpisode ?? null; holdT = 0; hideHud();
      target.onHoldStart?.(); // Optional one-shot hook: provoking a nighttime hive happens on the first attempt, before the hold completes.
    }
    // Direct rescue never owns a second progress timer. holdT measures only
    // gesture cadence, and the victim's countdown supplies the HUD percentage.
    if (kind === REVIVE_KIND) {
      if (typeof target.onRevivePulses !== 'function' || (target.reviveEpisode ?? null) !== holdEpisode) {
        interrupted = true; reset(); return; // Never fall through to loot or transfer partial cadence to a fresh downing.
      }
      const interval = window.PlayerDowned?.CONFIG?.revivePulseSeconds ?? 0.5;
      const prior = Math.floor((holdT + 1e-9) / interval);
      holdT += Math.max(0, Number.isFinite(dt) ? dt : 0);
      const pulses = Math.floor((holdT + 1e-9) / interval) - prior;
      const completed = pulses > 0 && target.onRevivePulses(pulses);
      if (completed) {
        lastResult = { ok: true, message: '' }; // The victim's owner already handled the actual revival and feedback.
        reset(); interrupted = true;
      } else showHud(target.holdLabel || 'Reviving...', (target.getReviveProgress?.() ?? 0) * 100);
      return;
    }
    holdT += dt;
    const holdSeconds = Math.max(0.1, Number(target.holdSeconds) || 2);
    showHud(target.holdLabel || 'Looting...', (holdT / holdSeconds) * 100);
    if (holdT < holdSeconds) return;
    reset();
    interrupted = true; // One loot per press: release before the next body starts filling.
    lastResult = target.onAction(kind === HIVE_ACTION ? HIVE_ACTION : 'obj_loot_corpse') || null;
    if (lastResult?.message) deps.showToast?.(lastResult.message, !!lastResult.ok);
  }

  // Queried only at passive rally expiry. Revalidate the actual physical press and target.
  function isActiveDirectRescue(targetId) {
    const press = window.GameplayInputRouter?.getWorldContextPress?.(HOLD_ACTION);
    if (!isDirectReviveTargetId(targetId) || press?.holdTargetId !== targetId || blockedRoutedPress === press || (routedPress === press && interrupted)) return false;
    const target = deps?.getAimedHoldRevive?.(targetId);
    return target?.id === targetId && typeof target.onRevivePulses === 'function' &&
      (routedPress !== press || holdId === null || holdEpisode === (target.reviveEpisode ?? null));
  }

  function interrupt() {
    const router = window.GameplayInputRouter;
    const corpse = router?.getWorldContextPress?.(HOLD_ACTION);
    const press = router?.getWorldContextPress?.(HIVE_ACTION) || corpse; // A hit before the first tick also cancels ordinary corpse searches.
    if (press) blockedRoutedPress = press;
    if (holdId !== null || press) interrupted = true;
    reset();
  }

  window.CorpseHoldLoot = Object.freeze({
    HOLD_ACTION,
    HIVE_ACTION,
    isDirectReviveTargetId,
    isActiveDirectRescue,
    init,
    update,
    interrupt,
    debugSnapshot: () => ({ holdT, holdId, activeKind, hiveTargetId: activeKind === HIVE_ACTION ? routedPress?.holdTargetId || null : null, reviveTargetId: activeKind === REVIVE_KIND ? routedPress?.holdTargetId || null : null, capturedTargetId: routedPress?.holdTargetId || null, interrupted, hudVisible, lastResult }),
  });
})();
