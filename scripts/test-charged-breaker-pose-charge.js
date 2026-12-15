#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Verifies Charge Breaker's visible-pose authority and charge-scaled geometry.
const fs = require('node:fs'); // Reads the exact browser modules used by gameplay.
const vm = require('node:vm'); // Executes Charged Breaker with a focused browser dependency fixture.

const breakerSource = fs.readFileSync('docs/js/combat/combat-charged-breaker.js', 'utf8'); // Runtime ability under test.
const coreSource = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8'); // Shared nonlinear pose/lunge math source.
const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Player weapon-pose owner whose live progress Charge Breaker reads.
const counterSource = fs.readFileSync('docs/js/combat/combat-counter-shield.js', 'utf8'); // Shared silhouette glow owner.
const enemyTelegraphSource = fs.readFileSync('docs/js/combat/combat-enemy-telegraph.js', 'utf8'); // Bandit heavy presentation must not reintroduce the retired fire-particle tell.
const flurrySource = fs.readFileSync('docs/js/combat/combat-flurry.js', 'utf8'); // Other offensive hold using the same glow service.
const stanceSource = fs.readFileSync('docs/js/weapon-tool-stances.js', 'utf8'); // Shared weapon-stance amplitude owner for partial release continuity.
const shoulderSource = fs.readFileSync('docs/js/hand-shoulder-pose-runtime.js', 'utf8'); // Shoulder metadata must scale with the same partial release percentage.
const gripSource = fs.readFileSync('docs/js/hand-tool-grips.js', 'utf8'); // Secondary-grip metadata must scale with the same partial release percentage.
const banditSource = fs.readFileSync('docs/js/combat/combat-bandit.js', 'utf8'); // Bandit mirror keeps legacy heavy identity separate from sampled pose amplitude.
const cameraBridgeSource = fs.readFileSync('docs/js/combat/combat-camera-alignment-bridge.js', 'utf8'); // Shared perspective-point lunge wrapper must preserve the 3D flight profile.
const config = JSON.parse(fs.readFileSync('docs/config/combat/attack-values.json', 'utf8')); // Authored production tuning.

assert.match(coreSource, /function windupCurve[\s\S]{0,500}Math\.log1p\(s \* t\) \/ Math\.log1p\(s\)/,
  'shared windup curve starts quickly and continuously slows toward the authored endpoint');
assert.match(coreSource, /function windupPoseProgress[\s\S]{0,500}return windupCurve\(transformed, slowdown\)/,
  'the player curve is the same shared curve after its held-action transforms');
assert.match(gameSource, /function getWeaponSwingWindupPoseProgress\(\)[\s\S]{0,700}windupPoseProgress/,
  'game exposes the exact visible Neutral→Windup interpolation rather than a separate charge clock');
assert.match(gameSource, /function partialCombatPoseAtCharge[\s\S]{0,1800}next\[phase\]\[key\] = neutral \+ \(endpoint - neutral\) \* t/,
  'partial release scales the authored Windup and Strike endpoints from Neutral by visible pose charge');
assert.match(gameSource, /releaseWeaponSwingHold\(options = \{\}\)[\s\S]{0,1800}toolSwingT = toolSwingDur \* \(1 - combatSwingWindupFrac\)/,
  'partial release jumps directly from the current partial pose into Strike instead of secretly finishing Windup');
assert.match(breakerSource, /const poseCharge = poseChargeFromRuntime\(\)/,
  'Charged Breaker release derives gameplay charge from the live pose-progress seam');
assert.match(breakerSource, /releaseWeaponSwingHold\(\{ poseProgress: poseCharge, strikeS, holdS: HOLD_S \* timeScale \}\)/,
  'Charged Breaker sends that same pose percentage back to the weapon renderer on release');
