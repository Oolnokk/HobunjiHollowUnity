// Weapon Enchantments + Immundanity.
//
// This module owns only enchantment definitions/persistence and cross-cutting
// effects. Individual combat abilities remain authoritative for whether a
// Combo/Quick/Held/Flurry/Defensive trigger actually qualified; they publish
// those facts through CombatAttackEvents.
(() => {
  'use strict';

  const PLANES = Object.freeze(['Tothal', 'Hronal', 'Kanthic', 'Ohthic', 'Fey']); // VFX/selection origins: Fey is neutral and is excluded from the two Immundanity opposition pairs.
  const BASE_LIMIT = 2; // Used by equipBase() and the loadout UI; weapons never receive a third active Base enchantment.
  const FLURRY_FLOURISH_NUMERIC_MULTIPLIER = 0.25; // Scales numerical per-hit Flourishes on Flurry.
  const FLURRY_FLOURISH_PROC_CHANCE = 0.25; // Proc chance for instantaneous/duration Flourishes on each successful Flurry hit.
  const ENCHANTMENT_POWER_PER_IMMUNDANITY = 0.10; // +10% numerical enchantment power per uncancelled planar point.
  const MASTERY_POWER_LOSS_PER_IMMUNDANITY = 0.10; // -10% mastery-derived effect power per uncancelled planar point.

  const TUNING = Object.freeze({
    FLURRY_FLOURISH_NUMERIC_MULTIPLIER,
    FLURRY_FLOURISH_PROC_CHANCE,
    ENCHANTMENT_POWER_PER_IMMUNDANITY,
    FORMULA_LEVEL_STEP:0.25, // Ordinary non-affliction numerical benefits gain 25% per extra formula.
    AFFLICTION_FORMULA_LEVEL_STEP:0.50, // Affliction buildup, reserve grants and Sicced power gain 50% per extra formula.
    MASTERY_POWER_LOSS_PER_IMMUNDANITY,

    SICCED_DURATION_S: 8, // Used as the transient target-lock lifetime for Sicced.
    SICCED_STACK_GRANT: 8, // Base stacks per qualifying Flourish; formula and Immundanity scale the grant.

    FURIOUS_STAMINA_AMOUNT: 14, // Enhanced Stamina granted by one Fury Flourish.
    FURIOUS_ATTACK_SPEED_MULTIPLIER: 3, // Charge/flurry progress multiplier only while Furious Stamina actually funds that segment.
    RESOLUTE_FOOTING_AMOUNT: 12, // Enhanced Footing granted by Resolve.
    RESOLUTE_HEALTH_AMOUNT: 12, // Enhanced Health granted by Resolve.
    ENHANCED_RESOURCE_EFFECTIVE_RATIO: 3, // Fury/Unshackled/Resolute points each pay for three ordinary points.

    BURNING_APPLICATION: 3.5, // Burning Health buildup from the Base Burning enchantment.
    FROSTBITTEN_APPLICATION: 3.5, // Frostbitten Stamina buildup from the Base Frostbitten enchantment.
    MIRRORED_HEALTH_RATIO: 0.50, // Base share of actual Health damage converted to protection.
    MIRRORED_FORMULA_LEVEL_STEP: 0.05, // Small rank increase prevents excessive shields.
    SPIRIT_HEAL_SELF_RATIO: 0.05, // Ordinary Health restored to the wielder per actual damage dealt.
    SPIRIT_HEAL_ALLY_RATIO: 0.15, // Full ordinary Health recovery for each eligible ally.
    SPIRIT_HEAL_RADIUS_TILES: 12, // Same-area ally recovery radius centered on the wielder.

    LIVING_FLAME_ENEMY_BURNING_APPLICATION: 8, // Meaningful target Burning Health buildup per successful hit.
    LIVING_FLAME_SELF_KINDLING_APPLICATION: 5, // Kindling Health applied to the wielder per successful hit.
    LIVING_FLAME_KINDLING_TICK_PER_SEC: 0.75, // Slower than Bleeding Health's default 5 points/sec.
    LIVING_FLAME_KINDLING_CONVERSION_CHANCE: 0.12, // Additional Kindling applications can ignite the whole stack.
    LIVING_FLAME_ROLL_TRANSFER_MULTIPLIER: 3,
    LIVING_FLAME_ROLL_TRANSFER_RADIUS_TILES: 1.75,

    LIVING_GUST_KNOCKBACK_MULTIPLIER: 1.25,
    LIVING_GUST_CONE_MULTIPLIER: 1.50,
    LIVING_GUST_PERIPHERAL_KNOCKBACK_MULTIPLIER: 0.50,
    LIVING_GUST_LUNGE_MULTIPLIER: 1.25,
    LIVING_GUST_SELF_FOOTING_COST: 8,
    LIVING_GUST_PRONE_OFFENSE_MULTIPLIER: 3,
  });

  // Buffs that feed one attack type are split per type, and none can be slotted on the type it feeds.
  // tap1 = Combo, tap2 = Quick, hold1/hold2 = Held; the ranged Headshot slot takes any.
  const ATTACK_TYPE_SLOTS = Object.freeze({
    Combo: Object.freeze(['tap2', 'hold1', 'hold2']),
    Quick: Object.freeze(['tap1', 'hold1', 'hold2']),
    Held: Object.freeze(['tap1', 'tap2']),
  });
  const HYPED_FLOURISHES = Object.freeze([
    ['feyHypedPulse', 'Hyped Stamina', 'combos', ATTACK_TYPE_SLOTS.Combo],
    ['feyEchoedPulse', 'Echoed Stamina', 'quick and held attacks', ATTACK_TYPE_SLOTS.Quick.filter(slot => ATTACK_TYPE_SLOTS.Held.includes(slot))],
  ]);
  function hypedFlourishes() {
    return Object.fromEntries(HYPED_FLOURISHES.map(([id, name, pays, allowedSlots]) => [id, Object.freeze({
      id, displayName: name, type: 'Flourish', alignment: 'Fey', allowedSlots, icon: '✦', flurryBehavior: 'proc',
      description: `A qualifying hit grants ${name}, which pays for ${pays}. Each strike it pays for lands twice at double speed; the pair deals the strike plus up to 2% of it per point spent.`,
    })]));
  }

  const DEFINITIONS = Object.freeze({
    ...hypedFlourishes(),
    tempered: Object.freeze({
      id: 'tempered', displayName: 'Tempered', type: 'Flourish', alignment: 'Hronal',
      icon: '◆', flurryBehavior: 'numeric', scalable: Object.freeze({ amount: true }),
      grantAffliction: Object.freeze({ id: 'tempered', amount: 10 }),
      description: 'Grants Tempered stacks: each gives every attack +2% Attack Power (affliction buildup), up to +100%. Losing Footing removes them. Values scale with Immundanity; Flurry hits grant one quarter.',
    }),
    sicced: Object.freeze({
      id: 'sicced', displayName: 'Sicced', type: 'Flourish', alignment: 'Kanthic',
      icon: '🐾', flurryBehavior: 'proc',
      scalable: Object.freeze({ companionPower: true }),
      description: 'Marks the struck enemy as the animal companion’s exclusive target and adds Sicced stacks, increasing companion offensive power by 2.5% per stack, up to +100%.',
    }),
    fury: Object.freeze({
      id: 'fury', displayName: 'Fury', type: 'Flourish', alignment: 'Hronal',
      icon: '🔥', flurryBehavior: 'proc',
      scalable: Object.freeze({ amount: true }),
      allowedSlots: Object.freeze(['tap1', 'tap2']),
      description: 'Combo finishers and qualifying Quick Attacks grant you and your companions Furious Stamina: only Held attacks spend it, at three Stamina per point, and gain +2% speed per point held (up to +200%).',
    }),
    resolve: Object.freeze({
      id: 'resolve', displayName: 'Resolve', type: 'Flourish', alignment: 'Ohthic',
      icon: '◆', flurryBehavior: 'proc',
      scalable: Object.freeze({ amount: true }),
      description: 'Grants Resolute Footing and Resolute Health; each enhanced point absorbs three ordinary points.',
    }),
    burning: Object.freeze({
      id: 'burning', displayName: 'Burning', type: 'Base', alignment: 'Hronal',
      icon: '🔥', scalable: Object.freeze({ amount: true }),
      description: 'Every successful hit applies Burning Health.',
    }),
    frostbitten: Object.freeze({
      id: 'frostbitten', displayName: 'Frostbitten', type: 'Base', alignment: 'Tothal',
      icon: '❄', scalable: Object.freeze({ amount: true }),
      description: 'Every successful hit applies Frostbitten Stamina.',
    }),
    mirrored: Object.freeze({
      id: 'mirrored', displayName: 'Mirrored', type: 'Base', alignment: 'Kanthic',
      icon: '◈', scalable: Object.freeze({ amount: true }),
      description: 'Grants 50% of actual Health damage as Mirrored Health at neutral power; formula ranks increase this grant by only 5% of its base per rank.',
    }),
    spiritHeal: Object.freeze({
      id: 'spiritHeal', displayName: 'Spirit Heal', type: 'Base', alignment: 'Ohthic',
      icon: '♡', scalable: Object.freeze({ amount: true }),
      description: 'Restores a share of actual Health damage to the wielder and independently to each nearby living ally. Values scale with Immundanity.',
    }),
    livingFlame: Object.freeze({
      id: 'livingFlame', displayName: 'Living Flame', type: 'Base', alignment: 'Hronal',
      icon: '♨', scalable: Object.freeze({ burningAmount: true, kindlingAmount: true }),
      description: 'Hits burn enemies and kindle the wielder; both amounts scale with formula rank and Immundanity. Rolling away Burning transfers amplified cured fire into nearby enemies.',
    }),
    livingGust: Object.freeze({
      id: 'livingGust', displayName: 'Living Gust', type: 'Base', alignment: 'Tothal',
      icon: '〰', scalable: Object.freeze({ selfFootingCost: true }),
      description: 'Strengthens knockback and lunges, widens a knockback-only gust cone, and rewards attacks that topple their wielder.',
    }),
    stormwake: Object.freeze({
      id: 'stormwake', displayName: 'Windblown', type: 'Base', alignment: 'Tothal',
      icon: '🌊', scalable: Object.freeze({ amount: true }),
      hitAffliction: Object.freeze({ id: 'windblownStamina', amount: 6 }),
      description: 'Each hit adds Windblown Stamina and changes the world-space wind direction. The wind adds movement up to 133.3% of available speed on the ground or 200% in midair at 100 points; moving with it rapidly drains Footing (50% more in midair). Any knockdown while Windblown spins the victim downwind until recovery. Moving directly against it stops full-speed travel at 50 points in midair or 75 on the ground; stronger wind reverses travel. Naturally fades. Values scale with Immundanity.',
    }),
    stonebind: Object.freeze({
      id: 'stonebind', displayName: 'Leadbound', type: 'Base', alignment: 'Hronal',
      icon: '⛰', scalable: Object.freeze({ amount: true }),
      hitAffliction: Object.freeze({ id: 'leadboundStamina', amount: 5 }),
      description: 'Each hit adds Leadbound Stamina. Movement speed, dodge speed and lunge distance fall by 0.75% per point, up to 75%. Ordinary Stamina expenditure removes it first; it also naturally recovers. Values scale with Immundanity.',
    }),
    soulweight: Object.freeze({
      id: 'soulweight', displayName: 'Soulweight', type: 'Base', alignment: 'Kanthic',
      icon: '◉', scalable: Object.freeze({ amount: true }),
      hitAffliction: Object.freeze({ id: 'soulweightedHealth', amount: 6 }),
      description: 'Each hit adds Soulweighted Health. Subsequent direct Health loss discharges Soulweight into equal ordinary Stamina loss, without creating Exhaustion. Values scale with Immundanity.',
    }),
    ancestralSight: Object.freeze({
      id: 'ancestralSight', displayName: 'Weightless', type: 'Base', alignment: 'Ohthic',
      icon: '◈', scalable: Object.freeze({ amount: true }),
      grantAffliction: Object.freeze({ id: 'weightlessStamina', amount: 5 }),
      description: 'Each successful hit grants the wielder Weightless Stamina. Movement, dodge speed and lunge distance gain +2% per point, up to +200%. It naturally fades and is spent last.'
    }),
    stormRenewal: Object.freeze({
      id: 'stormRenewal', displayName: 'Storm Renewal', type: 'Flourish', alignment: 'Tothal',
      icon: '↻', flurryBehavior: 'numeric', scalable: Object.freeze({ amount: true }),
      grantAffliction: Object.freeze({ id: 'currentStamina', amount: 8 }),
      description: 'Grants Current Stamina, usable exclusively for dodge costs at two ordinary Stamina per point. Values scale with Immundanity; Flurry hits grant one quarter.',
    }),
    blackBargain: Object.freeze({
      id: 'blackBargain', displayName: 'Black Bargain', type: 'Flourish', alignment: 'Kanthic',
      icon: '☾', flurryBehavior: 'numeric', scalable: Object.freeze({ amount: true }),
      grantAffliction: Object.freeze({ id: 'pactHealth', amount: 8 }),
      description: 'Grants Pact Health, which absorbs two direct Health damage per point. Every point spent adds one Soulweighted Health to the wielder. Values scale with Immundanity; Flurry hits grant one quarter.',
    }),
    ancestralMercy: Object.freeze({
      id: 'ancestralMercy', displayName: 'Unshackled', type: 'Flourish', alignment: 'Ohthic',
      icon: '✧', flurryBehavior: 'numeric', scalable: Object.freeze({ amount: true }),
      allowedSlots: Object.freeze(['tap2', 'hold1', 'hold2']),
      grantAffliction: Object.freeze({ id: 'unshackledStamina', amount: 8 }),
      description: 'Quick and Held Flourishes grant Unshackled Stamina: only Combos spend it, at three Stamina per point, and gain +2% speed per point held (up to +200%). Flurry grants one quarter.'
    }),
    feyDementedStamina: Object.freeze({
      id: 'feyDementedStamina', displayName: 'Demented Stamina', type: 'Base', alignment: 'Fey',
      icon: '🌀', description: 'Each hit fills Demented Stamina. While afflicted, every Stamina point spent cumulatively twists perceived movement direction eight degrees, eased across the action.',
    }),
    feyPanickedStamina: Object.freeze({
      id: 'feyPanickedStamina', displayName: 'Panicked Stamina', type: 'Base', alignment: 'Fey',
      icon: '⚡', description: 'Each hit fills Panicked Stamina. The next dodge burns the entire reserve IN ADDITION to its normal cost, gaining 35% travel per point (up to 12×); allies and walls can be struck.',
    }),
    feyTurnabout: Object.freeze({
      id: 'feyTurnabout', displayName: 'False Bearing', type: 'Base', alignment: 'Fey',
      icon: '↻', description: 'Hits add False Bearing stacks, twisting steering by 1.5° per stack (up to 60°). At 32 stacks a hit briefly reverses steering, at most once per 3 seconds.',
    }),
    feyPanicPulse: Object.freeze({
      id: 'feyPanicPulse', displayName: 'Panic Surge', type: 'Flourish', alignment: 'Fey',
      icon: '⚡', flurryBehavior: 'proc', description: 'A qualifying hit surges Panicked Stamina into the target. Their next dodge burns the entire reserve on top of its normal cost, flinging them farther for every point.',
    }),
  });

  const AFFLICTION_RANK_IDS = new Set([
    'burning', 'frostbitten', 'mirrored', 'livingFlame', 'stormwake', 'stonebind', 'soulweight', 'ancestralSight',
    'sicced', 'fury', 'resolve', 'stormRenewal', 'blackBargain', 'ancestralMercy',
    'tempered', 'feyHypedPulse', 'feyEchoedPulse',
    'feyDementedStamina', 'feyPanickedStamina', 'feyPanicPulse',
  ]); // Used by rankMultiplier for affliction-producing enchantments only; no extra work in resource ticks.

  const LEGACY_FEY_IDS = Object.freeze({
    feyPhantomWound: 'feyDementedStamina',
    feyFalseBleeding: 'feyPanickedStamina',
    feyNeedlePain: 'feyTurnabout',
    feyMazeStep: 'feyHypedPulse',
    feyEchoDread: 'feyPanicPulse',
    feyDreadPulse: 'feyPanicPulse',
  }); // Migrates previously obtained Fey weapons and learned enchantments without deleting their unlock progress.
  // Retired ids: Moralized's Held role is Fury's and its Combo role is Unshackled's; Tempered is one buff again.
  const RETIRED_FLOURISHES = /^(moralized(Combo|Quick|Held)?|bedrock|tempered(Combo|Quick|Held))$/;
  const flourishSuccessor = (id, slotId) => !id.startsWith('moralized') ? 'tempered' : id === 'moralizedHeld' || slotId === 'tap1' ? 'fury' : 'ancestralMercy';
  // Earlier Hyped Flourish ids. Each keeps its slot as whichever of the two resources that slot may hold.
  const RETIRED_HYPED = Object.freeze(['feyHypedCombo', 'feyHypedQuick', 'feyHypedHeld']);
  function migratedId(id, slotId) {
    const current = LEGACY_FEY_IDS[id] || id;
    if (RETIRED_FLOURISHES.test(current)) return flourishSuccessor(current, slotId);
    if (current !== 'feyHypedPulse' && !RETIRED_HYPED.includes(current)) return current;
    return slotId === 'tap1' ? 'feyEchoedPulse' : 'feyHypedPulse';
  }

  // Persisted as gearInventory.weaponEnchantments = {weaponKey:{base:[id...],flourishes:{slotId:id}}}
  // (character-scoped, saved by game.js's saveGearInventory like toolPlating).
  // fallbackByWeapon only backs isolated tests/tools that have no gear.
  let fallbackByWeapon = {};
  const fallbackUnlockHolder = {}; // Same role as fallbackByWeapon, for Garanki unlocks.
  const recentEvents = []; // Mobile-readable bounded enchantment event log shown in the Loadout panel.
  const siccedTargets = new Set(); // Runtime target refs whose Sicced duration has not yet expired.
  let currentSiccedTarget = null; // Most recently applied living Sicced target; companion AI is steered toward this one first.
  let lastUiWeaponKey = null; // Used only to avoid stale diagnostics when the equipped tool changes.
  let lastLoggedSiccedTarget = null; // Used only to log automatic Sicced fallback retargets once.
  let initialized = false; // Prevents duplicate event listener installation.

  const rnd = () => window.GameRandom?.random?.() ?? Math.random();

  function logEvent(message) {
    recentEvents.push({ at: Date.now(), message: String(message || '') });
    if (recentEvents.length > 24) recentEvents.splice(0, recentEvents.length - 24);
    window.__farmLog?.(`[enchantments] ${message}`, 'info', 'combat');
  }

  function weaponKey() {
    return window.Combat?.deps?.currentWeaponKey?.() || 'none';
  }

  const RANGED_SUFFIX = '::ranged'; // Independent persisted ranged set.
  const HEADSHOT_SLOT = 'headshot'; // One ranged Flourish.
  const rangedKey = key => key && key !== 'none' ? (isRangedKey(key) ? key : String(key) + RANGED_SUFFIX) : null;
  const isRangedKey = key => typeof key === 'string' && key.endsWith(RANGED_SUFFIX);
  const itemKeyFor = key => isRangedKey(key) ? key.slice(0, -RANGED_SUFFIX.length) : key;
  const meleeSlots = () => window.Combat?.loadout?.SLOT_IDS || ['tap1','tap2','hold1','hold2'];
  const slotsFor = key => isRangedKey(key) ? [HEADSHOT_SLOT] : meleeSlots();

  function allowsFlourishSlot(id, slotId) {
    const def = DEFINITIONS[id]; // Fixed slot families correspond to Combo, Quick and Held abilities.
    return def?.type === 'Flourish' && (slotId === HEADSHOT_SLOT || !def.allowedSlots || def.allowedSlots.includes(slotId));
  }

  function cleanWeaponState(raw, key = null) {
    const base = []; // Preserve first valid unique entries, with no intermediate maps, filters or Set.
    if (Array.isArray(raw?.base)) for (const value of raw.base) {
      const id = migratedId(value);
      if (DEFINITIONS[id]?.type === 'Base' && !base.includes(id)) base.push(id);
      if (base.length >= BASE_LIMIT) break;
    }
    const flourishes = {};
    for (const slotId of key == null ? [...meleeSlots(), HEADSHOT_SLOT] : slotsFor(key)) {
      const id = migratedId(raw?.flourishes?.[slotId], slotId);
      if (DEFINITIONS[id]?.type === 'Flourish') flourishes[slotId] = id;
    }
    const clean = { base, flourishes };
    if (raw?.formulas) {
      const ids = [...base,...Object.values(flourishes)]; // Only bound records allocate formula metadata.
      const formulas = {};
      for (const id of ids) { const n=raw.formulas[id]; if(Number.isInteger(n)&&n>=1&&n<=5) formulas[id]=n; }
      if(Object.keys(formulas).length) clean.formulas=formulas;
    }
    if(raw?.levels) {
      const levels={};
      for(const id of [...base,...Object.entries(flourishes).map(([slot,id])=>id+'@'+slot)]) {
        const [name,slot] = id.split('@');
        const oldName = slot && ['moralized', 'moralizedCombo', 'moralizedQuick', 'moralizedHeld', 'bedrock', 'temperedCombo', 'temperedQuick', 'temperedHeld', 'feyHypedPulse', ...RETIRED_HYPED].find(old => migratedId(old, slot) === name && raw.levels[old+'@'+slot] != null);
        const n=raw.levels[id] ?? (oldName ? raw.levels[oldName+'@'+slot] : undefined); if(Number.isInteger(n)&&n>=2&&n<=5) levels[id]=n;
      }
      if(Object.keys(levels).length) clean.levels=levels;
    }
    return clean;
  }

  function gear() {
    return window.Combat?.deps?.getGearInventory?.() || null;
  }

  // Normalizes whatever gearInventory currently holds (old saves: nothing).
  function store() {
    const g = gear();
    if (!g) return fallbackByWeapon;
    if (!g.weaponEnchantments || typeof g.weaponEnchantments !== 'object' || Array.isArray(g.weaponEnchantments)) g.weaponEnchantments = {};
    return g.weaponEnchantments;
  }

  const normalizedStates = new WeakMap(); // Save/import record identities; weak keys release retired characters.
  const emptyState = Object.freeze({ base: Object.freeze([]), flourishes: Object.freeze({}) }); // Allocation-free absent equipment lookup.
  const powerProfiles = new WeakMap(); // Compiled Immundanity keyed by the live normalized record.
  function rememberState(state, key) { normalizedStates.set(state, key); return state; }
  function stateFor(key = weaponKey(), create = false) {
    const enemyState = window.BanditCaptainArmaments?.unlootedEnchantmentState?.(key); // Living enemy magic is not player gear and must never unlock a recipe or enchantment by spawning.
    if (enemyState) return enemyState;
    const all = store();
    const raw = Object.hasOwn(all, key) ? all[key] : null;
    if (raw && typeof raw === 'object' && normalizedStates.get(raw) === key) return raw;
    if (raw || create) return all[key] = rememberState(cleanWeaponState(raw, key), key);
    return emptyState;
  }

  function serialize() {
    return JSON.parse(JSON.stringify(store()));
  }

  // Replaces the whole weapon→enchantment map (tests / explicit imports).
  function load(saved) {
    window.Combat?.playerAttackReach?.invalidate?.(); // Geometry is rebuilt on the next read after a stat/loadout mutation.
    const all = store();
    for (const key of Object.keys(all)) delete all[key];
    if (saved && typeof saved === 'object') {
      for (const [key, raw] of Object.entries(saved)) {
        const clean = cleanWeaponState(raw, key);
        if (clean.base.length || Object.keys(clean.flourishes).length) all[key] = rememberState(clean, key);
      }
    }
    renderLoadoutUiIfPresent();
  }

  function persist() {
    window.Combat?.playerAttackReach?.invalidate?.(); // Geometry is rebuilt on the next read after a stat/loadout mutation.
    window.Combat?.deps?.saveGearInventory?.();
  }

  // ── Garanki Gabu unlocks ────────────────────────────────────────
  // gearInventory.enchantmentUnlocks = { base:{id:true}, flourish:{'id@slot':true} }.
  // A Base enchantment unlocks by id; a Flourish unlocks per (id, loadout
  // slot) permutation, so a Sicced tap1 relic does not also teach Sicced hold2.
  function unlockStore() {
    const target = gear() || fallbackUnlockHolder;
    if (!target.enchantmentUnlocks || typeof target.enchantmentUnlocks !== 'object') target.enchantmentUnlocks = {};
    const u = target.enchantmentUnlocks;
    if (!u.base || typeof u.base !== 'object') u.base = {};
    if (!u.flourish || typeof u.flourish !== 'object') u.flourish = {};
    for (const [legacy, modern] of Object.entries(LEGACY_FEY_IDS)) {
      if (u.base[legacy]) u.base[modern] = true; // Keeps existing Garanki unlocks for old Base enchantments.
      for (const slot of window.Combat?.loadout?.SLOT_IDS || ['tap1','tap2','hold1','hold2']) {
        if (u.flourish[`${legacy}@${slot}`]) u.flourish[`${modern}@${slot}`] = true; // Keeps each previously learned Flourish slot.
      }
    }
    if(!u.formulas || typeof u.formulas!=='object' || Array.isArray(u.formulas)) u.formulas={};
    // A learned earlier Hyped Flourish teaches whichever resource its slot may hold.
    for (const key of Object.keys(u.flourish)) {
      const [old, slot] = key.split('@');
      if (old !== 'feyHypedPulse' && !RETIRED_HYPED.includes(old)) continue;
      for (const open of slot === HEADSHOT_SLOT ? ['feyHypedPulse', 'feyEchoedPulse'] : [migratedId(old, slot)]) {
        if (slot !== HEADSHOT_SLOT && !DEFINITIONS[open].allowedSlots.includes(slot)) continue;
        u.flourish[`${open}@${slot}`] = true;
        u.formulas[open] = (u.formulas[open] || 0) | (u.formulas[old] || 1);
        if (open !== old) delete u.flourish[key];
      }
    }
    // A learned retired Flourish teaches its successor in the same slot.
    for (const key of Object.keys(u.flourish)) {
      const [id, slot] = key.split('@');
      if (!RETIRED_FLOURISHES.test(id) || !u.flourish[key]) continue;
      const next = flourishSuccessor(id, slot);
      u.flourish[`${next}@${slot}`] = true;
      u.formulas[next] = (u.formulas[next] || 0) | (u.formulas[id] || 1);
      delete u.flourish[key];
    }
    // Legacy boolean unlocks represent formula I, never all five.
    for(const [id,known] of Object.entries(u.base)) if(known&&DEFINITIONS[id]&&!u.formulas[id]) u.formulas[id]=1;
    for(const [key,known] of Object.entries(u.flourish)) {
      const id=key.split('@')[0]; if(known&&DEFINITIONS[id]&&!u.formulas[id]) u.formulas[id]=1;
    }
    return u;
  }

  const flourishUnlockKey = (id, slotId) => `${id}@${slotId}`;

  function isBaseUnlocked(id) {
    return DEFINITIONS[id]?.type === 'Base' && unlockStore().base[id] === true;
  }

  function isFlourishUnlocked(id, slotId) {
    if (DEFINITIONS[id]?.type !== 'Flourish') return false;
    const learned = unlockStore().flourish;
    return learned[flourishUnlockKey(id, slotId)] === true || (slotId === HEADSHOT_SLOT && meleeSlots().some(slot => learned[flourishUnlockKey(id, slot)] === true)); // Reuse learned Flourishes.
  }

  const formulaIds=id=>{const bits=Number(unlockStore().formulas[id])&31;return [1,2,3,4,5].filter(n=>bits&(1<<(n-1)));};
  function formulaLevel(id){
    let bits=Number(unlockStore().formulas[id])&31,count=0; // Count known bits without allocating an array for every level label.
    while(bits){bits&=bits-1;count++;}
    return count;
  }
  function formulaNumber(source,difficulty,rng=rnd){
    const roll=Math.max(0,Math.min(.999999,rng())); // One independent roll per enchantment, only at loot generation.
    const percent=roll*100; // Integer percentage cutoffs keep adjacent rarity bands explicit.
    if(source==='captain'){
      const stars=Math.max(5,Math.min(8,Math.floor(Number(difficulty)||5)));
      return percent<10+15*(stars-5)?2:1;
    }
    if(source==='coffin'||source==='ruinChest'){
      const tier={cave:1,hole:2,lich:3}[difficulty]||Math.max(1,Math.min(3,Math.floor(Number(difficulty)||1)));
      return percent<tier?4:percent<13*tier?3:2; // Restore the original per-enchantment probabilities for both ruin sources.
    }
    if(source==='final')return percent<4?5:4;
    if(source==='fey')return roll<.04?5:roll<.14?4:roll<.34?3:roll<.64?2:1;
    return 1;
  }
  function rollFormulaState(raw,source,difficulty,rng=rnd){
    const formulas={}; // Carried by the portable bound key through save/load and custody.
    for(const id of new Set([...(raw.base||[]),...Object.values(raw.flourishes||{})])) formulas[id]=formulaNumber(source,difficulty,rng);
    return {...raw,formulas};
  }
  function appliedLevel(key,id,slotId){
    const n=store()[key]?.levels?.[slotId?flourishUnlockKey(id,slotId):id]; // Direct hot-path lookup.
    return Number.isInteger(n)&&n>=2&&n<=5?n:1;
  }
  function levelMultiplier(key,id,slotId){
    if(window.BanditCaptainArmaments?.unlootedEnchantmentState?.(key))return 1;
    return rankMultiplier(appliedLevel(key,id,slotId),id);
  }
  function rankMultiplier(rank,id){
    if (!Number.isInteger(rank) || rank < 2 || rank > 5) return 1;
    const step = id === 'mirrored' ? TUNING.MIRRORED_FORMULA_LEVEL_STEP : AFFLICTION_RANK_IDS.has(id) ? TUNING.AFFLICTION_FORMULA_LEVEL_STEP : TUNING.FORMULA_LEVEL_STEP; // Applied once per eligible attack or preview.
    return 1 + (rank - 1) * step;
  }
  function writeLevel(state,key,rank){
    if(Number.isInteger(rank)&&rank>=2&&rank<=5)(state.levels||={})[key]=rank;
    else if(state.levels){delete state.levels[key];if(!Object.keys(state.levels).length)delete state.levels;}
  }

  // Unlocks everything present on an enchantment state (e.g. an unbound
  // relic). Returns the list of newly learned labels for the UI toast.
  function unlockFromState(raw, options = {}) {
    const clean = cleanWeaponState(raw);
    const u = unlockStore();
    const learned = [];
    for(const id of new Set([...clean.base,...Object.values(clean.flourishes)])){
      const n=clean.formulas?.[id]||1; // Legacy bound keys are formula I.
      const bit=1<<(n-1),before=Number(u.formulas[id])&31;
      if(!(before&bit)){u.formulas[id]=before|bit;learned.push(`${DEFINITIONS[id].displayName} Formula ${n} (Level ${formulaLevel(id)})`);}
    }
    for(const id of clean.base)u.base[id]=true;
    for(const [slotId,id] of Object.entries(clean.flourishes)){
      const k=flourishUnlockKey(id,slotId);
      if(!u.flourish[k])learned.push(`${DEFINITIONS[id].displayName} (${slotId.toUpperCase()} Flourish)`);
      u.flourish[k]=true;
    }
    if (learned.length) {
      if (options.deferSave !== true) persist(); // Garanki's gear/member transaction persists its entire learned batch in one write.
      if (options.deferSave !== true) logEvent(`Garanki learned: ${learned.join(', ')}`); // Only report committed normal operations.
    }
    return learned;
  }

  function unlockedOptions() {
    const u = unlockStore();
    return {
      base: Object.keys(u.base).filter(id => u.base[id] && DEFINITIONS[id]?.type === 'Base'),
      flourish: Object.keys(u.flourish).filter(k => u.flourish[k]).map(k => {
        const [id, slotId] = k.split('@');
        return DEFINITIONS[id]?.type === 'Flourish' ? { id, slotId } : null;
      }).filter(Boolean),
    };
  }

  // Rejects rather than silently dropping: the caller learns a third Base
  // enchantment is illegal instead of having one quietly vanish.
  function equipBase(key, slotIndex, enchantmentId, options = {}) {
    window.Combat?.playerAttackReach?.invalidate?.();
    const current = stateFor(key).base;
    if (enchantmentId && Math.floor(Number(slotIndex) || 0) >= BASE_LIMIT) return false;
    if (enchantmentId && current.includes(enchantmentId) && current[Math.floor(Number(slotIndex) || 0)] !== enchantmentId) return false; // The same Base enchantment twice on one weapon is not a second enchantment.
    const index = Math.max(0, Math.min(BASE_LIMIT - 1, Math.floor(Number(slotIndex) || 0)));
    const def = DEFINITIONS[enchantmentId];
    if (enchantmentId && def?.type !== 'Base') return false;
    const state = stateFor(key, true);
    const next = state.base.slice(0, BASE_LIMIT);
    if (!enchantmentId) {
      next.splice(index, 1);
    } else {
      while (next.length < index) next.push(null);
      next[index] = enchantmentId;
    }
    const previous=state.base[index]; // Clear replaced ranks; a surviving base retains its rank across slot compaction.
    state.base = next.filter(Boolean).slice(0, BASE_LIMIT);
    if(previous&&previous!==enchantmentId)writeLevel(state,previous,1);
    if(enchantmentId&&(previous!==enchantmentId||options.level!=null))writeLevel(state,enchantmentId,options.level);
    if (options.deferSave !== true) persist(); // Deferred only for a validated combined gear/member transaction.
    if (options.deferSave !== true && def?.alignment === 'Fey' && gear()?.tools?.[itemKeyFor(key)]) window.FeyArmamentQuest?.maybeStart?.(); // An owned ordinary weapon gaining Fey magic also starts the one-time investigation.
    return true;
  }

  // Appends into the first free Base slot; false when both are taken.
  function addBase(key, enchantmentId, options = {}) {
    return equipBase(key, stateFor(key).base.length, enchantmentId, options);
  }

  function setFlourish(key, slotId, enchantmentId, options = {}) {
    window.Combat?.playerAttackReach?.invalidate?.();
    if (!slotsFor(key).includes(slotId)) return false;
    if (enchantmentId) enchantmentId = migratedId(enchantmentId, slotId); // Bound relics may still carry a pre-split id.
    const def = DEFINITIONS[enchantmentId];
    if (enchantmentId && !allowsFlourishSlot(enchantmentId, slotId) && !(options.importLegacySlot === true && def?.type === 'Flourish')) return false; // Only an already-owned bound relic may import a now-inactive legacy slot.
    const state = stateFor(key, true);
    const previous=state.flourishes[slotId]; // Flourish rank follows its exact slot.
    if(previous&&previous!==enchantmentId)writeLevel(state,flourishUnlockKey(previous,slotId),1);
    if(enchantmentId){
      state.flourishes[slotId]=enchantmentId;
      if(previous!==enchantmentId||options.level!=null)writeLevel(state,flourishUnlockKey(enchantmentId,slotId),options.level);
    }else delete state.flourishes[slotId];
    if (options.deferSave !== true) persist(); // Garanki commits the entire transaction once after mutation.
    if (options.deferSave !== true && def?.alignment === 'Fey' && gear()?.tools?.[itemKeyFor(key)]) window.FeyArmamentQuest?.maybeStart?.(); // Flourish-only Fey equipment follows the same acquisition rule.
    return true;
  }

  function activeDefinitions(key = weaponKey()) {
    return definitionsForState(stateFor(key));
  }

  function definitionsForState(state) {
    const active = []; // Base first, then eligible flourishes in their existing property order.
    for (const id of state.base) if (id && DEFINITIONS[id]) active.push(DEFINITIONS[id]);
    for (const slot of Object.keys(state.flourishes)) {
      const id = state.flourishes[slot];
      if (id && allowsFlourishSlot(id, slot)) active.push(DEFINITIONS[id]);
    }
    return active;
  }

  function getWeaponImmundanity(input = weaponKey()) {
    const key = typeof input === 'string' ? input : input?.key || input?.id || weaponKey();
    return immundanityForState(stateFor(key));
  }

  function immundanityForState(state) {
    const base = state.base, slots = state.flourishes;
    const cached = powerProfiles.get(state);
    if (cached && cached.a === base[0] && cached.b === base[1] && cached.tap1 === slots.tap1 && cached.tap2 === slots.tap2 && cached.hold1 === slots.hold1 && cached.hold2 === slots.hold2 && cached.headshot === slots.headshot) return cached.value;
    const value = immundanityForDefinitions(definitionsForState(state));
    powerProfiles.set(state, { a: base[0], b: base[1], tap1: slots.tap1, tap2: slots.tap2, hold1: slots.hold1, hold2: slots.hold2, headshot: slots.headshot, value });
    return value;
  }

  function immundanityForDefinitions(definitions) {
    const counts = { Tothal: 0, Hronal: 0, Kanthic: 0, Ohthic: 0 };
    for (const def of definitions) if (counts[def.alignment] != null) counts[def.alignment]++; // Fey does not have an opposed Immundanity count.
    return Math.abs(counts.Tothal - counts.Hronal) + Math.abs(counts.Kanthic - counts.Ohthic);
  }

  function planarCounts(key = weaponKey()) {
    const counts = { Tothal: 0, Hronal: 0, Kanthic: 0, Ohthic: 0, Fey: 0 }; // Tracks the neutral origin for effects/presentation without adding it to opposed planar totals.
    for (const def of activeDefinitions(key)) if (counts[def.alignment] != null) counts[def.alignment]++;
    return counts;
  }

  function getEnchantmentPowerMultiplier(input = weaponKey()) {
    return 1 + getWeaponImmundanity(input) * ENCHANTMENT_POWER_PER_IMMUNDANITY;
  }

  function getMasteryPowerMultiplier(input = weaponKey()) {
    return Math.max(0, 1 - getWeaponImmundanity(input) * MASTERY_POWER_LOSS_PER_IMMUNDANITY);
  }

  function hasBase(id, key = weaponKey()) {
    return stateFor(key).base.includes(id);
  }

  function flourishForSlot(slotId, key = weaponKey()) {
    return stateFor(key).flourishes?.[slotId] || null;
  }

  function fullChargeThresholdSatisfied(event) {
    // Charged Breaker owns the real threshold: its full pose is gameplay 100%.
    // Do not duplicate a second authored percentage. Other future held attacks
    // can publish fullCharge directly from their own authority.
    return event.fullCharge === true;
  }

  // Fixed-per-contact enchantments share the maneuver's effect budget; damage-derived effects already scale with actual damage.
  function comboEffectScale(event) {
    const count = Number(event?.metadata?.comboImpactCount); // Only explicitly authored multi-impact combo contexts opt in.
    const scale = Number(event?.metadata?.comboEffectScale);
    return event?.attackCategory === 'combo' && count > 1 && Number.isFinite(scale) ? Math.max(0, Math.min(1, scale)) : 1;
  }

  function flourishQualifies(event) {
    switch (event.attackCategory) {
      case 'ranged': return event.headshot === true && event.slotId === HEADSHOT_SLOT;
      case 'combo': return event.comboFinisher === true && event.metadata?.comboFlourishEligible !== false;
      case 'quickAttack': return event.quickBonusEffectProc === true;
      case 'offensiveHold':
        if (event.isFlurry) return true;
        return fullChargeThresholdSatisfied(event);
      default: return false;
    }
  }

  function scaled(def, key, baseValue, property, power = null) {
    return Number(baseValue) * (def.scalable?.[property] ? (power ?? getEnchantmentPowerMultiplier(key)) : 1);
  }

  function applyEnhanced(entity, id, amount, reason, roundingLedger = null) {
    const added = window.ResourceSystem?.addEnhancedResource?.(entity, id, amount, { reason, roundingLedger })
      ?? window.ResourceSystem?.addAffliction?.(entity, id, amount, roundingLedger ? { roundingLedger } : undefined)
      ?? 0;
    return added;
  }

  function resolveAllies(attacker) {
    // Current single-player architecture has one player + companion actors.
    // Keep this centralized so future party/allied-player plumbing can add
    // recipients without changing individual Flourish handlers.
    const out = [attacker].filter(Boolean);
    for (const actor of window.Combat?.deps?.companionObjects || []) {
      if (!livingActor(actor) || actor.stableRole === 'shoulderPet') continue;
      if ((actor.master || window.Combat?.deps?.player) === attacker) out.push(actor); // An unowned/player pet must never inherit a hostile attacker's Flourish.
    }
    return out;
  }

  // Spirit Heal uses a separate recipient scope: existing Flourishes retain their original behavior.
  function applySpiritHeal(event, power) {
    const { attacker, target, actualDamage } = event; // The resolved hit owns the healing budget.
    const deps = window.Combat?.deps; // Live actor collections and local-area authority.
    const registry = window.ActorRegistry; // Live co-op roster and authoritative area lookup.
    const resources = window.ResourceSystem; // Ordinary recovery respects effective maxima and healing penalties.
    if (!livingActor(attacker) || !Number.isFinite(actualDamage) || !(actualDamage > 0) || !(power > 0) || !resources?.applyHealthRecovery) return;
    const isPlayer = actor => !!actor && (actor === deps?.player || registry?.isPlayer?.(actor) === true); // Null ownership never qualifies as a co-op player.
    const canHeal = actor => livingActor(actor) && !actor._inCutscene && !actor.rec?.dead && !actor.rec?.deceased
      && !(actor === deps?.player && window.PlayerDowned?.isDowned?.());
    if (!canHeal(attacker) || !target || target === attacker) return;
    const areaOf = actor => (actor === deps?.player ? deps?.getCurrentArea?.() : null) ?? registry?.areaOf?.(actor) ?? actor.areaId; // Local area authority wins over a stale avatar areaId.
    const area = areaOf(attacker); // Never heal across map boundaries.
    const radius = TUNING.SPIRIT_HEAL_RADIUS_TILES * (Number(deps?.TILE) || 0); // Squared range avoids square roots on recipient checks.
    const radiusSq = radius * radius;
    const amount = actualDamage * power; // One Immundanity calculation already supplied by onHit.
    let restored = Math.max(0, resources.applyHealthRecovery(attacker, amount * TUNING.SPIRIT_HEAL_SELF_RATIO));
    let allyCount = 0; // Counts actual positive ally recoveries for the mobile event log.
    const seen = new Set([attacker, target]); // Prevent duplicate healing and never heal the struck victim.
    const playerSide = isPlayer(attacker); // Only registered co-op players share a party; hostile NPCs never heal that party.
    function healAlly(actor) {
      if (seen.has(actor) || !canHeal(actor) || actor.stableRole === 'shoulderPet' || area == null || areaOf(actor) !== area || !(radius > 0)) return;
      const dx = actor.x - attacker.x, dy = actor.y - attacker.y; // Horizontal world coordinates shared by combat.
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx * dx + dy * dy > radiusSq) return;
      seen.add(actor);
      const healed = resources.applyHealthRecovery(actor, amount * TUNING.SPIRIT_HEAL_ALLY_RATIO); // Full amount per ally, never split.
      if (healed > 0) { restored += healed; allyCount++; }
    }
    if (playerSide) {
      healAlly(deps?.player);
      for (const actor of registry?.getPlayers?.() || []) healAlly(actor);
    }
    for (const actor of deps?.companionObjects || []) {
      const owner = registry?.ownerOf?.(actor) || actor.master || (actor.banditCompanion ? null : deps?.player); // Preserve legacy ownership fallback only for non-hostile pets.
      if (playerSide && actor.banditCompanion) continue; // A malformed hostile-pet owner must not turn it into a party ally.
      if (owner === attacker || (playerSide && isPlayer(owner))) healAlly(actor);
    }
    if (playerSide) {
      for (const actor of deps?.hostileObjects || []) {
        // Neutral tribe combatants actively fighting this very opponent are temporary allies, not all neutral wildlife.
        if ((actor.isTribeHunter || actor.isPorakanekiHunter) && actor._porakanekiPlannerControlled === true && actor._chunkCombatTarget === target) healAlly(actor);
      }
    }
    if (restored > 0) logEvent(`Spirit Heal restored ${Math.round(restored * 10) / 10} Health (${allyCount} allies)`);
  }

  // Projectile impacts use this narrow adapter because they do not publish melee attack events.
  function applyRangedSpiritHeal(attacker, target, weaponKey, actualDamage) {
    if (!weaponKey || !Number.isFinite(actualDamage) || !(actualDamage > 0) || !hasBase('spiritHeal', weaponKey)) return;
    applySpiritHeal({ attacker, target, actualDamage }, getEnchantmentPowerMultiplier(weaponKey)*levelMultiplier(weaponKey,'spiritHeal'));
  }

  function applySicced(event, def, power) {
    const target = event.target;
    if (event.attacker?._banditCaptainArmament || !validSiccedTarget(target)) return false; // Hostile captain loot cannot redirect the player's companion.
    if (!(power > 0)) return false;
    const status = window.ResourceSystem?.applyTimedDebuff?.(target, 'sicced', TUNING.SICCED_DURATION_S, {
      stacks: Math.max(1, (event.flourishShare ?? 1) === 1 ? Math.round(TUNING.SICCED_STACK_GRANT * power) : Math.ceil(TUNING.SICCED_STACK_GRANT * power - 1e-9)), source: 'Sicced Flourish',
    }); // Shared status owns both offensive stacks and target-lock lifetime.
    if (!status) return false;
    siccedTargets.add(target);
    currentSiccedTarget = target; // Newest application always becomes the exclusive target, even if an older Sicced enemy still lives.
    lastLoggedSiccedTarget = target;
    logEvent(`Applied Sicced to ${targetName(target)}`);
  }

  function targetName(target) {
    return target?.name || target?.def?.label || target?.creatureKey || 'enemy';
  }

  function applyFury(event, def, power) {
    const amount = scaled(def, event.weaponKey, TUNING.FURIOUS_STAMINA_AMOUNT, 'amount', power);
    for (const ally of resolveAllies(event.attacker)) applyEnhanced(ally, 'furiousStamina', amount, 'Fury Flourish');
    logEvent(`Fury granted ${Math.round(amount * 10) / 10} Furious Stamina`);
  }

  function applyResolve(event, def, power) {
    const footing = scaled(def, event.weaponKey, TUNING.RESOLUTE_FOOTING_AMOUNT, 'amount', power);
    const health = scaled(def, event.weaponKey, TUNING.RESOLUTE_HEALTH_AMOUNT, 'amount', power);
    for (const ally of resolveAllies(event.attacker)) {
      applyEnhanced(ally, 'resoluteFooting', footing, 'Resolve Flourish');
      applyEnhanced(ally, 'resoluteHealth', health, 'Resolve Flourish');
    }
    logEvent(`Resolve granted ${Math.round(footing * 10) / 10} Resolute Footing + ${Math.round(health * 10) / 10} Resolute Health`);
  }

  function applyFeyFlourish(event, def) {
    // Fey deliberately ignores ordinary positive Immundanity boosts. At a hard zero enchantment-power gate, illusions also fail.
    return window.FeyIllusions?.apply?.(def.id, event.target, { weaponKey: event.weaponKey, attacker: event.attacker, actualDamage: event.actualDamage, effectMultiplier: levelMultiplier(event.weaponKey,def.id,event.slotId)*(event.headshot === true ? 2 : 1)*(event.flourishShare ?? 1) }) ?? false;
  }
  // Planar effects share one data-driven application path; resource transactions own their unique behavior.
  function livingActor(actor) {
    return !!actor && Number(actor.health) > 0 && !actor._downed && !actor._denHidden && !actor._deathTransitionStarted
      && !(window.RomanceFamily?.isProtectedFamilyChild?.(actor.rec?.id || actor.id) ?? window.RomanceFamily?.isBasketBaby?.(actor.rec?.id || actor.id));
  }

  function applyAttributedAffliction(target, id, amount, attacker, event = null) {
    const resource = window.ResourceSystem; // Shared actual buildup and presentation path, retaining compatibility with isolated previews.
    const roundingLedger = event?.metadata?.comboEffectLedger;
    if (resource?.addAttackAffliction) return resource.addAttackAffliction(target, id, amount, { attacker, roundingLedger });
    return resource?.addAffliction?.(target, id, amount, roundingLedger ? { roundingLedger } : undefined) || 0;
  }

  function applyRealmHitAffliction(event, def, power) {
    if (!livingActor(event.target) || !(power > 0)) return false;
    const effect = def.hitAffliction; // Authored reserve amount, scaled by weapon Immundanity.
    if (!effect) return false;
    const added = applyAttributedAffliction(event.target, effect.id, effect.amount * power, event.attacker, event);
    if (!(added > 0)) return false;
    logEvent(`${def.displayName}: +${added} ${window.ResourceSystem.AFFLICTIONS[effect.id].name} on ${targetName(event.target)}`);
    return true;
  }

  // Split stack counts round up, so a doubled strike never grants fewer stacks than one strike would.
  const stackAmount = (event, id, amount) => (event.flourishShare ?? 1) !== 1 && window.ResourceSystem?.AFFLICTIONS?.[id]?.stack ? Math.ceil(amount - 1e-9) : amount;

  function applyRealmFlourish(event, def, power) {
    if (!livingActor(event.attacker) || !(power > 0)) return false;
    const effect = def.grantAffliction; // Authored enhanced reserve; Flurry's numerical scale is already included in power.
    if (!effect) return false;
    const roundingLedger = def.type === 'Base' ? event.metadata?.comboEffectLedger : null; // Only fractional Base grants carry this receipt; Flourishes remain full strength.
    const added = effect.id === 'weightlessStamina'
      ? (window.ResourceSystem?.addAffliction?.(event.attacker, effect.id, effect.amount * power, roundingLedger ? { roundingLedger } : undefined) || 0) // Bottom-anchored reserve is ordinary Stamina, not an upfront enhanced payment pool.
      : applyEnhanced(event.attacker, effect.id, stackAmount(event, effect.id, effect.amount * power), def.displayName, roundingLedger);
    if (!(added > 0)) return false;
    logEvent(`${def.displayName}: +${added} ${window.ResourceSystem.AFFLICTIONS[effect.id].name}`);
    return true;
  }

  const FLOURISH_HANDLERS = { sicced: applySicced, fury: applyFury, resolve: applyResolve,
    stormRenewal: applyRealmFlourish, tempered: applyRealmFlourish, blackBargain: applyRealmFlourish, ancestralMercy: applyRealmFlourish,
    feyPanicPulse: applyFeyFlourish, feyHypedPulse: applyFeyFlourish, feyEchoedPulse: applyFeyFlourish };

  function applyFlourish(event, state = stateFor(event.weaponKey), basePower = null) {
    const share = event.metadata?.feyHypedReplay ? Number(event.metadata.feyHypedRatio) : Number(event.metadata?.feyHypedShare ?? 1); // A doubled strike grants its half on each contact.
    if (event.metadata?.feyHypedReplay && !(share > 0)) return false;
    const id = state.flourishes?.[event.slotId];
    const def = DEFINITIONS[id];
    if (!allowsFlourishSlot(id, event.slotId) || !flourishQualifies(event)) return false;
    if (id === 'fury' && !['combo', 'quickAttack', 'ranged'].includes(event.attackCategory)) return false;
    if (id === 'ancestralMercy' && !['quickAttack', 'offensiveHold', 'ranged'].includes(event.attackCategory)) return false;

    if (event.isFlurry) {
      if (def.flurryBehavior === 'numeric') {
        event.flourishNumericMultiplier = FLURRY_FLOURISH_NUMERIC_MULTIPLIER;
      } else {
        const roll = rnd();
        const proc = roll < FLURRY_FLOURISH_PROC_CHANCE * Math.min(1, share); // Two strikes roll, so each takes its share of the chance.
        logEvent(`Flurry Flourish rolled ${roll.toFixed(2)} / ${FLURRY_FLOURISH_PROC_CHANCE.toFixed(2)} → ${proc ? 'PROC' : 'MISS'}`);
        if (!proc) return false;
      }
    }

    const handler = FLOURISH_HANDLERS[id];
    if (!handler) return false;
    const rank = event.enchantmentSnapshot ? rankMultiplier(state.levels?.[flourishUnlockKey(id,event.slotId)],id) : levelMultiplier(event.weaponKey,id,event.slotId); // Ranged Headshot Flourish rank belongs to the committed projectile, not the weapon's later equipment state.
    const power = (basePower ?? getEnchantmentPowerMultiplier(event.weaponKey))*rank*(event.headshot === true ? 2 : 1)*share;
    event.flourishShare = share;
    if (handler(event, def, power * (event.flourishNumericMultiplier || 1)) === false) return false; // No false proc log when a new Flourish cannot apply its effect.
    if (event.attackCategory === 'ranged') logEvent('Headshot Flourish triggered');
    else if (event.attackCategory === 'combo') logEvent('Combo Flourish triggered');
    else if (event.attackCategory === 'quickAttack') logEvent('Quick Attack Flourish triggered');
    else if (event.isFlurry) logEvent('Flurry Flourish triggered');
    else logEvent('Held Flourish triggered');
    return true;
  }

  function prepareLivingGust(context) {
    if (!hasBase('livingGust', context.weaponKey)) return;
    const player = context.attacker;
    const def = DEFINITIONS.livingGust;
    const power = getEnchantmentPowerMultiplier(context.weaponKey)*levelMultiplier(context.weaponKey,'livingGust');

    context.modifiers.knockback *= 1 + (TUNING.LIVING_GUST_KNOCKBACK_MULTIPLIER - 1) * power;
    context.modifiers.lunge *= 1 + (TUNING.LIVING_GUST_LUNGE_MULTIPLIER - 1) * power;
    context.modifiers.cone *= TUNING.LIVING_GUST_CONE_MULTIPLIER; // Widened value is used only by applyPeripheralGust(), never ordinary hit validity.

    if (player) context.metadata.livingGustSelfFootingCost = scaled(def, context.weaponKey, TUNING.LIVING_GUST_SELF_FOOTING_COST, 'selfFootingCost') * comboEffectScale(context); // Snapshot cost at commitment, but spend only when the strike is actually released.
  }

  function beginLivingGustImpact(context) {
    const metadata = context?.metadata; // Per-attack receipt; shared by every target in this strike.
    const cost = metadata?.livingGustSelfFootingCost;
    if (!(cost > 0) || metadata.livingGustSelfFootingApplied) return false;
    metadata.livingGustSelfFootingApplied = true;
    const player = context.attacker; // The attack owner, never a target or the currently selected weapon.
    if (!player || player.prone || !(player.health > 0) || player._downed) return false;
    const before = Number(player.footing); // Only a genuine positive-to-zero crossing earns the bonus.
    const lost = window.ResourceSystem?.spendFooting?.(player, cost, 'Living Gust self-Footing', metadata.comboEffectLedger ? { roundingLedger: metadata.comboEffectLedger } : undefined) || 0;
    metadata.livingGustSelfFootingLost = lost;
    const causedProne = before > 0 && lost > 0 && Number(player.footing) <= 0;
    context.causedAttackerProne = causedProne;
    if (!causedProne) return false;
    context.modifiers.damage *= TUNING.LIVING_GUST_PRONE_OFFENSE_MULTIPLIER;
    // hitResourceDamage derives Footing from the already-tripled damage. Multiplying its separate Footing ratio would produce ×9, not ×3.
    context.modifiers.affliction *= TUNING.LIVING_GUST_PRONE_OFFENSE_MULTIPLIER;
    context.modifiers.knockback *= TUNING.LIVING_GUST_PRONE_OFFENSE_MULTIPLIER;
    logEvent(`Living Gust prone bonus ×${TUNING.LIVING_GUST_PRONE_OFFENSE_MULTIPLIER}`);
    return true;
  }

  function finishLivingGustImpact(context) {
    if (!context?.causedAttackerProne || !context.metadata?.livingGustSelfFootingApplied || !(context.metadata.livingGustSelfFootingLost > 0) || context.metadata.livingGustProneFinished) return false;
    context.metadata.livingGustProneFinished = true; // Set before the canonical owner cancels the staged action; no duplicate ragdoll or recursion.
    const player = context.attacker; // The same owner who paid Footing at impact.
    if (!player || player.prone || !(player.health > 0) || player._downed) return false;
    // The normal knockdown owner uses a genuine full-recovery prone pose when
    // Footing is zero. No artificial damage, timed debuff, or direct pose flag.
    const facing = Number(player.angle ?? player.facing) || 0; // Rear hit bearing selects the existing forward-falling breakThrow clip.
    const entered = window.HobunjiKnockdown?.enter?.(player, {
      fromX: player.x - Math.cos(facing), fromY: player.y - Math.sin(facing),
    }) === true;
    if (entered) {
      // The native owner has already handed any airborne height to its fall
      // integrator. Retire unfinished horizontal lunge motion, including a
      // grounded lunge whose timer otherwise freezes until prone recovery.
      // Do not erase the height of any flight still owned by the native fall.
      player.lunging = false;
      player.lungeT = 0;
      player.lungeHopCurrent = 0;
      player.lungeHitTest = null;
      player.midairLungeWindowUntilMs = 0;
      player._lungeHitConfirmEligibleUntilMs = 0;
    }
    logEvent(entered ? 'Living Gust self-knockdown: prone' : 'Living Gust self-knockdown: transition unavailable');
    return entered;
  }

  function onPrepare(context) {
    prepareLivingGust(context);
  }

  function onHit(event) {
    const key = event.weaponKey;
    const target = event.target;
    if (!target || target.health <= 0 && !(event.actualDamage > 0)) return;
    const coffin=event.attacker?.ruinWallCoffin===true; // Read actor-local magic, not player gear sharing a crafted item key.
    const state=coffin?event.attacker.rosterRecord?.enchantedWeapon?.enchantments:(event.enchantmentSnapshot || stateFor(key));
    const baseIds=state?.base||emptyState.base;
    if (!baseIds.length && (coffin || !state?.flourishes?.[event.slotId])) return; // Unenchanted impacts avoid all downstream power and grant work.
    const headshotPower = event.headshot === true ? 2 : 1; // Damage-derived heals/shields already inherit doubled damage.
    const impactPower = comboEffectScale(event) * (event.metadata?.feyHypedReplay ? Math.max(0, Number(event.metadata.feyHypedRatio) || 0) : Number(event.metadata?.feyHypedShare ?? 1)); // Split fixed buildup, reserve grants and sensory probabilities, not damage-derived recovery.
    const gustBuildup = (event.causedAttackerProne ? TUNING.LIVING_GUST_PRONE_OFFENSE_MULTIPLIER : 1)*headshotPower*impactPower; // Applies only to hostile Base-enchantment buildup, not self-grants or proc chances.
    const ranks=coffin?null:state?.levels; // Reuse normalized state rather than rereading gear or allocating a per-hit closure.
    const alignment=coffin?DEFINITIONS[baseIds[0]]?.alignment:null; // Exactly one Base: one point of Immundanity for a planar enchantment.
    const power=coffin?1+(['Hronal','Tothal','Kanthic','Ohthic'].includes(alignment)?ENCHANTMENT_POWER_PER_IMMUNDANITY:0):1+immundanityForState(state)*ENCHANTMENT_POWER_PER_IMMUNDANITY; // At most two equipped Base IDs; avoids scanning the expanded catalog on every hit.
    for (const id of baseIds) {
      const def = DEFINITIONS[id];
      if (def?.hitAffliction) applyRealmHitAffliction(event, def, power*rankMultiplier(ranks?.[id],id)*gustBuildup);
      if (def?.grantAffliction) applyRealmFlourish(event, def, power*rankMultiplier(ranks?.[id],id)*headshotPower*impactPower); // Weightless is a self-grant on every Base hit.
    }

    if (baseIds.includes('burning')) {
      applyAttributedAffliction(target, 'burningHealth', scaled(DEFINITIONS.burning, key, TUNING.BURNING_APPLICATION, 'amount', power*rankMultiplier(ranks?.burning,'burning')*gustBuildup), event.attacker, event);
    }
    if (baseIds.includes('frostbitten')) {
      applyAttributedAffliction(target, 'frostbittenStamina', scaled(DEFINITIONS.frostbitten, key, TUNING.FROSTBITTEN_APPLICATION, 'amount', power*rankMultiplier(ranks?.frostbitten,'frostbitten')*gustBuildup), event.attacker, event);
    }
    if (baseIds.includes('mirrored') && event.actualDamage > 0) {
      const amount = scaled(DEFINITIONS.mirrored, key, event.actualDamage * TUNING.MIRRORED_HEALTH_RATIO, 'amount', power*rankMultiplier(ranks?.mirrored,'mirrored'));
      applyEnhanced(event.attacker, 'mirroredHealth', amount, 'Mirrored');
    }
    if (baseIds.includes('spiritHeal')) applySpiritHeal(event, power*rankMultiplier(ranks?.spiritHeal,'spiritHeal'));
    if (baseIds.includes('livingFlame')) {
      const targetBurn = scaled(DEFINITIONS.livingFlame, key, TUNING.LIVING_FLAME_ENEMY_BURNING_APPLICATION, 'burningAmount', power*rankMultiplier(ranks?.livingFlame,'livingFlame')*gustBuildup);
      const selfKindling = scaled(DEFINITIONS.livingFlame, key, TUNING.LIVING_FLAME_SELF_KINDLING_APPLICATION, 'kindlingAmount', power*rankMultiplier(ranks?.livingFlame,'livingFlame')*gustBuildup);
      applyAttributedAffliction(target, 'burningHealth', targetBurn, event.attacker, event);
      window.ResourceSystem?.addAffliction?.(event.attacker, 'kindlingHealth', selfKindling, event.metadata?.comboEffectLedger || event.metadata?.feyHypedReplay ? {
        roundingLedger: event.metadata?.comboEffectLedger, kindlingChanceScale: impactPower, ignitionReceipt: event.metadata?.comboIgnitionReceipt,
      } : undefined);
    }

    for (const id of ['feyDementedStamina', 'feyPanickedStamina', 'feyTurnabout']) {
      if (baseIds.includes(id)) window.FeyIllusions?.apply?.(id, target, { weaponKey: key, attacker: event.attacker, effectMultiplier: rankMultiplier(ranks?.[id],id)*(id === 'feyTurnabout' ? headshotPower*impactPower : gustBuildup), roundingLedger: event.metadata?.comboEffectLedger });
    }
    if(!event.attacker?.ruinWallCoffin)applyFlourish(event,state,power);
  }

  function applyHypedEchoHit(context, target, actualDamage, ratio) {
    if (!(ratio > 0) || !target) return;
    onHit({ ...context, target, actualDamage, metadata: { ...context.metadata, feyHypedReplay: true, feyHypedRatio: ratio } });
  }

  // Reuse enchantment handlers without firing unrelated melee mastery listeners.
  function prepareRangedAttack(attacker, itemKey) {
    const key = rangedKey(itemKey);
    if (!key || !attacker) return null;
    const state = stateFor(key); // Capture source mode at release; no late switch can change which enchantment record is selected.
    const snapshot = { base: [...state.base], flourishes: { ...state.flourishes }, levels: { ...state.levels } }; // Immutable-by-ownership launch state, including an unenchanted shot.
    const context = { attacker, weaponKey: key, attackCategory: 'ranged', enchantmentSnapshot: snapshot,
      modifiers: { damage: 1, affliction: 1, knockback: 1, lunge: 1, cone: 1 }, metadata: {} };
    if (state.base.includes('livingGust')) {
      prepareLivingGust(context);
      beginLivingGustImpact(context);
      // Finish the self-knockdown after the release path completes, not while it still owns the held throw.
    }
    return context;
  }

  function applyRangedImpact(attacker, target, itemKey, actualDamage, headshot, context) {
    const key = rangedKey(itemKey);
    if (!key || !attacker || !target) return;
    const state = context?.enchantmentSnapshot || stateFor(key); // Older direct callers may not supply a committed shot.
    if (!state.base.length && !state.flourishes[HEADSHOT_SLOT]) return;
    onHit({ attacker, target, weaponKey: key, actualDamage, headshot: headshot === true, enchantmentSnapshot: state,
      attackCategory: 'ranged', slotId: HEADSHOT_SLOT, causedAttackerProne: context?.causedAttackerProne === true });
  }

  function onDefensive(event) {
    const id = flourishForSlot(event.slotId, event.weaponKey);
    const def = DEFINITIONS[id];
    if (!def || def.type !== 'Flourish' || def.alignment === 'Fey' || !allowsFlourishSlot(id, event.slotId) || id === 'fury' || id === 'ancestralMercy') return false; // Attack-tempo Flourishes require an attack rather than a block; illusory strikes require a real offensive hit; Fey cannot claim a defensive effect it never applied.
    const handler = FLOURISH_HANDLERS[id];
    if (typeof handler !== 'function') return false;
    const power = getEnchantmentPowerMultiplier(event.weaponKey)*levelMultiplier(event.weaponKey,id,event.slotId);
    if (handler(event, def, power) === false) return false;
    logEvent(event.defensiveResult === 'block' ? 'Defensive Flourish triggered on block' : 'Defensive Flourish triggered on near-hit dodge');
    return true;
  }

  function validSiccedTarget(target) {
    return !!target && Number(target.health) > 0 && !target._downed && !target._denHidden && !target._deathTransitionStarted; // Explicit marks cannot hold the pet on an unattackable actor.
  }

  function pruneSiccedTargets() {
    for (const target of siccedTargets) {
      if (!validSiccedTarget(target) || !window.ResourceSystem?.hasTimedDebuff?.(target, 'sicced')) siccedTargets.delete(target);
    }
    if (currentSiccedTarget && siccedTargets.has(currentSiccedTarget)) return currentSiccedTarget;
    currentSiccedTarget = null;
    let lowestHealth = Infinity;
    for (const target of siccedTargets) {
      if (target.health > 0 && target.health < lowestHealth) {
        lowestHealth = target.health;
        currentSiccedTarget = target;
      }
    }
    if (currentSiccedTarget && currentSiccedTarget !== lastLoggedSiccedTarget) logEvent(`Companion retargeted Sicced enemy: ${targetName(currentSiccedTarget)}`);
    if (!currentSiccedTarget && lastLoggedSiccedTarget) logEvent('No living Sicced enemy — companion AI resumes');
    lastLoggedSiccedTarget = currentSiccedTarget;
    return currentSiccedTarget;
  }

  function getCurrentSiccedTarget(areaId) {
    const current = pruneSiccedTargets(); // Global newest mark remains authoritative when no area is requested.
    if (areaId == null || current?.areaId === areaId) return current;
    let local = null; // Find a living marked enemy in this area without erasing a still-valid mark in another area.
    for (const target of siccedTargets) if (target.areaId === areaId && (!local || target.health < local.health)) local = target;
    return local;
  }

  function getCompanionTargetPowerMultiplier(companion, target) {
    if (!companion?.isCompanion || companion.banditCompanion || !validSiccedTarget(target) || !siccedTargets.has(target)) return 1;
    return window.ResourceSystem?.sampleTimedDebuffModifier?.(target, 'sicced', 'companionOffenseTaken') ?? 1;
  }

  // Companion AI reads getCurrentSiccedTarget() every frame (game.js
  // updateCompanions); this only exists for debug/tests that want the
  // resolved target without waiting a frame.
  function enforceCompanionTargeting() {
    return getCurrentSiccedTarget();
  }

  function applyPeripheralGust(context, ordinaryHitTargets = new Set()) {
    if (!hasBase('livingGust', context.weaponKey)) return 0;
    const deps = window.Combat?.deps;
    if (!deps || !(context.rangePx > 0) || !(context.halfConeRad > 0) || context.halfConeRad >= Math.PI) return 0; // A full circle has no peripheral sector to scan.
    const widened = Math.min(Math.PI, context.halfConeRad * TUNING.LIVING_GUST_CONE_MULTIPLIER);
    const strength = Math.max(0, context.knockbackPxS)
      * (1 + (TUNING.LIVING_GUST_KNOCKBACK_MULTIPLIER - 1) * getEnchantmentPowerMultiplier(context.weaponKey)*levelMultiplier(context.weaponKey,'livingGust'))
      * (context.causedAttackerProne ? TUNING.LIVING_GUST_PRONE_OFFENSE_MULTIPLIER : 1) // The same self-topple boosts peripheral knockback, never peripheral Health damage.
      * TUNING.LIVING_GUST_PERIPHERAL_KNOCKBACK_MULTIPLIER
      * (window.WeaponShapeStats?.forKey?.(context.weaponKey, deps.getWeaponDefinition?.(context.weaponKey))?.power || 1); // Peripheral knockback bypasses ordinary hit modifiers, so apply shape Power explicitly once.
    let affected = 0;
    const area = deps.getCurrentArea?.(); // Resolve the area once for the entire peripheral strike.
    const strikeNow = performance.now(); // Same protection window as ordinary melee.
    for (const target of deps.hostileObjects || []) {
      if (!target || target.health <= 0 || target._denHidden || target._downed || target._inCutscene || Number(target.invulnUntil) > strikeNow || ordinaryHitTargets.has(target) || target.areaId !== area) continue;
      const inWide = deps.inCone?.(context.attacker.x, context.attacker.y, context.metadata?.attackAngle ?? context.attacker.angle, target.x, target.y, context.rangePx, widened);
      const inNormal = deps.inCone?.(context.attacker.x, context.attacker.y, context.metadata?.attackAngle ?? context.attacker.angle, target.x, target.y, context.rangePx, context.halfConeRad);
      if (!inWide || inNormal) continue;

      if (typeof deps.applyKnockback === 'function') {
        deps.applyKnockback(target, context.attacker.x, context.attacker.y, strength, { source: 'living-gust', footingDamageMultiplier: 0, attacker: context.attacker });
      } else if (typeof deps.damageCreature === 'function') {
        // damageCreature is the existing public combat seam that owns knockback.
        // A zero-damage call intentionally asks it for movement only; no Base
        // enchantment hit event is emitted for this peripheral gust.
        deps.damageCreature(target, 0, context.attacker.x, context.attacker.y, strength, {
          tag: 'wind',
          footingDamageMultiplier: 0,
          noAfflictions: true,
          enchantmentPeripheralGust: true,
          attacker: context.attacker,
        });
      }
      affected++;
    }
    return affected;
  }

  function onBurningRollCured(event) {
    const detail = event?.detail || {};
    const wielder = detail.entity;
    const removed = Math.max(0, Number(detail.removed) || 0);
    const deps = window.Combat?.deps;
    const key = deps?.getActiveTool?.() === 'ranged' ? rangedKey(window.RangedWeapons?.equippedRangedKey?.()) : weaponKey(); // Resolve the active weapon mode for the roll effect.
    if (!deps?.player || wielder !== deps.player || !(removed > 0) || !key || !hasBase('livingFlame', key)) return;
    const radius = Math.max(0, Number(deps.TILE) || 64) * TUNING.LIVING_FLAME_ROLL_TRANSFER_RADIUS_TILES;
    const amount = removed * TUNING.LIVING_FLAME_ROLL_TRANSFER_MULTIPLIER * getEnchantmentPowerMultiplier(key)*levelMultiplier(key,'livingFlame');
    for (const target of deps.hostileObjects || []) {
      if (!target || target.health <= 0 || target.areaId !== deps.getCurrentArea?.()) continue;
      if (Math.hypot(target.x - wielder.x, target.y - wielder.y) > radius) continue;
      applyAttributedAffliction(target, 'burningHealth', amount, wielder);
    }
    logEvent(`Living Flame roll transferred ${Math.round(amount * 10) / 10} Burning`);
  }

  function flourishTriggerText(slotId) {
    if (slotId === HEADSHOT_SLOT) return 'Triggers on successful ranged headshots';
    const abilityId = window.Combat?.loadout?.getSlot?.(slotId);
    const category = window.Combat?.abilities?.get?.(abilityId)?.category;
    if (category === 'combo') return 'Combo Flourish — triggers on Combo III';
    if (category === 'quickAttack') return 'Quick Attack Flourish — triggers with its conditional bonus';
    if (abilityId === 'acceleratingFlurry') return 'Flurry Flourish — reduced/probabilistic per-hit effect';
    if (category === 'offensiveHold') return 'Held Flourish — triggers at full charge';
    if (category === 'defensiveHold') return 'Defensive Flourish — triggers on block or near-hit dodge';
    return 'Flourish — trigger follows this attack slot’s authored condition';
  }

  function definitionOptions(type) {
    return Object.values(DEFINITIONS).filter(def => def.type === type);
  }

  // Menu-only preview: no equip, save, RNG, resource transaction or frame listener.
  const formatEffect = n => String(Number(n.toFixed(4))); // Human-readable nominal values, without floating-point noise.
  function effectSummary(id, rank, immundanity, slotId) {
    const def = DEFINITIONS[id];
    if (!def) return '';
    if (def.type === 'Flourish' && !allowsFlourishSlot(id,slotId)) return 'Inactive legacy Flourish in this slot';
    const planar = 1 + immundanity * ENCHANTMENT_POWER_PER_IMMUNDANITY; // Same weapon-wide multiplier as real hits.
    const ranked = rankMultiplier(rank,id); // Shared formula policy; Fey deliberately ignores planar power.
    const p = ranked * (def.alignment === 'Fey' ? 1 : planar) * (slotId === HEADSHOT_SLOT ? 2 : 1); // Show the actual Headshot Flourish grant, not its half-strength nominal value.
    const n = value => formatEffect(value * p); // Scales authored benefit constants only.
    const label = effect => window.ResourceSystem?.AFFLICTIONS?.[effect]?.name || window.ResourceSystem?.TIMED_DEBUFFS?.[effect]?.name || effect;
    const grant = (amount, name) => '+' + n(amount) + ' ' + name;
    let summary = '';
    if (def.hitAffliction) summary = grant(def.hitAffliction.amount, label(def.hitAffliction.id)) + ' to target';
    else if (def.grantAffliction) summary = grant(def.grantAffliction.amount, label(def.grantAffliction.id)) + ' to wielder';
    else if (def.alignment === 'Fey') {
      const effect = window.FeyIllusions?.EFFECTS?.[id]; // Read the actual Fey application table, never duplicate its values.
      if (effect?.debuff) summary = '+' + Math.max(1, Math.round(effect.stacks*p)) + ' ' + label(effect.debuff) + ' stacks for ' + effect.durationS + ' s' + (id === 'feyTurnabout' ? '; 180° reversal at 32 stacks, 3 s cooldown' : '');
      else if (effect) summary = grant(effect.buildup,label(effect.grant || effect.affliction)) + (effect.grant ? ' to wielder' : ' to target');
    } else switch (id) {
      case 'burning': summary = grant(TUNING.BURNING_APPLICATION,'Burning Health') + ' to target'; break;
      case 'frostbitten': summary = grant(TUNING.FROSTBITTEN_APPLICATION,'Frostbitten Stamina') + ' to target'; break;
      case 'mirrored': summary = n(TUNING.MIRRORED_HEALTH_RATIO*100) + '% of actual damage as Mirrored Health'; break;
      case 'spiritHeal': summary = n(TUNING.SPIRIT_HEAL_SELF_RATIO*100) + '% of actual damage healed to self; ' + n(TUNING.SPIRIT_HEAL_ALLY_RATIO*100) + '% to each eligible ally within ' + TUNING.SPIRIT_HEAL_RADIUS_TILES + ' tiles'; break;
      case 'livingFlame': summary = grant(TUNING.LIVING_FLAME_ENEMY_BURNING_APPLICATION,'Burning Health') + ' to target per hit; +' + n(TUNING.LIVING_FLAME_SELF_KINDLING_APPLICATION) + ' Kindling Health to self per hit; roll transfers ×' + n(TUNING.LIVING_FLAME_ROLL_TRANSFER_MULTIPLIER) + ' cured Burning within ' + TUNING.LIVING_FLAME_ROLL_TRANSFER_RADIUS_TILES + ' tiles'; break;
      case 'livingGust': summary = '+' + n((TUNING.LIVING_GUST_KNOCKBACK_MULTIPLIER-1)*100) + '% knockback; +' + n((TUNING.LIVING_GUST_LUNGE_MULTIPLIER-1)*100) + '% lunge; ×' + TUNING.LIVING_GUST_CONE_MULTIPLIER + ' gust cone; peripheral knockback ' + formatEffect((1+(TUNING.LIVING_GUST_KNOCKBACK_MULTIPLIER-1)*p)*TUNING.LIVING_GUST_PERIPHERAL_KNOCKBACK_MULTIPLIER*100) + '% of base (before weapon shape); costs ' + formatEffect(TUNING.LIVING_GUST_SELF_FOOTING_COST*planar) + ' Footing per attack; ×' + TUNING.LIVING_GUST_PRONE_OFFENSE_MULTIPLIER + ' offense if self-toppled'; break;
      case 'sicced': summary = '+' + Math.max(1, Math.round(TUNING.SICCED_STACK_GRANT*p)) + ' Sicced stacks (2.5% companion offense each, +100% cap) for ' + TUNING.SICCED_DURATION_S + ' s'; break;
      case 'fury': summary = grant(TUNING.FURIOUS_STAMINA_AMOUNT,'Furious Stamina') + ' to wielder and eligible companions'; break;
      case 'resolve': summary = grant(TUNING.RESOLUTE_HEALTH_AMOUNT,'Resolute Health') + ' and ' + grant(TUNING.RESOLUTE_FOOTING_AMOUNT,'Resolute Footing') + ' to wielder and eligible companions'; break;
    }
    if (def.type === 'Base') return summary ? (id === 'livingGust' || id === 'livingFlame' ? summary : summary + ' per successful hit') : 'Effect details unavailable';
    // Display only triggers that the selected slot can actually use.
    if (slotId === HEADSHOT_SLOT) return summary + ' on ranged headshots';
    if (slotId === 'tap1') return summary + ' on combo finishers';
    if (slotId === 'tap2') return summary + ' on qualifying Quick Attack bonuses';
    if (slotId === 'hold1' || slotId === 'hold2') {
      summary += ' on fully charged hits';
      if (slotId === 'hold2' && def.alignment !== 'Fey' && id !== 'ancestralMercy' && id !== 'fury') summary += ' or successful defensive blocks/near-hit dodges';
      if (def.flurryBehavior === 'numeric' && def.grantAffliction) {
        summary += '; Flurry: ' + grant(def.grantAffliction.amount*FLURRY_FLOURISH_NUMERIC_MULTIPLIER,label(def.grantAffliction.id)) + ' per hit';
      } else if (def.flurryBehavior === 'proc') {
        summary += '; Flurry: ' + formatEffect(FLURRY_FLOURISH_PROC_CHANCE*100) + '% chance per hit for full effect';
      }
    }
    return summary || 'Effect details unavailable';
  }

  function appliedEffectSummary(key,id,slotId) {
    return effectSummary(id,appliedLevel(key,id,slotId),getWeaponImmundanity(key),slotId);
  }

  function previewSelection(key,id,slot) {
    const def = DEFINITIONS[id];
    if (!def) return null;
    const state = cleanWeaponState(store()[key], key); // Copy saved state; never normalize or edit the equipped record for a preview.
    const previous = def.type === 'Base' ? state.base[slot] : state.flourishes[slot];
    if (def.type === 'Base') {
      if (!Number.isInteger(slot) || slot < 0 || slot >= BASE_LIMIT || (state.base.includes(id) && previous !== id)) return null;
      state.base[Math.min(slot,state.base.length)] = id;
    } else {
      if (!slotsFor(key).includes(slot) || !allowsFlourishSlot(id,slot)) return null;
      state.flourishes[slot] = id;
    }
    const rank = Math.max(formulaLevel(id)||1, previous === id ? appliedLevel(key,id,def.type === 'Flourish' ? slot : undefined) : 1); // Match upgrade-only service; never advertise a downgrade.
    const immundanity = immundanityForDefinitions(definitionsForState(state)); // Includes every other currently active slot.
    const isChange = previous !== id || rank > appliedLevel(key,id,def.type === 'Flourish' ? slot : undefined); // Same upgrade-only rule as Garanki's payment handler.
    return { id, rank, isChange, immundanity, enchantmentPower:1+immundanity*ENCHANTMENT_POWER_PER_IMMUNDANITY,
      masteryPower:Math.max(0,1-immundanity*MASTERY_POWER_LOSS_PER_IMMUNDANITY),
      summary:effectSummary(id,rank,immundanity,def.type === 'Flourish' ? slot : undefined) };
  }

  function readOnlyValue(id,key,slotId) {
    const el = document.createElement('div');
    el.className = 'settings-desc';
    el.dataset.compendiumOrigin = 'effect:' + (id || 'empty');
    const def = DEFINITIONS[id];
    el.textContent = def ? `${def.icon || ''} ${def.displayName} · Lv ${appliedLevel(key,id,slotId)} · ${def.alignment}` : '— Empty —';
    if (def) {
      el.textContent += '\n' + appliedEffectSummary(key,id,slotId) + '\n' + def.description;
      el.style.whiteSpace = 'pre-line'; // Always readable on touch devices, without hovering over a tooltip.
      el.style.overflowWrap = 'anywhere';
    }
    return el;
  }

  function diagnosticsLines(key = weaponKey()) {
    const state = stateFor(key);
    const counts = planarCounts(key);
    const attunement = window.TrinketSystem?.debugLines?.() || [];
    return [
      `Weapon: ${key}`,
      `Base: ${state.base.map(id => `${id} Lv ${appliedLevel(key,id)} (${DEFINITIONS[id]?.alignment})`).join(', ') || 'none'}`,
      ...slotsFor(key).map(slot => `${slot} Flourish: ${state.flourishes?.[slot] ? `${state.flourishes[slot]} Lv ${appliedLevel(key,state.flourishes[slot],slot)} (${DEFINITIONS[state.flourishes[slot]]?.alignment})` : '—'}`),
      `Tothal ${counts.Tothal} · Hronal ${counts.Hronal} · Kanthic ${counts.Kanthic} · Ohthic ${counts.Ohthic} · Fey ${counts.Fey} (neutral)`,
      `Immundanity: ${getWeaponImmundanity(key)}`,
      `Enchantment power: ×${getEnchantmentPowerMultiplier(key).toFixed(2)}`,
      `Mastery effects: ×${getMasteryPowerMultiplier(key).toFixed(2)}`,
      `Affliction formula bonuses (I–V): ×1 / ×1.5 / ×2 / ×2.5 / ×3; non-affliction effects retain ×1 to ×2. Self-costs unchanged by level.`,
      ...state.base.map(id => `${DEFINITIONS[id].displayName}: ${appliedEffectSummary(key,id)}`),
      ...Object.entries(state.flourishes).map(([slot,id]) => `${slot}: ${DEFINITIONS[id].displayName}: ${appliedEffectSummary(key,id,slot)}`),
      `Sicced target: ${getCurrentSiccedTarget() ? targetName(getCurrentSiccedTarget()) : 'none'}`,
      ...attunement,
      `Movement compositor: ${JSON.stringify(window.ResourceSystem?.movementDebug?.(window.Combat?.deps?.player) || {})}`,
      '',
      'Recent events:',
      ...recentEvents.slice(-14).map(item => `• ${item.message}`),
    ];
  }

  function renderLoadoutUI(pane, key = weaponKey()) {
    if (!pane || typeof document === 'undefined') return;
    const ranged = isRangedKey(key); // Separate melee and ranged equipment sections.
    const sectionClass = ranged ? 'ranged-enchantment-loadout-section' : 'enchantment-loadout-section';
    pane.querySelector('.'+sectionClass)?.remove();
    const section = document.createElement('div');
    section.className = sectionClass;
    section.style.cssText = 'display:flex;flex-direction:column;gap:7px;margin-top:10px;padding-top:9px;border-top:1px solid rgba(255,255,255,.14);';

    const title = document.createElement('div');
    title.className = 'settings-section-title';
    title.textContent = ranged ? 'Ranged Enchantments & Immundanity' : 'Enchantments & Immundanity';
    section.appendChild(title);

    const state = stateFor(key);
    const summary = document.createElement('div');
    summary.className = 'loadout-slot-combo-note';
    summary.textContent = `Immundanity ${getWeaponImmundanity(key)} · Enchantment power ×${getEnchantmentPowerMultiplier(key).toFixed(2)} · Mastery effects ×${getMasteryPowerMultiplier(key).toFixed(2)}`
      + ' · Garanki Gabu applies enchantments';
    section.appendChild(summary);
    for (let i = 0; i < BASE_LIMIT; i++) {
      const row = document.createElement('div');
      row.className = 'loadout-slot';
      row.dataset.compendiumOrigin = 'enchantment:' + key + ':base:' + i;
      const label = document.createElement('div');
      label.className = 'settings-label';
      label.innerHTML = `<div class="settings-name">Base Enchantment ${i + 1}</div><div class="settings-desc">Applies to every qualifying hit made with this weapon.</div>`;
      row.append(label, readOnlyValue(state.base[i],key));
      section.appendChild(row);
    }

    for (const slotId of slotsFor(key)) {
      const row = document.createElement('div');
      row.className = 'loadout-slot';
      row.dataset.compendiumOrigin = 'enchantment:' + key + ':' + slotId;
      const label = document.createElement('div');
      label.className = 'settings-label';
      const ability = window.Combat?.abilities?.get?.(window.Combat?.loadout?.getSlot?.(slotId));
      label.innerHTML = `<div class="settings-name">${slotId === HEADSHOT_SLOT ? 'Headshot Flourish' : `${slotId.toUpperCase()} Flourish · ${ability?.label || 'Empty'}`}</div><div class="settings-desc">${flourishTriggerText(slotId)}</div>`;
      row.append(label, readOnlyValue(state.flourishes?.[slotId],key,slotId));
      section.appendChild(row);
    }

    const imm = getWeaponImmundanity(key);
    const diagnostics = document.createElement('details');
    diagnostics.className = 'enchantment-debug';
    diagnostics.innerHTML = `<summary>Enchantments diagnostics · Immundanity ${imm}</summary>`;
    const pre = document.createElement('pre');
    pre.style.cssText = 'white-space:pre-wrap;font-size:10px;max-height:260px;overflow:auto;';
    pre.textContent = diagnosticsLines(key).join('\n');
    diagnostics.appendChild(pre);
    section.appendChild(diagnostics);
    pane.appendChild(section);
    if (!ranged) lastUiWeaponKey = key;
  }

  function renderLoadoutUiIfPresent() {
    const pane = typeof document !== 'undefined' ? document.getElementById('combatLoadoutPane') : null;
    if (pane && window.CombatLoadoutUI) window.CombatLoadoutUI.render(); // Full re-render keeps the enchantment section in its fixed position within the pane.
  }

  function debugSnapshot(key = weaponKey()) {
    const state = stateFor(key);
    return {
      weaponKey: key,
      base: [...state.base],
      flourishes: { ...state.flourishes },
      counts: planarCounts(key),
      immundanity: getWeaponImmundanity(key),
      enchantmentMultiplier: getEnchantmentPowerMultiplier(key),
      masteryMultiplier: getMasteryPowerMultiplier(key),
      siccedTarget: getCurrentSiccedTarget() ? targetName(getCurrentSiccedTarget()) : null,
      unlocks: unlockedOptions(),
      recentEvents: recentEvents.slice(-16).map(entry => entry.message),
    };
  }

  function init() {
    if (initialized) return;
    initialized = true;
    window.CombatAttackEvents?.on?.('prepare', onPrepare);
    window.CombatAttackEvents?.on?.('hit', onHit);
    window.CombatAttackEvents?.on?.('defensive', onDefensive);
    window.addEventListener?.('hobunji-burning-roll-cured', onBurningRollCured);
    // Sicced multiplies the companion's complete offensive output against
    // its marked target through the shared aggregator, so it stacks with
    // the Engraved Whistle (or anything else) without either knowing.
    window.CompanionOffense?.registerProvider?.('sicced', (companion, target) => {
      const mul = getCompanionTargetPowerMultiplier(companion, target);
      return mul > 1 ? { damage: mul, footing: mul, affliction: mul, knockback: mul } : null;
    });
  }

  window.DevCompanion?.registerCheatPanel?.({
    id: 'enchantment-editing', title: 'Free enchantment editing', order: 32,
    when: () => weaponKey() !== 'none',
    render: () => {
      const key = weaponKey(); // Captures which weapon these selectors edit, including while another weapon is equipped.
      const state = stateFor(key); // Reads canonical enchantments for the companion dropdowns.
      const options = (type, slot) => [{ value: '', label: '— None —' }, ...definitionOptions(type).filter(def => !slot || allowsFlourishSlot(def.id, slot)).map(def => ({ value: def.id, label: `${def.displayName} · ${def.alignment}` }))]; // Shares the same authored options as the former player-menu editors.
      return { summary: key, actions: [
        ...Array.from({ length: BASE_LIMIT }, (_, index) => ({ id: 'base', label: `Base ${index + 1}`, args: { key, index }, value: state.base[index] || '', options: options('Base') })),
        ...slotsFor(key).map(slot => ({ id: 'flourish', label: `${slot.toUpperCase()} Flourish`, args: { key, slot }, value: state.flourishes?.[slot] || '', options: options('Flourish', slot) })),
      ] };
    },
    onAction: (action, args) => {
      if (args.key !== weaponKey()) return { ok: false, error: 'Equipped weapon changed; choose again.' };
      const ok = action === 'base' && Number.isInteger(args.index) && args.index >= 0 && args.index < BASE_LIMIT
        ? equipBase(args.key, args.index, args.value)
        : action === 'flourish' ? setFlourish(args.key, args.slot, args.value) : false; // Uses the existing validation and persistence paths.
      if (ok) renderLoadoutUiIfPresent();
      return { ok };
    },
  });

  window.EnchantmentSystem = Object.freeze({
    PLANES,
    DEFINITIONS,
    TUNING,
    BASE_LIMIT,
    init,
    serialize,
    load,
    persist,
    isBaseUnlocked,
    isFlourishUnlocked,
    unlockFromState,
    unlockedOptions,
    formulaIds, formulaLevel, formulaNumber, rollFormulaState, appliedLevel, levelMultiplier,
    cleanWeaponState,
    diagnosticsLines,
    appliedEffectSummary, previewSelection,
    getCompanionTargetPowerMultiplier,
    stateFor,
    equipBase,
    addBase,
    setFlourish,
    allowsFlourishSlot,
    activeDefinitions,
    hasBase,
    flourishForSlot,
    planarCounts,
    getWeaponImmundanity,
    getEnchantmentPowerMultiplier,
    getMasteryPowerMultiplier,
    flourishQualifies,
    beginLivingGustImpact,
    finishLivingGustImpact,
    applyPeripheralGust,
    applyHypedEchoHit,
    applyRangedSpiritHeal,
    rangedKey, isRangedKey, itemKeyFor, slotsFor, prepareRangedAttack, applyRangedImpact,
    getCurrentSiccedTarget,
    enforceCompanionTargeting,
    renderLoadoutUI,
    debugSnapshot,
    logEvent,
  });

  init();
})();
