// Condition visuals registry + lease manager — the single authority for
// WHICH non-longterm offensive/movement conditions produce a movement
// streak (trail lane) or a weapon glow (weapon lane), in what color, and
// for which action classes. It draws nothing: the movement-streak and
// weapon-glow renderers ask here at action start and hold the returned
// lease until the action finishes (or the lease expires as a safety net).
//
// Load order (parent wiring): config/config.js, then
// js/combat/resource-system.js, then this file, then the renderers.
// Colors derive from HOBUNJI_CONFIG.resourceRings.afflictionColors (the
// same palette resource-rings.js turns into AFFLICTION_COLORS), then
// ResourceRings.AFFLICTION_COLORS, then the authored fallback hex below.
// Timed-debuff colors derive from resourceRings.timedDebuffColors.
//
// Defaults: offensive/movement, non-longterm conditions only. Defensive
// reserves (Resolute/Mirrored/Pact/Guardian), economy/non-resource timed
// debuffs (Exposed/Sapped/Taxed-as-economy is the one authored exception
// on the weapon lane, Sicced, Potion Tolerance, ...), Shambling Footing
// and Rent Health are excluded — describe() returns null for them.
//
// Perf: snapshot()/heldLanes() run at action start / per held swing, never
// per frame. Leases are plain objects the renderers read fields from;
// expiry is lazy (checked on snapshot/endLease/activeLeases), so this
// module owns no rAF, timer, or per-frame scan.
(() => {
  'use strict';
  if (window.ConditionVisuals) return;

  const ATTACK_CLASSES = Object.freeze(['combo', 'quick', 'held', 'attack', 'npcMelee', 'creatureSpecial']);
  const TRAIL_CLASSES = Object.freeze(['movement', 'dodge', 'lunge', ...ATTACK_CLASSES]); // Trail lanes also streak through an attack's lunge.
  const MOVE_CLASSES = Object.freeze(['movement', 'dodge', 'lunge']);

  // Canonical action classes. ResourceSystem actionKinds and plain names
  // both normalize here so callers can pass whichever they already have.
  const ACTION_CLASS_ALIASES = Object.freeze({
    combatCombo: 'combo', combo: 'combo',
    combatQuickAttack: 'quick', quick: 'quick', quickAttack: 'quick',
    offensiveHeldCharge: 'held', offensiveHeldFlurry: 'held', held: 'held', heldAttack: 'held',
    combatWeaponAttack: 'attack', attack: 'attack', weaponAttack: 'attack', swing: 'attack',
    combatNpcMelee: 'npcMelee', npcMelee: 'npcMelee',
    combatCreatureSpecial: 'creatureSpecial', creatureSpecial: 'creatureSpecial', animalSpecial: 'creatureSpecial',
    combatDodge: 'dodge', dodge: 'dodge', roll: 'dodge',
    movement: 'movement', move: 'movement', walk: 'movement', run: 'movement',
    lunge: 'lunge',
  });
  function normalizeActionClass(actionClass) {
    return ACTION_CLASS_ALIASES[String(actionClass || '')] || null;
  }

  // Short/design names -> canonical ResourceSystem ids. `storm` is Storm
  // Renewal's grant (currentStamina); `wounded` is the spend-through
  // Stamina band, not excluded Wounded Health.
  const ID_ALIASES = Object.freeze({
    hyped: 'hypedStamina', echoed: 'echoedStamina', furious: 'furiousStamina',
    unshackled: 'unshackledStamina', current: 'currentStamina', storm: 'currentStamina',
    stormRenewal: 'currentStamina', panicked: 'panickedStamina', weightless: 'weightlessStamina',
    leadbound: 'leadboundStamina', windblown: 'windblownStamina', demented: 'dementedStamina',
    burning: 'burningHealth', kindling: 'kindlingHealth', wounded: 'woundedStamina',
    infected: 'infectedStamina', shattered: 'shatteredStamina', frostbitten: 'frostbittenStamina',
    hypedCombo: 'hypedStamina', hypedQuick: 'echoedStamina', hypedHeld: 'echoedStamina',
    moralizedStamina: 'unshackledStamina', moralizedHeldStamina: 'furiousStamina',
    temperedFooting: 'tempered', temperedCombo: 'tempered', temperedQuick: 'tempered', temperedHeld: 'tempered',
  });
  const canonicalId = id => ID_ALIASES[String(id || '')] || String(id || '');

  // [id, lane, category, source, trigger, actionClasses, polarity, fallbackColorCss]
  // polarity is explicit authored data: buffs rise/long, debuffs sink/short.
  // It is NOT inferred from source/category (affliction debuffs such as
  // Panicked/Leadbound/Burning are debuffs despite not being timed).
  // trigger: 'payment' = only when a payment actually consumed/retained it
  // (spend-through bands, Hyped/Echoed); 'active' = while present on the
  // actor; 'both' = either. Snapshot() reads active state, so a 'payment'
  // lane reaches a lease only via opts.payment / opts.conditionIds /
  // retained held payment — never merely for being present.
  const DEFINITIONS = [
    // Weapon lane: offensive reserves and stack buffs.
    ['hypedStamina', 'weapon', 'offensive', 'affliction', 'both', ['combo', 'attack', 'npcMelee', 'creatureSpecial'], 'buff', '#fa69b6'],
    ['echoedStamina', 'weapon', 'offensive', 'affliction', 'both', ['quick', 'held', 'attack', 'npcMelee', 'creatureSpecial'], 'buff', '#c98cff'],
    ['furiousStamina', 'weapon', 'offensive', 'affliction', 'both', ['held', 'creatureSpecial'], 'buff', '#ec2de8'],
    ['unshackledStamina', 'weapon', 'offensive', 'affliction', 'both', ['combo'], 'buff', '#a9dff7'],
    ['tempered', 'weapon', 'offensive', 'affliction', 'active', ATTACK_CLASSES, 'buff', '#e59f48'],
    // Weapon lane: timed offensive debuffs (palette in config.js).
    ['sluggish', 'weapon', 'offensive', 'timed', 'active', ATTACK_CLASSES, 'debuff', '#a3d653'],
    ['enfeebled', 'weapon', 'offensive', 'timed', 'active', ATTACK_CLASSES, 'debuff', '#ef476f'],
    ['startled', 'weapon', 'offensive', 'timed', 'active', ATTACK_CLASSES, 'debuff', '#ffe74c'],
    ['taxed', 'weapon', 'offensive', 'timed', 'active', ATTACK_CLASSES, 'debuff', '#e76f51'],
    // Trail lane: movement reserves/debuffs.
    ['currentStamina', 'trail', 'movement', 'affliction', 'both', ['dodge'], 'buff', '#48e4ef'],
    ['panickedStamina', 'trail', 'movement', 'affliction', 'both', ['dodge'], 'debuff', '#ff557b'],
    ['weightlessStamina', 'trail', 'movement', 'affliction', 'active', TRAIL_CLASSES, 'buff', '#b5f6db'],
    ['leadboundStamina', 'trail', 'movement', 'affliction', 'both', TRAIL_CLASSES, 'debuff', '#a29179'],
    ['windblownStamina', 'trail', 'movement', 'affliction', 'active', TRAIL_CLASSES, 'buff', '#237fbd'],
    ['dementedStamina', 'trail', 'movement', 'affliction', 'both', TRAIL_CLASSES, 'debuff', '#d977ff'],
    ['burningHealth', 'trail', 'movement', 'affliction', 'active', TRAIL_CLASSES, 'debuff', '#ff6a00'],
    ['kindlingHealth', 'trail', 'movement', 'affliction', 'active', TRAIL_CLASSES, 'debuff', '#ffb347'],
    // Trail lane: spend-through Stamina bands — streak only for the action
    // whose payment actually crossed the band.
    ['woundedStamina', 'trail', 'movement', 'affliction', 'payment', TRAIL_CLASSES, 'debuff', '#ff9b2f'],
    ['infectedStamina', 'trail', 'movement', 'affliction', 'payment', TRAIL_CLASSES, 'debuff', '#7ea12f'],
    ['shatteredStamina', 'trail', 'movement', 'affliction', 'payment', TRAIL_CLASSES, 'debuff', '#a66cff'],
    ['frostbittenStamina', 'trail', 'movement', 'affliction', 'payment', TRAIL_CLASSES, 'debuff', '#89ecff'],
    // Trail lane: timed movement debuffs (palette in config.js).
    ['heavy', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, 'debuff', '#b08968'],
    ['disoriented', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, 'debuff', '#64dfdf'],
    ['tarred', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, 'debuff', '#7f5539'],
    ['trembling', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, 'debuff', '#ffd166'],
    ['falseBearing', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, 'debuff', '#80ed99'],
  ];

  // Known conditions deliberately given no lane. describe() is null for
  // these and for anything unregistered; isExcluded() distinguishes the
  // authored exclusions from unknown ids.
  const EXCLUDED_IDS = Object.freeze([
    'shamblingFooting', 'rentHealth', // Longterm/permanent reservations.
    'resoluteFooting', 'resoluteHealth', 'mirroredHealth', 'pactHealth', 'guardianHealth', // Defensive.
    'bleedingHealth', 'congealedHealth', 'woundedHealth', 'windedStamina', 'entrancedHealth',
    'bruisedHealth', 'poisonedHealth', 'poisonedStamina', 'poisonedFooting',
    'soulweightedHealth', 'veilmarkedHealth', 'scentMarkedHealth', 'corrodedHealth',
    'drunkenHealth', 'drunkenFooting', // Damage/economy/setup bands, not offensive/movement.
    'exposed', 'sapped', 'unsteady', 'reeling', 'brittle', 'inhibited', 'sicced',
    'lingering', 'aggravated', 'cracked', 'knockdown', 'potionTolerance', // Defensive/economy/non-resource timed.
  ]);
  const EXCLUDED = new Set(EXCLUDED_IDS);

  const ringConfig = () => window.HOBUNJI_CONFIG?.resourceRings || null;
  function parseCssColor(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value >>> 0;
    if (typeof value !== 'string') return null;
    const hex = value.trim().replace(/^#/, '');
    return /^[0-9a-f]{6}$/i.test(hex) ? Number.parseInt(hex, 16) : null;
  }
  const toCss = color => `#${(color >>> 0).toString(16).padStart(6, '0')}`;

  function deriveColor(id, source, fallbackCss) {
    const config = ringConfig();
    const fromConfig = parseCssColor(source === 'timed'
      ? config?.timedDebuffColors?.[id]
      : config?.afflictionColors?.[id]);
    if (fromConfig !== null) return fromConfig;
    const fromRings = parseCssColor(window.ResourceRings?.AFFLICTION_COLORS?.[id]);
    if (fromRings !== null) return fromRings;
    return parseCssColor(fallbackCss) ?? 0xffffff;
  }

  const registry = new Map();
  for (const [id, lane, category, source, trigger, actionClasses, polarity, fallbackCss] of DEFINITIONS) {
    const color = deriveColor(id, source, fallbackCss);
    const name = window.ResourceSystem?.AFFLICTIONS?.[id]?.name
      || window.ResourceSystem?.TIMED_DEBUFFS?.[id]?.name || id;
    registry.set(id, Object.freeze({
      id, name, lane, category, source, trigger, polarity,
      actionClasses: Object.freeze([...actionClasses]),
      color, colorCss: toCss(color),
    }));
  }

  function describe(id) {
    return registry.get(canonicalId(id)) || null;
  }
  function isExcluded(id) {
    return EXCLUDED.has(canonicalId(id));
  }
  const ids = () => [...registry.keys()];

  const nowMs = opts => Number.isFinite(opts?.nowMs) ? opts.nowMs
    : (window.SimClock ? window.SimClock.now() : performance.now());
  const qualifies = (entry, actionClass) => !!actionClass && entry.actionClasses.includes(actionClass);

  // One lane record per condition per lease. Animals have no weapon to
  // glow, so their weapon-lane conditions ride the body trail instead.
  function makeLane(entry, amount, animal) {
    const bodyTrail = animal && entry.lane === 'weapon';
    return {
      conditionId: entry.id,
      lane: bodyTrail ? 'trail' : entry.lane,
      surface: bodyTrail ? 'body' : entry.lane === 'weapon' ? 'weapon' : 'body',
      category: entry.category, source: entry.source, trigger: entry.trigger,
      polarity: entry.polarity, kind: entry.polarity,
      color: entry.color, colorCss: entry.colorCss,
      amount: Number.isFinite(amount) ? amount : null,
    };
  }

  // Lanes a ResourceSystem spendStamina payment actually funded/crossed:
  // enhanced `consumed` lines, retained `conditionIds` (spend-through,
  // panic, leadbound, demented — see resource-system.js), and panicSpent.
  // Active-only conditions never appear here, even if listed.
  function lanesForPayment(payment, actionClass, opts = {}) {
    const cls = normalizeActionClass(actionClass);
    if (!payment || !cls) return [];
    const amounts = new Map();
    for (const line of payment.consumed || []) {
      const id = canonicalId(line?.id);
      const raw = Number(line?.rawConsumed) || 0;
      if (id && raw > 0) amounts.set(id, Math.max(amounts.get(id) || 0, raw));
    }
    // Retained {id, amount} pairs (resource-system payment.conditionAmounts,
    // Fey credit.conditionAmounts) carry the exact two-tone proportion after
    // the balances themselves are spent; bare ids remain amount-less.
    for (const line of payment.conditionAmounts || []) {
      const id = canonicalId(line?.id);
      const amount = Number(line?.amount);
      if (id && amount > 0) amounts.set(id, Math.max(amounts.get(id) || 0, amount));
    }
    for (const rawId of payment.conditionIds || []) {
      const id = canonicalId(rawId?.id ?? rawId);
      const amount = Number(rawId?.amount);
      if (!id) continue;
      if (amount > 0) amounts.set(id, Math.max(amounts.get(id) || 0, amount));
      else if (!amounts.has(id)) amounts.set(id, null);
    }
    if (Number(payment.panicSpent) > 0) {
      amounts.set('panickedStamina', Math.max(amounts.get('panickedStamina') || 0, Number(payment.panicSpent)));
    }
    const lanes = [];
    for (const [id, amount] of amounts) {
      const entry = registry.get(id);
      if (!entry || entry.trigger === 'active' || !qualifies(entry, cls)) continue;
      lanes.push(makeLane(entry, amount, opts.animal === true));
    }
    return lanes;
  }

  // Retain a payment's qualifying condition ids on an action credit (e.g.
  // a Fey Hyped credit) so the echo/second swing can snapshot the exact
  // lanes after the reserve itself is spent. Returns the credit.
  function retainConditionIds(credit, payment, actionClass) {
    const retained = new Set((credit?.conditionIds || []).map(raw => canonicalId(raw?.id ?? raw)));
    const retainedAmounts = new Map();
    for (const line of credit?.conditionAmounts || []) {
      const id = canonicalId(line?.id);
      if (id && Number(line?.amount) > 0) retainedAmounts.set(id, Number(line.amount));
    }
    // Without an action class, retain every payment-trigger id the payment
    // carries; snapshot() re-filters by the echo's own class.
    const lanes = actionClass
      ? lanesForPayment(payment, actionClass)
      : lanesForPayment(payment, 'attack').concat(
          lanesForPayment(payment, 'dodge'), lanesForPayment(payment, 'held'),
          lanesForPayment(payment, 'combo'), lanesForPayment(payment, 'quick'));
    for (const lane of lanes) {
      retained.add(lane.conditionId);
      // Amounts accumulate across top-up payments (held charge reuse), so
      // the echo's two-tone split matches everything actually paid.
      if (Number.isFinite(lane.amount) && lane.amount > 0) {
        retainedAmounts.set(lane.conditionId,
          (retainedAmounts.get(lane.conditionId) || 0) + lane.amount);
      }
    }
    const conditionIds = [...retained];
    const conditionAmounts = [...retainedAmounts].map(([id, amount]) => ({ id, amount }));
    if (credit && typeof credit === 'object') {
      credit.conditionIds = conditionIds;
      credit.conditionAmounts = conditionAmounts;
      return credit;
    }
    return conditionIds;
  }

  // Active lanes on the actor right now for this action class. Reads the
  // ResourceSystem authorities; falls back to the raw affliction/timed
  // stores only when ResourceSystem is absent (focused harnesses).
  function activeLanes(actor, cls, opts) {
    const lanes = [];
    if (!actor || !cls) return lanes;
    const rs = window.ResourceSystem;
    const animal = opts.animal === true || actor.isAnimal === true;
    for (const entry of registry.values()) {
      if (entry.trigger === 'payment' || !qualifies(entry, cls)) continue;
      let amount = 0;
      if (entry.source === 'timed') {
        const live = rs?.getTimedDebuff ? rs.getTimedDebuff(actor, entry.id) : actor._timedCombatDebuffs?.[entry.id];
        amount = live ? Math.max(1, Number(live.stacks) || 1) : 0;
      } else {
        amount = rs?.getAffliction ? Number(rs.getAffliction(actor, entry.id)) || 0
          : Number(actor.afflictions?.[entry.id]) || 0;
      }
      if (!(amount > 0)) continue;
      // A Hyped/Echoed reserve only doubles an attack it can fully fund
      // (or when no other Stamina remains). Callers that know the cost
      // pass opts.cost; payment lanes stay authoritative either way.
      if ((entry.id === 'hypedStamina' || entry.id === 'echoedStamina')
          && Number.isFinite(opts.cost) && opts.otherStamina !== false
          && amount + 1e-8 < opts.cost) continue;
      lanes.push(makeLane(entry, amount, animal));
    }
    return lanes;
  }

  function mergeLanes(lanes, extra) {
    const byId = new Map(lanes.map(lane => [lane.conditionId, lane]));
    for (const lane of extra || []) {
      const existing = byId.get(lane.conditionId);
      if (!existing) { byId.set(lane.conditionId, lane); lanes.push(lane); }
      else if (Number.isFinite(lane.amount) && lane.amount > 0) {
        // The extra lane is a payment/retained amount: exact funding wins
        // over the active-balance amount snapshot() read first.
        existing.amount = lane.amount;
      }
    }
    return lanes;
  }

  // --- Payment subscription + retention ---------------------------------
  // ResourceSystem notifies subscribers after every spendStamina payment
  // (see subscribeStaminaPayment there). The latest payment's lanes are
  // retained per actor so a held action keeps glowing on every swing even
  // after the reserve that funded it is spent, matching the Fey Hyped
  // credit lifetime.
  const RETAIN_MS = 12000;
  const paymentSubscribers = new Set();
  const retainedByActor = new WeakMap(); // actor -> { lanes, actionClass, expiresAtMs }
  let resourceSubscribed = false;

  function onPayment(actor, payment, transaction = {}) {
    const cls = normalizeActionClass(transaction.actionKind)
      || (transaction.dodge ? 'dodge' : null);
    const lanes = cls ? lanesForPayment(payment, cls, { animal: transaction.animal === true }) : [];
    if (actor && lanes.length) {
      retainedByActor.set(actor, { lanes, actionClass: cls, expiresAtMs: nowMs(transaction) + RETAIN_MS });
    } else if (actor && cls) {
      // An unfunded payment of a compatible class clears the retained glow:
      // a later swing must not inherit a stale reserve's lanes.
      const retained = retainedByActor.get(actor);
      if (retained && (retained.actionClass === cls || cls === 'attack' || retained.actionClass === 'attack')) {
        retainedByActor.delete(actor);
      }
    }
    // Hook-gap closure: combo/quick/attack/dodge payments present here, at
    // the one settled-payment authority, instead of depending on every
    // ability module remembering a beginAction hook. Explicit hooks that
    // also fire (enemy dodge, held flurry, animal specials, Fey echo) are
    // merged by the per-actor streak aggregation + per-holder glow
    // arbitration, so this never double-emits. Held payments are covered
    // by their swing hooks + retained lanes, and movement has the watcher.
    if (actor && cls && cls !== 'held' && cls !== 'movement' && visualsEnabled()) {
      const animal = transaction.animal === true || actor.isAnimal === true
        || (cls === 'creatureSpecial');
      const lease = snapshot(actor, cls, {
        payment, animal, nowMs: transaction.nowMs,
        durationMs: cls === 'dodge' ? 650 : 800,
      });
      if (lease.lanes.length) present(lease, { animal });
      else endLease(lease);
    }
    for (const fn of paymentSubscribers) {
      try { fn(actor, payment, transaction, lanes); }
      catch (error) { window.__farmLog?.(`[condition-visuals] payment subscriber failed: ${error.message}`, 'error'); }
    }
    return lanes;
  }

  function ensureResourceSubscription() {
    if (resourceSubscribed) return true;
    if (typeof window.ResourceSystem?.subscribeStaminaPayment !== 'function') return false;
    window.ResourceSystem.subscribeStaminaPayment(onPayment);
    resourceSubscribed = true;
    return true;
  }
  ensureResourceSubscription();

  function subscribePayment(fn) {
    if (typeof fn !== 'function') return () => false;
    ensureResourceSubscription();
    paymentSubscribers.add(fn);
    return () => paymentSubscribers.delete(fn);
  }

  function retainedLanes(actor, cls, opts) {
    const retained = actor && retainedByActor.get(actor);
    if (!retained || retained.expiresAtMs <= nowMs(opts)) return [];
    const compatible = retained.actionClass === cls || cls === 'attack' || retained.actionClass === 'attack';
    if (!compatible) return [];
    const animal = opts.animal === true || actor.isAnimal === true;
    // Rebuild lane records so animal/body surface follows this snapshot.
    return retained.lanes
      .filter(lane => qualifies(registry.get(lane.conditionId), cls))
      .map(lane => makeLane(registry.get(lane.conditionId), lane.amount, animal));
  }

  // --- Leases -------------------------------------------------------------
  const DEFAULT_LEASE_MS = 4000; // Safety expiry only; owners endLease at action finish.
  const leases = new Map(); // id -> lease; pruned lazily, never scanned per frame.
  let leaseSerial = 0;

  function pruneLeases(atMs) {
    for (const [id, lease] of leases) {
      if (lease.expiresAtMs <= atMs) { lease.active = false; leases.delete(id); releasePresentation(lease); }
    }
  }

  // Snapshot the lanes for an action starting now and hold them in a lease.
  // opts: { payment, conditionIds, animal, cost, otherStamina,
  //         durationMs|ttlMs, nowMs, includeRetained, active:false }
  // Retained payment lanes merge by default only for held actions (every
  // swing glows); other actions pass opts.payment/conditionIds exactly, or
  // opts.includeRetained to accept the actor's latest retained payment.
  function snapshot(actor, actionClass, opts = {}) {
    ensureResourceSubscription();
    const cls = normalizeActionClass(actionClass);
    const atMs = nowMs(opts);
    pruneLeases(atMs);
    const animal = opts.animal === true || actor?.isAnimal === true;
    const lanes = opts.active === false ? [] : activeLanes(actor, cls, opts);
    if (opts.payment) mergeLanes(lanes, lanesForPayment(opts.payment, cls, { animal }));
    if (opts.conditionIds?.length || opts.conditionAmounts?.length) {
      mergeLanes(lanes, lanesForPayment(
        { conditionIds: opts.conditionIds, conditionAmounts: opts.conditionAmounts }, cls, { animal }));
      // Retained ids may name active-trigger conditions (e.g. Tempered on
      // an echo); honor them for this class even if since expired.
      const retainedAmounts = new Map((opts.conditionAmounts || [])
        .map(line => [canonicalId(line?.id), Number(line?.amount) || null]));
      for (const rawId of opts.conditionIds || []) {
        const entry = describe(rawId?.id ?? rawId);
        if (entry && qualifies(entry, cls) && !lanes.some(lane => lane.conditionId === entry.id)) {
          lanes.push(makeLane(entry,
            Number(rawId?.amount) || retainedAmounts.get(entry.id) || null, animal));
        }
      }
    }
    if (opts.includeRetained === true || (cls === 'held' && opts.includeRetained !== false)) {
      mergeLanes(lanes, retainedLanes(actor, cls, opts));
    }
    const durationMs = Math.max(0, Number(opts.durationMs ?? opts.ttlMs) || DEFAULT_LEASE_MS);
    const lease = {
      id: ++leaseSerial, actor: actor || null, actionClass: cls, animal,
      lanes, startedAtMs: atMs, expiresAtMs: atMs + durationMs, active: true,
      end() { return endLease(this); },
    };
    if (durationMs > 0) leases.set(lease.id, lease);
    else lease.active = false;
    return lease;
  }

  function endLease(leaseOrId) {
    const id = leaseOrId && typeof leaseOrId === 'object' ? leaseOrId.id : leaseOrId;
    const lease = leases.get(id) || (leaseOrId && typeof leaseOrId === 'object' ? leaseOrId : null);
    if (!lease || lease.active === false) return false;
    lease.active = false;
    leases.delete(lease.id);
    releasePresentation(lease);
    return true;
  }

  function isLeaseActive(lease, atMs) {
    if (!lease || lease.active === false) return false;
    const t = Number.isFinite(atMs) ? atMs : nowMs();
    if (lease.expiresAtMs <= t) { lease.active = false; leases.delete(lease.id); releasePresentation(lease); return false; }
    return true;
  }

  function refreshLease(lease, durationMs, opts = {}) {
    if (!lease || lease.active === false) return false;
    const atMs = nowMs(opts);
    if (lease.expiresAtMs <= atMs) { // Stale lease: expiry already released it.
      lease.active = false; leases.delete(lease.id); releasePresentation(lease);
      return false;
    }
    lease.expiresAtMs = atMs + Math.max(0, Number(durationMs) || DEFAULT_LEASE_MS);
    lease.active = lease.expiresAtMs > atMs;
    if (lease.active) leases.set(lease.id, lease); else leases.delete(lease.id);
    return lease.active;
  }

  function activeLeases(actor, opts = {}) {
    pruneLeases(nowMs(opts));
    const out = [];
    for (const lease of leases.values()) if (!actor || lease.actor === actor) out.push(lease);
    return out;
  }

  // Weapon-glow lanes for one held swing, re-evaluated fresh on every
  // swing: active held conditions plus the retained held payment, so the
  // glow persists across a flurry/charge after the reserve is spent.
  function heldLanes(actor, opts = {}) {
    ensureResourceSubscription();
    const animal = opts.animal === true || actor?.isAnimal === true;
    const lanes = activeLanes(actor, 'held', opts)
      .filter(lane => lane.lane === 'weapon' || animal);
    if (opts.payment) mergeLanes(lanes, lanesForPayment(opts.payment, 'held', { animal }));
    if (opts.conditionIds?.length || opts.conditionAmounts?.length) {
      mergeLanes(lanes, lanesForPayment(
        { conditionIds: opts.conditionIds, conditionAmounts: opts.conditionAmounts }, 'held', { animal }));
    }
    if (opts.includeRetained !== false) mergeLanes(lanes, retainedLanes(actor, 'held', opts));
    return lanes.filter(lane => lane.lane === 'weapon' || (animal && lane.surface === 'body'
      && registry.get(lane.conditionId)?.lane === 'weapon'));
  }


  // ── Presentation: lease -> streaks + weapon glow ─────────────────────
  // One owner so every hook (echo, dodge, held swing, movement) presents
  // identically. Weapon lanes glow the held weapon (animals: body trail,
  // already converted to trail lanes by snapshot); trail lanes register
  // movement streaks. Ending/expiring the lease releases both.
  const presentations = new Map(); // lease id -> presentation record
  const actorStreakTokens = new Map(); // actor -> shared renderer token
  let presentationTickRegistered = false;
  let positionVector = null; // THREE.Vector3 scratch for grouped actors

  // Settings Off gates the whole condition presentation (streaks, weapon
  // glow and movement leases), not just the streak renderer.
  function visualsEnabled() {
    const mode = window.MovementStreakRenderer?.getModeSetting?.();
    if (mode) return mode !== 'off';
    try { return window.localStorage?.getItem('hobunji-condition-streaks') !== 'off'; }
    catch (_) { return true; }
  }
  function handleVisualsOff() {
    for (const actor of [...movementActors]) {
      const lease = movementLeases.get(actor);
      movementActors.delete(actor);
      movementLeases.delete(actor);
      if (lease) endLease(lease);
    }
    for (const pres of [...presentations.values()]) releasePresentation(pres.lease);
    return true;
  }

  function actorScene(actor) {
    const active = window.Combat?.deps?.getActiveScene?.();
    if (active) return active;
    // Walk to the scene root: registering the batch under an intermediate
    // actor group would make streaks move with the actor.
    let node = actor?.avatarRef?.group || actor?._banditToolHolder || actor?.mesh || null;
    if (!node) return null;
    while (node.parent) node = node.parent;
    return node.add ? node : null;
  }
  function actorHolder(actor) {
    const deps = window.Combat?.deps;
    if (actor && actor === deps?.player) return deps.toolHolder?.() || null;
    return actor?._banditToolHolder || null;
  }
  function actorPosition(actor, out) {
    const group = actor?.avatarRef?.group || actor?.mesh || actor?.group;
    if (group?.getWorldPosition) {
      // getWorldPosition requires a real Vector3 (setFromMatrixPosition);
      // the renderer's scratch now provides it, but never hand a bare
      // {x,y,z} to it — that throw silently killed grouped-actor streaks.
      let target = out;
      if (typeof out.setFromMatrixPosition !== 'function') {
        if (window.THREE?.Vector3) positionVector ||= new window.THREE.Vector3();
        target = positionVector || out;
      }
      try { group.getWorldPosition(target); }
      catch (_) { out.x = out.y = out.z = NaN; return out; }
      out.x = target.x; out.y = target.y; out.z = target.z;
      if (!Number.isFinite(out.x) || !Number.isFinite(out.z)) {
        out.x = out.y = out.z = NaN; // Non-finite (cliff NaN): emit nothing.
        return out;
      }
      out.y = (Number.isFinite(out.y) ? out.y : 0) + 0.55;
      return out;
    }
    if (!Number.isFinite(Number(actor?.x)) || !Number.isFinite(Number(actor?.y))) {
      out.x = out.y = out.z = NaN;
      return out;
    }
    const tile = Number(window.Combat?.deps?.TILE) || 64;
    out.x = Number(actor.x) / tile;
    out.z = Number(actor.y) / tile;
    out.y = Number.isFinite(Number(actor?.worldY ?? actor?.elevationY))
      ? Number(actor?.worldY ?? actor?.elevationY) : 0.55;
    return out;
  }
  function laneKind(lane) {
    return lane.polarity || registry.get(lane.conditionId)?.polarity || 'buff';
  }
  // Intensity normalization: total paid/active amount maps to a bounded
  // presentation intensity, so 1 point is visible and 50 points is not
  // fifty times as opaque. Lane weights keep their exact proportions.
  function intensityFor(lanes) {
    let total = 0;
    for (const lane of lanes) total += Math.max(0, Number(lane.weight) || 0);
    return Math.min(1, 0.55 + 0.45 * (1 - Math.exp(-total / 12)));
  }
  const MODE_RANK = { move: 1, lunge: 2, roll: 3 };
  // One streak registration per actor, merged across every live lease
  // (movement watcher + dodge + attack + echo). Overlapping leases used to
  // overwrite/unregister each other's emitter, wiping emission; now the
  // merged lanes/mode update in place and only the last release unregisters.
  function syncActorStreak(actor) {
    const merged = new Map();
    let mode = 'move', scene = null, getPosition = null, isPlayer = false;
    for (const pres of presentations.values()) {
      if (pres.actor !== actor || !pres.trailLanes.length) continue;
      for (const lane of pres.trailLanes) {
        const existing = merged.get(lane.conditionId);
        if (!existing || lane.weight > existing.weight) merged.set(lane.conditionId, lane);
      }
      if (MODE_RANK[pres.mode] >= MODE_RANK[mode]) {
        mode = pres.mode; scene = pres.scene || scene;
        getPosition = pres.getPosition || getPosition;
      }
      isPlayer = isPlayer || pres.isPlayer;
      scene = scene || pres.scene;
      getPosition = getPosition || pres.getPosition;
    }
    const token = actorStreakTokens.get(actor);
    if (!merged.size || !scene || !window.MovementStreakRenderer?.register) {
      if (token) {
        window.MovementStreakRenderer?.unregister?.(token);
        actorStreakTokens.delete(actor);
      }
      return null;
    }
    const lanes = [...merged.values()];
    const next = window.MovementStreakRenderer.register(actor, {
      scene, lanes, mode, isPlayer,
      intensity: intensityFor(lanes),
      getPosition: getPosition || (out => actorPosition(actor, out)),
    });
    if (next) actorStreakTokens.set(actor, next);
    return next;
  }
  function releasePresentation(lease) {
    const pres = lease && presentations.get(lease.id);
    if (!pres) return false;
    presentations.delete(lease.id);
    if (pres.glowHandle) window.WeaponGlow?.release?.(pres.glowHandle);
    syncActorStreak(pres.actor); // Other live leases keep emitting.
    return true;
  }
  function ensurePresentationTick() {
    if (presentationTickRegistered) return;
    const scheduler = window.RuntimeFrameScheduler;
    if (!scheduler?.register) return;
    presentationTickRegistered = true;
    scheduler.register('condition-visuals-presentation', () => {
      if (!visualsEnabled()) { handleVisualsOff(); return; }
      window.WeaponGlow?.update?.(performance.now() / 1000);
      pruneLeases(nowMs());
    }, {
      phase: 'pre-render', owner: 'ConditionVisuals',
      description: 'Weapon-glow pulse and condition lease expiry.',
      when: () => presentations.size > 0,
    });
  }
  // opts: { mode:'roll'|'lunge'|'move', holder, scene, getPosition, isPlayer, priority }
  // Re-presenting the same lease refreshes it in place: the streak emitter
  // (distance accumulator, lane phase) and glow request survive, so the
  // 4 Hz movement watcher no longer wipes emission four times a second.
  function present(lease, opts = {}) {
    if (!lease?.actor || !lease.lanes?.length) return null;
    if (!visualsEnabled() || lease.active === false || lease.expiresAtMs <= nowMs(opts)) {
      releasePresentation(lease);
      return null;
    }
    const actor = lease.actor;
    const trailLanes = [], weaponLanes = [];
    for (const lane of lease.lanes) {
      const out = { conditionId: lane.conditionId, color: lane.color,
        kind: laneKind(lane), polarity: laneKind(lane),
        weight: Math.max(0.05, Number(lane.amount) || 1) };
      if (lane.lane === 'weapon' && lane.surface !== 'body') weaponLanes.push(out);
      else trailLanes.push(out);
    }
    let pres = presentations.get(lease.id);
    if (!pres) {
      pres = { lease, actor, trailLanes: [], weaponLanes: [], glowHandle: null, streakToken: null };
      presentations.set(lease.id, pres);
    }
    pres.lease = lease;
    pres.trailLanes = trailLanes;
    pres.weaponLanes = weaponLanes;
    pres.mode = opts.mode || (lease.actionClass === 'dodge' ? 'roll'
      : lease.actionClass === 'movement' ? 'move' : 'lunge');
    pres.scene = opts.scene || actorScene(actor) || pres.scene; // Refresh: actor may have changed scene.
    pres.getPosition = opts.getPosition || pres.getPosition || null;
    pres.isPlayer = opts.isPlayer ?? (actor === window.Combat?.deps?.player);
    if (weaponLanes.length && window.WeaponGlow?.request) {
      const holder = opts.holder || actorHolder(actor);
      if (holder) {
        pres.holder = holder;
        pres.glowHandle = window.WeaponGlow.request(holder, {
          getSources: () => holder.children || [],
          lanes: weaponLanes,
          intensity: intensityFor(weaponLanes),
          // Arbitration among WeaponGlow requests only; a live Counter
          // Shield / charge silhouette on the same weapon suppresses this
          // glow in WeaponGlow itself (see weapon-glow.js).
          priority: opts.priority ?? 60,
          token: `condition-glow:${lease.id}`,
        });
      }
    } else if (pres.glowHandle) {
      window.WeaponGlow?.release?.(pres.glowHandle);
      pres.glowHandle = null;
    }
    pres.streakToken = syncActorStreak(actor);
    if (!pres.streakToken && !pres.glowHandle) {
      presentations.delete(lease.id);
      return null;
    }
    ensurePresentationTick();
    return pres;
  }
  // Snapshot + present in one call for action-start hooks.
  function beginAction(actor, actionClass, opts = {}) {
    const lease = snapshot(actor, actionClass, opts);
    if (lease.lanes.length) present(lease, opts);
    return lease;
  }


  // Regular-movement / lunge streaks: bounded 4 Hz watcher (not per
  // frame). Actors with active trail conditions who are actually moving
  // hold one movement lease refreshed in place; stopping, dying, leaving
  // the roster or Settings Off ends it. Dodge/attack leases are separate
  // and merge into the same per-actor streak registration.
  const movementLeases = new WeakMap();
  const movementActors = new Set(); // Tracked so departed actors are ended.
  let movementWatcherRegistered = false;
  function endMovementLease(actor) {
    const existing = movementLeases.get(actor);
    movementActors.delete(actor);
    movementLeases.delete(actor);
    if (existing) endLease(existing);
  }
  function watchMovement() {
    if (!visualsEnabled()) { handleVisualsOff(); return; }
    const deps = window.Combat?.deps;
    if (!deps?.player) return;
    const actors = new Set([deps.player,
      ...(deps.hostileObjects || []), ...(deps.companionObjects || []),
      ...(deps.animalObjects || [])]);
    for (const actor of [...movementActors]) {
      if (!actors.has(actor)) endMovementLease(actor); // Left the roster/scene.
    }
    for (const actor of actors) {
      if (!actor) continue;
      const existing = movementLeases.get(actor);
      if (!(Number(actor.health ?? 1) > 0)) { endMovementLease(actor); continue; }
      if (actor.dodging) {
        // The dodge lease owns the roll presentation; keep the movement
        // lease alive underneath instead of expiring/recreating it.
        if (existing && !refreshLease(existing, 700)) endMovementLease(actor);
        continue;
      }
      const vx = Number(actor.vx), vy = Number(actor.vy);
      const speed = Number.isFinite(vx) && Number.isFinite(vy) ? Math.hypot(vx, vy) : 0;
      const lunging = !!(actor.lunging || actor._banditLunging);
      if (!lunging && speed < 20) { // ~0.3 tiles/s: standing/idle emits nothing.
        endMovementLease(actor);
        continue;
      }
      const animal = !actor.isBandit && !actor.isTribeHunter && actor !== deps.player
        && !actor.isNpcWalker && !actor.isPlayer;
      const fresh = snapshot(actor, lunging ? 'lunge' : 'movement', { animal, durationMs: 700 });
      const trail = fresh.lanes.filter(lane => lane.lane === 'trail' || lane.surface === 'body');
      if (!trail.length) {
        endLease(fresh);
        endMovementLease(actor);
        continue;
      }
      fresh.lanes = trail;
      let lease = fresh;
      if (existing && existing.active !== false && refreshLease(existing, 700)) {
        // Refresh in place: same lease, same presentation, same emitter —
        // emission state (distance accumulator) is never reset by the watcher.
        existing.lanes = trail;
        existing.actionClass = fresh.actionClass;
        existing.animal = animal;
        endLease(fresh);
        lease = existing;
      }
      movementLeases.set(actor, lease);
      movementActors.add(actor);
      present(lease, { mode: lunging ? 'lunge' : 'move' });
    }
  }
  function ensureMovementWatcher() {
    if (movementWatcherRegistered) return;
    const scheduler = window.RuntimeFrameScheduler;
    if (!scheduler?.register) return;
    movementWatcherRegistered = true;
    scheduler.register('condition-visuals-movement', watchMovement, {
      phase: 'post-game', owner: 'ConditionVisuals', everyMs: 250,
      description: 'Regular-movement condition streak leases (4 Hz).',
      when: () => !!window.Combat?.deps?.player,
    });
  }
  ensureMovementWatcher();
  // Scheduler may load after this module in some pages; retry on first use.
  const _beginAction = beginAction;
  beginAction = function (actor, actionClass, opts = {}) {
    ensureMovementWatcher();
    return _beginAction(actor, actionClass, opts);
  };

  window.ConditionVisuals = Object.freeze({
    describe, isExcluded, ids, EXCLUDED_IDS,
    normalizeActionClass, lanesForPayment, retainConditionIds,
    snapshot, endLease, isLeaseActive, refreshLease, activeLeases,
    subscribePayment, onPayment, heldLanes, present, beginAction, releasePresentation,
    visualsEnabled, handleVisualsOff, _watchMovement: watchMovement,
    ATTACK_CLASSES, TRAIL_CLASSES, MOVE_CLASSES,
    debugSnapshot: () => ({ registered: registry.size, activeLeases: leases.size, presentations: presentations.size, paymentSubscribers: paymentSubscribers.size, resourceSubscribed }),
  });
})();
