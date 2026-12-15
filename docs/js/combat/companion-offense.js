// Shared animal-companion offensive stat aggregation.
//
// Every source that empowers a player's animal companion (Engraved Whistle
// trinket, Sicced target debuff, future perks) registers ONE provider here
// instead of searching for the others. Providers return per-channel
// multipliers; this module multiplies them together and applies the result
// to a single companion hit's outgoing payload (Health damage, Footing
// damage, affliction buildup) before it reaches the ordinary damageCreature
// path. Wild/bandit animals are never affected: only entities flagged
// isCompanion whose master is the player.
(() => {
  'use strict';

  // Authored companion-only profiles. These are absolute values, not owner-relative
  // calculations. Wild definitions and hostile Beastmaster variants keep their own tuning.
  // Design target: see docs/architecture/animal-combat-balance.md.
  const COMPANION_STATS = Object.freeze({
    'dabinggi-hound': {maxHealth:50,maxStamina:50,attackDamage:5,attackPower:6},
    uumkaoii: {maxHealth:40,maxStamina:45,attackDamage:4,attackPower:6},
    nelk: {maxHealth:45,maxStamina:45,attackDamage:4,attackPower:6},
    nazgraku: {maxHealth:55,maxStamina:50,attackDamage:5,attackPower:6},
    honeyfuzzle: {maxHealth:40,maxStamina:45,attackDamage:4,attackPower:5},
    'gar-wolf': {maxHealth:45,maxStamina:45,attackDamage:6,attackPower:6},
    grehlr: {maxHealth:55,maxStamina:50,attackDamage:6,attackPower:6,stinkWindedAmount:12},
    drenkirra: {maxHealth:45,maxStamina:45,attackDamage:6,attackPower:6},
    'gar-wolf-alpha': {maxHealth:60,maxStamina:50,attackDamage:6,attackPower:7},
    'uumkaoii-wild': {maxHealth:40,maxStamina:40,attackDamage:4,attackPower:5},
    'gar-wolf-den-mother': {maxHealth:60,maxStamina:60,attackDamage:6,attackPower:7},
    'uumkaoii-wild-den-mother': {maxHealth:60,maxStamina:60,attackDamage:6,attackPower:7},
    'grehlr-den-mother': {maxHealth:60,maxStamina:60,attackDamage:6,attackPower:7,stinkWindedAmount:12},
    'drenkirra-den-mother': {maxHealth:60,maxStamina:60,attackDamage:6,attackPower:7},
    moot: {maxHealth:55,maxStamina:50,attackDamage:6,attackPower:6,guardChargeDamage:6},
    'moot-herd-mother': {maxHealth:60,maxStamina:60,attackDamage:6,attackPower:7,guardChargeDamage:6},
    'voorg-ass': {maxHealth:55,maxStamina:50,attackDamage:1,attackPower:6},
    'voorg-ass-herd-mother': {maxHealth:60,maxStamina:60,attackDamage:1,attackPower:7},
    pingdort: {maxHealth:40,maxStamina:45,attackDamage:4,attackPower:5,boulderDamage:9},
    tzatzul: {maxHealth:55,maxStamina:50,attackDamage:6,attackPower:6},
    'tzatzul-hatchling': {maxHealth:40,maxStamina:40,attackDamage:4,attackPower:5},
    skeeri: {maxHealth:40,maxStamina:45,attackDamage:4,attackPower:5},
  }); // Explicit species profiles are selected once at spawn, independent of owner stats.
  const DEFAULT_COMPANION_STATS = Object.freeze({maxHealth:50,maxStamina:50,attackDamage:5,attackPower:6}); // New species should receive a deliberately authored profile.
  function authoredDefinition(kind, def, opts) {
    if (!def || !opts?.isCompanion || opts.banditCompanion || opts.stableRole === 'shoulderPet') return def;
    return {...def,...DEFAULT_COMPANION_STATS,...(COMPANION_STATS[kind] || {})};
  }

  const providers = new Map(); // id -> provider(companion, target) => { damage?, footing?, affliction? } multipliers.

  function registerProvider(id, provider) {
    const key = String(id || '').trim();
    if (!key) return () => {};
    if (typeof provider === 'function') providers.set(key, provider);
    else providers.delete(key);
    return () => providers.delete(key);
  }

  registerProvider('companionTactics', companion => window.StableAnimalTrainingRefinements?.hitModifiers?.(companion));

  function isPlayerCompanion(companion) {
    if (!companion?.isCompanion || companion.banditCompanion === true) return false;
    const player = window.Combat?.deps?.player;
    return !player || (companion.master || player) === player;
  }

  function channel(value) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : 1;
  }

  // Aggregated multipliers for one companion→target hit. `sources` lists
  // every provider that contributed something other than 1× (debug UI).
  function getModifiers(companion, target) {
    const out = { damage: 1, footing: 1, affliction: 1, knockback: 1, sources: [] };
    if (!isPlayerCompanion(companion)) return out;
    for (const [id, provider] of providers) {
      let result = null;
      try { result = provider(companion, target); } catch (_) { result = null; }
      if (!result) continue;
      const damage = channel(result.damage), footing = channel(result.footing), affliction = channel(result.affliction);
      const knockback = channel(result.knockback); // Tactical Drive focus scales the existing impulse independently of damage.
      if (damage === 1 && footing === 1 && affliction === 1 && knockback === 1) continue;
      out.damage *= damage;
      out.footing *= footing;
      out.affliction *= affliction;
      out.knockback *= knockback;
      out.sources.push({ id, damage, footing, affliction, knockback });
    }
    return out;
  }

  // Returns the scaled (amount, opts) pair for damageCreature. The caller's
  // opts object is never mutated.
  function scaleHit(companion, target, amount, opts = {}) {
    const mods = getModifiers(companion, target);
    if (!mods.sources.length) return { amount, opts, modifiers: mods };
    const next = { ...(opts || {}) };
    if (next.afflictionBonuses) {
      const scaled = {};
      for (const [id, value] of Object.entries(next.afflictionBonuses)) {
        const n = Number(value);
        if (Number.isFinite(n)) scaled[id] = n * mods.affliction; // ResourceSystem now multiplies these coefficients by independent Attack Power, not Health damage.
      }
      next.afflictionBonuses = scaled;
    }
    if (next.fixedAfflictionBuildup) {
      const scaled = {}; // Preserve independent flat status amounts as well as Attack Power coefficients.
      for (const [id, value] of Object.entries(next.fixedAfflictionBuildup)) if (Number.isFinite(Number(value))) scaled[id] = Number(value) * mods.affliction;
      next.fixedAfflictionBuildup = scaled;
    }
    const baseFooting = Number.isFinite(Number(next.footingDamageMultiplier)) ? Math.max(0, Number(next.footingDamageMultiplier)) : 1;
    next.footingDamageMultiplier = baseFooting * mods.footing / (mods.damage || 1); // hitResourceDamage derives Footing from amount, so divide out the Health multiplier to keep channels independent.
    next.companionOffense = mods;
    return { amount: (Number(amount) || 0) * mods.damage, opts: next, modifiers: mods };
  }

  // Drop-in replacement for deps.damageCreature(target, amount, ...) at a
  // companion's hit site.
  function damageCreature(damageFn, companion, target, amount, fromX, fromY, knockbackPxS, opts) {
    if (typeof damageFn !== 'function') return undefined;
    const scaled = scaleHit(companion, target, amount, opts);
    const hitOpts = { ...(scaled.opts || {}), fromCompanion: companion, attacker: companion }; // Every companion strike identifies its animal source for scent consumption and defensive attribution. // Lets kill-credit systems (Second Wind) know a companion landed the hit.
    return damageFn(target, scaled.amount, fromX, fromY, (Number(knockbackPxS) || 0) * scaled.modifiers.knockback, hitOpts);
  }

  window.CompanionOffense = Object.freeze({
    authoredDefinition,
    registerProvider,
    getModifiers,
    scaleHit,
    damageCreature,
    isPlayerCompanion,
    providerIds: () => [...providers.keys()],
  });
})();
