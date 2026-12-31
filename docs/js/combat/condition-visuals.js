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

  // [id, lane, category, source, trigger, actionClasses, fallbackColorCss]
  // trigger: 'payment' = only when a payment actually consumed/retained it
  // (spend-through bands, Hyped/Echoed); 'active' = while present on the
  // actor; 'both' = either. Snapshot() reads active state, so a 'payment'
  // lane reaches a lease only via opts.payment / opts.conditionIds /
  // retained held payment — never merely for being present.
  const DEFINITIONS = [
    // Weapon lane: offensive reserves and stack buffs.
    ['hypedStamina', 'weapon', 'offensive', 'affliction', 'both', ['combo', 'attack', 'npcMelee', 'creatureSpecial'], '#fa69b6'],
    ['echoedStamina', 'weapon', 'offensive', 'affliction', 'both', ['quick', 'held', 'attack', 'npcMelee', 'creatureSpecial'], '#c98cff'],
    ['furiousStamina', 'weapon', 'offensive', 'affliction', 'both', ['held', 'creatureSpecial'], '#ec2de8'],
    ['unshackledStamina', 'weapon', 'offensive', 'affliction', 'both', ['combo'], '#a9dff7'],
    ['tempered', 'weapon', 'offensive', 'affliction', 'active', ATTACK_CLASSES, '#e59f48'],
    // Weapon lane: timed offensive debuffs (palette in config.js).
    ['sluggish', 'weapon', 'offensive', 'timed', 'active', ATTACK_CLASSES, '#a3d653'],
    ['enfeebled', 'weapon', 'offensive', 'timed', 'active', ATTACK_CLASSES, '#ef476f'],
    ['startled', 'weapon', 'offensive', 'timed', 'active', ATTACK_CLASSES, '#ffe74c'],
    ['taxed', 'weapon', 'offensive', 'timed', 'active', ATTACK_CLASSES, '#e76f51'],
    // Trail lane: movement reserves/debuffs.
    ['currentStamina', 'trail', 'movement', 'affliction', 'both', ['dodge'], '#48e4ef'],
    ['panickedStamina', 'trail', 'movement', 'affliction', 'both', ['dodge'], '#ff557b'],
    ['weightlessStamina', 'trail', 'movement', 'affliction', 'active', TRAIL_CLASSES, '#b5f6db'],
    ['leadboundStamina', 'trail', 'movement', 'affliction', 'both', TRAIL_CLASSES, '#a29179'],
    ['windblownStamina', 'trail', 'movement', 'affliction', 'active', TRAIL_CLASSES, '#237fbd'],
    ['dementedStamina', 'trail', 'movement', 'affliction', 'both', TRAIL_CLASSES, '#d977ff'],
    ['burningHealth', 'trail', 'movement', 'affliction', 'active', TRAIL_CLASSES, '#ff6a00'],
    ['kindlingHealth', 'trail', 'movement', 'affliction', 'active', TRAIL_CLASSES, '#ffb347'],
    // Trail lane: spend-through Stamina bands — streak only for the action
    // whose payment actually crossed the band.
    ['woundedStamina', 'trail', 'movement', 'affliction', 'payment', TRAIL_CLASSES, '#ff9b2f'],
    ['infectedStamina', 'trail', 'movement', 'affliction', 'payment', TRAIL_CLASSES, '#7ea12f'],
    ['shatteredStamina', 'trail', 'movement', 'affliction', 'payment', TRAIL_CLASSES, '#a66cff'],
    ['frostbittenStamina', 'trail', 'movement', 'affliction', 'payment', TRAIL_CLASSES, '#89ecff'],
    // Trail lane: timed movement debuffs (palette in config.js).
    ['heavy', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, '#b08968'],
    ['disoriented', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, '#64dfdf'],
    ['tarred', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, '#7f5539'],
    ['trembling', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, '#ffd166'],
    ['falseBearing', 'trail', 'movement', 'timed', 'active', TRAIL_CLASSES, '#80ed99'],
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
  for (const [id, lane, category, source, trigger, actionClasses, fallbackCss] of DEFINITIONS) {
    const color = deriveColor(id, source, fallbackCss);
    const name = window.ResourceSystem?.AFFLICTIONS?.[id]?.name
      || window.ResourceSystem?.TIMED_DEBUFFS?.[id]?.name || id;
    registry.set(id, Object.freeze({
      id, name, lane, category, source, trigger,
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
    for (const rawId of payment.conditionIds || []) {
      const id = canonicalId(rawId);
      if (id && !amounts.has(id)) amounts.set(id, null);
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
    const retained = new Set((credit?.conditionIds || []).map(canonicalId));
    // Without an action class, retain every payment-trigger id the payment
    // carries; snapshot() re-filters by the echo's own class.
    const lanes = actionClass
      ? lanesForPayment(payment, actionClass)
      : lanesForPayment(payment, 'attack').concat(
          lanesForPayment(payment, 'dodge'), lanesForPayment(payment, 'held'),
          lanesForPayment(payment, 'combo'), lanesForPayment(payment, 'quick'));
    for (const lane of lanes) retained.add(lane.conditionId);
    const conditionIds = [...retained];
    if (credit && typeof credit === 'object') {
      credit.conditionIds = conditionIds;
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
      else if (Number.isFinite(lane.amount) && (!Number.isFinite(existing.amount) || lane.amount > existing.amount)) {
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
    if (opts.conditionIds?.length) {
      mergeLanes(lanes, lanesForPayment({ conditionIds: opts.conditionIds }, cls, { animal }));
      // Retained ids may name active-trigger conditions (e.g. Tempered on
      // an echo); honor them for this class even if since expired.
      for (const rawId of opts.conditionIds) {
        const entry = describe(rawId);
        if (entry && qualifies(entry, cls) && !lanes.some(lane => lane.conditionId === entry.id)) {
          lanes.push(makeLane(entry, null, animal));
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
    if (opts.conditionIds?.length) {
      mergeLanes(lanes, lanesForPayment({ conditionIds: opts.conditionIds }, 'held', { animal }));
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
  const presentations = new Map(); // lease id -> {streakToken, glowHandle, actor}
  let presentationTickRegistered = false;

  function actorScene(actor) {
    return window.Combat?.deps?.getActiveScene?.() || actor?.avatarRef?.group?.parent
      || actor?._banditToolHolder?.parent || actor?.mesh?.parent || null;
  }
  function actorHolder(actor) {
    const deps = window.Combat?.deps;
    if (actor && actor === deps?.player) return deps.toolHolder?.() || null;
    return actor?._banditToolHolder || null;
  }
  function actorPosition(actor, out) {
    const group = actor?.avatarRef?.group || actor?.mesh || actor?.group;
    if (group?.getWorldPosition) { group.getWorldPosition(out); out.y += 0.55; return out; }
    const tile = Number(window.Combat?.deps?.TILE) || 64;
    out.x = (Number(actor?.x) || 0) / tile;
    out.z = (Number(actor?.y) || 0) / tile;
    out.y = Number(actor?.worldY ?? actor?.elevationY) || 0.55;
    return out;
  }
  function laneKind(lane) {
    const entry = registry.get(lane.conditionId);
    return entry && (entry.category === 'debuff' || entry.source === 'timed') ? 'debuff' : 'buff';
  }
  function releasePresentation(lease) {
    const pres = lease && presentations.get(lease.id);
    if (!pres) return false;
    presentations.delete(lease.id);
    if (pres.streakToken) window.MovementStreakRenderer?.unregister?.(pres.streakToken);
    if (pres.glowHandle) window.WeaponGlow?.release?.(pres.glowHandle);
    return true;
  }
  function ensurePresentationTick() {
    if (presentationTickRegistered) return;
    const scheduler = window.RuntimeFrameScheduler;
    if (!scheduler?.register) return;
    presentationTickRegistered = true;
    scheduler.register('condition-visuals-presentation', () => {
      window.WeaponGlow?.update?.(performance.now() / 1000);
      pruneLeases(nowMs());
    }, {
      phase: 'pre-render', owner: 'ConditionVisuals',
      description: 'Weapon-glow pulse and condition lease expiry.',
      when: () => presentations.size > 0,
    });
  }
  // opts: { mode:'roll'|'lunge'|'move', holder, scene, getPosition, isPlayer, priority }
  function present(lease, opts = {}) {
    if (!lease?.actor || !lease.lanes?.length) return null;
    releasePresentation(lease);
    const actor = lease.actor;
    const trailLanes = [], weaponLanes = [];
    for (const lane of lease.lanes) {
      const out = { conditionId: lane.conditionId, color: lane.color, kind: laneKind(lane),
        weight: Math.max(0.05, Number(lane.amount) || 1) };
      if (lane.lane === 'weapon' && lane.surface !== 'body') weaponLanes.push(out);
      else trailLanes.push(out);
    }
    const pres = { actor, streakToken: null, glowHandle: null };
    if (trailLanes.length && window.MovementStreakRenderer?.register) {
      const scene = opts.scene || actorScene(actor);
      if (scene) pres.streakToken = window.MovementStreakRenderer.register(actor, {
        scene, lanes: trailLanes,
        mode: opts.mode || (lease.actionClass === 'dodge' ? 'roll'
          : lease.actionClass === 'movement' ? 'move' : 'lunge'),
        isPlayer: opts.isPlayer ?? (actor === window.Combat?.deps?.player),
        getPosition: opts.getPosition || (out => actorPosition(actor, out)),
      });
    }
    if (weaponLanes.length && window.WeaponGlow?.request) {
      const holder = opts.holder || actorHolder(actor);
      if (holder) pres.glowHandle = window.WeaponGlow.request(holder, {
        getSources: () => holder.children || [],
        lanes: weaponLanes, priority: opts.priority ?? 60, // Above charge glow (50), below Counter Shield (100).
        token: `condition-glow:${lease.id}`,
      });
    }
    if (!pres.streakToken && !pres.glowHandle) return null;
    presentations.set(lease.id, pres);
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
  // hold a refreshed movement lease; stopping ends it. Dodge/attack
  // leases are separate and take their own presentation.
  const movementLeases = new WeakMap();
  let movementWatcherRegistered = false;
  function watchMovement() {
    if (window.MovementStreakRenderer?.getModeSetting?.() === 'off') return;
    const deps = window.Combat?.deps;
    if (!deps?.player) return;
    const actors = [deps.player, ...(deps.hostileObjects || [])];
    for (const actor of actors) {
      if (!actor || !(Number(actor.health ?? 1) > 0) || actor.dodging) continue;
      const speed = Math.hypot(Number(actor.vx) || 0, Number(actor.vy) || 0);
      const lunging = !!(actor.lunging || actor._banditLunging);
      const existing = movementLeases.get(actor);
      if (!lunging && speed < 20) { // ~0.3 tiles/s: standing/idle emits nothing.
        if (existing) { endLease(existing); movementLeases.delete(actor); }
        continue;
      }
      const animal = !actor.isBandit && !actor.isTribeHunter && actor !== deps.player
        && !actor.isNpcWalker && !actor.isPlayer;
      const lease = snapshot(actor, lunging ? 'lunge' : 'movement', { animal, durationMs: 700 });
      const trail = lease.lanes.filter(lane => lane.lane === 'trail' || lane.surface === 'body');
      if (!trail.length) {
        endLease(lease);
        if (existing) { endLease(existing); movementLeases.delete(actor); }
        continue;
      }
      lease.lanes = trail;
      if (existing) endLease(existing);
      movementLeases.set(actor, lease);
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
    ATTACK_CLASSES, TRAIL_CLASSES, MOVE_CLASSES,
    debugSnapshot: () => ({ registered: registry.size, activeLeases: leases.size, presentations: presentations.size, paymentSubscribers: paymentSubscribers.size, resourceSubscribed }),
  });
})();
