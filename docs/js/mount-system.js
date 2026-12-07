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
  let mountAngle = 0;              // the mount's own heading; momentum-turned in updateMountedMovement
  let mountCruiseHeading = 0; // Persistent requested world bearing, independent of camera, detours and temporary ranged orbit.
  let mountHeadingRebased = false; // Camera-aligned forward command or vault commit: MountedCameraFollow must not turn the view for this bearing.
  let mountCruiseEnabled = false; // Latched automatic propulsion; back reins disengage it until a direction or wheat is requested.
  let mountCurrentSpeedPxS = 0;    // the mount's current forward speed (momentum — see MOUNT_TURN_RATE_MIN/MAX)
  let mountTransitionT = 0;        // 0..1 progress through the current mountingUp/dismountingDown lerp
  let mountTransitionFromX = 0, mountTransitionFromY = 0;
  let mountDismountTargetX = 0, mountDismountTargetY = 0;
  let mountRushOutAngle = 0;
  let mountRushOutT = 0;
  let mountRushInT = 0;
  const WHEAT_MAX = 6; // Six OoT-style boost charges displayed by the riding HUD.
  const WHEAT_RECOVER_S = 3.3; // Seconds without an active surge before one spent charge regrows.
  const BOOST_DURATION_S = 3.2; // One wheat sustains a gallop long enough to build and use its momentum.
  const WHEAT_RAMP_S = 0.85; // Cruise-to-gallop ramp, separate from the faster normal/combat acceleration.
  const VAULT_BASE_TILES = 1.7; // A full unboosted running vault spans roughly a horse length plus clearance.
  const VAULT_EXTRA_TILES_PER_SPEED_RATIO = 7; // Only earned excess speed increases the vault's reach.
  const VAULT_MAX_TILES = 7; // Cap manual travel/collision work even with unusually large combat speed modifiers.
  const VAULT_BASE_ARC = 0.61; // Natural rise at level aim, even before wheat has been spent.
  const VAULT_STEP_TILES = 0.18; // Sample the entire aimed flight, including intervening plateau collision.
  const VAULT_LAND_TOLERANCE = 0.06; // Small height tolerance for landing on the same support as ordinary movement.
  const VAULT_PITCH_RESPONSE = 24; // Exponential grounded recovery, per second.
  const VAULT_GRAVITY = window.PlayerAirMotionConfig?.BASE.jumpGravity ?? 11.8; // Manual vault planning, swept flight and touchdown share the ordinary player's unbuffed low gravity.
  const MOUNT_PLAYER_RUN_RATIO = 1.1; // Baseline is the current full-input player run speed +10%, before stable perks and temporary boosts.
  const BOOST_SPEED_RATIO = 1.42; // Temporary peak-speed multiplier relative to the inherited player-running mount baseline.
  const MOUNT_COAST_DECEL_RATIO = 0.25; // Passive slowdown after wheat/combat acceleration, without weakening deliberate braking or collision stops.
  const MOUNT_COAST_SOFT_BAND_RATIO = 0.3; // Fade passive drag as excess speed approaches ordinary cruise, avoiding a hard-feeling final slowdown.
  const MOUNT_TOWN_MAX_STEP_UP = 0.25; // Same reachable step limit as the on-foot walking support solver.
  const MOUNT_TOWN_STAIR_SAMPLE_TILES = 0.125; // Substep past bridge's 0.25-tile treads, including at boosted speeds or low FPS.
  const MOUNT_TOWN_STAIR_MAX_SAMPLES = 24; // Caps town bridge work after unusually long frame stalls.
  const MOUNT_TOWN_TRACKING_DISTANCE_TILES = 2; // Long relocation does not count as walking over intervening stairs.
  const MOUNT_HOP_MAX_ROCK_RISE = 1.05; // Normal wilderness rocks can be ~0.75 world units tall; only modest finite covers are jumped.
  let wheatRemaining = WHEAT_MAX; // Spent by mounted dodge presses, restored over time in updateMountedMovement.
  let wheatRecoveryS = 0; // Single-chunk regeneration clock, not an additional stamina resource.
  let mountBoostS = 0; // Remaining wheat surge; read by movement and exertion scheduling.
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
      style.textContent = '#mountWheatHud{position:absolute;left:50%;bottom:calc(100% + 8px);transform:translateX(-50%);display:none;gap:5px;align-items:center;justify-content:center;z-index:110;pointer-events:none;padding:8px 10px;border-radius:12px;background:rgba(12,17,12,.62);white-space:nowrap}#mountWheatHud .wheat-charge{display:block;width:23px;height:23px;background:#6bc36f;-webkit-mask:url("assets/hud/generic_icons/icon_wheat.png") center/contain no-repeat;mask:url("assets/hud/generic_icons/icon_wheat.png") center/contain no-repeat;transition:background .14s,opacity .14s}#mountWheatHud .wheat-charge.empty{background:#737675;opacity:.6}#mountWheatHud .wheat-charge.boosting:not(.empty){background:#f1cc63}@media(max-width:640px){#mountWheatHud{gap:3px;padding:5px 8px}#mountWheatHud .wheat-charge{width:20px;height:20px}}#vitalsBar.with-mounted-wheat{visibility:visible;opacity:1;transform:translate(-50%,0)}';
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
    const visible = mountRideState === 'mounted';
    const signature = [visible, wheatRemaining, mountBoostS > 0].join(':');
    if (lastHudSignature === signature) return;
    lastHudSignature = signature;
    document.getElementById('vitalsBar')?.classList.toggle('with-mounted-wheat', visible); // Wheat stays visible at full health even if all resource rows are hidden; never activates those rows.
    mountWheatHud.style.display = visible ? 'flex' : 'none';
    mountWheatHud.setAttribute('aria-label', 'Mount acceleration: ' + wheatRemaining + ' of ' + WHEAT_MAX + ' wheat charges');
    for (let i = 0; i < mountWheatHud.children.length; i++) {
      const child = mountWheatHud.children[i];
      child.classList.toggle('empty', i >= wheatRemaining);
      child.classList.toggle('boosting', mountBoostS > 0);
    }
  }

  function pressMountedAction(actionId) {
    if (mountRideState !== 'mounted' || gameInputBlocked()) return false;
    return actionId === 'dodge' ? accelerateMount() : actionId === 'jump' ? (mountRideEntity?._mountHop ? true : jumpMount()) : false; // Mounted Jump always uses the physical vault and consumes repeat presses in flight.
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
    if (active === mountActionsClaimed) return;
    const claims = window.WorldActionInputClaims;
    if (!claims?.setClaims || !claims?.clearClaims) return;
    mountActionsClaimed = active;
    if (active) claims.setClaims('mount-riding', [
      { actionId: 'dodge', label: 'Accelerate mount', priorityClass: 'mounted', onPress: () => pressMountedAction('dodge') },
      { actionId: 'jump', label: 'Jump mount', priorityClass: 'mounted', onPress: () => pressMountedAction('jump') },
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
    mountBoostS = 0;
    mountedCombatBoostS = 0;
    mountedCombatBoostMultiplier = 1;
    mountedWindupOwner = null;
    mountedWindupMultiplier = 0;
    mountedWindupSpentFraction = 0;
    ridingDebug.coasting = false; // A newly summoned mount must never inherit the previous rider's momentum diagnostic.
    ridingDebug.braking = false; ridingDebug.throttle = false;
    mountCruiseEnabled = true; // Boarding restores the original hands-free riding behavior.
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
    if (mountRideState !== 'mounted' || !mountRideEntity || wheatRemaining <= 0 || mountRideEntity._cliffClimb || mountRideEntity._cliffRouteTravel) return false;
    playerWheatClock.boostS = mountBoostS; playerWheatClock.wheat = wheatRemaining; playerWheatClock.recoveryS = wheatRecoveryS;
    spendMountWheat(playerWheatClock);
    mountBoostS = playerWheatClock.boostS; wheatRemaining = playerWheatClock.wheat; wheatRecoveryS = playerWheatClock.recoveryS;
    mountCruiseEnabled = true; // Wheat urges even a deliberately stopped animal back into sustained travel.
    ridingDebug.boosts++;
    whistleMount('sfx_whistle1.mp3');
    refreshMountWheatHud();
    return true;
  }

  function mountedTrainingModifiers() {
    return window.StableAnimalProgression?.mountRidingModifiers?.() || {}; // Existing stable perk API; combat uses the same rider's training as movement.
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
      * (deps?.getDevGlobalSpeedMul?.() ?? 1);
  }

  function mountedTopSpeedPxS(riderRunSpeed, carrier, modifiers) {
    const training = Number((modifiers || mountedTrainingModifiers()).baseSpeed); // Fleet Stride applies once outside the animal's shared species definition.
    const carrierMobility = carrier === null ? 1 : (window.ResourceSystem?.movementMultiplier?.(carrier ?? mountRideEntity, 'walk') ?? 1); // A fused NPC actor has only one resource pool.
    return (riderRunSpeed ?? currentPlayerRunningSpeedPxS()) * MOUNT_PLAYER_RUN_RATIO * carrierMobility * (Number.isFinite(training) && training > 0 ? training : 1);
  }

  function mountedWheatPeakSpeedPxS(topSpeed = mountedTopSpeedPxS()) {
    return topSpeed * BOOST_SPEED_RATIO; // Wheat multiplies the CURRENT player-buffed and trained cruising cap, never a static species speed.
  }

  function mountedMeleeStaminaMultiplier() {
    return Math.max(0.55, Number(mountedTrainingModifiers().meleeStamina) || 1); // Training discounts only mounted melee actions.
  }

  function mountedMeleeDamageMultiplier() {
    if (mountRideState !== 'mounted' || !mountRideEntity) return 1;
    const measuredSpeed = Math.hypot(Number(mountRideEntity.vx) || 0, Number(mountRideEntity.vy) || 0); // Actual collision-tested carrier displacement.
    const currentSpeed = mountRideEntity._mountVaultMotionFrame ? Math.min(measuredSpeed, mountCurrentSpeedPxS) : measuredSpeed; // Scripted burst velocity cannot manufacture gallop damage; brakes and collisions still lower the bonus.
    const baseSpeed = mountedTopSpeedPxS(); // Damage uses the same unboosted mount cap as actual riding.
    const ratio = currentSpeed / Math.max(1, baseSpeed); // Preserves extra damage from genuinely high boosted velocity, and zero bonus against collisions.
    return mountMomentumDamage(ratio, mountedTrainingModifiers());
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
    playerWheatClock.boostS = mountBoostS; playerWheatClock.wheat = wheatRemaining; playerWheatClock.recoveryS = wheatRecoveryS;
    tickMountWheat(playerWheatClock, dt);
    mountBoostS = playerWheatClock.boostS; wheatRemaining = playerWheatClock.wheat; wheatRecoveryS = playerWheatClock.recoveryS;
    mountedCombatBoostS = Math.max(0, mountedCombatBoostS - dt);
    if (mountedCombatBoostS <= 0) mountedCombatBoostMultiplier = 1;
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
    const gaitHz = creatureGaitRate(state);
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
  function updateMountLocomotion(m, dt, moving, movedPx, gaitAlreadyAdvanced = false) {
    if (moving && movedPx > 0 && !gaitAlreadyAdvanced) {
      window.AudioSystem?.footstepAdvance?.(m, movedPx);
    }
    deps.updateCreatureAnimFrame(m, dt, moving);
  }

  function toggleMount() {
    if (mountRideState === 'none') beginSummonMount();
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
      const hop = mount._mountHop; // Manual vaults own absolute feet Y, even when flying between different terrain heights.
      if (hop?.manual) return hop.feetY - (mount._banditLungeHopCurrent || 0);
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
    if (mountRideEntity?._cliffRouteTravel || mountRideEntity?._cliffClimb) return;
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

  // A broken-Footing rider or mount cannot remain attached to a moving
  // carrier. Release in place instead of lerping a ragdoll through a wall.
  function releaseProneMountedPair(m) {
    if (!m || !['mounted', 'mountingUp'].includes(mountRideState) || !(m.prone || deps.player.prone)) return false;
    clearMountedFootholds(m, true);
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
      if (m) { clearMountedFootholds(m, m.areaId === deps.getCurrentArea()); clearMountHop(m, m.areaId === deps.getCurrentArea()); if (!m._deathTransitionStarted) deps.despawnCreature(m); deps.companionObjects.delete(m); } // The resource/death owner retains its corpse and presentation.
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

  function applyMountVaultTilt(m, group = m.avatarRef?.group) {
    const pitch = m._mountVaultPitch || 0; // Signed tangent to flight or cliff surface.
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
      const toY = m._mountHop.manual ? m._mountHop.feetY : (m._banditLungeHopCurrent || 0);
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

  function startMountedFootholds(target) {
    const m = mountRideEntity;
    if (mountRideState !== 'mounted' || !m || m._mountHop || target?.type !== 'cliffRoute') return false;
    if (!window.CreatureCliffClimb?.startFootholds?.(m, target.route, target.entry)) return false;
    mountCurrentSpeedPxS = 0; mountCruiseEnabled = false; mountBoostS = 0;
    m._mountVaultLandingY = null;
    window.GroundObstacleAvoidance?.reset('mounted');
    return true;
  }

  function clearMountedFootholds(m, settle) {
    const route = m._cliffRouteTravel, climb = m._cliffClimb;
    if (!route && !climb) return;
    if (settle) {
      const node = route?.route.nodes[route.entry];
      const safeX = node ? node.x * deps.TILE : climb?.phase === 'fall' ? climb.endX : climb?.originX;
      const safeY = node ? node.z * deps.TILE : climb?.phase === 'fall' ? climb.endY : climb?.originY;
      const support = node?.y ?? (climb?.phase === 'fall' ? climb.surfaceEndY : climb?.originSurfaceY);
      if (Number.isFinite(safeX) && Number.isFinite(safeY)) {
        m.x = deps.player.x = safeX; m.y = deps.player.y = safeY;
      }
      if (Number.isFinite(support)) deps.player.physicalFeetY = support;
    }
    m._cliffRouteTravel = null; m._cliffClimb = null;
    resetMountVaultPose(m);
  }

  function updateMountedFootholds(m, dt) {
    if (!m._cliffRouteTravel && !m._cliffClimb) return false;
    const route = m._cliffRouteTravel, oldClimb = m._cliffClimb;
    const active = window.CreatureCliffClimb?.update?.(m, dt, null);
    const climb = m._cliffClimb, node = route?.route.nodes[route.node];
    const surface = climb?.surfaceY ?? (oldClimb?.phase === 'fall' ? oldClimb.surfaceEndY : node?.y ?? oldClimb?.surfaceEndY);
    deps.player.x = m.x; deps.player.y = m.y;
    deps.player.vx = deps.player.vy = m.vx = m.vy = 0;
    if (Number.isFinite(surface)) deps.player.physicalFeetY = surface;
    const pose = climb?.phase === 'fall' || oldClimb?.phase === 'fall' ? null : climb?.footholdPose || route?.pose;
    if (active && pose) {
      mountAngle = mountCruiseHeading = m.facing = pose.heading;
      m._mountVaultHeading = pose.heading; m._mountVaultPitch = pose.pitch;
    } else {
      m._mountVaultPitch = 0;
      m._mountVaultLandingY = Number.isFinite(surface) ? surface : null;
    }
    updateWheatAndBreathing(m, dt, 0);
    return true;
  }

  function syncCliffCreaturePose(actor) {
    const climb = actor._cliffClimb, route = actor._cliffRouteTravel;
    const pose = climb?.phase === 'fall' ? null : climb?.footholdPose || route?.pose;
    const surface = climb?.surfaceY ?? route?.route.nodes[route.node]?.y;
    if (!pose || !Number.isFinite(surface)) return false;
    const group = actor.avatarRef?.group;
    if (!group?.position) return false;
    actor._mountVaultHeading = pose.heading; actor._mountVaultPitch = pose.pitch;
    const lift = (actor.groundLift ?? actor.halfHeight ?? 0) * (actor.scaleY ?? 1);
    // Cached local-up vector keeps the mount's feet on the surface without frame-rate trigonometry.
    const x = actor.x / deps.TILE + lift * pose.upX;
    const y = surface + lift * pose.upY;
    const z = actor.y / deps.TILE + lift * pose.upZ;
    if (window.ActorRigCompositor) window.ActorRigCompositor.setSolvedVector(group, 'position', x, y, z);
    else group.position.set(x, y, z);
    applyMountVaultTilt(actor);
    return true;
  }

  function clearNpcCliffPose(actor) {
    if (!actor._mountVaultRender?.applied && !actor._mountVaultPitch) return;
    removeMountVaultTilt(actor);
    actor._mountVaultPitch = 0;
  }

  function syncWalkerCliffPose(walker) {
    const pose = walker._npcCliffClimb?.mountPose;
    if (!pose || !npcRideDetailed(walker)) return;
    walker._mountVaultPitch = pose.pitch; walker._mountVaultHeading = pose.heading;
    applyMountVaultTilt(walker, walker.root); // The walker root is already floor-anchored.
  }

  function updateMountedCreatureMesh(mount, dt, angle) {
    if (mount._mountVaultRender?.applied) removeMountVaultTilt(mount); // Never accumulate tilt or feed it into the native renderer.
    const manual = mount._mountHop?.manual ? mount._mountHop : null;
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
    if (syncCliffCreaturePose(mount)) return;
    const position = mount.avatarRef?.group?.position;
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
    const laterAnimalLift = m._mountedTownSurfaceActive ? 0
      : m._mountHop?.manual || m._cliffRouteTravel || m._cliffClimb ? 0 // Absolute cliff/flight support must not be lifted twice.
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
    if (m._cliffClimb || m._cliffRouteTravel) {
      const y = m._cliffClimb?.surfaceY ?? m._cliffRouteTravel?.route.nodes[m._cliffRouteTravel.node]?.y;
      if (Number.isFinite(y)) deps.player.physicalFeetY = y;
    } else if (m._mountHop?.manual) {
      deps.player.physicalFeetY = m._mountHop.feetY; // Rider interactions follow the actual airborne carrier, not the old terrain surface.
    } else if (Number.isFinite(m._mountVaultLandingY)) {
      deps.player.physicalFeetY = m._mountVaultLandingY; // Native player mesh may resample another floor before saddle pin.
    } else if (m._mountedTownSurfaceActive && Number.isFinite(m._mountedTownSurfaceY)) {
      deps.player.physicalFeetY = m._mountedTownSurfaceY; // Dismount, jumping, and reachable stair probes inherit the mount's actual floor.
    }
    mountRenderSync.visualLiftY = visualLiftY; // Pixel Probe can distinguish renderer-time animal lift from physical bridge footing.
    mountRenderSync.surfaceGroundY = m._mountedTownSurfaceActive ? m._mountedTownSurfaceY : null; // Mobile ground diagnostic, no console required.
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
    const interruptedVault = !!m._mountHop?.manual || !!m._cliffRouteTravel || !!m._cliffClimb;
    clearMountedFootholds(m, false);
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
    if (interruptedVault && Number.isFinite(surfY)) deps.player.physicalFeetY = surfY; // Do not carry a high plateau's airborne datum into the new map.
    m.avatarRef.group.position.set(m.x / deps.TILE, surfY + (m.groundLift ?? m.halfHeight) * (m.scaleY ?? 1), m.y / deps.TILE);
    newScene.add(m.avatarRef.group);
    if (m.groundShadow) {
      m.groundShadow.position.set(m.x / deps.TILE, surfY + deps.characterGroundShadowSurfaceOffset(), m.y / deps.TILE);
      newScene.add(m.groundShadow);
    }
    window.ResourceRings?.disposeRingHud(m);
  }

  // The jump path is permitted through only finite, genuinely low wilderness rock
  // cover. Other blocked cells (trees, fences, tall boulders, cliffs) are never
  // exempt from occupancy and continue through the existing tile detour planner.
  function smallRockAt(grid, col, row, startY) {
    const tile = grid[row]?.[col];
    if (!tile || String(tile.type || '').toLowerCase() !== 'rock' || tile.rockKind === 'undiggableBoulder' || tile.boulderId || tile.mapBoundary || tile.incline) return false;
    const top = window.ProjectileTileCover?.coverTop?.(tile, col, row);
    return Number.isFinite(top) && top > startY && top - startY <= MOUNT_HOP_MAX_ROCK_RISE;
  }

  function planMountHop(m, area) {
    if (!deps._isZoneArea?.(area)) return null; // Auto-rock hopping is wilderness only, never through indoor rock walls.
    const grid = deps.getActiveGrid();
    if (!Array.isArray(grid) || !grid.length) return null;
    const T = deps.TILE, dx = Math.cos(mountAngle), dy = Math.sin(mountAngle);
    const baseTile = grid[Math.floor(m.y / T)]?.[Math.floor(m.x / T)];
    const startY = deps.tileSurfaceYInArea?.(baseTile, area);
    if (!Number.isFinite(startY) || !grid) return null;
    let firstRock = -1, lastRock = -1;
    let lastCell = ''; // Skip redundant same-tile probes along a diagonal and avoid additional pathfinding.
    for (let d = 0.45; d <= 4.65; d += 0.24) {
      const x = m.x + dx * d * T, y = m.y + dy * d * T;
      const col = Math.floor(x / T), row = Math.floor(y / T);
      const cell = col + ',' + row;
      if (cell === lastCell) continue;
      lastCell = cell;
      const rock = smallRockAt(grid, col, row, startY);
      if (rock) {
        if (firstRock < 0) firstRock = d;
        lastRock = d;
        if (lastRock - firstRock > 3.15) return null; // Patch-sized, but not unbounded, rock fields can be hopped.
      } else {
        if (!deps.canPlayerOccupy(x, y)) return null; // Non-rock blockers are never jump-through surfaces.
        if (lastRock > 0 && d >= lastRock + 0.48) {
          if (firstRock > 1.05) return null; // Begin only as the small rocks approach the mount's feet.
          const destinationDistance = d + 0.18;
          const endX = m.x + dx * destinationDistance * T;
          const endY = m.y + dy * destinationDistance * T;
          if (!deps.canPlayerOccupy(endX, endY)) return null;
          return { endX, endY, distanceTiles: destinationDistance, overRock: true };
        }
      }
    }
    return null; // Manual vaults now use the camera-directed, height-aware planner below.
  }

  function beginMountHop(m, plan, automatic) {
    if (m._mountHop) return false;
    m._mountHop = {
      x: m.x, y: m.y, endX: plan.endX, endY: plan.endY,
      elapsed: 0, duration: Math.max(0.47, Math.min(1.05, plan.distanceTiles / 4.4)),
      height: plan.overRock ? Math.max(0.86, Math.min(1.07, plan.distanceTiles * 0.27)) : 0.61,
      overRock: !!plan.overRock, // Only a rock crossing owns horizontal travel; normal jumps own the height arc.
    }; // One flight record owns the entire horizontal crossing and visual hop arc.
    mountBreathClockS = 0;
    if (automatic) ridingDebug.autoRockJumps++; else ridingDebug.manualJumps++;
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
    let previousY = plan.startGroundY, lastClearTime = 0, safeGroundY = plan.startGroundY;
    for (let i = 1; i <= samples; i++) {
      const time = horizon * i / samples;
      const distance = plan.driftSpeedPxS * time;
      const x = m.x + plan.dirX * distance, y = m.y + plan.dirY * distance;
      const feetY = vaultFeetY(plan, time);
      const descending = VAULT_GRAVITY * time > plan.releaseVy;
      const ground = descending ? vaultGroundAt(x, y, Math.max(previousY, feetY) + VAULT_LAND_TOLERANCE) : null;
      if (descending && Number.isFinite(ground) && ground <= previousY + 1e-8 && feetY <= ground && vaultAirClear(x, y, ground)) {
        const contactTime = deps.clamp((plan.releaseVy + Math.sqrt(Math.max(0, plan.releaseVy ** 2 - 2 * VAULT_GRAVITY * (ground - plan.startGroundY)))) / VAULT_GRAVITY, lastClearTime, time);
        const contactDistance = plan.driftSpeedPxS * contactTime;
        const cx = m.x + plan.dirX * contactDistance, cy = m.y + plan.dirY * contactDistance;
        const contactGround = vaultGroundAt(cx, cy, ground + VAULT_LAND_TOLERANCE);
        const sameFloor = Number.isFinite(contactGround) && Math.abs(contactGround - ground) < 1e-6 && vaultAirClear(cx, cy, ground);
        return { distancePx: sameFloor ? contactDistance : distance, endGroundY: ground, duration: sameFloor ? contactTime : time, previewBlocked: false, previewComplete: true };
      }
      const traversableCover = descending && ground == null && window.PlayerJump?.canTraverseAirWithoutSupport?.(x / deps.TILE, y / deps.TILE);
      if (!vaultAirClear(x, y, feetY) || (descending && ((!Number.isFinite(ground) && !traversableCover) || ground > Math.max(previousY, feetY) + 1e-8))) {
        return { distancePx: plan.driftSpeedPxS * lastClearTime, endGroundY: safeGroundY, duration: flatSeconds, previewBlocked: true, previewComplete: true };
      }
      if (Number.isFinite(ground)) safeGroundY = ground;
      previousY = feetY;
      lastClearTime = time;
    }
    // A particularly deep drop can outlast the diagnostic horizon; the live sweep continues until actual contact.
    return { distancePx: plan.driftSpeedPxS * lastClearTime, endGroundY: null, duration: horizon, previewBlocked: false, previewComplete: false };
  }

  function trainVaultLaunch(m, base, multiplier, referenceSpeed) {
    if (!base || multiplier <= 1) return base;
    const aimY = Math.sin(base.pitch), aimHorizontal = Math.cos(base.pitch); // Full unit camera direction, with signed pitch.
    const requested = referenceSpeed * (multiplier - 1); // Per-rank bonus relative to nominal level-aim launch speed.
    const minLift = Math.min(base.releaseVy, Math.sqrt(2 * VAULT_GRAVITY * 0.08)); // Preserve a small physically meaningful hop even with steep downward aim.
    const magnitude = aimY < 0 ? Math.min(requested, Math.max(0, (base.releaseVy - minLift) / -aimY)) : requested; // Limit the entire vector, never one component separately.
    const aimBonusForward = magnitude * aimHorizontal, aimBonusUp = magnitude * aimY;
    const releaseVy = base.releaseVy + aimBonusUp;
    const plan = { ...base,
      driftSpeedPxS: base.driftSpeedPxS + aimBonusForward * deps.TILE,
      releaseVy, fallSpeed: -releaseVy, arc: releaseVy * releaseVy / (2 * VAULT_GRAVITY),
      vaultForwardMultiplier: multiplier, aimBonusForward, aimBonusUp,
      baseReleaseForward: base.driftSpeedPxS / deps.TILE, baseReleaseUp: base.releaseVy,
      aimBonusLimited: magnitude < requested - 1e-8,
    }; // Freeze the real velocity before any terrain/landing preview; no range clipping or endpoint-driven acceleration.
    return { ...plan, ...previewTrainedVault(m, plan) };
  }

  function planManualVault(m) {
    const { yaw, pitch } = vaultAim();
    const startGroundY = vaultGroundAt(m.x, m.y, Number.isFinite(m._mountedTownSurfaceY) && m.areaId === 'town'
      ? m._mountedTownSurfaceY + VAULT_LAND_TOLERANCE : Infinity);
    if (!Number.isFinite(startGroundY)) return null;
    const topSpeed = mountedTopSpeedPxS(); // Live cap includes food, alchemy, resting and resource effects exactly once.
    const nominalCruise = Math.max(1, (Number(deps.MOVE_SPEED) || topSpeed / MOUNT_PLAYER_RUN_RATIO) * MOUNT_PLAYER_RUN_RATIO); // Fixed ordinary unbuffed reference: a buff cannot normalize away real extra momentum or create extra reach when it expires.
    const speedRatio = Math.max(0, mountCurrentSpeedPxS / nominalCruise); // Earned absolute speed drives vault distance, not wheat count or current target speed.
    const excess = Math.max(0, speedRatio - 1);
    const levelFlightSeconds = Math.sqrt(8 * VAULT_BASE_ARC / VAULT_GRAVITY); // Keep the level vault's reach floor consistent with its actual airtime and running speed.
    const naturalReach = 1.1 + (VAULT_BASE_TILES - 1.1) * Math.min(1, speedRatio) + VAULT_EXTRA_TILES_PER_SPEED_RATIO * excess;
    const rangeTiles = Math.min(VAULT_MAX_TILES, Math.max(naturalReach, mountCurrentSpeedPxS * levelFlightSeconds / deps.TILE)); // Never shed normal running speed on an unobstructed level jump; respect the existing range cap.
    const basePx = rangeTiles * deps.TILE;
    const direct = pitch >= 0 ? 1 : 0;
    const profile = window.Combat?.meleeLungeProfile?.(basePx, pitch, 0, 1, direct, direct, !!direct);
    const pitchFraction = Math.abs(pitch) / (Math.PI / 2); // Compatibility for isolated tools/fixtures before Combat initializes.
    const vaultForwardMultiplier = deps.clamp(Number(mountedTrainingModifiers().vaultForwardSpeed) || 1, 1, 1.5); // Read training once per manual launch, not per frame.
    const distancePx = Math.max(0, Number(profile?.distancePx ?? (basePx * (pitch >= 0 ? (1 - 0.5 * pitchFraction) * Math.cos(pitch) : 1 - pitchFraction)))); // Preserve the original untrained projection.
    const pitchRise = Math.max(0, Number(profile?.verticalTravelUnits ?? (rangeTiles * (1 - 0.5 * pitchFraction) * Math.sin(pitch))));
    const naturalArc = VAULT_BASE_ARC * (1 - 0.65 * Math.max(0, -Math.sin(pitch)));
    const riseBudget = naturalArc + pitchRise;
    const dirX = Math.cos(yaw), dirY = Math.sin(yaw);
    const distanceTiles = distancePx / deps.TILE;
    // Try the intended landing first, then shorten in bounded increments until the full
    // trajectory has clear air and a real landing floor. Nothing teleports through a cliff.
    const attempts = Math.max(1, Math.ceil(distanceTiles / 0.28));
    for (let i = 0; i <= attempts; i++) {
      const travel = distancePx * (1 - i / attempts);
      const endX = m.x + dirX * travel, endY = m.y + dirY * travel;
      const endGroundY = vaultGroundAt(endX, endY, startGroundY + riseBudget + VAULT_LAND_TOLERANCE);
      if (!Number.isFinite(endGroundY) || !vaultAirClear(endX, endY, endGroundY)) continue;
      const rise = endGroundY - startGroundY;
      if (rise > riseBudget + VAULT_LAND_TOLERANCE) continue;
      // Convert the intended reach into a velocity impulse, not a position tween.
      // The descending root reaches the chosen support, including higher/lower plateaus.
      const arc = Math.max(riseBudget, rise + 0.08); // Peak height above takeoff; margin for raised support.
      const releaseVy = Math.sqrt(2 * VAULT_GRAVITY * arc);
      const duration = (releaseVy + Math.sqrt(Math.max(0, releaseVy * releaseVy - 2 * VAULT_GRAVITY * rise))) / VAULT_GRAVITY;
      const plan = {
        manual: true, yaw, pitch, startGroundY, endGroundY, feetY: startGroundY,
        distancePx: travel, dirX, dirY, duration, arc,
        driftSpeedPxS: travel / duration, releaseVy, fallSpeed: -releaseVy, fallElapsed: 0, // Frozen world-space launch velocity and elapsed air time.
        safeX: m.x, safeY: m.y, safeGroundY: startGroundY,
        takeoffSpeedPxS: mountCurrentSpeedPxS, speedRatio, nominalCruisePxS: nominalCruise, vaultForwardMultiplier: 1, aimBonusForward: 0, aimBonusUp: 0, baseReleaseForward: travel / duration / deps.TILE, baseReleaseUp: releaseVy, blocked: false,
      };
      const samples = Math.max(12, Math.ceil(travel / (deps.TILE * VAULT_STEP_TILES) * 2),
        Math.ceil((releaseVy + Math.abs(releaseVy - VAULT_GRAVITY * duration)) * duration / VAULT_STEP_TILES));
      let clear = true;
      for (let k = 1; k <= samples; k++) {
        const q = k / samples;
        if (!vaultAirClear(m.x + dirX * travel * q, m.y + dirY * travel * q, vaultFeetY(plan, q * duration))) {
          clear = false; break;
        }
      }
      if (clear) return trainVaultLaunch(m, plan, vaultForwardMultiplier, rangeTiles / levelFlightSeconds);
    }
    return null;
  }

  function jumpMount() {
    const m = mountRideEntity;
    if (mountRideState !== 'mounted' || !m || m._mountHop || m._cliffClimb || m._cliffRouteTravel) return false;
    const plan = planManualVault(m);
    if (!plan) return false;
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
    if (hop?.manual && settle) {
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
        if (hop.blocked && !ceilingHit) {
          m.x = hop.safeX; m.y = hop.safeY;
          finishManualVault(m, hop, hop.safeGroundY);
          return motion;
        }
        hop.blocked = true; mountCurrentSpeedPxS = 0; // A real obstruction, not a scripted endpoint, removes horizontal velocity.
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
    if (!hop) return false;
    hop.elapsed = Math.min(hop.duration, hop.elapsed + dt);
    const t = hop.elapsed / hop.duration;
    const eased = t * t * (3 - 2 * t);
    if (hop.overRock) {
      m.x = hop.x + (hop.endX - hop.x) * eased;
      m.y = hop.y + (hop.endY - hop.y) * eased;
    } // Ordinary jumps leave horizontal travel to the normal riding movement and collision path.
    m._banditLungeHopCurrent = hop.height * Math.sin(Math.PI * t); // Shared creature-renderer elevation used by Pounce and cliff leaps.
    if (t >= 1) { m._banditLungeHopCurrent = 0; m._mountHop = null; }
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

  // Replaces game.js's normal on-foot updateMovement while mounted.
  function updateMountedMovement(dt) {
    const m = mountRideEntity;
    if (!m) { mountRideState = 'none'; return; }
    const currentArea = deps.getCurrentArea();
    if (!mountAllowedInArea(currentArea)) {
      resetMountVaultPose(m);
      m._mountHop = null; m._banditLungeHopCurrent = 0; // Match updateMountRide's indoor-dismissal cleanup.
      deps.despawnCreature(m);
      deps.companionObjects.delete(m);
      mountRideState = 'none'; mountRideEntity = null;
      return;
    }
    if (m.areaId !== currentArea) relocateMountForAreaChange(m);
    if (releaseProneMountedPair(m)) return;
    if (updateMountedFootholds(m, dt)) return;

    const rs = window.ResourceSystem; // The carrier collision owner consumes a single composed rider+mount vector.
    const keyboardVector = deps.getKeyboardVector();
    const usingKeyboard = keyboardVector.active;
    let ix = usingKeyboard ? keyboardVector.x : deps.input.x;
    let iy = usingKeyboard ? keyboardVector.y : deps.input.y;
    const backReins = iy > 0.2 && iy >= Math.abs(ix); // Raw S/downward stick, before camera or affliction transforms.
    const forwardReins = iy < 0 && Math.abs(ix) <= -iy * MOUNT_FORWARD_SECTOR_SLOPE; // W or the north octant only; the existing input-strength threshold gates actual steering.
    const ignoredForwardDiagonal = !usingKeyboard && iy < 0 && !forwardReins && Math.abs(ix) > -iy * MOUNT_FORWARD_SECTOR_SLOPE && -iy >= Math.abs(ix) * MOUNT_FORWARD_SECTOR_SLOPE; // NW/NE act like released reins, not a steering or throttle command.
    if (ignoredForwardDiagonal) { ix = 0; iy = 0; }
    const reverse = window.RangedWeapons?.movementDirectionMultiplier?.(deps.player) ?? 1;
    ix *= reverse; iy *= reverse;
    const inputLen = Math.hypot(ix, iy);
    let inputStrength = 0;
    if (inputLen > 0.001) {
      inputStrength = usingKeyboard ? 1 : deps.clamp(inputLen, 0, 1);
      ix /= inputLen; iy /= inputLen;
    }

    // Straight forward deliberately aligns the intended heading to the camera; free-look alone never steers.
    // Shoulder-camera left/right still rotate the intended heading, with obstacle pathing owning the body turn.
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
    const alignForward = forwardReins && inputStrength > 0.01 && iy < 0 && Math.abs(ix) <= -iy * MOUNT_FORWARD_SECTOR_SLOPE; // Respect movement-direction afflictions rather than overriding their transformed input.
    let cameraAligned = false; // True only when a valid camera bearing is actually committed this tick.
    if (!relativeReins && !alignForward) { deps.player.inputX = ix; deps.player.inputY = iy; } // Camera-aligned reins publish world-space intent below.
    deps.player.inputStrength = inputStrength;

    const topSpeed = mountedTopSpeedPxS(); // Player run ×1.1, then training; wheat and combat multipliers are applied below.
    const stepStartX = m.x, stepStartY = m.y;
    ridingDebug.orbitActive = false; // Reset the frame's steering diagnostic even when manual braking bypasses target pursuit.
    ridingDebug.steeringOwner = 'neutral'; // Mobile diagnostic: stopped, reins, autonomous navigation, ranged orbit, or vault.
    const braking = backReins || (!relativeReins && !alignForward && inputStrength > 0.01 && Math.cos(mountAngle) * ix + Math.sin(mountAngle) * iy < -0.72);
    if (braking) mountCruiseEnabled = false; // A brake command remains effective after the input is released.
    else if (inputStrength > 0.01 || mountBoostS > 0) mountCruiseEnabled = true;
    if (braking) {
      if (ridingDebug.hadSteeringIntent) window.GroundObstacleAvoidance?.reset('mounted'); // Clear once on disengagement, not every held brake frame.
      ridingDebug.hadSteeringIntent = false;
      mountCruiseHeading = mountAngle; // A new ride begins from the stopped animal's actual bearing.
      mountBoostS = 0; // Cancel wheat thrust; releasing the brake cannot restart it.
    }
    const boosting = mountBoostS > 0;
    const throttle = !braking && mountCruiseEnabled; // Released reins maintain ordinary cruise; no constant stick input required.
    // A brake tap stays latched through both ground movement and committed flights.
    // Drain stored ground momentum exactly once per tick, even after release.
    if (!throttle) mountCurrentSpeedPxS = mountBrakeSpeed(mountCurrentSpeedPxS, dt);
    const desiredSpeed = throttle ? Math.max(boosting ? mountedWheatPeakSpeedPxS(topSpeed) : topSpeed,
      topSpeed * (mountedCombatBoostS > 0 ? mountedCombatBoostMultiplier : 0),
      topSpeed * mountedWindupMultiplier) : 0; // Wheat/combat bonuses decay gently to cruise, never to an unwanted stop.
    const flight = m._mountHop; // Capture the height datum before the hop advances or clears.
    m._mountVaultMotionFrame = !!flight?.manual; // Include touchdown until the next ordinary movement sample.
    if (!flight?.manual) m._mountVaultLandingY = null; // A later ground movement tick must not reuse an older landing height.
    const fromY = flight?.manual ? flight.feetY : (m._banditLungeHopCurrent || 0);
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
      mountCurrentSpeedPxS = mountGroundSpeed(mountCurrentSpeedPxS, desiredSpeed, topSpeed, boosting,
        topSpeed * Math.max(1, mountedCombatBoostS > 0 ? mountedCombatBoostMultiplier : 0, mountedWindupMultiplier), dt,
        boosting ? (Number(mountedTrainingModifiers().acceleration) || 1) : 1);
      mountRockScanS -= dt;
      const scanRocks = !m._mountHop && mountRockScanS <= 0 && mountCurrentSpeedPxS > Math.max(5, topSpeed * 0.2); // No idle scans or unsolicited hops from rest.
      if (scanRocks) mountRockScanS = MOUNT_ROCK_SCAN_INTERVAL_S;
      const rockPlan = scanRocks ? planMountHop(m, currentArea) : null;
      const autoHopped = !!rockPlan && beginMountHop(m, rockPlan, true);
      const orbit = !m._mountHop?.overRock && inputStrength <= 0.01 && mountCurrentSpeedPxS > 5 ? mountedRangedOrbit(m, dt) : null; // Optional ranged auto-target steers existing motion only.
      ridingDebug.orbitActive = !!orbit; // Cached target existence alone does not mean the mount is currently auto-steering.
      const manualSteering = inputStrength > 0.01; // Only an intentional direction can rewrite the persistent route bearing.
      const turnRate = mountTurnRate(mountCurrentSpeedPxS, topSpeed);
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
      if (!m._mountHop?.overRock) {
        ridingDebug.hadSteeringIntent = true;
        ridingDebug.steeringOwner = manualSteering ? 'reins' : orbit ? 'ranged-orbit' : 'autonomous';
        const steerX = orbit?.x ?? Math.cos(mountCruiseHeading);
        const steerY = orbit?.y ?? Math.sin(mountCruiseHeading);
        // The existing planner throttles scans/replans; feed it the requested bearing, not its own detour output.
        const assisted = autoHopped ? null : window.GroundObstacleAvoidance?.steer('mounted', currentArea, m.x, m.y, steerX, steerY, deps.TILE, deps.canPlayerOccupy, dt);
        const desiredAngle = Math.atan2(assisted?.y ?? steerY, assisted?.x ?? steerX);
        mountAngle = mountTurnHeading(mountAngle, desiredAngle, turnRate, dt);
      }
    }

    if (mountAngle < -Math.PI || mountAngle > Math.PI) mountAngle = deps.angleDiff(mountAngle, 0); // Bound accumulated turns so repeated circles cannot make angle wrapping progressively more expensive.
    if (relativeReins || alignForward) { deps.player.inputX = inputStrength > .001 ? Math.cos(mountCruiseHeading) : 0; deps.player.inputY = inputStrength > .001 ? Math.sin(mountCruiseHeading) : 0; } // World-space intent, as world-axis reins publish.
    const crossingRocks = !!m._mountHop?.overRock; // Capture before the hop is cleared at landing; don't move twice on that frame.
    const airborneTravel = !!m._mountHop; // Capture flight before the landing tick clears it; the native hop owns height.
    if (!manualHop) updateMountHop(m, dt);
    const windy = !!rs?.hasWindblown?.(deps.player) || !!rs?.hasWindblown?.(m);
    let motion = manualHop ? updateManualVault(m, dt, rs, braking ? 0 : inputStrength) : null; // One composed, collision-tested movement owner per frame.
    if (!manualHop && !crossingRocks && (mountCurrentSpeedPxS > 0.01 || windy)) {
      const dx = Math.cos(mountAngle) * mountCurrentSpeedPxS * dt, dy = Math.sin(mountAngle) * mountCurrentSpeedPxS * dt;
      motion = windy ? rs.composeMountedMovement?.(deps.player, m, dx, dy, { reference: Math.max(topSpeed, mountCurrentSpeedPxS) * dt, dt, airborne: airborneTravel, voluntary: inputStrength > .01 && !braking }) : null;
      const desiredX = m.x + (motion?.x ?? dx);
      const desiredY = m.y + (motion?.y ?? dy);
      const minX = (window.GridTileAccessors?.getActiveMinCol?.() ?? 0) * deps.TILE + deps.PLAYER_RADIUS, maxX = deps.getActiveCols() * deps.TILE - deps.PLAYER_RADIUS;
      const minY = deps.PLAYER_RADIUS, maxY = deps.getActiveRows() * deps.TILE - deps.PLAYER_RADIUS;
      const nextX = deps.clamp(desiredX, minX, maxX), nextY = deps.clamp(desiredY, minY, maxY);
      const collisionBleedRate = mountCollisionDrag(dt);
      if (!windy) {
        // Ordinary reins cannot slide along a wall on just one axis. Accept a
        // single forward displacement, proportionally shortened at map bounds.
        const fractionX = nextX === desiredX || !dx ? 1 : deps.clamp((nextX - m.x) / dx, 0, 1);
        const fractionY = nextY === desiredY || !dy ? 1 : deps.clamp((nextY - m.y) / dy, 0, 1);
        const fraction = Math.min(fractionX, fractionY);
        const travelX = m.x + dx * fraction, travelY = m.y + dy * fraction;
        const accepted = deps.canPlayerOccupy(travelX, travelY); // One occupancy sample, including diagonal movement.
        if (accepted) { m.x = travelX; m.y = travelY; }
        if (!accepted || fraction < 1) mountCurrentSpeedPxS *= collisionBleedRate;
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
    ridingDebug.reinsRelative = relativeReins; // Preserve the actual current steering mode in Pixel Probe.
    ridingDebug.cameraAlignForward = cameraAligned; // Mobile diagnostic for the forward camera command.
    ridingDebug.ignoredForwardDiagonal = ignoredForwardDiagonal;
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
    const airborne = airborneTravel || !!m._mountHop || (m._banditLungeHopCurrent || 0) > 0; // Ground gait/footstep contacts must pause while the mount is visibly airborne.
    updateMountLocomotion(m, dt, !airborne && (windy ? movedPx / Math.max(.001, dt) : mountCurrentSpeedPxS) > 5 && movedPx > 0, airborne ? 0 : movedPx);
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

  // Ground riding laws. Player input and NPC intent are adapters to these same
  // functions; never maintain a second copy of the mounted tuning.
  const playerWheatClock = { wheat: WHEAT_MAX, recoveryS: 0, boostS: 0 }; // Scratch record for the player HUD's existing scalar state.
  const npcRideStates = new WeakMap(); // Only mounted actors allocate state, and despawned actors cannot be retained.
  const npcRideDebug = { detailedSteps: 0, coarseFrames: 0, boosts: 0, blocked: 0, lastId: null, lastSpeed: 0 }; // Pixel Probe counters, no per-frame logging.
  const NO_MOUNT_TRAINING = Object.freeze({}); // NPCs do not inherit the local player's stable perks.

  function mountBrakeSpeed(speed, dt) {
    return Math.max(0, speed - deps.DECEL * dt * 1.3);
  }

  function mountGroundSpeed(speed, desired, top, boosting, combatTarget, dt, acceleration = 1) {
    if (speed < desired) {
      const fastTarget = Math.min(desired, combatTarget);
      const fastGain = Math.min(Math.max(0, fastTarget - speed), deps.ACCEL * dt);
      speed += fastGain;
      const remainingDt = Math.max(0, dt - fastGain / Math.max(1e-6, deps.ACCEL));
      if (boosting && speed < desired && remainingDt > 0) {
        const wheatAccel = Math.min(deps.ACCEL, top * (BOOST_SPEED_RATIO - 1) / WHEAT_RAMP_S * acceleration);
        speed = Math.min(desired, speed + wheatAccel * remainingDt);
      }
    } else if (speed > desired) {
      const excess = speed - desired;
      const softBand = Math.max(1, top * MOUNT_COAST_SOFT_BAND_RATIO);
      const coastEase = 0.3 + 0.7 * deps.clamp(excess / softBand, 0, 1);
      speed = Math.max(desired, speed - deps.DECEL * dt * MOUNT_COAST_DECEL_RATIO * coastEase);
    }
    return speed;
  }

  function mountTurnRate(speed, top) {
    const ratio = top > 0 ? deps.clamp(speed / top, 0, 1) : 0;
    return MOUNT_TURN_RATE_MAX - (MOUNT_TURN_RATE_MAX - MOUNT_TURN_RATE_MIN) * ratio;
  }

  function mountTurnHeading(heading, desired, turnRate, dt) {
    return deps.angleDiff(heading + deps.clamp(deps.angleDiff(desired, heading), -turnRate * dt, turnRate * dt), 0);
  }

  function mountCollisionDrag(dt) { return Math.exp(-55 * dt); }

  function mountMomentumDamage(speedRatio, modifiers) {
    return (1 + Math.min(1.8, Math.max(0, speedRatio) * 0.65)) * (Number(modifiers?.meleeDamage) || 1);
  }

  function spendMountWheat(clock) {
    if (clock.wheat <= 0) return false;
    clock.wheat--; clock.recoveryS = 0;
    clock.boostS = Math.max(clock.boostS, BOOST_DURATION_S);
    return true;
  }

  function tickMountWheat(clock, dt) {
    clock.boostS = Math.max(0, clock.boostS - dt);
    if (clock.boostS <= 0 && clock.wheat < WHEAT_MAX) {
      clock.recoveryS += dt;
      if (clock.recoveryS >= WHEAT_RECOVER_S) {
        clock.recoveryS -= WHEAT_RECOVER_S;
        clock.wheat++;
      }
    }
  }

  function npcMountKind(species, mountSpecies) {
    return mountSpecies || (String(species || '').toLowerCase() === 'omgurku' ? 'omgurku' : null);
  }

  // Called by the existing hostile/walker tick, not a second per-frame loop.
  // A hidden actor keeps its coarse native travel; it never runs steering,
  // obstacle lookahead, or boost decisions. Reset transient momentum at LOD
  // boundaries, but retain the actor's independent spent wheat.
  function beginNpcRideFrame(actor, dt, detailed) {
    if (!actor?._npcMountedKind) return;
    let s = npcRideStates.get(actor);
    if (!detailed && !s) return; // Never allocate a riding controller for a never-observed actor.
    if (!s) {
      s = { detailed: false, heading: NaN, speed: 0, wheat: WHEAT_MAX, recoveryS: 0, boostS: 0, moved: false, area: null, dx: 0, dy: 0, top: 0 };
      npcRideStates.set(actor, s);
    }
    const area = actor.areaId ?? actor.area;
    if (!s.moved || s.detailed !== detailed || s.area !== area) {
      s.speed = 0; s.heading = NaN;
    }
    if (!detailed || s.area !== area || actor.prone || actor.knockbackT > 0) s.boostS = 0;
    s.area = area; s.detailed = detailed; s.moved = false; s.dx = 0; s.dy = 0;
    tickMountWheat(s, Math.max(0, dt));
    if (!detailed) npcRideDebug.coarseFrames++;
  }

  function npcRideDetailed(actor) { return npcRideStates.get(actor)?.detailed === true; }

  function npcMountedTopSpeed(riderRunSpeed) {
    return mountedTopSpeedPxS(Math.max(0, riderRunSpeed), null, NO_MOUNT_TRAINING);
  }

  // World-space AI intent is converted into the same ground momentum as reins.
  // The calling native mover remains the sole position/collision authority.
  // NPCs choose when to brake and spend wheat; the laws above decide how it feels.
  function npcGroundStep(actor, dx, dy, requested, top, dt, mayBoost = false) {
    const s = npcRideStates.get(actor);
    if (!s?.detailed || !Number.isFinite(dt) || dt <= 0) return null;
    const dist = Math.hypot(dx, dy);
    if (!Number.isFinite(dist) || !Number.isFinite(requested) || !Number.isFinite(top)) return null;
    s.top = top;
    const goal = dist > 0.001 ? Math.atan2(dy, dx) : s.heading;
    if (!Number.isFinite(s.heading)) s.heading = Number.isFinite(goal) ? goal : 0;
    const turn = Math.abs(deps.angleDiff(goal || 0, s.heading));
    const braking = dist <= 0.001 || requested <= 0 || top <= 0 || turn > Math.PI / 2;
    const sprint = mayBoost && requested >= top * 0.95 && top > 0;
    if (!braking && sprint && dist > top * BOOST_DURATION_S * 0.65 && turn < Math.PI / 6 && s.boostS <= 0 && spendMountWheat(s)) npcRideDebug.boosts++;
    if (braking || !sprint) s.boostS = 0;
    const boosting = s.boostS > 0;
    const cruise = Math.min(Math.max(0, requested), top);
    const desired = boosting ? mountedWheatPeakSpeedPxS(cruise) : cruise;
    s.speed = braking ? mountBrakeSpeed(s.speed, dt) : mountGroundSpeed(s.speed, desired, top, boosting, cruise, dt);
    s.heading = mountTurnHeading(s.heading, Number.isFinite(goal) ? goal : s.heading, mountTurnRate(s.speed, top), dt);
    // Waypoints are stopping targets, unlike a player's latched reins. Clamp
    // the accepted travel to the remaining distance and stop while pivoting
    // backwards so tight schedule paths cannot oscillate around a tile.
    const step = braking ? 0 : Math.min(dist, s.speed * dt);
    s.dx = Math.cos(s.heading) * step; s.dy = Math.sin(s.heading) * step;
    if (step >= dist && Math.abs(deps.angleDiff(goal, s.heading)) < 0.025) { s.dx = dx; s.dy = dy; }
    s.moved = true; // A deliberate pivot also needs its heading next tick.
    npcRideDebug.detailedSteps++; npcRideDebug.lastId = actor.id || actor.rec?.id || actor._npcMountedKind;
    return s;
  }

  function acceptNpcGroundStep(actor, actual, dt) {
    const s = npcRideStates.get(actor);
    if (!s?.detailed || !s.moved) return;
    const requested = Math.hypot(s.dx, s.dy);
    if (actual + 0.001 < requested) { s.speed *= mountCollisionDrag(dt); npcRideDebug.blocked++; }
    npcRideDebug.lastSpeed = dt > 0 ? actual / dt : 0;
  }

  function npcMountedDamageMultiplier(actor) {
    const s = npcRideStates.get(actor);
    if (!s?.detailed) return 1;
    return mountMomentumDamage(Math.hypot(Number(actor.vx) || 0, Number(actor.vy) || 0) / Math.max(1, s.top), NO_MOUNT_TRAINING);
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
    npcMountKind, beginNpcRideFrame, npcRideDetailed, npcMountedTopSpeed, npcGroundStep, acceptNpcGroundStep, npcMountedDamageMultiplier,
    startMountedFootholds, clearNpcCliffPose, syncCliffCreaturePose, syncWalkerCliffPose,
    get npcRideDebug() { return { ...npcRideDebug }; },
    toggleMount,
    updateMountRide,
    updateMountedMovement,
    pinMountedRiderMesh,
    get rideState() { return mountRideState; },
    get rideEntity() { return mountRideEntity; },
    get heading() { return mountAngle; },
    get intendedHeading() { return mountCruiseHeading; }, // Where the mount is trying to go; the camera follows this, never the detouring body.
    consumeHeadingRebase() { const rebased = mountHeadingRebased; mountHeadingRebased = false; return rebased; }, // One-shot: true once after an intent snap the camera already matches.
    get renderSync() { return { ...mountRenderSync }; },
    get footstepDebug() { return { ...mountFootstepDebug }; },
    mountedTopSpeedPxS,
    mountedWheatPeakSpeedPxS,
    get ridingDebug() { return { ...ridingDebug, cruiseEnabled: mountRideState === 'mounted' && mountCruiseEnabled, cruiseHeadingDeg: mountCruiseHeading * 180 / Math.PI, headingDeg: mountAngle * 180 / Math.PI, travelHeadingDeg: mountRideEntity && (mountRideEntity.vx || mountRideEntity.vy) ? Math.atan2(mountRideEntity.vy, mountRideEntity.vx) * 180 / Math.PI : null, braking: mountRideState === 'mounted' && !!ridingDebug.braking, throttle: mountRideState === 'mounted' && !!ridingDebug.throttle, movement: window.ResourceSystem?.movementDebug?.(deps?.player) || null, carrierMovement: mountRideEntity ? window.ResourceSystem?.movementDebug?.(mountRideEntity) || null : null, playerRunSpeedPxS: currentPlayerRunningSpeedPxS(), topSpeedPxS: mountedTopSpeedPxS(), wheatPeakPxS: mountedWheatPeakSpeedPxS(), wheatRemaining, boostSeconds: mountBoostS, combatBoostSeconds: mountedCombatBoostS, combatBoostMultiplier: mountedCombatBoostMultiplier, windupOwner: mountedWindupOwner, windupSpentFraction: mountedWindupSpentFraction, windupMultiplier: mountedWindupMultiplier, meleeDamageMultiplier: mountedMeleeDamageMultiplier(), rechargeSeconds: wheatRecoveryS, cruise: mountRideState === 'mounted' && mountCruiseEnabled, vaultBodyPitchDeg: (mountRideEntity?._mountVaultPitch || 0) * 180 / Math.PI, jumping: !!mountRideEntity?._mountHop, speedPxS: mountCurrentSpeedPxS, coasting: mountRideState === 'mounted' && !!ridingDebug.coasting, orbitActive: !!ridingDebug.orbitActive, claimed: mountActionsClaimed }; },
    accelerateMount, jumpMount,
    beginMountedCombatBurst, setMountedCombatWindupBoost, clearMountedCombatWindupBoost, mountedMeleeDamageMultiplier, mountedMeleeStaminaMultiplier,
  };
})();
