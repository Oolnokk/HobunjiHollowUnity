// Footing damage scaling and post-hit recovery grace period.
//
// Every gameplay source already drains balance through ResourceSystem.spendFooting.
// This bridge keeps that choke point authoritative: requested Footing damage is
// doubled once here, and any successful loss restarts a short no-regen window.
(() => {
  'use strict';

  const RS = window.ResourceSystem;
  if (!RS?.spendFooting || !RS?.tick || RS.__footingDamageRecoveryBridgeInstalled) return;
  RS.__footingDamageRecoveryBridgeInstalled = true;

  const FOOTING_DAMAGE_MULTIPLIER = 2;
  const FOOTING_RECOVERY_DELAY_S = 1.5;
  const FOOTING_FULL_RECOVERY_S = 3; // Used to derive the baseline recovery rate from each entity's maximum Footing.
  const PRONE_FULL_RECOVERY_S = 2; // Baseline prone refill after the one-second prone delay.
  const PRONE_FOOTING_RECOVERY_MULTIPLIER = FOOTING_FULL_RECOVERY_S / PRONE_FULL_RECOVERY_S; // Preserve relative encounter-specific recovery rates.
  const nowMs = () => performance.now();

  function proneRecoveryDelaySeconds() {
    const configured = Number(window.SCRATCHBONES_CONFIG?.game?.combat?.resourceSystem?.proneRecoveryDelayS); // Matches ResourceSystem's prone-only delay.
    return configured > 0 ? configured : 1;
  }

  function recoveryDelayRemaining(entity) {
    if (entity?.prone) return Math.max(0, proneRecoveryDelaySeconds() - (Number(entity.proneT) || 0));
    const lastDamageAt = Number(entity?.lastFootingDamageAt);
    if (!Number.isFinite(lastDamageAt)) return 0;
    const elapsedS = Math.max(0, (nowMs() - lastDamageAt) / 1000);
    const delayMultiplier = Math.max(0.1, Number(window.ResourceSystem?.statModifier?.(entity, 'footingRecoveryDelay')) || 1); // Unshaken shortens the standing hit-to-regen lockout without increasing Footing recovery speed.
    return Math.max(0, FOOTING_RECOVERY_DELAY_S * delayMultiplier - elapsedS);
  }

  function defaultFootingRegenPerSec(entity) {
    const maxFooting = Math.max(0, Number(entity?.maxFooting) || 0); // Used here so baseline empty-to-full recovery stays three seconds at any maximum.
    return maxFooting / FOOTING_FULL_RECOVERY_S;
  }

  const sharedScale = typeof RS.registerStatModifierProvider === 'function'; // Resource owner also needs this scale before quantizing continuous movement costs.
  if (sharedScale) RS.registerStatModifierProvider((_entity, key) => key === 'incomingFootingDamage' ? FOOTING_DAMAGE_MULTIPLIER : 1);
  const previousSpendFooting = RS.spendFooting.bind(RS);
  RS.spendFooting = function doubledFootingDamage(entity, amount, reason = 'hit', options = {}) {
    // Prone already makes an entity immune to Footing loss. Keep that rule
    // explicit at the delay-owning choke point too so hits received while
    // prone can never create or refresh lastFootingDamageAt.
    if (entity?.prone) return 0;
    const requested = Math.max(0, Number(amount) || 0) * (sharedScale || options.effectiveCost ? 1 : FOOTING_DAMAGE_MULTIPLIER);
    const spent = previousSpendFooting(entity, requested, reason, options);
    if (spent > 0) entity.lastFootingDamageAt = nowMs();
    return spent;
  };

  const previousTick = RS.tick.bind(RS);
  RS.tick = function delayedFootingRecoveryTick(entity, dt, options = {}) {
    const delayActive = !entity?.prone && recoveryDelayRemaining(entity) > 0; // Standing grace stays unchanged; ResourceSystem owns the prone-only delay.
    const explicitRate = Number(options.footingRegenPerSec); // Used below so an explicitly supplied encounter-specific rate can still override the baseline three-second rate.
    const baseFootingRegenPerSec = Number.isFinite(explicitRate) ? Math.max(0, explicitRate) : defaultFootingRegenPerSec(entity); // Used below before the prone-only acceleration so encounter-specific rates retain their relative tuning.
    const footingRegenPerSec = delayActive
      ? 0
      : baseFootingRegenPerSec * (entity?.prone ? PRONE_FOOTING_RECOVERY_MULTIPLIER : 1); // Passed through ResourceSystem.tick's existing rate override; its pre-existing rested multiplier remains unchanged.
    return previousTick(entity, dt, {
      ...options,
      footingRegenPerSec,
    });
  };

  window.HobunjiFootingDamageRecovery = Object.freeze({
    damageMultiplier: FOOTING_DAMAGE_MULTIPLIER,
    recoveryDelaySeconds: FOOTING_RECOVERY_DELAY_S,
    fullRecoverySeconds: FOOTING_FULL_RECOVERY_S,
    proneRecoveryMultiplier: PRONE_FOOTING_RECOVERY_MULTIPLIER,
    proneFullRecoverySeconds: PRONE_FULL_RECOVERY_S,
    proneRecoveryDelaySeconds,
    recoveryDelayRemaining,
    defaultFootingRegenPerSec,
    getDebug(entity = window.Combat?.deps?.player) {
      return {
        damageMultiplier: FOOTING_DAMAGE_MULTIPLIER,
        recoveryDelaySeconds: FOOTING_RECOVERY_DELAY_S,
        fullRecoverySeconds: FOOTING_FULL_RECOVERY_S,
        proneRecoveryMultiplier: PRONE_FOOTING_RECOVERY_MULTIPLIER,
        proneRecoveryDelaySeconds: proneRecoveryDelaySeconds(),
        proneFullRecoverySeconds: PRONE_FULL_RECOVERY_S,
        defaultFootingRegenPerSec: defaultFootingRegenPerSec(entity),
        recoveryDelayRemaining: recoveryDelayRemaining(entity),
        lastFootingDamageAt: Number.isFinite(Number(entity?.lastFootingDamageAt))
          ? Number(entity.lastFootingDamageAt)
          : null,
      };
    },
  });
})();
