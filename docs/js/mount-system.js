(() => {
  'use strict';

  // Mounted riding (V key / D-pad down calls a mount in or dismisses it —
  // see game.js's 'toggleMount' input action). Extracted out of game.js
  // following the same window.<Namespace> + init(deps) pattern already used
  // by js/combat/*.js: this module owns the ride-state machine and its
  // private state; anything it needs that lives in game.js (player, scene,
  // helper functions, and a handful of shared mutable camera-look fields)
  // is handed over once via init(). See window.Combat's init(deps) call in
  // game.js for the sibling precedent.
  let deps = null;
  const DEFAULT_ANIMAL_GAIT_CYCLES_PER_SECOND = 6; // Baseline for every runtime animal species with a run sprite unless that species authors an override.

  const timing = window.CreatureRunTiming; // Pure shared policy, loaded by both gameplay and the hybrid rig bootstrap.
  const RUN1_CYCLE_RATIO = timing?.RUN1_CYCLE_RATIO ?? 0.5; // Legacy equal timing only for isolated consumers without the bootstrap.
  const gaitFrameSpan = timing?.frameSpan || (() => 1);
  const gaitFrameIndex = timing?.frameIndex || ((progress, count) => Math.floor(progress % count));

  function init(injectedDeps) {
    deps = injectedDeps;
    installSharedCreatureGait();
    ensureMountWheatHud();
  }

  // 'none': no mount out. 'rushingIn': a just-summoned mount is dashing in
  // off-screen toward the player. 'mountingUp': the mount has arrived and
  // the player is lerping up onto it. 'mounted': steady-state riding —
  // movement input steers the mount (see updateMountedMovement) instead of
  // the player. 'dismountingDown':
  // the player is lerping back off the mount. 'rushingOut': the (now
  // riderless) mount is dashing away off-screen before despawning.
  let mountRideState = 'none';
  let _lastMountActiveClass = null; // Caches the last DOM class write so updateMountRide's every-frame call only touches the DOM when the active state actually flips.
  let mountRideEntity = null;
  const pathFollower = { caught: false }; // Whether the ride has caught on to a path.
  let mountAngle = 0;              // the mount's own heading; momentum-turned in updateMountedMovement
  let mountCruiseHeading = 0; // Persistent requested world bearing, independent of camera, detours and temporary ranged orbit.
  let mountHeadingRebased = false; // Camera-aligned forward command or vault commit: MountedCameraFollow must not turn the view for this bearing.
  let mountCruiseEnabled = false; // Latched automatic propulsion; back reins disengage it until a direction or wheat is requested.
  let mountCurrentSpeedPxS = 0;    // the mount's current forward speed (momentum — see MOUNT_TURN_RATE_MIN/MAX)
  let lastCargoSpeedMul = 1; // Apply new personal cargo to existing ground momentum once, without stacking the penalty every frame.
  let mountTransitionT = 0;        // 0..1 progress through the current mountingUp/dismountingDown lerp
  let mountTransitionFromX = 0, mountTransitionFromY = 0;
  let mountDismountTargetX = 0, mountDismountTargetY = 0;
  let mountRushOutAngle = 0;
  let mountRushOutT = 0;
  let mountRushInT = 0;
  const WHEAT_MAX = 6; // Six OoT-style boost charges displayed by the riding HUD.
  const WHEAT_RECOVER_S = 3.3; // Seconds per recovered charge, even while a boost is active.
  const WHEAT_HOLD_S = 3; // Either wheat action pauses the shared speed decay for three seconds.
  const WHEAT_DECAY_S = 30; // Time from the shared ceiling to precision crawl after the grace period.
  const WHEAT_GROUND_GAIN_RATIO = 0.95; // Ground wheat adds 95% of trained riding speed, more than even a fully trained level vault.
  const MOUNT_MIN_RUN_RATIO = 0.25; // Untrained precision crawl as a fraction of live player run speed.
  const WHEAT_RAMP_S = 0.35; // Recovery of earned speed after collision or other transient slowdown.
  const VAULT_BASE_ARC = 1.25; // Natural rise at level aim; camera pitch adds to or trims the launch velocity.
  const VAULT_IMPULSE_RATIO = 0.6; // Camera-directed speed a vault's wheat ADDS, relative to cruise. Smaller than the ground gallop: the trade for height.
  const VAULT_LIFT_RATIO = 1.1; // Upward aim's vertical speed relative to cruise: enough to clear a full plateau tier at 45 degrees.
  const VAULT_MIN_ARC = 0.08; // Steep downward aim still leaves the ground.
  const VAULT_STEP_TILES = 0.18; // Sample the entire aimed flight, including intervening plateau collision.
  const VAULT_LAND_TOLERANCE = 0.06; // Small height tolerance for landing on the same support as ordinary movement.
  const VAULT_PITCH_RESPONSE = 24; // Exponential grounded recovery, per second.
  const VAULT_GRAVITY = window.PlayerAirMotionConfig?.BASE.jumpGravity ?? 11.8; // Manual vault planning, swept flight and touchdown share the ordinary player's unbuffed low gravity.
  const MOUNT_PLAYER_RUN_RATIO = 1.1; // Baseline is the current full-input player run speed +10%, before stable perks and temporary boosts.
  const BOOST_SPEED_RATIO = 3.5; // Shared hard speed ceiling for ground wheat and vault wheat.
  const MOUNT_RUSH_FULL_RATIO = 1.85; // Preserve the existing camera-rush feedback threshold.
  const MOUNT_COAST_DECEL_RATIO = 0.25; // Passive slowdown after wheat/combat acceleration, without weakening deliberate braking or collision stops.
  const MOUNT_COAST_SOFT_BAND_RATIO = 0.3; // Fade passive drag as excess speed approaches ordinary cruise, avoiding a hard-feeling final slowdown.
  const MOUNT_TOWN_MAX_STEP_UP = 0.25; // Same reachable step limit as the on-foot walking support solver.
  const MOUNT_RUSH_FOV_DEG = 11; // Field-of-view widening at a full gallop.
  const MOUNT_CRAWL_GAIT_MIN = 0.25; // Precision ground travel slows the shared gait as well as displacement.
  const MOUNT_RUSH_GAIT_MAX = 1.75; // Leg cadence multiplier cap while surging above cruise.
  const MOUNT_TOWN_STAIR_SAMPLE_TILES = 0.125; // Substep past bridge's 0.25-tile treads, including at boosted speeds or low FPS.
  const MOUNT_TOWN_STAIR_MAX_SAMPLES = 24; // Caps town bridge work after unusually long frame stalls.
  const MOUNT_TOWN_TRACKING_DISTANCE_TILES = 2; // Long relocation does not count as walking over intervening stairs.
  let wheatRemaining = WHEAT_MAX; // Spent by mounted dodge presses, restored over time in updateMountedMovement.
  let wheatRecoveryS = 0; // Single-chunk regeneration clock, not an additional stamina resource.
  let wheatBoostStrength = 0; // Single normalized momentum bonus (0 = crawl, 1 = shared cap); follows live speed modifiers.
  let wheatBoostHoldS = 0; // One grace clock for both wheat actions.
  let mountRushFovDeg = 0; // Eased camera widening, read by game.js's camera update.
  let mountGaitRateMul = 1; // Shared gait cadence: slower at precision crawl and faster during a gallop.
  let mountedCombatBoostS = 0; // Remaining charge/quick-attack speed burst, independent of wheat spending.
  let mountedCombatBoostMultiplier = 1; // Legacy timed bursts still support their existing callers.
  let mountedWindupOwner = null; // Only the currently active mounted windup can adjust/clear its own acceleration.
  let mountedWindupMultiplier = 0; // Windup-only desired-speed factor; zero means no combat acceleration.
  let mountedWindupSpentFraction = 0; // Mobile diagnostics track actual funded charge progress, not just elapsed time.
  let mountedOrbitTarget = null; // Cached ranged auto-target used to steer the carrier in a circle.
  let mountedOrbitRadiusPx = 0; // Initial target distance retained as the desired orbit radius.
  let mountedOrbitScanS = 0; // Limits ranged target-acquisition work to about five checks per second.
  let mountedOrbitClockwise = true; // Keeps a consistent circling side until the selected target changes.
  let mountBreathClockS = 0; // Cadence timer for one animal exertion clip at a time.
  let mountRockScanS = 0; // Throttles short-rock lookahead to avoid repeated tile and collision probes every frame.
  const MOUNT_ROCK_SCAN_INTERVAL_S = 0.07; // Fast enough to catch rocks at boosted speed without a per-frame radius scan.
  let mountWheatHud = null; // Retained DOM view; only updated when charge/state changes.
  let lastHudSignature = ''; // Avoids per-frame DOM mutation and MutationObserver loops.
  let externalWheat = null; // { count, surging } while a wagon borrows the riding HUD.
  let mountLeapOffered = false; // The jump label currently shown reads "Climb onto wagon".
  let mountActionsClaimed = false; // Mirrors the action router's mounted dodge/jump overrides.
  const ridingDebug = { boosts: 0, autoRockJumps: 0, manualJumps: 0, lastWhistle: null, lastBreath: null }; // Mobile-readable mount behavior diagnostics.

  const mountRenderSync = { active: false, beforeXzDriftTiles: 0, afterXzDriftTiles: 0, verticalCorrectionTiles: 0 }; // Used by Pixel Probe to expose rider/carrier render drift on mobile.
  const mountFootstepDebug = { emitted: 0, surfaceKey: null, lastDistancePx: 0, lastVolumeScale: 0, lastAtMs: 0, lastTransition: null, nativeLayers: 0, gaitHz: DEFAULT_ANIMAL_GAIT_CYCLES_PER_SECOND }; // Exposed through window.Mounts.footstepDebug for console-free gait/audio checks.

  // A rush-in/out transition well beyond the camera's visible range, so
  // "calling" a mount reads as it charging in from off-screen rather than
  // just popping in nearby.
  const MOUNT_RUSH_SPEED_PX = 900;
  const MOUNT_ARRIVE_PX_TILES = 0.55;
  const MOUNT_DESPAWN_DIST_TILES = 9;
  const MOUNT_SPAWN_DIST_TILES = 9;
  const MOUNT_TRANSITION_S = 0.35; // how long the rider's lerp on/off the mount takes

  // Two native layers are intentional. A single recorded footstep tops out
  // at HTMLAudioElement volume=1, so merely raising the old 3x multiplier to
  // 6x can be silently clamped. Two simultaneous 3x layers preserve the
  // requested second doubling while staying on the reliable native-audio path.
  const MOUNT_FOOTSTEP_VOLUME_SCALE = 6.0;
  const MOUNT_FOOTSTEP_NATIVE_LAYERS = 2;

  // Momentum: a stationary mount can pivot quickly, but the faster it's
  // already moving the more sluggishly it can turn — trading maneuverability
  // for the speed a mount gives you (see updateMountedMovement).
  const MOUNT_TURN_RATE_MAX = Math.PI * 3.2; // rad/s at a standstill
  const MOUNT_TURN_RATE_MIN = Math.PI * 0.9; // rad/s at full player-derived mount speed
  const MOUNT_REIN_DEADZONE = 0.2; // Sideways stick below this turns nothing (thumb rest / drift); the rest of the throw scales 0..1.
  const MOUNT_FORWARD_SECTOR_SLOPE = Math.SQRT2 - 1; // tan(22.5°), separates N from NW/NE without trigonometry per frame.

  // This is the existing Farm tab's actual PNG (and mask technique), not a new carrot asset.
  function ensureMountWheatHud() {
    if (mountWheatHud || typeof document === 'undefined' || !document.body?.appendChild) return;
    if (!document.getElementById('mountWheatHudStyle')) {
      const style = document.createElement('style');
      style.id = 'mountWheatHudStyle';
      style.textContent = '#mountWheatHud{position:absolute;left:50%;bottom:calc(100% + 8px);transform:translateX(-50%);display:none;gap:5px;align-items:center;justify-content:center;z-index:110;pointer-events:none;padding:8px 10px;border-radius:12px;background:rgba(12,17,12,.62);white-space:nowrap}#mountWheatHud .wheat-charge{display:block;width:23px;height:23px;background:#6bc36f;-webkit-mask:url("assets/hud/generic_icons/icon_wheat.png") center/contain no-repeat;mask:url("assets/hud/generic_icons/icon_wheat.png") center/contain no-repeat;transition:background .14s,opacity .14s}#mountWheatHud .wheat-charge.empty{background:#737675;opacity:.6;animation:mountWheatSpent .45s ease-out}@keyframes mountWheatSpent{0%{transform:scale(1.9) translateY(-6px);background:#fff2a8;opacity:1}100%{transform:scale(1)}}#mountWheatHud .wheat-charge.boosting:not(.empty){background:#f1cc63}@media(max-width:640px){#mountWheatHud{gap:3px;padding:5px 8px}#mountWheatHud .wheat-charge{width:20px;height:20px}}#vitalsBar.with-mounted-wheat{visibility:visible;opacity:1;transform:translate(-50%,0)}';
      document.head?.appendChild(style);
    }
    mountWheatHud = document.createElement('div');
    mountWheatHud.id = 'mountWheatHud';
    mountWheatHud.setAttribute('role', 'status');
    mountWheatHud.setAttribute('aria-label', 'Mount acceleration: six wheat charges');
    for (let i = 0; i < WHEAT_MAX; i++) {
      const charge = document.createElement('span');
      charge.className = 'wheat-charge';
      mountWheatHud.appendChild(charge);
    }
    const vitals = document.getElementById('vitalsBar'); // Anchors wheat to the real bottom-center player bars, even when their number/height changes.
    (vitals || document.body).appendChild(mountWheatHud);
    if (!vitals) { // Fallback for headless test harnesses or pages without the player HUD.
      mountWheatHud.style.position = 'fixed';
      mountWheatHud.style.left = 'var(--play-center, 50%)';
      mountWheatHud.style.bottom = 'max(15dvh, 80px)';
    }
    lastHudSignature = '';
    refreshMountWheatHud();
  }

  function refreshMountWheatHud() {
    if (!mountWheatHud) return;
    const visible = mountRideState === 'mounted' || externalWheat !== null;
    const remaining = externalWheat !== null ? externalWheat.count : wheatRemaining;
    const surging = externalWheat !== null ? externalWheat.surging : wheatBoostStrength > 0;
    const signature = [visible, remaining, surging].join(':');
    if (lastHudSignature === signature) return;
    lastHudSignature = signature;
    document.getElementById('vitalsBar')?.classList.toggle('with-mounted-wheat', visible); // Wheat stays visible at full health even if all resource rows are hidden; never activates those rows.
    mountWheatHud.style.display = visible ? 'flex' : 'none';
    mountWheatHud.setAttribute('aria-label', 'Mount acceleration: ' + remaining + ' of ' + WHEAT_MAX + ' wheat charges');
    for (let i = 0; i < mountWheatHud.children.length; i++) {
      const child = mountWheatHud.children[i];
      child.classList.toggle('empty', i >= remaining);
      child.classList.toggle('boosting', surging);
    }
  }

  // The wagon (js/vehicles/wagon-prototype.js) shows its own charges on the same HUD; null hands it back.
  function showWheat(count, surging) {
    if (count === null && externalWheat === null) return;
    if (externalWheat?.count === count && externalWheat.surging === surging) return;
    externalWheat = count === null ? null : { count, surging };
    refreshMountWheatHud();
  }

  function pressMountedAction(actionId) {
    if (mountRideState !== 'mounted' || gameInputBlocked()) return false;
    if (mountRideEntity?._cliffWall) return true; // Mid-wall dodge/jump are consumed, never a wheat surge or vault off the face.
    if (actionId === 'jump' && window.WagonPrototype?.canLeapFromMount?.()) return window.WagonPrototype.leapFromMount(); // Beside a wagon, Jump climbs from the animal's back into its bed.
    return actionId === 'dodge' ? accelerateMount() : actionId === 'jump' ? (mountRideEntity?._mountHop || wheatRemaining <= 0 ? true : jumpMount()) : false; // Mounted Jump always uses the physical vault; it consumes repeat presses in flight and presses with no wheat left.
  }

  function gameInputBlocked(event = null) {
    if (typeof document === 'undefined') return false;
    if (event?.target?.closest?.('input,textarea,select,[contenteditable="true"]')) return true;
    if (document.getElementById('menuPanel')?.classList?.contains?.('open')) return true;
    if (window.ControllerUI?.isActive?.() || window.FarmworkUI?.isPlanning?.()) return true; // Existing menu and farm-planning owners outrank riding buttons.
    if (window.HobunjiOnboarding?.creatorSessionInfo?.()?.cosmeticsOnly || window.__mapEditorGizmoActive) return true;
    if (window.Fishing?.state?.active || window.MusicMinigame?.state?.active) return true; // Fishing and music own their own primary inputs.
    return false;
  }

  // Claims use the same device-neutral gameplay action router as nearby interactions.
  function syncMountedActionClaims() {
    const active = mountRideState === 'mounted';
    const leap = active && window.WagonPrototype?.canLeapFromMount?.() === true;
    if (active === mountActionsClaimed && leap === mountLeapOffered) return;
    const claims = window.WorldActionInputClaims;
    if (!claims?.setClaims || !claims?.clearClaims) return;
    mountActionsClaimed = active; mountLeapOffered = leap;
    if (active) claims.setClaims('mount-riding', [
      { actionId: 'dodge', label: 'Accelerate mount', priorityClass: 'mounted', onPress: () => pressMountedAction('dodge') },
      { actionId: 'jump', label: leap ? 'Climb onto wagon' : 'Jump mount', priorityClass: 'mounted', onPress: () => pressMountedAction('jump') },
    ]);
    else claims.clearClaims('mount-riding');
  }

  function whistleMount(filename) {
    const url = 'assets/audio/sfx/' + filename; // Exact authored files already in the game's SFX directory.
    window.AudioSystem?.playObjectSfx?.({ url, volume: 0.85, preload: true });
    ridingDebug.lastWhistle = filename;
  }

  function resetMountRidingResource() {
    wheatRemaining = WHEAT_MAX;
    wheatRecoveryS = 0;
    lastCargoSpeedMul = cargoSpeedMultiplier();
    clearWheatBoosts();
    mountRushFovDeg = 0; mountGaitRateMul = 1;
    mountedCombatBoostS = 0;
    mountedCombatBoostMultiplier = 1;
    mountedWindupOwner = null;
    mountedWindupMultiplier = 0;
    mountedWindupSpentFraction = 0;
    ridingDebug.coasting = false; // A newly summoned mount must never inherit the previous rider's momentum diagnostic.
    ridingDebug.braking = false; ridingDebug.throttle = false;
    mountCruiseEnabled = false; // Boarding is stationary until the rider deliberately urges the mount.
    ridingDebug.steeringOwner = 'neutral'; ridingDebug.hadSteeringIntent = false; // New summon starts with no cached steering.
    ridingDebug.lastVault = null; // Diagnostics belong to the current summoned mount.
    mountedOrbitTarget = null;
    mountedOrbitRadiusPx = 0;
    mountedOrbitScanS = 0;
    mountBreathClockS = 0;
    mountRockScanS = 0;
    refreshMountWheatHud();
  }

  function accelerateMount() {
    if (mountRideState !== 'mounted' || !mountRideEntity || mountRideEntity._cliffWall || wheatRemaining <= 0) return false;
    syncGroundCargoLoad();
    const untrained = mountedUntrainedRunningSpeedPxS(); // Sample rider and carrier speed once for the wheat press.
    const top = mountedTopSpeedPxS(untrained), minimum = mountedMinimumSpeedPxS(untrained);
    if (!(top > 0)) return false; // An immobilized mount cannot gain speed; do not waste a wheat charge.
    spendWheat();
    commitWheatBoost(wheatStrengthAfterGain(top * WHEAT_GROUND_GAIN_RATIO, top, minimum));
    const target = mountedWheatTargetSpeedPxS(top, minimum); // Add directly to the shared powered speed.
    mountCurrentSpeedPxS = Math.max(mountCurrentSpeedPxS, target);
    mountCruiseEnabled = true; // Wheat urges even a deliberately stopped animal back into sustained travel.
    ridingDebug.boosts++;
    whistleMount('sfx_whistle1.mp3');
    window.AnimalVocalizations?.mountExertion?.(mountRideEntity); // The animal answers the urging.
    refreshMountWheatHud();
    return true;
  }

  // Ground surges and vaults draw from the same charges.
  function spendWheat() {
    if (wheatRemaining === WHEAT_MAX) wheatRecoveryS = 0; // Start the clock only when leaving full charges.
    wheatRemaining--;
  }

  function mountedTrainingModifiers() {
    return window.StableAnimalProgression?.mountRidingModifiers?.() || {}; // Existing stable perk API; combat uses the same rider's training as movement.
  }

  const cargoSpeedMultiplier = () => window.Shattercasks?.tradeCargoSpeedMultiplier?.() ?? 1;
  function syncGroundCargoLoad() {
    if (mountRideEntity?._mountHop) return; // No edits to a committed ballistic trajectory; apply on landing.
    const multiplier = cargoSpeedMultiplier(); // A newly acquired burden also slows previously stored ground momentum.
    if (multiplier < lastCargoSpeedMul) mountCurrentSpeedPxS *= multiplier / lastCargoSpeedMul;
    lastCargoSpeedMul = multiplier;
  }

  function currentPlayerRunningSpeedPxS() {
    const computed = Number(window.CompanionMovementSpeed?.playerRunningSpeed?.(deps?.player)); // Uses the same live terrain/buff/footing target-speed formula as on-foot locomotion, even while riding.
    if (Number.isFinite(computed) && computed >= 0) return computed;
    // Isolated previews/early boot must also inherit live speed effects; Combat's public getter already includes rider resource mobility.
    const combat = window.Combat?.getMovementSpeedMul;
    const riderMobility = typeof combat === 'function' ? combat.call(window.Combat) : (window.ResourceSystem?.movementMultiplier?.(deps?.player, 'walk') ?? 1);
    const potion = window.AlchemySystem?.getSpeedMul?.() ?? window.AlchemySystem?.getMovementSpeedMultiplier?.() ?? deps?.getAlchemySpeedMul?.() ?? 1;
    return Math.max(0, Number(deps?.MOVE_SPEED) || 0) * riderMobility * potion
      * (window.CookingSystem?.getSpeedMultiplier?.() ?? 1)
      * (window.FestivalSystem?.blessingMultiplier?.('speed') ?? 1)
      * (window.PerceptionMode?.speedMultiplier?.() ?? 1)
      * (window.RangedWeapons?.movementSpeedMultiplier?.(deps?.player) ?? 1)
      * (deps?.getDevGlobalSpeedMul?.() ?? 1) * cargoSpeedMultiplier(); // Standalone fallback also respects the rider's cargo.
  }

  function mountedUntrainedRunningSpeedPxS() {
    const carrierMobility = window.ResourceSystem?.movementMultiplier?.(mountRideEntity, 'walk') ?? 1; // Rider and carrier have independent resources.
    return currentPlayerRunningSpeedPxS() * carrierMobility;
  }

  function mountedTopSpeedPxS(untrained = mountedUntrainedRunningSpeedPxS()) {
    const training = Number(mountedTrainingModifiers().baseSpeed); // Retain the trained reference for gallop, vault and combat.
    return untrained * MOUNT_PLAYER_RUN_RATIO * (Number.isFinite(training) && training > 0 ? training : 1);
  }

  function mountedWheatPeakSpeedPxS(topSpeed = mountedTopSpeedPxS()) {
    return topSpeed * BOOST_SPEED_RATIO; // Both wheat actions have this ceiling.
  }

  function mountedMinimumSpeedPxS(untrained = mountedUntrainedRunningSpeedPxS()) {
    return untrained * MOUNT_MIN_RUN_RATIO;
  }

  function mountedWheatTargetSpeedPxS(topSpeed, minimum, strength = wheatBoostStrength) {
    if (topSpeed === undefined || minimum === undefined) {
      const untrained = mountedUntrainedRunningSpeedPxS(); // Sample shared mobility once when called outside the movement tick.
      topSpeed ??= mountedTopSpeedPxS(untrained);
      minimum ??= mountedMinimumSpeedPxS(untrained);
    }
    return minimum + Math.max(0, mountedWheatPeakSpeedPxS(topSpeed) - minimum) * strength;
  }

  function wheatStrengthAfterGain(gainPxS, topSpeed, minimum) {
    const range = mountedWheatPeakSpeedPxS(topSpeed) - minimum; // Convert the absolute gain to the single normalized bonus.
    return range > 0 ? Math.min(1, wheatBoostStrength + Math.max(0, gainPxS) / range) : wheatBoostStrength;
  }

  function commitWheatBoost(strength) {
    wheatBoostStrength = strength;
    wheatBoostHoldS = strength > 0 ? WHEAT_HOLD_S : 0;
  }

  function clearWheatBoosts() {
    wheatBoostStrength = 0;
    wheatBoostHoldS = 0;
  }

  function tickWheatBoosts(dt) {
    const decayDt = Math.max(0, dt - wheatBoostHoldS); // Account for the portion of a frame after grace expires.
    wheatBoostHoldS = Math.max(0, wheatBoostHoldS - dt);
    wheatBoostStrength = Math.max(0, wheatBoostStrength - decayDt / WHEAT_DECAY_S);
    if (wheatBoostStrength <= 1e-9) clearWheatBoosts();
  }

  function mountedMeleeStaminaMultiplier() {
    return Math.max(0.55, Number(mountedTrainingModifiers().meleeStamina) || 1); // Training discounts only mounted melee actions.
  }

  function mountedMeleeDamageMultiplier() {
    if (mountRideState !== 'mounted' || !mountRideEntity) return 1;
    const measuredSpeed = Math.hypot(Number(mountRideEntity.vx) || 0, Number(mountRideEntity.vy) || 0); // Actual collision-tested carrier displacement.
    const currentSpeed = mountRideEntity._mountVaultMotionFrame ? Math.min(measuredSpeed, mountCurrentSpeedPxS) : measuredSpeed; // Scripted burst velocity cannot manufacture gallop damage; brakes and collisions still lower the bonus.
    const baseSpeed = mountedTopSpeedPxS(); // Preserve the trained reference used to scale momentum damage.
    const ratio = currentSpeed / Math.max(1, baseSpeed); // Preserves extra damage from genuinely high boosted velocity, and zero bonus against collisions.
    return (1 + Math.min(1.8, Math.max(0, ratio) * 0.65)) * (Number(mountedTrainingModifiers().meleeDamage) || 1);
  }

  function setMountedCombatWindupBoost(owner, peakMultiplier, spentFraction) {
    if (mountRideState !== 'mounted' || !mountRideEntity || !owner) return false;
    const peak = Number(peakMultiplier); // The ability's mastery-adjusted maximum speed multiplier.
    const funded = Number(spentFraction); // Charge uses cumulative committed stamina; quick attacks use completed windup fraction after their upfront payment.
    if (!Number.isFinite(peak) || !Number.isFinite(funded)) return false;
    mountedWindupOwner = owner;
    mountedWindupSpentFraction = Math.max(0, Math.min(1, funded));
    const training = Math.max(1, Number(mountedTrainingModifiers().combatBurstDuration) || 1); // Sustained Gallop now builds speed sooner, rather than prolonging the boost after impact.
    const progress = Math.min(1, mountedWindupSpentFraction * training);
    mountedWindupMultiplier = progress > 0 ? 1 + (Math.min(3.5, Math.max(1, peak)) - 1) * progress * progress : 0; // Quadratic buildup avoids a sudden speed jump on the first stamina payment.
    ridingDebug.lastCombatWindup = { owner, spentFraction: mountedWindupSpentFraction, multiplier: mountedWindupMultiplier }; // Phone-readable proof of the windup's actual speed grant.
    return true;
  }

  function clearMountedCombatWindupBoost(owner) {
    if (mountedWindupOwner !== owner) return false; // An older interrupted attack must not cancel a newer technique.
    mountedWindupOwner = null;
    mountedWindupMultiplier = 0; // Actual mount velocity decelerates naturally; no fresh acceleration is supplied during Strike.
    mountedWindupSpentFraction = 0;
    return true;
  }

  function beginMountedCombatBurst(multiplier, seconds) {
    if (mountRideState !== 'mounted' || !mountRideEntity) return false;
    const mul = Number(multiplier); // Requested quick/heavy technique boost, independently clamped from wheat.
    const duration = Number(seconds); // Authored duration before the mount training extension.
    if (!Number.isFinite(mul) || mul <= 1 || !Number.isFinite(duration) || duration <= 0) return false;
    mountedCombatBoostMultiplier = Math.max(mountedCombatBoostMultiplier, Math.min(3.5, mul));
    mountedCombatBoostS = Math.max(mountedCombatBoostS, Math.min(6, duration * (Number(mountedTrainingModifiers().combatBurstDuration) || 1)));
    ridingDebug.lastCombatBurst = { multiplier: mountedCombatBoostMultiplier, durationS: mountedCombatBoostS, at: Date.now() }; // Mobile-visible proof of which burst fired.
    return true;
  }

  function updateWheatAndBreathing(m, dt, traveledPx) {
    tickWheatBoosts(dt);
    mountedCombatBoostS = Math.max(0, mountedCombatBoostS - dt);
    if (mountedCombatBoostS <= 0) mountedCombatBoostMultiplier = 1;
    if (wheatRemaining < WHEAT_MAX) {
      wheatRecoveryS += dt;
      while (wheatRecoveryS + 1e-9 >= WHEAT_RECOVER_S && wheatRemaining < WHEAT_MAX) {
        wheatRecoveryS = Math.max(0, wheatRecoveryS - WHEAT_RECOVER_S);
        wheatRemaining++;
      }
      if (wheatRemaining === WHEAT_MAX) wheatRecoveryS = 0;
    }
    const spent = WHEAT_MAX - wheatRemaining;
    if (spent > 0 && traveledPx > 0.2) {
      mountBreathClockS += dt;
      const interval = Math.max(1.4, 5.2 - spent * 0.9); // More spent wheats = more frequent single exertion utterances.
      if (mountBreathClockS >= interval) {
        mountBreathClockS = 0;
        if (window.AnimalVocalizations?.mountExertion?.(m)) {
          ridingDebug.lastBreath = spent;
        }
      }
    } else mountBreathClockS = 0;
    refreshMountWheatHud();
  }

  function mountAllowedInArea(area) {
    // Used by summon and both update paths: every authored/farmhouse/cavern
    // interior rejects mounts, while all exterior exploration areas allow them.
    return area === 'farm' || area === 'town' || deps._isZoneArea(area);
  }

  // ── Shared creature gait ──────────────────────────────────────────
  // game.js already routes ordinary creature movement through
  // AudioSystem.footstepAdvance(c, distPx) before updateCreatureAnimFrame().
  // This turns that EXISTING hook into the single gait authority:
  //   actual movement -> species gait phase -> run1->run2 contact -> footstep.
  // It directly advances c.runFrame and then pins _animLastX/Y to the position
  // just consumed. game.js's existing renderer/compositor therefore displays
  // the shared gait phase without advancing a second distance-based animation.
  //
  // Mounts use the exact same hook. Their only specialization is volume:
  // when a mount contact occurs, this hook emits the loud mount playback and
  // returns false to game.js's generic tickCreatureFootsteps caller so that
  // caller does NOT add a second quiet companion footstep.
  function isCreatureGaitState(state) {
    return !!(state?.def && Array.isArray(state.def.sprites?.run) && state.def.sprites.run.length);
  }

  // Read-only: this runs per creature per animation frame, so it must not write
  // back into the shared CREATURE_DB definition. Species registered after
  // Mounts.init simply fall through to the baseline here instead of being
  // lazily patched, which also keeps an authored override actually overridable.
  function creatureGaitRate(state) {
    const authored = Number(state?.def?.gaitCyclesPerSecond); // Authored per-species override when the definition carries one.
    return authored > 0 ? authored : DEFAULT_ANIMAL_GAIT_CYCLES_PER_SECOND;
  }

  function creatureMotionSpeedPxS(state, distPx) {
    const vx = Number(state?.vx) || 0; // Current actual creature velocity where the movement path exposes it.
    const vy = Number(state?.vy) || 0; // Paired with vx above so diagonal movement keeps the same gait frequency.
    const velocitySpeed = Math.hypot(vx, vy);
    if (velocitySpeed > 0.001) return velocitySpeed;
    const def = state?.def || {};
    const authoredSpeed = state?.stableRole === 'mount'
      ? Number(def.mountSpeed)
      : Number(def.moveSpeed || def.chaseSpeed || def.mountSpeed);
    return Number.isFinite(authoredSpeed) && authoredSpeed > 0.001
      ? authoredSpeed
      : Math.max(0.001, Number(distPx) || 0.001);
  }

  function resetCreatureGait(state) {
    if (!state) return;
    state._creatureGaitFrameProgress = 0; // Absolute fractional frame progress; one full run-array traversal equals one gait cycle.
    state._creatureGaitLastHz = creatureGaitRate(state);
    state._creatureGaitLastContactCount = 0;
    state.runFrame = 0;
    state.runFrameDistPx = 0;
    state.footstepAccum = 0; // Clears the superseded independent creature footstep-distance accumulator.
    state._animLastX = state.x; // Prevents the legacy run-frame distance path from consuming the same movement again.
    state._animLastY = state.y;
  }

  function advanceCreatureGait(state, distPx) {
    if (!isCreatureGaitState(state) || !(distPx > 0)) return 0;
    const runFrames = state.def.sprites.run; // Actual species run sprites; their count defines visual phases in one gait cycle.
    const frameCount = Math.max(1, runFrames.length);
    const gaitHz = creatureGaitRate(state) * (state === mountRideEntity && mountRideState === 'mounted' ? mountGaitRateMul : 1);
    const motionSpeedPxS = creatureMotionSpeedPxS(state, distPx);

    // dist/speed is locomotion time represented by ACTUAL ground covered.
    // Unblocked movement therefore remains exactly gaitHz regardless of
    // walk/chase/mount speed, while collision-shortened motion slows/stops
    // the gait instead of making the feet skate against an obstacle.
    const locomotionSeconds = Math.max(0, distPx / motionSpeedPxS);
    const frameAdvance = locomotionSeconds * gaitHz * frameCount;
    const startProgress = Number.isFinite(state._creatureGaitFrameProgress)
      ? state._creatureGaitFrameProgress
      : (state.runFrame === 1 && frameCount === 2 ? gaitFrameSpan(0, 2) : Math.max(0, Number(state.runFrame) || 0));
    const rawEndProgress = startProgress + frameAdvance;
    const nearestBoundary = Math.round(rawEndProgress); // Snap harmless FP residue at an authored frame boundary.
    const endProgress = Math.abs(rawEndProgress - nearestBoundary) < 1e-9 ? nearestBoundary : rawEndProgress;
    // Count only the run1 -> run2 boundary (or wrap for one-frame art).
    // Arithmetic also handles long frames crossing several cycles in O(1).
    const contactOffset = gaitFrameSpan(0, frameCount);
    const contactCount = Math.floor((endProgress - contactOffset + 1e-9) / frameCount)
      - Math.floor((startProgress - contactOffset + 1e-9) / frameCount);

    state._creatureGaitFrameProgress = endProgress; // Unwrapped so exact boundary crossings cannot double-fire after a cycle wrap.
    state._creatureGaitLastHz = gaitHz;
    state._creatureGaitLastContactCount = contactCount;
    state._creatureGaitLastSpeedPxS = motionSpeedPxS;
    state.runFrame = gaitFrameIndex(endProgress, frameCount);
    state.runFrameDistPx = 0;
    state.footstepAccum = 0;
    state._animLastX = state.x;
    state._animLastY = state.y;
    if (contactCount & 1) state.footstepFoot = !state.footstepFoot;
    return contactCount;
  }

  function creatureGaitDebugSnapshot(state) {
    if (!state) return null;
    const runFrames = state.def?.sprites?.run || [];
    return {
      species: state.creatureKey || state.def?.label || 'creature',
      gaitHz: creatureGaitRate(state),
      runFrame: Number(state.runFrame) || 0,
      runFrameCount: runFrames.length,
      run1CycleRatio: runFrames.length === 2 ? RUN1_CYCLE_RATIO : null, // Existing mobile gait diagnostic exposes the chosen split.
      frameProgress: Number(state._creatureGaitFrameProgress) || 0,
      lastContacts: Number(state._creatureGaitLastContactCount) || 0,
      lastSpeedPxS: Number(state._creatureGaitLastSpeedPxS) || 0,
    };
  }

  function installSharedCreatureGait() {
    const audio = window.AudioSystem;
    if (!audio) {
      window.__farmLog?.('[creature-gait] AudioSystem unavailable; shared gait hook not installed', 'audio');
      return;
    }

    let configuredSpecies = 0; // Mobile-readable count proving that the real runtime species table received the baseline.
    for (const [speciesKey, def] of Object.entries(deps?.CREATURE_DB || {})) {
      if (!Array.isArray(def?.sprites?.run) || !def.sprites.run.length) continue;
      if (!(Number(def.gaitCyclesPerSecond) > 0)) def.gaitCyclesPerSecond = DEFAULT_ANIMAL_GAIT_CYCLES_PER_SECOND; // One-time seeding at init; creatureGaitRate never writes here.
      configuredSpecies++;
    }

    if (!audio.__sharedCreatureGaitInstalled) {
      const originalFootstepAdvance = audio.footstepAdvance.bind(audio); // Preserves the existing player/NPC/trail distance helper for non-creature callers.
      audio.footstepAdvance = (state, distPx, stridePx) => {
        if (stridePx == null && isCreatureGaitState(state)) {
          const contactCount = advanceCreatureGait(state, distPx);
          if (!contactCount) return false;
          if (state.stableRole === 'mount') {
            // The shared gait owns the contact. Mounts merely substitute their
            // loud playback here; returning false suppresses game.js's generic
            // quiet-companion playback for this same contact.
            for (let i = 0; i < contactCount; i++) emitMountFootstep(state, distPx, state.def.sprites.run.length >= 2 ? 'run1->run2' : 'single-run-frame-cycle');
            return false;
          }
          return true;
        }
        return originalFootstepAdvance(state, distPx, stridePx);
      };
      audio.advanceCreatureGait = advanceCreatureGait;
      audio.resetCreatureGait = resetCreatureGait;
      audio.creatureGaitDebugSnapshot = creatureGaitDebugSnapshot;
      audio.__sharedCreatureGaitInstalled = true;
    }

    window.__farmLog?.(`[creature-gait] shared gait installed baseline=${DEFAULT_ANIMAL_GAIT_CYCLES_PER_SECOND.toFixed(2)}Hz species=${configuredSpecies} grehlr=${Number(deps?.CREATURE_DB?.grehlr?.gaitCyclesPerSecond || 0).toFixed(2)}Hz`, 'audio');
  }

  function emitMountFootstep(m, distPx, transition = 'run1->run2') {
    const audio = window.AudioSystem; // Existing surface/water routing and recorded-footstep pool.
    if (!audio) return;
    const distanceToPlayer = Math.hypot(m.x - deps.player.x, m.y - deps.player.y);
    const earshotPx = Math.max(deps.TILE, Number(audio.FOOTSTEP_EARSHOT_PX) || deps.TILE * 9);
    if (distanceToPlayer > earshotPx) return;
    const falloff = mountRideState === 'mounted' ? 1 : Math.max(0, 1 - distanceToPlayer / earshotPx);
    const totalVolumeScale = MOUNT_FOOTSTEP_VOLUME_SCALE * falloff;
    if (totalVolumeScale <= 0.002) return;
    const perLayerVolumeScale = totalVolumeScale / MOUNT_FOOTSTEP_NATIVE_LAYERS;
    const panRangePx = Math.max(deps.TILE, Number(audio.FOOTSTEP_PAN_RANGE_PX) || deps.TILE * 5);
    const pan = mountRideState === 'mounted' ? 0 : deps.clamp((m.x - deps.player.x) / panRangePx, -1, 1);
    const tile = audio.footstepTileAt(m.areaId, m.x, m.y, m.areaGrid, m.physicalFeetY ?? m.root?.position?.y);
    const surfaceKey = audio.footstepSurfaceKey(m.areaId, tile?.type ?? null, tile);
    const gaitDebug = audio.creatureGaitDebugSnapshot?.(m);

    for (let layer = 0; layer < MOUNT_FOOTSTEP_NATIVE_LAYERS; layer++) {
      audio.playFootstepSfx(m.areaId, tile, perLayerVolumeScale, pan);
    }
    mountFootstepDebug.emitted++;
    mountFootstepDebug.lastDistancePx = distPx;
    mountFootstepDebug.lastVolumeScale = totalVolumeScale;
    mountFootstepDebug.lastAtMs = Math.round(performance.now());
    mountFootstepDebug.lastTransition = transition;
    mountFootstepDebug.nativeLayers = MOUNT_FOOTSTEP_NATIVE_LAYERS;
    mountFootstepDebug.gaitHz = gaitDebug?.gaitHz ?? creatureGaitRate(m);
    if (surfaceKey !== mountFootstepDebug.surfaceKey) {
      mountFootstepDebug.surfaceKey = surfaceKey;
      window.__farmLog?.(`[mount-footstep] surface=${surfaceKey} transition=${transition} volumeScale=${totalVolumeScale.toFixed(2)} layers=${MOUNT_FOOTSTEP_NATIVE_LAYERS} gait=${mountFootstepDebug.gaitHz.toFixed(2)}Hz`, 'audio');
    }
  }

  // Mounts have no private gait. The caller tells us whether its movement
  // function already passed through game.js's generic tickCreatureFootsteps
  // hook; if not (steady ridden movement), we feed this one movement slice
  // through the SAME AudioSystem.footstepAdvance creature-gait hook exactly once.
  function updateMountLocomotion(m, dt, moving, movedPx, gaitAlreadyAdvanced = false, airborne = false) {
    if (airborne) { // Hold the first run frame through a vault or hop; landing resumes the gait from it.
      m.runFrame = 0; m.runFrameDistPx = 0; m._creatureGaitFrameProgress = 0;
      m._animLastX = m.x; m._animLastY = m.y;
      deps.updateCreatureAnimFrame(m, dt, true);
      return;
    }
    if (moving && movedPx > 0 && !gaitAlreadyAdvanced) {
      window.AudioSystem?.footstepAdvance?.(m, movedPx);
    }
    deps.updateCreatureAnimFrame(m, dt, moving);
  }

  function toggleMount() {
    if (mountRideState === 'none') beginSummonMount();
    else if (mountRideState === 'mounted' && mountRideEntity?._cliffWall) {
      deps.showToast('Finish climbing before dismissing your mount.', false); // Dismount is blocked mid-wall; the session stays intact.
      window.__farmLog?.('[mount] dismiss blocked during cliff wall travel', 'wildlife');
    }
    else if (mountRideState === 'mounted' || mountRideState === 'rushingIn') beginDismissMount();
    // 'mountingUp'/'dismountingDown'/'rushingOut': mid-transition, ignore
    // extra presses until it settles into a steady state.
  }

  // Off-screen, in a random-ish direction behind the player rather than always
  // dead behind (so the rush-in doesn't look identical every time), but only
  // on a tile that is walkable AND has a real path to the player. A fixed
  // distance point can land inside a fence/building/cliff, where the mount
  // pins itself, jitters against the collision reposition, and the rush-in
  // timeout then drags the player to it. Candidates are tried far-to-near;
  // the player's own spot is the last resort.
  function pickMountSpawnPoint() {
    const T = deps.TILE;
    const marginPx = T * 1.5;
    const minX = (window.GridTileAccessors?.getActiveMinCol?.() ?? 0) * T + marginPx; // Respect expanded western farm coordinates when summoning.
    const maxX = deps.getActiveCols() * T - marginPx, maxY = deps.getActiveRows() * T - marginPx;
    const playerCol = Math.floor(deps.player.x / T), playerRow = Math.floor(deps.player.y / T);
    const walkable = deps.creatureTileWalkable;
    const finder = window.TilePathfinding;
    const playerTileOpen = !walkable || walkable(playerCol, playerRow);
    const baseAngle = deps.player.angle + Math.PI + (deps.rnd() - 0.5) * (Math.PI * 0.6);
    const angleSteps = [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.6, -1.6, Math.PI];
    for (const distTiles of [MOUNT_SPAWN_DIST_TILES, 7, 5, 3.5]) {
      for (const da of angleSteps) {
        const a = baseAngle + da;
        const x = deps.clamp(deps.player.x + Math.cos(a) * T * distTiles, minX, maxX);
        const y = deps.clamp(deps.player.y + Math.sin(a) * T * distTiles, marginPx, maxY);
        const col = Math.floor(x / T), row = Math.floor(y / T);
        if (walkable && !walkable(col, row)) continue;
        if (walkable && finder && playerTileOpen) {
          const path = finder.findPath(col, row, playerCol, playerRow, walkable, {
            bounds: finder.boxAround(col, row, playerCol, playerRow, 8), maxNodes: 2500,
          });
          if (!path) continue;
        }
        return { x: (col + 0.5) * T, y: (row + 0.5) * T };
      }
    }
    return { x: deps.player.x, y: deps.player.y };
  }

  function beginSummonMount() {
    if (deps.player.climbing) {
      deps.showToast('Finish climbing before calling your mount.', false);
      window.__farmLog?.('[mount] summon blocked during cliff climb', 'wildlife');
      return;
    }
    if (!mountAllowedInArea(deps.getCurrentArea())) {
      deps.showToast('Mounts cannot be called indoors.', false);
      return;
    }
    const activeMountId = deps.getActiveMountId();
    if (activeMountId && window.WagonPrototype?.draftBusyIds?.includes(activeMountId)) {
      deps.showToast('Your mount is with the wagon.', false);
      return;
    }
    const activeStabled = activeMountId ? deps.getStable().find(s => s.id === activeMountId) : null;
    if (!activeStabled || !deps.CREATURE_DB[activeStabled.kind]) {
      deps.showToast('No mount set in your stable.', false);
      return;
    }
    const { x: spawnX, y: spawnY } = pickMountSpawnPoint();
    const mount = deps.makeCreatureEntity(activeStabled.kind, spawnX, spawnY, {
      isCompanion: true, name: activeStabled.name, homeX: spawnX, homeY: spawnY, state: 'idle',
      master: deps.player, genotype: activeStabled.genotype, stableRole: 'mount',
    });
    if (!mount) return;
    deps.companionObjects.add(mount);
    mountRideEntity = mount;
    const priorSurfaceOverride = mount.surfaceYOverride; // Preserves any authored dynamic height override outside town.
    mount.surfaceYOverride = () => {
      if (mount._cliffWall && Number.isFinite(mount._cliffWallSurfaceY)) return mount._cliffWallSurfaceY; // Wall session is the absolute feet-Y authority (mesh also reads _cliffClimb.surfaceY first).
      const hop = mount._mountHop; // Manual vaults own absolute feet Y, even when flying between different terrain heights.
      if (hop?.manual || hop?.obstacleHop) return hop.feetY - (mount._banditLungeHopCurrent || 0);
      const townY = mountedTownSurfaceY(mount); // The creature mesh samples this on each pose update, before rider pinning.
      return Number.isFinite(townY) ? townY : priorSurfaceOverride?.call?.(mount);
    };
    resetMountRidingResource();
    whistleMount('sfx_whistle2.m4a');
    window.GroundObstacleAvoidance?.reset('mounted'); // A summoned animal starts with no steering history from a prior ride.
    mountRideState = 'rushingIn';
    mountCruiseHeading = mountAngle = deps.player.angle;
    mountCurrentSpeedPxS = 0;
    mountRushInT = 0;
    window.AudioSystem?.resetCreatureGait?.(mount);
    mountFootstepDebug.emitted = 0;
    mountFootstepDebug.surfaceKey = null;
    mountFootstepDebug.lastDistancePx = 0;
    mountFootstepDebug.lastVolumeScale = 0;
    mountFootstepDebug.lastAtMs = 0;
    mountFootstepDebug.lastTransition = null;
    mountFootstepDebug.nativeLayers = 0;
    mountFootstepDebug.gaitHz = creatureGaitRate(mount);
  }

  function beginDismissMount() {
    if (mountRideEntity?._cliffWall) return false; // Mid-wall dismount is blocked, not a detach into the face.
    window.GroundObstacleAvoidance?.reset('mounted');
    window.WorldActionInputClaims?.clearClaims?.('mount-riding');
    mountActionsClaimed = false;
    window.Combat?.input?.abortAllPresses?.(); // Dismount cancels any mounted hold/queued swing before the carrier begins leaving.
    if (!mountRideEntity) { mountRideState = 'none'; refreshMountWheatHud(); return; }
    // Dismounting while a low-rock jump is still active must not leave the mount
    // permanently in an airborne hop or carry its visual lift into rush-out.
    clearMountHop(mountRideEntity, true);
    mountRideState = 'dismountingDown';
    refreshMountWheatHud(); // Hide the mounted-only wheat override immediately, not one frame after the dismount starts.
    mountTransitionT = 0;
    mountTransitionFromX = deps.player.x; mountTransitionFromY = deps.player.y;
    // Dismount to the mount's side (perpendicular to its heading) rather
    // than right in front of/behind it.
    const sideAngle = mountAngle + Math.PI / 2;
    mountDismountTargetX = mountRideEntity.x + Math.cos(sideAngle) * deps.TILE * 0.6;
    mountDismountTargetY = mountRideEntity.y + Math.sin(sideAngle) * deps.TILE * 0.6;
  }

  // Involuntary dismount (tzatzul grab, death): release the rider in place — whoever took them owns
  // their position, so no dismount lerp — and send the mount rushing out like a dismissal. Camera
  // framing derives from ride state (FOV kick, target), so clearing it restores the regular camera.
  function forceDismount() {
    if (mountRideState === 'none') return false;
    const m = mountRideEntity;
    window.GroundObstacleAvoidance?.reset('mounted');
    window.WorldActionInputClaims?.clearClaims?.('mount-riding');
    mountActionsClaimed = false;
    window.Combat?.input?.abortAllPresses?.();
    if (m) { clearCliffWall(m, { feetY: null }); clearMountHop(m, true); } // Grab/death rush-out never carries the wall session or its stale feet Y.
    mountCurrentSpeedPxS = 0; mountRushFovDeg = 0;
    if (m && m.health > 0) {
      mountRideState = 'rushingOut';
      mountRushOutAngle = m.facing + Math.PI;
      mountRushOutT = 0;
    } else {
      if (m) { deps.despawnCreature(m); deps.companionObjects.delete(m); }
      mountRideState = 'none'; mountRideEntity = null;
    }
    refreshMountWheatHud();
    return true;
  }

  // A broken-Footing rider or mount cannot remain attached to a moving
  // carrier. Release in place instead of lerping a ragdoll through a wall.
  function releaseProneMountedPair(m) {
    if (!m || !['mounted', 'mountingUp'].includes(mountRideState) || !(m.prone || deps.player.prone)) return false;
    clearCliffWall(m); // Prone release settles feet Y at the wall base instead of leaving the face height behind.
    clearMountHop(m, true);
    window.GroundObstacleAvoidance?.reset('mounted');
    window.WorldActionInputClaims?.clearClaims?.('mount-riding');
    mountActionsClaimed = false;
    window.Combat?.input?.abortAllPresses?.();
    mountCurrentSpeedPxS = 0;
    mountRideState = 'none'; mountRideEntity = null;
    deps.despawnCreature(m); deps.companionObjects.delete(m);
    refreshMountWheatHud();
    return true;
  }

  function updateMountRide(dt) {
    // Safety net: a grabbed or dead rider is not mounted, whatever the ride state still says.
    if (mountRideState === 'mounted' && (deps.player.tzatzulCapturedBy || deps.player.health <= 0)) forceDismount();
    ensureMountWheatHud();
    syncMountedActionClaims();
    refreshMountWheatHud();
    const mountActive = mountRideState !== 'none';
    if (mountActive !== _lastMountActiveClass) {
      _lastMountActiveClass = mountActive;
      deps.btnCallMount?.classList.toggle('active', mountActive);
    }
    if (mountRideState === 'none') return;
    const m = mountRideEntity;
    if (!m || m.health <= 0) {
      if (m) { clearCliffWall(m, { feetY: null }); clearMountHop(m, m.areaId === deps.getCurrentArea()); if (!m._deathTransitionStarted) deps.despawnCreature(m); deps.companionObjects.delete(m); } // The resource/death owner retains its corpse and presentation.
      mountRideState = 'none'; mountRideEntity = null;
      return;
    }
    if (releaseProneMountedPair(m)) return;
    if (mountRideState === 'rushingIn' || mountRideState === 'rushingOut') window.ResourceSystem?.beginMovementFrame?.(m); // Summoned ground travel has the same once-per-frame wind guard as other creatures.
    // While the summoned mount is rushing in (or running out after dismount),
    // the player is still on foot. Only boarding/riding owns and cancels an active roll.
    if (mountRideState !== 'rushingIn' && mountRideState !== 'rushingOut') {
      deps.player.dodging = false;
      deps.player.dodgeT = 0;
    }
    const currentArea = deps.getCurrentArea();
    if (!mountAllowedInArea(currentArea)) {
      // Covers rushing, mounting, mounted, and dismissing states alike; no
      // mount mesh is ever relocated into an interior scene.
      clearCliffWall(m, { feetY: null });
      resetMountVaultPose(m);
      m._mountHop = null; m._banditLungeHopCurrent = 0; // No airborne presentation or stale vault on an indoor-dismissed carrier.
      deps.despawnCreature(m);
      deps.companionObjects.delete(m);
      mountRideState = 'none'; mountRideEntity = null;
      deps.btnCallMount?.classList.remove('active');
      window.__farmLog?.(`[mount] dismissed at indoor boundary (${currentArea})`, 'wildlife');
      return;
    }

    // An area transition can land mid-ride-transition, not just mid-mounted.
    if (m.areaId !== currentArea) {
      relocateMountForAreaChange(m);
      if (mountRideState === 'mountingUp' || mountRideState === 'dismountingDown') {
        mountTransitionFromX = deps.player.x; mountTransitionFromY = deps.player.y;
      }
      if (mountRideState === 'dismountingDown') {
        const sideAngle = mountAngle + Math.PI / 2;
        mountDismountTargetX = m.x + Math.cos(sideAngle) * deps.TILE * 0.6;
        mountDismountTargetY = m.y + Math.sin(sideAngle) * deps.TILE * 0.6;
      }
    }

    if (mountRideState === 'rushingIn') {
      mountRushInT += dt;
      const stepStartX = m.x, stepStartY = m.y;
      const travel = deps.travelCreatureToward || deps.moveCreatureToward; // Pathfinds around fences/buildings if the straight run stalls.
      const moving = travel(m, deps.player.x, deps.player.y, MOUNT_RUSH_SPEED_PX, dt);
      const movedPx = Math.hypot(m.x - stepStartX, m.y - stepStartY);
      const aim = Math.atan2(deps.player.y - m.y, deps.player.x - m.x);
      m.facing = aim;
      updateMountedCreatureMesh(m, dt, aim);
      // moveCreatureToward already invoked the generic creature footstep hook,
      // which is now also the shared gait authority. Render only; do not
      // advance the same displacement a second time here.
      updateMountLocomotion(m, dt, moving, movedPx, true);
      const arrived = Math.hypot(deps.player.x - m.x, deps.player.y - m.y) <= deps.TILE * MOUNT_ARRIVE_PX_TILES;
      if (arrived || mountRushInT >= 6) {
        // Timed out while still stuck: bring the mount to the rider instead of
        // letting mountingUp drag the player across the map to the mount.
        if (!arrived) { m.x = deps.player.x; m.y = deps.player.y; m._travelPath = null; }
        mountRideState = 'mountingUp';
        mountTransitionT = 0;
        mountTransitionFromX = deps.player.x; mountTransitionFromY = deps.player.y;
        mountCruiseHeading = mountAngle = m.facing;
      }
      return;
    }

    if (mountRideState === 'mountingUp') {
      mountTransitionT = Math.min(1, mountTransitionT + dt / MOUNT_TRANSITION_S);
      deps.player.x = mountTransitionFromX + (m.x - mountTransitionFromX) * mountTransitionT;
      deps.player.y = mountTransitionFromY + (m.y - mountTransitionFromY) * mountTransitionT;
      deps.player.vx = 0; deps.player.vy = 0;
      updateMountedCreatureMesh(m, dt, m.facing);
      updateMountLocomotion(m, dt, false, 0);
      if (mountTransitionT >= 1) mountRideState = 'mounted';
      return;
    }

    if (mountRideState === 'mounted') {
      // Position/heading itself is driven by updateMountedMovement; this just
      // keeps the mount mesh synchronized with its logical transform.
      updateMountedCreatureMesh(m, dt, m.facing);
      return;
    }

    if (mountRideState === 'dismountingDown') {
      mountTransitionT = Math.min(1, mountTransitionT + dt / MOUNT_TRANSITION_S);
      deps.player.x = mountTransitionFromX + (mountDismountTargetX - mountTransitionFromX) * mountTransitionT;
      deps.player.y = mountTransitionFromY + (mountDismountTargetY - mountTransitionFromY) * mountTransitionT;
      deps.player.vx = 0; deps.player.vy = 0;
      updateMountedCreatureMesh(m, dt, m.facing);
      updateMountLocomotion(m, dt, false, 0);
      if (mountTransitionT >= 1) {
        mountRideState = 'rushingOut';
        mountRushOutAngle = m.facing + Math.PI;
        mountRushOutT = 0;
      }
      return;
    }

    if (mountRideState === 'rushingOut') {
      mountRushOutT += dt;
      const targetX = m.x + Math.cos(mountRushOutAngle) * deps.TILE * 2;
      const targetY = m.y + Math.sin(mountRushOutAngle) * deps.TILE * 2;
      const stepStartX = m.x, stepStartY = m.y;
      const moving = deps.moveCreatureToward(m, targetX, targetY, MOUNT_RUSH_SPEED_PX, dt);
      const movedPx = Math.hypot(m.x - stepStartX, m.y - stepStartY);
      updateMountedCreatureMesh(m, dt, mountRushOutAngle);
      // Same as rush-in: moveCreatureToward already consumed this movement
      // through the one shared gait/contact hook.
      updateMountLocomotion(m, dt, moving, movedPx, true);
      if (Math.hypot(deps.player.x - m.x, deps.player.y - m.y) >= deps.TILE * MOUNT_DESPAWN_DIST_TILES || mountRushOutT >= 3) {
        clearCliffWall(m, { feetY: null }); // Despawn never leaves a wall session or stale feet Y behind.
        deps.despawnCreature(m);
        deps.companionObjects.delete(m);
        mountRideState = 'none';
        mountRideEntity = null;
      }
      return;
    }
  }

  // Town's bridge and porch tops are *physical* floor heights for the mount,
  // just as they already are for an on-foot player. Ordinary animals receive a
  // temporary terrain/support lift only after the rider is pinned, which used
  // to raise the mount without its rider (and could double the town offset).
  // The creature renderer already accepts surfaceYOverride, so keep this
  // calculation in the mount module instead of adding a second render offset.
  function mountedTownGroundAt(mount, x, z) {
    const tile = (mount.areaGrid || deps.getActiveGrid?.())?.[Math.floor(z)]?.[Math.floor(x)]; // Same underlying grid used by creature footsteps.
    if (!tile) return NaN;
    const tileY = Number(deps.tileSurfaceYInArea?.(tile, 'town')); // Town bridge tops use this absolute tile-ground datum.
    const subtleY = Number(window.HobunjiTownSubtleElevation?.sampleHeightAt?.(x, z)); // Underlying continuous town slope.
    return Number.isFinite(tileY) ? tileY + (Number.isFinite(subtleY) ? subtleY : 0) : NaN;
  }

  function sampleMountedTownPath(mount, x, z, previous = null, seedY = NaN) {
    const elevation = window.HobunjiWalkableElevation; // Shared on-foot walkable floor authority.
    const destinationGround = mountedTownGroundAt(mount, x, z);
    if (!elevation?.worldSurfaceTopAt || !Number.isFinite(destinationGround)) return null;
    const distance = previous ? Math.hypot(x - previous.x, z - previous.z) : Infinity; // Only consecutive motion can be treated as a stair approach.
    const continuous = distance <= MOUNT_TOWN_TRACKING_DISTANCE_TILES; // Do not follow a bridge path across a teleport.
    const count = continuous ? Math.min(MOUNT_TOWN_STAIR_MAX_SAMPLES, Math.max(1, Math.ceil(distance / MOUNT_TOWN_STAIR_SAMPLE_TILES))) : 1;
    let feetY = continuous ? previous.y : (Number.isFinite(seedY) ? seedY : destinationGround); // Each physical/visual path owns its separate last foot height.
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const sx = continuous ? previous.x + (x - previous.x) * t : x; // Intermediate actual stair point.
      const sz = continuous ? previous.z + (z - previous.z) * t : z;
      const groundY = i === count ? destinationGround : mountedTownGroundAt(mount, sx, sz);
      if (!Number.isFinite(groundY)) continue;
      const ceiling = Math.max(groundY, feetY) + MOUNT_TOWN_MAX_STEP_UP; // Overhead decks remain unreachable from below.
      const top = Number(elevation.worldSurfaceTopAt(sx, sz, groundY, 'town', ceiling)); // Exact absolute support top, never an additive lift.
      feetY = Number.isFinite(top) ? top : groundY;
    }
    return { y: feetY, groundY: destinationGround, onSupport: feetY > destinationGround + 0.01 }; // Exact visual contact only for an actual raised platform.
  }

  function mountedTownSurfaceY(mount) {
    const area = mount?.areaId || deps?.getCurrentArea?.();
    mount._mountedTownSurfaceActive = false;
    if (area !== 'town' || !window.HobunjiWalkableElevation?.worldSurfaceTopAt
        || !window.HobunjiTownSubtleElevation?.sampleHeightAt
        || !Number.isFinite(mount.x) || !Number.isFinite(mount.y)) {
      mount._mountedTownSurfaceArea = null;
      mount._mountedTownSurfacePrevious = null; // Prevent previous-area support history leaking into town after a transition.
      mount._mountedTownRenderPrevious = null;
      mount._mountedTownRenderOnSupport = false;
      mount._mountedTownOnSupport = false;
      return NaN;
    }
    const x = mount.x / deps.TILE, z = mount.y / deps.TILE; // Logical carrier feet, before its renderer's XZ smoothing.
    const previous = mount._mountedTownSurfaceArea === area ? mount._mountedTownSurfacePrevious : null;
    const riderY = Math.hypot(mount.x - deps.player.x, mount.y - deps.player.y) <= deps.TILE
      && Number.isFinite(deps.player.physicalFeetY) ? deps.player.physicalFeetY : NaN; // Summoning beside an already elevated rider starts at their deck height.
    const result = sampleMountedTownPath(mount, x, z, previous, riderY);
    if (!result) return NaN;
    mount._mountedTownSurfaceY = result.y;
    mount._mountedTownSurfacePrevious = { x, z, y: result.y }; // Physical jump/dismount footing follows the logical carrier.
    mount._mountedTownSurfaceArea = area;
    mount._mountedTownOnSupport = result.onSupport;
    mount._mountedTownSurfaceActive = true; // Suppress the later, duplicate animal render-only lift in town.
    return result.y;
  }

  function removeMountVaultTilt(m) {
    const pose = m._mountVaultRender; // Named pitch contribution for the currently bound mount rig.
    if (pose?.applied) {
      if (pose.composed) window.ActorRigCompositor?.clear(pose.group, 'mount-vault-tilt');
      else pose.group.quaternion.copy(pose.base); // Standalone legacy fixture only.
      pose.applied = false;
    }
  }

  function resetMountVaultPose(m) {
    removeMountVaultTilt(m);
    m._mountVaultRender = null;
    m._mountVaultPitch = 0;
    m._mountVaultHeading = 0;
    m._mountVaultLandingY = null; // No pending exact render after dismissal or relocation.
    m._mountVaultMotionFrame = false; // No stale combat momentum cap after cancelling a vault.
  }

  function applyMountVaultTilt(m) {
    const pitch = m._mountVaultPitch || 0; // Signed tangent to actual flight; zero means no render work.
    const group = m.avatarRef?.group;
    if (!pitch || !group?.quaternion?.clone || !group.position?.clone) return;
    const compositor = window.ActorRigCompositor;
    let pose = m._mountVaultRender; // Cached quaternion/axis scratch; no per-frame allocation.
    if (!pose || pose.group !== group) {
      removeMountVaultTilt(m);
      pose = m._mountVaultRender = { group, base: group.quaternion.clone(), axis: group.position.clone(),
        delta: group.quaternion.clone(), inverse: group.quaternion.clone(), applied: false, composed: false };
    }
    const yaw = m._mountVaultHeading || 0; // World X/Z bearing; positive pitch raises the forward direction.
    pose.axis.set(-Math.sin(yaw), 0, Math.cos(yaw));
    if (compositor) {
      if (!compositor.canWriteSolvedTransform(group, 'quaternion')) return;
      // Three.rotateOnWorldAxis premultiplies the root. Convert that same
      // world-axis stroke into a local postmultiply contribution.
      pose.inverse.copy(group.quaternion).invert();
      pose.delta.copy(pose.inverse).multiply(pose.base.setFromAxisAngle(pose.axis, pitch)).multiply(group.quaternion);
      pose.composed = true;
      pose.applied = compositor.setQuaternion(group, 'mount-vault-tilt', pose.delta);
    } else if (group.rotateOnWorldAxis) {
      pose.base.copy(group.quaternion);
      group.rotateOnWorldAxis(pose.axis, pitch);
      pose.composed = false;
      pose.applied = true;
    }
  }

  function updateMountVaultPose(m, dt, flight, movedDx, movedDy, fromY) {
    if (!(dt > 0) || (!flight && !m._mountVaultPitch)) return;
    let target = 0; // Grounded mount returns to its native gait pose.
    if (flight && m._mountHop) {
      const toY = m._mountHop.manual || m._mountHop.obstacleHop ? m._mountHop.feetY : (m._banditLungeHopCurrent || 0);
      const horizontal = Math.hypot(movedDx, movedDy) / deps.TILE; // Convert horizontal px to the same world units as height.
      const vertical = toY - fromY;
      if (horizontal > 1e-6) m._mountVaultHeading = Math.atan2(movedDy, movedDx);
      else if (!Number.isFinite(m._mountVaultHeading)) m._mountVaultHeading = mountAngle;
      target = horizontal > 1e-6 || Math.abs(vertical) > 1e-6
        ? Math.atan2(vertical, horizontal) : (m._mountVaultPitch || 0);
      m.facing = m._mountVaultHeading; // Wind-composed motion may differ from committed launch yaw.
    } else {
      m._mountVaultHeading = m.facing;
    }
    const response = m._mountHop?.manual ? 1 : 1 - Math.exp(-VAULT_PITCH_RESPONSE * dt); // Immediate airborne alignment, smooth grounded recovery.
    const pitch = (m._mountVaultPitch || 0) + (target - (m._mountVaultPitch || 0)) * response;
    m._mountVaultPitch = Math.abs(pitch) < 0.003 && target === 0 ? 0 : pitch;
  }

  function updateMountedCreatureMesh(mount, dt, angle) {
    if (mount._mountVaultRender?.applied) removeMountVaultTilt(mount); // Never accumulate tilt or feed it into the native renderer.
    const manual = (mount._mountHop?.manual || mount._mountHop?.obstacleHop) ? mount._mountHop : null; // Both flight owners provide absolute world Y.
    const landingY = mount._mountVaultLandingY;
    const exactVault = !!manual || Number.isFinite(landingY); // Manual bursts and their touchdown bypass ordinary pose lag.
    const priorPosition = mount.avatarRef?.group?.position;
    if (exactVault) {
      // Seed the native prism yaw before it computes plane deltas, legs and
      // hands. The PNG camera deadzone itself remains native.
      mount.groupRot = -((angle ?? 0) + (mount.def?.aimAngleOffset || 0)) + Math.PI / 2;
      if (priorPosition) {
        priorPosition.x = mount.x / deps.TILE;
        priorPosition.z = mount.y / deps.TILE;
      }
    }
    deps.updateCreatureMesh(mount, dt, angle); // Native rig, HUD and normal locomotion remain authoritative.
    const position = mount.avatarRef?.group?.position;
    if (position && mount._cliffWall && Number.isFinite(mount._cliffWallSurfaceY)) {
      // Wall height is absolute: pin the carrier flush to the session surface
      // (no mesh Y lag trailing below the face), shadow stays at the base.
      const x = mount.x / deps.TILE, z = mount.y / deps.TILE;
      const rootHeight = (mount.groundLift ?? mount.halfHeight ?? 0) * (mount.scaleY ?? 1);
      const compositor = window.ActorRigCompositor;
      if (compositor) compositor.setSolvedVector(mount.avatarRef.group, 'position', x, mount._cliffWallSurfaceY + rootHeight, z);
      else position.set(x, mount._cliffWallSurfaceY + rootHeight, z);
      const shadowY = mount._cliffWall.session.baseY + deps.characterGroundShadowSurfaceOffset();
      mount.groundShadow?.position?.set(x, shadowY, z);
      mount._ringHud?.position?.set(x, shadowY, z);
      applyMountVaultTilt(mount);
      return;
    }
    if (position && exactVault) {
      const x = mount.x / deps.TILE, z = mount.y / deps.TILE;
      const rootHeight = (mount.groundLift ?? mount.halfHeight ?? 0) * (mount.scaleY ?? 1);
      const lateLift = !manual && !mount._mountedTownSurfaceActive
        ? Number(window.HobunjiAnimalSubtleElevation?.totalLiftAt?.(x, z, mount.areaId)) || 0 : 0; // Grounded late lift remains owned by the existing render hook.
      const exactY = (manual ? manual.feetY : landingY) + rootHeight - lateLift; // Native carrier position target.
      const compositor = window.ActorRigCompositor;
      if (compositor) compositor.setSolvedVector(mount.avatarRef.group, 'position', x, exactY, z);
      else position.set(x, exactY, z);
      // Ground siblings do not follow the airborne body's surface override.
      // Reuse its last sampled safe support while crossing unsupported cells.
      const supportY = manual ? manual.safeGroundY : landingY;
      const shadowY = supportY + deps.characterGroundShadowSurfaceOffset() - lateLift;
      mount.groundShadow?.position?.set(x, shadowY, z);
      mount._ringHud?.position?.set(x, shadowY, z);
      if (!manual && mount._mountedTownSurfaceActive) {
        mount._mountedTownRenderPrevious = { x, z, y: landingY }; // Start the next bridge interpolation at exact touchdown.
      }
      applyMountVaultTilt(mount); // Landing remains exact through repeated render calls until the next physics tick.
      return;
    }
    applyMountVaultTilt(mount);
    if (manual || !mount._mountedTownSurfaceActive || !position) return; // Airborne vault height supersedes the grounded bridge path.
    const result = sampleMountedTownPath(mount, position.x, position.z,
      mount._mountedTownRenderPrevious, mount._mountedTownSurfaceY);
    if (!result) return;
    if (result.onSupport || mount._mountedTownRenderOnSupport) {
      const rootHeight = (mount.groundLift ?? mount.halfHeight ?? 0) * (mount.scaleY ?? 1); // Mirrors creature renderer root height above physical feet.
      const surfaceY = result.y + rootHeight + (mount._banditLungeHopCurrent || 0); // Preserve exact bridge tread and hop.
      const compositor = window.ActorRigCompositor;
      if (compositor) compositor.setSolvedVector(mount.avatarRef.group, 'position', position.x, surfaceY, position.z);
      else position.y = surfaceY;
      if (mount.groundShadow?.position) {
        mount.groundShadow.position.y = result.y + deps.characterGroundShadowSurfaceOffset(); // Ground shadow belongs to the visual bridge tread, not an ahead-of-render logical tile.
      }
    }
    mount._mountedTownRenderOnSupport = result.onSupport;
    mount._mountedTownRenderPrevious = { x: position.x, z: position.z, y: result.y }; // Separate from the potentially ahead-of-render physics position.
  }

  // Steady mounted movement gives the mount ownership of the rendered world
  // transform. Both entities keep their existing logical coordinates, but the
  // rider uses the carrier's FINAL smoothed mesh position.
  function pinMountedRiderMesh(riderMesh, seatLift = 0) {
    const m = mountRideEntity;
    const carrierPosition = m?.avatarRef?.group?.position;
    if (mountRideState !== 'mounted' || !carrierPosition || !riderMesh?.position) {
      mountRenderSync.active = false;
      return false;
    }

    const riderSeatOffsetY = (Number(seatLift) || 0) - (Number(m.groundLift ?? m.halfHeight) || 0);
    // Non-town animals still receive their terrain lift in the render hook,
    // *after* this pin. Mirror that single visual delta on the rider there;
    // in town the carrier already stands on the absolute deck top instead.
    const laterAnimalLift = m._mountedTownSurfaceActive || m._cliffWall ? 0 // Wall carrier Y is already the absolute session surface.
      : (m._mountHop?.manual || m._mountHop?.obstacleHop) ? 0 // Both flight types carry absolute terrain height.
      : Number(window.HobunjiAnimalSubtleElevation?.totalLiftAt?.(carrierPosition.x, carrierPosition.z, m.areaId));
    const visualLiftY = Number.isFinite(laterAnimalLift) ? laterAnimalLift : 0; // Preserve alignment when crossing farm hills without double-lifting the town bridge.
    const pitch = m._mountVaultRender?.applied ? m._mountVaultPitch : 0; // Follow the tilted seat without rotating the rider's independent attack/look pose.
    let targetX = carrierPosition.x, targetZ = carrierPosition.z; // Ordinary seated rendering avoids any extra trig.
    let targetY = carrierPosition.y + riderSeatOffsetY + visualLiftY;
    if (pitch) {
      const seatShift = -riderSeatOffsetY * Math.sin(pitch); // A tilted local up vector moves the seat opposite the nose.
      targetX += seatShift * Math.cos(m._mountVaultHeading || 0);
      targetZ += seatShift * Math.sin(m._mountVaultHeading || 0);
      targetY = carrierPosition.y + riderSeatOffsetY * Math.cos(pitch) + visualLiftY;
    }
    if (m._cliffWall && Number.isFinite(m._cliffWallSurfaceY)) {
      deps.player.physicalFeetY = m._cliffWallSurfaceY; // Rider, interactions and shoulder-camera focus rise with the wall surface.
    } else if (m._mountHop?.manual || m._mountHop?.obstacleHop) {
      deps.player.physicalFeetY = m._mountHop.feetY; // Rider interactions follow the actual airborne carrier, not the old terrain surface.
    } else if (Number.isFinite(m._mountVaultLandingY)) {
      deps.player.physicalFeetY = m._mountVaultLandingY; // Native player mesh may resample another floor before saddle pin.
    } else if (m._mountedTownSurfaceActive && Number.isFinite(m._mountedTownSurfaceY)) {
      deps.player.physicalFeetY = m._mountedTownSurfaceY; // Dismount, jumping, and reachable stair probes inherit the mount's actual floor.
    }
    mountRenderSync.visualLiftY = visualLiftY; // Pixel Probe can distinguish renderer-time animal lift from physical bridge footing.
    mountRenderSync.surfaceGroundY = m._cliffWall ? m._cliffWallSurfaceY : m._mountedTownSurfaceActive ? m._mountedTownSurfaceY : null; // Mobile ground diagnostic, no console required.
    mountRenderSync.active = true;
    mountRenderSync.beforeXzDriftTiles = Math.hypot(riderMesh.position.x - targetX, riderMesh.position.z - targetZ);
    mountRenderSync.verticalCorrectionTiles = targetY - riderMesh.position.y;
    const compositor = window.ActorRigCompositor;
    if (compositor) {
      if (!compositor.setSolvedVector(riderMesh, 'position', targetX, targetY, targetZ)) {
        mountRenderSync.active = false; // A carried/paired pose has priority over the saddle presentation.
        return false;
      }
    } else riderMesh.position.set(targetX, targetY, targetZ);
    mountRenderSync.afterXzDriftTiles = Math.hypot(riderMesh.position.x - targetX, riderMesh.position.z - targetZ);
    return true;
  }

  // Catch the mount up after farm/town/wilderness area transitions instead
  // of teaching every player-transition call site about mounts.
  function relocateMountForAreaChange(m) {
    const oldScene = m.scene || deps.scene;
    oldScene.remove(m.avatarRef.group);
    if (m.groundShadow) oldScene.remove(m.groundShadow);
    const newScene = deps.getActiveScene();
    m.scene = newScene;
    m.areaGrid = deps.getActiveGrid();
    m.areaCols = deps.getActiveCols();
    m.areaRows = deps.getActiveRows();
    m.areaId = deps.getCurrentArea();
    m.x = deps.player.x; m.y = deps.player.y;
    const interruptedVault = !!(m._mountHop?.manual || m._mountHop?.obstacleHop); // Reset old absolute air height only when crossing areas mid-vault.
    const interruptedWall = clearCliffWall(m, { feetY: null }); // Area change ends any wall session; new-area surface below replaces stale feet Y.
    resetMountVaultPose(m);
    m._mountHop = null; m._banditLungeHopCurrent = 0; // Relocation owns the new area's coordinates; do not settle back into the old map.
    mountRockScanS = 0;
    m.vx = 0; m.vy = 0;
    window.AudioSystem?.resetCreatureGait?.(m);
    mountFootstepDebug.surfaceKey = null;
    const minCol = window.GridTileAccessors?.getActiveMinCol?.(m.areaId) ?? 0;
    const col = deps.clamp(Math.floor(m.x / deps.TILE), minCol, m.areaCols - 1);
    const row = deps.clamp(Math.floor(m.y / deps.TILE), 0, m.areaRows - 1);
    const surfY = m.areaGrid[row]?.[col] ? deps.tileSurfaceYInArea(m.areaGrid[row][col], m.areaId) : 0;
    if ((interruptedVault || interruptedWall) && Number.isFinite(surfY)) { deps.player.physicalFeetY = surfY; m.physicalFeetY = surfY; } // Do not carry a high plateau's airborne datum into the new map.
    m.avatarRef.group.position.set(m.x / deps.TILE, surfY + (m.groundLift ?? m.halfHeight) * (m.scaleY ?? 1), m.y / deps.TILE);
    newScene.add(m.avatarRef.group);
    if (m.groundShadow) {
      m.groundShadow.position.set(m.x / deps.TILE, surfY + deps.characterGroundShadowSurfaceOffset(), m.y / deps.TILE);
      newScene.add(m.groundShadow);
    }
    window.ResourceRings?.disposeRingHud(m);
  }

  // Player mounts use the very same small-rock surface crossing as tribal
  // and barbarian travel. Only the ride owns input and rider presentation.
  function planMountHop(m, area) {
    if (m._cliffWall || !deps._isZoneArea?.(area)) return null; // No rock hop can start or resume from the wall.
    const reach = 4.65 * deps.TILE; // Bounded forward lookahead; the shared planner verifies every part.
    return window.CreatureCliffClimb?.planObstacleHop?.(m, m.x + Math.cos(mountAngle) * reach,
      m.y + Math.sin(mountAngle) * reach, mountCurrentSpeedPxS) || null;
  }
  function beginMountHop(m, plan) {
    if (m._mountHop || !plan?.obstacleHop) return false;
    m._mountHop = plan;
    plan.overRock = true; // Existing steering and movement gates retain exclusive flight ownership.
    m._mountVaultLandingY = null;
    m._mountVaultMotionFrame = true;
    mountBreathClockS = 0;
    ridingDebug.autoRockJumps++;
    window.GroundObstacleAvoidance?.reset('mounted');
    return true;
  }

  function vaultGroundAt(x, y, maxY = Infinity) {
    const support = window.PlayerJump?.groundSupportYAt; // Reuse the same continuous terrain and raised-deck floor sampler as on-foot jumps.
    if (support) {
      const ground = support(x / deps.TILE, y / deps.TILE, maxY);
      return Number.isFinite(ground) && ground <= maxY ? ground : null; // Base terrain itself may be higher than the query ceiling.
    }
    const tile = deps.getActiveGrid()?.[Math.floor(y / deps.TILE)]?.[Math.floor(x / deps.TILE)]; // Standalone mount/editor fixtures lack PlayerJump.
    if (!tile || tile.incline || tile.mapBoundary || !deps.canPlayerOccupy(x, y)) return null;
    const floor = deps.tileSurfaceYInArea?.(tile, deps.getCurrentArea());
    return Number.isFinite(floor) && floor <= maxY ? floor : null;
  }

  function vaultAirClear(x, y, feetY) {
    const air = window.PlayerJump?.canOccupyAir; // The existing physical plateau, tile-cover and volume collision authority.
    return air ? air(x / deps.TILE, y / deps.TILE, feetY) : deps.canPlayerOccupy(x, y);
  }

  function vaultAim() {
    const combat = window.Combat?.deps; // Native attack aim is camera-authored, not mount heading or rein direction.
    const direction = combat?.getPlayerMeleeAimDirection?.();
    const horizontal = Math.hypot(Number(direction?.x), Number(direction?.z));
    const yaw = horizontal > 1e-6 ? Math.atan2(direction.z, direction.x) : Number(deps.cameraFacingAngleRad?.());
    const pitch = Number.isFinite(horizontal) && Number.isFinite(direction?.y) && (horizontal > 1e-6 || Math.abs(direction.y) > 1e-6)
      ? Math.atan2(direction.y, horizontal) : Number(combat?.getPlayerMeleeAimPitch?.()) || 0;
    return { yaw: Number.isFinite(yaw) ? yaw : mountAngle, pitch: deps.clamp(pitch, -Math.PI / 2, Math.PI / 2) };
  }

  function vaultFeetY(plan, seconds) {
    return plan.startGroundY + plan.releaseVy * seconds - 0.5 * VAULT_GRAVITY * seconds * seconds;
  }

  // Preview the trained trajectory without changing the committed velocity or
  // moving the carrier. Actual contact/obstruction is still owned by updateManualVault.
  function previewTrainedVault(m, plan) {
    const flatSeconds = 2 * plan.releaseVy / VAULT_GRAVITY; // Same-floor flight; allow an extra second for a lower landing.
    const horizon = Math.max(flatSeconds, plan.duration) + 1;
    const maxSpeed = Math.max(plan.driftSpeedPxS / deps.TILE, plan.releaseVy, Math.abs(plan.releaseVy - VAULT_GRAVITY * horizon)); // Bound step spacing in all axes.
    const samples = Math.max(12, Math.ceil(horizon * maxSpeed / (VAULT_STEP_TILES * 0.5)));
    let previousY = plan.startGroundY, lastClearTime = 0, safeGroundY = plan.startGroundY, travelled = 0; // Distance stalls while rising against a face.
    for (let i = 1; i <= samples; i++) {
      const time = horizon * i / samples;
      const distance = travelled + plan.driftSpeedPxS * (time - lastClearTime);
      const x = m.x + plan.dirX * distance, y = m.y + plan.dirY * distance;
      const feetY = vaultFeetY(plan, time);
      const descending = VAULT_GRAVITY * time > plan.releaseVy;
      const ground = descending ? vaultGroundAt(x, y, Math.max(previousY, feetY) + VAULT_LAND_TOLERANCE) : null;
      if (descending && Number.isFinite(ground) && ground <= previousY + 1e-8 && feetY <= ground && vaultAirClear(x, y, ground)) {
        const contactTime = deps.clamp((plan.releaseVy + Math.sqrt(Math.max(0, plan.releaseVy ** 2 - 2 * VAULT_GRAVITY * (ground - plan.startGroundY)))) / VAULT_GRAVITY, lastClearTime, time);
        const contactDistance = travelled + plan.driftSpeedPxS * (contactTime - lastClearTime);
        const cx = m.x + plan.dirX * contactDistance, cy = m.y + plan.dirY * contactDistance;
        const contactGround = vaultGroundAt(cx, cy, ground + VAULT_LAND_TOLERANCE);
        const sameFloor = Number.isFinite(contactGround) && Math.abs(contactGround - ground) < 1e-6 && vaultAirClear(cx, cy, ground);
        return { distancePx: sameFloor ? contactDistance : distance, endGroundY: ground, duration: sameFloor ? contactTime : time, previewBlocked: false, previewComplete: true };
      }
      const traversableCover = descending && ground == null && window.PlayerJump?.canTraverseAirWithoutSupport?.(x / deps.TILE, y / deps.TILE);
      if (!vaultAirClear(x, y, feetY) || (descending && ((!Number.isFinite(ground) && !traversableCover) || ground > Math.max(previousY, feetY) + 1e-8))) {
        if (!descending && vaultAirClear(m.x + plan.dirX * travelled, m.y + plan.dirY * travelled, feetY)) {
          previousY = feetY; lastClearTime = time; continue; // Rise up the face, then carry on over the lip.
        }
        return { distancePx: travelled, endGroundY: safeGroundY, duration: flatSeconds, previewBlocked: true, previewComplete: true };
      }
      if (Number.isFinite(ground)) safeGroundY = ground;
      previousY = feetY;
      lastClearTime = time;
      travelled = distance;
    }
    // A particularly deep drop can outlast the diagnostic horizon; the live sweep continues until actual contact.
    return { distancePx: travelled, endGroundY: null, duration: horizon, previewBlocked: false, previewComplete: false };
  }

  // A vault never sheds momentum: the current speed is redirected along the
  // camera bearing and the wheat adds an impulse along the full 3D aim on top.
  // Terrain is resolved by the live sweep, so launch velocity is not fitted to a landing spot.
  function planManualVault(m) {
    const { yaw, pitch } = vaultAim();
    const startGroundY = vaultGroundAt(m.x, m.y, Number.isFinite(m._mountedTownSurfaceY) && m.areaId === 'town'
      ? m._mountedTownSurfaceY + VAULT_LAND_TOLERANCE : Infinity);
    if (!Number.isFinite(startGroundY)) return null;
    const untrained = mountedUntrainedRunningSpeedPxS(); // Live cap includes rider and carrier effects once.
    const topSpeed = mountedTopSpeedPxS(untrained), minimum = mountedMinimumSpeedPxS(untrained);
    const takeoffSpeed = mountCurrentSpeedPxS;
    const vaultForwardMultiplier = deps.clamp(Number(mountedTrainingModifiers().vaultForwardSpeed) || 1, 1, 1.5); // Read training once per manual launch, not per frame.
    const baseUp = Math.sqrt(2 * VAULT_GRAVITY * VAULT_BASE_ARC);
    const baseImpulse = topSpeed * VAULT_IMPULSE_RATIO / deps.TILE; // Tiles/s.
    const aimUp = Math.sin(pitch), aimForward = Math.max(0, Math.cos(pitch));
    const liftPerForward = aimUp > 0 ? VAULT_LIFT_RATIO / VAULT_IMPULSE_RATIO : 1; // Downward aim trims with the plain impulse.
    const liftLimit = aimUp < 0 ? (baseUp - Math.sqrt(2 * VAULT_GRAVITY * VAULT_MIN_ARC)) / -aimUp : Infinity; // Limit the entire vector, never one component separately.
    const launch = multiplier => {
      const magnitude = Math.min(baseImpulse * multiplier, liftLimit);
      const strength = wheatStrengthAfterGain(magnitude * aimForward * deps.TILE, topSpeed, minimum); // Preview the same increment used on commit.
      return { magnitude, strength, up: baseUp + magnitude * liftPerForward * aimUp,
        forwardPxS: Math.max(takeoffSpeed, mountedWheatTargetSpeedPxS(topSpeed, minimum, strength)) }; // Preserve existing combat momentum without banking it as wheat.
    };
    const base = launch(1), trained = launch(vaultForwardMultiplier);
    const releaseVy = trained.up;
    const plan = {
      manual: true, yaw, pitch, startGroundY, feetY: startGroundY,
      dirX: Math.cos(yaw), dirY: Math.sin(yaw), duration: 2 * releaseVy / VAULT_GRAVITY, arc: releaseVy * releaseVy / (2 * VAULT_GRAVITY),
      wheatStrength: trained.strength, // Only the shared wheat increment survives landing.
      driftSpeedPxS: trained.forwardPxS, releaseVy, fallSpeed: -releaseVy, fallElapsed: 0, // Frozen world-space launch velocity and elapsed air time.
      safeX: m.x, safeY: m.y, safeGroundY: startGroundY,
      takeoffSpeedPxS: takeoffSpeed, speedRatio: takeoffSpeed / Math.max(1, topSpeed), nominalCruisePxS: topSpeed,
      vaultForwardMultiplier, aimBonusForward: (trained.forwardPxS - base.forwardPxS) / deps.TILE, aimBonusUp: trained.up - base.up,
      baseReleaseForward: base.forwardPxS / deps.TILE, baseReleaseUp: base.up,
      aimBonusLimited: trained.magnitude < baseImpulse * vaultForwardMultiplier - 1e-8, blocked: false,
    };
    return { ...plan, ...previewTrainedVault(m, plan) };
  }

  function jumpMount() {
    const m = mountRideEntity;
    if (mountRideState !== 'mounted' || !m || m._mountHop || m._cliffWall || wheatRemaining <= 0) return false; // No vault hop can start (or resume stale) from the wall.
    syncGroundCargoLoad();
    const plan = planManualVault(m);
    if (!plan) return false;
    spendWheat();
    commitWheatBoost(plan.wheatStrength); // Vaults use the same speed pool and grace clock.
    mountCurrentSpeedPxS = plan.driftSpeedPxS; // Freeze actual flight speed independently of future ground decay.
    mountCruiseEnabled = true;
    whistleMount('sfx_whistle1.mp3');
    window.AnimalVocalizations?.mountExertion?.(m);
    refreshMountWheatHud();
    m._mountHop = plan;
    m._mountVaultLandingY = null;
    m._mountVaultHeading = plan.yaw; // Even a vertical vault starts with the committed forward bearing.
    mountCruiseHeading = mountAngle = m.facing = plan.yaw; // Turn the carrier forward into the committed camera bearing, never strafe along its old heading.
    mountHeadingRebased = true; // The camera already looks along plan.yaw; following this snap would swing the view by the free-look offset.
    mountBreathClockS = 0;
    ridingDebug.manualJumps++;
    ridingDebug.lastVault = { pitchDeg: plan.pitch * 180 / Math.PI, yawDeg: plan.yaw * 180 / Math.PI, distanceTiles: plan.distancePx / deps.TILE, takeoffSpeedPxS: plan.takeoffSpeedPxS, speedRatio: plan.speedRatio, nominalCruisePxS: plan.nominalCruisePxS, startY: plan.startGroundY, endY: plan.endGroundY, peakArc: plan.arc, duration: plan.duration, releaseForwardTilesS: plan.driftSpeedPxS / deps.TILE, releaseUpTilesS: plan.releaseVy, gravityTilesS2: VAULT_GRAVITY, speedMultiplier: 1, vaultForwardMultiplier: plan.vaultForwardMultiplier, aimBonusForwardTilesS: plan.aimBonusForward, aimBonusUpTilesS: plan.aimBonusUp, baseReleaseForwardTilesS: plan.baseReleaseForward, baseReleaseUpTilesS: plan.baseReleaseUp, aimBonusLimited: !!plan.aimBonusLimited, previewBlocked: !!plan.previewBlocked, previewComplete: plan.previewComplete !== false, phase: 'rise', flightSeconds: 0, descentSeconds: 0, blocked: false }; // Copyable mobile diagnostics.
    window.GroundObstacleAvoidance?.reset('mounted');
    return true;
  }

  function clearMountHop(m, settle) {
    const hop = m._mountHop; // Interrupted manual vaults must not strand the rider at an airborne height or inside a cliff.
    if (hop?.obstacleHop && settle && m.areaId === deps.getCurrentArea()) {
      window.CreatureCliffClimb?.settleObstacleRecord?.(m, hop);
      deps.player.x = m.x; deps.player.y = m.y;
      deps.player.physicalFeetY = hop.feetY;
    } else if (hop?.manual && settle) {
      let ground = vaultGroundAt(m.x, m.y, hop.feetY + VAULT_LAND_TOLERANCE);
      if (!Number.isFinite(ground) || !vaultAirClear(m.x, m.y, ground)) {
        m.x = hop.safeX; m.y = hop.safeY;
        ground = hop.safeGroundY;
      }
      deps.player.x = m.x; deps.player.y = m.y;
      if (Number.isFinite(ground)) deps.player.physicalFeetY = ground;
    }
    m._mountHop = null;
    m._banditLungeHopCurrent = 0;
    resetMountVaultPose(m); // Interrupted flights cannot leak tilt into dismount, death or another area.
  }

  function finishManualVault(m, hop, groundY) {
    deps.player.physicalFeetY = groundY; // A raised/lowered destination becomes the rider's real footing on landing.
    m._mountVaultLandingY = groundY; // Render the endpoint even if the hop begins and ends in one slow frame.
    if (m.areaId === 'town') {
      m._mountedTownSurfaceY = groundY;
      m._mountedTownSurfacePrevious = { x: m.x / deps.TILE, z: m.y / deps.TILE, y: groundY };
      m._mountedTownRenderPrevious = null;
    }
    m._banditLungeHopCurrent = 0;
    m._mountHop = null;
    if (ridingDebug.lastVault) {
      ridingDebug.lastVault.blocked = hop.blocked;
      ridingDebug.lastVault.landedY = groundY;
      ridingDebug.lastVault.phase = 'landed';
      ridingDebug.lastVault.flightSeconds = hop.fallElapsed;
      ridingDebug.lastVault.descentSeconds = hop.fallElapsed; // Legacy diagnostic alias for total air time.
    }
  }

  function updateManualVault(m, dt, rs, inputStrength) {
    const hop = m._mountHop;
    if (!(dt > 0)) return null;
    const speed = hop.blocked ? 0 : hop.driftSpeedPxS; // Never ease away the launch momentum.
    const dx = hop.dirX * speed * dt, dy = hop.dirY * speed * dt;
    const windy = !hop.blocked && (!!rs?.hasWindblown?.(deps.player) || !!rs?.hasWindblown?.(m));
    const motion = windy ? rs.composeMountedMovement?.(deps.player, m, dx, dy, {
      reference: Math.max(hop.takeoffSpeedPxS, speed) * dt, dt, airborne: true, voluntary: inputStrength > 0.01,
    }) : null;
    if (motion) motion.mountAcceptedFraction = 1;
    const moveX = motion?.x ?? dx, moveY = motion?.y ?? dy;
    const startX = m.x, startY = m.y, startFeetY = hop.feetY, startSpeed = hop.fallSpeed;
    const steps = Math.max(1, Math.ceil(Math.hypot(moveX, moveY) / (deps.TILE * VAULT_STEP_TILES)),
      Math.ceil((Math.abs(startSpeed) * dt + 0.5 * VAULT_GRAVITY * dt * dt) / VAULT_STEP_TILES));
    let acceptedTime = 0;
    let ceilingHit = false; // Cancels the upward component only when overhead geometry blocks the carrier itself.
    for (let i = 1; i <= steps; i++) {
      const fraction = i / steps, time = dt * fraction;
      const nextX = startX + moveX * fraction, nextY = startY + moveY * fraction;
      const feetY = startFeetY - startSpeed * time - 0.5 * VAULT_GRAVITY * time * time;
      const descending = startSpeed + VAULT_GRAVITY * time > 0;
      const ground = descending ? vaultGroundAt(nextX, nextY, Math.max(hop.feetY, feetY) + VAULT_LAND_TOLERANCE) : null; // No landing-floor query on purely rising samples.
      if (descending && Number.isFinite(ground) && ground <= hop.feetY + 1e-8 && feetY <= ground && vaultAirClear(nextX, nextY, ground)) {
        // Exact quadratic contact time, not a chord approximation that varies with frame rate.
        const hitTime = deps.clamp((-startSpeed + Math.sqrt(Math.max(0, startSpeed * startSpeed + 2 * VAULT_GRAVITY * (startFeetY - ground)))) / VAULT_GRAVITY, acceptedTime, time);
        const cx = startX + moveX * hitTime / dt, cy = startY + moveY * hitTime / dt;
        const contactGround = vaultGroundAt(cx, cy, ground + VAULT_LAND_TOLERANCE);
        const sameFloor = Number.isFinite(contactGround) && Math.abs(contactGround - ground) < 1e-6 && vaultAirClear(cx, cy, ground);
        m.x = sameFloor ? cx : nextX; m.y = sameFloor ? cy : nextY;
        const contactTime = sameFloor ? hitTime : time;
        hop.fallElapsed += contactTime;
        if (motion) motion.mountAcceptedFraction = contactTime / dt;
        finishManualVault(m, hop, ground);
        return motion;
      }
      const traversableCover = descending && ground == null && window.PlayerJump?.canTraverseAirWithoutSupport?.(nextX / deps.TILE, nextY / deps.TILE);
      if (!vaultAirClear(nextX, nextY, feetY) || (descending && ((!Number.isFinite(ground) && !traversableCover) || ground > Math.max(hop.feetY, feetY) + 1e-8))) {
        if (motion) motion.mountAcceptedFraction = acceptedTime / dt;
        ceilingHit = feetY > hop.feetY && !vaultAirClear(m.x, m.y, feetY); // A vertical probe distinguishes a ceiling from a wall ahead.
        if (!descending && !ceilingHit && !hop.blocked) { // Still rising: climb the face with the momentum intact and carry over the lip.
          hop.feetY = feetY; acceptedTime = time;
          continue;
        }
        if (hop.blocked && !ceilingHit) {
          m.x = hop.safeX; m.y = hop.safeY;
          finishManualVault(m, hop, hop.safeGroundY);
          return motion;
        }
        hop.blocked = true; mountCurrentSpeedPxS = 0; clearWheatBoosts(); // A real obstruction, not a scripted endpoint, removes horizontal velocity.
        break;
      }
      m.x = nextX; m.y = nextY; hop.feetY = feetY;
      acceptedTime = time;
    }
    hop.fallSpeed = ceilingHit ? 0 : startSpeed + VAULT_GRAVITY * acceptedTime; // Release naturally downward after striking a ceiling.
    hop.fallElapsed += acceptedTime;
    const safeGround = vaultGroundAt(m.x, m.y, hop.feetY);
    if (Number.isFinite(safeGround) && vaultAirClear(m.x, m.y, safeGround)) {
      hop.safeX = m.x; hop.safeY = m.y; hop.safeGroundY = safeGround;
    } else if (hop.blocked) {
      m.x = hop.safeX; m.y = hop.safeY;
      if (hop.feetY <= hop.safeGroundY || !vaultAirClear(m.x, m.y, hop.feetY)) {
        finishManualVault(m, hop, hop.safeGroundY);
        return motion;
      }
    }
    if (ridingDebug.lastVault) {
      ridingDebug.lastVault.phase = hop.fallSpeed < 0 ? 'rise' : 'fall';
      ridingDebug.lastVault.flightSeconds = hop.fallElapsed;
      ridingDebug.lastVault.descentSeconds = hop.fallElapsed;
      ridingDebug.lastVault.verticalSpeedTilesS = -hop.fallSpeed;
      ridingDebug.lastVault.forwardSpeedTilesS = (hop.blocked ? 0 : hop.driftSpeedPxS) / deps.TILE;
      ridingDebug.lastVault.blocked = hop.blocked;
    }
    m._banditLungeHopCurrent = Math.max(0, hop.feetY - hop.startGroundY);
    deps.player.physicalFeetY = hop.feetY;
    return motion;
  }

  function updateMountHop(m, dt) {
    const hop = m._mountHop;
    if (!hop?.obstacleHop) return false;
    const result = window.CreatureCliffClimb?.advanceObstacleRecord?.(m, hop, dt);
    deps.player.physicalFeetY = hop.feetY;
    if (result === 'moving') {
      m._banditLungeHopCurrent = hop.legs[hop.legIndex]?.surface ? 0 : Math.max(0, hop.feetY - hop.originSurfaceY); // Supported top is ground, not an airborne attack pose.
    } else {
      m._mountVaultLandingY = hop.feetY;
      m._banditLungeHopCurrent = 0; m._mountHop = null;
      if (result !== 'landed') mountCurrentSpeedPxS = 0; // A changed collider stops cruise momentum, not steering intent.
      ridingDebug.lastAutoRockResult = result || 'unavailable';
    }
    return true;
  }

  // Ranged auto-aim steers the mount around the currently aimed enemy, retaining the
  // acquired distance or closing just enough to get within projectile range.
  // No steering input is stolen when the rider is actively using reins.
  function mountedRangedOrbit(m, dt) {
    const key = window.RangedWeapons?.equippedRangedKey?.();
    const activeTool = window.Combat?.deps?.getActiveTool?.(); // A slotted bow does not count as drawn when melee, tools, or an item is held.
    const heldMode = window.Combat?.deps?.getHeldMode?.(); // Ranged encircling is a fired-weapon stance, not a passive mount autopilot.
    if (!key || activeTool !== 'ranged' || heldMode !== 'tool' || !window.Combat?.input?.isAutoTargetEnabled?.()) {
      mountedOrbitTarget = null;
      mountedOrbitScanS = 0;
      return null;
    }
    mountedOrbitScanS -= dt;
    if (mountedOrbitScanS <= 0 || !mountedOrbitTarget || mountedOrbitTarget.health <= 0) {
      mountedOrbitScanS = 0.2;
      let target = null; // A failed target query must never interrupt mounted movement or make a cached target a teleport beacon.
      try {
        target = window.RangedWeapons?.playerAimSolution?.(key)?.reticleTarget
          || window.RangedWeapons?.focusedHostile?.()?.candidate?.data
          || null; // Camera-reticle target has priority; fallback stays inside ranged's existing focus selector.
        ridingDebug.lastOrbitError = null;
      } catch (error) {
        ridingDebug.lastOrbitError = String(error?.message || error); // Copyable mobile diagnostic instead of an unhandled game-loop exception.
      }
      if (target !== mountedOrbitTarget) {
        mountedOrbitTarget = target;
        const distance = target ? Math.hypot(target.x - m.x, target.y - m.y) : 0;
        const range = window.RangedWeapons?.playerLockRangePx?.(key) || deps.TILE * 7;
        mountedOrbitRadiusPx = Math.max(0, Math.min(distance, range * 0.85)); // Do not enlarge close-range orbit beyond the distance at lock-on.
        const toTarget = Math.atan2((target?.y || 0) - m.y, (target?.x || 0) - m.x);
        mountedOrbitClockwise = Math.sin(mountAngle - toTarget) <= 0; // Follow whichever tangent requires the smaller heading change.
      }
    }
    const target = mountedOrbitTarget;
    if (!target || target.health <= 0 || target.areaId !== deps.getCurrentArea() || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return null;
    const dx = m.x - target.x, dy = m.y - target.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 0.001) return null;
    const outwardX = dx / distance, outwardY = dy / distance;
    const sign = mountedOrbitClockwise ? 1 : -1;
    const tangentX = -outwardY * sign, tangentY = outwardX * sign;
    const excess = Math.max(0, distance - mountedOrbitRadiusPx); // Never intentionally increase the original orbit radius.
    const inward = Math.min(1.25, excess / Math.max(deps.TILE, mountedOrbitRadiusPx * 0.3));
    const length = Math.hypot(tangentX - outwardX * inward, tangentY - outwardY * inward) || 1;
    ridingDebug.orbitTarget = target.id || target.name || target.def?.label || 'hostile';
    ridingDebug.orbitDistancePx = distance;
    ridingDebug.orbitRadiusPx = mountedOrbitRadiusPx;
    return { x: (tangentX - outwardX * inward) / length, y: (tangentY - outwardY * inward) / length };
  }

  // Speed above cruise is what reads as a surge: wider view and quicker legs.
  function updateMountRush(dt, topSpeed, wallTravel = false) {
    const ratio = topSpeed > 0 ? mountCurrentSpeedPxS / topSpeed : 0;
    const target = MOUNT_RUSH_FOV_DEG * deps.clamp((ratio - 1) / (MOUNT_RUSH_FULL_RATIO - 1), 0, 1);
    mountRushFovDeg += (target - mountRushFovDeg) * (1 - Math.exp(-(target > mountRushFovDeg ? 14 : 3.5) * dt));
    if (mountRushFovDeg < 0.01) mountRushFovDeg = 0;
    mountGaitRateMul = wallTravel ? 1 : deps.clamp(ratio, MOUNT_CRAWL_GAIT_MIN, MOUNT_RUSH_GAIT_MAX); // Wall traversal retains its separately authored cadence.
  }


  // Cliff wall travel: drive into an exterior handhold route face with
  // forward intent; continuous movement bounded by budget above the last
  // handhold, sliding back and catching holds on the way down. The session
  // surface is the single height authority: _cliffClimb.surfaceY (read first
  // by game.js's updateCreatureMesh), surfaceYOverride, both physicalFeetY
  // fields, the exact carrier mesh pin and the rider pin all read it, so
  // body, rider and shoulder-camera focus rise flush together.
  const WALL_BUDGET = 1.1;
  const WALL_ENTRY_RADIUS = 0.85; // Tiles from an entry node; proximity alone never captures.
  const WALL_FACE_OFFSET = 0.24; // Settled distance from the face plane along its normal.
  const WALL_PROBE_CELL = 2; // Coarse spatial grid cell, tiles.
  const WALL_PROBE_COOLDOWN_S = 0.15; // Re-probe at most this often while barely moving.
  const wallProbe = { net: null, index: null, cooldownS: 0, lastX: NaN, lastZ: NaN, lastHeading: NaN, lastIntent: NaN };
  const wallIntentScratch = { x: 0, y: 0, strength: 0 }; // Reused every frame; no per-frame allocation.

  // End a wall session (and its _cliffClimb height record) exactly once.
  // opts.feetY: settle height for carrier+rider; null clears stale feet Y
  // (grab/despawn/area change, where another owner recomputes ground);
  // omitted settles at the wall base. opts.keepPitch lets a natural exit
  // ease the flush pitch out through updateMountVaultPose instead of snapping.
  function clearCliffWall(m, opts = {}) {
    if (!m) return false;
    const wall = m._cliffWall;
    const had = !!wall || !!m._cliffClimb?.mountWall;
    if (!had) return false;
    m._cliffWall = null;
    if (m._cliffClimb?.mountWall) m._cliffClimb = null;
    m._cliffWallSurfaceY = null;
    if (!opts.keepPitch) { removeMountVaultTilt(m); m._mountVaultPitch = 0; }
    const feetY = 'feetY' in opts ? opts.feetY : (wall?.session?.baseY ?? null);
    m.physicalFeetY = feetY;
    if (m === mountRideEntity && deps?.player) deps.player.physicalFeetY = feetY;
    return true;
  }

  // Camera-relative reins transform for wall input, mirroring ground riding:
  // shoulder mode stick space (W = camera forward, A/D = camera right/left)
  // rotates into world space by the camera bearing; other modes already use
  // world-axis reins. Affliction intent transforms run first, as on ground.
  function wallWorldIntent(m, ix, iy, inputStrength, relativeReins, rs, readCamera = true, alreadyTransformed = false) {
    wallIntentScratch.x = 0; wallIntentScratch.y = 0; wallIntentScratch.strength = inputStrength;
    if (inputStrength <= 0.001) return wallIntentScratch;
    // Ground reins already ran the affliction transforms on this vector;
    // only the ground-ignored diagonal needs its own pass.
    const riderIntent = alreadyTransformed ? { x: ix, y: iy } : rs?.movementIntent?.(deps.player, ix, iy) || { x: ix, y: iy };
    const carrierIntent = alreadyTransformed ? riderIntent : rs?.movementIntent?.(m, riderIntent.x, riderIntent.y) || riderIntent;
    if (!relativeReins) {
      wallIntentScratch.x = carrierIntent.x; wallIntentScratch.y = carrierIntent.y;
      return wallIntentScratch;
    }
    // Ground-ignored diagonals must not read the camera before capture;
    // heading is the entry proxy there, the real bearing takes over on-wall.
    const bearing = readCamera ? Number(deps.cameraFacingAngleRad?.()) : NaN;
    const a = Number.isFinite(bearing) ? bearing : mountAngle;
    const fwdX = Math.cos(a), fwdY = Math.sin(a); // Camera forward on the ground plane.
    const rightX = -fwdY, rightY = fwdX; // Camera right in logical (x east, y south) space.
    wallIntentScratch.x = fwdX * -carrierIntent.y + rightX * carrierIntent.x;
    wallIntentScratch.y = fwdY * -carrierIntent.y + rightY * carrierIntent.x;
    return wallIntentScratch;
  }

  // Entry candidates indexed once per route network into a coarse grid, so
  // the per-frame probe only inspects entries near the mount instead of
  // scanning every route. Rebuilt only when the network object changes.
  function wallEntryIndex(net) {
    if (wallProbe.net === net && wallProbe.index) return wallProbe.index;
    const index = new Map();
    for (const route of net.routes) {
      if (!route?.nodes) continue;
      for (const entry of [0, route.upperNode]) {
        const node = route.nodes[entry];
        if (!node || !Number.isFinite(node.x) || !Number.isFinite(node.z)) continue;
        const key = Math.floor(node.x / WALL_PROBE_CELL) + ',' + Math.floor(node.z / WALL_PROBE_CELL);
        let bucket = index.get(key);
        if (!bucket) index.set(key, bucket = []);
        bucket.push({ route, entry, node });
      }
    }
    wallProbe.net = net; wallProbe.index = index;
    wallProbe.cooldownS = 0; wallProbe.lastX = NaN; wallProbe.lastZ = NaN;
    return index;
  }

  function mountGroundYAt(m) {
    const tile = (m.areaGrid || deps.getActiveGrid?.())?.[Math.floor(m.y / deps.TILE)]?.[Math.floor(m.x / deps.TILE)];
    const tileY = tile ? Number(deps.tileSurfaceYInArea?.(tile, deps.getCurrentArea())) : NaN;
    if (Number.isFinite(tileY)) return tileY;
    if (Number.isFinite(m.physicalFeetY)) return m.physicalFeetY;
    return Number.isFinite(deps.player.physicalFeetY) ? deps.player.physicalFeetY : NaN;
  }

  // Drive-into-face entry: correct side of the plane, entry elevation,
  // heading toward the face and forward intent (held input toward the face,
  // or latched cruise carrying the mount into it). Returns a session-ready
  // candidate or null. The session starts at the mount's current lateral and
  // normal distance, so entry never snaps XZ.
  function probeWallEntry(m, dt, wx, wy, inputStrength, braking) {
    if (m._mountHop) return null; // A hop in flight cannot be captured by the face.
    const cruiseIntent = !braking && mountCruiseEnabled && mountCurrentSpeedPxS > 20;
    if (inputStrength < 0.3 && !cruiseIntent) return null;
    const net = window.CliffRouteNetwork?.forArea?.(deps.getCurrentArea());
    if (!net?.routes) return null;
    if (wallProbe.net !== net) wallProbe.cooldownS = 0; // New area network: probe immediately.
    const mx = m.x / deps.TILE, mz = m.y / deps.TILE;
    const intentAngle = inputStrength >= 0.3 ? Math.atan2(wy, wx) : mountAngle;
    // Throttle: a failed probe repeats only after real movement, a heading
    // or intent change, or the cooldown — never a full scan every frame.
    wallProbe.cooldownS -= dt;
    const moved = Math.hypot(mx - wallProbe.lastX, mz - wallProbe.lastZ);
    const turned = Math.abs(deps.angleDiff(mountAngle, wallProbe.lastHeading)) > 0.35
      || Math.abs(deps.angleDiff(intentAngle, wallProbe.lastIntent)) > 0.35;
    if (wallProbe.cooldownS > 0 && !(moved > 0.4) && !turned) return null;
    wallProbe.cooldownS = WALL_PROBE_COOLDOWN_S;
    wallProbe.lastX = mx; wallProbe.lastZ = mz;
    wallProbe.lastHeading = mountAngle; wallProbe.lastIntent = intentAngle;
    const index = wallEntryIndex(net);
    const cellX = Math.floor(mx / WALL_PROBE_CELL), cellZ = Math.floor(mz / WALL_PROBE_CELL);
    const headingX = Math.cos(mountAngle), headingY = Math.sin(mountAngle);
    const groundY = mountGroundYAt(m);
    let best = null, bestD = WALL_ENTRY_RADIUS;
    for (let cx = cellX - 1; cx <= cellX + 1; cx++) for (let cz = cellZ - 1; cz <= cellZ + 1; cz++) {
      const bucket = index.get(cx + ',' + cz);
      if (!bucket) continue;
      for (const cand of bucket) {
        const { route, entry, node } = cand;
        const d = Math.hypot(node.x - mx, node.z - mz);
        if (d >= bestD) continue;
        const normal = route.normal, tangent = route.tangent;
        if (!normal || !tangent) continue;
        const fromTop = entry !== 0;
        // Into the face from the base is -normal; over the lip from the top
        // is +normal (outward, toward the drop).
        const intoX = fromTop ? normal.x : -normal.x, intoY = fromTop ? normal.z : -normal.z;
        if (headingX * intoX + headingY * intoY < 0.5) continue; // Heading must drive into the face.
        const intentDot = inputStrength >= 0.3 ? (wx * intoX + wy * intoY) * inputStrength : 0;
        if (intentDot < 0.3 && !cruiseIntent) continue; // Forward intent, not proximity or a sideways brush.
        if (Number.isFinite(groundY) && Math.abs(groundY - node.y) > 0.75) continue; // Entry elevation.
        const base = route.nodes[0];
        const relX = mx - base.x, relZ = mz - base.z;
        const sideDist = relX * normal.x + relZ * normal.z; // Signed distance from the face plane.
        const entrySide = (node.x - base.x) * normal.x + (node.z - base.z) * normal.z; // Top node sits inward of the base plane.
        if (Math.abs(sideDist - entrySide) > 0.95
            || (fromTop ? sideDist > entrySide + 0.45 : sideDist < -0.25)) continue; // Correct side: not behind the face / beyond the lip.
        const lateral = relX * tangent.x + relZ * tangent.z;
        if (window.CliffRouteNetwork.feasibleForBudget &&
            !window.CliffRouteNetwork.feasibleForBudget(route, WALL_BUDGET)) continue;
        bestD = d;
        best = { route, entry, fromTop, lateral, sideDist, cruise: intentDot < 0.3 };
      }
    }
    return best;
  }

  function beginWallSession(m, cand) {
    const session = window.CliffWallTravel.createSession(cand.route, {
      budget: WALL_BUDGET, lateralPad: 0.6, fromTop: cand.fromTop,
      lateral: cand.lateral, // Start where the mount actually is along the face.
      entryX: m.x / deps.TILE, entryZ: m.y / deps.TILE, // Core blends from the exact entry point: no XZ snap.
      wallOffset: WALL_FACE_OFFSET,
    });
    if (!session) return false;
    if (cand.lateral < session.lateralMin - 0.05 || cand.lateral > session.lateralMax + 0.05) return false; // Would snap sideways.
    m._cliffWall = { session, route: cand.route, entry: cand.entry, cruiseEntry: cand.cruise };
    m._cliffClimb = { phase: 'climb', wall: true, mountWall: true,
      surfaceY: session.baseY + session.s, originX: m.x, originY: m.y,
      originSurfaceY: cand.fromTop ? session.topY : session.baseY, descending: cand.fromTop };
    m._cliffWallSurfaceY = m._cliffClimb.surfaceY;
    m.physicalFeetY = m._cliffWallSurfaceY;
    deps.player.physicalFeetY = m._cliffWallSurfaceY;
    mountCruiseEnabled = false; mountCurrentSpeedPxS = 0;
    window.GroundObstacleAvoidance?.reset('mounted');
    return true;
  }

  // wx/wy: world-space intent (camera-relative already applied), unit-ish.
  function mountWallStep(m, dt, wx, wy, inputStrength, braking = false) {
    const api = window.CliffWallTravel;
    if (!api?.createSession) return false;
    if (m.health <= 0 || m.prone || m.tzatzulCapturedBy || deps.player.prone
        || deps.player.tzatzulCapturedBy || deps.player.health <= 0
        || m.areaId !== deps.getCurrentArea()) {
      clearCliffWall(m, { feetY: null });
      return false;
    }
    if (!m._cliffWall) {
      // A knocked-off wall fall (CreatureCliffClimb.knockOff cleared the
      // session) still owns the pair until it lands; never re-enter mid-fall.
      if (m._cliffClimb?.mountWall) {
        const climb = m._cliffClimb;
        const endY = climb.surfaceEndY;
        window.CreatureCliffClimb?.update?.(m, dt, null);
        if (m._cliffClimb?.mountWall) {
          m._cliffWallSurfaceY = climb.surfaceY;
          m.physicalFeetY = climb.surfaceY;
          deps.player.x = m.x; deps.player.y = m.y;
          deps.player.physicalFeetY = climb.surfaceY;
          m._mountVaultPitch = Math.max(0, (m._mountVaultPitch || 0) - dt * 3);
        } else {
          m._cliffWallSurfaceY = null;
          m.physicalFeetY = Number.isFinite(endY) ? endY : null;
          deps.player.x = m.x; deps.player.y = m.y;
          deps.player.physicalFeetY = m.physicalFeetY;
          m._mountVaultPitch = 0;
        }
        updateWheatAndBreathing(m, dt, 0); // Falling off a wall must not pause the boost or recharge clocks.
        ridingDebug.steeringOwner = 'cliff-wall';
        return true;
      }
      const cand = probeWallEntry(m, dt, wx, wy, inputStrength, braking);
      if (!cand || !beginWallSession(m, cand)) return false;
    }
    const wall = m._cliffWall, session = wall.session;
    // Companion recovery / external relocation clears _cliffClimb and moves
    // the body; a session that no longer matches the body is discarded
    // instead of snapping the mount back onto the face.
    const before = api.position(session, wall._pos ||= {});
    if (!m._cliffClimb?.mountWall
        || Math.hypot(m.x / deps.TILE - before.x, m.y / deps.TILE - before.z) > 1.25) {
      clearCliffWall(m, { feetY: null });
      return false;
    }
    const n = session.plane.normal, t = session.plane.tangent;
    // Input in wall-local terms: pushing into the face climbs, pulling away
    // descends, sideways traverses. Cruise momentum carries the entry frame.
    let forward = -(wx * n.x + wy * n.z) * inputStrength;
    const lateral = (wx * t.x + wy * t.z) * inputStrength;
    if (wall.cruiseEntry) { if (inputStrength < 0.3) forward = wall.entry !== 0 ? -1 : 1; wall.cruiseEntry = false; }
    const startX = m.x, startY = m.y, startSurfaceY = m._cliffWallSurfaceY;
    const cargoMul = cargoSpeedMultiplier(); // Scale voluntary wall travel, not gravity, grace or recharge clocks.
    const events = api.step(session, { forward: forward * cargoMul, lateral: lateral * cargoMul }, dt);
    const pos = api.position(session, wall._pos); // Profile + entry blend keep XZ continuous.
    m.x = pos.x * deps.TILE; m.y = pos.z * deps.TILE;
    m.vx = 0; m.vy = 0;
    mountAngle = Math.atan2(-n.z, -n.x); m.facing = mountAngle;
    mountCruiseHeading = mountAngle;
    m._mountVaultHeading = mountAngle;
    m._mountVaultPitch = session.pitchBlend * 1.35; // Flush with the cliffside.
    m._cliffWallSurfaceY = pos.y;
    m._cliffClimb.surfaceY = pos.y;
    m.physicalFeetY = pos.y;
    deps.player.x = m.x; deps.player.y = m.y; deps.player.vx = 0; deps.player.vy = 0;
    deps.player.physicalFeetY = pos.y;
    deps.player.dodging = false; deps.player.dodgeT = 0; // No roll can start or resume on the face.
    deps.player.inputX = wx; deps.player.inputY = wy; deps.player.inputStrength = inputStrength;
    if (deps.getFacingAngle && deps.setFacingAngle) {
      const diff = deps.angleDiff(mountAngle, deps.getFacingAngle());
      const facing = deps.getFacingAngle() + diff * Math.min(1, (deps.FACING_LERP || 8) * dt);
      deps.setFacingAngle(facing); deps.player.angle = facing;
    }
    const movedPx = Math.hypot(m.x - startX, m.y - startY,
      (pos.y - (Number.isFinite(startSurfaceY) ? startSurfaceY : pos.y)) * deps.TILE);
    updateMountRush(dt, mountedTopSpeedPxS(), true); // Return to neutral FOV and preserve wall gait before advancing contacts.
    updateMountLocomotion(m, dt, movedPx > 0.01, movedPx);
    updateWheatAndBreathing(m, dt, movedPx);
    ridingDebug.steeringOwner = 'cliff-wall';
    for (const e of events) {
      if (e.type === 'exitTop' || e.type === 'exitBase') {
        const top = e.type === 'exitTop';
        const node = wall.route.nodes[top ? wall.route.upperNode : 0];
        // Keep the exit-line XZ (current lateral); snapping to the node
        // would teleport sideways along the lip/foot.
        clearCliffWall(m, { feetY: node ? node.y : pos.y, keepPitch: true });
        deps.player.x = m.x; deps.player.y = m.y;
        mountCruiseEnabled = top; // Cresting continues onto the plateau; backing out at the base must not re-capture.
        mountCurrentSpeedPxS = 0;
        return true;
      }
    }
    return true;
  }

  // Replaces game.js's normal on-foot updateMovement while mounted.
  function updateMountedMovement(dt) {
    const m = mountRideEntity;
    if (!m) { mountRideState = 'none'; return; }
    const currentArea = deps.getCurrentArea();
    if (!mountAllowedInArea(currentArea)) {
      clearCliffWall(m, { feetY: null });
      resetMountVaultPose(m);
      m._mountHop = null; m._banditLungeHopCurrent = 0; // Match updateMountRide's indoor-dismissal cleanup.
      deps.despawnCreature(m);
      deps.companionObjects.delete(m);
      mountRideState = 'none'; mountRideEntity = null;
      return;
    }
    if (m.areaId !== currentArea) relocateMountForAreaChange(m);
    if (releaseProneMountedPair(m)) return;
    syncGroundCargoLoad();

    const rs = window.ResourceSystem; // The carrier collision owner consumes a single composed rider+mount vector.
    let steeringTravelLimit = Infinity; // Only active, aligned ground detours cap the step at a waypoint.
    let assistedGroundTravel = false; // Sweep long detour steps even while still turning.
    let reinNudgeRad = 0; // Travel-only deflection with the reins held; never rotates the mount.
    const keyboardVector = deps.getKeyboardVector();
    const usingKeyboard = keyboardVector.active;
    let ix = usingKeyboard ? keyboardVector.x : deps.input.x;
    let iy = usingKeyboard ? keyboardVector.y : deps.input.y;
    const backReins = iy > 0.2 && iy >= Math.abs(ix); // Raw S/downward stick, before camera or affliction transforms.
    const forwardReins = iy < 0 && Math.abs(ix) <= -iy * MOUNT_FORWARD_SECTOR_SLOPE; // W or the north octant only; the existing input-strength threshold gates actual steering.
    const reverse = window.RangedWeapons?.movementDirectionMultiplier?.(deps.player) ?? 1;
    ix *= reverse; iy *= reverse;
    const inputLen = Math.hypot(ix, iy);
    let inputStrength = 0;
    if (inputLen > 0.001) {
      inputStrength = usingKeyboard ? 1 : deps.clamp(inputLen, 0, 1);
      ix /= inputLen; iy /= inputLen;
    }

    // Straight forward deliberately aligns the intended heading to the camera; free-look alone never steers.
    // Shoulder-camera left/right still rotate the intended heading; the body turns to it directly.
    // Letting go keeps the intent; back brakes. Other camera modes keep their world-axis lateral reins.
    const relativeReins = deps.isShoulderSurfMode();
    let reinTurn = 0; // Signed sideways rein, -1 (full left) .. +1 (full right), after the deadzone.
    if (inputStrength > .001) {
      const riderIntent = rs?.movementIntent?.(deps.player, ix, iy) || { x: ix, y: iy }; // Afflictions act before any camera alignment.
      const carrierIntent = rs?.movementIntent?.(m, riderIntent.x, riderIntent.y) || riderIntent;
      ix = carrierIntent.x; iy = carrierIntent.y;
      if (relativeReins) {
        const lateral = ix * inputStrength; // Right of the stick is the rider's right, in the rider's own frame.
        reinTurn = Math.abs(lateral) < MOUNT_REIN_DEADZONE ? 0 : Math.sign(lateral) * (Math.abs(lateral) - MOUNT_REIN_DEADZONE) / (1 - MOUNT_REIN_DEADZONE);
      }
    }
    // Cliff wall owns the pair while attached (and captures a drive into the
    // face, including latched cruise with released reins). Back reins here
    // descend instead of braking, so this precedes the ground brake logic.
    const wallIntent = wallWorldIntent(m, ix, iy, inputStrength, relativeReins, rs, true, true); // Full stick: a diagonal climbs and traverses at once.
    if (mountWallStep(m, dt, wallIntent.x, wallIntent.y, wallIntent.strength, backReins)) return;
    const alignForward = forwardReins && inputStrength > 0.01 && iy < 0 && Math.abs(ix) <= -iy * MOUNT_FORWARD_SECTOR_SLOPE; // Respect movement-direction afflictions rather than overriding their transformed input.
    let cameraAligned = false; // True only when a valid camera bearing is actually committed this tick.
    if (!relativeReins && !alignForward) { deps.player.inputX = ix; deps.player.inputY = iy; } // Camera-aligned reins publish world-space intent below.
    deps.player.inputStrength = inputStrength;

    const untrainedSpeed = mountedUntrainedRunningSpeedPxS(); // One live resource/buff sample for both endpoints.
    const topSpeed = mountedTopSpeedPxS(untrainedSpeed); // Retained trained reference for peak speed, combat, and vaults.
    const minimumSpeed = mountedMinimumSpeedPxS(untrainedSpeed); // Precision crawl ignores stable speed perks.
    const stepStartX = m.x, stepStartY = m.y;
    ridingDebug.orbitActive = false; // Reset the frame's steering diagnostic even when manual braking bypasses target pursuit.
    ridingDebug.steeringOwner = 'neutral'; // Mobile diagnostic: stopped, reins, autonomous navigation, ranged orbit, or vault.
    const braking = backReins || (!relativeReins && !alignForward && inputStrength > 0.01 && Math.cos(mountAngle) * ix + Math.sin(mountAngle) * iy < -0.72);
    if (braking) mountCruiseEnabled = false; // A brake command remains effective after the input is released.
    else if (alignForward || (inputStrength > 0.01 && (!relativeReins || iy < -MOUNT_REIN_DEADZONE))) mountCruiseEnabled = true; // Forward-diagonal reins also start travel; pure sideways shoulder reins do not.
    if (braking) {
      if (ridingDebug.hadSteeringIntent) window.GroundObstacleAvoidance?.reset('mounted'); // Clear once on disengagement, not every held brake frame.
      ridingDebug.hadSteeringIntent = false;
      mountCruiseHeading = mountAngle; // A new ride begins from the stopped animal's actual bearing.
      clearWheatBoosts(); // Cancel all wheat thrust; releasing the brake cannot restart it.
    }
    const boosting = wheatBoostStrength > 0;
    const throttle = !braking && mountCruiseEnabled; // Released reins maintain ordinary cruise; no constant stick input required.
    // A brake tap stays latched through both ground movement and committed flights.
    // Drain stored ground momentum exactly once per tick, even after release.
    if (!throttle) mountCurrentSpeedPxS = Math.max(0, mountCurrentSpeedPxS - deps.DECEL * dt * 1.3);
    const combatTarget = Math.max(topSpeed * (mountedCombatBoostS > 0 ? mountedCombatBoostMultiplier : 0),
      topSpeed * mountedWindupMultiplier); // Existing combat grants stay independent from ground wheat.
    const desiredSpeed = throttle ? Math.max(mountedWheatTargetSpeedPxS(topSpeed, minimumSpeed),
      combatTarget) : 0; // Wheat/combat bonuses decay gently to cruise, never to an unwanted stop.
    const flight = m._mountHop; // Capture the height datum before the hop advances or clears.
    m._mountVaultMotionFrame = !!(flight?.manual || flight?.obstacleHop); // Include touchdown until the next ordinary movement sample.
    if (!flight?.manual && !flight?.obstacleHop) m._mountVaultLandingY = null; // A later ground movement tick must not reuse an older landing height.
    let fromY = (flight?.manual || flight?.obstacleHop) ? flight.feetY : (m._banditLungeHopCurrent || 0); // New auto flight replaces this with its actual takeoff height.
    const manualHop = flight?.manual;
    if (manualHop) {
      ridingDebug.steeringOwner = 'vault';
      ridingDebug.hadSteeringIntent = false; // jumpMount already cleared avoidance.
      mountAngle = flight.yaw;
    } else if (!throttle) {
      ridingDebug.steeringOwner = braking || mountCurrentSpeedPxS > 0 ? 'brake' : 'neutral';
      if (braking && !flight?.overRock && !backReins && mountCurrentSpeedPxS < 1) {
        const desiredAngle = Math.atan2(iy, ix); // Opposing non-back steering can still turn a stopped mount.
        const diff = deps.angleDiff(desiredAngle, mountAngle);
        mountAngle += deps.clamp(diff, -MOUNT_TURN_RATE_MAX * dt, MOUNT_TURN_RATE_MAX * dt);
        mountCruiseHeading = mountAngle;
      }
    } else {
      if (mountCurrentSpeedPxS < desiredSpeed) {
        const fastTarget = Math.min(desiredSpeed, Math.max(minimumSpeed, combatTarget)); // Only ground wheat surplus uses the wheat ramp.
        const fastGain = Math.min(Math.max(0, fastTarget - mountCurrentSpeedPxS), deps.ACCEL * dt);
        mountCurrentSpeedPxS += fastGain;
        const remainingDt = Math.max(0, dt - fastGain / Math.max(1e-6, deps.ACCEL));
        if (boosting && mountCurrentSpeedPxS < desiredSpeed && remainingDt > 0) {
          const wheatAccel = Math.min(deps.ACCEL, topSpeed * (BOOST_SPEED_RATIO - 1) / WHEAT_RAMP_S * (Number(mountedTrainingModifiers().acceleration) || 1));
          mountCurrentSpeedPxS = Math.min(desiredSpeed, mountCurrentSpeedPxS + wheatAccel * remainingDt);
        }
      }
      else if (mountCurrentSpeedPxS > desiredSpeed) {
        const excessSpeed = mountCurrentSpeedPxS - desiredSpeed; // Existing momentum above the powered speed target.
        const softBandPxS = Math.max(1, topSpeed * MOUNT_COAST_SOFT_BAND_RATIO);
        const coastEase = 0.3 + 0.7 * deps.clamp(excessSpeed / softBandPxS, 0, 1);
        mountCurrentSpeedPxS = Math.max(desiredSpeed, mountCurrentSpeedPxS - deps.DECEL * dt * MOUNT_COAST_DECEL_RATIO * coastEase);
      }
      mountRockScanS -= dt;
      const scanRocks = !m._mountHop && mountRockScanS <= 0 && mountCurrentSpeedPxS > 5; // No idle scans or unsolicited hops from rest.
      if (scanRocks) mountRockScanS = MOUNT_ROCK_SCAN_INTERVAL_S;
      const rockPlan = scanRocks ? planMountHop(m, currentArea) : null;
      const autoHopped = !!rockPlan && beginMountHop(m, rockPlan);
      if (autoHopped) fromY = rockPlan.feetY;
      const orbit = !m._mountHop?.overRock && inputStrength <= 0.01 && mountCurrentSpeedPxS > 5 ? mountedRangedOrbit(m, dt) : null; // Optional ranged auto-target steers existing motion only.
      ridingDebug.orbitActive = !!orbit; // Cached target existence alone does not mean the mount is currently auto-steering.
      const manualSteering = inputStrength > 0.01; // Only an intentional direction can rewrite the persistent route bearing.
      const speedRatio = topSpeed > 0 ? deps.clamp(mountCurrentSpeedPxS / topSpeed, 0, 1) : 0;
      const turnRate = MOUNT_TURN_RATE_MAX - (MOUNT_TURN_RATE_MAX - MOUNT_TURN_RATE_MIN) * speedRatio; // The faster it already runs, the more sluggishly it turns.
      if (!m._mountHop?.overRock) {
        if (alignForward) {
          const cameraBearing = deps.cameraFacingAngleRad?.(); // Existing horizontal camera bearing, sampled only for deliberate forward steering.
          if (Number.isFinite(cameraBearing)) {
            mountCruiseHeading = deps.angleDiff(cameraBearing, 0);
            mountHeadingRebased = true; // Camera already owns this bearing; discard follow lag rather than feeding yaw back into itself.
            cameraAligned = true;
          }
        } else if (!relativeReins && manualSteering) {
          mountCruiseHeading = Math.atan2(iy, ix); // World-axis reins (non-shoulder camera modes).
        } else if (relativeReins && reinTurn !== 0) {
          mountCruiseHeading = deps.angleDiff(mountCruiseHeading + reinTurn * turnRate * dt, 0);
        }
      }
      // Released reins while moving along a path: it catches on and follows (js/path-follow.js).
      let pathCourse = null;
      if (manualSteering || orbit || m._mountHop || mountCurrentSpeedPxS <= 5) window.PathFollow?.reset(pathFollower);
      else if (window.PathFollow) {
        const grid = window.GridTileAccessors?.getActiveGrid?.();
        const onPath = (x, z) => window.PathFollow.isPathTile(grid?.[Math.floor(z)]?.[Math.floor(x)]);
        pathCourse = window.PathFollow.course(pathFollower, onPath, m.x / deps.TILE, m.y / deps.TILE, mountAngle, 3 + mountCurrentSpeedPxS / deps.TILE * 0.25);
        if (pathCourse !== null) mountCruiseHeading = pathCourse;
      }
      ridingDebug.followingPath = pathCourse !== null;
      if (!m._mountHop?.overRock) {
        ridingDebug.hadSteeringIntent = true;
        ridingDebug.steeringOwner = manualSteering ? 'reins' : orbit ? 'ranged-orbit' : pathCourse !== null ? 'path' : 'autonomous';
        const steerX = orbit?.x ?? Math.cos(mountCruiseHeading);
        const steerY = orbit?.y ?? Math.sin(mountCruiseHeading);
        // The existing planner throttles scans/replans; feed it the requested bearing, not its own detour output.
        // Any rein held: the player's walking nudge along the current facing. Released: full mount pathing.
        if (manualSteering !== !!ridingDebug.reinsHeld) window.GroundObstacleAvoidance?.reset(manualSteering ? 'mounted' : 'mountedReins'); // On switching only: neither mode resumes the other's stale state.
        ridingDebug.reinsHeld = manualSteering;
        const nudge = manualSteering && !autoHopped ? window.GroundObstacleAvoidance?.steer('mountedReins', currentArea, m.x, m.y, Math.cos(mountAngle), Math.sin(mountAngle), deps.TILE, deps.canPlayerOccupy, dt) : null;
        reinNudgeRad = nudge?.turnRad || 0;
        const assisted = manualSteering || autoHopped ? null : window.GroundObstacleAvoidance?.steer('mounted', currentArea, m.x, m.y, steerX, steerY, deps.TILE, deps.canPlayerOccupy, dt);
        const desiredAngle = Math.atan2(assisted?.y ?? steerY, assisted?.x ?? steerX);
        const diff = deps.angleDiff(desiredAngle, mountAngle);
        mountAngle += deps.clamp(diff, -turnRate * dt, turnRate * dt);
        if (assisted) {
          assistedGroundTravel = true;
          if (Math.abs(diff) > .7) mountCurrentSpeedPxS = Math.min(mountCurrentSpeedPxS, topSpeed * Math.max(.22, Math.cos(diff))); // Slow sharp turns instead of galloping a wide circle.
          if (Math.abs(diff) < .3 && Number.isFinite(assisted.waypointDistance)) steeringTravelLimit = assisted.waypointDistance; // Prevent passing a close waypoint at low FPS.
        }
      }
    }

    if (mountAngle < -Math.PI || mountAngle > Math.PI) mountAngle = deps.angleDiff(mountAngle, 0); // Bound accumulated turns so repeated circles cannot make angle wrapping progressively more expensive.
    if (relativeReins || alignForward) { deps.player.inputX = inputStrength > .001 ? Math.cos(mountCruiseHeading) : 0; deps.player.inputY = inputStrength > .001 ? Math.sin(mountCruiseHeading) : 0; } // World-space intent, as world-axis reins publish.
    const crossingRocks = !!m._mountHop?.overRock; // Capture before the hop is cleared at landing; don't move twice on that frame.
    const airborneTravel = !!m._mountHop && !m._mountHop.legs?.[m._mountHop.legIndex]?.surface; // Ground gait may continue across a supported rock top.
    if (!manualHop) updateMountHop(m, dt);
    const windy = !!rs?.hasWindblown?.(deps.player) || !!rs?.hasWindblown?.(m);
    let motion = manualHop ? updateManualVault(m, dt, rs, braking ? 0 : inputStrength) : null; // One composed, collision-tested movement owner per frame.
    if (!manualHop && !crossingRocks && (mountCurrentSpeedPxS > 0.01 || windy)) {
      const travel = Math.min(mountCurrentSpeedPxS * dt, steeringTravelLimit); // Normal unassisted travel is unchanged.
      const travelAngle = mountAngle + reinNudgeRad; // Facing stays mountAngle.
      const dx = Math.cos(travelAngle) * travel, dy = Math.sin(travelAngle) * travel;
      motion = windy ? rs.composeMountedMovement?.(deps.player, m, dx, dy, { reference: Math.max(topSpeed, mountCurrentSpeedPxS) * dt, dt, airborne: airborneTravel, voluntary: inputStrength > .01 && !braking }) : null;
      const desiredX = m.x + (motion?.x ?? dx);
      const desiredY = m.y + (motion?.y ?? dy);
      const minX = (window.GridTileAccessors?.getActiveMinCol?.() ?? 0) * deps.TILE + deps.PLAYER_RADIUS, maxX = deps.getActiveCols() * deps.TILE - deps.PLAYER_RADIUS;
      const minY = deps.PLAYER_RADIUS, maxY = deps.getActiveRows() * deps.TILE - deps.PLAYER_RADIUS;
      const nextX = deps.clamp(desiredX, minX, maxX), nextY = deps.clamp(desiredY, minY, maxY);
      const collisionBleedRate = Math.exp(-55 * dt); // Fixed per-second collision drag instead of framerate-sensitive *=0.4.
      if (!windy) {
        // Ordinary reins cannot slide along a wall on just one axis. Accept a
        // single forward displacement, proportionally shortened at map bounds.
        const fractionX = nextX === desiredX || !dx ? 1 : deps.clamp((nextX - m.x) / dx, 0, 1);
        const fractionY = nextY === desiredY || !dy ? 1 : deps.clamp((nextY - m.y) / dy, 0, 1);
        const fraction = Math.min(fractionX, fractionY);
        const travelX = m.x + dx * fraction, travelY = m.y + dy * fraction;
        const distance = travel * fraction; // Already-known forward distance; no extra hypot in the normal movement hot path.
        const needsSweep = assistedGroundTravel || distance > deps.TILE * .5; // Sparse lookahead cannot certify unusually long unassisted steps.
        const samples = needsSweep ? Math.max(1,Math.ceil(distance / Math.max(1,deps.PLAYER_RADIUS*.72))) : 1;
        let accepted = true;
        for(let i=1;i<=samples;i++)if(!deps.canPlayerOccupy(m.x+(travelX-m.x)*i/samples,m.y+(travelY-m.y)*i/samples)){accepted=false;break;}
        if (accepted) { m.x = travelX; m.y = travelY; }
        // Walking slides because its axes collide separately; give a blocked nudge the same sideways-only step.
        let slid = false;
        if (!accepted && reinNudgeRad) {
          const side = travel * Math.sin(reinNudgeRad);
          const slideX = deps.clamp(m.x - Math.sin(mountAngle) * side, minX, maxX), slideY = deps.clamp(m.y + Math.cos(mountAngle) * side, minY, maxY);
          slid = deps.canPlayerOccupy(slideX, slideY);
          if (slid) { m.x = slideX; m.y = slideY; }
        }
        if (!slid && (!accepted || fraction < 1)) mountCurrentSpeedPxS *= collisionBleedRate; // A slide keeps momentum so it can clear the edge.
        if (!slid && !accepted && fraction > 0) window.GroundObstacleAvoidance?.noteMountCollision?.(); // Actual collision invalidates optimistic terrain lookahead.
      } else {
        // External wind is allowed to displace the carrier sideways.
        if (deps.canPlayerOccupy(nextX, m.y)) m.x = nextX; else mountCurrentSpeedPxS *= collisionBleedRate;
        if (deps.canPlayerOccupy(m.x, nextY)) m.y = nextY; else mountCurrentSpeedPxS *= collisionBleedRate;
      }
    }

    ridingDebug.coasting = throttle && mountCurrentSpeedPxS > desiredSpeed + 0.5; // Report actual speed after braking/collisions, not the previous frame's prediction.
    ridingDebug.braking = braking;
    ridingDebug.throttle = throttle;
    const movedDx = m.x - stepStartX;
    const movedDy = m.y - stepStartY;
    const movedPx = Math.hypot(movedDx, movedDy);
    ridingDebug.reinNudgeDeg = reinNudgeRad * 180 / Math.PI; // Pixel Probe: walking-style nudge while the reins are held.
    ridingDebug.reinsRelative = relativeReins; // Preserve the actual current steering mode in Pixel Probe.
    ridingDebug.cameraAlignForward = cameraAligned; // Mobile diagnostic for the forward camera command.
    // ridingDebug.reinsHeld (set above) tells Pixel Probe whether the pathing is yielding to the reins.
    if (dt > 0 && movedPx > 0) {
      m.vx = movedDx / dt;
      m.vy = movedDy / dt;
    } else {
      m.vx = 0; m.vy = 0;
    }
    m.facing = mountAngle;
    if (!flight && m._mountHop) m._mountVaultHeading = mountAngle; // Rock hops may begin in this movement tick.
    updateMountVaultPose(m, dt, flight || m._mountHop, movedDx, movedDy, fromY);
    deps.player.x = m.x; deps.player.y = m.y;
    deps.player.vx = 0; deps.player.vy = 0;
    if (motion) rs.commitMountedMovement?.(deps.player, m, motion, motion.mountAcceptedFraction ?? Math.min(1, movedPx / Math.max(1e-8, Math.hypot(motion.x, motion.y))));
    if (releaseProneMountedPair(m)) return;
    const airborne = airborneTravel || (!!m._mountHop && !m._mountHop.legs?.[m._mountHop.legIndex]?.surface) || (m._banditLungeHopCurrent || 0) > 0; // Ground gait/footstep contacts must pause while the mount is visibly airborne.
    updateMountRush(dt, topSpeed); // Shared gait and footstep contacts use this frame's speed, not the previous frame's.
    updateMountLocomotion(m, dt, !airborne && (windy ? movedPx / Math.max(.001, dt) : mountCurrentSpeedPxS) > 5 && movedPx > 0, airborne ? 0 : movedPx, false, airborne);
    updateWheatAndBreathing(m, dt, movedPx);

    // Rider facing remains independent of mount heading while look input is active.
    let facingAngle = deps.getFacingAngle();
    if (deps.getControllerLookActive()) {
      const diff = deps.angleDiff(deps.getControllerLookAngle(), facingAngle);
      facingAngle += diff * Math.min(1, deps.FACING_LERP * 2.5 * dt);
    } else if (deps.isDesktop && deps.getMouseLookActive()) {
      if (performance.now() - deps.getLastMouseMoveTime() > deps.MOUSE_IDLE_MS) {
        deps.setMouseLookActive(false);
      } else {
        const diff = deps.angleDiff(deps.getMouseLookAngle(), facingAngle);
        facingAngle += diff * Math.min(1, deps.FACING_LERP * 2.5 * dt);
      }
    } else {
      const diff = deps.angleDiff(mountAngle, facingAngle);
      facingAngle += diff * Math.min(1, deps.FACING_LERP * dt);
    }
    deps.setFacingAngle(facingAngle);
    deps.player.angle = facingAngle;
  }

  // Publish pure timing helpers at script load, before any farm or NPC tick.
  window.CreatureGait = {
    DEFAULT_CYCLES_PER_SECOND: DEFAULT_ANIMAL_GAIT_CYCLES_PER_SECOND,
    RUN1_CYCLE_RATIO,
    frameSpan: gaitFrameSpan,
    frameIndex: gaitFrameIndex,
    advance: advanceCreatureGait,
    reset: resetCreatureGait,
    debugSnapshot: creatureGaitDebugSnapshot,
  };

  window.Mounts = {
    init,
    toggleMount, forceDismount,
    updateMountRide,
    updateMountedMovement,
    pinMountedRiderMesh,
    get rideState() { return mountRideState; },
    get rideEntity() { return mountRideEntity; },
    get cameraFovKickDeg() { return mountRideState === 'mounted' ? mountRushFovDeg : 0; },
    isMountedActor: actor => !!actor && (actor === deps?.player ? mountRideState === 'mounted' && !!mountRideEntity : actor.coopMounted === true), // Combat reads the actual rider owner, not an unrelated attacker's deps.
    get heading() { return mountAngle; },
    get wallSession() { return mountRideEntity?._cliffWall?.session || null; },
    get wallSurfaceY() { return mountRideEntity?._cliffWall ? mountRideEntity._cliffWallSurfaceY : null; }, // Absolute wall feet Y; null off the wall.
    get cameraFocusY() { return mountRideEntity?._cliffWall ? mountRideEntity._cliffWallSurfaceY : null; }, // Focus height while on the face (shoulder cam already follows the pinned rider mesh).
    get cameraFollowManualSteering() { return ridingDebug.steeringOwner === "reins"; }, // Automatic route changes are not rider-directed camera turns.
    get intendedHeading() { return mountCruiseHeading; }, // Where the mount is trying to go; the camera follows this, never the detouring body.
    consumeHeadingRebase() { const rebased = mountHeadingRebased; mountHeadingRebased = false; return rebased; }, // One-shot: true once after an intent snap the camera already matches.
    get renderSync() { return { ...mountRenderSync }; },
    get footstepDebug() { return { ...mountFootstepDebug }; },
    mountedTopSpeedPxS,
    mountedMinimumSpeedPxS,
    mountedWheatPeakSpeedPxS,
    get ridingDebug() { return { ...ridingDebug, autoRockSurface: !!mountRideEntity?._mountHop?.legs?.[mountRideEntity._mountHop.legIndex]?.surface, cruiseEnabled: mountRideState === 'mounted' && mountCruiseEnabled, cruiseHeadingDeg: mountCruiseHeading * 180 / Math.PI, headingDeg: mountAngle * 180 / Math.PI, travelHeadingDeg: mountRideEntity && (mountRideEntity.vx || mountRideEntity.vy) ? Math.atan2(mountRideEntity.vy, mountRideEntity.vx) * 180 / Math.PI : null, braking: mountRideState === 'mounted' && !!ridingDebug.braking, throttle: mountRideState === 'mounted' && !!ridingDebug.throttle, movement: window.ResourceSystem?.movementDebug?.(deps?.player) || null, carrierMovement: mountRideEntity ? window.ResourceSystem?.movementDebug?.(mountRideEntity) || null : null, playerRunSpeedPxS: currentPlayerRunningSpeedPxS(), topSpeedPxS: mountedTopSpeedPxS(), wheatPeakPxS: mountedWheatPeakSpeedPxS(), wheatRemaining, minimumSpeedPxS: mountedMinimumSpeedPxS(), wheatBoostStrength, wheatBoostHoldSeconds: wheatBoostHoldS, wheatTargetPxS: mountedWheatTargetSpeedPxS(), boostSeconds: wheatBoostStrength > 0 ? wheatBoostHoldS + wheatBoostStrength * WHEAT_DECAY_S : 0, rushFovDeg: mountRushFovDeg, gaitRateMul: mountGaitRateMul, combatBoostSeconds: mountedCombatBoostS, combatBoostMultiplier: mountedCombatBoostMultiplier, windupOwner: mountedWindupOwner, windupSpentFraction: mountedWindupSpentFraction, windupMultiplier: mountedWindupMultiplier, meleeDamageMultiplier: mountedMeleeDamageMultiplier(), rechargeSeconds: wheatRecoveryS, cruise: mountRideState === 'mounted' && mountCruiseEnabled, vaultBodyPitchDeg: (mountRideEntity?._mountVaultPitch || 0) * 180 / Math.PI, jumping: !!mountRideEntity?._mountHop, speedPxS: mountCurrentSpeedPxS, coasting: mountRideState === 'mounted' && !!ridingDebug.coasting, orbitActive: !!ridingDebug.orbitActive, claimed: mountActionsClaimed, wallPhase: mountRideEntity?._cliffWall?.session?.phase || null, wallSurfaceY: mountRideEntity?._cliffWall ? mountRideEntity._cliffWallSurfaceY : null, wallLateral: mountRideEntity?._cliffWall?.session?.lateral ?? null }; },
    accelerateMount, jumpMount,
    showWheat, applyVaultTilt: applyMountVaultTilt, clearVaultTilt: removeMountVaultTilt,
    canOccupyRockGround: (x, y) => deps?.canPlayerOccupy?.(x, y) === true, // Shared obstacle planner checks the native riding ground predicate.
    settleRockHopOnDeath: m => { if (m === mountRideEntity && m?._cliffWall) clearCliffWall(m, { feetY: null }); if (m === mountRideEntity && m?._mountHop?.obstacleHop) clearMountHop(m, m.areaId === deps.getCurrentArea()); },
    beginMountedCombatBurst, setMountedCombatWindupBoost, clearMountedCombatWindupBoost, mountedMeleeDamageMultiplier, mountedMeleeStaminaMultiplier,
  };
})();
