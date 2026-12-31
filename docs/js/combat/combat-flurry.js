// Combat Accelerating Flurry — repeated hold-slot heavy strikes. Its old
// player-heavy fire particles have been replaced by the same weapon-silhouette
// glow language Counter Shield uses, ramping continuously with hold duration.
(() => {
  "use strict";
  if (!window.Combat?.abilities) {
    console.error('combat-flurry.js requires combat-core.js + combat-loadout.js to load first');
    return;
  }

  let FIRST_STRIKE_DELAY_S = 0.38; // NPC-only preparation telegraph; player holds already pass the input threshold.
  let COST_BASE = 5, COST_PER_STRIKE = 1.5;
  let DAMAGE_MUL_BASE = 0.43, DAMAGE_MUL_PER_STRIKE = 0.17;
  let KNOCKBACK_MUL_BASE = 0.255, KNOCKBACK_MUL_PER_STRIKE = 0.054;
  let HALF_CONE_DEG_BASE = 29, HALF_CONE_DEG_MAX_GROWTH = 22;
  let HALF_CONE_DEG_GROWTH_PER_STRIKE = 1.4;
  let SIDE_OFFSET_DEG = 15;
  let WINDUP_S = 0.0525, STRIKE_S = 0.085;
  let LUNGE_TILE_MUL = 1.5; // First-strike travel budget: the ordinary combo step's full base (not its doubled opener).
  let LUNGE_DISTANCE_GROWTH = 1.1; // Multiplies the unbuffed budget after each committed held strike.
  // First repeat interval is 0.19256 s: one sweeping Triple Strike impact (0.332 × 0.58).
  let NEXT_STRIKE_MIN_S = 0.10, NEXT_STRIKE_BASE_S = 0.21856, NEXT_STRIKE_DECAY_PER_STRIKE = 0.026;
  let MOVE_SPEED_MUL_BASE = 1.15, MOVE_SPEED_MUL_PER_STRIKE = 0.05, MOVE_SPEED_MUL_MAX = 1.9;
  let HOLD_S = 0.49125;
  let GLOW_FULL_S = 3.0; // Used to expand/brighten the Counter-Shield-style weapon glow while the button remains held.
  const GLOW_COLOR = 0xc7a7ff;

  let nextLungeMultiplier = 1; // Cached for the next committed strike and the read-only melee HUD.
  let debugState = { active: false, heldSeconds: 0, glowIntensity: 0, strikes: 0, lastRequestedLungePx: 0, lastEarnedPursuitPx: 0, lastLungeDurationS: 0, lastLungeStarted: false, nextLungeMultiplier: 1, nextStrikeDelayS: 0 }; // Used by mobile-friendly diagnostics.

  function now() { return window.Combat.playerAttackClockSeconds?.() ?? performance.now() / 1000; }
  function clamp01(value) { return Math.max(0, Math.min(1, Number(value) || 0)); }

  function glowIntensityForHold(heldSeconds) {
    return GLOW_FULL_S > 0 ? clamp01(heldSeconds / GLOW_FULL_S) : 1;
  }

  function setGlow(heldSeconds) {
    const intensity = glowIntensityForHold(heldSeconds);
    window.Combat.weaponChargeGlow?.set?.('acceleratingFlurry', Math.max(0.025, intensity), {
      expansion: intensity,
      color: GLOW_COLOR,
      label: 'Accelerating Flurry',
      flowStrength: 1,
      flowSpeed: 10.5,
      overlayMode: 'linear',
      overlayProgress: intensity,
      overlayLevel: 0,
      flare: 0,
      motionTrail: true,
    });
    debugState.heldSeconds = heldSeconds;
    debugState.glowIntensity = intensity;
  }

  function clearGlow() {
    window.Combat.weaponChargeGlow?.clear?.('acceleratingFlurry');
  }

  function register() {
    let active = false;
    let count = 0;
    let nextStrikeAt = -99;
    let startedAt = -1;
    let strikePending = false; // Prevent a new payment while a committed strike still awaits impact.
    let pursuitReceipt = null; // Surviving recipients and ownership of the preceding paid strike (including its echo).
    let stanceSerial = 0; // An old strike finishing after release cannot fund a new hold.

    function speedMul() {
      return active
        ? Math.min(MOVE_SPEED_MUL_MAX, MOVE_SPEED_MUL_BASE + count * MOVE_SPEED_MUL_PER_STRIKE)
        : 1;
    }

    function fireStrike(deps) {
      // A stagger pauses the flurry without consuming a strike/cost. The held
      // glow continues to reflect how long the stance itself has been held.
      if (window.Combat.isStaggered(deps.player)) return;
      // Native movement owns the previous lunge until it ends. Do not spend
      // another strike while that lunge is still active (including frame quantization).
      if (strikePending || window.Combat.hasPlayerStagedAction?.() || window.FeyHypedAttacks?.isReplaying?.(deps.player) || (LUNGE_TILE_MUL > 0 && deps.player.lunging)) return; // A held input must not bypass the paid second strike's lock.

      const shapeStats = (window.WeaponShapeStats?.current?.() || { power: 1, speed: 1, range: 1, efficiency: 1 }); // Held flurry strikes share the current weapon's physical stat profile.
      const effects = window.CombatProgression?.getEffects(
        deps.currentWeaponKey(), 'acceleratingFlurry',
      ) || { afflictions: {}, stats: {} };
      const cost = (COST_BASE + count * COST_PER_STRIKE)
        * (1 + (effects.stats.staminaCostMul || 0)) / shapeStats.efficiency;
      const fundedTempo = window.ResourceSystem?.attackTempoMultiplier?.(deps.player, 'offensiveHeldFlurry') ?? 1; // Snapshot before paying each distinct flurry strike.
      const payment = window.AttackCommit.createPayment(cost, 'Accelerating Flurry', { actionKind: 'offensiveHeldFlurry', abilityId: 'acceleratingFlurry' });
      payment.prepay(); // Half along the windup, half as the strike starts.
      const hypedAttackTempo = window.FeyHypedAttacks?.speedMultiplierForNextAction?.(deps.player, 'acceleratingFlurry') || 1; // Read immediately after the eligible Stamina payment, before the attack-event prepare consumes its credit.
      const timeScale = 1 / (window.Combat.playerAttackSpeed?.(shapeStats.speed, hypedAttackTempo) ?? ((window.ResourceSystem?.getExhaustionSpeed?.(window.Combat.deps?.player) ?? 1) * (shapeStats.speed) * (window.DoubleEdgedCombatTrinkets?.attackSpeed?.() || 1) * (hypedAttackTempo)));
      const burstTempo = fundedTempo * (deps.combatBurstSpeedScale ?? 1); // Keep each lunge, impact and accelerated repeat on one clock.
      const windupS = WINDUP_S * timeScale / burstTempo;
      const strikeS = STRIKE_S * timeScale / burstTempo;
      const nextStrikeDelayS = Math.max(NEXT_STRIKE_MIN_S, NEXT_STRIKE_BASE_S - (count + 1) * NEXT_STRIKE_DECAY_PER_STRIKE) * timeScale / burstTempo; // Shared cadence for the lunge duration cap and next strike.
      const attackDurationS = Math.min(windupS + strikeS, nextStrikeDelayS); // Align travel, visual endpoint and impact at the fastest cadence.
      window.FeyIllusions?.setActionDuration?.(deps.player, attackDurationS); // Each Flurry expenditure owns a precise drift interpolation until its corresponding strike.
      const dirSign = count % 2 === 0 ? -1 : 1;

      const baseAbil = deps.weaponAbility('cut')
        || { damage: 14, rangePx: deps.TILE * 1.05, knockbackPxS: 360 };
      const baseDamage = baseAbil.damage * (DAMAGE_MUL_BASE + count * DAMAGE_MUL_PER_STRIKE)
        * (1 + (effects.stats.damageMul || 0)); // Existing flurry scaling before cross-cutting enchantment modifiers.
      const cachedReach = window.Combat.playerAttackReach?.getAttack('acceleratingFlurry',0,0,deps); // Reuse persistent geometry; current strike growth remains dynamic.
      const rangePx = cachedReach?.rangePx ?? (baseAbil.rangePx * (1 + (effects.stats.rangeMul || 0)) * shapeStats.range);
      const halfConeDeg = HALF_CONE_DEG_BASE
        + Math.min(HALF_CONE_DEG_MAX_GROWTH, count * HALF_CONE_DEG_GROWTH_PER_STRIKE);
      const halfConeRad = Math.min(Math.PI, halfConeDeg * Math.PI / 180 * shapeStats.range * (1 + (effects.stats.coneWidthMul || 0)));
      const baseKnockbackPxS = baseAbil.knockbackPxS
        * (KNOCKBACK_MUL_BASE + count * KNOCKBACK_MUL_PER_STRIKE)
        * (1 + (effects.stats.knockbackMul || 0));
      const strikeAngle = deps.player.angle + dirSign * SIDE_OFFSET_DEG * Math.PI / 180;
      const strikeIndex = count + 1;
      const baseLungePx = (cachedReach?.baseLungePx ?? (deps.TILE * LUNGE_TILE_MUL * Math.max(0, 1 + (effects.stats.lungeMul || 0)))) * nextLungeMultiplier; // Compound the unbuffed distance; progression and attack-event buffs apply once per strike.
      const attackContext = window.CombatAttackEvents?.prepare?.({
        attacker: deps.player,
        weaponKey: deps.currentWeaponKey(),
        abilityId: 'acceleratingFlurry',
        damage: baseDamage,
        afflictionBonuses: effects.afflictions,
        knockbackPxS: baseKnockbackPxS,
        rangePx,
        halfConeRad,
        lungePx: baseLungePx,
        isFlurry: true,
        flurryHitIndex: strikeIndex,
        metadata: { attackAngle: strikeAngle, feyEchoYawOffset: dirSign * SIDE_OFFSET_DEG * Math.PI / 180, fundedTempo },
      }) || { modifiers: { damage: 1, footingDamage: 1, affliction: 1, knockback: 1, lunge: 1 }, afflictionBonuses: effects.afflictions };
      let damage = Math.round((attackContext.damage ?? baseDamage) * (attackContext.modifiers?.damage || 1));
      let knockbackPxS = (attackContext.knockbackPxS ?? baseKnockbackPxS) * (attackContext.modifiers?.knockback || 1);
      const modifiedLungePx = baseLungePx * (attackContext.modifiers?.lunge ?? 1); // Same shared lunge modifier path as combos.
      const authoredLungePx = Number.isFinite(modifiedLungePx) ? Math.max(0, modifiedLungePx) : 0; // Keep growth and buffs separate from earned world-pixel travel.
      const area = deps.getCurrentArea(); // Scope all pursuit receipts to this strike's committed area.
      const combo = window.Combat.comboData; // Reuse the ordinary combo pursuit authority.
      const earnedContacts = pursuitReceipt?.player === deps.player && pursuitReceipt?.weapon === deps.currentWeaponKey() && pursuitReceipt?.area === area
        ? pursuitReceipt.contacts : null; // Spend only this actor/weapon/area's previous receipt, even on a miss.
      const earnedPursuitPx = Math.max(0, combo?.livePursuitDistance?.(earnedContacts, area, deps.hostileObjects) ?? 0);
      pursuitReceipt = null;
      const lungePx = authoredLungePx + earnedPursuitPx;
      const strikeStance = stanceSerial; // Only this hold may inherit the completed impact.
      const strikePlayer = deps.player, strikeWeapon = deps.currentWeaponKey(); // Prevent a world/weapon change from transferring contact credit.
      let impactContacts = null; // Allocated only after a surviving admitted hit.
      function recordPursuitContact(target, distancePx) {
        if (!combo?.pursuitTargetLive?.(target, area)) return;
        impactContacts ||= new Map();
        impactContacts.set(target, Math.max(impactContacts.get(target) || 0, Number.isFinite(distancePx) ? distancePx : 0));
      }
      let attackAfflictions = window.CombatAttackEvents?.scaleAfflictions?.(attackContext.afflictionBonuses || effects.afflictions, attackContext.modifiers?.affliction || 1)
        || effects.afflictions;
      const dmgType = deps.currentWeaponDamageType();
      const impactSize = strikeIndex <= 2 ? 'small' : strikeIndex <= 5 ? 'medium' : 'large';

      deps.triggerWeaponHoldVisual(attackDurationS, {
        anim: 'sweep',
        dirSign,
        windupFrac: windupS / (windupS + strikeS),
        strikeFrac: 1,
        pose: window.AttackPoseTemplates?.poseFor('hatchet_swing'), // The editor's Flurry template.
        holdS: HOLD_S * timeScale / fundedTempo,
        afflictionIds: Object.keys(attackAfflictions),
        coneRangePx: rangePx,
        coneHalfConeRad: halfConeRad,
        coneAngle: strikeAngle,
      });

      // Use the standard camera-directed, collision-aware attack lunge. At
      // high flurry tempo its travel must finish before the next strike starts.
      const lungeDurationS = attackDurationS; // Travel window for this strike only.
      const lungePlanned = lungePx > 0 && lungeDurationS > 0;
      let lungeStarted = false; // Known once the windup completes.
      debugState.lastLungeStarted = false;
      debugState.lastRequestedLungePx = lungePx;
      debugState.lastEarnedPursuitPx = earnedPursuitPx; // Existing Flurry diagnostics distinguish normal growth from knockback pursuit.
      debugState.lastLungeDurationS = lungeDurationS;

      strikePending = true;
      const conditionLease = window.ConditionVisuals?.beginAction?.(deps.player, 'held', { durationMs: (attackDurationS + 0.25) * 1000 }); // Held conditions glow every qualifying swing.
      window.AttackCommit.begin({
        // Combat fires onStrike at windupS, not at windupS + strikeS.
        // Like combo attacks, resolve damage at the visual/lunge endpoint.
        playerAttackTiming: true,
        useVisualRecovery: false, // The authored accelerating cadence, not the decorative hold, owns the repeat lock.
        windupS: attackDurationS,
        strikeS: 0,
        recoverS: Math.max(0, nextStrikeDelayS - attackDurationS),
        deferCompletionThroughEcho: true, // The second physical hit must finish before the held chain commits its next strike.
        getFeyHypedPursuitContacts: () => impactContacts,
        getFeyHypedPursuitPx: () => Math.max(0, combo?.livePursuitDistance?.(impactContacts, area, deps.hostileObjects) ?? 0),
        onFeyHypedEchoHit: recordPursuitContact,
        onComplete: () => {
          window.ConditionVisuals?.endLease?.(conditionLease);
          strikePending = false;
          if (active && stanceSerial === strikeStance && deps.player === strikePlayer && deps.getCurrentArea() === area && deps.currentWeaponKey() === strikeWeapon) pursuitReceipt = impactContacts ? { contacts: impactContacts, player: strikePlayer, weapon: strikeWeapon, area } : null;
        },
        onCancel: action => { window.ConditionVisuals?.endLease?.(conditionLease); strikePending = false; pursuitReceipt = null; if (action?.cancelledByDodge) onHoldEnd(); }, // Cancelled actions cannot fund a pursuit.
        attackContext,
        onStrike: () => {
          if (window.EnchantmentSystem?.beginLivingGustImpact?.(attackContext)) {
            damage = Math.round((attackContext.damage ?? baseDamage) * (attackContext.modifiers?.damage || 1));
            knockbackPxS = (attackContext.knockbackPxS ?? baseKnockbackPxS) * (attackContext.modifiers?.knockback || 1);
            attackAfflictions = window.CombatAttackEvents?.scaleAfflictions?.(attackContext.afflictionBonuses || effects.afflictions, attackContext.modifiers?.affliction || 1)
              || effects.afflictions;
          }
          deps.clearVegetationInAttackCone?.(
            deps.player.x, deps.player.y, strikeAngle, rangePx, halfConeRad,
          );
          let hits = 0, lastName = '';
          const ordinaryHitTargets = new Set(); // Used to keep Living Gust's widened cone knockback-only.
          const aim = deps.getPlayerMeleeAimDirection?.(); // Shared camera/committed reticle aim at the impact position.
          const impactYaw = Number.isFinite(aim?.x) && Number.isFinite(aim?.z) && Math.hypot(aim.x, aim.z) > 1e-6
            ? Math.atan2(aim.z, aim.x) + dirSign * SIDE_OFFSET_DEG * Math.PI / 180 : strikeAngle; // Keep the alternating authored sweep offset.
          const hitGeometry = { rangePx, halfConeRad, yaw: impactYaw, pitch: deps.getPlayerMeleeAimPitch?.() || 0 }; // One 3D cone reused for all candidates, including aerial lunges.
          const probe = window.Combat.createMeleeStrikeProbe?.(deps.player, hitGeometry) || (target => window.Combat.meleeHit(deps.player, target, hitGeometry)); // One strike volume.
          const impactArea = deps.getCurrentArea(); // Preserve the live hit area's existing admission check.
          for (const c of deps.hostileObjects) {
            if (c.health <= 0 || c.areaId !== impactArea) continue;
            if (!probe(c)) continue;

            const healthBefore = Math.max(0, Number(c.health) || 0); // Used by Mirrored Health to reward only damage that truly landed.
            const previousReceipt = c._knockbackCollisionImpact, hitX = c.x, hitY = c.y; // Snapshot the native displacement receipt before damage.
            const applied = deps.damageCreature(c, damage, deps.player.x, deps.player.y, knockbackPxS, { // Explicit false means a dodge or otherwise rejected hit.
              attacker: deps.player, // Explicit source for Attack Power and Tempered Footing.
              meleeContactVerified: true, abilityId: 'acceleratingFlurry', // Identifies the committed hit for authored training objectives.
              tag: dmgType,
              heavy: true,
              footingDamageMultiplier: attackContext.modifiers?.footingDamage || 1,
              afflictionBonuses: attackAfflictions,
            });
            if (applied === false) continue;
            ordinaryHitTargets.add(c);
            recordPursuitContact(c, combo?.landedKnockbackDistance?.(c, previousReceipt, hitX, hitY) ?? 0);
            window.CombatAttackEvents?.hit?.(attackContext, {
              target: c,
              actualDamage: Math.max(0, healthBefore - (Number(c.health) || 0)),
              metadata: { feyPrimaryDamage: damage, feyPrimaryKnockback: knockbackPxS }, // Flurry's count-scaled first hit is the basis of a Hyped copy.
              afflictionBonuses: attackAfflictions,
              isFlurry: true,
              flurryHitIndex: strikeIndex,
            });
            deps.playWeaponHitSfx?.(dmgType, c.x, c.y, c.areaId, undefined, impactSize, false, c);
            hits++;
            lastName = c.def.label;
          }
          window.EnchantmentSystem?.applyPeripheralGust?.(attackContext, ordinaryHitTargets);
          if (hits > 0) {
            if (lungeStarted) window.PlayerLunge?.confirmEnemyHit?.(); // Only a hit belonging to an accepted lunge may renew its aerial permission.
            deps.showToast(
              `Flurry Strike ${strikeIndex}: hit ${hits > 1 ? hits + ' creatures' : 'the ' + lastName}!`,
              true,
            );
            deps.awardWeaponMasteryXp();
          }
        },
        data: {
          meleeThreat: window.Combat.playerMeleeThreat(rangePx, halfConeRad, {
            yaw: strikeAngle,
            lungePx: lungePlanned ? lungePx * (window.ResourceSystem?.movementMultiplier?.(deps.player, 'lunge') ?? 1) : 0, // Denied movement cannot threaten distant enemies.
            source: `Flurry Strike ${strikeIndex}`,
          }),
        },
      }, {
        payment, windupS: attackDurationS * windupS / (windupS + strikeS), lungeS: lungeDurationS,
        lunge: !lungePlanned ? null : () => {
          lungeStarted = deps.beginCombatLunge(lungePx, lungeDurationS, 0, { rangePx, halfConeRad, ...(earnedPursuitPx > 0 ? { comboPursuit: true, comboPursuitPx: earnedPursuitPx, comboPursuitContacts: earnedContacts } : {}) }) !== false; // Native denial still permits the strike but not distance growth.
          debugState.lastLungeStarted = lungeStarted;
          if (!lungeStarted) return;
          const grownMultiplier = nextLungeMultiplier * LUNGE_DISTANCE_GROWTH; // Advance only after actual movement is accepted, never on a cancelled or denied attempt.
          if (Number.isFinite(grownMultiplier)) nextLungeMultiplier = grownMultiplier;
          debugState.nextLungeMultiplier = nextLungeMultiplier;
        },
      });

      count += 1;
      debugState.strikes = count;
      debugState.nextStrikeDelayS = nextStrikeDelayS; // Mobile diagnostics report the effective interval after all speed modifiers.
      nextStrikeAt = now() + nextStrikeDelayS;
    }

    function onHoldStart() {
      active = true;
      stanceSerial++;
      pursuitReceipt = null;
      count = 0;
      nextLungeMultiplier = 1;
      startedAt = now();
      nextStrikeAt = startedAt; // The live held-input callback starts the first windup immediately, subject to the normal strike guards.
      debugState = { active: true, heldSeconds: 0, glowIntensity: 0, strikes: 0, lastRequestedLungePx: 0, lastEarnedPursuitPx: 0, lastLungeDurationS: 0, lastLungeStarted: false, nextLungeMultiplier: 1, nextStrikeDelayS: 0 };
      setGlow(0);
      window.Combat.setMovementSpeedMul(speedMul);
      window.Combat.deps.showToast('Accelerating Flurry started.', true);
    }

    function onHoldUpdate() {
      if (!active) return;
      const heldSeconds = Math.max(0, now() - startedAt);
      setGlow(heldSeconds);
      if (now() < nextStrikeAt) return;
      fireStrike(window.Combat.deps);
    }

    function onHoldEnd() {
      if (!active) return;
      active = false;
      pursuitReceipt = null;
      startedAt = -1;
      clearGlow();
      window.Combat.setMovementSpeedMul(null);
      const n = count;
      debugState.active = false;
      debugState.strikes = n;
      window.Combat.deps.showToast(
        `Accelerating Flurry ended after ${n} strike${n === 1 ? '' : 's'}.`,
        false,
      );
      count = 0;
      nextLungeMultiplier = 1;
      debugState.nextLungeMultiplier = 1;
      debugState.nextStrikeDelayS = 0;
    }

    window.Combat.abilities.register('acceleratingFlurry', {
      label: 'Accelerating Flurry',
      slotFamily: 'hold',
      category: 'offensiveHold',
      updateOnHoldStart: true, // Begin the first windup on the same input handoff as Charged Breaker.
      onHoldStart,
      onHoldUpdate,
      onHoldEnd,
    });
  }

  register();

  window.Combat.flurryDebug = {
    snapshot: () => ({ ...debugState }),
  };

  window.Combat.flurryData = {
    FIRST_STRIKE_DELAY_S,
    COST_BASE,
    COST_PER_STRIKE,
    DAMAGE_MUL_BASE,
    DAMAGE_MUL_PER_STRIKE,
    KNOCKBACK_MUL_BASE,
    KNOCKBACK_MUL_PER_STRIKE,
    HALF_CONE_DEG_BASE,
    HALF_CONE_DEG_MAX_GROWTH,
    HALF_CONE_DEG_GROWTH_PER_STRIKE,
    SIDE_OFFSET_DEG,
    WINDUP_S,
    STRIKE_S,
    LUNGE_TILE_MUL,
    LUNGE_DISTANCE_GROWTH,
    getNextStrikeCount: () => debugState.active ? debugState.strikes : 0, // Read-only next-strike cone growth for the HUD.
    getNextLungeMultiplier: () => nextLungeMultiplier, // Read-only HUD accessor; no per-frame exponentiation or debug snapshot allocation.
    NEXT_STRIKE_MIN_S,
    NEXT_STRIKE_BASE_S,
    NEXT_STRIKE_DECAY_PER_STRIKE,
    MOVE_SPEED_MUL_BASE,
    MOVE_SPEED_MUL_PER_STRIKE,
    MOVE_SPEED_MUL_MAX,
    HOLD_S,
    GLOW_FULL_S,
  };

  window.Combat.applyFlurryConfig = function (cfg) {
    window.Combat?.playerAttackReach?.invalidate?.();
    if (!cfg) return;
    window.BanditCombat?.invalidateReachCache?.(); // Live authoring changes invalidate compiled NPC geometry.
    if (cfg.FIRST_STRIKE_DELAY_S != null) FIRST_STRIKE_DELAY_S = cfg.FIRST_STRIKE_DELAY_S;
    if (cfg.COST_BASE != null) COST_BASE = cfg.COST_BASE;
    if (cfg.COST_PER_STRIKE != null) COST_PER_STRIKE = cfg.COST_PER_STRIKE;
    if (cfg.DAMAGE_MUL_BASE != null) DAMAGE_MUL_BASE = cfg.DAMAGE_MUL_BASE;
    if (cfg.DAMAGE_MUL_PER_STRIKE != null) DAMAGE_MUL_PER_STRIKE = cfg.DAMAGE_MUL_PER_STRIKE;
    if (cfg.KNOCKBACK_MUL_BASE != null) KNOCKBACK_MUL_BASE = cfg.KNOCKBACK_MUL_BASE;
    if (cfg.KNOCKBACK_MUL_PER_STRIKE != null) KNOCKBACK_MUL_PER_STRIKE = cfg.KNOCKBACK_MUL_PER_STRIKE;
    if (cfg.HALF_CONE_DEG_BASE != null) HALF_CONE_DEG_BASE = cfg.HALF_CONE_DEG_BASE;
    if (cfg.HALF_CONE_DEG_MAX_GROWTH != null) HALF_CONE_DEG_MAX_GROWTH = cfg.HALF_CONE_DEG_MAX_GROWTH;
    if (cfg.HALF_CONE_DEG_GROWTH_PER_STRIKE != null) HALF_CONE_DEG_GROWTH_PER_STRIKE = cfg.HALF_CONE_DEG_GROWTH_PER_STRIKE;
    if (cfg.SIDE_OFFSET_DEG != null) SIDE_OFFSET_DEG = cfg.SIDE_OFFSET_DEG;
    if (cfg.WINDUP_S != null) WINDUP_S = cfg.WINDUP_S;
    if (cfg.STRIKE_S != null) STRIKE_S = cfg.STRIKE_S;
    if (Number.isFinite(cfg.LUNGE_TILE_MUL) && cfg.LUNGE_TILE_MUL >= 0) LUNGE_TILE_MUL = cfg.LUNGE_TILE_MUL;
    if (Number.isFinite(cfg.LUNGE_DISTANCE_GROWTH) && cfg.LUNGE_DISTANCE_GROWTH >= 1) LUNGE_DISTANCE_GROWTH = cfg.LUNGE_DISTANCE_GROWTH;
    if (cfg.NEXT_STRIKE_MIN_S != null) NEXT_STRIKE_MIN_S = cfg.NEXT_STRIKE_MIN_S;
    if (cfg.NEXT_STRIKE_BASE_S != null) NEXT_STRIKE_BASE_S = cfg.NEXT_STRIKE_BASE_S;
    if (cfg.NEXT_STRIKE_DECAY_PER_STRIKE != null) NEXT_STRIKE_DECAY_PER_STRIKE = cfg.NEXT_STRIKE_DECAY_PER_STRIKE;
    if (cfg.MOVE_SPEED_MUL_BASE != null) MOVE_SPEED_MUL_BASE = cfg.MOVE_SPEED_MUL_BASE;
    if (cfg.MOVE_SPEED_MUL_PER_STRIKE != null) MOVE_SPEED_MUL_PER_STRIKE = cfg.MOVE_SPEED_MUL_PER_STRIKE;
    if (cfg.MOVE_SPEED_MUL_MAX != null) MOVE_SPEED_MUL_MAX = cfg.MOVE_SPEED_MUL_MAX;
    if (cfg.HOLD_S != null) HOLD_S = cfg.HOLD_S;
    if (cfg.GLOW_FULL_S != null) GLOW_FULL_S = cfg.GLOW_FULL_S;

    Object.assign(window.Combat.flurryData, {
      FIRST_STRIKE_DELAY_S,
      COST_BASE,
      COST_PER_STRIKE,
      DAMAGE_MUL_BASE,
      DAMAGE_MUL_PER_STRIKE,
      KNOCKBACK_MUL_BASE,
      KNOCKBACK_MUL_PER_STRIKE,
      HALF_CONE_DEG_BASE,
      HALF_CONE_DEG_MAX_GROWTH,
      HALF_CONE_DEG_GROWTH_PER_STRIKE,
      SIDE_OFFSET_DEG,
      WINDUP_S,
      STRIKE_S,
      LUNGE_TILE_MUL,
      LUNGE_DISTANCE_GROWTH,
      NEXT_STRIKE_MIN_S,
      NEXT_STRIKE_BASE_S,
      NEXT_STRIKE_DECAY_PER_STRIKE,
      MOVE_SPEED_MUL_BASE,
      MOVE_SPEED_MUL_PER_STRIKE,
      MOVE_SPEED_MUL_MAX,
      HOLD_S,
      GLOW_FULL_S,
    });
  };
})();