assert.match(coreSource, /upwardDistanceScale = 1 - 0\.5 \* upwardPitchFraction[\s\S]{0,700}distancePx: directDistancePx \* straightHorizontalScale[\s\S]{0,260}verticalTravelUnits: directDistanceWorld \* Math\.sin\(pitch\)[\s\S]{0,220}hopUnits: 0/,
  'full forward/upward direct flight first scales total distance by pitch, then splits it into exact reticle-vector XZ/Y components with no curved hop');
assert.match(coreSource, /return \{[\s\S]{0,700}hopUnits: 0,[\s\S]{0,180}\}; \/\/ Forward\/upward direct player flight exits before any legacy diminished-vertical\/ballistic calculations can run\.[\s\S]{0,500}const distanceScaleAtAngle/,
  'forward/upward player flight exits before the legacy diminished-vertical model');
assert.match(coreSource, /const distanceScaleAtAngle[\s\S]{0,1500}appliedResistance = pitch > 0 \? resistance : 0[\s\S]{0,500}noGravityLossScale - naturalScale/,
  'legacy pitch-distance resistance remains available only in the fallback ballistic path');
assert.match(coreSource, /verticalTravelUnits: baseDistanceWorld \* Math\.sin\(pitch\) \* direct/,
  'partial-direct fallback lunges still retain their authored signed vertical component');
assert.match(coreSource, /hopUnits: ballisticHopUnits \* \(1 - direct\)/,
  'partial-direct fallback still blends curved hop out as direct strength rises');
assert.match(gameSource, /lungeFlightWorldY = player\.lungeFlightStartWorldY[\s\S]{0,220}player\.lungeVerticalTravelUnits \* eased/,
  'player runtime advances world-Y on the same lunge progress parameter as XZ');
