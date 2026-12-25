// Companion order while the player is downed.
//
// Holding Action 3 opens the shared command wheel (js/npc-command-wheel.js):
//   * Fight — the companion keeps attacking, so a kill gives Second Wind.
//   * Revive me — it breaks off, runs to its owner and fills the revival bar.
// The order is remembered for the session, so it does not have to be picked
// again each time the player goes down. A companion that its downed owner just
// helped up revives them back for the rest of that downing (returnRescue),
// unless a different order is picked on the wheel.
//
// game.js's companion loop asks isReviving() and, when true, hands movement to
// tickRevive(). Revive speed/run speed/Health restored come from the training
// perks in js/stable-companion-resilience.js.
(() => {
  'use strict';
  if (window.CompanionCommandWheel) return;

  const OWNER_ID = 'companion-command-wheel';
  const HOLD_MS = 320;
  const REACH_TILES = 1.1; // How close the companion stands to revive its owner.
  const ORDERS = Object.freeze({
    fight: { icon: '⚔️', label: 'Fight' },
    revive: { icon: '💗', label: 'Revive me' },
  });

  let deps = null; // { player, companionObjects, TILE, showToast, getCurrentArea }
  let order = 'fight';
  let returningRescue = false; // This downing only: overrides the remembered order with 'revive'.
  let claimedOrder = null; // Order shown on the live claim; null while unclaimed.
  let holdTimer = null;
  let rally = 0; // Fraction of the next revival-bar second the companion has earned.
  let lastRevive = null; // Diagnostics.

  function init(injected) { deps = injected; }

  function ownerDowned() { return window.PlayerDowned?.isDowned?.() === true; }

  function isOwnCompanion(actor) {
    return !!deps && !!actor?.isCompanion && actor.stableRole === 'companion' && actor.banditCompanion !== true &&
      !actor.npcCompanionOwnerId && (actor.master || deps.player) === deps.player;
  }

  function availableCompanion() {
    for (const actor of deps?.companionObjects || []) {
      if (isOwnCompanion(actor) && !actor._downed && actor.health > 0 && (!actor.areaId || actor.areaId === deps.getCurrentArea())) return actor;
    }
    return null;
  }

  function currentOrder() { return returningRescue ? 'revive' : order; }

  function returnRescue() { if (ownerDowned()) returningRescue = true; }

  function setOrder(next) {
    if (!ORDERS[next]) return false;
    returningRescue = false;
    if (next !== order) rally = 0;
    order = next;
    const name = availableCompanion()?.name || 'Your companion';
    deps?.showToast?.(next === 'revive' ? `🐾 ${name} is coming to revive you.` : `🐾 ${name} will keep fighting.`, true);
    syncClaim();
    return true;
  }

  function wheelSource() {
    return {
      owner: OWNER_ID,
      debugId: OWNER_ID,
      lockReason: 'Choosing a companion order',
      centerLabel: () => `${availableCompanion()?.name || 'Companion'}\n${ORDERS[currentOrder()].label}`,
      blocked: () => !ownerDowned() || !availableCompanion(),
      options: () => Object.entries(ORDERS).map(([id, def]) => ({ id, ...def, active: id === currentOrder(), run: () => setOrder(id) })),
    };
  }

  function cancelHold() {
    if (holdTimer !== null) clearTimeout(holdTimer);
    holdTimer = null;
  }

  function wheelIsOurs() { return window.NpcCommandWheel?.activeSource?.()?.owner === OWNER_ID; }

  function onPress() {
    if (wheelIsOurs()) { window.NpcCommandWheel.commit(); return; }
    cancelHold();
    holdTimer = setTimeout(() => {
      holdTimer = null;
      window.NpcCommandWheel?.openCustom?.(wheelSource());
    }, window.InputHoldTiming?.thresholdMs?.(HOLD_MS) ?? HOLD_MS);
  }

  function onRelease(detail) {
    cancelHold();
    if (wheelIsOurs()) window.NpcCommandWheel.release(detail?.canceled);
  }

  function syncClaim() {
    const registry = window.WorldActionInputClaims;
    const want = ownerDowned() && availableCompanion() ? currentOrder() : null;
    if (want === claimedOrder) return;
    claimedOrder = want;
    if (!want) {
      cancelHold();
      if (wheelIsOurs()) window.NpcCommandWheel.close();
      registry?.clearClaims?.(OWNER_ID);
      return;
    }
    registry?.setClaims?.(OWNER_ID, [{
      actionId: 'action3', label: `Hold: companion (${ORDERS[want].label})`, hudIcon: ORDERS[want].icon,
      showInArch: true, priorityClass: 'equippedUtility', onPress, onRelease,
    }]);
  }

  // Once per un-paused frame.
  function update() {
    if (!deps) return;
    if (!ownerDowned()) { rally = 0; returningRescue = false; }
    syncClaim();
  }

  function isReviving(actor) {
    return currentOrder() === 'revive' && ownerDowned() && isOwnCompanion(actor) && !actor._downed;
  }

  // Moves the companion to its owner, then feeds the revival bar. Returns true while moving.
  function tickRevive(actor, dt, travelToward, speed) {
    const player = deps.player;
    const stats = window.CompanionResilience?.ownerReviveStats?.(actor) || { rate: 3.5, speedMultiplier: 1, healthFraction: 0.5 };
    if (Math.hypot(player.x - actor.x, player.y - actor.y) > REACH_TILES * deps.TILE) {
      return !!travelToward(actor, player.x, player.y, speed * stats.speedMultiplier, dt);
    }
    actor.vx = 0; actor.vy = 0;
    rally += Math.max(0, dt) * stats.rate;
    const pulses = Math.floor(rally + 1e-9);
    if (pulses > 0) {
      rally = Math.max(0, rally - pulses);
      lastRevive = { companion: actor.stableId || actor.id || null, rate: stats.rate, at: Date.now() };
      window.PlayerDowned?.applyRevivePulses?.(pulses, 'companion-revive', { healthFraction: stats.healthFraction, rescuerName: actor.name });
    }
    return false;
  }

  window.CompanionCommandWheel = Object.freeze({
    init,
    update,
    setOrder,
    getOrder: currentOrder,
    returnRescue,
    isReviving,
    tickRevive,
    debugSnapshot: () => ({ order: currentOrder(), returningRescue, claimed: claimedOrder !== null, open: wheelIsOurs(), lastRevive }),
  });
})();
