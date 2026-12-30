// Combat combo — the weapon tool's tap-slot 3-step combo, ported from the
// sandbox's swingCombo/pokeCombo. Both register under the 'tap' slot family
// so either can occupy tap1 or tap2; only one is bound per slot at a time
// (combat-loadout.js's DEFAULT_LOADOUT starts tap1 on 'swingCombo').
//
// Damage/range numbers are scaled off the existing 'cut' weapon ability
// (see combatConfig().weaponAbilities.cut in scratchbones-config.js) rather
// than the sandbox's raw pixel/radius prism values, since this game's tile
// scale is unrelated to the sandbox's arena scale. Hit detection reuses the
// game's existing inCone() cone test the same way the legacy cut/slash swing
// does — there's no z-height/prism collision here, per the porting scope.
(() => {
  "use strict";
  if (!window.Combat?.abilities) { console.error('combat-combo.js requires combat-core.js + combat-loadout.js to load first'); return; }

  // A deliberately forgiving 1.8s window: tap again within this long and the
  // combo advances to its next step; wait longer and it resets to step 1.
  let COMBO_RESET_S = 1.8;
  let NPC_COST_MUL = 0.5; // Humanoid AI uses its own flat per-attack cost; only combo swings receive this multiplier.

  // The combo's hit cone (scaled off the shared 'cut' ability's rangePx —
  // see baseAbil below) read as oversized in practice; shrink it here
  // rather than touching 'cut' itself, since flurry/charged breaker/
  // counter-shield all scale off that same shared base and weren't
  // reported as too big. Lunge distance is compensated the other way
  // (bigger, not smaller) so closing the gap still feels aggressive even
  // with the tighter hit cone.
  let RANGE_SCALE = 0.6;
  let LUNGE_SCALE = 1.5;

  const FINISHER_MASTERY_SCALE = 0.5; // Scales only the qualified third hit's scroll/mastery bonuses against the equivalent Quick Attack bonuses.
  const SPECIAL_FINISHER_DAMAGE_MULTIPLIER = 1.5; // A qualified third hit is visibly stronger, even before unlocked mastery bonuses.
  // Populated by attack-values.json through applyComboConfig below. Keeping
  // the fallback empty means an unavailable config produces no override and
  // the shared SFX pipeline retains its neutral pitch.
  const SFX_PITCH_BY_STEP = [];

  // Short forward step layered under each combo swing's windup/strike — see
  // game.js's beginCombatLunge. Expressed as a TILE multiple (per-step
  // `lungeMul` below) so it scales with the game's tile size rather than a
  // raw pixel constant. Originally a flat 0.8 for every step; the 1st step
  // of each combo now lunges 2.0 tiles (half of an earlier 5x pass) while
  // the 2nd/3rd (already-longer-ranged, heavier-knockback) steps lunge only
  // 1.0 tile (a quarter of that same pass) so a combo doesn't keep flinging
  // the player forward step after step. Safe to lunge this far at all now
  // that lunges stop early the instant a hostile enters the step's own hit
  // cone instead of always covering the full distance (see game.js's
  // beginCombatLunge/updateMovement).

  // "Forehand Swing" — authored in the attack-animation editor as a full
  // 6-channel pose (yaw winds the tool back/through, bodyYaw turns the
  // whole torso into the swing). All three sweep combo steps below share
  // this exact pose object: Forehand Swing plays it as-is, Backhand Swing
  // mirrors it (dirSign:-1 negates x/yaw/bodyYaw — same convention as the
  // editor's flipPose()), and Cleave reuses it unmirrored but scaled up
  // (power:1.3) and slowed down for a heavier finisher, instead of any of
  // them needing a separate bespoke animation. game.js's pose-driven swing
  // branch (updateToolMesh) applies this generically.
  // The editor-authored sweep (js/combat/attack-pose-templates.js 'hatchet_swing'),
  // exported below as Combat.poses.SWEEP_POSE for the bandit AI.
  const SWEEP_POSE = window.AttackPoseTemplates?.poseFor('hatchet_swing');

  // holdS: how long (seconds) the swing dwells at its strike pose before
  // easing back to neutral — a per-step config knob, not an engine default.
  // heavy marks the combo finisher for Death Mark application (see
  // combat-death-mark.js's opts.appliesDeathMark) and other heavy semantics;
  // the final-step check in onTap explicitly marks it as a power hit too, so
  // Bruised/Corroded consumption does not depend on that internal
  // classification staying coupled forever.
  // dmgTag below is now UNUSED by onTap (kept only as reference data on
  // each step) — sharp/blunt used to be tagged per combo family (sweeping
  // Blunt, thrusting Sharp) regardless of the actual equipped weapon, which
  // silently mistagged the two real weapons where animation style and
  // material disagree (hatchet: sweep-animated but a sharp weapon;
  // pick-shovel: thrust-animated but blunt). onTap now reads
  // deps.currentWeaponDamageType() instead, matching what the weapon's own
  // loadout/mastery screen already shows for its affliction options.
  // Forehand/Backhand knockbackMul is deliberately very low — a combo's own early
  // hits used to shove a target most of the way out of the next step's
  // range/cone before it could land, which is what actually made 2nd/3rd
  // combo hits feel unreliable (more than cone width or auto-aim ever was).
  // Keeping the opening hits closer to a stagger than a launch, and saving
  // the big shove for Cleave, means the combo has something left to hit by
  // the time the finisher's own knockbackMul (2.4) fires.
  const SWING_STEPS = [
    { name: 'Forehand Swing', damageMul: 0.6, halfConeDeg: 26, rangeMul: 1.0,  knockbackMul: 0.10, staminaCost: 8, windupS: 0.276,  strikeS: 0.056,  anim: 'sweep', dirSign: 1,  pose: SWEEP_POSE, holdS: 0.344, dmgTag: 'blunt', lungeMul: 2.0 },
    { name: 'Backhand Swing', damageMul: 0.75, halfConeDeg: 30, rangeMul: 1.05, knockbackMul: 0.15, staminaCost: 9.5, windupS: 0.276,  strikeS: 0.056,  anim: 'sweep', dirSign: -1, pose: SWEEP_POSE, holdS: 0.344, dmgTag: 'blunt', lungeMul: 1.0 },
    // Cleave is the combo's 3rd step and its `heavy` flag — see the `heavy`
    // handling in onTap below — barely outdamages Backhand Swing on its own
    // (1.35 vs 1.25); its real payoff is the Death Mark it leaves on
    // whatever it hits (see combat-death-mark.js), not its own base damage.
    // Keeps an extra x1.5 knockback bump (2.4) on top of the shared
    // knockback baseline, same as charged breaker/riposte/flurry.
    { name: 'Cleave',         damageMul: 0.81, halfConeDeg: 42, rangeMul: 1.15, knockbackMul: 2.4,  staminaCost: 14, windupS: 0.414, strikeS: 0.084, returnS: 0.24, anim: 'sweep', dirSign: 1, power: 1.3, pose: SWEEP_POSE, holdS: 0.331, dmgTag: 'blunt', heavy: true, lungeMul: 1.0 },
  ];

  // Every poke plays the editor's pickshovel_swing template (comboStepPose
  // below). The template's power rule only scales a SWEEP's body turn, so Long
  // Lunge's power:1.35 does not change its animation -- the player's swing is
  // the reference and enemies now match it. Same low-early-knockback rationale as SWING_STEPS above. Step/Long
  // Thrust's cone also widens a little over Short Thrust's — by the time
  // those land, the target has already reacted to (or been nudged by) the
  // opener, so the follow-ups bias toward forgiving the combo continuing
  // over staying razor-precise.
  const POKE_STEPS = [
    { name: 'Short Thrust', damageMul: 0.57, halfConeDeg: 9,  rangeMul: 1.15, knockbackMul: 0.08, staminaCost: 6.5,  windupS: 0.144, strikeS: 0.072, anim: 'thrust', dirSign: 1, holdS: 0.376, dmgTag: 'sharp', lungeMul: 2.0 },
    { name: 'Step Thrust',  damageMul: 0.69, halfConeDeg: 12, rangeMul: 1.35, knockbackMul: 0.12, staminaCost: 8, windupS: 0.192, strikeS: 0.08, anim: 'thrust', dirSign: 1, holdS: 0.368, dmgTag: 'sharp', lungeMul: 1.0 },
    // Long Lunge is the poke combo's 3rd step and its `heavy` flag — barely
    // outdamages Step Thrust on its own (1.25 vs 1.15); its real payoff is
    // the Death Mark it leaves on whatever it hits, the same way Cleave's
    // does (see combat-death-mark.js). Same extra x1.5 knockback bump as
    // Cleave.
    { name: 'Long Lunge',   damageMul: 0.75, halfConeDeg: 13, rangeMul: 1.65, knockbackMul: 2.85, staminaCost: 12.5, windupS: 0.324, strikeS: 0.096, returnS: 0.28, anim: 'thrust', dirSign: 1, power: 1.35, holdS: 0.346, dmgTag: 'sharp', heavy: true, lungeMul: 1.0 },
  ];

  function now() { return (window.SimClock ? window.SimClock.now() : performance.now()) / 1000; } // Shared sim clock (js/sim-clock.js).

  function powerHitVulnerabilityTotal(entity) {
    const rs = window.ResourceSystem; // Used to detect whether a finisher will actually consume Bruised/Corroded Health for its impact cue.
    if (!rs?.getAffliction || !entity) return 0;
    return (rs.getAffliction(entity, 'bruisedHealth') || 0) + (rs.getAffliction(entity, 'corrodedHealth') || 0);
  }

  // templateId: the attack-animation editor template these steps show (see
  // the editor's ACTION_DEFS), so in-game poses match the editor exactly.
  const COMBO_TEMPLATE_IDS = {}; // Combo id -> attack-editor template, filled by registerCombo.

  // The authored pose a combo step plays, with the editor's power rule already
  // applied (so callers pass power 1). The ONE source for the player's onTap,
  // BanditCombat combo steps and lich casts, so every actor swings a step alike.
  // Allocates a fresh pose: call once per swing, not per frame.
  function comboStepPose(comboId, step) {
    const templateId = COMBO_TEMPLATE_IDS[comboId];
    return (templateId && window.AttackPoseTemplates?.poseFor(templateId, step?.power || 1)) || step?.pose || null;
  }

  // Reuse the real wall-impact displacement receipt, including prone throws and impulse modifiers.
  function landedKnockbackDistance(target, previousReceipt, startX, startY) {
    if (!target || !(target.health > 0) || target._downed || target._deathTransitionStarted) return 0;
    const receipt = target._knockbackCollisionImpact;
    const intended = receipt && receipt !== previousReceipt && Number.isFinite(receipt.intendedPx) ? Math.max(0, receipt.intendedPx) : 0;
    const immediate = Math.hypot(target.x - startX, target.y - startY); // Covers instantaneous branch displacement.
    return Math.max(intended, Number.isFinite(immediate) ? immediate : 0);
  }

  function pursuitTargetLive(target, area, roster) {
    return !!target && target.health > 0 && !target._downed && !target._deathTransitionStarted && !target._denHidden && !target._inCutscene
      && (!area || target.areaId === area)
      && !window.BattleTactics?.hookOwnsMovement?.(target) // A captured or airborne Hook victim is not a legal pursuit target.
      && (!roster || (typeof roster.has === 'function' ? roster.has(target) : typeof roster.includes !== 'function' || roster.includes(target)));
  }
  function livePursuitDistance(contacts, area, roster) {
    let distance = -1; // Distinguish no surviving contact from a valid zero-knockback contact.
    if (contacts) for (const [target, px] of contacts) if (pursuitTargetLive(target, area, roster)) distance = Math.max(distance, px);
    return distance;
  }
  // A pursuit lunge may begin while the previous impact is still moving the victim.
  // Use the real remaining horizontal impulse, not its original full displacement.
  function projectedKnockbackRange(attacker, target, horizonS = Infinity) {
    const dx = target.x - attacker.x, dy = target.y - attacker.y;
    const current = Math.hypot(dx, dy);
    const prone = target.prone && target.proneThrowT > 0;
    const remaining = prone ? target.proneThrowT : target.knockbackT;
    if (!(remaining > 0)) return current;
    const dt = Math.min(remaining, Math.max(0, horizonS));
    const vx = Number(prone ? target.proneThrowVX : target.knockbackVX) || 0;
    const vy = Number(prone ? target.proneThrowVY : target.knockbackVY) || 0;
    // Only delay a stop for a victim moving away, never for one approaching the attacker.
    if (!(dx * vx + dy * vy > 0)) return current;
    return Math.max(current, Math.hypot(dx + vx * dt, dy + vy * dt));
  }

  function knockbackWillLeaveRange(attacker, target, rangePx, horizonS) {
    if (!(target.knockbackT > 0) && !(target.proneThrowT > 0)) return false; // Stationary actors need no extra geometry.
    const projected = projectedKnockbackRange(attacker, target, horizonS);
    return projected > rangePx && projected > Math.hypot(target.x - attacker.x, target.y - attacker.y) + 1e-6;
  }

  const STANDARD_COMBO_REACTION_S = 0.20; // Minimum actionable interval after ordinary standing recovery, between the three default combo hits.
  function standardComboTempoLimit(steps, burstSpeed = 1) {
    const recoveryS = Math.max(0, Number(window.SCRATCHBONES_CONFIG?.game?.combat?.stagger?.maxDurationSeconds ?? .075));
    const burst = Number.isFinite(burstSpeed) && burstSpeed > 0 ? burstSpeed : 1;
    let shortestS = Infinity; // Adjacent default-slot impacts: midpoint of prior Strike hold + next windup/strike.
    for (let i = 1; i < steps.length; i++) {
      const previous = steps[i - 1], next = steps[i];
      const gapS = Math.max(0, Number(previous.holdS) || 0) * .5 + (next.windupS + next.strikeS) / burst;
      if (Number.isFinite(gapS) && gapS > 0) shortestS = Math.min(shortestS, gapS);
    }
    return shortestS / (STANDARD_COMBO_REACTION_S + recoveryS);
  }

  const STANDARD_IMPACTS = Object.freeze([Object.freeze({damage:1,lunge:1,effect:1,knockback:1})]); // Reuse the baseline budget instead of allocating it on every ordinary tap.
  function registerCombo(id, label, steps, templateId) {
    COMBO_TEMPLATE_IDS[id] = templateId;
    let comboIndex = 0;
    let lastTapAt = -99;
    let busyAction = null;
    let lastChoiceSignature = ''; // Invalidates setup when a player changes a maneuver mid-chain.
    let lastPlayer = null; // Identity of the actor owning the entire three-slot chain.
    let lastArea = null; // Setup hits never survive an area transition.
    let impactParity = 0; // Custom chains mirror by physical impact, not by tap number.
    let pursuitContacts = null; // One-use per-target displacement receipts from the previous paid slot.
    let openerLungePx = 0; // Authored opener distance, excluding any pursuit.
    let lastWeaponKey = null; // Switching weapons invalidates the previous weapon's combo and its landed setup hits.
    let firstHits = new Set(); // Exact creatures struck by step one; geometry alone does not count if they dodge.
    let secondHits = new Set(); // Exact creatures struck by step two; a special third hit requires membership in both sets.

    function onTap() {
      if (busyAction) return; // previous step's windup/strike hasn't resolved yet
      const deps = window.Combat.deps;
      const shapeStats = (window.WeaponShapeStats?.current?.() || { power: 1, speed: 1, range: 1, efficiency: 1 }); // Applies this equipped weapon's tempo, stamina, and hit geometry.
      // Footing/impact stagger lockout (see combat-core.js's isStaggered/
      // beginStagger, set by game.js's damagePlayer) — a staggered player
      // can't start a new combo step until it clears.
      if (window.Combat.isStaggered(deps.player)) return;
      const t = now();
      const weaponKey = deps.currentWeaponKey(); // Stable ownership snapshot for this entire three-hit chain.
      const catalog = window.ComboManeuvers; // Optional for legacy test and NPC-only preview consumers.
      const selections = window.Combat.loadout?.getComboManeuvers?.(weaponKey) || [];
      const choiceSignature = selections.join('|'); // Computed only on player input.
      const committedPlayer = deps.player; // A loaded/replaced player cannot inherit a previous actor's paid combo.
      const area = deps.getCurrentArea?.() ?? deps.player?.areaId; // Legacy preview consumers may not expose the live area getter.
      const customChain = !!catalog && selections.some((choice, index) => choice !== catalog.defaults[index]);
      if (t - lastTapAt > COMBO_RESET_S || weaponKey !== lastWeaponKey || choiceSignature !== lastChoiceSignature || area !== lastArea || committedPlayer !== lastPlayer) {
        impactParity = 0;
        comboIndex = 0;
        pursuitContacts = null; openerLungePx = 0;
        firstHits.clear();
        secondHits.clear();
      }
      lastTapAt = t;
      lastWeaponKey = weaponKey;
      lastChoiceSignature = choiceSignature;
      lastArea = area;
      lastPlayer = committedPlayer;
      // Preserve the selected zero-based step before advancing the combo so
      // strike-time consumers receive the identity/pitch of this attack,
      // rather than the next attack in the sequence.
      const comboStep = comboIndex % steps.length;
      const previousDistance = comboStep === 0 ? -1 : livePursuitDistance(pursuitContacts, area, deps.hostileObjects);
      let nextImpactPursuitPx = previousDistance < 0 ? 0 : openerLungePx + previousDistance; // Recheck live recipients on input; consume even on a miss.
      let nextImpactPursuitContacts = comboStep === 0 ? null : pursuitContacts; // The same landed victims bound the next committed travel, not unrelated hostiles.
      pursuitContacts = null;
      if (comboStep === 0) openerLungePx = 0;
      let slotPursuitContacts = null; // Allocate only on a successful contact; keep separate victim budgets.
      const baseStep = steps[comboStep]; // The original slot retains its authoritative balance and weapon style.
      const maneuver = catalog?.get(selections[comboStep]);
      const customized = !!maneuver && !maneuver.isDefault;
      const impacts = customized ? maneuver.impacts : STANDARD_IMPACTS; // Ordinary combos still execute exactly one authored impact.
      let attackOutcome = impacts.length > 1 ? window.ResourceSystem?.createAttackOutcome?.(deps.player) : null; // A multi-impact maneuver is one committed attack for whiff conditions.
      const slotHits = new Set(); // Union of admitted physical impacts and funded echo contacts.
      let echoOnlyHits = null; // Allocate a second contact set only when an actual echo hits a new target.
      const comboEffectLedger = impacts.length > 1 ? new WeakMap() : null; // Fixed enchantment grants carry fractional remainders only within this paid slot.
      const comboIgnitionReceipt = impacts.length > 1 ? {} : null; // At most one spontaneous self-ignition across a maneuver.
      let slotSpecials = 0, slotVegetation = 0, slotMasteryGranted = false; // One slot-wide reward and notification.
      let slotTempo = null; // Freeze the funded attack tempo across the committed maneuver.
      let vaultCommitment = null; // Shared descending-attack receipt across multi-impact or echo-backed combos.
      const isFinisher = comboStep === steps.length - 1; // Used for explicit power-hit vulnerability consumption and its conditional huge impact cue.
      const qualifiedTargets = new Set();
      if (isFinisher) for (const target of firstHits) if (secondHits.has(target) && target.health > 0 && target.areaId === area) qualifiedTargets.add(target); // Dead/area-transferred enemies cannot empower a new finisher.
      const finisherEffects = qualifiedTargets.size ? window.CombatProgression?.getEffects(weaponKey, id + 'Finisher', { includePerks: false }) : null; // Scroll-unlocked Quick Attack payload; inert without a connected chain.
      const finisherStats = {};
      for (const [stat,value] of Object.entries(finisherEffects?.stats || {})) finisherStats[stat] = value * FINISHER_MASTERY_SCALE; // Halve finisher-only stat bonuses, including damage, reach, lunge and cost.
      const configuredPitch = SFX_PITCH_BY_STEP[comboStep];
      const sfxPitch = Number.isFinite(configuredPitch) && configuredPitch > 0 ? configuredPitch : undefined;
      comboIndex = (comboIndex + 1) % steps.length;

      // Every affliction this combo can inflict, and every stat bonus on top
      // of the base numbers below, comes from the player's own chosen
      // upgrades on the equipped weapon's own mastery track (see combat-
      // progression.js) — a fresh, unleveled combo deals plain damage with
      // no afflictions at all.
      const effects = window.CombatProgression?.getEffects(weaponKey, id) || { afflictions: {}, stats: {} };
      const activeStats = { ...effects.stats }; // The ordinary Cleave/Long Lunge always keeps its own mastery modifiers.
      if (qualifiedTargets.size) for (const stat of ['staminaCostMul', 'rangeMul', 'coneWidthMul', 'lungeMul']) activeStats[stat] = (activeStats[stat] || 0) + (finisherStats[stat] || 0); // Conditional attack-wide modifiers are committed before the strike.
      // Sharp/blunt is determined by whichever tool occupies the weapon
      // slot (see TOOL_ITEM_DEFS' own dmgType, and weaponDamageTypeForTool)
      // -- not by step.dmgTag, a per-combo-family value (swingCombo always
      // 'blunt', pokeCombo always 'sharp') that mismatches two of the four
      // real weapons (hatchet is sweep-animated but sharp; pick-shovel is
      // thrust-animated but blunt). The loadout/mastery screen already
      // shows each weapon's real afflictions this way; combat itself needs
      // to match it, for both the affliction dealt and the impact sound.
      const dmgType = deps.currentWeaponDamageType();

      // Never refuses for lack of stamina — overspending pushes into
      // Exhausted (see resource-system.js's spendStamina) instead of
      // blocking the swing. Exhausted's reduced speed (getExhaustionSpeed)
      // then slows this swing's own windup/strike/return down instead,
      // same as the source demo's "the same multiplier slows attack
      // cooldown" rule.
      function cancelSlot() {
        if (vaultCommitment) window.BattleTactics?.finishComboVault?.(committedPlayer, vaultCommitment);
        if (attackOutcome) window.ResourceSystem?.finishAttackOutcome?.(attackOutcome, !attackOutcome.contact);
        busyAction = null; comboIndex = 0; impactParity = 0; pursuitContacts = null; openerLungePx = 0; firstHits.clear(); secondHits.clear(); lastTapAt = -99;
      }
      function validSlot() {
        return deps.player === committedPlayer && window.Combat.deps?.player === committedPlayer
          && deps.currentWeaponKey() === weaponKey && (deps.getCurrentArea?.() ?? deps.player?.areaId) === area
          && (!deps.getHeldMode || deps.getHeldMode() === 'tool') && (!deps.getActiveTool || deps.getActiveTool() === 'weapon')
          && !window.Combat.isStaggered(deps.player) && !deps.player.prone && !deps.player._downed && !window.PlayerDowned?.isDowned?.()
          && !(Number(deps.player.health) <= 0) && !window.Combat.loadout?.isMounted?.()
          && (window.Combat.loadout?.getComboManeuvers?.(weaponKey) || []).join('|') === choiceSignature;
      }
      let hypedCarry = null; // Every strike of a doubled multi-strike attack is doubled.
      function runImpact(impactIndex) {
      if (customChain && !validSlot()) { cancelSlot(); return; }
      const impact = impacts[impactIndex]; // Each physical hit has its own damage, effects and lunge allocation.
      const finalImpact = impactIndex === impacts.length - 1;
      const circular = customized && maneuver.geometry === 'circle';
      const step = customized ? catalog.impactStep(baseStep, maneuver, impactIndex) : baseStep; // One shared authored step resolver, also used by the editor.
      const dirSign = customChain && (step.anim === 'sweep' || impacts.length > 1) ? (impactParity % 2 ? -1 : 1) : step.dirSign; // Preserve exact default forms unless a custom chain is equipped.
      if (customChain) impactParity++;
      const unshackledTempo = impactIndex === 0 ? (window.ResourceSystem?.attackTempoMultiplier?.(deps.player, 'combatCombo') ?? 1) : 1; // Snapshot before the combo payment consumes the reserve.
      // Weapon-only Stamina trade-offs preserve the latest active stage multipliers. Half along the windup, half as the strike starts.
      const payment = impactIndex !== 0 ? null : window.AttackCommit.createPayment(step.staminaCost * (1 + (activeStats.staminaCostMul || 0)) / shapeStats.efficiency, step.name, { actionKind: 'combatCombo', abilityId: id, heavy: !!baseStep.heavy });
      payment?.prepay();
      const hypedAttackTempo = impactIndex === 0 ? (window.FeyHypedAttacks?.speedMultiplierForNextAction?.(deps.player, id) || 1) : 1; // Read immediately after the eligible Stamina payment, before the attack-event prepare consumes its credit.
      const requestedTempo = window.Combat.playerAttackSpeed?.(shapeStats.speed, unshackledTempo) ?? ((window.ResourceSystem?.getExhaustionSpeed?.(window.Combat.deps?.player) ?? 1) * (shapeStats.speed) * (window.DoubleEdgedCombatTrinkets?.attackSpeed?.() || 1) * unshackledTempo);
      const tempoLimit = customChain ? Infinity : standardComboTempoLimit(steps, deps.combatBurstSpeedScale ?? 1); // Only standard chains reserve the anti-stunlock window; specialized multi-hit maneuvers keep their authored cadence.
      const timeScale = slotTempo ?? (1 / (Math.min(requestedTempo, tempoLimit) * hypedAttackTempo)); // Halving each strike is not capped: there are two of them.
      if (!customChain) window.Combat.comboData.lastStandardTempo = { comboId: id, requestedTempo, appliedTempo: 1 / timeScale, hypedTempo: hypedAttackTempo, tempoLimit, reactionS: STANDARD_COMBO_REACTION_S }; // Readable in existing in-page combat diagnostics/console.
      slotTempo = timeScale;
      if (impactIndex === 0 && (impacts.length > 1 || hypedAttackTempo > 1)) vaultCommitment = window.BattleTactics?.beginComboVault?.(committedPlayer) || null;
      if (hypedAttackTempo > 1 && !attackOutcome) attackOutcome = window.ResourceSystem?.createAttackOutcome?.(committedPlayer); // Primary and echo share one hit/miss receipt even for a standard attack.
      const burstSpeed = deps.combatBurstSpeedScale ?? 1; // Stretch only the lunge-aligned windup and strike, not the authored recovery.
      const windupS = step.windupS * timeScale / burstSpeed;
      const strikeS = step.strikeS * timeScale / burstSpeed;
      const returnS = (step.returnS || 0) * timeScale;
      window.FeyIllusions?.setActionDuration?.(deps.player, windupS + strikeS + returnS); // Stamina-spend disorientation eases across this exact authored combo, including its recovery.

      const baseAbil = deps.weaponAbility('cut') || { damage: 14, rangePx: deps.TILE * 1.05, knockbackPxS: 360 };
      const cachedReach = window.Combat.playerAttackReach?.getAttack(id,comboStep,impactIndex,deps); // Static geometry for this exact combo impact.
      const normalRangePx = cachedReach?.rangePx ?? (baseAbil.rangePx * step.rangeMul * RANGE_SCALE * (1 + (effects.stats.rangeMul || 0)) * shapeStats.range); // Normal third-hit geometry, also used for enemies that missed either setup attack.
      const normalHalfConeRad = circular ? Math.PI : Math.min(Math.PI, step.halfConeDeg * Math.PI / 180 * shapeStats.range * (1 + (effects.stats.coneWidthMul || 0))); // Stops conditional reach upgrades leaking to unrelated targets.
      const rangePx = qualifiedTargets.size ? baseAbil.rangePx * step.rangeMul * RANGE_SCALE * (1 + (activeStats.rangeMul || 0)) * shapeStats.range : normalRangePx;
      const halfConeRad = circular ? Math.PI : Math.min(Math.PI, step.halfConeDeg * Math.PI / 180 * shapeStats.range * (1 + (activeStats.coneWidthMul || 0)));
      const baseLungePx = (!qualifiedTargets.size ? cachedReach?.baseLungePx : null) ?? (deps.TILE * step.lungeMul * LUNGE_SCALE * (1 + (activeStats.lungeMul || 0))); // Existing lunge computation remains authoritative before cross-cutting attack modifiers.
      const baseAfflictions = impact.effect !== 1 ? Object.fromEntries(Object.entries(effects.afflictions || {}).map(([key, value]) => [key, value * impact.effect])) : effects.afflictions; // The total ordinary mastery payload is not multiplied by the number of hits.
      const attackContext = window.CombatAttackEvents?.prepare?.({
        attacker: deps.player,
        weaponKey: deps.currentWeaponKey(),
        abilityId: id,
        damage: baseAbil.damage * step.damageMul * (1 + (effects.stats.damageMul || 0)),
        afflictionBonuses: baseAfflictions,
        knockbackPxS: baseAbil.knockbackPxS * step.knockbackMul * (1 + (effects.stats.knockbackMul || 0)),
        rangePx: normalRangePx,
        halfConeRad: normalHalfConeRad,
        lungePx: baseLungePx,
        comboStep: comboStep + 1,
        comboFinisher: isFinisher && finalImpact,
        metadata: { attackAngle: deps.player.angle, ...(hypedCarry ? { feyHypedCarry: hypedCarry } : {}), ...(customChain ? {comboManeuverId: maneuver?.id, comboImpactIndex: impactIndex + 1, comboImpactCount: impacts.length, comboEffectScale: impact.effect, comboFootingScale: maneuver?.footingScale ?? 1, comboCircular: circular, comboChoiceSignature: choiceSignature, comboEffectLedger, comboIgnitionReceipt} : {}) },
      }) || { modifiers: { damage: 1, footingDamage: 1, affliction: 1, knockback: 1, lunge: 1 }, afflictionBonuses: baseAfflictions };
      hypedCarry = attackContext.metadata?.feyHypedCarry || null;
      // Multi-hit damage uses fractional Health units (the resource owner already rounds to tenths).
      // Independent whole-number rounding could otherwise manufacture or erase damage on weak weapons.
      const roundDamage = impacts.length > 1 ? value => value : Math.round;
      let damage = roundDamage((attackContext.damage ?? baseAbil.damage * step.damageMul * (1 + (effects.stats.damageMul || 0))) * (attackContext.modifiers?.damage || 1));
      let knockbackPxS = (attackContext.knockbackPxS ?? baseAbil.knockbackPxS * step.knockbackMul * (1 + (effects.stats.knockbackMul || 0))) * (attackContext.modifiers?.knockback || 1);
      const authoredLungePx = baseLungePx * (attackContext.modifiers?.lunge || 1);
      const earnedPursuitPx = nextImpactPursuitPx; // World pixels: do not multiply the earned distance by lunge modifiers again.
      const earnedPursuitContacts = nextImpactPursuitContacts; // Consumed alongside the numeric displacement credit.
      nextImpactPursuitPx = 0;
      nextImpactPursuitContacts = null;
      const lungePx = authoredLungePx + earnedPursuitPx;
      if (comboStep === 0) openerLungePx += authoredLungePx;
      const echoBonuses = new Map(); // Target -> the finisher bonus its first strike earned, repeated by a Hyped second strike.
      let impactContacts = null; // This impact alone funds an interior follow-up or echo.
      let impactKnockbackPx = 0; // Copyable diagnostics; actual credits use live recipients.
      function recordPursuitContact(target, distancePx) {
        if (!pursuitTargetLive(target, area)) return;
        const px = Math.max(0, Number.isFinite(distancePx) ? distancePx : 0);
        impactKnockbackPx = Math.max(impactKnockbackPx, px);
        if (!isFinisher) { slotPursuitContacts ||= new Map(); slotPursuitContacts.set(target, Math.max(slotPursuitContacts.get(target) || 0, px)); }
        impactContacts ||= new Map(); impactContacts.set(target, Math.max(impactContacts.get(target) || 0, px));
      }
      let attackAfflictions = window.CombatAttackEvents?.scaleAfflictions?.(attackContext.afflictionBonuses || baseAfflictions, attackContext.modifiers?.affliction || 1)
        || baseAfflictions;

      // returnS (set on a combo's final step) stretches the cosmetic swing's
      // tail so a finisher eases back to neutral instead of snapping — earlier
      // steps have no returnS, so they keep snapping (masked by the next tap).
      const totalVisual = windupS + strikeS + returnS;
      deps.triggerWeaponHoldVisual(totalVisual, {
        anim: step.anim,
        dirSign,
        windupFrac: windupS / totalVisual,
        strikeFrac: (windupS + strikeS) / totalVisual,
        power: 1, // poseFor already applied the editor's power rule to this pose.
        pose: customized ? (window.ComboManeuvers?.poseFor?.(maneuver.id, step.anim, step.power || 1) || comboStepPose(id, step)) : comboStepPose(id, step),
        holdS: (step.holdS || 0) * timeScale,
        afflictionIds: Object.keys(attackAfflictions),
        afflictions: attackAfflictions,
        coneRangePx: rangePx,
        coneHalfConeRad: halfConeRad,
        coneAngle: deps.player.angle,
      });

      // Short step forward, taken once the windup completes — stops early the
      // moment a hostile is inside this step's own hit cone instead of always
      // covering the full lunge distance (see game.js's
      // beginCombatLunge/updateMovement). The strike follows it.
      let lungeOriginX = deps.player.x, lungeOriginY = deps.player.y; // Report actual distance at the impact without adding a movement tick.
      let lungeAccepted = false, plannedLungePx = null; // Camera-adjusted movement budget at acceptance.
      function startLunge() {
        lungeOriginX = deps.player.x; lungeOriginY = deps.player.y;
        lungeAccepted = deps.beginCombatLunge(lungePx, windupS + strikeS, 0, { rangePx: normalRangePx, halfConeRad: normalHalfConeRad, ...(vaultCommitment ? { vaultComboCommitment: vaultCommitment } : {}), ...(earnedPursuitPx > 0 ? { comboPursuit: true, comboPursuitPx: earnedPursuitPx, comboPursuitBasePx: comboStep > 0 && impactIndex === 0 ? openerLungePx : 0, comboPursuitContacts: earnedPursuitContacts } : {}) }) !== false; // Don't stop the lunge early on a bystander who only appears inside the conditional finisher's bonus reach.
        plannedLungePx = lungeAccepted && Number.isFinite(deps.player.lungeDistancePx) ? deps.player.lungeDistancePx : null;
      }

      // The pose reaches its authored Strike endpoint only after BOTH the
      // windup and strike interpolation intervals. Firing gameplay impact at
      // windupS made the trail/damage read as the strike pose, then the weapon
      // raced onward for strikeS and froze on its real Strike during Hold —
      // visually inventing a fourth, unrelated-looking pose in gameplay that
      // the animation editor (which has no hit event) never showed.
      const impactAtS = windupS + strikeS;
      let slotResolved = false, feedbackSent = false; // Delay a funded final-impact echo's feedback until its real outcome.
      function finishSlotFeedback() {
        if (feedbackSent || !slotResolved) return;
        feedbackSent = true;
          if (comboStep === 0) firstHits = slotHits; // A miss clears step-one eligibility even if a previous sequence hit.
          else if (comboStep === 1) secondHits = slotHits;
          else {
            window.Combat.comboData.lastSpecialFinisher = { comboId: id, weaponKey, qualifiedTargets: qualifiedTargets.size, specialProcs: slotSpecials, ordinaryHits: slotHits.size - slotSpecials, at: performance.now() }; // Copyable mobile diagnostics.
            firstHits.clear();
            secondHits.clear();
          }
          const totalHits = slotHits.size; // Distinct creatures, not repeated impacts.
          const name = totalHits === 1 ? slotHits.values().next().value?.def?.label || 'creature' : '';
          const msg = totalHits > 0
            ? (totalHits > 1 ? `${step.name}: hit ${totalHits} creatures!` : `${step.name}: hit the ${name}!`)
            : slotVegetation > 0
              ? `${step.name}: cut ${slotVegetation} vegetation tile${slotVegetation === 1 ? '' : 's'} into mulch.`
            : `${step.name} connects with nothing.`;
          // silent: every swing already has its own weapon swing/impact
          // sfx — the generic confirm/error chime on top of that, on every
          // single hit or miss, was redundant and noisy.
          deps.showToast?.(slotSpecials > 0 ? `${msg} — Special Finisher!` : msg, totalHits > 0 || slotVegetation > 0, true);
      }
      const stagedAction = window.AttackCommit.begin({ // Capture the engine return before claiming a busy action: it may cancel synchronously for player action locks.
        playerAttackTiming: true,
        useVisualRecovery: !customized || finalImpact, // Interior impacts own their authored short cadence rather than the decorative hold.
        deferCompletionThroughEcho: true, // Resolve funded echo contact before releasing any combo slot, including a standard opener.
        onFeyHypedEchoTarget: target => echoBonuses.get(target)?.(),
        onFeyHypedEchoHit: (target, distancePx = 0) => { if (!slotHits.has(target)) { (echoOnlyHits ||= new Set()).add(target); slotHits.add(target); } recordPursuitContact(target, distancePx); }, // No extra mastery, mark or special effect is awarded here.
        getFeyHypedPursuitContacts: () => impactContacts, // Echoes predict only from their own primary hit recipients.
        getFeyHypedPursuitPx: () => Math.max(0, livePursuitDistance(impactContacts, area, deps.hostileObjects)), // A paid echo can chase its own primary shove, never re-spend the previous slot's credit.
        windupS: impactAtS,
        strikeS: 0,
        recoverS: 0,
        attackContext,
        onStrike: action => {
          if (customChain && !validSlot()) { action?.cancel?.(); cancelSlot(); return; }
          if (window.EnchantmentSystem?.beginLivingGustImpact?.(attackContext)) {
            damage = roundDamage((attackContext.damage ?? baseAbil.damage * step.damageMul * (1 + (effects.stats.damageMul || 0))) * (attackContext.modifiers?.damage || 1));
            knockbackPxS = (attackContext.knockbackPxS ?? baseAbil.knockbackPxS * step.knockbackMul * (1 + (effects.stats.knockbackMul || 0))) * (attackContext.modifiers?.knockback || 1);
            attackAfflictions = window.CombatAttackEvents?.scaleAfflictions?.(attackContext.afflictionBonuses || baseAfflictions, attackContext.modifiers?.affliction || 1)
              || baseAfflictions;
          }
          const vegetationCleared = deps.clearVegetationInAttackCone?.(deps.player.x, deps.player.y, deps.player.angle, rangePx, halfConeRad) || 0; // Used for accurate hit feedback when the cone only cuts growth.
          let hits = 0, lastName = '';
          const ordinaryHitTargets = new Set(); // Used after the ordinary hit loop so Living Gust can affect only the widened peripheral cone without duplicating normal damage.
          let specialProcs = 0; // Per-strike count for sound feedback and mobile diagnostics.
          const quickBonusPower = Number(window.Combat.quickAttackData?.BONUS_EFFECT_POWER_MULTIPLIER); // The same configurable bonus multiplier that Quick Attacks use; zero remains a valid tuning value.
          const bonusPower = (Number.isFinite(quickBonusPower) ? Math.max(0, quickBonusPower) : 2) * FINISHER_MASTERY_SCALE; // Qualified finisher afflictions, debuffs and instant effects get half of Quick Attack strength.
          const strikeArea = deps.getCurrentArea?.() ?? deps.player?.areaId; // One area/aim/time snapshot per strike, not per hostile.
          const strikeYaw = deps.player.angle;
          const strikePitch = deps.getPlayerMeleeAimPitch?.() || 0; // Full-circle collision is pitch-independent; lunge travel can aim vertically.
          const strikeNow = performance.now();
          const normalOpts = {rangePx:normalRangePx,halfConeRad:normalHalfConeRad,yaw:strikeYaw,pitch:strikePitch};
          const specialOpts = rangePx === normalRangePx && halfConeRad === normalHalfConeRad ? normalOpts : {rangePx,halfConeRad,yaw:strikeYaw,pitch:strikePitch};
          let normalProbe = null, specialProbe = null; // Lazy shared collider per distinct geometry; no work if no viable targets exist.
          const createProbe = opts => window.Combat.createMeleeStrikeProbe?.(deps.player, opts) || (target => window.Combat.meleeHit(deps.player,target,opts));
          for (const c of deps.hostileObjects) {
            if (!c || c.health <= 0 || c.areaId !== strikeArea || c._denHidden || Number(c.invulnUntil) > strikeNow) continue; // Unexposed den wildlife cannot be struck by a wide or repeated attack.
            const specialProc = isFinisher && qualifiedTargets.has(c);
            const firstContact = !slotHits.has(c) || echoOnlyHits?.has(c); // An echo-only hit does not consume the ordinary finisher mastery receipt.
            const specialOnce = specialProc && firstContact; // Discrete finisher effects are awarded once per target per slot. // Third hit must reconnect with the same enemy that took both openers.
            const probe = specialProc && specialOpts !== normalOpts
              ? (specialProbe ||= createProbe(specialOpts))
              : (normalProbe ||= createProbe(normalOpts)); // Unqualified targets never inherit conditional reach.
            if (!probe(c)) continue;
            const vulnerabilityBefore = isFinisher && finalImpact ? powerHitVulnerabilityTotal(c) : 0; // Used before this hit's own affliction payload can replace consumed buildup.
            const healthBefore = Math.max(0, Number(c.health) || 0); // Used to report post-mitigation damage to Mirrored Health and other post-hit observers.
            const pronePower = specialOnce ? (window.ResourceSystem?.getProneAttackMultiplier?.(c) ?? 1) : 1; // Snapshot before a possible Knockdown so the proc cannot empower itself.
            let bleedoutBudget = 0; // Snapshot the old Bleeding only; a rejected contact must not consume it.
            const hitAfflictions = { ...attackAfflictions }; // Never contaminate unqualified Cleave/Long Lunge targets with bonus effects.
            if (specialProc) {
              for (const [effectId, amount] of Object.entries(finisherEffects?.quickBonusAfflictions || {})) {
                hitAfflictions[effectId] = (hitAfflictions[effectId] || 0) + amount * (attackContext.modifiers?.affliction || 1) * bonusPower * impact.effect;
              }
              if (specialOnce) for (const effect of finisherEffects?.quickBonusInstantEffects || []) if (effect.id === 'bleedout') {
                const amount = Math.max(0, (Number(effect.amount) || 0) * (Number.isFinite(Number(effect.power)) ? Number(effect.power) : 1) * bonusPower * pronePower); // Same pre-hit Bleedout calculation as conditional Quick Attacks.
                bleedoutBudget += amount * (attackContext.metadata?.feyHypedShare ?? 1); // A doubled finisher splits it.
              }
            }
            if (bleedoutBudget > 0) bleedoutBudget = Math.min(bleedoutBudget, Math.max(0, Number(window.ResourceSystem?.getAffliction?.(c,'bleedingHealth')) || 0));
            const actualDamage = specialProc ? roundDamage(damage * SPECIAL_FINISHER_DAMAGE_MULTIPLIER * (1 + (finisherStats.damageMul || 0))) : damage; // Unqualified targets retain normal third-hit damage.
            const actualKnockback = specialProc ? knockbackPxS * Math.max(0, 1 + (finisherStats.knockbackMul || 0)) : knockbackPxS;
            const previousKnockback = c._knockbackCollisionImpact, hitX = c.x, hitY = c.y; // Snapshot only an admitted geometry contact.
            const applied = deps.damageCreature(c, actualDamage, deps.player.x, deps.player.y, actualKnockback, {
              meleeContactVerified: true, // The committed 3D strike already admitted this geometry.
              attacker: deps.player, // Explicit source for Attack Power and Tempered Footing.
              abilityId: id, // Identifies the committed hit for authored training objectives.
              tag: dmgType,
              heavy: step.heavy,
              footingDamageMultiplier: (attackContext.modifiers?.footingDamage || 1) * (customized ? maneuver.footingScale : 1),
              // Only the combo's heavy finisher (Cleave/Long Lunge) leaves a
              // Death Mark on whatever it hits — see combat-death-mark.js's
              // applyDamageWithDeathMark, which reads this flag both to add
              // the mark and to exempt this hit from consuming any marks
              // already on the target (so stacks can climb past 1).
              appliesDeathMark: step.heavy,
              consumeHealthVulnerability: isFinisher && finalImpact, // The heavy final hit owns the sole power-hit vulnerability consumption.
              afflictionBonuses: hitAfflictions,
              specialComboFinisher: specialProc, // Distinguishes the qualified bonus from the ordinary heavy third hit.
            });
            if (applied === false) continue; // Rejected contacts do not qualify later slots or grant mastery.
            recordPursuitContact(c, landedKnockbackDistance(c, previousKnockback, hitX, hitY));
            const acceptedHealthDamage = Math.max(0, healthBefore - (Number(c.health) || 0)); // Exclude subsequent Bleedout from damage-derived enchantment healing.
            const share = attackContext.metadata?.feyHypedShare ?? 1; // Each strike of a doubled attack applies its share, stack counts rounded up.
            const applyFinisherBonus = () => {
              if (bleedoutBudget > 0 && c.health > 0) window.ResourceSystem?.bleedOut?.(c, bleedoutBudget, { source: 'Combo: Special Finisher' }); // Only admitted hits consume pre-existing Bleeding.
              if (specialOnce && c.health > 0) for (const debuff of finisherEffects?.quickBonusDebuffs || []) {
                const stacks = debuff.id === 'knockdown' ? 1 : (window.Combat.quickAttackData?.STANDARD_MASTERY_STACKS ?? 16) * FINISHER_MASTERY_SCALE; // Half the standard grant; duration-only Knockdown is unchanged.
                window.ResourceSystem?.applyTimedDebuff?.(c, debuff.id, debuff.durationS, {
                  stacks: share === 1 ? stacks : Math.ceil(stacks * share - 1e-9),
                  power: (Number.isFinite(Number(debuff.power)) ? Number(debuff.power) : 1) * (debuff.id === 'knockdown' ? FINISHER_MASTERY_SCALE * share : bonusPower) * pronePower, // Knockdown scales duration via power, rather than using the regular debuff severity multiplier.
                  fromX: deps.player.x, fromY: deps.player.y,
                  source: 'Combo: Special Finisher',
                }); // Reuse existing timed-debuff stacking, including additive Knockdown durations.
              }
            };
            applyFinisherBonus();
            if (specialProc && attackContext.metadata?.feyHypedShare != null) echoBonuses.set(c, applyFinisherBonus);
            ordinaryHitTargets.add(c);
            slotHits.add(c);
            echoOnlyHits?.delete(c);
            window.CombatAttackEvents?.hit?.(attackContext, {
              target: c,
              actualDamage: acceptedHealthDamage,
              metadata: { feyPrimaryDamage: actualDamage, feyPrimaryKnockback: actualKnockback, ...(customChain ? {comboFlourishEligible: finalImpact} : {}) }, // Sends the fully mastered pre-mitigation strike magnitude to a possible second Hyped swing.
              afflictionBonuses: hitAfflictions,
              comboStep: comboStep + 1,
              comboFinisher: isFinisher && finalImpact,
              comboSpecialFinisher: specialProc, // Cross-cutting observers can distinguish an earned special from ordinary Cleave/Long Lunge.
            });
            const impactSize = specialOnce || (isFinisher && finalImpact && vulnerabilityBefore > 0) ? 'huge' : ['small', 'medium', 'large'][comboStep]; // A finisher escalates only when it actually had vulnerability available to consume.
            deps.playWeaponHitSfx?.(dmgType, c.x, c.y, c.areaId, sfxPitch, impactSize, false, c);
            if (specialOnce) { specialProcs++; window.AudioSystem?.playComboFinisherBonusSfx?.(c.x, c.y, c.areaId, c); } // Only qualified third hits receive the faster, double anime-slash cue.
            hits++;
            lastName = c.def.label;
          }
          window.EnchantmentSystem?.applyPeripheralGust?.(attackContext, ordinaryHitTargets);
          slotSpecials += specialProcs;
          slotVegetation += vegetationCleared;
          if (hits > 0) {
            if (!customized || lungeAccepted) window.PlayerLunge?.confirmEnemyHit?.(); // Only actual hits from accepted lunges authorize aerial chaining.
          }
          if (hits > 0 && !slotMasteryGranted) { deps.awardWeaponMasteryXp(); slotMasteryGranted = true; }
          window.Combat.comboData.lastManeuver = {maneuverId: maneuver?.id, comboStep: comboStep+1, impact: impactIndex+1, impactCount: impacts.length, hits: slotHits.size, requestedLungePx: lungePx, authoredLungePx, earnedPursuitPx, plannedLungePx, lungeDurationS: windupS + strikeS, traveledLungePx: lungeAccepted ? Math.hypot(deps.player.x-lungeOriginX,deps.player.y-lungeOriginY) : 0, knockbackDistancePx: impactKnockbackPx, lungeAccepted, circular, dirSign, at: performance.now()}; // Mobile diagnostics.
          if (finalImpact) { slotResolved = true; if (!attackContext.metadata?.feyHypedId) finishSlotFeedback(); }
        },
        onComplete: () => {
          if (customChain && !validSlot()) { cancelSlot(); return; }
          busyAction = null;
          if (!finalImpact) { nextImpactPursuitPx = Math.max(0, livePursuitDistance(impactContacts, area, deps.hostileObjects)); nextImpactPursuitContacts = impactContacts; runImpact(impactIndex + 1); return; }
          const slotKnockbackPx = isFinisher ? impactKnockbackPx : livePursuitDistance(slotPursuitContacts, area, deps.hostileObjects);
          pursuitContacts = !isFinisher && slotKnockbackPx >= 0 ? slotPursuitContacts : null;
          const earnedPx = pursuitContacts ? openerLungePx + slotKnockbackPx : 0;
          if (isFinisher) openerLungePx = 0;
          window.Combat.comboData.lastPursuit = { comboId:id, comboStep:comboStep+1, earnedPx, knockbackPx:Math.max(0,slotKnockbackPx), openerPx:openerLungePx, at:now() }; // Mobile diagnostics.
          finishSlotFeedback(); // For a paid single-impact combo, includes an admitted echo before final diagnostics.
           if (vaultCommitment) window.BattleTactics?.finishComboVault?.(committedPlayer, vaultCommitment);
          if (attackOutcome) window.ResourceSystem?.finishAttackOutcome?.(attackOutcome);
          lastTapAt = now(); // Full combo window begins after the last paid impact/echo.
          if (customChain && isFinisher) impactParity = 0;
        },
        onCancel: cancelSlot, // A stagger/cancel cannot preserve earned setup hits.
        data: {
          comboId: id, comboStep, sfxPitch,
          ...(vaultCommitment ? {vaultComboCommitment: vaultCommitment} : {}), // All paid impacts share one dive outcome.
          ...(attackOutcome ? {attackOutcome} : {}), // Shared ResourceSystem outcome is owned by this slot, not by the individual staged action.
          meleeThreat: window.Combat.playerMeleeThreat(rangePx, halfConeRad, {
            yaw: deps.player.angle,
            lungePx,
            source: step.name,
          }),
        },
      }, { payment, windupS, lungeS: windupS + strikeS, lunge: lungePx > 0 ? startLunge : null });
      busyAction = stagedAction && !stagedAction.cancelled && stagedAction.phase !== 'done' ? stagedAction : null; // Synchronous cancel/zero-duration completion must not re-arm a dead action.
      if (!busyAction) cancelSlot(); // Failed action creation must not preserve phantom setup hits.
      }
      runImpact(0);
    }

    window.Combat.abilities.register(id, { label, slotFamily: 'tap', category: 'combo', onTap });
  }

  registerCombo('swingCombo', '3-Swing Combo', SWING_STEPS, 'hatchet_swing');
  registerCombo('pokeCombo', '3-Poke Combo', POKE_STEPS, 'pickshovel_swing');

  // Shared with other sweep-style abilities (e.g. combat-flurry.js) so every
  // sweeping attack uses this same authored pose rather than each falling
  // back to updateToolMesh's older hardcoded default sweep arc.
  window.Combat.poses = { SWEEP_POSE };
  // Read-only data export — lets a non-player attacker (game.js's bandit AI)
  // deal damage using these exact same step numbers without this module
  // needing to know anything about who's swinging. onTap above stays the
  // only thing that actually executes a PLAYER swing; this is just the data.
  // Keyed by the same ability ids ('swingCombo'/'pokeCombo') a loadout slot
  // stores, not the raw step-array constant names, so a lookup by loadout
  // value works directly.
  window.Combat.comboStepPose = comboStepPose;
  window.Combat.comboData = { swingCombo: SWING_STEPS, pokeCombo: POKE_STEPS, sfxPitchByStep: SFX_PITCH_BY_STEP, RANGE_SCALE, LUNGE_SCALE, COMBO_RESET_S, NPC_COST_MUL, standardComboTempoLimit, landedKnockbackDistance, pursuitTargetLive, livePursuitDistance, projectedKnockbackRange, knockbackWillLeaveRange };

  // Applies docs/config/combat/attack-values.json's `combo` section (called
  // by combat-config-loader.js once it's fetched, after this module has
  // already finished registering). Mutates SWING_STEPS/POKE_STEPS' CONTENTS
  // in place (not reassigning the const bindings) since onTap's `steps`
  // parameter and window.Combat.comboData both hold live references to
  // these exact arrays, not a snapshot — splicing keeps every existing
  // reference pointing at the same (now-updated) array. Each step's `pose`
  // isn't part of the JSON schema (pose/timing stays the attack-animation
  // editor's separate concern) so it's re-attached here rather than lost.
  window.Combat.applyComboConfig = function (cfg) {
    window.Combat?.playerAttackReach?.invalidate?.();
    if (!cfg) return;
    window.BanditCombat?.invalidateReachCache?.(); // Live authoring changes invalidate compiled NPC geometry.
    if (Array.isArray(cfg.swingCombo)) SWING_STEPS.splice(0, SWING_STEPS.length, ...cfg.swingCombo.map(s => ({ ...s, pose: SWEEP_POSE })));
    if (Array.isArray(cfg.pokeCombo)) POKE_STEPS.splice(0, POKE_STEPS.length, ...cfg.pokeCombo.map(s => ({ ...s })));
    if (Array.isArray(cfg.sfxPitchByStep)) SFX_PITCH_BY_STEP.splice(0, SFX_PITCH_BY_STEP.length, ...cfg.sfxPitchByStep);
    if (cfg.RANGE_SCALE != null) RANGE_SCALE = cfg.RANGE_SCALE;
    if (cfg.LUNGE_SCALE != null) LUNGE_SCALE = cfg.LUNGE_SCALE;
    if (cfg.COMBO_RESET_S != null) COMBO_RESET_S = cfg.COMBO_RESET_S;
    if (Number.isFinite(cfg.NPC_COST_MUL) && cfg.NPC_COST_MUL >= 0) NPC_COST_MUL = cfg.NPC_COST_MUL;
    window.Combat.comboData.RANGE_SCALE = RANGE_SCALE;
    window.Combat.comboData.LUNGE_SCALE = LUNGE_SCALE;
    window.Combat.comboData.COMBO_RESET_S = COMBO_RESET_S;
    window.Combat.comboData.NPC_COST_MUL = NPC_COST_MUL;
  };
})();
