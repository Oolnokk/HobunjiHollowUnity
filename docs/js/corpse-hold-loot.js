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
  const HIVE_ACTION = 'hive_harvest'; // Separate routed world action; same timer/HUD as corpse holds.
  let deps = null; // { getActiveAction, getActionHeldDown, getAimedHoldCorpse, showToast }
  let holdT = 0; // Seconds held on the current target.
  let holdId = null; // World-object id being looted.
  let interrupted = false; // Set by a hit; cleared once the button is released.
  let hud = null; // { root, label, fill } resolved lazily.
  let hudVisible = false; // Tracked so idle frames make no DOM writes.
  let lastHudWidth = null; // Avoid identical style writes between displayed percentage steps.
  let activeKind = null; // The action whose continuous hold currently owns the progress timer.
  let hivePress = null; // Immutable router press identity: release/repress between ticks cannot carry progress.
  let blockedHivePress = null; // An interrupt before the first simulation tick still cancels that exact gesture.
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
    hideHud();
  }

  function update(dt) {
    if (!deps) return;
    const router = window.GameplayInputRouter;
    const action = deps.getActiveAction();
    const press = router?.getWorldContextPress?.(HIVE_ACTION) || null;
    const kind = press || action === HIVE_ACTION ? HIVE_ACTION : HOLD_ACTION; // The router, not HUD selection, owns a live hive press.
    const held = kind === HIVE_ACTION ? !!press : !!deps.getActionHeldDown();
    if (activeKind !== kind || hivePress !== press) {
      if (activeKind) router?.canContinueHold?.(activeKind, false);
      reset(); interrupted = false; activeKind = kind; hivePress = press;
    }
    const holdAllowed = router?.canContinueHold?.(kind, held) ?? held;
    if (!held) { interrupted = false; blockedHivePress = null; }
    if (held && (!holdAllowed || (press && blockedHivePress === press))) interrupted = true;
    const target = holdAllowed && !interrupted
      ? (kind === HIVE_ACTION ? deps.getAimedHoldHive?.() : action === HOLD_ACTION ? deps.getAimedHoldCorpse() : null) : null;
    // The press captures its target before the first update. Invalid aim at any point, including the very first tick, cancels until release.
    if (kind === HIVE_ACTION && held && (!press.holdTargetId || target?.id !== press.holdTargetId)) {
      interrupted = true; reset(); return;
    }
    if (!target) { if (holdId !== null || hudVisible) reset(); return; }
    if (holdId !== target.id) {
      holdId = target.id; holdT = 0; hideHud();
      target.onHoldStart?.(); // Optional one-shot hook: provoking a nighttime hive happens on the first attempt, before the hold completes.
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

  function interrupt() {
    const press = window.GameplayInputRouter?.getWorldContextPress?.(HIVE_ACTION);
    if (press) blockedHivePress = press;
    if (holdId !== null || press) interrupted = true;
    reset();
  }

  window.CorpseHoldLoot = Object.freeze({
    HOLD_ACTION,
    HIVE_ACTION,
    init,
    update,
    interrupt,
    debugSnapshot: () => ({ holdT, holdId, activeKind, hiveTargetId: hivePress?.holdTargetId || null, interrupted, hudVisible, lastResult }),
  });
})();
