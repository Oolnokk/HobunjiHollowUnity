// Player-only combat-movement trinket hooks. Installed over Combat before game.js initializes.
(() => {
  'use strict';
  if (window.SpecializedCombatTrinketHooks) return;
  const EPSILON = 1e-5; // Used to detect a new knockback impulse without reapplying resistance every frame.
  let lastDodge = false; // Tracks the player dodge's leading edge across Combat.update calls.
  let lastKnockback = null; // Snapshot of last movement impulse, used for direct-game damage fallback.
  let protectedFromCombatDamage = false; // Prevents double-scaling when the Combat.deps damage adapter already reduced the impulse.
  let lastEvent = null; // Exposed through mobile diagnostics for movement tests.

  function modifier(key) {
    const player = window.Combat?.deps?.player; // Only the local equipment wearer's active modifiers count.
    if (!player) return 1;
    const value = Number(window.ResourceSystem?.statModifier?.(player, key));
    return Number.isFinite(value) && value > 0 ? value : 1;
  }

  function onDodge(player) {
    const travelMul = modifier('dodgeEfficacy') * modifier('dodgeTravel'); // Anchor Talisman shortens travel without granting or shortening invulnerability.
    const iframeMul = modifier('dodgeEfficacy') * modifier('dodgeIframe'); // Fractured Guard extends i-frames independently from travel.
    if (!player || (travelMul === 1 && iframeMul === 1)) return;
    const now = performance.now(); // Common base for the remaining dodge invulnerability.
    const hadTravel = Number.isFinite(player.dodgeT) && player.dodgeT > 0; // Only present an effect if a nonzero dodge property was actually modified.
    if (Number.isFinite(player.dodgeT)) player.dodgeT = Math.max(0, player.dodgeT * travelMul);
    const remaining = Math.max(0, (Number(player.invulnUntil) || 0) - now);
    if (remaining > 0) player.invulnUntil = now + remaining * iframeMul;
    lastEvent = { kind: 'dodge', travelMultiplier: travelMul, iframeMultiplier: iframeMul };
    const trinket = key => window.TrinketSystem?.statMultiplier?.(player,key) ?? 1;
    const contributed = (hadTravel && travelMul !== 1 && trinket('dodgeEfficacy') * trinket('dodgeTravel') !== 1)
      || (remaining > 0 && iframeMul !== 1 && trinket('dodgeEfficacy') * trinket('dodgeIframe') !== 1);
    if (contributed) {
      const root = window.PlayerBodyTransformComposer?.getPlayerMesh?.() || combat.deps?.playerMesh || player.avatarRef?.group;
      window.ParticleCompositor?.playAtAnchor?.('trinket-dodge', root, {scene:combat.deps?.getActiveScene?.(),getCamera:()=>combat.deps?.getActiveCamera?.()});
    }
  }

  function showKnockback(player){
    if((window.TrinketSystem?.statMultiplier?.(player,'knockbackDistance')??1)===1)return;
    const root=window.PlayerBodyTransformComposer?.getPlayerMesh?.()||combat.deps?.playerMesh||player?.avatarRef?.group;
    window.ParticleCompositor?.playAtAnchor?.('trinket-resist',root,{scene:combat.deps?.getActiveScene?.(),getCamera:()=>combat.deps?.getActiveCamera?.()});
  }
  function onNewUnwrappedKnockback(player) {
    if (!player || protectedFromCombatDamage) return;
    const mul = modifier('knockbackDistance'); // Applied only to the impulse, never damage, Footing, or stagger.
    if (mul === 1) return;
    const vx = Number(player.knockbackVX), vy = Number(player.knockbackVY);
    if (Number.isFinite(vx)) player.knockbackVX = vx * mul;
    if (Number.isFinite(vy)) player.knockbackVY = vy * mul;
    lastEvent = { kind: 'knockback-fallback', multiplier: mul };showKnockback(player);
  }

  const combat = window.Combat; // Existing Combat instance is established before this script loads.
  if (!combat?.update || !combat?.init) return;
  const originalInit = combat.init.bind(combat); // Preserves all earlier Combat initialization extensions.
  combat.init = function specializedCombatTrinketInit(injected) {
    if (injected && typeof injected.damagePlayer === 'function' && !injected.damagePlayer.__specializedTrinketKnockback) {
      const originalDamage = injected.damagePlayer; // Original hit handler still owns Health, Footing and stagger.
      const wrappedDamage = function specializedCombatTrinketDamagePlayer(amount, fromX, fromY, knockbackPxS, ...rest) {
        const mul = modifier('knockbackDistance'); // Knockback only; incoming damage and Footing are unchanged.
        if (mul !== 1 && Number.isFinite(Number(knockbackPxS)) && Number(knockbackPxS) > 0) {
          protectedFromCombatDamage = true; // Skips post-update fallback for this same hit.
          lastEvent = { kind: 'knockback', multiplier: mul };
          const before=Math.hypot(Number(combat.deps?.player?.knockbackVX)||0,Number(combat.deps?.player?.knockbackVY)||0);
          const result=originalDamage.call(this, amount, fromX, fromY, knockbackPxS * mul, ...rest);
          const wearer=combat.deps?.player,after=Math.hypot(Number(wearer?.knockbackVX)||0,Number(wearer?.knockbackVY)||0);
          if(after>before+EPSILON)showKnockback(wearer);return result;
        }
        return originalDamage.call(this, amount, fromX, fromY, knockbackPxS, ...rest);
      };
      wrappedDamage.__specializedTrinketKnockback = true;
      injected.damagePlayer = wrappedDamage;
    }
    return originalInit(injected);
  };
  combat.init.__specializedCombatTrinkets = true;

  const originalUpdate = combat.update.bind(combat); // Other systems may wrap this later; all see the same player state.
  combat.update = function specializedCombatTrinketUpdate(dt) {
    const result = originalUpdate(dt);
    const player = combat.deps?.player; // Evaluated after original update to recognize the authoritative new pose/impulse.
    const dodging = !!player?.dodging;
    if (dodging && !lastDodge) onDodge(player);
    lastDodge = dodging;

    const t = Math.max(0, Number(player?.knockbackT) || 0);
    const vx = Number(player?.knockbackVX) || 0, vy = Number(player?.knockbackVY) || 0;
    const previous = lastKnockback;
    const changedImpulse = t > 0 && (previous?.t <= 0 || (!previous && t > 0) ||
      (Math.hypot(vx, vy) > Math.hypot(previous?.vx || 0, previous?.vy || 0) + EPSILON));
    if (changedImpulse) onNewUnwrappedKnockback(player); // Covers direct game.js hits not routed through Combat.deps.
    lastKnockback = player ? { t, vx: Number(player.knockbackVX) || 0, vy: Number(player.knockbackVY) || 0 } : null;
    protectedFromCombatDamage = false;
    return result;
  };
  combat.update.__specializedCombatTrinkets = true;
  window.SpecializedCombatTrinketHooks = Object.freeze({
    debugSnapshot: () => ({ lastDodge, lastKnockback, lastEvent, dodgeMultiplier: modifier('dodgeEfficacy'), dodgeTravelMultiplier: modifier('dodgeTravel'), dodgeIframeMultiplier: modifier('dodgeIframe'), knockbackMultiplier: modifier('knockbackDistance') }),
  });
  for(const id of ['trinket-dodge','trinket-resist'])window.ParticleCompositor?.load?.(id)?.catch(()=>{}); // Warm the small authored recipe; no renderer or frame work starts here.
  window.__specializedCombatTrinketDebug = () => window.SpecializedCombatTrinketHooks.debugSnapshot(); // Mobile diagnostics without DevTools.
})();
