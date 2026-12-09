// Combat quick attacks — the weapon tool's tap-slot conditional techniques,
// ported from the sandbox's triggerQuickAttack()/getQuickConditions(). Each
// technique registers under the 'tap' slot family (same family as the 3-step
// combo in combat-combo.js) so any one of them can occupy tap1 or tap2.
//
// Conditions are resolved against the creature that the strike ACTUALLY hits,
// at impact time. The swing can hit several hostiles in its cone, so each one
// gets its own conditional verdict/damage instead of inheriting a button-press
// verdict from whichever creature happened to be the auto-target.
//
// "enemyStriking" (Opportunist Jab's bonus) recognizes both the generic
// enemy telegraph's windup/strike stages and named modular animal attacks.
// The legacy condition key stays stable for saved loadouts and readiness cues.
(() => {
  "use strict";
  if (!window.Combat?.abilities) { console.error('combat-quickattacks.js requires combat-core.js + combat-loadout.js to load first'); return; }

  function now() { return performance.now() / 1000; }

  function enemyIsStriking(target) {
    if (!target) return false;
    if (target.telegraphState === 'windup' || target.telegraphState === 'strike') return true;
    return !!(window.Combat.animalAttacks?.isWindingUp?.(target) || window.Combat.animalAttacks?.isStriking?.(target));
  }

  // Only live motion owners qualify: standing on an elevated support is not airborne.
  function ungroundedTarget(deps, target) {
    if (window.Mounts?.isMountedActor?.(target) || (!window.Mounts?.isMountedActor && target === deps?.player && window.Mounts?.rideState === 'mounted')) return true;
    if (target.tzatzulCapturedBy || target._knockbackLedgeAir || target._knockbackLedgeFall || target._climbFall || target._cliffClimb?.phase === 'fall') return true;
    if (target._freeJump?.phase === 'air' || target._freeJump?.phase === 'rope' || target._mountHop) return true;
    if (target.lungeLandingPending && Number.isFinite(target.lungeFlightWorldY)) return true;
    if (target.lunging && (target.lungeHopCurrent > 0.01 || target.lungeDirectFlightStrength > 0.01)) return true;
    if (target._banditLunging && target._banditLungeAirborne) return true; // Direct aerial lunges need not have a positive sinusoidal hop component.
    if (target._animalAttack?.state?.airborne && target._animalAttack.state.stage === 'leap') return true;
    if (target.prone || target._downed || target._denHidden) return false; // Interrupted or hidden flyers have no active flight state.
    if (target.isHarlyaoLich && Number(target._lichHoverOffsetWorld) > 0.01) return true; // Shared hover owner grounds Nanahi during kneeling and all liches when knocked down.
    if (!target.def?.isFlyingSpecies) return false;
    if (window.FlyingAnimalFlight?.isAirborne?.(target)) return true; // Native flight legs and explicitly suspended hover points, even when they borrow a point/line perch.
    const motion = target._companionBirdMotion; // The actual companion flight lift is physical; ordinary visual hops are not.
    if (motion?.mode === 'flight' && motion.lift > 0.01 && !target.onBranch && !target._cliffClimb && !target._cliffRouteTravel && !(target.knockbackT > 0)) return true;
    if (typeof window.FlyingAnimalFlight?.isAirborne === 'function') return false; // Live support ownership outranks stale presentation poses; the legacy fallback below is for isolated contexts.
    if (target.onPerch?.dimension === 0 || target.onPerch?.sourceBranch || target.onBranch?.nativeBranch) return false; // A genuine perch is supported, even high above the ground.
    const pose = target.tzatzulFlightPose || target.skeeriFlightPose || target.pingdortFlightPose; // Flight owners expose distinct airborne versus perched poses.
    return pose === 'flap' || pose === 'glide' || pose === 'dive' || pose === 'hover' || pose === 'grip' || pose === 'carry' || pose === 'carrying';
  }

  function rapidlyApproaching(deps, target, attacker) {
    const dx = Number(attacker.x) - Number(target.x), dy = Number(attacker.y) - Number(target.y);
    const distanceSq = dx * dx + dy * dy;
    if (!(distanceSq > 0.0001)) return false;
    let vx = Number(target.vx) || 0, vy = Number(target.vy) || 0; // Ordinary motion already uses gameplay pixels/sec.
    const playerLunge = target.lunging, banditLunge = target._banditLunging; // Native attack lunges use cubic ease-out, not ordinary velocity.
    if (playerLunge || banditLunge) {
      const duration = Number(playerLunge ? target.lungeDur : target._banditLungeDur);
      const remaining = Number(playerLunge ? target.lungeT : target._banditLungeT);
      const distance = Number(playerLunge ? target.lungeDistancePx : target._banditLungeDistancePx);
      if (duration > 0 && remaining > 0 && distance > 0) {
        const speed = 3 * distance * remaining * remaining / (duration * duration * duration); // Exact derivative of the existing ease-out.
        vx = speed * (Number(playerLunge ? target.lungeDirX : target._banditLungeDirX) || 0);
        vy = speed * (Number(playerLunge ? target.lungeDirY : target._banditLungeDirY) || 0);
      }
    }
    const radial = vx * dx + vy * dy;
    const minimumSpeed = Math.max(1, Number(deps?.TILE) || 64) * 2.5; // Fast approach threshold, in tiles/sec; no angle or square-root query.
    return radial > 0 && radial * radial >= minimumSpeed * minimumSpeed * distanceSq;
  }

  // Rear geometry is sampled before changing facing or starting movement.
  function rearEnemyInRange(attacker, target, lungePx, facing = attacker?.angle ?? attacker?.facing) {
    if (!attacker || !target || target === attacker || !(target.health > 0) || !(lungePx > 0)
      || target.isCompanion || target._denHidden || target._grehlrBurrowProtected
      || !Number.isFinite(facing)) return false;
    const dx = target.x - attacker.x, dy = target.y - attacker.y; // Gameplay-plane displacement.
    const distanceSq = dx * dx + dy * dy; // Strict rear hemisphere and inclusive lunge radius.
    return distanceSq > 0 && distanceSq <= lungePx * lungePx
      && dx * Math.cos(facing) + dy * Math.sin(facing) < -1e-9;
  }

  function rearCandidateEligible(deps, target, lungePx, facing = deps?.player?.angle, fresh = false, area = deps?.getCurrentArea?.()) {
    return (area == null || target?.areaId === area)
      && rearEnemyInRange(deps?.player, target, lungePx, facing)
      && deps.canTargetRearQuickAttack?.(target, lungePx, fresh) !== false;
  }

  function rearOpportunity(deps, lungePx, facing = deps?.player?.angle) {
    const targets = new Set(); // Frozen activation membership, independent of the turn.
    let nearest = null, bestSq = Infinity;
    if (!(lungePx > 0)) return { targets, nearest };
    const area = deps?.getCurrentArea?.();
    for (const target of deps?.hostileObjects || []) {
      if (!rearCandidateEligible(deps, target, lungePx, facing, true, area)) continue;
      targets.add(target);
      const dx = target.x - deps.player.x, dy = target.y - deps.player.y;
      const distanceSq = dx * dx + dy * dy;
      if (distanceSq < bestSq) { nearest = target; bestSq = distanceSq; }
    }
    return { targets, nearest };
  }

  function rearLungeReach(deps, attackId, profile = null) {
    if (window.Mounts?.rideState === 'mounted' || deps?.player?.lunging || window.PlayerLunge?.canMidairLunge?.() === false) return 0;
    const reach = profile || getReachProfile(deps, attackId, null, null, null, { aimPitch: 0 });
    const mobility = window.ResourceSystem?.movementMultiplier?.(deps?.player, 'lunge') ?? 1;
    // The candidate supplies its own pitch; the current camera pitch is irrelevant.
    return Math.max(0, (Number(reach?.lungePx ?? reach?.horizontalLungePx) || 0) * mobility);
  }

  function additionalConditions(deps, target, attacker = deps?.player, primary = null, secondary = null) {
    if (!target || !attacker) return {};
    const rs = window.ResourceSystem;
    const result = {}; // Only equipped condition(s) are evaluated in the cue/AI path; callers without a filter retain full diagnostics.
    const equipped = (!primary || primary === 'rearEnemy' || secondary === 'rearEnemy') ? window.Combat.loadout?.getSlot?.('tap2') : null;
    if (primary === 'rearEnemy' || secondary === 'rearEnemy' || (!primary && equipped === 'reversalStrike')) {
      result.rearEnemy = attacker === deps.player && rearCandidateEligible(deps, target, rearLungeReach(deps, equipped || 'reversalStrike'));
    }
    if (!primary || primary === 'opportunistJab' || secondary === 'opportunistJab') result.opportunistJab = !!rs?.hasRecentAttackMiss?.(target, 1500);
    if (!primary || primary === 'balanceBreaker' || secondary === 'balanceBreaker') result.balanceBreaker = !target.prone && target.maxFooting > 0 && Number(target.footing) <= target.maxFooting * .25;
    if (!primary || primary === 'crossStrike' || secondary === 'crossStrike') result.crossStrike = !!rs?.hasRecentOtherCombatImpact?.(target, attacker, 1000);
    if (!primary || primary === 'groundingStrike' || secondary === 'groundingStrike') result.groundingStrike = ungroundedTarget(deps, target);
    if (!primary || primary === 'momentumBreaker' || secondary === 'momentumBreaker') result.momentumBreaker = rapidlyApproaching(deps, target, attacker);
    if (!primary || primary === 'retaliator' || secondary === 'retaliator') result.retaliator = !!rs?.hasRecentCombatImpactFrom?.(attacker, target, 2000);
    if (!primary || primary === 'reelingStrike' || secondary === 'reelingStrike') result.reelingStrike = !target.prone && (!!window.Combat?.isStaggered?.(target) || Number(target.knockbackT) > 0);
    if (!primary || primary === 'crushingCorner' || secondary === 'crushingCorner') result.crushingCorner = !!window.KnockbackCollisionImpact?.hasRecentObstacleImpact?.(target, 1500);
    if (!primary || primary === 'bloodiedResolve' || secondary === 'bloodiedResolve') {
      const health = rs?.getDepletionEquivalentCurrent?.(attacker, 'health') ?? attacker.health; // The extra affliction scan occurs only for this specific equipped condition.
      result.bloodiedResolve = attacker.maxHealth > 0 && attacker.health > 0 && Number(health) <= attacker.maxHealth * .25;
    }
    return result;
  }

  // Shared source of truth for attack execution and readiness cues. The target
  // passed here is the exact creature being inspected: UI may pass the current
  // auto-target, while strike resolution passes each creature actually hit.
  function getConditions(deps, target, attacker = deps?.player, primary = null, secondary = null) {
    if (!target || !attacker) return { enemyStriking: false, exhausted: false, behind: false, lowHealth: false };
    const toPlayerX = attacker.x - target.x;
    const toPlayerY = attacker.y - target.y;
    const dist = Math.max(0.001, Math.hypot(toPlayerX, toPlayerY));
    const forwardX = Math.cos(target.facing || 0);
    const forwardY = Math.sin(target.facing || 0);
    const behindDot = forwardX * (toPlayerX / dist) + forwardY * (toPlayerY / dist);
    const staminaForCondition = window.ResourceSystem?.getDepletionEquivalentCurrent?.(target, 'stamina') ?? target.stamina; // Used by Exhaust Cutter: the visible Stamina bar, including any affliction band extending past current.
    const healthForCondition = window.ResourceSystem?.getDepletionEquivalentCurrent?.(target, 'health') ?? target.health; // Used by Mercy Spike: the visible Health bar (affliction bands inside current are never double-counted).
    const conditions = {
      enemyStriking: enemyIsStriking(target),
      // True Exhausted (see resource-system.js's spendStamina) always
      // qualifies. ResourceSystem reads the visible bar length (affliction
      // bands sit inside current, so they are not added on top); explicit max
      // reducers stay real depletion because that helper caps at the live
      // effective maximum.
      exhausted: !!target.exhaustion?.active || staminaForCondition <= target.maxStamina * 0.20,
      behind: behindDot < -0.35,
      lowHealth: target.health > 0 && healthForCondition <= target.maxHealth * 0.30,
      ...additionalConditions(deps, target, attacker, primary, secondary),
    };
    if (window.Combat?.quickAttackData) {
      window.Combat.quickAttackData.lastConditionCheck = { // Mobile-readable diagnostics for resource-gated Quick Attack readiness.
        targetId: target.id || target.name || null,
        rawStamina: Number(target.stamina) || 0,
        staminaForCondition,
        rawHealth: Number(target.health) || 0,
        healthForCondition,
        effectiveStaminaMax: window.ResourceSystem?.getEffectiveMax?.(target, 'stamina') ?? target.maxStamina,
        effectiveHealthMax: window.ResourceSystem?.getEffectiveMax?.(target, 'health') ?? target.maxHealth,
        enemyStriking: conditions.enemyStriking,
        attackWindow: target.telegraphState || target._animalAttack?.state?.stage || 'idle', // Mobile diagnostics expose the qualifying windup/strike phase.
        exhausted: conditions.exhausted,
        ...conditions,
      };
    }
    return conditions;
  }
  window.Combat.getQuickAttackConditions = getConditions;

  // Each technique's numbers live in TECHNIQUES as plain data (base values,
  // a single condition key it swaps to `bonus` values under, and its own
  // fixed halfConeDeg/rangeMul) so docs/config/combat/attack-values.json's
  // `quickAttacks.techniques` section can override them wholesale.
  const TECHNIQUES = {
    reversalStrike: {"label":"Reversal Strike","condKey":"rearEnemy","halfConeDeg":22,"rangeMul":1,"base":{"damageMul":0.55,"knockbackMul":1},"bonus":{"damageMul":3.5,"knockbackMul":2.3},"bonusText":"bonus: an enemy was behind the attacker within lunge distance at activation"},
    opportunistJab: { label: 'Opportunist Jab', condKey: 'opportunistJab', halfConeDeg: 16, rangeMul: 0.95, base: { damageMul: 0.5, knockbackMul: 0.9 }, bonus: { damageMul: 4, knockbackMul: 2.4 }, bonusText: 'bonus: target missed an attack within 1.5 seconds' },
    balanceBreaker: {"label":"Balance Breaker","condKey":"balanceBreaker","halfConeDeg":18,"rangeMul":1,"base":{"damageMul":0.55,"knockbackMul":1},"bonus":{"damageMul":3.5,"knockbackMul":2.5},"bonusText":"bonus: target has 25% footing or less and is not prone"},
    crossStrike: {"label":"Cross Strike","condKey":"crossStrike","halfConeDeg":24,"rangeMul":1.1,"base":{"damageMul":0.55,"knockbackMul":1},"bonus":{"damageMul":3,"knockbackMul":2},"bonusText":"bonus: target was struck by another combatant within 1 second"},
    groundingStrike: {"label":"Grounding Strike","condKey":"groundingStrike","halfConeDeg":18,"rangeMul":1.15,"base":{"damageMul":0.55,"knockbackMul":1},"bonus":{"damageMul":4,"knockbackMul":2.4},"bonusText":"bonus: target is airborne or mounted"},
    momentumBreaker: {"label":"Momentum Breaker","condKey":"momentumBreaker","halfConeDeg":20,"rangeMul":1,"base":{"damageMul":0.55,"knockbackMul":1},"bonus":{"damageMul":3.5,"knockbackMul":2.5},"bonusText":"bonus: target is rapidly approaching"},
    retaliator: {"label":"Retaliator","condKey":"retaliator","halfConeDeg":22,"rangeMul":1,"base":{"damageMul":0.55,"knockbackMul":1},"bonus":{"damageMul":3.5,"knockbackMul":2.3},"bonusText":"bonus: target struck attacker within 2 seconds"},
    reelingStrike: {"label":"Reeling Strike","condKey":"reelingStrike","halfConeDeg":24,"rangeMul":1.1,"base":{"damageMul":0.55,"knockbackMul":1},"bonus":{"damageMul":3.5,"knockbackMul":2.3},"bonusText":"bonus: target is staggered or being knocked back, but not prone"},
    crushingCorner: {"label":"Crushing Corner","condKey":"crushingCorner","halfConeDeg":18,"rangeMul":1,"base":{"damageMul":0.55,"knockbackMul":1},"bonus":{"damageMul":4,"knockbackMul":2.5},"bonusText":"bonus: target collided with an obstacle during knockback within 1.5 seconds"},
    bloodiedResolve: {"label":"Bloodied Resolve","condKey":"bloodiedResolve","halfConeDeg":22,"rangeMul":1,"base":{"damageMul":0.55,"knockbackMul":1},"bonus":{"damageMul":4,"knockbackMul":2.3},"bonusText":"bonus: attacker has 25% health or less"},
    exhaustCutter: { label: 'Exhaust Cutter', condKey: 'exhausted', halfConeDeg: 18, rangeMul: 1.0,
      base: { damageMul: 0.57, knockbackMul: 1.0 }, bonus: { damageMul: 3.9, knockbackMul: 2.5 }, bonusText: 'bonus: target stamina was empty' },
    backstabFlick: { label: 'Backstab Flick', condKey: 'behind', halfConeDeg: 39, rangeMul: 1.25,
      base: { damageMul: 0.57, knockbackMul: 1.0 }, bonus: { damageMul: 4.5, knockbackMul: 3.0 }, bonusText: 'bonus: player was behind target' },
    mercySpike: { label: 'Mercy Spike', condKey: 'lowHealth', halfConeDeg: 14, rangeMul: 1.5,
      base: { damageMul: 0.43, knockbackMul: 0.85 }, bonus: { damageMul: 4.9, knockbackMul: 2.1 }, bonusText: 'bonus: target was below 30% health' },
  };

  // One shared condition rule for strike execution and the opportunity reticle.
  // The default condition is mandatory; the optional donor never activates a bonus by itself.
  function conditionalEffectScale(primaryKey, secondaryKey, conditions) {
    if (!primaryKey || !conditions?.[primaryKey]) return 0;
    if (!secondaryKey || secondaryKey === primaryKey) return 1;
    return conditions[secondaryKey] ? 2 : 0.5;
  }

  function buildTechnique(techDef, cond, bonusReady = true) {
    const conditionMatched = !!cond[techDef.condKey];
    const bonusActive = conditionMatched && bonusReady;
    const vals = bonusActive ? techDef.bonus : techDef.base;
    return {
      name: techDef.label, damageMul: vals.damageMul, knockbackMul: vals.knockbackMul,
      halfConeDeg: techDef.halfConeDeg, rangeMul: techDef.rangeMul,
      conditionMatched,
      bonusActive,
      sourceText: bonusActive
        ? techDef.bonusText
        : conditionMatched
          ? 'condition met; bonus effects are cooling down'
          : 'no condition bonus',
    };
  }
  window.Combat.buildQuickAttack = buildTechnique;

  let WINDUP_S = 0.1125;
  const MOUNTED_QUICK_WINDUP_SCALE = 3.5; // Allows a real mount to build speed before impact without slowing ordinary on-foot jabs.
  let STRIKE_S = 0.105;
  let COST_COMMIT = 60; // Up-front quick-attack commitment; configured by attack-values.json and spent in onTap().
  let CONDITIONAL_REFUND_FRACTION = 0.5; // Fraction of the actual post-modifier spend restored after at least one cooldown-ready conditional proc.
  let BONUS_EFFECT_COOLDOWN_S = 5; // Global default used to gate the stronger conditional package; individual techniques may override with bonusEffectCooldownS.
  let BONUS_EFFECT_POWER_MULTIPLIER = 2; // Multiplies mastery-derived conditional affliction/debuff strength; core bonus damage/knockback stay explicitly authored per technique.
  const bonusCooldowns = new Map(); // Enemy -> actual cooldown start and end. One clock per enemy, shared by every weapon and Quick Attack; read by combat, the opportunity reticle, and mobile diagnostics.
  let HOLD_S = 0.48125; // post-strike pause before easing back to neutral
  // The jab's hit cone (scaled off the shared 'cut' ability's rangePx —
  // see baseAbil below) is intentionally tighter than the forward lunge.
  let RANGE_SCALE = 0.6;
  // Forward closing distance in tiles. Quick attacks are meant to be a costly
  // commitment with unusual reach, but 5.5 tiles proved excessive.
  let LUNGE_TILE_MUL = 4.5;

  function round1(value) {
    return Math.round((Number(value) || 0) * 10) / 10;
  }

  function bonusEffectCooldownS(def) {
    const authored = Number(def?.bonusEffectCooldownS);
    return Math.max(0, Number.isFinite(authored) ? authored : Number(BONUS_EFFECT_COOLDOWN_S) || 0);
  }

  // The bonus cooldown belongs to the enemy that received the bonus, not to
  // the attack: after a proc, that enemy cannot receive another Quick Attack
  // bonus (from any weapon or technique) until its clock runs out, while every
  // other enemy stays ready.
  function bonusEffectCooldownRemaining(target, atMs = performance.now()) {
    if (!target) return 0;
    const clock = bonusCooldowns.get(target); // The triggering attack owns this duration even when equipment or config changes.
    const until = clock?.untilMs || 0;
    if (!(until > atMs)) {
      if (clock) bonusCooldowns.delete(target);
      return 0;
    }
    return Math.max(0, (until - atMs) / 1000);
  }

  function bonusEffectCooldownProgress(target, atMs = performance.now()) {
    const clock = bonusCooldowns.get(target); // Absolute timestamps let the cue resume at the correct size after culling or a missed frame.
    if (!clock || !(clock.untilMs > atMs)) return 1;
    return Math.max(0, Math.min(1, (atMs - clock.startedMs) / (clock.untilMs - clock.startedMs)));
  }

  function isBonusEffectReady(target, atMs = performance.now()) {
    return bonusEffectCooldownRemaining(target, atMs) <= 0;
  }

  // Starts `target`'s cooldown for the technique that just procced on it
  // (techniques may author their own bonusEffectCooldownS). Returns the length.
  function beginBonusEffectCooldown(target, def, atMs = performance.now()) {
    const cooldownS = bonusEffectCooldownS(def);
    for (const [enemy, clock] of bonusCooldowns) if (!(clock.untilMs > atMs)) bonusCooldowns.delete(enemy); // Despawned enemies never hold an expired entry for long.
    if (!target) return cooldownS;
    if (cooldownS > 0) bonusCooldowns.set(target, { startedMs: atMs, untilMs: atMs + cooldownS * 1000 });
    else bonusCooldowns.delete(target);
    return cooldownS;
  }

  function resetBonusEffectCooldowns() {
    bonusCooldowns.clear();
    if (window.Combat.quickAttackData) window.Combat.quickAttackData.lastReversal = null; // Do not retain another character's activation evidence.
  }

  if (typeof document !== 'undefined') document.addEventListener('hobunjiPlayerReady', resetBonusEffectCooldowns); // Character/profile changes must not inherit another runtime character's five-second Quick Attack cooldown.

  function mergeEffectMaps(base, burst) {
    const merged = { ...(base || {}) }; // Used to add cooldown-gated mastery bursts without mutating the attack-wide ordinary affliction map.
    for (const [id, value] of Object.entries(burst || {})) merged[id] = (Number(merged[id]) || 0) + (Number(value) || 0);
    return merged;
  }

  // ResourceSystem intentionally lets abilities overspend into Exhausted
  // black-stamina debt. A successful conditional refunds the resource layer
  // that was actually live when the attack committed. If the refund finishes
  // black-Stamina recovery, ordinary Stamina remains at 0; no same-action
  // spillover is allowed across that handoff.
  function refundStamina(entity, amount) {
    const requested = Math.max(0, Number(amount) || 0); // Total conditional refund requested by the landed quick attack.
    if (!(requested > 0) || !entity) return 0;

    const restoration = window.ResourceSystem?.restoreStamina?.(entity, requested, { exhaustionAmount: requested });
    if (restoration) {
      return round1((Number(restoration.stamina) || 0) + (Number(restoration.blackStamina) || 0));
    }

    let restored = 0; // Compatibility fallback for isolated harnesses that provide only the older ResourceSystem surface.
    if (entity.exhaustion?.active) {
      const blackBefore = Math.max(0, Math.min(100, Number(entity.exhaustion.blackStamina) || 0));
      const debtRefund = Math.min(requested, 100 - blackBefore);
      entity.exhaustion.blackStamina = round1(blackBefore + debtRefund);
      restored = debtRefund;
      if (entity.exhaustion.blackStamina >= 100) {
        entity.exhaustion.active = false;
        entity.exhaustion.blackStamina = 100;
        entity.stamina = 0;
      }
    } else {
      const effectiveMax = window.ResourceSystem?.getEffectiveMax?.(entity, 'stamina') ?? entity.maxStamina ?? 0;
      const before = Number(entity.stamina) || 0;
      entity.stamina = round1(Math.min(effectiveMax, before + requested));
      restored = Math.max(0, entity.stamina - before);
    }

    window.ResourceSystem?.enforceCaps?.(entity);
    return round1(restored);
  }

  // The opportunity cue needs the strike's maximum approach distance without
  // running CombatAttackEvents.prepare(): Living Gust's prepare listener spends
  // Footing, so checking range every render frame must remain strictly read-only.
  function getReachProfile(deps, attackId, suppliedEffects = null, suppliedShape = null, suppliedBase = null, options = {}) {
    const technique = TECHNIQUES[attackId]; // Configured Quick Attack selected in tap2.
    const tile = Number(deps?.TILE) || 0; // Tile size converts its lunge multiplier into the same pixels used by beginCombatLunge.
    if (!technique || tile <= 0) return null;
    const weaponKey = options.weaponKey ?? deps.currentWeaponKey?.(); // Existing weapon identity is reusable by onTap to avoid repeated equipment lookups.
    const effects = suppliedEffects || window.CombatProgression?.getEffects?.(weaponKey, attackId) || { stats: {} }; // Existing progression source for both live attacks and cues.
    const stats = effects.stats || {}; // Reach and lunge upgrades, including perk-derived ranks.
    const shape = suppliedShape || window.WeaponShapeStats?.current?.() || { range: 1 }; // Equipped shape changes hit-cone length.
    const base = suppliedBase || deps.weaponAbility?.('cut') || { rangePx: tile * 1.05 }; // Same base cone length the jab uses.
    const rangePx = Math.max(0, (Number(base.rangePx) || 0) * (technique.rangeMul ?? 1) * RANGE_SCALE * (1 + (stats.rangeMul || 0)) * (shape.range || 1)); // Final cone length after mastery and weapon shape.
    const halfConeRad = Math.min(Math.PI, technique.halfConeDeg * Math.PI / 180 * (shape.range || 1) * (1 + (stats.coneWidthMul || 0))); // Final strike angle after those same modifiers.
    const baseLungePx = Math.max(0, tile * LUNGE_TILE_MUL * (1 + (stats.lungeMul || 0))); // Same base distance passed to attack preparation.
    const enchantment = options.includeEnchantments === false ? null : window.EnchantmentSystem; // Live onTap uses prepare() for its lunge modifiers, so skip a duplicate enchantment lookup there.
    const hasGust = !!enchantment?.hasBase?.('livingGust', weaponKey); // Avoid computing Immundanity when no equipped enchantment affects lunges.
    const gustPower = hasGust ? Number(enchantment.getEnchantmentPowerMultiplier?.(weaponKey)) : 0; // Read-only Living Gust strength.
    const gustScale = hasGust ? Number(enchantment.TUNING?.LIVING_GUST_LUNGE_MULTIPLIER) : 1; // Read the same authored enchantment scalar as prepareLivingGust.
    const lungeMultiplier = hasGust && Number.isFinite(gustPower) && Number.isFinite(gustScale)
      ? Math.max(0, 1 + (gustScale - 1) * gustPower) : 1; // Do not invoke the Footing-spending attack prepare hook.
    const lungePx = baseLungePx * lungeMultiplier; // Authored lunge vector before pitch projection.
    const mounted = window.Mounts?.rideState === 'mounted'; // Mounted quick attacks accelerate the mount instead of lunging.
    const pitch = options.includeEnchantments === false ? 0 : Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Number(options.aimPitch ?? deps.getPlayerMeleeAimPitch?.()) || 0)); // Preview only; the committed attack uses the camera lunge authority.
    const projection = options.includeEnchantments === false ? null : window.Combat.meleeLungeProfile?.(lungePx, pitch, 0, 1, pitch >= 0 ? 1 : 0, pitch >= 0 ? 1 : 0, pitch >= 0); // Same pitch-distance profile as camera-aligned lunges.
    const horizontalLungePx = mounted ? 0 : Math.max(0, projection?.distancePx ?? lungePx);
    const pitchCos = Math.max(0, Math.cos(projection?.pitch ?? pitch)); // Matches meleeColliderVolume.horizontalRangeWorld.
    const horizontalRangePx = rangePx * pitchCos;
    const reachPx = horizontalLungePx + horizontalRangePx;
    const previewColliderRangePx = pitchCos > 1e-6 ? rangePx + horizontalLungePx / pitchCos : rangePx; // meleeHit projects its own range; never pass the already-projected radius as a 3D length.
    return { rangePx, halfConeRad, baseLungePx, lungePx, horizontalLungePx, horizontalRangePx, reachPx, previewColliderRangePx, effects }; // Share mastery effects with the indicator's affliction tint pass.
  }

  function registerQuickAttack(id, def) {
    let busyAction = null;

    function onTap() {
      if (busyAction) return; // previous strike's windup/strike hasn't resolved yet
      const deps = window.Combat.deps;
      const shapeStats = (window.WeaponShapeStats?.current?.() || { power: 1, speed: 1, range: 1, efficiency: 1 }); // Shared equipped-weapon modifiers for jab cadence and hit geometry.
      // Footing/impact stagger lockout — see combat-combo.js's matching guard.
      if (window.Combat.isStaggered(deps.player)) return;
      if (id === 'reversalStrike') {
        if (deps.player.lunging || window.PlayerLunge?.canMidairLunge?.() === false || deps.canStartRearQuickAttack?.() === false) return;
        if (window.Mounts?.rideState === 'mounted') { deps.showToast?.('Reversal Strike requires an on-foot lunge.', false, true); return; }
      }

      // Every affliction this jab can inflict, and every stat bonus on top
      // of the base numbers below, comes from the player's own chosen
      // upgrades (see combat-progression.js) — a fresh, unleveled jab deals
      // plain damage with no afflictions at all.
      const weaponKey = deps.currentWeaponKey(); // One equipped-weapon identity reused by mastery, reach and combat-event preparation.
      const effects = window.CombatProgression?.getEffects(weaponKey, id) || { afflictions: {}, stats: {} };
      const secondaryKey = window.CombatProgression?.getSecondaryCondition?.(weaponKey, id) || null; // Snapshot this attack's configured donor, as with its other mastery choices.
      const mounted = window.Mounts?.rideState === 'mounted'; // Mounted jabs retain ordinary quick-attack mastery, but exchange their forward lunge for a carrier burst.
      const originalFacing = Number(deps.player.angle) || 0; // Capture before any reticle or body rotation.
      const isReversal = id === 'reversalStrike'; // Only the base ability owns the automatic turn, never a donor.
      const requestedCost = (COST_COMMIT * (1 + (effects.stats.staminaCostMul || 0)) / shapeStats.efficiency)
        * (mounted ? (window.Mounts?.mountedMeleeStaminaMultiplier?.() || 1) : 1); // Pre-ResourceSystem cost; perks/alchemy may reduce the real spend below this.

      // Never refuses for lack of stamina — overspending pushes into
      // Exhausted instead of blocking the jab (see resource-system.js's
      // spendStamina); Exhausted's reduced speed then slows this jab's own
      // windup/strike down.
      const spendResult = window.ResourceSystem?.spendStamina(deps.player, requestedCost, def.label, { actionKind: 'combatQuickAttack', abilityId: id }) || { spent: 0, excess: 0 };
      const actualCost = round1((Number(spendResult.spent) || 0) + (Number(spendResult.excess) || 0)); // Actual post-perk/alchemy resource commitment used to calculate the conditional refund.
      const hypedAttackTempo = window.FeyHypedAttacks?.speedMultiplierForNextAction?.(deps.player, id) || 1; // Read immediately after the eligible Stamina payment, before the attack-event prepare consumes its credit.
      const timeScale = 1 / ((window.ResourceSystem?.getExhaustionSpeed(deps.player) ?? 1) * (shapeStats.speed * (window.DoubleEdgedCombatTrinkets?.attackSpeed?.() || 1) * hypedAttackTempo));
      const windupS = WINDUP_S * timeScale * (mounted ? MOUNTED_QUICK_WINDUP_SCALE : 1); // Mounted windup lasts ~0.39s at normal attack speed, enough time for gradual physical acceleration.
      const strikeS = STRIKE_S * timeScale;
      window.FeyIllusions?.setActionDuration?.(deps.player, windupS + strikeS); // Align 1°-per-Stamina perceived turn to this jab's actual doubled-speed timeline.
      const baseAbil = deps.weaponAbility('cut') || { damage: 14, rangePx: deps.TILE * 1.05, knockbackPxS: 360 };
      const { rangePx, halfConeRad, baseLungePx } = getReachProfile(deps, id, effects, shapeStats, baseAbil, { weaponKey, includeEnchantments: false }); // The real strike's prepare listener handles enchantment modifiers exactly once.
      const attackContext = window.CombatAttackEvents?.prepare?.({
        attacker: deps.player,
        weaponKey,
        abilityId: id,
        damage: baseAbil.damage * (1 + (effects.stats.damageMul || 0)),
        afflictionBonuses: effects.afflictions,
        knockbackPxS: baseAbil.knockbackPxS,
        rangePx,
        halfConeRad,
        lungePx: mounted ? 0 : baseLungePx,
        metadata: { attackAngle: deps.player.angle, mounted },
      }) || { modifiers: { damage: 1, footingDamage: 1, affliction: 1, knockback: 1, lunge: 1 }, afflictionBonuses: effects.afflictions };
      const lungePx = mounted ? 0 : baseLungePx * (attackContext.modifiers?.lunge ?? 1);
      const rearReach = isReversal || secondaryKey === 'rearEnemy' ? rearLungeReach(deps, id, { lungePx }) : 0;
      const rear = isReversal || secondaryKey === 'rearEnemy' ? rearOpportunity(deps, rearReach, originalFacing) : null;
      let reversalAim = null; // Only the base move owns the camera commitment.
      if (isReversal) {
        const reversalYaw = rear?.nearest ? Math.atan2(rear.nearest.y - deps.player.y, rear.nearest.x - deps.player.x) : originalFacing + Math.PI;
        reversalAim = deps.snapRearQuickAttackAim?.(reversalYaw, rear?.nearest || null);
        deps.player.angle = reversalYaw; // Isolated harnesses may omit the native facing hook.
        if (attackContext.metadata) attackContext.metadata.attackAngle = reversalYaw; // Impact listeners use the reversed bearing.
        window.Combat.quickAttackData.lastReversal = { facingBefore: originalFacing, facingAfter: reversalYaw, targetId: rear?.nearest?.id ?? rear?.nearest?.name ?? null, qualifyingEnemies: rear?.targets.size || 0, reachPx: rearReach, committedLungePx: 0 };
      }
      let attackAfflictions = window.CombatAttackEvents?.scaleAfflictions?.(attackContext.afflictionBonuses || effects.afflictions, attackContext.modifiers?.affliction || 1)
        || effects.afflictions;

      // All quick attacks are aimed jabs — mirror the shovel's straight thrust.
      deps.triggerWeaponSwingVisual(windupS + strikeS, {
        anim: 'thrust',
        pose: quickAttackPose(), // The editor's Quick Attack template.
        windupFrac: windupS / (windupS + strikeS),
        strikeFrac: 1,
        holdS: HOLD_S / (shapeStats.speed * (window.DoubleEdgedCombatTrinkets?.attackSpeed?.() || 1)),
        afflictionIds: Object.keys(attackAfflictions),
        afflictions: attackAfflictions,
        coneRangePx: rangePx,
        coneHalfConeRad: halfConeRad,
        coneAngle: deps.player.angle,
      });
      const quickWindupOwner = 'mountedQuickAttack'; // A shared owner for this staged jab's windup-only movement grant.
      const burstScale = Math.max(0, (1 + (Number(effects.stats.lungeMul) || 0)) * (attackContext.modifiers?.lunge ?? 1)); // Preserve unlocked lunge mastery/enchantments as mount acceleration.
      const mountedPeakMultiplier = 1.95 * burstScale; // Target speed grows progressively through the paid-upfront jab windup.
      if (mounted) window.Mounts?.setMountedCombatWindupBoost?.(quickWindupOwner, mountedPeakMultiplier, 0);
      else {
        deps.beginCombatLunge(lungePx, windupS + strikeS, 0, { rangePx, halfConeRad, ...(reversalAim ? { explicitReticleTarget: reversalAim } : {}) });
        if (isReversal) window.Combat.quickAttackData.lastReversal.committedLungePx = deps.player.lunging ? deps.player.lungeDistancePx : 0;
      }

      busyAction = window.Combat.beginStagedAction({
        windupS,
        strikeS,
        recoverS: 0,
        onUpdate: action => {
          if (!mounted) return;
          if (window.Mounts?.rideState !== 'mounted' || action.t >= windupS) {
            window.Mounts?.clearMountedCombatWindupBoost?.(quickWindupOwner); // Stop providing extra speed at the strike boundary or on dismount.
            return;
          }
          window.Mounts?.setMountedCombatWindupBoost?.(quickWindupOwner, mountedPeakMultiplier, Math.min(1, action.t / Math.max(1e-6, windupS)));
        },
        attackContext,
        onStrike: action => {
          if (mounted && window.Mounts?.rideState !== 'mounted') { action.cancel(); return; } // A dismount interrupts the mounted jab rather than resolving a miss.
          if (window.EnchantmentSystem?.beginLivingGustImpact?.(attackContext)) {
            attackAfflictions = window.CombatAttackEvents?.scaleAfflictions?.(attackContext.afflictionBonuses || effects.afflictions, attackContext.modifiers?.affliction || 1)
              || effects.afflictions;
          }
          const vegetationCleared = deps.clearVegetationInAttackCone?.(deps.player.x, deps.player.y, deps.player.angle, rangePx, halfConeRad) || 0; // Used for accurate hit feedback when the cone only cuts growth.
          let hits = 0, lastName = '', conditionalHits = 0, bonusEffectProcs = 0, conditionalText = '';
          const ordinaryHitTargets = new Set(); // Used by Living Gust after real Quick Attack hit validity has already been resolved.
          const strikeAtMs = performance.now(); // One instant for every target's cooldown check and commit in this strike.
          const procTargets = []; // Each enemy that received the bonus starts its own cooldown after the strike resolves.
          const bonusCooldownS = bonusEffectCooldownS(def); // Used by diagnostics/toast data and each per-enemy cooldown commit.
          const quickBonusAfflictions = window.CombatAttackEvents?.scaleAfflictions?.(
            effects.quickBonusAfflictions || {},
            (attackContext.modifiers?.affliction || 1) * BONUS_EFFECT_POWER_MULTIPLIER,
          ) || {};
          const quickBonusDebuffs = Array.isArray(effects.quickBonusDebuffs) ? effects.quickBonusDebuffs : []; // Authored duration effects chosen in this weapon's Quick Attack mastery tree.
          const quickBonusInstantEffects = Array.isArray(effects.quickBonusInstantEffects) ? effects.quickBonusInstantEffects : []; // One-shot mastery effects share the same condition+cooldown gate.
          const conditionScales = []; // Per-target mastery strength for the mobile combat diagnostics.
          const appliedDebuffs = []; // Mobile-readable list of real duration effects applied by this resolution.
          const appliedInstantEffects = []; // Mobile-readable list of one-shot effects, including exact Bleeding consumed by Bleedout.
          for (const c of deps.hostileObjects) {
            if (c.health <= 0 || c.areaId !== deps.getCurrentArea()) continue;
            if (!window.Combat.meleeHit(deps.player, c, {
              rangePx, halfConeRad,
              yaw: deps.player.angle,
              pitch: deps.getPlayerMeleeAimPitch?.() || 0,
            })) continue;

            // Resolve the conditional NOW, against the creature actually hit.
            // This is deliberately before damage so Mercy Spike reads the
            // target's pre-impact health and every other condition reads the
            // exact state/facing at contact.
            const hitConditions = window.Combat.getQuickAttackConditions(deps, c, deps.player, isReversal ? 'activationSnapshot' : def.condKey, secondaryKey === 'rearEnemy' ? null : secondaryKey);
            if (isReversal) hitConditions.rearEnemy = !!rear?.targets.has(c); // Only a pre-flip qualifying enemy actually hit earns the primary bonus.
            else if (secondaryKey === 'rearEnemy') hitConditions.rearEnemy = !!rear?.nearest; // A rear threat enables the donor without changing this attack's aim.
            const hitTech = buildTechnique(def, hitConditions, isBonusEffectReady(c, strikeAtMs)); // Readiness is this enemy's own cooldown.
            const conditionScale = conditionalEffectScale(def.condKey, secondaryKey, hitConditions); // Evaluate at contact, once per target.
            const bonusScale = hitTech.bonusActive ? conditionScale : 0; // The shared per-enemy cooldown still gates the entire bonus.
            const conditionBonusUsed = hitTech.bonusActive; // The stronger package only exists when both the authored condition and cooldown gate are satisfied.
            if (conditionBonusUsed) conditionScales.push({ target: c.id || c.name || c.def?.label || 'enemy', scale: bonusScale });
            const damage = Math.round(baseAbil.damage * hitTech.damageMul * (1 + (effects.stats.damageMul || 0)) * (attackContext.modifiers?.damage || 1));
            const knockbackPxS = baseAbil.knockbackPxS * hitTech.knockbackMul * (attackContext.modifiers?.knockback || 1);
            const healthBefore = Math.max(0, Number(c.health) || 0); // Used to expose actual post-mitigation Health damage including a same-proc Bleedout.
            const proneEffectMul = window.ResourceSystem?.getProneAttackMultiplier?.(c) ?? 1; // Pre-impact snapshot prevents the first knockdown from powering up its own proc.
            if (conditionBonusUsed) {
              for (const effect of quickBonusInstantEffects) {
                const effectPower = (Number.isFinite(Number(effect.power)) ? Number(effect.power) : 1) * BONUS_EFFECT_POWER_MULTIPLIER * bonusScale; // Same stronger-bonus tuning and Immundanity scaling used by duration effects.
                if (effect.id === 'bleedout') {
                  const requestedBleedout = Math.max(0, (Number(effect.amount) || 0) * effectPower * proneEffectMul); // Instant bonus effects scale with the target's pre-impact prone state.
                  const result = window.ResourceSystem?.bleedOut?.(c, requestedBleedout, { source: `Quick Attack: ${def.label}` }); // Existing Bleeding only; the resource helper clamps to what is actually present.
                  if (result?.consumed > 0) appliedInstantEffects.push({ target: c.id || c.name || c.def?.label || 'enemy', id: effect.id, ...result });
                }
              }
            }

            const scaledBonusAfflictions = bonusScale === 1 ? quickBonusAfflictions : bonusScale > 0
              ? Object.fromEntries(Object.entries(quickBonusAfflictions).map(([key, amount]) => [key, amount * bonusScale])) : null; // Scale only mastery buildup, not ordinary enchantment/weapon afflictions.
            const hitAfflictions = conditionBonusUsed ? mergeEffectMaps(attackAfflictions, scaledBonusAfflictions) : attackAfflictions;
            const impactDamage = mounted ? Math.round(damage * (window.Mounts?.mountedMeleeDamageMultiplier?.() || 1)) : damage; // Strike-frame carrier velocity, never desired speed.
            deps.damageCreature(c, impactDamage, deps.player.x, deps.player.y, knockbackPxS, {
              attacker: deps.player, // Explicit source for Attack Power and Tempered Footing.
              abilityId: id, conditionBonusUsed, // Identifies the committed cooldown-ready bonus hit for authored training objectives.
              tag: deps.currentWeaponDamageType(),
              category: 'quickAttack',
              consumeHealthVulnerability: conditionBonusUsed,
              footingDamageMultiplier: attackContext.modifiers?.footingDamage || 1,
              afflictionBonuses: hitAfflictions,
            });
            if (conditionBonusUsed && c.health > 0) {
              for (const debuff of quickBonusDebuffs) {
                const applied = window.ResourceSystem?.applyTimedDebuff?.(c, debuff.id, debuff.durationS, {
                  stacks: 2 * bonusScale, // Even baseline: primary-only 1, normal 2, dual 4. Knockdown treats these as seconds of duration.
                  power: (Number.isFinite(Number(debuff.power)) ? Number(debuff.power) : 1) * (debuff.id === 'knockdown' ? 1 : BONUS_EFFECT_POWER_MULTIPLIER / 2) * proneEffectMul, // Keep normal per-proc percentage strength equivalent to the old single double-power stack.
                  fromX: deps.player.x, fromY: deps.player.y, // Full ragdoll launch needs the authentic attacker origin.
                  source: `Quick Attack: ${def.label}`,
                });
                if (applied) appliedDebuffs.push({ target: c.id || c.name || c.def?.label || 'enemy', id: debuff.id, durationS: applied.durationS, power: applied.power, stacks: applied.stacks, maxStacks: applied.maxStacks });
              }
            }
            ordinaryHitTargets.add(c);
            window.CombatAttackEvents?.hit?.(attackContext, {
              target: c,
              actualDamage: Math.max(0, healthBefore - (Number(c.health) || 0)),
              metadata: { feyPrimaryDamage: impactDamage, feyPrimaryKnockback: knockbackPxS }, // A conditionally empowered quick strike carries its actual first-hit magnitude for Hyped.
              afflictionBonuses: hitAfflictions,
              quickConditionalBonus: hitTech.conditionMatched, // Raw authored condition state remains observable even while its bonus is cooling down.
              quickBonusEffectScale: bonusScale, // Exposed to diagnostics/listeners without changing the existing boolean proc contract.
              quickBonusEffectProc: conditionBonusUsed, // Cross-cutting effects such as Flourishes follow the same cooldown gate as the Quick Attack bonus package.
            });
            deps.playWeaponHitSfx?.(deps.currentWeaponDamageType(), c.x, c.y, c.areaId, undefined, conditionBonusUsed ? 'huge' : 'small');
            if (conditionBonusUsed) window.AudioSystem?.playQuickAttackBonusSfx?.(c.x, c.y, c.areaId); // Each cooldown-ready qualifying hit gets its anime slash, in addition to the weapon's ordinary impact.
            hits++;
            lastName = c.def.label;
            if (hitTech.conditionMatched) conditionalHits++;
            if (conditionBonusUsed) { bonusEffectProcs++; procTargets.push(c); }
            if (hitTech.conditionMatched) conditionalText ||= hitTech.sourceText;
          }

          window.EnchantmentSystem?.applyPeripheralGust?.(attackContext, ordinaryHitTargets);

          // Every enemy that received the bonus starts its own cooldown; the
          // strike still earns at most one half-cost refund, so cleaving
          // several qualifying creatures cannot multiply that reward.
          for (const target of procTargets) beginBonusEffectCooldown(target, def, strikeAtMs);
          const refundRequested = bonusEffectProcs > 0 ? actualCost * CONDITIONAL_REFUND_FRACTION : 0;
          const refunded = refundStamina(deps.player, refundRequested);
          const scaleText = secondaryKey && conditionScales.length ? '; mastery bonus ' + [...new Set(conditionScales.map(entry => entry.scale))].map(scale => scale + '×').join('/') : ''; // Mixed cleaves report the strengths that actually proc.
          const sourceText = (conditionalHits > 0 ? conditionalText : 'no condition bonus') + scaleText;
          const refundText = refunded > 0 ? `; refunded ${refunded} stamina` : '';
          const latestDebuffById = new Map(); // Keeps the toast to one entry per debuff while showing the newest stack count reached on this cleaving strike.
          for (const entry of appliedDebuffs) latestDebuffById.set(entry.id, entry);
          const debuffNames = [...latestDebuffById.values()].map(entry => {
            const label = window.ResourceSystem?.TIMED_DEBUFFS?.[entry.id]?.name || entry.id; // Registry label keeps player-facing text aligned with diagnostics.
            return entry.id === 'knockdown' ? `${label} ${Math.round(entry.durationS * 10) / 10}s` : `${label} ×${entry.stacks || 1}`;
          });
          const debuffText = debuffNames.length ? `; applied ${debuffNames.join(' + ')}` : '';
          const bleedoutTotal = round1(appliedInstantEffects.filter(entry => entry.id === 'bleedout').reduce((sum, entry) => sum + (Number(entry.consumed) || 0), 0)); // Reports real Bleeding consumed, not the requested amount when the target had less.
          const instantText = bleedoutTotal > 0 ? `; bled out ${bleedoutTotal}` : '';
          const msg = hits > 0
            ? `${def.label}: ${sourceText}${refundText}${debuffText}${instantText} — hit ${hits > 1 ? hits + ' creatures' : 'the ' + lastName}!`
            : vegetationCleared > 0
              ? `${def.label}: cut ${vegetationCleared} vegetation tile${vegetationCleared === 1 ? '' : 's'} into mulch.`
            : `${def.label}: no condition bonus, but connects with nothing.`;
          // silent: same reasoning as combat-combo.js — every swing already
          // has its own weapon swing/impact sfx.
          deps.showToast(msg, hits > 0 || vegetationCleared > 0, true);
          if (hits > 0) {
            window.PlayerLunge?.confirmEnemyHit?.(); // A real enemy hit grants the one-second slow-fall aerial follow-up window; misses grant nothing.
            deps.awardWeaponMasteryXp();
          }

          // Mobile/headless-friendly latest-resolution snapshot. Existing
          // combat diagnostics can read this without needing browser devtools.
          window.Combat.quickAttackData.lastResolution = {
            id, name: def.label, hits, conditionalHits, bonusEffectProcs,
            requestedCost: round1(requestedCost), actualCost, refunded,
            bonusEffectCooldownS: bonusCooldownS,
            cooldownRemainingS: round1(Math.max(0, ...procTargets.map(target => bonusEffectCooldownRemaining(target)))), // Longest clock started by this strike.
            cooldownTargets: procTargets.map(target => ({ target: target.id || target.name || target.def?.label || 'enemy', remainingS: round1(bonusEffectCooldownRemaining(target)) })),
            bonusEffectPowerMultiplier: BONUS_EFFECT_POWER_MULTIPLIER,
            secondaryCondition: secondaryKey, conditionScales,
            appliedDebuffs,
            appliedInstantEffects,
            lungeTiles: LUNGE_TILE_MUL,
            resolvedAt: now(),
          };
          deps.debugLog?.(`[quick-attack] ${def.label} hits=${hits} conditions=${conditionalHits} bonusProcs=${bonusEffectProcs} cooldownEnemies=${procTargets.length} debuffs=${appliedDebuffs.map(entry => `${entry.id}x${entry.stacks || 1}`).join(',') || '-'} instant=${appliedInstantEffects.map(entry => `${entry.id}:${entry.consumed || entry.damage || 0}`).join(',') || '-'} cost=${actualCost} refund=${refunded} lungeTiles=${LUNGE_TILE_MUL}`, 'combat');
        },
        onComplete: () => { if (mounted) window.Mounts?.clearMountedCombatWindupBoost?.(quickWindupOwner); busyAction = null; },
        onCancel: () => { if (mounted) window.Mounts?.clearMountedCombatWindupBoost?.(quickWindupOwner); if (isReversal) deps.clearRearQuickAttackAim?.(); busyAction = null; },
        data: {
          meleeThreat: window.Combat.playerMeleeThreat(rangePx, halfConeRad, {
            yaw: deps.player.angle,
            lungePx,
            source: def.label,
          }),
        },
      });
    }

    window.Combat.abilities.register(id, { label: def.label, slotFamily: 'tap', category: 'quickAttack', onTap });
  }

  for (const id of Object.keys(TECHNIQUES)) registerQuickAttack(id, TECHNIQUES[id]);

  // Every quick attack is the editor's pickshovel_swing jab. Shared with
  // BanditCombat so an enemy's quick attack swings exactly like the player's.
  // Allocates a fresh pose: call once per swing.
  function quickAttackPose() { return window.AttackPoseTemplates?.poseFor('pickshovel_swing') || null; }

  // Read-only data export for game.js's bandit AI and diagnostics.
  window.Combat.quickAttackData = {
    TECHNIQUES, WINDUP_S, STRIKE_S, COST_COMMIT, CONDITIONAL_REFUND_FRACTION,
    BONUS_EFFECT_COOLDOWN_S, BONUS_EFFECT_POWER_MULTIPLIER,
    RANGE_SCALE, LUNGE_TILE_MUL, HOLD_S, getConditions, additionalConditions, refundStamina, quickAttackPose, getReachProfile,
    bonusEffectCooldownS, bonusEffectCooldownRemaining, bonusEffectCooldownProgress, isBonusEffectReady, beginBonusEffectCooldown, resetBonusEffectCooldowns, conditionalEffectScale,
    rearEnemyInRange, rearCandidateEligible, rearOpportunity, rearLungeReach,
    cooldownSnapshot: () => Object.fromEntries([...bonusCooldowns.entries()].map(([enemy, clock]) => [enemy?.id || enemy?.name || 'enemy', Math.max(0, round1((clock.untilMs - performance.now()) / 1000))])),
    lastResolution: null,
  };

  // Applies docs/config/combat/attack-values.json's `quickAttacks` section —
  // see combat-combo.js's applyComboConfig for the general pattern. TECHNIQUES
  // entries are mutated in place because every registered closure keeps the
  // same object reference.
  window.Combat.applyQuickAttackConfig = function (cfg) {
    if (!cfg) return;
    if (cfg.techniques) {
      for (const id of Object.keys(TECHNIQUES)) {
        const override = cfg.techniques[id];
        if (!override) continue;
        const target = TECHNIQUES[id];
        for (const k of Object.keys(target)) delete target[k];
        Object.assign(target, override);
      }
    }
    if (cfg.WINDUP_S != null) WINDUP_S = cfg.WINDUP_S;
    if (cfg.STRIKE_S != null) STRIKE_S = cfg.STRIKE_S;
    if (cfg.COST_COMMIT != null) COST_COMMIT = cfg.COST_COMMIT;
    if (cfg.CONDITIONAL_REFUND_FRACTION != null) CONDITIONAL_REFUND_FRACTION = cfg.CONDITIONAL_REFUND_FRACTION;
    if (cfg.BONUS_EFFECT_COOLDOWN_S != null) BONUS_EFFECT_COOLDOWN_S = Math.max(0, Number(cfg.BONUS_EFFECT_COOLDOWN_S) || 0);
    if (cfg.BONUS_EFFECT_POWER_MULTIPLIER != null) BONUS_EFFECT_POWER_MULTIPLIER = Math.max(0, Number(cfg.BONUS_EFFECT_POWER_MULTIPLIER) || 0);
    if (cfg.HOLD_S != null) HOLD_S = cfg.HOLD_S;
    if (cfg.RANGE_SCALE != null) RANGE_SCALE = cfg.RANGE_SCALE;
    if (cfg.LUNGE_TILE_MUL != null) LUNGE_TILE_MUL = cfg.LUNGE_TILE_MUL;
    Object.assign(window.Combat.quickAttackData, {
      WINDUP_S, STRIKE_S, COST_COMMIT, CONDITIONAL_REFUND_FRACTION,
      BONUS_EFFECT_COOLDOWN_S, BONUS_EFFECT_POWER_MULTIPLIER,
      RANGE_SCALE, LUNGE_TILE_MUL, HOLD_S, getConditions: window.Combat.getQuickAttackConditions || getConditions, refundStamina, quickAttackPose, getReachProfile,
    });
  };
})();
