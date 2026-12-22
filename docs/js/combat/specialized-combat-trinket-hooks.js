// Player-only dodge trinket hooks. Incoming knockback is owned by ResourceSystem and the impulse handler.
(() => {
  'use strict';
  if (window.SpecializedCombatTrinketHooks) return;
  let lastDodge = false; // Tracks the player dodge's leading edge across Combat.update calls.
  let lastEvent = null; // Exposed through mobile diagnostics for movement tests.

  function modifier(key) {
    const player = window.Combat?.deps?.player; // Only the local equipment wearer's active modifiers count.
    if (!player) return 1;
    const value = Number(window.ResourceSystem?.statModifier?.(player, key));
    return Number.isFinite(value) && value > 0 ? value : 1;
  }

  function onDodge(player) {
    const travelMul = window.ResourceSystem?.combinedStatModifier?.(player, ['dodgeEfficacy', 'dodgeTravel'])
      ?? Math.max(0.1, modifier('dodgeEfficacy') + modifier('dodgeTravel') - 1); // Add equipment travel modifiers; outfit weight remains a separate multiplier.
    const iframeMul = window.ResourceSystem?.combinedStatModifier?.(player, ['dodgeEfficacy', 'dodgeIframe'])
      ?? Math.max(0.1, modifier('dodgeEfficacy') + modifier('dodgeIframe') - 1); // Invulnerability uses its own additive equipment total.
    if (!player || (travelMul === 1 && iframeMul === 1)) return;
    const now = performance.now(); // Common base for the remaining dodge invulnerability.
    if (Number.isFinite(player.dodgeT)) player.dodgeT = Math.max(0, player.dodgeT * travelMul);
    const remaining = Math.max(0, (Number(player.invulnUntil) || 0) - now);
    if (remaining > 0) player.invulnUntil = now + remaining * iframeMul;
    lastEvent = { kind: 'dodge', travelMultiplier: travelMul, iframeMultiplier: iframeMul };
  }

  const combat = window.Combat; // Existing Combat instance is established before this script loads.
  if (!combat?.update) return;

  const originalUpdate = combat.update.bind(combat); // Other systems may wrap this later; all see the same player state.
  combat.update = function specializedCombatTrinketUpdate(dt) {
    const result = originalUpdate(dt);
    const player = combat.deps?.player; // Evaluated after original update to recognize the authoritative new pose/impulse.
    const dodging = !!player?.dodging;
    if (dodging && !lastDodge) onDodge(player);
    lastDodge = dodging;

    return result;
  };
  combat.update.__specializedCombatTrinkets = true;
  window.SpecializedCombatTrinketHooks = Object.freeze({
    debugSnapshot: () => ({ lastDodge, lastEvent, dodgeMultiplier: modifier('dodgeEfficacy'), dodgeTravelMultiplier: modifier('dodgeTravel'), dodgeIframeMultiplier: modifier('dodgeIframe'), knockbackMultiplier: window.ResourceSystem?.getKnockbackTakenMultiplier?.(combat.deps?.player) ?? 1 }),
  });
  window.__specializedCombatTrinketDebug = () => window.SpecializedCombatTrinketHooks.debugSnapshot(); // Mobile diagnostics without DevTools.
})();
