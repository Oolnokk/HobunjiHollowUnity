(() => {
  'use strict';

  if (Number(window.InventoryCharacterEffects?.version) >= 2) return;

  const VERSION = 2;
  const STYLE_ID = 'inventoryCharacterEffectsStyles'; // Used to keep the split gear-effects panel styling idempotent.
  const BASE_DODGE_PROFILE = Object.freeze({ durationS: 0.22, iframeMs: 380 }); // Used to turn outfit dodge efficacy into the ordinary player's stable dodge timing readout.
  const REFRESH_INTERVAL_MS = 1000; // Used only while the inventory exists; keeps expiring buffs reflected without frame-level work.

  let inventoryUiPatched = false; // Used to avoid wrapping InventoryUI.init/decorate more than once.
  let inventoryHookTimer = null; // Used only until the asynchronously loaded InventoryUI becomes available.
  let refreshTimer = null; // Used for the low-frequency live derived-value refresh.
  let refreshQueued = false; // Used to coalesce click/resource/buff refresh bursts into one animation-frame update.
  let lastSnapshot = null; // Used by the mobile-friendly diagnostics export.
  let lastError = null; // Used by diagnostics when a third-party/runtime helper throws during a read.

  const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, finite(value)));

  function safeNumber(read, fallback = 1) {
    try {
      const value = typeof read === 'function' ? read() : read;
      return Number.isFinite(Number(value)) ? Number(value) : fallback;
    } catch (error) {
      lastError = String(error?.message || error);
      return fallback;
    }
  }

  function currentPlayer(combat = window.Combat) {
    return combat?.deps?.player || null;
  }

  function defaultOutfitStats() {
    return {
      weightUnits: 0,
      damageTakenMul: 1,
      footingTakenMul: 1,
      knockbackTakenMul: 1,
      dodgeEfficacy: 1,
      combatMoveMul: 1,
    };
  }


  const TRINKET_STAT_LABELS = Object.freeze({
    maxHealth: 'Max Health', maxStamina: 'Max Stamina', maxFooting: 'Max Footing',
    healthRegen: 'Health recovery', healthRegenInCombat: 'Health regen (combat)',
    staminaRegen: 'Stamina recovery', ordinaryStaminaRegen: 'Normal Stamina regen',
    footingRegen: 'Footing recovery', afflictionRecovery: 'Affliction recovery',
    exhaustionRecovery: 'Exhaustion recovery', footingRecoveryDelay: 'Footing regen delay',
    dodgeEfficacy: 'Dodge travel & i-frames', dodgeTravel: 'Dodge travel',
    dodgeIframe: 'Dodge i-frames', dodgeStaminaCost: 'Dodge Stamina cost',
    knockbackDistance: 'Knockback received',
    lungeMomentumKnockback: 'Unused lunge converted to knockback', lungeMomentumCollision: 'Self lunge collision effects',
    outgoingHealthDamage: 'Weapon Health damage', outgoingFootingDamage: 'Weapon Footing damage',
    incomingHealthDamage: 'Health damage taken', incomingFootingDamage: 'Footing damage taken',
    heavyFootingDamage: 'Heavy Footing damage', heavyAttackStaminaCost: 'Heavy Stamina cost',
    attackSpeed: 'Weapon attack speed', attackStaminaCost: 'Attack Stamina cost',
    outgoingAffliction: 'Weapon affliction buildup', incomingAffliction: 'Affliction buildup taken',
    lowHealthDamage: 'Damage below 35% HP', lowHealthHealing: 'Healing below 35% HP',
    proneTargetDamage: 'Health damage vs prone', killStaminaRestore: 'Stamina restored on kill',
    rangedDamage: 'Ranged Health damage', rangedProjectileSpeed: 'Ranged projectile speed',
    flaskPower: 'Flask impact power', flaskRadius: 'Flask splash radius',
    shatterPower: 'Shattercask power', shatterRadius: 'Shattercask radius',
  }); // Displays every authored trinket stat channel with a short, gameplay-accurate label in the left rail.
  const TRINKET_LOWER_IS_BETTER = new Set([
    'footingRecoveryDelay', 'knockbackDistance', 'dodgeStaminaCost',
    'heavyAttackStaminaCost', 'attackStaminaCost', 'incomingHealthDamage',
    'incomingFootingDamage', 'incomingAffliction', 'lungeMomentumCollision',
  ]); // Distinguishes reduced incoming damage/cost/delay from drawbacks when coloring combined trinket-only effects.

  function trinketPercent(multiplier) {
    const percent = Math.round((multiplier - 1) * 1000) / 10; // Rounded to a tenth so fractional additive bonuses remain visible.
    return (percent > 0 ? '+' : '') + formatNumber(percent) + '%';
  }

  function composeTrinketEffects(trinkets = window.TrinketSystem, perks = window.PerkSystem) {
    let equipped = []; // Snapshot of equipped item instances; duplicates intentionally contribute separately.
    try {
      const entries = trinkets?.equippedEntries?.(); // Uses the exact equipped gear collection rather than the owned trinkets list.
      if (Array.isArray(entries)) equipped = entries;
    } catch (error) {
      lastError = String(error?.message || error);
    }
    const stats = new Map(); // Accumulates same-channel stat deltas additively, matching TrinketSystem.statMultiplier.
    const perkRanks = new Map(); // Accumulates Combat perk bonus ranks additively, matching TrinketSystem.perkBonusRanks.
    const companion = { damage: 1, footing: 1, affliction: 1 }; // Accumulates companion channels independently as CompanionOffense does.
    const contributors = new Map(); // Adds source trinket names to row tooltips for diagnosing unexpectedly stacked effects.
    let used = 0; // Displays the Attunement spent by these equipped instances beside the section heading.
    for (const entry of equipped) {
      const def = entry?.def || trinkets?.DEFINITIONS?.[entry?.id]; // Saved entries can resolve their definitions through either public API shape.
      if (!def) continue;
      used += Math.max(0, Number(def.attunementCost) || 0);
      for (const [key, raw] of Object.entries(def.effects?.stats || {})) {
        const value = Number(raw); // Ignores invalid or non-positive channels just like the gameplay provider.
        if (!Number.isFinite(value) || value <= 0) continue;
        stats.set(key, (stats.get(key) ?? 1) + (value - 1));
        if (!contributors.has(key)) contributors.set(key, []);
        contributors.get(key).push(def.displayName || entry.id || key);
      }
      for (const [key, raw] of Object.entries(def.effects?.perkRanks || {})) {
        const value = Number(raw); // Trinket perk grants are additional ranks, not new purchased perk allocations.
        if (Number.isFinite(value) && value > 0) perkRanks.set(key, (perkRanks.get(key) || 0) + value);
      }
      for (const channel of Object.keys(companion)) {
        const value = Number(def.effects?.companion?.[channel]); // Non-companion trinkets leave that channel unchanged.
        if (Number.isFinite(value) && value > 0) companion[channel] += value - 1;
      }
    }
    const minMultiplier = trinkets?.MIN_STACKED_MULTIPLIER ?? 0.1; // Match the gameplay safety floor after all bonuses and drawbacks are summed.
    for (const [key, value] of stats) stats.set(key, Math.max(minMultiplier, value));
    for (const key of Object.keys(companion)) companion[key] = Math.max(minMultiplier, companion[key]);
    const capacity = Math.max(0, safeNumber(() => trinkets?.capacity?.(), safeNumber(() => trinkets?.ATTUNEMENT_CAPACITY, 8))); // Mirrors the current Attunement budget in the heading.
    const order = Object.keys(TRINKET_STAT_LABELS); // Keeps row positions stable when equipment selection order changes.
    const rows = []; // Rendered at the top of the left-side character-effects list before Outfit and Final values.
    for (const [key, multiplier] of [...stats].sort((a, b) => {
      const aIndex = order.indexOf(a[0]), bIndex = order.indexOf(b[0]); // Unknown future keys remain visible after the known stats.
      return (aIndex < 0 ? order.length : aIndex) - (bIndex < 0 ? order.length : bIndex) || a[0].localeCompare(b[0]);
    })) {
      const label = TRINKET_STAT_LABELS[key] || key.replace(/([a-z])([A-Z])/g, '$1 $2'); // New stats remain visible without needing a UI update.
      const favorable = TRINKET_LOWER_IS_BETTER.has(key) ? multiplier < 1 : multiplier > 1; // Marks drawbacks even when the numeric value grows.
      const tone = Math.abs(multiplier - 1) < 1e-8 ? 'neutral' : favorable ? 'bonus' : 'penalty'; // Offset effects still appear as a neutral 0% entry.
      const value = trinketPercent(multiplier) + (key === 'killStaminaRestore' ? ' max / kill' : ''); // Death's Momentum is a refund of max Stamina, not a generic regen multiplier.
      rows.push(rowSpec(label, value, 'Combined trinket-only effect from: ' + (contributors.get(key) || []).join(', '), false, tone));
    }
    const perkNames = perks?.TREES?.combat || []; // Reuses the actual Combat perk names instead of duplicating perk display text.
    for (const [key, count] of perkRanks) {
      const name = perkNames.find(perk => perk.id === key)?.name || key.replace(/([a-z])([A-Z])/g, '$1 $2'); // Unknown future perks retain a readable label.
      rows.push(rowSpec('Perk: ' + name, '+' + formatNumber(count) + ' ranks', 'Bonus Combat perk ranks from equipped trinkets; purchased ranks are separate.', false, 'bonus'));
    }
    for (const [channel, multiplier] of Object.entries(companion)) {
      if (multiplier === 1) continue;
      const name = { damage: 'Companion Health damage', footing: 'Companion Footing damage', affliction: 'Companion affliction buildup' }[channel]; // Independent animal-attack channels never count twice.
      rows.push(rowSpec(name, trinketPercent(multiplier), 'Combined equipped trinket bonus to your animal companion.', false, multiplier > 1 ? 'bonus' : 'penalty'));
    }
    if (!rows.length) rows.push(rowSpec(equipped.length ? 'No net trinket effects' : 'No trinkets equipped', '—', 'Equip trinkets from the middle Gear inventory.', false, 'empty'));
    return { equipped: equipped.length, used, capacity, rows, stats: Object.fromEntries(stats), perkRanks: Object.fromEntries(perkRanks), companion };
  }

  function composeSnapshot(apis = {}) {
    const clothing = apis.clothing ?? window.ClothingWeavingSystem; // Shared authority for total outfit weight and every weight-derived multiplier.
    const skill = apis.skill ?? window.SkillSystem; // Shared authority for active food/stat combat modifiers.
    const perks = apis.perks ?? window.PerkSystem; // Shared authority for purchased perk ranks and general combat damage.
    const alchemy = apis.alchemy ?? window.AlchemySystem; // Shared authority for active potion/buff multipliers.
    const trinkets = apis.trinkets ?? window.TrinketSystem; // Current equipped trinkets affect the displayed dodge and knockback modifiers.
    const cooking = apis.cooking ?? window.CookingSystem; // Shared authority for active food movement and Stamina-regeneration multipliers.
    const combat = apis.combat ?? window.Combat; // Shared authority for the composed current combat movement multiplier.
    const resources = apis.resources ?? window.ResourceSystem; // Shared authority for effective resource maxima and current attack-speed/exhaustion timing.
    const player = apis.player ?? currentPlayer(combat); // Used for literal effective maxima and the current attack-speed result.

    let outfit = defaultOutfitStats(); // Used as a neutral fallback during early boot or tests without the weaving system.
    try {
      outfit = { ...outfit, ...(clothing?.armorStats?.() || {}) };
    } catch (error) {
      lastError = String(error?.message || error);
    }

    const footingResistanceRank = Math.max(0, safeNumber(() => perks?.purchasedRank?.('combat', 'increaseFootingResistance') ?? perks?.rank?.('combat', 'increaseFootingResistance'), 0)); // Used to compose the perk beneath outfit Footing resistance exactly as ResourceSystem does.
    const footingPerkTakenMul = 1 - Math.min(0.6, footingResistanceRank * 0.08); // Mirrors ResourceSystem.spendFooting's combat perk calculation.

    const skillAttackMul = safeNumber(() => skill?.attackMultiplier?.(), 1); // Used in final outgoing damage exactly as the gameplay skill/food helper contributes it.
    const hasGroupedGear = typeof trinkets?.combinedStatMultiplier === 'function' && !!player; // Real gear API supplies additive direct and rank-derived effects.
    const gearMultiplier = keys => hasGroupedGear ? safeNumber(() => trinkets.combinedStatMultiplier(player, keys), 1) : 1;
    const grouped = keys => safeNumber(() => resources?.combinedStatModifier?.(player, keys), gearMultiplier(keys)); // Same additive equipment groups as actual combat transactions.
    const stat = key => safeNumber(() => resources?.statModifier?.(player, key), gearMultiplier([key]));
    const timed = key => safeNumber(() => resources?.timedDebuffModifier?.(player, key), 1);
    const exhaustionIncoming = safeNumber(() => resources?.exhaustionIncomingMultiplier?.(player), 1); // Incoming damage/afflictions while exhausted.
    const prayer = window.TemplePrayerRestBlessings?.activePrayer?.(); // Current prayer affects Health recovery and damage resistance.
    const lowHealth = player?.health > 0 && player.health < safeNumber(() => resources?.getEffectiveMax?.(player, 'health'), player.maxHealth) * .35;
    const healthKeys = ['outgoingHealthDamage', 'perk:empowerRawDamage', ...(lowHealth ? ['lowHealthDamage'] : [])]; // General non-prone melee damage, with current Health threshold.
    const staminaCost = keys => safeNumber(() => resources?.playerStaminaCostMultiplier?.(player, keys), gearMultiplier(['perk:reduceStaminaUse', ...keys])) * timed('staminaCost') * safeNumber(() => alchemy?.getStaminaSpendMultiplier?.(), 1);
    const healKeys = ['healthRegen', ...(lowHealth ? ['lowHealthHealing'] : [])]; // Current low-Health drawback applies to both recovery states.
    const healthRecovery = safeNumber(() => alchemy?.getHealthRegenMultiplier?.(), 1) * timed('healthRegen') * timed('healingReceived') * (prayer?.healingMultiplier ?? 1);
    const affliction = family => safeNumber(() => resources?.attackAfflictionMultiplier?.(family, { attacker: player, unscaledWeaponAfflictions: true }), gearMultiplier(['outgoingAffliction']));
    const perkDamageMul = safeNumber(() => perks?.combatDamageMultiplier?.(hasGroupedGear ? {trinketAttackPerksApplied:true} : {}), 1); // Empty context intentionally requests only universally applicable combat damage perks.
    const alchemyDamageMul = safeNumber(() => alchemy?.getOutgoingDamageMultiplier?.(), 1); // Used for current Strength/Fury-style outgoing damage buffs.
    const skillDamageTakenMul = safeNumber(() => skill?.damageTakenMultiplier?.(), 1); // Used for current Fortitude food mitigation.
    const cookingMoveMul = safeNumber(() => cooking?.getSpeedMultiplier?.(), 1); // Used for current Speed food.
    const alchemyMoveMul = safeNumber(() => alchemy?.getMovementSpeedMultiplier?.() ?? alchemy?.getSpeedMul?.(), 1); // Used for current movement potions without depending on one alias.
    const combatMoveMul = safeNumber(() => combat?.getMovementSpeedMul?.(), 1); // Includes current combat-only outfit burden and any other Combat-owned movement policy.
    const footingMoveMul = player?.maxFooting > 0 ? .55 + .45 * clamp(player.footing / player.maxFooting, 0, 1) : 1; // Mirrors native getFootingSpeedMul in game.js; regression test guards the minimum.
    const attackSpeedMul = (player
      ? safeNumber(() => resources?.getExhaustionSpeed?.(player), safeNumber(() => alchemy?.getAttackSpeedMultiplier?.(), 1))
      : safeNumber(() => alchemy?.getAttackSpeedMultiplier?.(), 1)) * stat('attackSpeed'); // ResourceSystem already folds Alchemy into exhaustion timing for the player.
    const staminaRegenMul = safeNumber(() => cooking?.getStaminaRegenMultiplier?.(), 1)
      * safeNumber(() => alchemy?.getStaminaRegenMultiplier?.(), 1)
      * timed('staminaRegen') * grouped(['staminaRegen', 'ordinaryStaminaRegen'])
      * safeNumber(() => window.FestivalSystem?.blessingMultiplier?.('vigor'), 1)
      * (window.TemplePrayerRestBlessings?.isWellRested?.() ? 1.3 : 1); // Mirrors PlayerVitals + ResourceSystem's two-stage Stamina recovery composition.

    const effectiveMax = (key, fallbackKey) => player
      ? safeNumber(() => resources?.getEffectiveMax?.(player, key), finite(player?.[fallbackKey], 0))
      : 0; // Stable literal readout; ResourceSystem includes max-resource buffs, perks, and capacity-reducing afflictions.

    return {
      trinkets: composeTrinketEffects(trinkets, perks), // Live combined trinket-only summary used above Outfit and Final Values.
      outfit: {
        weightUnits: Math.max(0, finite(outfit.weightUnits, 0)),
        damageTakenMul: clamp(outfit.damageTakenMul ?? 1, 0, 99),
        footingTakenMul: clamp(outfit.footingTakenMul ?? 1, 0, 99),
        knockbackTakenMul: clamp(outfit.knockbackTakenMul ?? 1, 0, 99),
        dodgeEfficacy: clamp(outfit.dodgeEfficacy ?? 1, 0, 99),
        combatMoveMul: clamp(outfit.combatMoveMul ?? 1, 0, 99),
      },
      final: {
        damageDealtMul: skillAttackMul * perkDamageMul * alchemyDamageMul * timed('outgoingDamage') * grouped(healthKeys),
        damageTakenMul: skillDamageTakenMul * finite(outfit.damageTakenMul, 1) * stat('incomingHealthDamage') * timed('incomingDamage') * exhaustionIncoming * (prayer?.damageTakenMultiplier ?? 1),
        footingDamageMul: skillAttackMul * perkDamageMul * alchemyDamageMul * timed('outgoingDamage')
          * grouped(['outgoingFootingDamage', 'perk:empowerRawDamage', 'perk:increaseFootingDamage'])
          * safeNumber(() => perks?.footingDamageMultiplier?.({trinketAttackPerksApplied: hasGroupedGear}), 1) * safeNumber(() => alchemy?.getFootingDamageMultiplier?.(), 1),
        footingTakenMul: safeNumber(() => resources?.footingLossMultiplier?.(player), finite(outfit.footingTakenMul, 1) * footingPerkTakenMul * gearMultiplier(['incomingFootingDamage', 'perk:increaseFootingResistance'])) * exhaustionIncoming,
        knockbackTakenMul: safeNumber(() => resources?.getKnockbackTakenMultiplier?.(player), finite(outfit.knockbackTakenMul, 1) * gearMultiplier(['knockbackDistance'])), // Same incoming displacement stat as accepted hits.
        moveSpeedMul: cookingMoveMul * alchemyMoveMul * combatMoveMul
          * footingMoveMul
          * safeNumber(() => window.RangedWeapons?.movementSpeedMultiplier?.(player), 1)
          * safeNumber(() => window.FestivalSystem?.blessingMultiplier?.('speed'), 1)
          * safeNumber(() => window.PerceptionMode?.speedMultiplier?.(), 1)
          * safeNumber(() => window.PlayerCrouch?.speedMultiplier?.(), 1), // Well Rested already wraps Combat; terrain and analog input are not character stats.
        attackSpeedMul,
        staminaCostMul: staminaCost([]),
        attackStaminaCostMul: staminaCost(['attackStaminaCost']),
        heavyStaminaCostMul: staminaCost(['attackStaminaCost', 'heavyAttackStaminaCost']),
        dodgeStaminaCostMul: staminaCost(['dodgeStaminaCost']),
        staminaRegenMul,
        exhaustionRegenMul: timed('staminaRegen') * grouped(['staminaRegen', 'exhaustionRecovery']),
        healthRegenMul: healthRecovery * grouped(healKeys),
        combatHealthRegenMul: healthRecovery * grouped([...healKeys, 'healthRegenInCombat']),
        outgoingDamageAfflictionMul: affliction('damage'),
        outgoingControlAfflictionMul: affliction('control'),
        outgoingOffensiveAfflictionMul: affliction('offensiveDebuff'),
        outgoingDefensiveAfflictionMul: affliction('defensiveDebuff'),
        damageAfflictionMul: safeNumber(() => alchemy?.getIncomingDamageAfflictionMultiplier?.(), 1) * stat('incomingAffliction') * exhaustionIncoming,
        positiveFavorMul: safeNumber(() => alchemy?.getPositiveFavorMultiplier?.(), 1),
        perceptionMul: safeNumber(() => alchemy?.getPerceptionMultiplier?.(), 1),
        maxHealth: effectiveMax('health', 'maxHealth'),
        maxStamina: effectiveMax('stamina', 'maxStamina'),
        maxFooting: effectiveMax('footing', 'maxFooting'),
        dodgeIframeMs: Math.round(BASE_DODGE_PROFILE.iframeMs * finite(outfit.dodgeEfficacy, 1) * safeNumber(() => trinkets?.combinedStatMultiplier?.(player, ['dodgeEfficacy', 'dodgeIframe']) ?? trinkets?.combatMultiplier?.('dodgeEfficacy'), 1)),
        dodgeDurationMs: Math.round(BASE_DODGE_PROFILE.durationS * 1000 * finite(outfit.dodgeEfficacy, 1) * safeNumber(() => trinkets?.combinedStatMultiplier?.(player, ['dodgeEfficacy', 'dodgeTravel']) ?? trinkets?.combatMultiplier?.('dodgeEfficacy'), 1)),
      },
    };
  }

  function installStyles() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style'); // Presentation is isolated here so inventory-ui.js remains responsible for the surrounding gear layout.
    style.id = STYLE_ID;
    style.textContent = `
      /* The loadout owns the top of the available Gear region. Only the variable-size owned collection may scroll. */
      #mpInventory.inv-mode-gear .inv-equip-section {
        display:flex;
        flex-direction:column;
        height:auto;
        bottom:0;
        max-height:calc(21 * var(--inv-row));
        overflow:hidden;
        box-sizing:border-box;
      }
      #mpInventory.inv-mode-gear .gear-loadout-grid {
        flex:0 0 auto;
        height:auto;
        min-height:0;
        max-height:none;
        box-sizing:border-box;
        overflow:visible;
        margin-bottom:calc(1.1 * var(--inv-gap));
      }
      #mpInventory.inv-mode-gear .gear-owned-section {
        position:relative;
        z-index:0;
        flex:1 1 auto;
        min-height:0;
        margin-top:0;
        padding-top:0;
        overflow-y:auto;
        overflow-x:hidden;
        scrollbar-width:thin;
      }
      #mpInventory .gear-outfit-stats.gear-character-effects-host {
        display:grid;
        grid-template-rows:auto auto;
        align-content:start;
        padding:0;
        border:0;
        background:none;
        overflow:visible;
        gap:var(--inv-gap);
      }
      #mpInventory .gear-outfit-stats.gear-character-effects-host > .gear-loadout-heading { display:none; }
      #mpInventory .gear-character-effects-card {
        min-height:0;
        padding:calc(.35 * var(--inv-gap));
        border:1px solid #ffffff17;
        border-radius:var(--inv-radius);
        background:#0000001c;
        display:flex;
        flex-direction:column;
        overflow:visible;
      }
      #mpInventory .gear-character-effects-card .gear-loadout-heading {
        flex:0 0 auto;
        min-height:calc(1.05 * var(--inv-row));
      }
      /* Extra card specificity is deliberate: InventoryUI injects its generic .gear-stat-list flex rules later. */
      #mpInventory .gear-character-effects-card .gear-effects-list {
        flex:none;
        min-height:0;
        display:grid;
        grid-template-columns:repeat(2,minmax(0,1fr));
        grid-auto-flow:row;
        align-content:start;
        gap:1px 4px;
        overflow:visible;
      }
      #mpInventory .gear-character-effects-card .gear-effect-row {
        min-width:0;
        display:flex;
        align-items:baseline;
        justify-content:space-between;
        gap:3px;
        padding:1px 2px;
        border:1px solid #ffffff0d;
        border-radius:calc(.55 * var(--inv-radius));
        background:#ffffff04;
        font-size:clamp(11px,calc(.56 * var(--inv-row)),13px);
        line-height:1.04;
      }
      #mpInventory .gear-character-effects-card .gear-effect-label {
        min-width:0;
        color:#c8d8ca;
        white-space:normal;
        overflow-wrap:anywhere;
        line-height:1.02;
      }
      #mpInventory .gear-character-effects-card .gear-effect-value {
        flex:0 0 auto;
        color:#f7e9a7;
        font-weight:800;
        font-variant-numeric:tabular-nums;
        white-space:nowrap;
      }
      #mpInventory .gear-character-effects-card .gear-effect-row.literal .gear-effect-value { color:#d8eef7; }
      #mpInventory .gear-character-effects-trinkets .gear-effect-row.bonus .gear-effect-value { color:#9ee9bf; }
      #mpInventory .gear-character-effects-trinkets .gear-effect-row.penalty .gear-effect-value { color:#ffaaa0; }
      #mpInventory .gear-character-effects-trinkets .gear-effect-row.neutral .gear-effect-value { color:#d8eef7; }
      #mpInventory .gear-character-effects-trinkets .gear-effect-row.empty { grid-column:1 / -1; }
      /* Active effects are a full-width card inside the Gear summary's existing scrolling rail. */
      #mpInventory .gear-character-effects-active-buffs .gear-active-buff-list {
        display:flex !important; flex-direction:column !important; gap:3px !important;
        height:auto !important; min-height:0 !important; overflow:visible !important;
      }
      #mpInventory .gear-active-buff-entry {
        display:flex; align-items:flex-start; gap:5px; min-width:0;
        padding:5px; border:1px solid #ffffff23; border-radius:var(--inv-radius); background:#ffffff0b;
      }
      #mpInventory .gear-active-buff-entry.bane { border-color:#e89a7d55; }
      #mpInventory .gear-active-buff-entry.empty { border-style:dashed; }
      #mpInventory .gear-active-buff-icon { flex:0 0 1.55em; text-align:center; font-size:clamp(15px,calc(.85 * var(--inv-row)),22px); line-height:1.1; }
      #mpInventory .gear-active-buff-detail { flex:1 1 auto; min-width:0; font-size:clamp(11px,calc(.56 * var(--inv-row)),13px); line-height:1.25; }
      #mpInventory .gear-active-buff-head { display:flex; flex-wrap:wrap; justify-content:space-between; gap:2px 6px; }
      #mpInventory .gear-active-buff-name { color:#f5eac3; overflow-wrap:anywhere; }
      #mpInventory .gear-active-buff-entry.bane .gear-active-buff-name { color:#ffc7b7; }
      #mpInventory .gear-active-buff-time { color:#a8d9fa; font-variant-numeric:tabular-nums; font-size:.91em; }
      #mpInventory .gear-active-buff-description { padding-top:2px; color:#e3eae4; white-space:normal; overflow-wrap:anywhere; }
      #mpInventory .gear-active-buff-source { padding-top:2px; color:#b0bcb5; font-size:.86em; }
      @media (max-width:720px) {
        #mpInventory .gear-character-effects-card .gear-effect-row {
          gap:2px;
          padding:1px;
          font-size:clamp(11px,calc(.52 * var(--inv-row)),12px);
        }
        #mpInventory .gear-character-effects-card .gear-effects-list { gap:1px 2px; }
      }
    `;
    document.head.appendChild(style);
  }

  function makeCard(kind, headingText) {
    const card = document.createElement('section'); // One stacked outfit/final card; height follows its own compact two-column content.
    card.className = `gear-character-effects-card gear-character-effects-${kind}`;
    card.dataset.effectsKind = kind;
    const heading = document.createElement('div');
    heading.className = 'gear-loadout-heading';
    heading.textContent = headingText;
    const list = document.createElement('div');
    list.className = kind === 'active-buffs' ? 'gear-stat-list gear-active-buff-list' : 'gear-stat-list gear-effects-list'; // Buffs need one full-width row per effect; gear-stat-list avoids triggering a gear rebuild.
    card.append(heading, list);
    return card;
  }

  function ensurePanel() {
    if (typeof document === 'undefined') return null;
    const panel = document.querySelector('#mpInventory .gear-outfit-stats');
    if (!panel) return null;
    if (!panel.classList.contains('gear-character-effects-host')) panel.classList.add('gear-character-effects-host'); // Avoid redundant class mutations that wake the Gear layout observer.
    let buffsCard = panel.querySelector('.gear-character-effects-active-buffs'); // First card in the effects stack; uses the existing HUD provider registry.
    let trinketCard = panel.querySelector('.gear-character-effects-trinkets');
    let outfitCard = panel.querySelector('.gear-character-effects-outfit');
    let finalCard = panel.querySelector('.gear-character-effects-final');
    if (!buffsCard || !trinketCard || !outfitCard || !finalCard) {
      buffsCard = makeCard('active-buffs', 'Active buffs & debuffs'); // Always visible, even when no buffs are active.
      trinketCard = makeCard('trinkets', 'Trinket effects'); // First card in the left-rail stat list, before Outfit and Final Values.
      outfitCard = makeCard('outfit', 'Outfit effects');
      finalCard = makeCard('final', 'Final values');
      panel.replaceChildren(buffsCard, trinketCard, outfitCard, finalCard);
    }
    return { panel, buffsCard, trinketCard, outfitCard, finalCard };
  }

  function formatMultiplier(value) {
    const rounded = Math.round(finite(value, 1) * 100) / 100;
    return Number.isInteger(rounded) ? rounded.toFixed(1) : String(rounded);
  }

  function formatNumber(value) {
    const rounded = Math.round(finite(value, 0) * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function rowSpec(label, value, title = '', literal = false, tone = '') {
    return { label, value, title, literal, tone }; // Compact immutable-like row description consumed by renderRows below.
  }

  function renderRows(list, rows) {
    if (!list) return;
    while (list.children.length < rows.length) {
      const row = document.createElement('div'); // Reused on later refreshes so buff ticks do not churn inventory DOM nodes.
      row.className = 'gear-effect-row';
      const label = document.createElement('span'); label.className = 'gear-effect-label';
      const value = document.createElement('strong'); value.className = 'gear-effect-value';
      row.append(label, value);
      list.appendChild(row);
    }
    while (list.children.length > rows.length) list.lastElementChild?.remove();
    rows.forEach((spec, index) => {
      const row = list.children[index];
      if (row.classList.contains('literal') !== !!spec.literal) row.classList.toggle('literal', !!spec.literal); // Avoid a redundant class rewrite on each 1 Hz stat refresh.
      for (const tone of ['bonus', 'penalty', 'neutral', 'empty']) {
        const active = spec.tone === tone; // Changes the benefit/drawback class only when the relevant trinket result changes.
        if (row.classList.contains(tone) !== active) row.classList.toggle(tone, active);
      }
      row.title = spec.title || '';
      const label = row.querySelector('.gear-effect-label');
      const value = row.querySelector('.gear-effect-value');
      if (label && label.textContent !== spec.label) label.textContent = spec.label;
      if (value && value.textContent !== spec.value) value.textContent = spec.value;
    });
  }

  function formatBuffDuration(entry) {
    if (entry?.timeBasis === 'conditional' || entry?.sourceId === 'harlyao-terror') return entry.remainingLabel || 'While nearby';
    if (entry?.timeBasis === 'day' || (entry?.sourceId === 'festivals' && entry.key === 'ancestor-blessing'))
      return Math.ceil(Math.max(0, Number(entry.remainingS) || 0)) + 'd game'; // This provider publishes calendar days, not seconds.
    const seconds = Math.ceil(Math.max(0, Number(entry?.remainingS) || 0)); // Other HUD providers supply seconds, either in-game or wall-clock.
    const value = seconds >= 86400 ? Math.floor(seconds / 86400) + 'd' + (seconds % 86400 >= 3600 ? ' ' + Math.floor(seconds % 86400 / 3600) + 'h' : '')
      : seconds >= 3600 ? Math.floor(seconds / 3600) + 'h' + (seconds % 3600 >= 60 ? ' ' + Math.floor(seconds % 3600 / 60) + 'm' : '')
      : seconds >= 60 ? Math.floor(seconds / 60) + 'm' + (seconds % 60 ? ' ' + seconds % 60 + 's' : '')
      : seconds + 's';
    return value + (entry?.timeBasis === 'real' || entry?.sourceId === 'alchemy' || entry?.sourceId === 'rangedImpact' ? ' real' : ' game');
  }

  function activeBuffEntries() {
    try {
      const entries = window.EffectBuffBar?.getEntries?.(); // Shared HUD provider output is the single live icon, stack, and countdown authority.
      return Array.isArray(entries) ? entries : [];
    } catch (error) {
      lastError = 'active buffs: ' + String(error?.message || error);
      return [];
    }
  }

  function renderActiveBuffs(list, effects) {
    if (!list) return;
    const display = effects.length ? effects : [{
      domId: 'no-effects', icon: '○', label: 'No active buffs or debuffs', kind: 'empty',
      description: 'Sleep, food, potions, prayers and other effects appear here.',
    }]; // Keeps the section discoverable when no effects exist.
    while (list.children.length < display.length) {
      const row = document.createElement('div'); row.className = 'gear-active-buff-entry';
      const icon = document.createElement('span'); icon.className = 'gear-active-buff-icon';
      const detail = document.createElement('div'); detail.className = 'gear-active-buff-detail';
      const head = document.createElement('div'); head.className = 'gear-active-buff-head';
      const name = document.createElement('strong'); name.className = 'gear-active-buff-name';
      const remaining = document.createElement('span'); remaining.className = 'gear-active-buff-time';
      head.append(name, remaining);
      const description = document.createElement('div'); description.className = 'gear-active-buff-description';
      const source = document.createElement('div'); source.className = 'gear-active-buff-source';
      detail.append(head, description, source); row.append(icon, detail); list.appendChild(row);
    }
    while (list.children.length > display.length) list.lastElementChild?.remove();
    display.forEach((entry, index) => {
      const row = list.children[index]; // Reuse DOM nodes as the one-second menu refresh updates countdown labels.
      const icon = row.children[0], detail = row.children[1], head = detail.children[0];
      const name = head.children[0], timer = head.children[1], description = detail.children[1], source = detail.children[2];
      const kind = entry.kind === 'bane' ? 'bane' : entry.kind === 'empty' ? 'empty' : 'boon';
      const nextClass = 'gear-active-buff-entry ' + kind;
      const glyph = String(entry.icon || '✦');
      const label = String(entry.label || entry.key || 'Effect') + (Number(entry.stacks) > 1 ? ' ×' + Math.floor(entry.stacks) : '');
      const remaining = kind === 'empty' ? '' : formatBuffDuration(entry);
      const details = String(entry.description || entry.desc || (kind === 'empty' ? '' : 'Details are not yet provided for this effect.'));
      const sourceLabel = kind === 'empty' ? '' : String(entry.sourceLabel || entry.sourceId || '');
      if (row.className !== nextClass) row.className = nextClass;
      if (icon.textContent !== glyph) icon.textContent = glyph;
      if (name.textContent !== label) name.textContent = label;
      if (timer.textContent !== remaining) timer.textContent = remaining;
      if (description.textContent !== details) description.textContent = details;
      if (source.textContent !== sourceLabel) source.textContent = sourceLabel;
    });
  }

  function refresh() {
    try {
      const ui = ensurePanel();
      if (!ui) return null;
      const snapshot = composeSnapshot();
      lastSnapshot = snapshot;
      renderActiveBuffs(ui.buffsCard.querySelector('.gear-active-buff-list'), activeBuffEntries()); // Buff icons and descriptions stay in sync with the HUD.
      const outfit = snapshot.outfit;
      const final = snapshot.final;
      const trinketHeading = ui.trinketCard.querySelector('.gear-loadout-heading'); // Shows current Attunement without a second read of saved equipment.
      const headingText = 'Trinket effects · ' + snapshot.trinkets.used + '/' + snapshot.trinkets.capacity; // Only rewrite Attunement heading when the displayed value changes.
      if (trinketHeading && trinketHeading.textContent !== headingText) trinketHeading.textContent = headingText;
      renderRows(ui.trinketCard.querySelector('.gear-effects-list'), snapshot.trinkets.rows);

      renderRows(ui.outfitCard.querySelector('.gear-effects-list'), [
        rowSpec('Total weight', `${formatNumber(outfit.weightUnits)} u`, 'Total weight of equipped clothing and armor.', true),
        rowSpec('Damage taken', `×${formatMultiplier(outfit.damageTakenMul)}`, 'Outfit-only incoming Health damage multiplier.'),
        rowSpec('Footing taken', `×${formatMultiplier(outfit.footingTakenMul)}`, 'Outfit-only incoming Footing damage multiplier.'),
        rowSpec('Knockback resistance', `${Math.round((1 - outfit.knockbackTakenMul) * 100)}%`, 'Resistance to physical displacement from outfit weight.'),
        rowSpec('Dodge efficacy', `×${formatMultiplier(outfit.dodgeEfficacy)}`, 'Scales ordinary dodge travel/duration and i-frames.'),
        rowSpec('Combat move', `×${formatMultiplier(outfit.combatMoveMul)}`, 'Applied from outfit weight while actively in combat and not mounted.'),
      ]);

      renderRows(ui.finalCard.querySelector('.gear-effects-list'), [
        rowSpec('Damage dealt', `×${formatMultiplier(final.damageDealtMul)}`, 'General result from current stat/food, universal combat perks, and active buffs.'),
        rowSpec('Damage taken', `×${formatMultiplier(final.damageTakenMul)}`, 'General incoming Health damage including active outfit, buffs, trinkets and exhaustion; excludes attack-specific effects.'),
        rowSpec('Footing dealt', `×${formatMultiplier(final.footingDamageMul)}`, 'Current outgoing Footing-damage multiplier.'),
        rowSpec('Footing taken', `×${formatMultiplier(final.footingTakenMul)}`, 'Current incoming Footing damage including outfit, perks, trinkets and exhaustion.'),
        rowSpec('Knockback resistance', `${Math.round((1 - final.knockbackTakenMul) * 100)}%`, 'Combined species, outfit and equipped trinket resistance; does not reduce Health or Footing damage.'),
        rowSpec('Move speed', `×${formatMultiplier(final.moveSpeedMul)}`, 'Current character movement modifiers, including Footing and status effects; excludes terrain, input strength and developer speed.'),
        rowSpec('Attack speed', `×${formatMultiplier(final.attackSpeedMul)}`, 'Current attack timing multiplier after buffs, trinkets and exhaustion, before weapon and move timing.'),
        rowSpec('Stamina cost', `×${formatMultiplier(final.staminaCostMul)}`, 'Current general Stamina-spend multiplier.'),
        rowSpec('Attack Stamina cost', `×${formatMultiplier(final.attackStaminaCostMul)}`, 'Ordinary attack Stamina cost including applicable trinkets.'),
        rowSpec('Heavy Stamina cost', `×${formatMultiplier(final.heavyStaminaCostMul)}`, 'Heavy attack Stamina cost including applicable trinkets.'),
        rowSpec('Dodge Stamina cost', `×${formatMultiplier(final.dodgeStaminaCostMul)}`, 'Dodge Stamina cost including applicable trinkets.'),
        rowSpec('Stamina regen', `×${formatMultiplier(final.staminaRegenMul)}`, 'Current food + active-buff recovery multiplier; situational resting remains contextual.'),
        rowSpec('Exhaustion recovery', `×${formatMultiplier(final.exhaustionRegenMul)}`, 'Black Stamina recovery before quiet-rest bonus.'),
        rowSpec('Health regen', `×${formatMultiplier(final.healthRegenMul)}`, 'Health regeneration while rested, before quiet-rest bonus.'),
        rowSpec('Combat Health regen', `×${formatMultiplier(final.combatHealthRegenMul)}`, 'Health recovery before quiet rest, including combat-only trinkets.'),
        rowSpec('Damage buildup dealt', `×${formatMultiplier(final.outgoingDamageAfflictionMul)}`, 'Damage-family buildup before target-specific modifiers.'),
        rowSpec('Control buildup dealt', `×${formatMultiplier(final.outgoingControlAfflictionMul)}`, 'Control-family buildup before target-specific modifiers.'),
        rowSpec('Offensive debuff buildup', `×${formatMultiplier(final.outgoingOffensiveAfflictionMul)}`, 'Offensive affliction buildup, not fixed timed-debuff stacks.'),
        rowSpec('Defensive debuff buildup', `×${formatMultiplier(final.outgoingDefensiveAfflictionMul)}`, 'Defensive affliction buildup, not fixed timed-debuff stacks.'),
        rowSpec('Damage buildup taken', `×${formatMultiplier(final.damageAfflictionMul)}`, 'Current incoming Damage-family affliction buildup multiplier.'),
        rowSpec('Positive favor', `×${formatMultiplier(final.positiveFavorMul)}`, 'Current positive favor-gain multiplier.'),
        rowSpec('Perception', `×${formatMultiplier(final.perceptionMul)}`, 'Current perception multiplier where perception checks apply.'),
        rowSpec('Max Health', formatNumber(final.maxHealth), 'Current effective Health maximum after perks and capacity reductions.', true),
        rowSpec('Max Stamina', formatNumber(final.maxStamina), 'Current effective Stamina maximum after perks, buffs, and capacity reductions.', true),
        rowSpec('Max Footing', formatNumber(final.maxFooting), 'Current effective Footing maximum after buffs.', true),
        rowSpec('Dodge i-frames', `${formatNumber(final.dodgeIframeMs)} ms`, 'Ordinary 380 ms dodge i-frame window after outfit-weight efficacy.', true),
        rowSpec('Dodge time', `${formatNumber(final.dodgeDurationMs)} ms`, 'Ordinary 220 ms dodge movement/roll window after outfit-weight efficacy.', true),
      ]);
      return snapshot;
    } catch (error) {
      lastError = String(error?.message || error);
      return null;
    }
  }

  function scheduleRefresh() {
    if (refreshQueued || typeof requestAnimationFrame !== 'function') return;
    refreshQueued = true;
    requestAnimationFrame(() => {
      refreshQueued = false;
      refresh();
    });
  }

  // Health regeneration sends hobunji-resource-change on every frame Health moves.
  // Answering each one with a full snapshot + row rewrite cost about 1 ms per frame
  // in a player trace while the menu was closed. Only the open Gear view shows these
  // values; opening it refreshes through decorate(), clicks and the 1 s interval.
  function gearEffectsVisible() {
    const pane = document.getElementById('mpInventory');
    return !!pane && pane.classList.contains('inv-mode-gear') && pane.classList.contains('active')
      && !!document.getElementById('menuPanel')?.classList.contains('open');
  }

  function scheduleVisibleRefresh() {
    if (gearEffectsVisible()) scheduleRefresh();
  }

  function patchInventoryUi(api = window.InventoryUI) {
    if (!api || inventoryUiPatched || api.__characterEffectsPatched) {
      if (api?.__characterEffectsPatched) inventoryUiPatched = true;
      return inventoryUiPatched;
    }
    if (typeof api.init === 'function') {
      const originalInit = api.init.bind(api); // Preserves inventory initialization before installing this presentation extension.
      api.init = function characterEffectsInventoryInit(...args) {
        const result = originalInit(...args);
        scheduleRefresh();
        return result;
      };
    }
    if (typeof api.decorate === 'function') {
      const originalDecorate = api.decorate.bind(api); // Preserves all existing pack/gear decoration before refreshing derived values.
      api.decorate = function characterEffectsInventoryDecorate(...args) {
        const result = originalDecorate(...args);
        scheduleRefresh();
        return result;
      };
    }
    api.__characterEffectsPatched = true;
    inventoryUiPatched = true;
    scheduleRefresh();
    return true;
  }

  function start() {
    installStyles();
    if (!patchInventoryUi()) {
      inventoryHookTimer = window.setInterval?.(() => {
        if (!patchInventoryUi()) return;
        window.clearInterval?.(inventoryHookTimer);
        inventoryHookTimer = null;
      }, 100) || null;
    }
    refreshTimer = window.setInterval?.(() => {
      const pane = document.getElementById('mpInventory'); // Cheap gate prevents derived reads while the Gear inventory is absent/inactive.
      if (pane?.classList.contains('inv-mode-gear')) refresh();
    }, REFRESH_INTERVAL_MS) || null;
    window.addEventListener?.('hobunji-resource-change', scheduleVisibleRefresh);
    window.addEventListener?.('hobunji-attack-values-loaded', scheduleRefresh);
    document.addEventListener?.('hobunji-alchemy-change', scheduleRefresh);
    document.getElementById('mpInventory')?.addEventListener?.('click', scheduleRefresh, true);
    refresh();
  }

  function debugSnapshot() {
    return {
      version: VERSION,
      inventoryUiPatched,
      panelReady: typeof document !== 'undefined' && !!document.querySelector('#mpInventory .gear-character-effects-final'),
      activeBuffs: activeBuffEntries().map(entry => ({ name: entry.label, icon: entry.icon, description: entry.description || entry.desc || null, remainingS: entry.remainingS })), // Mobile-copyable report reflects exactly what the menu displays.
      outfitWeight: lastSnapshot?.outfit?.weightUnits ?? null,
      trinkets: lastSnapshot?.trinkets ? { ...lastSnapshot.trinkets, rows: lastSnapshot.trinkets.rows.map(row => ({ ...row })) } : null, // Mobile diagnostics include exactly the displayed combined bonuses.
      final: lastSnapshot?.final ? { ...lastSnapshot.final } : null,
      lastError,
    };
  }

  window.InventoryCharacterEffects = Object.freeze({
    version: VERSION,
    refresh,
    snapshot: () => composeSnapshot(),
    debugSnapshot,
    __test: Object.freeze({ composeSnapshot, composeTrinketEffects, formatBuffDuration, activeBuffEntries, renderActiveBuffs, BASE_DODGE_PROFILE }),
  });
  window.__inventoryCharacterEffectsDebug = debugSnapshot;

  if (typeof document !== 'undefined') start();
})();