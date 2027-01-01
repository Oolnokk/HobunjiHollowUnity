// Fey Hyped / Echoed Stamina: spending either turns every strike of the attack into two,
// each at double speed. The pair deals the ordinary strike plus a share per point spent
// (ECHO_PER_POINT), split evenly between them; the second is animated and collision-tested
// on its own. Ability modules keep ownership of their swing, mastery and costs.
// The player's windup/strike attacks (attack-commit.js) only spend it with the strike's half
// of the cost, so they need half as much and gain less per point.
(() => {
  'use strict';
  if (window.FeyHypedAttacks) return;

  const credits = new WeakMap(); // Attacker -> enhanced Stamina committed to the next matching offensive weapon action.
  const pendingByActor = new WeakMap(); // Attacker -> prepared Hyped attack awaiting the normal staged action owner.
  const replayingActors = new WeakSet(); // Actors locked to the second swing until the staged action's complete/cancel callback.
  const attacks = new Map(); // Attack serial -> first-hit snapshots retained only through the short second strike.
  const MAX_CREDIT_AGE_MS = 12000; // Covers a slow held-charge windup without allowing a stale payment to buff unrelated combat.
  const MIN_SECOND_S = 0.035; // Legacy instant effects only; authored melee pairs have their own positive cadence.
  const ECHO_LUNGE_SPEED_MUL = 3; // The chase burst takes at most a third of the second strike's approach and is at least three times the primary planned speed.
  const ECHO_PER_POINT = 0.02;
  const SPLIT_ECHO_PER_POINT = 0.015; // Echo strength per Hyped point for a strike-funded attack.
  const TEMPO = 2; // Each of the two strikes takes half the authored time.
  const HYPED_SPENT = new Set(['hypedStamina', 'echoedStamina']);
  const strikeShare = ratio => (1 + ratio) / 2; // What each strike of a pair deals, against one ordinary strike.
  const reservedByActor = new WeakMap(); // Attacker -> prepared attack whose Hyped is paid when its strike starts.
  let serial = 0; // Unique per-attack marker carried through CombatAttackEvents.hit metadata.
  let replayCount = 0; // Count of actual second strike target hits for mobile Pixel Probe.
  let npcReplayCount = 0; // Count of real NPC second attacks that connect with an independently tested target.
  let creatureReplayCount = 0; // Counts accepted secondary impacts from named wild and companion creature specials.
  let lastCreatureEcho = null; // Most recent creature-special replay, cancellation or invalidated target for mobile diagnostics.
  let lastNpcEcho = null; // On-phone diagnostics for NPC double-strike hit, miss, cancellation and stamina spend.
  let lastPlayerPayment = null; // Mobile diagnostics for attempted offensive payments, including insufficient reserves.
  let lastEcho = null; // Last real second-strike result, including cancelled/missed outcomes.
  let bridgeInstalled = false; // True once Combat.beginStagedAction uses the one-time optional feature adapter.

  const numeric = (x, d = 0) => Number.isFinite(Number(x)) ? Number(x) : d;
  const now = () => typeof performance !== 'undefined' ? performance.now() : Date.now();
  const isOffensive = tx => /^(combatCombo|combatQuickAttack|offensiveHeldCharge|offensiveHeldFlurry|combatWeaponAttack|combatNpcMelee|combatCreatureSpecial)$/.test(String(tx?.actionKind || ''))
    || (!tx?.actionKind && /attack|swing|strike|breaker|flurry|jab|stab|heavy/i.test(String(tx?.reason || '')));
  const actorAlive = actor => actor && numeric(actor.health, 1) > 0;

  // A strike-funded attack is timed and prepared before it has spent anything, so it declares here what
  // its strike is expected to take. Nothing is consumed until that payment; a cancel costs no Hyped.
  function reserve(actor, abilityId, expected) {
    if (!actor) return;
    reservedByActor.delete(actor);
    if (expected > 0) credits.set(actor, { used: expected, abilityId, reserved: true, expiresAt: now() + MAX_CREDIT_AGE_MS });
    else credits.delete(actor);
  }

  function onStaminaSpent(actor, payment, transaction = {}) {
    if (!actor || !isOffensive(transaction)) return;
    if (transaction.splitAttack && transaction.hypedDisabled) return; // Windup payments never touch Hyped or its reservation.
    const used = (payment?.consumed || []).reduce((sum, line) =>
      sum + (HYPED_SPENT.has(line.id) ? Math.max(0, numeric(line.rawConsumed)) : 0), 0);
    const abilityId = String(transaction.abilityId || ''); // Prevents a canceled heavy charge from being inherited by an unrelated quick attack.
    const old = credits.get(actor);
    const reuse = (transaction.actionKind === 'offensiveHeldCharge' || (transaction.actionKind === 'combatCreatureSpecial' && transaction.hypedContinuation === true)) && old && old.abilityId === abilityId && old.expiresAt >= now(); // Only a held charge or an explicitly identified special top-up may accumulate an earlier payment.
    const held = window.ResourceSystem?.getHypedReserve?.(actor, transaction.actionKind) || 0;
    if (actor === window.Combat?.deps?.player && (used > 0 || old || held > 0)) lastPlayerPayment = { abilityId, used, remaining: held, cost: numeric(payment?.spent) + numeric(payment?.excess) + numeric(payment?.enhancedPaid) };
    if (transaction.splitAttack) {
      const attack = reservedByActor.get(actor);
      reservedByActor.delete(actor);
      if (attack && attack.context.abilityId === abilityId) { // What the strike really took sets the echo.
        attack.used = used;
        window.ConditionVisuals?.retainConditionIds?.(attack, payment, transaction.actionKind);
      }
      return;
    }
    if (!(used > 0)) { if (!reuse) credits.delete(actor); return; } // A later unfunded attack cannot inherit stale credit.
    const credit = {
      used: used + (reuse ? old.used : 0),
      abilityId, expiresAt: now() + MAX_CREDIT_AGE_MS,
      conditionIds: reuse ? [...(old.conditionIds || [])] : [],
      conditionAmounts: reuse ? (old.conditionAmounts || []).map(line => ({ ...line })) : [],
      actionClass: window.ConditionVisuals?.normalizeActionClass?.(transaction.actionKind),
    };
    window.ConditionVisuals?.retainConditionIds?.(credit, payment, transaction.actionKind);
    credits.set(actor, credit);
  }

  function speedMultiplierForNextAction(actor, abilityId) {
    const credit = actor && credits.get(actor); // Enhanced payment is committed before each authored ability computes its stage timings.
    if (!credit || credit.expiresAt < now() || !(credit.used > 0)) return 1;
    if (credit.abilityId && credit.abilityId !== abilityId) return 1;
    credit.primaryAccelerated = true; // The first and second attack share the same temporal scaling.
    return TEMPO;
  }

  function clearCredit(actor, abilityId = null) {
    const credit = actor && credits.get(actor);
    if (!credit || (abilityId && credit.abilityId && abilityId !== credit.abilityId)) return false;
    credits.delete(actor);
    return true;
  }

  function claimNpcMelee(actor) {
    const paid = actor && credits.get(actor); // Consumes only the NPC's own eligible stamina transaction, never the player's pending attack.
    if (!actor || actor === window.Combat?.deps?.player || !paid || paid.abilityId !== 'npcMelee' || paid.expiresAt < now()) return null;
    credits.delete(actor); // This one payment funds both stages of exactly one NPC melee action.
    return Object.freeze({ used: paid.used, ratio: paid.used * ECHO_PER_POINT, share: strikeShare(paid.used * ECHO_PER_POINT), tempo: TEMPO, conditionIds: paid.conditionIds || [], conditionAmounts: paid.conditionAmounts || [] });
  }

  function claimCreatureSpecial(actor) {
    const paid = actor && credits.get(actor); // Each wild/companion attack claims only its own recently paid special, never the player's staged weapon attack.
    if (!actor || actor === window.Combat?.deps?.player || !paid || paid.abilityId !== 'creatureSpecial' || paid.expiresAt < now()) return null;
    credits.delete(actor); // The original plus one replay share this single ResourceSystem payment.
    return Object.freeze({ used: paid.used, ratio: paid.used * ECHO_PER_POINT, share: strikeShare(paid.used * ECHO_PER_POINT), tempo: TEMPO, conditionIds: paid.conditionIds || [], conditionAmounts: paid.conditionAmounts || [] });
  }

  function creatureEffectRatio(actor) {
    const echo = actor?._animalAttack?.hyped; // The original attack deals its full authored effect; only a committed second stage is reduced.
    return echo ? Math.max(0, numeric(echo.share, strikeShare(numeric(echo.ratio)))) : 1;
  }

  function creatureDamagePayload(actor, damage, knockback, opts = {}) {
    const hyped = actor?._animalAttack?.hyped;
    if (!hyped) return null; // Ordinary attack: no maps or extra objects allocated in the hot path.
    const ratio = creatureEffectRatio(actor); // Both stages of a doubled special deal the same split share.
    const source = opts || {};
    const scaleMap = map => map && Object.fromEntries(Object.entries(map).map(([key, value]) => [key, Math.max(0, numeric(value)) * ratio]));
    return {
      damage: Math.max(0, numeric(damage)) * ratio,
      knockback: Math.max(0, numeric(knockback)) * ratio,
      opts: {
        ...source,
        afflictionBonuses: scaleMap(source.afflictionBonuses),
        fixedAfflictionBuildup: scaleMap(source.fixedAfflictionBuildup),
        feyHypedShare: ratio,
        ...(hyped.phase === 1 ? { feyHypedReplay: true } : {}), // The second physical creature special never creates another credit or replays a third time.
      },
    };
  }

  function noteCreatureEcho(actor, status, specialId, hype, hits = 0) {
    lastCreatureEcho = { actor: actor?.name || actor?.creatureKey || actor?.id || 'creature',
      status, specialId, used: hype?.used || 0, ratio: hype?.ratio || 0, hits };
    if (status === 'finished') creatureReplayCount += hits;
  }

  const scaleBy = (map, ratio) => window.CombatAttackEvents?.scaleAfflictions?.(map, ratio)
    || Object.fromEntries(Object.entries(map || {}).map(([id, value]) => [id, numeric(value) * ratio]));

  function npcDamagePayload(actor, target, damage, knockback, opts = {}) {
    const sequence = actor?._feyHypedNpcSequence; // Only NPCs whose actual staged attack spent Hyped take this path.
    if (!sequence) return null;
    const split = source => {
      const base = source.opts || {};
      return {
        damage: Math.max(0, numeric(source.damage)) * sequence.share,
        knockback: Math.max(0, numeric(source.knockback)) * sequence.share,
        opts: {
          ...base,
          afflictionBonuses: scaleBy(base.afflictionBonuses, sequence.share),
          fixedAfflictionBuildup: scaleBy(base.fixedAfflictionBuildup, sequence.share),
          feyHypedShare: sequence.share,
        },
      };
    };
    if (!sequence.echo) {
      const first = split({ damage, knockback, opts });
      sequence.firstHits.set(target, { target, damage, knockback, opts: {
        ...opts,
        afflictionBonuses: { ...(opts.afflictionBonuses || {}) },
        fixedAfflictionBuildup: { ...(opts.fixedAfflictionBuildup || {}) },
      } }); // Snapshot the committed mastery/quick/weapon modifiers before the second independently collision-tested strike.
      return first;
    }
    const second = split(sequence.firstHits.get(target) || { damage, knockback, opts });
    sequence.echoHits++;
    npcReplayCount++;
    Object.assign(second.opts, {
      feyHypedReplay: true, feyHypedRatio: sequence.share, // Secondary strikes never spend more Stamina or manufacture an additional pair.
      ...(second.opts.enchantmentSlot === 'tap1' ? { heavy: false, perkHeavy: false, appliesDeathMark: false, consumeHealthVulnerability: false, deathMarkSetupReplay: true } : {}),
    });
    return second;
  }

  function beginNpcMelee(actor, opts, payment) {
    const combat = window.Combat;
    if (!payment || typeof combat?.beginStagedAction !== 'function') return combat?.beginStagedAction?.(opts);
    const activeArea = actor.areaId; // A removed/repositioned NPC cannot land a second swing in a later map.
    const intendedTarget = opts.feyHypedNpcTarget; // Same committed NPC target; the independent second cone must not hit an actor moved to another area.
    const sequence = { ratio: payment.ratio, share: payment.share ?? (1 + payment.ratio) / 2, used: payment.used, echo: false, echoHits: 0, firstHits: new Map() };
    const ownedOutcome = !opts.data?.attackOutcome ? window.ResourceSystem?.createAttackOutcome?.(actor, intendedTarget || opts.data?.intendedTarget) : null; // A single NPC attack and its echo publish one receipt.
    if (ownedOutcome) opts = { ...opts, data: { ...(opts.data || {}), attackOutcome: ownedOutcome } };
    const finishOutcome = cancelled => { if (ownedOutcome) window.ResourceSystem?.finishAttackOutcome?.(ownedOutcome, cancelled && !ownedOutcome.contact); };
    const originalStrike = opts.onStrike, originalComplete = opts.onComplete, originalCancel = opts.onCancel;
    const npcLive = () => numeric(actor.health, 1) > 0 && (!activeArea || actor.areaId === activeArea)
      && actor._feyHypedNpcSequence === sequence;
    const clean = () => {
      window.ConditionVisuals?.endLease?.(sequence.conditionLease); sequence.conditionLease = null;
      if (actor._feyHypedNpcSequence === sequence) delete actor._feyHypedNpcSequence;
      sequence.firstHits.clear(); // Avoid keeping the previous duel target alive via a completed strike.
    };
    actor._feyHypedNpcSequence = sequence; // Existing NPC damage authority consults it only during this attack's two staged strikes.
    const pairedCadence = !!opts.feyHypedNpcMotion; // Physical combo, quick and Flurry share the exact pair budget.
    const duration = {
      windupS: Math.max(pairedCadence ? 0 : 0.001, numeric(opts.windupS) / payment.tempo),
      strikeS: Math.max(pairedCadence ? 0 : 0.001, numeric(opts.strikeS) / payment.tempo),
      recoverS: Math.max(0, numeric(opts.recoverS) / payment.tempo),
    }; // The NPC's current SharedAttackPose timeline and its subsequent copy both run at twice the authored speed.
    const firstOpts = {
      ...opts, ...duration,
      onComplete: first => {
        if (!npcLive()) {
          clean();
          finishOutcome(true);
          originalComplete?.(first);
          lastNpcEcho = { used: payment.used, skipped: 'actor died, left area or changed attack' };
          return;
        }
        sequence.echo = true; // Original onStrike still owns independent real-time NPC meleeHit and conditional bonuses.
        sequence.conditionLease = window.ConditionVisuals?.beginAction?.(actor, 'npcMelee', { conditionIds: payment.conditionIds, conditionAmounts: payment.conditionAmounts, durationMs: (duration.windupS + duration.strikeS + duration.recoverS) * 1000 }); // Extra strike weapon glow.
        sequence.echoHits = 0;
        actor.telegraphState = 'windup';
        const timing = pairedCadence ? echoTiming(first, 1, true) : null;
        const motion = timing ? echoMotion({firstAction:first, ...timing, pairedCadence:true, ratio:sequence.share, ...opts.feyHypedNpcMotion}) : null;
        if (!pairedCadence) opts.onFeyHypedNpcEchoStart?.(sequence.ratio); // The original NPC lunge owner may add a new, scaled and swept movement impulse for the second physical strike.
        const second = combat.beginStagedAction({
          ...opts, ...duration,
          ...(timing ? {windupS: Math.max(0, duration.windupS - timing.savedWindupS), strikeS: duration.strikeS, recoverS: timing.echoRecoveryS, approach: motion.approach,
            onUpdate: stage => { if (!npcLive() || combat.isStaggered?.(actor)) stage.cancel(); }} : {}),
          data: { ...(opts.data || {}), feyHypedNpcEcho: true },
          onStrike: stage => { if (npcLive() && (!intendedTarget || (numeric(intendedTarget.health) > 0 && (!activeArea || !intendedTarget.areaId || intendedTarget.areaId === activeArea)))) originalStrike?.(stage); }, // Unloaded/dead targets cannot be damaged by a stale echo.
          onComplete: stage => {
            const hits = sequence.echoHits;
            clean();
            finishOutcome(false);
            originalComplete?.(stage); // Cooldown, combo chaining and authored swing settle happen only after the second stage.
            lastNpcEcho = { used: payment.used, ratio: payment.ratio, hits, ...motion?.snapshot(), ability: opts.data?.voiceAbilityId || opts.data?.comboId || 'npcMelee' };
          },
          onCancel: stage => {
            if (motion?.accepted()) opts.feyHypedNpcMotion.cancel?.();
            clean();
            finishOutcome(true);
            originalCancel?.(stage);
            lastNpcEcho = { used: payment.used, cancelled: true };
          },
        });
        if (timing) second.strikeAtS = timing.lead; // Same actual impact phase as the primary, including early-contact savings.
        actor._banditAction = second; // EnemyWeaponStances/SharedAttackPose remain the single pose and animation owner.
        if (actor._banditSwingWindupCurve) actor._banditSwingWindupCurve.action = second; // A charged NPC repeats its existing partial-windup curve on the second strike.
      },
      onCancel: stage => {
        clean();
        finishOutcome(true);
        originalCancel?.(stage); // No phantom hit if the NPC is staggered or its first stage is canceled.
        lastNpcEcho = { used: payment.used, cancelled: true };
      },
    };
    const first = combat.beginStagedAction(firstOpts);
    if (first?.cancelled) { clean(); finishOutcome(true); }
    return first;
  }

  function prepare(context) {
    const actor = context?.attacker;
    if (!actor || actor !== window.Combat?.deps?.player) return; // NPC/animal attacks use their explicit claim paths.
    const carried = context.metadata?.feyHypedCarry; // Later strikes of a multi-strike attack share the one payment.
    const credit = carried ? { ...carried, abilityId: context.abilityId, primaryAccelerated: true, expiresAt: now() } : actor && credits.get(actor);
    if (!credit || (!carried && credit.expiresAt < now())) return;
    if (credit.abilityId && context.abilityId && credit.abilityId !== context.abilityId) return;
    if (!(context?.rangePx > 0) || !(context?.halfConeRad > 0)) return; // Only melee weapon actions use this staged melee executor.
    if (!carried) credits.delete(actor); // One paid action doubles only its own strikes, never free future attacks.
    const previousPending = pendingByActor.get(actor); // A discarded prepare cannot attach to the new action or retain its target ledger.
    if (previousPending) attacks.delete(previousPending.id);
    for (const [id, previous] of attacks) {
      if (now() - previous.createdAt > MAX_CREDIT_AGE_MS) attacks.delete(id); // A canceled pre-stage attack cannot leave strong target refs behind forever.
    }
    const attack = {
      id: ++serial, actor, context, used: credit.used, primaryAccelerated: credit.primaryAccelerated === true,
      conditionIds: credit.conditionIds || [], conditionAmounts: credit.conditionAmounts || [], actionClass: credit.actionClass || null,
      createdAt: now(), firstHits: new Map(),
      presentation: null, bound: false, cancelled: false, area: window.Combat?.deps?.getCurrentArea?.() || actor.areaId,
    };
    context.metadata ||= {};
    context.metadata.comboEffectLedger ||= new WeakMap(); // Only a paid echo needs fractional rounding even for a single-hit ability.
    context.metadata.comboIgnitionReceipt ||= {};
    context.metadata.feyHypedUsed = attack.used;
    attack.perPoint = credit.reserved ? SPLIT_ECHO_PER_POINT : credit.perPoint ?? ECHO_PER_POINT;
    if (credit.reserved) reservedByActor.set(actor, attack);
    attack.share = credit.share ?? strikeShare(attack.used * attack.perPoint);
    context.metadata.feyHypedCarry = { used: attack.used, perPoint: attack.perPoint, share: attack.share, conditionIds: attack.conditionIds, conditionAmounts: attack.conditionAmounts, actionClass: attack.actionClass };
    context.metadata.feyHypedShare = attack.share;
    context.modifiers ||= { damage: 1, footingDamage: 1, affliction: 1, knockback: 1, lunge: 1 };
    for (const key of ['damage', 'knockback', 'affliction']) context.modifiers[key] *= attack.share; // Footing follows damage, so it is not scaled twice.
    context.metadata.feyHypedId = attack.id;
    pendingByActor.set(actor, attack);
    attacks.set(attack.id, attack);
  }

  function onHit(event) {
    const id = numeric(event?.metadata?.feyHypedId);
    const attack = attacks.get(id);
    if (!attack || attack.cancelled || !event?.target || event.metadata?.feyHypedReplay) return;
    attack.firstHits.set(event.target, event); // Keeps target-specific quick bonuses rather than applying one victim's extra afflictions to everyone.
  }

  function attackValid(attack, deps) {
    return !attack.cancelled && actorAlive(attack.actor) && deps?.player === attack.actor
      && !attack.actor._downed && !attack.actor.prone
      && (!attack.context.metadata?.mounted || window.Mounts?.rideState === 'mounted')
      && !!deps && (!attack.area || deps.getCurrentArea?.() === attack.area)
      && (!deps.currentWeaponKey || deps.currentWeaponKey() === attack.context.weaponKey)
      && (attack.context.metadata?.comboChoiceSignature == null || (
        (!deps.getHeldMode || deps.getHeldMode() === 'tool') && (!deps.getActiveTool || deps.getActiveTool() === 'weapon')
        && !window.PlayerDowned?.isDowned?.() && !window.Combat?.isStaggered?.(attack.actor)
        && (window.Combat?.loadout?.getComboManeuvers?.(attack.context.weaponKey) || []).join('|') === attack.context.metadata.comboChoiceSignature
        && !window.Combat?.loadout?.isMounted?.()));
  }

  function replayTarget(attack, target, deps, ratio) {
    const first = attack.firstHits.get(target);
    const mods = first?.modifiers || attack.context.modifiers || {};
    const committedDamage = Number(first?.metadata?.feyPrimaryDamage); // Optional actual first-hit raw damage, after mastery, finisher and mount multipliers.
    const committedKnockback = Number(first?.metadata?.feyPrimaryKnockback); // Optional fully multiplied first-hit knockback.
    const baseDamage = Number.isFinite(committedDamage)
      ? Math.max(0, committedDamage)
      : Math.max(0, numeric(first?.damage, numeric(attack.context.damage)) * numeric(mods.damage, 1));
    const baseKnockback = Number.isFinite(committedKnockback)
      ? Math.max(0, committedKnockback)
      : Math.max(0, numeric(attack.context.knockbackPxS) * numeric(mods.knockback, 1));
    const damage = baseDamage; // The first strike was already scaled to its half; the second matches it.
    const knockback = baseKnockback;
    const rawAfflictions = first?.afflictionBonuses || attack.context.afflictionBonuses;
    const afflictionRatio = first ? 1 : numeric(mods.affliction, 1); // Both already carry the split share.
    const afflictions = scaleBy(rawAfflictions, afflictionRatio);
    const previousKnockback = attack.onEchoHit ? target._knockbackCollisionImpact : null;
    const hitX = target.x, hitY = target.y; // Independent echo's displacement.
    const healthBefore = Number(target.health); // Damage-derived enchantments receive only accepted post-mitigation damage.
    const applied = deps.damageCreature(target, damage, numeric(attack.actor.x), numeric(attack.actor.y), knockback, {
      attacker: attack.actor, // Explicit replay owner for damage and collision attribution.
      abilityId: attack.context.abilityId,
      tag: deps.currentWeaponDamageType?.() || 'sharp',
      heavy: !!attack.context.fullCharge, // Combo echoes never consume heavy-attack vulnerability or Death Marks.
      deathMarkSetupReplay: !!attack.context.comboFinisher, // A repeated setup strike is still not an offensive held attack, and does not grant a second mark.
      afflictionBonuses: afflictions,
      footingDamageMultiplier: numeric(mods.footingDamage, 1) * numeric(attack.context.metadata?.comboFootingScale, 1), // Damage already carries the split share.
      feyHypedReplay: true, // Never creates another Hyped credit, mastery payout or recursive attack.
    });
    if (applied === false) return false; // A real rejected melee/iframes block must also suppress its secondary Fey procs.
    const enchantments = window.EnchantmentSystem;
    if (enchantments?.applyHypedEchoHit) enchantments.applyHypedEchoHit(first || attack.context, target, Math.max(0, healthBefore - Number(target.health)) || 0, ratio);
    else for (const id of ['feyDementedStamina', 'feyPanickedStamina', 'feyTurnabout']) {
      if (window.EnchantmentSystem?.hasBase?.(id, attack.context.weaponKey)) {
        window.FeyIllusions?.apply?.(id, target, {
          weaponKey: attack.context.weaponKey, attacker: attack.actor, effectMultiplier: ratio*(window.EnchantmentSystem?.levelMultiplier?.(attack.context.weaponKey,id)||1)*(attack.context.metadata?.comboEffectScale ?? 1),
        }); // Secondary illusion buildup and the 50% turning chance both scale by the echo's power.
      }
    }
    if (first?.feyEchoBonus) first.feyEchoBonus(); // Repeat the first strike's resolved mastery.
    else if (!first) window.CombatProgression?.applyContactBonuses?.({
      ...attack.context, target, metadata: { ...attack.context.metadata, feyHypedReplay: true },
    }, true); // An independently intersected target receives its own contact mastery, without replaying other hit listeners.
    attack.onEchoTarget?.(target);
    attack.onEchoHit?.(target, window.Combat?.comboData?.landedKnockbackDistance?.(target, previousKnockback, hitX, hitY) || 0);
    replayCount++;
    return true;
  }

  // One timing and pursuit policy for both player and NPC physical echoes.
  function echoTiming(firstAction, tempoDivisor, pairedCadence) {
    const authoredLead = Math.max(0, numeric(firstAction?.strikeAtS ?? firstAction?.windupS) / tempoDivisor);
    const savedWindupS = pairedCadence ? Math.min(numeric(firstAction?.windupS) / tempoDivisor, Math.max(0, numeric(firstAction?.approach?.getEarlyContactSavingsS?.()) / tempoDivisor)) : 0; // Repeat the actual shortened windup, preserving the authored strike and recovery.
    const primaryDuration = numeric(firstAction?.totalS, 0.22) / tempoDivisor - savedWindupS;
    const duration = pairedCadence && primaryDuration > 0 ? primaryDuration : Math.max(MIN_SECOND_S, primaryDuration); // No generic minimum can stretch a paid melee pair.
    const lead = Math.min(duration, Math.max(0, authoredLead - savedWindupS));
    const echoRecoveryS = pairedCadence ? Math.min(Math.max(0, duration - lead), Math.max(0, numeric(firstAction?.recoverS) / tempoDivisor)) : 0; // Keep the original half-recovery distinct from the physical strike.
    return { duration, lead, savedWindupS, echoRecoveryS };
  }

  function echoMotion({firstAction, duration, lead, pairedCadence, authoredPrimaryPx, ratio, getPursuitPx, canLaunch, start, ready}) {
    const authoredEchoPx = authoredPrimaryPx * Math.max(0, 2 * ratio - 1);
    const primaryLungeS = Math.max(1e-6, numeric(firstAction?.approach?.lungeS, lead) || lead);
    const primarySpeed = Math.max(authoredPrimaryPx / primaryLungeS, numeric(firstAction?.approach?.getLungeSpeedPxS?.()));
    let pursuitPx = Math.max(0, numeric(getPursuitPx?.())), distance = authoredEchoPx + pursuitPx;
    const travelBudget = pairedCadence ? Math.min(lead / ECHO_LUNGE_SPEED_MUL, primarySpeed > 0 ? distance / (primarySpeed * ECHO_LUNGE_SPEED_MUL) : lead) : getPursuitPx ? lead : duration;
    const launchAtS = Math.max(0, lead - travelBudget);
    let travelS = 0, accepted = false, attempted = false, elapsedS = 0;
    function launch(remainingS) {
      if (attempted) return;
      attempted = true;
      pursuitPx = Math.max(0, numeric(getPursuitPx?.()));
      distance = authoredEchoPx + pursuitPx;
      if (!(distance > 0) || !(travelBudget > 0) || !canLaunch()) return;
      travelS = pairedCadence ? Math.min(travelBudget, primarySpeed > 0 ? distance / (primarySpeed * ECHO_LUNGE_SPEED_MUL) : travelBudget, Math.max(1e-6, remainingS)) : travelBudget;
      accepted = start(distance, travelS, pursuitPx);
    }
    if (!pairedCadence) launch(duration);
    const approach = pairedCadence && distance > 0 && travelBudget > 0 ? {
      atS: lead, lungeS: lead, overlapped: () => true, elapsedS: () => elapsedS,
      tick(staged) { elapsedS = Math.min(lead, staged.t); if (staged.t + 1e-7 >= launchAtS) launch(lead - staged.t); },
      ready: () => !accepted || ready(),
    } : null;
    return { approach, accepted: () => accepted, distance: () => distance,
      snapshot: () => ({ travelS, echoLungeAccepted: accepted, echoPursuitPx: pursuitPx, primaryLungeSpeedPxS: primarySpeed, echoLungeSpeedPxS: travelS > 0 ? distance / travelS : 0 }) };
  }

  function beginEcho(attack, firstAction, nativeStaged, continuation = null, cancelContinuation = null) {
    const combat = window.Combat, deps = combat?.deps;
    if (!attackValid(attack, deps)) {
      attacks.delete(attack.id);
      lastEcho = { id: attack.id, skipped: 'cancelled, weapon changed or area changed' };
      cancelContinuation?.(firstAction);
      return;
    }
    if (!(attack.used > 0)) { // A reservation whose strike could not spend Hyped after all.
      attacks.delete(attack.id);
      lastEcho = { id: attack.id, skipped: 'strike spent no Hyped Stamina' };
      continuation?.(firstAction);
      return;
    }
    const context = attack.context;
    const ratio = attack.share; // Uncapped: the second strike matches the first.
    const tempoDivisor = attack.primaryAccelerated ? 1 : 2; // The second impact must align with the same authored strike phase as the first.
    const pairedCadence = attack.pairedCadence === true; // Combos, quick attacks and Flurry own an explicitly timed two-hit action.
    const { duration, lead, savedWindupS, echoRecoveryS } = echoTiming(firstAction, tempoDivisor, pairedCadence);
    const last = attack.presentation;
    replayingActors.add(attack.actor); // A consecutive double-speed second strike keeps the original player input locked until its recovery completes.
    const visual = last?.options || {
      anim: context.abilityId === 'chargedBreaker' ? 'sweep' : 'thrust',
      pose: window.AttackPoseTemplates?.poseFor?.(context.abilityId === 'chargedBreaker' ? 'hatchet_swing' : 'pickshovel_swing'),
      windupFrac: duration > 0 ? lead / duration : 0.5, strikeFrac: 1,
      coneRangePx: context.rangePx, coneHalfConeRad: context.halfConeRad,
      coneAngle: numeric(context.metadata?.attackAngle, numeric(attack.actor.angle)),
    };
    const authoredVisualS = numeric(last?.duration, (duration + savedWindupS) * tempoDivisor) / tempoDivisor;
    const visualDuration = Math.max(pairedCadence ? 1e-6 : MIN_SECOND_S, authoredVisualS - savedWindupS); // Remove only discarded windup; preserve strike, hold and return.
    attack.conditionLease = window.ConditionVisuals?.beginAction?.(attack.actor, attack.actionClass || 'attack', { conditionIds: attack.conditionIds, conditionAmounts: attack.conditionAmounts, durationMs: visualDuration * 1000 }); // Hyped/echoed outline glow for the whole extra strike.
    deps.triggerWeaponSwingVisual?.(visualDuration, {
      ...visual,
      ...(savedWindupS > 0 ? { windupFrac: Math.max(0, authoredVisualS * numeric(visual.windupFrac) - savedWindupS) / visualDuration,
        strikeFrac: Math.max(0, authoredVisualS * numeric(visual.strikeFrac, 1) - savedWindupS) / visualDuration } : {}),
      holdS: Math.max(0, numeric(visual.holdS)) / tempoDivisor,
      coneAngle: numeric(context.metadata?.attackAngle, numeric(attack.actor.angle)),
      afflictions: window.CombatAttackEvents?.scaleAfflictions?.(context.afflictionBonuses, context.modifiers?.affliction || 1) || {},
    }); // Same authored pose, duration halved: a visibly complete second attack at 2x speed.
    const comboEcho = typeof attack.getEchoPursuitPx === 'function'; // The same chase receipts are supplied by all committed melee pair owners.
    const authoredPrimaryPx = Math.max(0, numeric(context.lungePx) * (comboEcho ? (context.modifiers?.lunge ?? 1) : 1));
    const motion = echoMotion({
      firstAction, duration, lead, pairedCadence, authoredPrimaryPx, ratio,
      getPursuitPx: attack.getEchoPursuitPx,
      canLaunch: () => attackValid(attack, combat.deps) && !attack.actor.lunging,
      start: (distance, travelS, pursuitPx) => typeof deps.beginCombatLunge === 'function' && deps.beginCombatLunge(distance, travelS, 0, {
        rangePx: context.rangePx, halfConeRad: context.halfConeRad,
        ...(pursuitPx > 0 ? {comboPursuit:true, comboPursuitPx:pursuitPx, comboPursuitContacts:attack.getEchoPursuitContacts?.()} : {}),
      }) !== false,
      ready: () => !attack.actor.lunging || attack.actor._lungeContact === true,
    });
    const pairedApproach = motion.approach;

    nativeStaged.call(combat, {
      playerAttackTiming: true,
      useVisualRecovery: !pairedCadence, // The exact primary half-budget includes its recovery; the echo must not acquire another cosmetic gate.
      windupS: lead, strikeS: Math.max(0, duration - lead - echoRecoveryS), recoverS: echoRecoveryS,
      ...(pairedApproach ? { approach: pairedApproach } : {}),
      ...(pairedCadence ? { onUpdate: action => { if (!attackValid(attack, combat.deps) || combat.isStaggered?.(attack.actor)) action.cancel(); } } : {}),
      data: { feyHypedReplay: true, attacker: attack.actor, // Audible second physical strike.
        ...(firstAction?.data?.attackOutcome ? {attackOutcome:firstAction.data.attackOutcome} : {}),
        ...(firstAction?.data?.vaultComboCommitment ? {vaultComboCommitment:firstAction.data.vaultComboCommitment} : {}), // Echo belongs to the same paid dive.
        meleeThreat: combat.playerMeleeThreat?.(context.rangePx, context.halfConeRad, {
          yaw: numeric(context.metadata?.attackAngle, numeric(attack.actor.angle)), lungePx: comboEcho ? motion.distance() : 0, source: 'Hyped second strike',
        }) },
      onStrike: () => {
        if (!attackValid(attack, combat.deps) || typeof deps.damageCreature !== 'function') return;
        let hits = 0; // Counts real target intersections of this second swing, not copies of the first hit list.
        const aim = context.isFlurry ? deps.getPlayerMeleeAimDirection?.() : null; // Match the original Flurry sweep's camera-relative aim.
        const yaw = pairedCadence ? (Number.isFinite(aim?.x) && Number.isFinite(aim?.z) && Math.hypot(aim.x, aim.z) > 1e-6 ? Math.atan2(aim.z, aim.x) : numeric(attack.actor.angle)) + numeric(context.metadata?.feyEchoYawOffset) : numeric(context.metadata?.attackAngle, numeric(attack.actor.angle));
        const opts = {rangePx:context.rangePx,halfConeRad:context.halfConeRad,yaw,pitch:deps.getPlayerMeleeAimPitch?.() || 0};
        const strikeNow = now();
        let probe = null;
        for (const target of deps.hostileObjects || []) {
          if (!target || numeric(target.health) <= 0 || target._denHidden || (attack.area && target.areaId !== attack.area)) continue;
          if (numeric(target.invulnUntil) > strikeNow) continue;
          probe ||= combat.createMeleeStrikeProbe?.(attack.actor,opts) || (victim => combat.meleeHit?.(attack.actor,victim,opts));
          if (!probe(target)) continue;
          if (replayTarget(attack, target, deps, ratio)) hits++; // Counts only a second impact admitted by the real damage authority.
        }
        if (comboEcho && motion.accepted() && hits > 0) window.PlayerLunge?.confirmEnemyHit?.(); // A real echo hit renews the aerial window for the next paid combo impact.
        lastEcho = { at: Date.now(), id: attack.id, used: attack.used, ratio, hits, duration, ...motion.snapshot(), abilityId: context.abilityId };
      },
      onComplete: () => {
        window.ConditionVisuals?.endLease?.(attack.conditionLease); attack.conditionLease = null;
        replayingActors.delete(attack.actor);
        attacks.delete(attack.id);
        continuation?.(firstAction); // A committed multi-impact combo may resume only after the echo releases its visual and movement.
      },
      onCancel: staged => {
        window.ConditionVisuals?.endLease?.(attack.conditionLease); attack.conditionLease = null;
        if (pairedCadence && motion.accepted() && combat.deps?.player === attack.actor && attack.actor.lunging) deps.cancelCombatLunge?.();
        replayingActors.delete(attack.actor);
        attacks.delete(attack.id);
        lastEcho = { id: attack.id, cancelled: true, abilityId: context.abilityId };
        cancelContinuation?.(staged || firstAction);
      },
    });
  }

  function installCombatBridge() {
    const combat = window.Combat;
    if (!combat || typeof combat.beginStagedAction !== 'function') return false;
    if (combat.beginStagedAction.__feyHypedStageBridge) { bridgeInstalled = true; return true; }
    const nativeStaged = combat.beginStagedAction; // Original stage timing, cancellation and action locks remain authoritative.
    const wrappedStaged = function hypedAwareStagedAction(opts = {}) {
      const actor = combat.deps?.player;
      const attack = actor && pendingByActor.get(actor);
      if (attack && now() - attack.createdAt > 1200) { // Never attach a stale Hyped cost to an unrelated staged attack.
        pendingByActor.delete(actor);
        attacks.delete(attack.id);
        lastEcho = { id: attack.id, skipped: 'prepared stage expired' };
        return nativeStaged.call(this, opts);
      }
      if (!attack || opts?.data?.isBandit || opts?.data?.feyHypedReplay || opts?.data?.hookThrow || (opts?.data?.attacker && opts.data.attacker !== actor) || (opts.attackContext && opts.attackContext !== attack.context)) return nativeStaged.call(this, opts); // Never attach a paid echo to another actor or context.
      pendingByActor.delete(actor); // Binds exactly the first matching stage after CombatAttackEvents.prepare.
      attack.bound = true;
      attack.pairedCadence = opts.deferCompletionThroughEcho === true; // Explicit opt-in to the primary half-budget.
      attack.getEchoPursuitPx = opts.getFeyHypedPursuitPx;
      attack.getEchoPursuitContacts = opts.getFeyHypedPursuitContacts; // Physical recipients constrain the echo's own travel prediction.
      attack.onEchoTarget = opts.onFeyHypedEchoTarget; // Optional per-target bonus repeat for the second strike.
      attack.onEchoHit = opts.onFeyHypedEchoHit; // Optional combo contact receipt, never exposed through public hit event metadata.
      const originalComplete = opts.onComplete, originalCancel = opts.onCancel;
      return nativeStaged.call(this, {
        ...opts,
        onComplete: staged => {
          if (!opts.deferCompletionThroughEcho) originalComplete?.(staged); // Existing single-impact abilities keep their established completion order.
          if (staged.cancelled) { attacks.delete(attack.id); return; }
          beginEcho(attack, staged, nativeStaged, opts.deferCompletionThroughEcho ? originalComplete : null, opts.deferCompletionThroughEcho ? originalCancel : null);
        },
        onCancel: staged => {
          attack.cancelled = true;
          attacks.delete(attack.id); // A stagger, death, or action lock cancels both swings without free damage.
          originalCancel?.(staged);
        },
      });
    };
    wrappedStaged.__feyHypedStageBridge = true;
    combat.beginStagedAction = wrappedStaged;
    if (typeof combat.init === 'function') {
      const nativeInit = combat.init;
      combat.init = function feyHypedInit(deps) {
        if (deps && typeof deps.triggerWeaponSwingVisual === 'function' && !deps.triggerWeaponSwingVisual.__feyHypedVisualBridge) {
          const nativeVisual = deps.triggerWeaponSwingVisual; // Captures only the normal authored pose for the next Hyped first swing.
          const wrappedVisual = function feyHypedVisual(duration, options) {
            const pending = pendingByActor.get(deps.player);
            if (pending && !pending.presentation) pending.presentation = { duration, options: { ...(options || {}) } };
            return nativeVisual.apply(this, arguments);
          };
          wrappedVisual.__feyHypedVisualBridge = true;
          deps.triggerWeaponSwingVisual = wrappedVisual;
          const nativeHold = deps.triggerWeaponHoldVisual; // Committed attacks hold at windup while they lunge.
          if (typeof nativeHold === 'function') {
            deps.triggerWeaponHoldVisual = function feyHypedHoldVisual(duration, options) {
              const pending = pendingByActor.get(deps.player);
              if (pending && !pending.presentation) pending.presentation = { duration, options: { ...(options || {}) } };
              return nativeHold.apply(this, arguments);
            };
          }
        }
        return nativeInit.apply(this, arguments);
      };
    }
    bridgeInstalled = true;
    return true;
  }

  window.CombatAttackEvents?.on?.('prepare', prepare);
  window.CombatAttackEvents?.on?.('hit', onHit);
  installCombatBridge();
  window.FeyHypedAttacks = Object.freeze({
    onStaminaSpent, prepare, onHit, clearCredit, claimNpcMelee, npcDamagePayload, beginNpcMelee,
    claimCreatureSpecial, creatureEffectRatio, creatureDamagePayload, noteCreatureEcho,
    speedMultiplierForNextAction, reserve, installCombatBridge,
    resetActor(actor) { credits.delete(actor); const pending = pendingByActor.get(actor); if (pending) attacks.delete(pending.id); pendingByActor.delete(actor); if (replayingActors.has(actor) || actor === window.Combat?.deps?.player) { for (const [id, attack] of attacks) if (attack.actor === actor) { attack.cancelled = true; attacks.delete(id); } } replayingActors.delete(actor); },
    isReplaying: actor => !!actor && replayingActors.has(actor), // Central CombatInput gate prevents other player attacks interrupting the paid two-strike sequence.
    debugSnapshot: () => ({
      bridgeInstalled, replayCount, lastEcho, lastPlayerPayment, npcReplayCount, lastNpcEcho, creatureReplayCount, lastCreatureEcho, activeHypedAttacks: attacks.size,
      playerPending: !!pendingByActor.get(window.Combat?.deps?.player),
    }),
  });
})();
