// Corroded Health — persistent Bruised-Health-style vulnerability.
(() => {
  'use strict';

  const RS = window.ResourceSystem; // Used to extend the already-loaded shared resource system in place.
  if (!RS?.AFFLICTIONS || typeof RS.applyDamage !== 'function' || typeof RS.tick !== 'function') {
    console.error('combat-corroded-health.js requires resource-system.js to load first');
    return;
  }
  if (window.HobunjiCorrodedHealth) return;

  const CORRODED_COLOR = 0xb6d94c; // Used by resource rings and projectile trails for the new acidic vulnerability.
  const SLOW_PASSIVE_RECOVERY_PER_SEC = 0.02; // Used to give otherwise non-recovering afflicted resource segments a deliberately tiny passive recovery rate.
  const originalApplyDamage = RS.applyDamage.bind(RS); // Used after the power-hit extension resolves Bruised + Corroded bonus damage.
  const originalTick = RS.tick.bind(RS); // Used before applying the slow fallback recovery for afflictions marked recovers:false.
  const POWER_HIT_DESC = 'A received heavy attack, condition-qualified quick attack, or combo finisher deals bonus damage up to the attack\'s normal damage, then consumes it.'; // Shared wording keeps Compendium descriptions aligned with the runtime rule.

  if (RS.AFFLICTIONS.bruisedHealth) {
    RS.AFFLICTIONS.bruisedHealth.desc = POWER_HIT_DESC + ' Any remaining old Bruising converts into the damaging Health afflictions newly applied by that hit, up to their applied amounts, shared proportionally.';
  }

  RS.AFFLICTIONS.corrodedHealth = {
    name: 'Corroded Health',
    resource: 'health',
    extend: 'currentBack',
    priority: 75,
    recovers: false,
    desc: `${POWER_HIT_DESC} Recovers only very slowly on its own.`,
  };

  // Poisoned Health is the non-homeostatic version of Bleeding Health;
  // Corroded Health follows the same relationship to Bruised Health. Both
  // vulnerabilities are consumed by a power hit: a heavy attack, the third
  // step of a combo, or a quick attack whose own condition bonus is active.
  // Bruised uses the normal affliction-recovery rate; Corroded now uses the
  // shared very-slow fallback applied to every recovers:false affliction.
  RS.applyDamage = function applyDamageWithCorrosion(entity, amount, opts = {}) {
    const consumesVulnerability = !!(opts?.heavy || opts?.consumeHealthVulnerability); // Used by heavy attacks plus explicitly-qualified combo/quick attacks.
    if (!consumesVulnerability || !(amount > 0) || entity?.stableRole === 'shoulderPet' || (window.RomanceFamily?.isProtectedFamilyChild?.(entity?.rec?.id || entity?.id) ?? window.RomanceFamily?.isBasketBaby?.(entity?.rec?.id || entity?.id))) return originalApplyDamage(entity, amount, opts);

    const normalDamage = amount; // Used as the independent cap for both power-hit vulnerability pools.
    const bruisedBonus = Math.min(RS.getAffliction(entity, 'bruisedHealth'), normalDamage); // Used to preserve the original Bruised Health heavy rule for every power hit.
    const corrodedBonus = Math.min(RS.getAffliction(entity, 'corrodedHealth'), normalDamage); // Used as the persistent Corroded Health power-hit vulnerability bonus.
    if (bruisedBonus > 0) RS.removeAffliction(entity, 'bruisedHealth', bruisedBonus);
    if (corrodedBonus > 0) RS.removeAffliction(entity, 'corrodedHealth', corrodedBonus);

    // The original function's only vulnerability-specific step is Bruised
    // Health consumption on opts.heavy. We already resolved both pools above,
    // so disable both qualification flags before delegating to avoid consuming
    // Bruised twice while retaining every other option (tag, afflictions,
    // ranged metadata, etc.).
    const remainingBruising = RS.getAffliction(entity, 'bruisedHealth'); // Snapshot before the hit can apply fresh Bruising.
    const bruisedDotBuildup = remainingBruising > 0 && (opts.afflictionBonuses || opts.fixedAfflictionBuildup) && !opts.environmentalImpact && opts.source !== 'afflictionTick' ? new Map() : null; // Collect actual new DoTs through ordinary and Drunken Health damage routes.
    const lost = originalApplyDamage(entity, normalDamage + bruisedBonus + corrodedBonus, {
      ...opts,
      heavy: false,
      consumeHealthVulnerability: false,
      bruisedDotBuildup,
    });
    if (bruisedDotBuildup?.size) RS.convertBruisedDotBuildup(entity, remainingBruising, bruisedDotBuildup, opts);
    return lost;
  };

  function recoverNonStandardAfflictions(entity, dt) {
    const seconds = Math.max(0, Number(dt) || 0); // Used to keep the fallback frame-rate independent and reject bad tick deltas.
    if (!(seconds > 0) || !entity?.afflictions) return;

    const cfg = typeof RS.config === 'function' ? RS.config() : null; // Used with the existing rest-state helper so slow recovery keeps the normal rested bonus.
    const rest = cfg && typeof RS.getRestInfo === 'function' ? RS.getRestInfo(entity, cfg) : null; // Used to double the fallback recovery while the entity is rested, matching normal affliction recovery.
    const amount = SLOW_PASSIVE_RECOVERY_PER_SEC * (rest?.rested ? 2 : 1) * seconds; // Used as the per-tick amount removed from every recovers:false affliction.
    if (!(amount > 0)) return;

    for (const [id, definition] of Object.entries(RS.AFFLICTIONS)) {
      if (definition?.recovers !== false || !(RS.getAffliction(entity, id) > 0)) continue;
      // These have dedicated recovery paths; applying the fallback would
      // double-pay their natural recovery.
      if (id === 'drunkenFooting' || id === 'drunkenHealth'
        || id === 'congealedHealth' || id === 'scentMarkedHealth' || id === 'rentHealth' || id === 'entrancedHealth'
        || id === 'bleedingHealth' || id === 'burningHealth' || id === 'poisonedHealth' || id === 'kindlingHealth') continue; // Dedicated DoTs convert buildup into damage; Rent Health is sacred-only.
      const scale = RS.getAfflictionNaturalRecoveryScale?.(id) ?? 1;
      if (scale < 1 || (!definition.enhanced && !definition.immutable)) RS.recoverAfflictionNaturally(entity, id, amount * scale);
      else RS.removeAffliction(entity, id, amount); // Keep enhanced reserves and immutable fallback behavior unchanged.
    }
    RS.enforceCaps?.(entity);
  }

  RS.tick = function tickWithSlowPersistentAfflictionRecovery(entity, dt, opts = {}) {
    const result = originalTick(entity, dt, opts);
    recoverNonStandardAfflictions(entity, dt);
    return result;
  };

  // Keep runtime descriptions honest for existing afflictions whose authored
  // copy still says they never recover. The Compendium reads this registry at
  // render time, so no separate UI special case is needed.
  for (const definition of Object.values(RS.AFFLICTIONS)) {
    if (definition?.recovers !== false || typeof definition.desc !== 'string') continue;
    definition.desc = definition.desc.replace(/does not recover on its own\.?/i, 'Recovers only very slowly on its own.');
  }

  if (window.ResourceRings?.AFFLICTION_COLORS) {
    window.ResourceRings.AFFLICTION_COLORS.corrodedHealth = CORRODED_COLOR;
  }

  window.HobunjiCorrodedHealth = {
    id: 'corrodedHealth',
    color: CORRODED_COLOR,
    slowPassiveRecoveryPerSec: SLOW_PASSIVE_RECOVERY_PER_SEC,
  };
})();