assert.match(gameSource, /directY = player\.lunging \? window\.FormatUtils\.clamp\(player\.lungeDirectFlightStrength/,
  'rendered player/hitbox Y approaches exact flight authority as direct-flight strength rises');
assert.match(cameraBridgeSource, /effectiveDirectFlightStrength = ungroundedByAim[\s\S]{0,120}\? 1[\s\S]{0,120}: \(hitTest\?\.directFlightStrength \|\| 0\)/,
  'forward/upward player attacks override trajectory shaping to full reticle flight while below-forward attacks retain authored Charged Breaker direct strength');
assert.match(breakerSource, /beginStagedAction\(\{[\s\S]{0,500}windupS: strikeS,[\s\S]{0,160}strikeS: 0/,
  'released Charged Breaker waits through its visible strike/lunge arc before resolving impact');
assert.match(counterSource, /window\.Combat\.weaponChargeGlow = \{/,
  'Counter Shield owns the shared weapon-silhouette glow service');
assert.match(counterSource, /mesh\.position\.set\(0, 0, 0\)[\s\S]{0,120}mesh\.quaternion\.identity\(\)[\s\S]{0,500}source\.add\(mesh\)/,
  'weapon glow is structurally parented to the real weapon mesh with identity local transform');
assert.doesNotMatch(counterSource, /mesh\.position\.copy\(source\.position\)|mesh\.quaternion\.copy\(source\.quaternion\)/,
  'weapon glow no longer samples/copies a potentially stale weapon transform');
assert.match(counterSource, /vUv\.y \* 15\.0 - flowTime \* flowSpeed/,
  'offensive glow flows from weapon base toward tip instead of pulsing outward');
assert.match(counterSource, /kind: 'over', tier: 1[\s\S]{0,600}kind: 'over', tier: 3/,
  'shared glow owns six above-weapon layers grouped into three Charged Breaker milestone tiers');
assert.match(counterSource, /TRAIL_MIN_ANGULAR_SPEED[\s\S]{0,1800}weapon-charge-motion-trail/,
  'weapon-shaped motion trails are spawned only after real swing-speed thresholds are exceeded');
assert.match(counterSource, /if \(offensiveGlowByOwner\.size \|\| externalWeaponGlowActive \|\| cleanupVisualsNextTick\)/,
  'expensive glow/trail work is gated off during idle gameplay');
assert.match(counterSource, /visual\.defensive[\s\S]{0,900}visual\.offensive[\s\S]{0,1200}OFFENSIVE_CHARGE_COLOR/,
  'the authored silhouette adapter also covers bandit Charged Breaker');
assert.match(enemyTelegraphSource, /if \(visual\.fireGroup\) visual\.fireGroup\.visible = false/,
  'bandit Charged Breaker suppresses the legacy offensive fire-particle group');
assert.match(flurrySource, /weaponChargeGlow\?\.set\?\.\('acceleratingFlurry'/,
  'Accelerating Flurry uses the shared Counter-Shield-style weapon glow');
assert.match(flurrySource, /heldSeconds \/ GLOW_FULL_S/,
  'Accelerating Flurry glow growth remains linear in hold duration');
assert.match(flurrySource, /overlayMode: 'linear'[\s\S]{0,180}overlayProgress: intensity[\s\S]{0,180}motionTrail: true/,
  'Accelerating Flurry continuously raises transparent over-layers and enables swing trails');
assert.match(breakerSource, /FULL_CHARGE_POSE = 0\.999[\s\S]*thresholds = \[MIN_READY_POSE, 0\.50, FULL_CHARGE_POSE\]/,
  'Charged Breaker flare milestones occur at readiness, 50%, and full pose charge');
assert.match(breakerSource, /glowFlareQueue\.push\(i \+ 1\)/,
  'close Charged Breaker milestones are queued so the readiness and 50% flares cannot collapse into one flash');
assert.match(breakerSource, /overlayMode: 'stepped'[\s\S]{0,220}overlayLevel: milestone\.overlayLevel[\s\S]{0,220}motionTrail: true/,
  'Charged Breaker turns on two over-layers per milestone in visible steps and enables swing trails');
assert.match(enemyTelegraphSource, /anyWeaponGlowActive !== lastExternalWeaponGlowActive/,
  'enemy heavy presentation signals the glow renderer only on active/inactive transitions');
assert.match(stanceSource, /combatVisualState\.poseScale = requestedPoseScale/,
  'partial held release records the same pose amplitude in the shared stance runtime');
assert.match(stanceSource, /runtimeState\.combatPoseScale = visual\?\.poseScale \?\? 1/,
  'hot hand/shoulder consumers receive the partial-release pose amplitude without allocating debug snapshots');
assert.match(stanceSource, /runtimeState\.combatNeutralWeight = visual \? neutralWeightForVisual\(visual\) : null/,
  'shoulder fallback consumers receive the live neutral weight from runtime state');
assert.match(shoulderSource, /scaledWindup = lerp\(poses\.neutral, poses\.windup, poseScale\)[\s\S]{0,250}scaledStrike = lerp\(poses\.neutral, poses\.strike, poseScale\)/,
  'shoulder metadata Windup/Strike endpoints are sliced from Neutral by the same partial-release amplitude');
assert.match(gripSource, /scaledWindup = lerpAnimationGrip\(neutral, windup, poseScale\)[\s\S]{0,250}scaledStrike = lerpAnimationGrip\(neutral, strike, poseScale\)/,
  'secondary-grip Windup/Strike endpoints are sliced from Neutral by the same partial-release amplitude');
assert.match(banditSource, /_banditSwingPower = cb\.POWER \|\| 1\.7;[\s\S]{0,180}_banditSwingPoseScale = chargeT/,
  'bandit Charged Breaker preserves the legacy heavy-attack identity power while storing sampled charge separately');
assert.match(banditSource, /const power = \(c\._banditSwingPower \|\| 1\) \* poseScale/,
  'bandit renderer applies sampled pose charge without corrupting heavy-attack identity consumers');
assert.doesNotMatch(breakerSource, /heldSeconds\s*\/\s*MAX_CHARGE_S/,
  'gameplay charge must never be reconstructed from elapsed hold time');
assert.doesNotMatch(breakerSource, /CHARGE_DRAIN_PER_S/,
  'Charged Breaker must never spend Stamina according to time held');
assert.match(breakerSource, /target - paidChargeBaseline/,
  'all paid pose progress is reconciled in unmodified cumulative units, independent of perks and trinkets');
assert.match(breakerSource, /if \(poseCharge < MIN_READY_POSE\)/,
  'minimum strike readiness must be checked against visible pose charge');
assert.doesNotMatch(breakerSource, /player-heavy-attack-fire-telegraph|PointsMaterial|PLAYER_HEAVY_FIRE/,
  'Charged Breaker no longer owns the old particle-fire telegraph');
assert.doesNotMatch(flurrySource, /playerHeavyTelegraph|player-heavy-attack-fire-telegraph/,
  'Accelerating Flurry no longer reuses the old particle-fire telegraph');

assert.equal(config.chargedBreaker.MIN_READY_POSE, 0.48,
  'minimum release readiness is authored in visible pose space, not elapsed seconds');
assert.equal(config.chargedBreaker.MAX_CHARGE_S, 4.0,
  'full Windup / 100% pose charge takes substantially longer than the old short charge');
assert.equal(config.chargedBreaker.WINDUP_SLOWDOWN, 25,
  'authored windup uses a strong decelerating tail');
assert.equal(config.chargedBreaker.COST_MIN, 24, 'the first releasable pose must cost 24 base Stamina');
assert.equal(config.chargedBreaker.COST_MAX, 54, 'full Windup must cost exactly 54 base Stamina');
assert.equal('CHARGE_DRAIN_PER_S' in config.chargedBreaker, false, 'obsolete time-based charging knob is removed');
assert(config.chargedBreaker.RANGE_MUL_MAX < 1.4,
  'Charged Breaker cone length is shorter than the old minimum reach multiplier');
assert(config.chargedBreaker.LUNGE_TILE_MUL_MAX > config.chargedBreaker.LUNGE_TILE_MUL_MIN,
  'lunge distance grows with pose charge');
assert(config.chargedBreaker.HALF_CONE_DEG_MAX > config.chargedBreaker.HALF_CONE_DEG_MIN,
  'cone width grows with pose charge');
assert(config.chargedBreaker.KNOCKBACK_MUL_MAX > config.chargedBreaker.KNOCKBACK_MUL_MIN,
  'knockback grows with pose charge');
assert(config.chargedBreaker.LUNGE_GRAVITY_RESIST_MAX > config.chargedBreaker.LUNGE_GRAVITY_RESIST_MIN,
  'upward-lunge gravity resistance grows with pose charge');
assert(config.chargedBreaker.LUNGE_DIRECT_FLIGHT_MAX >= 0.95,
  'maximum pose charge is authored as an almost fully straight 3D lunge');
assert(config.chargedBreaker.LUNGE_DIRECT_FLIGHT_MAX > config.chargedBreaker.LUNGE_DIRECT_FLIGHT_MIN,
  'straight-line aerial authority grows with pose charge');

let nowMs = 1000; // Used to prove elapsed hold time is not the authoritative power value.
let livePoseCharge = 0.73; // Used as the visible Neutral→Windup pose percentage returned by game.js.
let registeredAbility = null; // Captures the runtime Charged Breaker handlers.
let releaseArgs = null; // Captures the pose percentage sent back to the weapon renderer.
let lungeCall = null; // Captures charge-scaled lunge geometry and resistance.
let stagedCall = null; // Captures the generated strike to ensure release completed.
let glowCall = null; // Captures the shared weapon-glow request for mobile-visible verification.
let staminaSpendLog = []; // Captures pre-ResourceSystem cumulative payment deltas in focused charge regressions.
let regenBlockLog = []; // Captures composable regeneration lock transitions from held starts, releases and cancellations.
let spendMultiplier = 1; // Test-only stand-in for global trinket, Alchemy and perk modifications after authored charge payment.
let efficiency = 1; // Test-only weapon-shape efficiency used to validate the newer profile integration.
let masteryCostMul = 0; // Test-only progression modifier used to validate the authored pre-tax target.

const player = { stamina: 100, angle: 0 }; // Minimal player state used by the ability.
const context = {
  console,
  Math,
  Date,
  performance: { now: () => nowMs },
  window: {
    ResourceSystem: {
      spendStamina(entity, amount) {
        const cost = Math.max(0, Number(amount) || 0); // Captures pre-global-cost spending while applying the chosen effective modifier.
        const spent = cost * spendMultiplier;
        entity.stamina -= spent;
        staminaSpendLog.push({ cost, spent });
        return { spent, enhancedPaid: 0, excess: 0, tempoMultiplier: 1 };
      },
      setStaminaRegenBlocked(entity, source, blocked) { regenBlockLog.push({ entity, source, blocked: !!blocked }); },
      getExhaustionSpeed: () => 1,
    },
    CombatProgression: {
      getEffects: () => ({ afflictions: {}, stats: { staminaCostMul: masteryCostMul } }),
    },
    WeaponShapeStats: { current: () => ({ efficiency }) }, // Mirrors live weapon-shape Stamina efficiency without introducing a second cost owner.
    Combat: {
      poses: {
        SWEEP_POSE: {
          neutral: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, bodyYaw: 0 },
          windup: { x: 0, y: 0, z: 0, pitch: 0, yaw: -42, bodyYaw: -90 },
          strike: { x: 0, y: 0, z: 0, pitch: 0, yaw: 20, bodyYaw: 120 },
        },
      },
      abilities: {
        register(id, ability) { if (id === 'chargedBreaker') registeredAbility = ability; },
      },
      deps: {
        player,
        TILE: 64,
        hostileObjects: [],
        currentWeaponKey: () => 'hatchet',
        currentWeaponDamageType: () => 'sharp',
        weaponAbility: () => ({ damage: 14, rangePx: 64, knockbackPxS: 360 }),
        showToast() {},
        triggerWeaponHoldVisual() {},
        getWeaponSwingWindupPoseProgress: () => livePoseCharge,
        releaseWeaponSwingHold(options) { releaseArgs = options; },
        cancelWeaponSwingHold() {},
        setCombatSwingCone() {},
        beginCombatLunge(distancePx, strikeS, hopUnits, hitTest) {
          lungeCall = { distancePx, strikeS, hopUnits, hitTest };
        },
        clearVegetationInAttackCone: () => 0,
        getCurrentArea: () => 'test',
        getPlayerMeleeAimPitch: () => 0,
        awardWeaponMasteryXp() {},
      },
      isStaggered: () => false,
      beginStagedAction(opts) { stagedCall = opts; return { opts }; },
      playerMeleeThreat: () => ({}),
      weaponChargeGlow: {
        set(owner, intensity, options) { glowCall = { owner, intensity, options }; },
        clear() {},
        snapshot: () => ({}),
      },
      windupPoseProgress(raw, slowdown) {
        if (!(slowdown > 0)) return Math.max(0, Math.min(1, raw));
        return Math.log1p(slowdown * Math.max(0, Math.min(1, raw))) / Math.log1p(slowdown);
      },
    },
  },
};

vm.runInNewContext(breakerSource, context, { filename: 'combat-charged-breaker.js' });
assert(registeredAbility, 'Charged Breaker registers in the focused runtime fixture');

const fullCost = context.window.Combat.chargedBreakerData.chargeCostForPose; // Exported pose-cost authority consumed by thrown holds.
const costAt = pose => 24 + 30 * (pose - 0.48) / 0.52; // Releasable cumulative target, ignoring weapon/progression/global modifiers.
const closeTo = (actual, expected, label) => assert(Math.abs(actual - expected) < 1e-9, label); // Guards float interpolation without rounding off meaningful costs.
assert.strictEqual(fullCost(0), 0);
assert.strictEqual(fullCost(0.47), 0);
assert.strictEqual(fullCost(0.48), 24);
assert.strictEqual(fullCost(1), 54);

// The regen lock starts before the first releasable frame, but no Stamina is spent before readiness.
livePoseCharge = 0.47;
staminaSpendLog = [];
regenBlockLog = [];
player.stamina = 100;
registeredAbility.onHoldStart();
assert.strictEqual(regenBlockLog.at(-1).entity, player);
assert.strictEqual(regenBlockLog.at(-1).source, 'charged-breaker-hold');
assert.strictEqual(regenBlockLog.at(-1).blocked, true);
registeredAbility.onHoldUpdate(null, 5);
assert.strictEqual(player.stamina, 100);
assert.strictEqual(staminaSpendLog.length, 0);
registeredAbility.onHoldEnd();
assert.strictEqual(player.stamina, 100, 'fizzling before readiness never pays Stamina');
assert.strictEqual(regenBlockLog.at(-1).blocked, false, 'early fizzle unlocks regeneration');

// Charge readiness is an instantaneous cost commitment; longer time at the same pose does not cost again.
livePoseCharge = 0.48;
staminaSpendLog = [];
player.stamina = 100;
registeredAbility.onHoldStart();
registeredAbility.onHoldUpdate(null, 0.01);
closeTo(100 - player.stamina, 24, 'first releasable pose costs exactly 24');
nowMs += 5000;
registeredAbility.onHoldUpdate(null, 5);
assert.strictEqual(staminaSpendLog.length, 1, 'fixed-pose holding adds no second charge');
livePoseCharge = 0.74;
registeredAbility.onHoldUpdate(null, 0.01);
closeTo(100 - player.stamina, costAt(0.74), 'only the difference to the new pose is spent');
assert.strictEqual(staminaSpendLog.length, 2);
const heldCost = player.stamina; // Captures remaining Stamina just before an already-paid partial release.
registeredAbility.onHoldEnd();
assert.strictEqual(player.stamina, heldCost, 'release adds no surcharge or duplicate payment');
assert.strictEqual(regenBlockLog.at(-1).blocked, false, 'normal release unlocks regeneration');
closeTo(context.window.Combat.chargedBreakerDebug.snapshot().staminaCostCommitted, costAt(0.74), 'Pixel Probe receives committed pre-tax charge');

// Full charge is bounded and never drains more over time.
player.stamina = 100;
livePoseCharge = 1;
staminaSpendLog = [];
registeredAbility.onHoldStart();
registeredAbility.onHoldUpdate(null, 0.01);
closeTo(100 - player.stamina, 54, 'full charge costs exactly 54');
nowMs += 20000;
registeredAbility.onHoldUpdate(null, 20);
assert.strictEqual(staminaSpendLog.length, 1, 'the full charge can be held indefinitely for no added cost');
registeredAbility.onHoldEnd();
closeTo(100 - player.stamina, 54, 'full charge release does not double-charge');

// Cost reductions and weapon efficiency must not cause a previously paid slice to be charged repeatedly.
spendMultiplier = 0.5;
efficiency = 2;
masteryCostMul = 0.25;
player.stamina = 100;
livePoseCharge = 0.74;
staminaSpendLog = [];
registeredAbility.onHoldStart();
registeredAbility.onHoldUpdate(null, 0.01);
const discountedBase = costAt(0.74) * 1.25 / 2; // Authored charge, mastery and weapon shape before the simulated 50% global discount.
closeTo(100 - player.stamina, discountedBase * 0.5, 'global discount applies once after mastery and weapon efficiency');
registeredAbility.onHoldUpdate(null, 20);
assert.strictEqual(staminaSpendLog.length, 1, 'reduced ResourceSystem payments never trigger repeat charges');
livePoseCharge = 1;
registeredAbility.onHoldUpdate(null, 0.01);
closeTo(staminaSpendLog[1].cost, 54 * 1.25 / 2 - discountedBase, 'advancing with discounts still pays only newly reached base progress');
registeredAbility.onHoldEnd();
assert.strictEqual(staminaSpendLog.length, 2);
spendMultiplier = 1.5; // Simulates doubled-edged trinket Stamina taxes after the authored cost.
efficiency = 1;
masteryCostMul = 0;
player.stamina = 100;
livePoseCharge = 0.74;
staminaSpendLog = [];
registeredAbility.onHoldStart();
registeredAbility.onHoldUpdate(null, 0.01);
registeredAbility.onHoldUpdate(null, 10);
assert.strictEqual(staminaSpendLog.length, 1, 'trinket-taxed spending does not repeat at a fixed pose');
registeredAbility.onHoldCancel();
assert.strictEqual(regenBlockLog.at(-1).blocked, false, 'cancellation clears only Charged Breaker regeneration lock');
spendMultiplier = 1;
livePoseCharge = 0.73;
player.stamina = 100;
nowMs = 1000;

registeredAbility.onHoldStart();
nowMs = 3000; // Two seconds have elapsed, but visible pose remains explicitly authored at 73%.
registeredAbility.onHoldEnd();

assert.equal(releaseArgs.poseProgress, 0.73,
  'release power is the exact visible pose percentage, not two seconds divided by max charge time');
assert.equal(glowCall.owner, 'chargedBreaker',
  'visible charge drives the shared weapon glow');
assert(Math.abs(glowCall.intensity - 0.73) < 1e-12,
  'weapon glow brightness follows the same visible pose percentage as attack power');

const expectedLungeTiles = 1.8 + (4.2 - 1.8) * 0.73;
assert(Math.abs(lungeCall.distancePx / 64 - expectedLungeTiles) < 1e-12,
  'lunge distance scales from pose charge');
const expectedResistance = 0.9 * 0.73;
assert(Math.abs(lungeCall.hitTest.pitchDistanceResistance - expectedResistance) < 1e-12,
  'upward-lunge gravity resistance scales from pose charge');
const expectedDirectFlight = 0.98 * 0.73;
assert(Math.abs(lungeCall.hitTest.directFlightStrength - expectedDirectFlight) < 1e-12,
  'straight-line 3D flight authority scales from the same visible pose charge');
assert(stagedCall, 'pose-authoritative release still commits the strike');

// Same visible pose, radically different elapsed time: gameplay power must be identical.
const firstDistance = lungeCall.distancePx;
const firstResistance = lungeCall.hitTest.pitchDistanceResistance;
const firstDirectFlight = lungeCall.hitTest.directFlightStrength;
releaseArgs = null;
lungeCall = null;
player.stamina = 100;
nowMs = 10000;
registeredAbility.onHoldStart();
nowMs = 10650; // Only 0.65 seconds this time; still above the anti-tap ready threshold.
registeredAbility.onHoldEnd();
assert.equal(releaseArgs.poseProgress, 0.73,
  'same visible pose releases at the same charge despite a different elapsed hold time');
assert.equal(lungeCall.distancePx, firstDistance,
  'same visible pose produces the same lunge distance regardless of elapsed hold time');
assert.equal(lungeCall.hitTest.pitchDistanceResistance, firstResistance,
  'same visible pose produces the same gravity resistance regardless of elapsed hold time');
assert.equal(lungeCall.hitTest.directFlightStrength, firstDirectFlight,
  'same visible pose produces the same 3D flight strength regardless of elapsed hold time');

console.log('Charged Breaker pose-authoritative charge + shared glow regression passed');
