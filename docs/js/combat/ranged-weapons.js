// Ranged weapon slot, load/fire actions, and projectile simulation.
(() => {
  'use strict';

  let deps = null;
  const projectiles = [];
  const playerLoaded = new Map();
  let playerAction = null;
  let lastEvent = 'idle';
  let lastHeadshot = null; // Mobile diagnostics record the last resolved actor impact.
  const HEADSHOT_MULTIPLIER = 2; // Health, knockback, ammo effects and enchantment potency.
  const PROJECTILE_COLLIDER_SCALE = .5; // Collision only; authored projectile visuals retain their original size.
  let lastAudioEvent = 'idle'; // Exposed through __rangedDebug so mobile testing can confirm cue type and chorus layer count.
  const SCATTERBOW_LOAD_CHORUS_MS = [0, 55, 110]; // Used by playRangedActionSfx() to layer the scatterbow's multiple loading mechanisms.
  const SCATTERBOW_FIRE_CHORUS_MS = [0, 28, 56, 84, 112, 140]; // Used by playRangedActionSfx() to stagger one shot sound per scatterbow projectile.
  const MAX_FIRE_TRIGGER_TO_PROJECTILE_S = 0.012; // Bounds the release-to-spawn lag for loaded shots and post-charge throws, without changing reload/charge/recovery.
  const PROJECTILE_PERP_DEAD_DEG = 15; // Used only by projectile PNG facing so arrows turn within tighter windows than animals.
  const PROJECTILE_PERP_DEAD_RAD = THREE.MathUtils.degToRad(PROJECTILE_PERP_DEAD_DEG); // Passed to the shared animal deadzone helpers.
  const DEFAULT_PROJECTILE_SPEED_MULTIPLIER = 1.15; // Backward-compatible default for ranged definitions that have not authored their own per-weapon flight-speed multiplier.
  const DEFAULT_PROJECTILE_EMBED_PERSIST_S = 10; // Embedded projectile lifetime including its normal end-of-life fade.
  const DEFAULT_PROJECTILE_EMBED_FADE_S = 0.65; // Short fade used both at normal expiry and when an older embedded projectile is displaced by the per-weapon cap.
  const DEFAULT_PROJECTILE_MAX_EMBEDDED = 3; // Default visible embedded projectile cap per owner + weapon key.
  // Global ranged balance, for players and enemies alike. Authored weapon numbers stay as they are;
  // other ranged attacks (creature spit, spell bolts) read these through window.RangedWeapons.
  const RANGED_POWER_SCALE = 0.5; // Damage (and the Footing damage derived from it), knockback and affliction buildup.
  const RANGED_STAMINA_SCALE = 0.5; // Fire and held-throw Stamina. Reload is set by its own fraction below.
  const DEFAULT_RANGED_LOAD_STAMINA_FRACTION = 0.75; // A full reload spends enough effective Stamina to put a rested target under Exhaust Cutter's 30% threshold.
  const HELD_CHARGE_MIN_READY_POSE = 0.48; // Matches Charged Breaker's minimum ready pose for the shared cumulative charge-cost curve.
  const HELD_CHARGE_COST_MIN = 24; // Matches Charged Breaker's cost at the first releasable pose when its live helper is unavailable.
  const HELD_CHARGE_COST_MAX = 54; // Matches Charged Breaker's full-pose charge cost when its live helper is unavailable.
  const RANGED_LOAD_REGEN_BLOCK_SOURCE = 'ranged-weapon-load'; // Keeps the reloader's newly depleted Stamina low throughout the vulnerable loading animation.
  const FISHING_MACE_SPIN_RATE_DEG_FALLBACK = 9720; // Used only before Fishing is available; matches Fishing.projectileVisuals.maceSpinRateDeg exactly.
  // Reused across calls instead of allocated fresh each time — projectileHit
  // runs every frame for every live projectile until it hits something or
  // outranges, and every downstream consumer (segmentHitboxInterval,
  // NearbyVolumeCollision.segmentHit) only reads start/end's x/y/z, never
  // retains the object itself, so nothing here needs to survive past one call.
  const _projectileHitStart = new THREE.Vector3();
  const _projectileHitEnd = new THREE.Vector3();
  const _projectileCameraWorld = new THREE.Vector3();
  const _projectileCameraDir = new THREE.Vector3();
  const _projectileLocalCameraDir = new THREE.Vector3();
  const _projectileFlightDir = new THREE.Vector3();
  const _projectileFaceNormal = new THREE.Vector3();
  const _projectileFrameRight = new THREE.Vector3();
  const _projectileWorldUp = new THREE.Vector3(0, 1, 0);
  const _projectileBasisMatrix = new THREE.Matrix4();
  const _projectileInverseQuaternion = new THREE.Quaternion();
  const _projectileCurrentFlightDir = new THREE.Vector3(); // Reused to bend a projectile's launch-frame visual along an authored downward arc without camera steering.
  const _projectileTrajectoryDeltaQuaternion = new THREE.Quaternion(); // World-space delta from launch direction to current curved-flight direction.
  const _projectileLocalPlaneZ = new THREE.Vector3(0, 0, 1); // Local sprite-plane normal: held Tool End Flip and projectileBasisDeg are both visible in-plane rotations around this axis.
  const _projectileFallbackEndFlipQuaternion = new THREE.Quaternion().setFromAxisAngle(_projectileLocalPlaneZ, Math.PI); // Unsampled throws reproduce the same visible tip↔handle reversal as the held PNG plane.
  const _projectileBasisQuaternion = new THREE.Quaternion(); // Reused when applying projectileBasisDeg without allocating a quaternion per shot.
  const _enemySightRaycaster = new THREE.Raycaster(); // Reuses real scene-geometry ray tests for NPC perception without allocating a raycaster per hostile.
  const _enemySightDirection = new THREE.Vector3(); // Reused normalized observer-to-target ray direction.
  const _enemySightHits = []; // Reused ray hit list; the nearest opaque scene mesh is enough to block perception.
  const PROJECTILE_TRAIL_MAX_LANES = 4; // Mirrors the melee trail's readable multi-affliction lane limit.
  const SPECIAL_AMMO_MAX = 8; // Shared character resource cap displayed by the ranged loadout and ammo arch.
  const SPECIAL_AMMO_LOOT_CHANCE = 0.72; // High per-corpse chance requested for creatures and bandits.
  const SHRAPNEL_DURATION_MS = 5000; // Movement-powered Shrapnel debuff lifetime.
  const DISORIENT_DURATION_MS = 3000; // Concussive reversed-movement debuff lifetime.
  const HITBOX_MIN_DEPTH_TILES = 0.18; // Prevents very narrow portrait data from collapsing the actor's 3D target volume.
  const AIM_EPSILON = 1e-6; // Shared tolerance for normalized shot rays and slab intersection math.
  const ACTOR_HITBOX_CACHE_MS = 16; // Reuses portrait-derived hitboxes across all projectile/reticle work in the same rendered frame.
  const BANDIT_LOS_CACHE_MS = 80; // LOS only needs tactical responsiveness, not a full scene query every render frame for every loaded bandit.
  const BANDIT_LOS_STRAFE_TILES = 1.25; // Side-step target used after loading when an ally or obstacle blocks the shot.
  const BANDIT_LOS_TERRAIN_STEP_TILES = 0.75; // Coarse tile-only LOS sampling; precise render geometry is intentionally never consulted.
  const WOULD_HIT_CACHE_MS = 50; // HUD prediction at 20 Hz is visually immediate while removing redundant per-frame collision work.
  // A shot doesn't vanish at its tuned rangeTiles: it keeps flying with
  // reduced damage/knockback until rangeTiles * this multiplier. Ranged NPCs
  // use that full travel envelope as their stand-ground attack radius, while
  // the HUD and ordinary weapon-range checks retain the authored base range.
  const RANGE_FALLOFF_DISTANCE_MULTIPLIER = 1.6;
  const RANGE_FALLOFF_MIN_FRACTION = 0.15; // Damage/knockback floor at the true despawn distance — never fully free damage, but a spent arrow still stings.
  const actorHitboxCache = new WeakMap(); // Used by actorHitbox() to share one computed portrait volume across same-frame callers.
  const opaqueSpriteBoundsCache = new WeakMap(); // Alpha-scanned once per loaded sprite image; shared by cloned thrown-weapon textures.
  const thrownRadiusByDefinition = new WeakMap(); // Keeps NPC LOS and player reticle clearance consistent with the last decoded opaque hitbox.
  let actorHitboxBuilds = 0; // Mobile diagnostics compare actual portrait-volume builds with reused frame entries.
  let actorHitboxReuses = 0; // Counts avoided matrix/geometry work across reticle, melee and hostile LOS callers.
  let wouldHitCacheAt = -Infinity;
  let wouldHitCacheValue = false;
  let wouldHitCacheKey = null; // Prevents a torch from reusing the previous equipped weapon's hit color.
  let wouldHitCacheArea = null; // Area changes must not inherit a hit color from a different scene.
  let projectileSerial = 0; // Monotonic launch order used only to choose the oldest embedded copy when a per-weapon visual cap is exceeded.
  let lastTerrainImpact = null; // Recent blocked projectile and its world-space height; displayed in mobile ranged diagnostics.
  let lastTorchThrow = null; // Mobile Pixel Probe can inspect the actual camera-ray direction, launch pose, and flight artwork size.
  let friendlyFireHits = 0;
  let losRepositions = 0;
  let wouldHitCacheHits = 0;

  const BASIC_AMMO_EFFECTS = Object.freeze([
    { id: 'bleedingHealth', label: 'Bleeding Health', desc: 'Each bolt applies a small amount of Bleeding Health.', afflictionId: 'bleedingHealth' },
    { id: 'woundedStamina', label: 'Wounded Stamina', desc: 'Each bolt applies a small amount of Wounded Stamina.', afflictionId: 'woundedStamina' },
    { id: 'congealedHealth', label: 'Congealed Health', desc: 'Each bolt applies a small amount of Congealed Health.', afflictionId: 'congealedHealth' },
    { id: 'infectedStamina', label: 'Infected Stamina', desc: 'Each bolt applies a small amount of Infected Stamina.', afflictionId: 'infectedStamina' },
    { id: 'windedStamina', label: 'Winded Stamina', desc: 'Each bolt applies a small amount of Winded Stamina.', afflictionId: 'windedStamina' },
    { id: 'bruisedHealth', label: 'Bruised Health', desc: 'Each bolt applies a small amount of Bruised Health.', afflictionId: 'bruisedHealth' },
    { id: 'shatteredStamina', label: 'Shattered Stamina', desc: 'Each bolt applies a small amount of Shattered Stamina.', afflictionId: 'shatteredStamina' },
    { id: 'poisonedHealth', label: 'Poisoned Health', desc: 'Each bolt applies a small amount of Poisoned Health.', afflictionId: 'poisonedHealth' },
    { id: 'poisonedStamina', label: 'Poisoned Stamina', desc: 'Each dart applies Poisoned Stamina.', afflictionId: 'poisonedStamina', onlyRangedType: 'blowgun' },
    { id: 'poisonedFooting', label: 'Poisoned Footing', desc: 'Each dart applies Poisoned Footing.', afflictionId: 'poisonedFooting', onlyRangedType: 'blowgun' },
    { id: 'scentMarkedHealth', label: 'Scent-marked Health', desc: 'B\'shuakauitl darts scent-mark opponents for wild animals and enemy companions to hunt; their attacks consume the mark for bonus Health damage.', afflictionId: 'scentMarkedHealth', onlyRangedType: 'blowgun' },
    { id: 'knockback', label: 'Knockback Boost', desc: 'Bolts deal 25% more knockback.', knockbackMul: 0.25 },
  ]);
  const SPECIAL_AMMO_TYPES = Object.freeze({
    shrapnel: Object.freeze({
      id: 'shrapnel', label: 'Shrapnel Ammo', icon: '🩸', requiresPouch: true,
      desc: 'For 5 seconds, the target’s own movement adds heavy Bleeding Health and Wounded Stamina.',
      trailColors: [{ id: 'bleedingHealth' }, { id: 'woundedStamina' }],
    }),
    concussive: Object.freeze({
      id: 'concussive', label: 'Concussive Ammo', icon: '💥', requiresPouch: true,
      desc: 'High knockback and Footing damage, plus 3 seconds of reversed movement.',
      knockbackMul: 2.5, footingDamageMultiplier: 2.25,
      trailColors: [{ id: 'disorient', color: 0x55ddff }, { id: 'footing', color: 0xffd45a }],
    }),
    // Timed debuffs come from ResourceSystem, so they multiply with the other sources of the same stat.
    tar: Object.freeze({
      id: 'tar', label: 'Tar Ammo', icon: '🛢️', timedDebuff: 'tarred', durationS: 5,
      desc: 'Tars the target for 5 seconds: 35% slower. Stacks on top of Sticky and Heavy.',
      trailColors: [{ id: 'tar', color: 0x6b5340 }],
    }),
    cracking: Object.freeze({
      id: 'cracking', label: 'Cracking Ammo', icon: '🪨', timedDebuff: 'cracked', durationS: 6,
      desc: 'Cracks the target’s guard for 6 seconds: 25% more Footing damage and 20% more knockback. Stacks on top of Brittle and Reeling.',
      trailColors: [{ id: 'cracked', color: 0xc9a06a }],
    }),
    // Venom: poison buildup on an accepted hit, split between a volley's projectiles.
    venom: Object.freeze({
      id: 'venom', label: 'Venom Ammo', icon: '☠️', requiresPouch: true, afflictions: Object.freeze({ poisonedHealth: 24 }),
      desc: 'Each hit builds Poisoned Health.',
      trailColors: [{ id: 'poisonedHealth' }],
    }),
    enervatingVenom: Object.freeze({
      id: 'enervatingVenom', label: 'Enervating Venom Ammo', icon: '🐍', requiresPouch: true, afflictions: Object.freeze({ poisonedStamina: 24 }),
      desc: 'Each hit builds Poisoned Stamina.',
      trailColors: [{ id: 'poisonedStamina' }],
    }),
    unbalancingVenom: Object.freeze({
      id: 'unbalancingVenom', label: 'Unbalancing Venom Ammo', icon: '🦂', requiresPouch: true, afflictions: Object.freeze({ poisonedFooting: 24 }),
      desc: 'Each hit builds Poisoned Footing.',
      trailColors: [{ id: 'poisonedFooting' }],
    }),
    triVenom: Object.freeze({
      id: 'triVenom', label: 'Tri-Venom Ammo', icon: '🧫', requiresPouch: true, afflictions: Object.freeze({ poisonedHealth: 8, poisonedStamina: 8, poisonedFooting: 8 }),
      desc: 'Each hit splits one dose of venom between Poisoned Health, Stamina and Footing.',
      trailColors: [{ id: 'poisonedHealth' }, { id: 'poisonedStamina' }, { id: 'poisonedFooting' }],
    }),
    // Shattershot: the projectile bursts where it lands and is never left wedged. Unlocked by its pouch.
    // Every burst strength stays at or below half of its Potency 1 flask's.
    blastShattershot: Object.freeze({
      id: 'blastShattershot', label: 'Blast Shattershot', icon: '💣', shatter: 'blast', requiresPouch: true,
      flaskRecipeId: 'blastingFlask', radiusTiles: 0.9,
      desc: 'Shatters on impact in a tiny blast. Thrown weapons leave nothing wedged behind. A volley shares one burst’s strength.',
      trailColors: [{ id: 'blast', color: 0xd8b783 }],
    }),
    flameShattershot: Object.freeze({
      id: 'flameShattershot', label: 'Flame Shattershot', icon: '🎇', shatter: 'groundFire', requiresPouch: true,
      flaskRecipeId: 'fireFlask', radiusTiles: 0.55, fireSeconds: 3, fireBurn: 1.25,
      desc: 'Shatters on impact into a tiny, short-lived fire patch. Thrown weapons leave nothing wedged behind.',
      trailColors: [{ id: 'fire', color: 0xff7a28 }],
    }),
  });
  const SHATTER_SFX = Object.freeze({ volumeScale: 0.5, pitch: 1.45, earshotTiles: 14 }); // The throwing-flask shatter, quieter and higher.
  const SHATTER_SFX_GAP_MS = 60; // A scatterbow volley should not stack six copies of the cue.
  let lastShatterSfxAt = -Infinity;
  let lastShatter = null; // Mobile diagnostics: the latest Shattershot burst.

  // Fire starts loaded in the forward-facing aim stance; Load starts empty in the twisted resting stance.
  // Only the neutral endpoints are paired; each action retains its own authored windup and strike.
  // Every endpoint is posterior-relative (species-pose-scaling.js projectGripPose): the trigger hand hangs from the
  // hip, x is measured outward from that hand's own shoulder, y is a fraction of hip-to-shoulder height and z is
  // forward. The stock therefore passes beside the torso on every species instead of through it. Where the body is
  // bladed and the bow lies across the chest, it is canted (roll) so its limbs stand up in front of the body rather
  // than reaching back into it. Aim is unaffected: the reticle still owns yaw and pitch.
  // All endpoints of both sets must stay posterior-relative; the two are interpolated into each other.
  const AUTHORED_FIRE_POSE = {
    neutral: { x: -0.14, y: 0.45, z: 0.08, pitch: -8, yaw: 0, bodyYaw: 0, roll: 0, scale: 1.77, posteriorRelative: true, shoulderAim: { grip: true, palmNormal: false } },
    windup:  { x: -0.06, y: 0.5, z: 0.2, pitch: -9, yaw: 86, bodyYaw: -76, roll: 60, posteriorRelative: true, shoulderAim: { grip: true, palmNormal: false } },
    strike:  { x: -0.06, y: 0.5, z: 0.2, pitch: -9, yaw: 84, bodyYaw: -109, roll: 60, posteriorRelative: true, shoulderAim: { grip: true, palmNormal: false } },
  };
  const AUTHORED_LOAD_POSE = {
    neutral: { x: -0.05, y: 0.55, z: 0.19, pitch: 16, yaw: 65, bodyYaw: -52, roll: 50, scale: 1.77, posteriorRelative: true, shoulderAim: { grip: true, palmNormal: false } },
    windup:  { x: -0.06, y: 0.1, z: 0.1, pitch: 77, yaw: 0, bodyYaw: -10, roll: 0, posteriorRelative: true, shoulderAim: { grip: true, palmNormal: false } },
    strike:  { x: -0.14, y: 0.5, z: 0.08, pitch: -11, yaw: 0, bodyYaw: 7, roll: 0, posteriorRelative: true, shoulderAim: { grip: true, palmNormal: false } },
  };
  function clonePoseSet(source) {
    return {
      neutral: { ...source.neutral, ...(source.neutral?.shoulderAim ? { shoulderAim: { ...source.neutral.shoulderAim } } : {}) },
      windup: { ...source.windup, ...(source.windup?.shoulderAim ? { shoulderAim: { ...source.windup.shoulderAim } } : {}) },
      strike: { ...source.strike, ...(source.strike?.shoulderAim ? { shoulderAim: { ...source.strike.shoulderAim } } : {}) },
    };
  }

  function mergePoseSet(base, incoming = {}) {
    return {
      neutral: { ...base.neutral, ...(incoming.neutral || {}) },
      windup: { ...base.windup, ...(incoming.windup || {}) },
      strike: { ...base.strike, ...(incoming.strike || {}) },
    };
  }

  const CONFIG = {
    torch: { // The adventuring throw uses the ordinary swept projectile/ruin-fire route, not separate physics.
      label:'Lit Torch',rangedType:'thrown',dmgType:'blunt',
      projectileSprite:'assets/toolsprites/torch.png', projectileVisualStyle:'spinningWeapon', projectileVisualWidthWorld:.5, // Same 0.5-unit held-tool plane width; the decoded PNG aspect and authored Neutral multiplier determine the full flight size.
      projectileCount:1,spreadDeg:0,damage:4,speedPxS:620,rangeTiles:7,
      heldSpin:true,heldSpinRevolutions:2.5,gripMode:'palm-parallel', // Reuse the hatchet's in-hand spin/flourish and throwing grip; flight spin is independent.
      projectileRadiusPx:8,knockbackPxS:35,projectileSpeedMultiplier:1,
      projectileDropStartTiles:3,projectileGravityWorldS2:10,
      projectileEmbedOnTerrain:false,toolEndFlip:false,
    },
    crossbow: {
      label: 'Crossbow', switchReadyOnRecovery: true, // Fire/load recovery ends in the opposite authored idle stance.
      projectileSprite: 'assets/toolsprites/arrow_long.png',
      projectileCount: 1, spreadDeg: 0, damage: 16, speedPxS: 720,
      projectileSpeedMultiplier: 1.15, projectileDropStartTiles: Infinity, projectileGravityWorldS2: 0,
      rangeTiles: 9, projectileRadiusPx: 7, knockbackPxS: 130,
      reloadDurationS: 1.04, reloadSequence: 'attack', reloadWindupFrac: 0.55, reloadStrikeFrac: 0.56, reloadHoldFrac: 0.692,
      fireDurationS: 1.04, fireSequence: 'attack', fireWindupFrac: 0.05, fireAtFrac: 0.08, fireHoldFrac: 0.17,
      staminaCost: 10, loadStaminaFraction: DEFAULT_RANGED_LOAD_STAMINA_FRACTION,
      firePose: clonePoseSet(AUTHORED_FIRE_POSE),
      loadPose: clonePoseSet(AUTHORED_LOAD_POSE),
    },
    scatterbow: {
      label: 'Scatterbow', switchReadyOnRecovery: true, // Uses the same paired ready/empty stance convention.
      projectileSprite: 'assets/toolsprites/arrow_short.png',
      projectileCount: 6, spreadDeg: 28, damage: 5, speedPxS: 650,
      projectileSpeedMultiplier: 1.15, projectileDropStartTiles: Infinity, projectileGravityWorldS2: 0,
      rangeTiles: 6.5, projectileRadiusPx: 4, knockbackPxS: 55,
      reloadDurationS: 1.04, reloadSequence: 'attack', reloadWindupFrac: 0.55, reloadStrikeFrac: 0.56, reloadHoldFrac: 0.692,
      fireDurationS: 1.04, fireSequence: 'attack', fireWindupFrac: 0.05, fireAtFrac: 0.08, fireHoldFrac: 0.17,
      staminaCost: 14, loadStaminaFraction: DEFAULT_RANGED_LOAD_STAMINA_FRACTION,
      firePose: clonePoseSet(AUTHORED_FIRE_POSE),
      loadPose: clonePoseSet(AUTHORED_LOAD_POSE),
    },
  };

  function init(injectedDeps) {
    deps = injectedDeps;
    window.InteractionTargeting?.configureGeometry({
      getRay: () => typeof deps?.getPlayerInteractionRay === 'function' ? deps.getPlayerInteractionRay() : deps?.getPlayerAimRay?.(),
      focusBoxes: focusBoxCandidates, focusedHostile, sightClear: interactionSightClear,
    }); // Register existing world collision and actor geometry, without making interaction target discovery a combat action.
    wouldHitCacheAt = -Infinity; wouldHitCacheKey = null; wouldHitCacheArea = null;
    ensureAmmoState();
    // Sticky and Disorient come from the existing ranged-ammo state; this
    // provider displays both without introducing a second status-effect owner.
    window.EffectBuffBar?.registerProvider?.('rangedImpact', () => actorDebuffEntries(deps?.player));
    deps.debugLog?.('Ranged update: shared Attack/Headshot mastery, accepted-hit statuses and HEADSHOT!!! callouts; blowgun retains both affliction pools.');
  }

  function actorDebuffEntries(actor) {
    const state = actor?._rangedAmmoDebuffs;
    if (!state) return [];
    const now = performance.now(); // Shared monotonic clock for status countdowns and movement effects.
    const entries = []; // Shared player and selected-enemy HUD entries.
    const durationS = (key, fallback) => Math.max(.001, (Number(state[key + 'DurationMs']) || fallback) / 1000); // Legacy states retain the authored default.
    if (state.shrapnelUntil > now) entries.push({
      key:'shrapnel',label:'Shrapnel',icon:SPECIAL_AMMO_TYPES.shrapnel.icon,kind:'bane',
      sourceLabel:'Shrapnel Ammo',description:SPECIAL_AMMO_TYPES.shrapnel.desc,timeBasis:'real',
      durationS:durationS('shrapnel', SHRAPNEL_DURATION_MS),remainingS:(state.shrapnelUntil-now)/1000,
    });
    if (state.stickyUntil > now) entries.push({
      key:'sticky',label:'Sticky · 20% movement speed',icon:'🍈',kind:'bane',
      sourceLabel:'Soursap Fruit',description:'Movement speed is reduced to 20% while sticky.',timeBasis:'real',durationS:durationS('sticky', 2200),remainingS:(state.stickyUntil-now)/1000,
    });
    if (state.disorientUntil > now) entries.push({
      key:'disorient',label:'Disoriented · reversed movement',icon:'💫',kind:'bane',
      sourceLabel:'Concussive impact',description:'Movement controls are reversed while disoriented.',timeBasis:'real',durationS:durationS('disorient', DISORIENT_DURATION_MS),
      remainingS:(state.disorientUntil-now)/1000,
    });
    return entries;
  }

  function gear() { return window.CombatTutorial?.loanAmmo?.() || deps?.getGearInventory?.() || null; }
  // Shrapnel and Concussive used to be given to everyone; they are pouch finds now. Runs once per character,
  // so a pouch opened afterwards sticks. A tutorial's loaned kit is left alone.
  function revokeFormerFreeAmmo(g) {
    if (g.specialAmmoPouchMigrated || window.CombatTutorial?.loanAmmo?.()) return;
    g.specialAmmoPouchMigrated = true;
    const removed = ['shrapnel', 'concussive'];
    g.unlockedSpecialAmmo = g.unlockedSpecialAmmo.filter(id => !removed.includes(id));
    const freeSlots = { 2: 'tar', 4: 'cracking' };
    for (const loadout of Object.values(g.rangedAmmoLoadouts)) {
      for (const rank of [2, 4]) if (removed.includes(loadout?.specialSlots?.[rank])) loadout.specialSlots[rank] = freeSlots[rank];
      if (removed.includes(loadout?.activeAmmo)) loadout.activeAmmo = 'basic';
    }
  }

  function ensureAmmoState() {
    const g = gear();
    if (!g) return null;
    g.specialAmmo = Math.max(0, Math.min(SPECIAL_AMMO_MAX, Math.floor(Number(g.specialAmmo) || 0)));
    if (!g.rangedAmmoLoadouts || typeof g.rangedAmmoLoadouts !== 'object') g.rangedAmmoLoadouts = {};
    if (!Array.isArray(g.unlockedSpecialAmmo)) g.unlockedSpecialAmmo = [];
    revokeFormerFreeAmmo(g);
    for (const [id, def] of Object.entries(SPECIAL_AMMO_TYPES)) if (!def.requiresPouch && !g.unlockedSpecialAmmo.includes(id)) g.unlockedSpecialAmmo.push(id);
    return g;
  }

  function defaultAmmoLoadout() {
    return { basicEffects: { 1: null, 3: null, 5: null }, specialSlots: { 2: 'tar', 4: 'cracking' }, activeAmmo: 'basic' };
  }

  function ammoLoadout(itemKey) {
    const g = ensureAmmoState();
    if (!g || !itemKey) return defaultAmmoLoadout();
    const current = g.rangedAmmoLoadouts[itemKey];
    if (!current || typeof current !== 'object') g.rangedAmmoLoadouts[itemKey] = defaultAmmoLoadout();
    const out = g.rangedAmmoLoadouts[itemKey];
    out.basicEffects = { 1: null, 3: null, 5: null, ...(out.basicEffects || {}) };
    out.specialSlots = { 2: 'tar', 4: 'cracking', ...(out.specialSlots || {}) };
    if (typeof out.activeAmmo !== 'string') out.activeAmmo = 'basic';
    return out;
  }

  function rangedMastery(itemKey) { return Math.max(0, Math.min(5, Number(window.CombatTutorial?.loanRangedMastery?.() ?? deps?.toolMasteryLevel?.(itemKey)) || 0)); }
  function notifyAmmoChanged() {
    deps?.saveGearInventory?.();
    deps?.refreshActionBar?.();
    document.dispatchEvent(new CustomEvent('hobunji-ranged-ammo-change'));
  }

  function setBasicEffect(itemKey, rank, effectId) {
    if (![1, 3, 5].includes(Number(rank)) || rangedMastery(itemKey) < Number(rank)) return false;
    if (!BASIC_AMMO_EFFECTS.some(effect => effect.id === effectId && (!effect.onlyRangedType || defFor(itemKey)?.rangedType === effect.onlyRangedType))) return false;
    ammoLoadout(itemKey).basicEffects[rank] = effectId;
    notifyAmmoChanged();
    return true;
  }

  function setSpecialSlot(itemKey, rank, ammoId) {
    if (![2, 4].includes(Number(rank)) || rangedMastery(itemKey) < Number(rank)) return false;
    const g = ensureAmmoState();
    if (!SPECIAL_AMMO_TYPES[ammoId] || !g?.unlockedSpecialAmmo.includes(ammoId)) return false;
    ammoLoadout(itemKey).specialSlots[rank] = ammoId;
    notifyAmmoChanged();
    return true;
  }

  function isSpecialAmmoUnlocked(ammoId) { return !!ensureAmmoState()?.unlockedSpecialAmmo.includes(ammoId); }
  function unlockSpecialAmmo(ammoId) { // Permanent per-character unlock, used by the ammo pouches.
    const g = ensureAmmoState();
    // A tutorial loan is a throwaway kit; unlocking into it would lose the pouch.
    if (!g || window.CombatTutorial?.loanAmmo?.() || !SPECIAL_AMMO_TYPES[ammoId] || g.unlockedSpecialAmmo.includes(ammoId)) return false;
    g.unlockedSpecialAmmo.push(ammoId);
    notifyAmmoChanged();
    return true;
  }

  function specialAmmoCount() { return ensureAmmoState()?.specialAmmo || 0; }
  function grantSpecialAmmo(amount = 1, announce = false) {
    const g = ensureAmmoState();
    if (!g) return 0;
    const before = g.specialAmmo;
    g.specialAmmo = Math.min(SPECIAL_AMMO_MAX, before + Math.max(0, Math.floor(Number(amount) || 0)));
    const gained = g.specialAmmo - before;
    if (gained) {
      notifyAmmoChanged();
      if (announce) deps?.showToast?.(`Found ${gained} Special Ammo (${g.specialAmmo}/${SPECIAL_AMMO_MAX}).`, true);
    }
    return gained;
  }

  function rollSpecialAmmoLoot() {
    if (specialAmmoCount() >= SPECIAL_AMMO_MAX || (deps?.random?.() ?? Math.random()) >= SPECIAL_AMMO_LOOT_CHANCE) return 0;
    return grantSpecialAmmo(1, false);
  }

  function ammoChoices(itemKey = deps?.getEquippedRangedKey?.()) {
    const loadout = ammoLoadout(itemKey);
    const mastery = rangedMastery(itemKey);
    const choices = [{ id: 'basic', label: 'Basic Ammo', icon: '🏹', available: true }];
    const seen = new Set();
    for (const rank of [2, 4]) {
      const ammoId = loadout.specialSlots[rank];
      if (mastery < rank || !SPECIAL_AMMO_TYPES[ammoId] || seen.has(ammoId)) continue;
      seen.add(ammoId);
      const def = SPECIAL_AMMO_TYPES[ammoId];
      choices.push({ id: ammoId, label: def.label, icon: def.icon, available: specialAmmoCount() > 0 });
    }
    return choices;
  }

  function activeAmmoId(itemKey = deps?.getEquippedRangedKey?.()) {
    const selected = ammoLoadout(itemKey).activeAmmo;
    const choice = ammoChoices(itemKey).find(entry => entry.id === selected && entry.available);
    return choice?.id || 'basic';
  }

  function setActiveAmmo(itemKey, ammoId) {
    const choice = ammoChoices(itemKey).find(entry => entry.id === ammoId && entry.available);
    if (!choice) return false;
    ammoLoadout(itemKey).activeAmmo = choice.id;
    notifyAmmoChanged();
    lastEvent = `player:${itemKey}:ammo-${choice.id}`;
    return true;
  }

  function cycleAmmo(itemKey = deps?.getEquippedRangedKey?.(), direction = 1) {
    const available = ammoChoices(itemKey).filter(entry => entry.available);
    if (!available.length) return 'basic';
    const index = Math.max(0, available.findIndex(entry => entry.id === activeAmmoId(itemKey)));
    const next = available[(index + Math.sign(direction || 1) + available.length) % available.length];
    setActiveAmmo(itemKey, next.id);
    return next.id;
  }

  function ammoActionLabel(itemKey = deps?.getEquippedRangedKey?.()) {
    const choice = ammoChoices(itemKey).find(entry => entry.id === activeAmmoId(itemKey));
    return `${choice?.label || 'Basic Ammo'}${choice?.id === 'basic' ? '' : ` (${specialAmmoCount()}/${SPECIAL_AMMO_MAX})`}`;
  }

  function playerAmmoPayload(itemKey) {
    const loadout = ammoLoadout(itemKey);
    const ammoId = activeAmmoId(itemKey);
    const progression = window.CombatProgression;
    // Snapshot once per volley, not per projectile frame or target. The
    // headshot package is only consumed after the swept hit classifies a head.
    const attackMastery = progression?.getRangedEffects?.(itemKey, 'rangedAttack');
    const headshotMastery = progression?.getRangedEffects?.(itemKey, 'rangedHeadshot');
    const hasAttackMastery = !!attackMastery;
    const scale = Number(defFor(itemKey)?.basicAfflictionScale) || 1; // Retain the blowgun's authored affliction-heavy identity.
    const afflictionBonusesFor = effects => Object.fromEntries(Object.entries(effects || {}).map(([id, amount]) => [id, amount * scale]));
    const attackAfflictions = afflictionBonusesFor(attackMastery?.afflictions);
    const masteryPayload = {
      masteryDamageMultiplier: Math.max(0, 1 + (attackMastery?.stats?.damageMul || 0)), // Scalar used only on impact.
      headshotMastery: headshotMastery && { ...headshotMastery, quickBonusAfflictions: afflictionBonusesFor(headshotMastery.quickBonusAfflictions) },
    };
    if (ammoId !== 'basic') {
      const special = SPECIAL_AMMO_TYPES[ammoId];
      return { ...masteryPayload, ammoId, specialAmmoId: ammoId, afflictionBonuses: attackAfflictions, knockbackMul: (special.knockbackMul || 1) * Math.max(0, 1 + (attackMastery?.stats?.knockbackMul || 0)), footingDamageMultiplier: special.footingDamageMultiplier || 0, trailColors: special.trailColors };
    }
    // Older saved free ammo choices remain effective until the new Attack
    // track is first selected; they never stack with that track.
    if (hasAttackMastery) return { ...masteryPayload, ammoId: 'basic', afflictionBonuses: attackAfflictions, knockbackMul: Math.max(0, 1 + (attackMastery?.stats?.knockbackMul || 0)), footingDamageMultiplier: 0 };
    const afflictionBonuses = {};
    let knockbackMul = 1;
    const mastery = rangedMastery(itemKey);
    const es = window.EnchantmentSystem; // Independent ranged Immundanity reduces mastery bonuses, not the physical weapon's melee bonuses.
    const masteryPower = es?.rangedKey ? es.getMasteryPowerMultiplier?.(es.rangedKey(itemKey)) ?? 1 : 1;
    for (const rank of [1, 3, 5]) {
      if (mastery < rank) continue;
      const effect = BASIC_AMMO_EFFECTS.find(entry => entry.id === loadout.basicEffects[rank]);
      if (effect?.afflictionId && (!effect.onlyRangedType || defFor(itemKey)?.rangedType === effect.onlyRangedType)) afflictionBonuses[effect.afflictionId] = (afflictionBonuses[effect.afflictionId] || 0) + 0.15 * masteryPower; // Invalid old loadouts cannot leak blowgun-only scent onto other weapon types.
      knockbackMul += (effect?.knockbackMul || 0) * masteryPower;
    }
    return { ...masteryPayload, ammoId: 'basic', afflictionBonuses, knockbackMul, footingDamageMultiplier: 0 };
  }

  function consumeSpecialAmmo(payload) {
    if (!payload?.specialAmmoId) return;
    const g = ensureAmmoState();
    if (!g || g.specialAmmo <= 0) return;
    g.specialAmmo -= 1;
    if (g.specialAmmo <= 0) ammoLoadout(deps?.getEquippedRangedKey?.()).activeAmmo = 'basic';
    notifyAmmoChanged();
  }

  function applyConfig(config) {
    if (!config) return;
    for (const key of Object.keys(CONFIG)) {
      if (!config[key]) continue;
      const incoming = config[key];
      CONFIG[key] = {
        ...CONFIG[key],
        ...incoming,
        firePose: mergePoseSet(CONFIG[key].firePose, incoming.firePose),
        loadPose: mergePoseSet(CONFIG[key].loadPose, incoming.loadPose),
      };
    }
  }

  function rangedLoadStaminaCost(entity, def, itemKey = 'rangedWeapon') {
    const maxStamina = Math.max(0, Number(entity?.maxStamina) || Number(entity?.stamina) || 0); // Uses the actor's authored Stamina bar as the Exhaust Cutter threshold baseline.
    const fraction = Number.isFinite(Number(def?.loadStaminaFraction))
      ? Math.max(0, Number(def.loadStaminaFraction))
      : DEFAULT_RANGED_LOAD_STAMINA_FRACTION;
    const transaction = { actionKind: 'rangedWeaponLoad', abilityId: String(itemKey || 'rangedWeapon') }; // Uses the same transaction context for enhanced-pool availability and the actual spend.
    const enhancedCost = (window.ResourceSystem?.getEnhancedResources?.(entity, 'stamina', transaction) || [])
      .reduce((sum, entry) => sum + Math.max(0, Number(entry.amount) || 0) * Math.max(0.0001, Number(entry.def?.conversionRate) || 1), 0); // Adds all enhanced Stamina first so the ordinary bar still falls below Exhaust Cutter's threshold.
    const timedCostMultiplier = Math.max(0.01, Number(window.ResourceSystem?.timedDebuffModifier?.(entity, 'staminaCost')) || 1); // Normalizes any timed cost discount/tax through the same modifier ResourceSystem applies during payment.
    let cost = (maxStamina * fraction + enhancedCost) / timedCostMultiplier; // The enhanced pool is paid first by ResourceSystem, leaving the requested ordinary Stamina loss afterward.
    if (entity === deps?.player) {
      const alchemyMultiplier = Math.max(0.01, Number(window.AlchemySystem?.getStaminaSpendMultiplier?.()) || 1); // Compensates for player-only cost reductions so the effective loss still crosses the intended threshold.
      const reductionRank = Math.max(0, Number(window.PerkSystem?.purchasedRank?.('combat', 'reduceStaminaUse') ?? window.PerkSystem?.rank?.('combat', 'reduceStaminaUse')) || 0);
      const perkMultiplier = 1 - Math.min(0.6, reductionRank * 0.08);
      // Only purchased perks are compensated: all equipment discounts and taxes must still apply together during reload payment.
      cost /= alchemyMultiplier * perkMultiplier;
    } else {
      cost /= Math.max(0.01, entity?.def?.combatPerkModifiers?.staminaCost ?? 1); // Like the player, reloading reserves the authored threshold, even with Stamina perks.
    }
    return cost;
  }

  function spendRangedLoadStamina(entity, itemKey, def = defFor(itemKey)) {
    const cost = rangedLoadStaminaCost(entity, def, itemKey);
    if (!(cost > 0)) return null;
    return window.ResourceSystem?.spendStamina?.(entity, cost, `${def?.label || itemKey || 'Ranged weapon'} load`, {
      actionKind: 'rangedWeaponLoad', abilityId: String(itemKey || 'rangedWeapon'),
    }) || null;
  }

  function setRangedLoadRegenBlocked(entity, blocked) {
    return window.ResourceSystem?.setStaminaRegenBlocked?.(entity, RANGED_LOAD_REGEN_BLOCK_SOURCE, blocked) || false;
  }

  function chargeStaminaCostForPose(poseCharge, staminaCostMul = 1) {
    const pose = Math.max(0, Math.min(1, Number(poseCharge) || 0)); // The visible Neutral→Windup interpolation is the one progress axis shared with Charged Breaker.
    const chargedBreakerCost = window.Combat?.chargedBreakerData?.chargeCostForPose;
    const multiplier = Number(staminaCostMul); // Carries the same charged-attack progression multiplier into thrown holds.
    const costMultiplier = Number.isFinite(multiplier) ? Math.max(0, multiplier) : 1; // Preserves legitimate zero-cost modifiers.
    if (typeof chargedBreakerCost === 'function') return chargedBreakerCost(pose, costMultiplier) * RANGED_STAMINA_SCALE; // Follows the live Charged Breaker curve, at the ranged discount.
    if (pose < HELD_CHARGE_MIN_READY_POSE) return 0; // A thrown hold cannot pay before a real release is possible.
    const readyProgress = (pose - HELD_CHARGE_MIN_READY_POSE) / Math.max(1e-6, 1 - HELD_CHARGE_MIN_READY_POSE); // Interpolates only the releasable interval.
    const rawCost = HELD_CHARGE_COST_MIN + (HELD_CHARGE_COST_MAX - HELD_CHARGE_COST_MIN) * readyProgress;
    return rawCost * costMultiplier * RANGED_STAMINA_SCALE;
  }

  function paymentTotal(payment) {
    return Math.max(0, Number(payment?.enhancedPaid || 0) + Number(payment?.spent || 0) + Number(payment?.excess || 0)); // Includes ordinary, enhanced and exhaustion-debt portions exactly once.
  }

  function defFor(itemKey) { return CONFIG[itemKey] || null; }
  function engagementRangePx(itemKey) {
    const def = defFor(itemKey);
    return def && deps?.TILE ? def.rangeTiles * RANGE_FALLOFF_DISTANCE_MULTIPLIER * deps.TILE : 0;
  }
  function rangedAttackRadiusPx(entity) {
    const weaponRangePx = engagementRangePx(entity?.def?.rangedWeaponKey);
    const authoredRadiusPx = Number(entity?.def?.rangedAttackRadiusPx);
    return weaponRangePx > 0 && Number.isFinite(authoredRadiusPx) && authoredRadiusPx > 0
      ? Math.min(weaponRangePx, authoredRadiusPx) : weaponRangePx;
  }
  function poseForAction(def, kind) { return kind === 'load' ? def.loadPose : def.firePose; }
  function fireReleaseFrac(def) {
    const durationS = Number(def?.fireDurationS); // Used to convert the absolute post-trigger spawn cap into this weapon's authored animation fraction.
    if (!Number.isFinite(durationS) || durationS <= 0) return 0;
    const authoredFrac = Number(def?.fireAtFrac); // Used to retain any shorter authored release rather than imposing an extra delay.
    return Math.min(Number.isFinite(authoredFrac) ? Math.max(0, authoredFrac) : 0.08,
      MAX_FIRE_TRIGGER_TO_PROJECTILE_S / durationS);
  }
  function fireWindupFrac(def) {
    const authoredWindup = Number(def?.fireWindupFrac); // Keeps the authored pre-strike gesture only when it fits inside the new fire-to-projectile window.
    return Math.min(Number.isFinite(authoredWindup) ? Math.max(0, authoredWindup) : 0.02, fireReleaseFrac(def) * 0.5);
  }
  function isLoaded(itemKey, owner = null) {
    if (owner) return owner._rangedLoaded !== false;
    if (!playerLoaded.has(itemKey)) return defFor(itemKey)?.rangedType !== 'thrown'; // Registration defaults are lazy; explicit gameplay state always wins.
    return playerLoaded.get(itemKey);
  }

  function setLoaded(itemKey, loaded, owner = null) {
    if (owner) owner._rangedLoaded = !!loaded;
    else playerLoaded.set(itemKey, !!loaded);
    const isHeldPlayerItem = !owner && deps?.getEquippedRangedKey?.() === itemKey; // Used to keep per-item loaded-state updates from repainting another equipped ranged weapon.
    if (owner || isHeldPlayerItem) deps?.setRangedLoadedVisual?.(itemKey, !!loaded, owner);
    if (!owner) deps?.refreshActionBar?.();
    lastEvent = `${owner ? owner.id : 'player'}:${itemKey}:${loaded ? 'loaded' : 'empty'}`;
  }

  function idlePose(itemKey, owner = null) {
    const def = defFor(itemKey);
    if (!def) return null;
    return (isLoaded(itemKey, owner) ? def.firePose : def.loadPose)?.neutral || null;
  }

  const POSE_CHANNELS = ['x', 'y', 'z', 'pitch', 'yaw', 'roll', 'bodyYaw'];
  function lerpPose(a, b, amount) {
    const k = Math.max(0, Math.min(1, amount));
    const pose = { headRelative: a?.headRelative === true, posteriorRelative: a?.posteriorRelative === true }; // Preserve the pose reference frame during ranged interpolation.
    for (const key of POSE_CHANNELS) pose[key] = (a?.[key] ?? 0) + ((b?.[key] ?? 0) - (a?.[key] ?? 0)) * k;
    return pose;
  }

  function poseAtAction(def, kind, progress, gripToolKey=null, gripCache=null) {
    const poses = poseForAction(def, kind);
    const t = Math.max(0, Math.min(1, progress));
    const sequence = kind === 'load' ? (def.reloadSequence || 'attack') : (def.fireSequence || 'fire');
    const fireStrikeFrac = fireReleaseFrac(def); // Keeps the visible firing strike aligned with the accelerated projectile release.
    const wf = kind === 'load' ? (def.reloadWindupFrac ?? 0.55) : fireWindupFrac(def);
    const sf = kind === 'load' ? (def.reloadStrikeFrac ?? 0.56) : fireStrikeFrac;
    const hf = kind === 'load' ? (def.reloadHoldFrac ?? sf) : (def.fireHoldFrac ?? sf);
    const returnNeutral = (def.switchReadyOnRecovery ? poseForAction(def, kind === 'load' ? 'fire' : 'load')?.neutral : poses.neutral) || poses.neutral; // Recovery ends at the new loaded state, including the windup-only load sequence.
    const finish=pose=>{
      if(gripToolKey)window.HobunjiSpeciesPoseScale?.sampleGripKeyframes?.(pose,poses,poses.neutral,t,wf,sf,hf,sequence,
        {toolKey:gripToolKey,context:'ranged',returnNeutral,preserveNeutral:true},gripCache);
      return pose;
    };
    if (sequence === 'attack') {
      if (t <= wf) return finish(lerpPose(poses.neutral, poses.windup, t / Math.max(0.0001, wf)));
      if (t <= sf) return finish(lerpPose(poses.windup, poses.strike, (t - wf) / Math.max(0.0001, sf - wf)));
    } else if (sequence === 'load') {
      if (t <= wf) return finish(lerpPose(poses.neutral, poses.windup, t / Math.max(0.0001, wf)));
      return finish(lerpPose(poses.windup, returnNeutral, (t - wf) / Math.max(0.0001, 1 - wf)));
    } else if (t <= sf) {
      return finish(lerpPose(poses.neutral, poses.strike, t / Math.max(0.0001, sf)));
    }
    if (t <= hf) return finish({ ...poses.strike });
    return finish(lerpPose(poses.strike, returnNeutral, (t - hf) / Math.max(0.0001, 1 - hf)));
  }

  function playerActionLabel(itemKey) {
    const def = defFor(itemKey);
    if (!def) return 'Fire';
    if (playerAction) return playerAction.kind === 'load' ? 'Loading…' : 'Firing…';
    return isLoaded(itemKey) ? `Fire ${def.label}` : `Load ${def.label}`;
  }

  function playRangedActionSfx(itemKey, kind, owner = null) {
    const audio = window.AudioSystem;
    const def = defFor(itemKey);
    if (kind === 'fire' && def?.rangedType === 'thrown') {
      // Thrown release has its own fixed authored cue: sfx_swing_3.mp3 at
      // exactly 2x pitch. Do not inherit crossbow fire or melee's random
      // swing-variant choice.
      const swingIndex = 2; // playWeaponSlashSfx uses zero-based comboStep; 2 => weaponSwing3.
      const swingCfg = audio?.combatSfxConfig?.().weaponSwing3;
      lastAudioEvent = `${owner?.id || 'player'}:${itemKey}:throw-swing3:2x`;
      if (owner && swingCfg) audio?.playCreatureSfxAt?.(owner, swingCfg, 2);
      else audio?.playWeaponSlashSfx?.(2, swingIndex);
      return;
    }
    const cues = audio?.combatSfxConfig?.(); // Shared cue table, with a dedicated dart-load asset for blowguns.
    const cfgEntry = kind === 'load' && def?.rangedType === 'blowgun'
      ? (cues?.blowgunLoad || cues?.rangedLoad)
      : cues?.[kind === 'load' ? 'rangedLoad' : 'rangedFire'];
    if (!cfgEntry) return;
    const delays = itemKey === 'scatterbow'
      ? (kind === 'load' ? SCATTERBOW_LOAD_CHORUS_MS : SCATTERBOW_FIRE_CHORUS_MS)
      : [0];
    const layerVolumeScale = itemKey === 'scatterbow' ? (kind === 'load' ? 0.55 : 0.52) : 1;
    lastAudioEvent = `${owner?.id || 'player'}:${itemKey}:${kind}:${delays.length}-layer`;
    delays.forEach((delayMs, index) => {
      const playLayer = () => {
        const pitch = kind === 'fire' && def?.rangedType === 'blowgun' ? 2 : (itemKey === 'scatterbow' ? 0.96 + index * 0.018 : 1); // Doubles only blowgun shot pitch for both player and NPC.
        if (owner) {
          const spatialCfg = { ...cfgEntry, volume: (Number(cfgEntry.volume) || 0.8) * layerVolumeScale };
          audio.playCreatureSfxAt?.(owner, spatialCfg, pitch);
        } else audio.playOneShotSfx?.(cfgEntry, layerVolumeScale, pitch);
      };
      if (delayMs > 0) setTimeout(playLayer, delayMs);
      else playLayer();
    });
  }

  function triggerPlayerVisual(durationS, options = {}) {
    const started = deps.triggerRangedWeaponVisual?.(durationS, options);
    if (started !== true) return false; // Only an explicit start counts: a refused/absent pose must not leave a held grip behind or report a shared pose.
    const grip = window.ProceduralHandGripRuntime;
    if (options?.held) grip?.beginHeld?.(options.gripMode);
    else if (options?.gripMode) grip?.beginTemporary?.(options.gripMode, durationS);
    return true;
  }

  function playerWindupPoseProgress() {
    const value = Number(deps.getRangedWeaponWindupPoseProgress?.());
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  }

  function releasePlayerHold(options = {}) {
    return deps.releaseRangedWeaponHold?.(options);
  }

  function cancelPlayerHold() {
    deps.cancelRangedWeaponHold?.();
    window.ProceduralHandGripRuntime?.clear?.();
  }

  function isPlayerThrownFireThroughStrike() {
    const action = playerAction;
    if (action?.kind !== 'fire' || action.def?.rangedType !== 'thrown' || !(Number(action.durationS) > 0)) return false;
    const progress = Math.max(0, Math.min(1, Number(action.t) / Number(action.durationS)));
    const strikeBoundary = fireReleaseFrac(action.def); // Hand targeting ends when the projectile actually leaves, not at the old delayed authored strike.
    return progress <= strikeBoundary;
  }

  function playerAttackSpeed(itemKey) {
    const definition = window.Combat?.deps?.getWeaponDefinition?.(itemKey); // Use the equipped ranged item, never the other melee slot.
    const stats = window.WeaponShapeStats?.forKey?.(itemKey, definition);
    const shapeSpeed = Number(stats?.speed) || 1;
    return window.Combat?.playerAttackSpeed?.(shapeSpeed) ?? shapeSpeed * (window.ResourceSystem?.getExhaustionSpeed?.(deps?.player) ?? 1) * (window.DoubleEdgedCombatTrinkets?.attackSpeed?.() || 1);
  }
  function startPlayerAction(itemKey, options = {}) {
    if (window.GameplayInputRouter?.isAttackBlocked?.()) return false; // Shared contextual Action 1/2 replaces ranged firing as well.
    window.BandageSystem?.cancel?.('attack');
    if (window.CharacterActionLocks?.isLocked?.('player', 'actions') || window.CharacterActionLocks?.isLocked?.('player', 'tools')) return false;
    const def = defFor(itemKey);
    if (!def || playerAction) return false;
    const loaded = isLoaded(itemKey);
    const kind = loaded ? 'fire' : 'load';
    if (kind === 'fire' && def.rangedType !== 'thrown') window.ResourceSystem?.spendStamina?.(deps.player, def.staminaCost * RANGED_STAMINA_SCALE, `${def.label} fire`, { actionKind: 'rangedWeaponFire', abilityId: String(itemKey || 'rangedWeapon') });
    if (kind === 'load') {
      spendRangedLoadStamina(deps.player, itemKey, def);
      setRangedLoadRegenBlocked(deps.player, true);
    }
    const requestedSpeed = Number(options.attackSpeed); // Charged throws retain their original tempo through release.
    const attackSpeed = Number.isFinite(requestedSpeed) && requestedSpeed > 0 ? requestedSpeed
      : (window.RangedWeapons?.playerAttackSpeed?.(itemKey) ?? (window.DoubleEdgedCombatTrinkets?.attackSpeed?.() || 1));
    const durationS = Math.max(0.05, (kind === 'fire' ? def.fireDurationS : def.reloadDurationS) / attackSpeed);
    const startedAtMs = Number.isFinite(options.startedAtMs) ? options.startedAtMs : (typeof performance !== 'undefined' ? performance.now() : 0);
    const actionPose = poseForAction(def, kind);
    const pose = def.switchReadyOnRecovery && actionPose ? {
      ...actionPose,
      returnNeutral: poseForAction(def, kind === 'load' ? 'fire' : 'load')?.neutral, // SharedAttackPose already interpolates this endpoint after Strike/Hold.
      rangedReadyTransition: kind, // The player renderer blends reticle alignment with the same recovery progress.
    } : actionPose;
    const rawDamageScale = Number(options?.damageScale);
    const damageScale = Number.isFinite(rawDamageScale) ? Math.max(0, Math.min(1, rawDamageScale)) : 1;
    playerAction = {
      itemKey, def, kind, t: 0, durationS, attackSpeed, startedAtMs, fired: false,
      damageScale,
      suppressVisual: options?.suppressVisual === true,
      heldHidden: false,
    };
    if (!playerAction.suppressVisual) {
      triggerPlayerVisual(durationS, {
        startedAtMs,
        sequence: kind === 'fire' ? (def.fireSequence || 'fire') : (def.reloadSequence || 'attack'),
        pose,
        gripMode: def.gripMode || null,
        toolEndFlip: def.toolEndFlip === true,
        alignToReticle: kind === 'fire',
        windupFrac: kind === 'load' ? (def.reloadWindupFrac ?? 0.55) : fireWindupFrac(def),
        strikeFrac: kind === 'fire' ? fireReleaseFrac(def) : (def.reloadStrikeFrac ?? 0.56),
        holdFrac: kind === 'fire' ? (def.fireHoldFrac ?? Math.min(0.99, def.fireAtFrac + 0.12)) : (def.reloadHoldFrac ?? 0.57),
      });
    }
    if (kind === 'load') playRangedActionSfx(itemKey, 'load');
    lastEvent = `player:${itemKey}:${kind}-start`;
    deps.refreshActionBar?.();
    return true;
  }

  function restoreHeldThrownWeapon(action = playerAction) {
    if (!action?.heldHidden) return false;
    action.heldHidden = false;
    deps.setHeldRangedVisible?.(action.itemKey, true);
    window.ProceduralHandGripRuntime?.clear?.();
    return true;
  }

  function cancelPlayerAction() {
    const cancelled = playerAction;
    restoreHeldThrownWeapon(cancelled);
    if (cancelled?.kind === 'load') setRangedLoadRegenBlocked(deps?.player, false);
    if (cancelled?.def?.rangedType === 'thrown') window.ProceduralHandGripRuntime?.clear?.();
    if (cancelled?.def?.switchReadyOnRecovery && !cancelled.suppressVisual) deps?.cancelRangedWeaponVisual?.(); // Interruptions must not finish a transition into a state the weapon never reached.
    playerAction = null;
    deps?.refreshActionBar?.();
  }

  function updatePlayerAction(dt) {
    if (!playerAction) return;
    if (window.CharacterActionLocks?.isLocked?.('player', 'actions') || window.CharacterActionLocks?.isLocked?.('player', 'tools')) { cancelPlayerAction(); return; }
    const action = playerAction;
    if (action.kind === 'fire' && !action.fired && window.GameplayInputRouter?.isAttackBlocked?.()) {
      cancelPlayerAction(); // A prompt arriving during windup must not release a projectile after its input was claimed.
      return;
    }
    action.t += window.Combat?.getPlayerAttackFrameDelta?.(dt, action.startedAtMs) ?? dt;
    if (action.kind === 'fire' && !action.fired && action.t >= action.durationS * fireReleaseFrac(action.def)) {
      action.fired = true;
      setLoaded(action.itemKey, false);
      playRangedActionSfx(action.itemKey, 'fire');
      window.HobunjiRangedCameraFocus?.invalidateAimTarget?.('ranged-release', true); // Release solves against a fresh reticle surface, not a rate-limited one.
      const heldTransform = deps.getHeldRangedWorldTransform?.(action.itemKey) || null; // Single release-frame sample reused by both trajectory solving and projectile spawning.
      const aim = playerAimSolution(action.itemKey, heldTransform?.position);
      const angle = aim?.angle ?? deps.getPlayerAimAngle();
      const pitch = aim?.pitch ?? deps.getPlayerAimPitch?.() ?? 0;
      const ammoPayload = playerAmmoPayload(action.itemKey);
      const heldTexture = action.def.rangedType === 'thrown' ? deps.getHeldRangedTexture?.(action.itemKey) || null : null;
      const dungeonFire = window.DungeonFire?.consumeNextProjectile?.() === true; // One brazier charge follows exactly one projectile, even for multi-shot volleys.
      const volley = spawnVolley(action.itemKey, deps.player.x, deps.player.y, angle, 'player', deps.player, ammoPayload, pitch, {
        damageScale: action.damageScale,
        intendedTarget: aim?.reticleTarget,
        textureSource: heldTexture,
        sourceTransform: heldTransform,
        preserveSourceOrientation: action.def.rangedType === 'thrown',
        dungeonFire,
      });
      if (action.def.rangedType === 'thrown' && volley.some(Boolean)) {
        // The projectile now owns the visible weapon copy. Hide the in-hand
        // mesh on this exact spawn frame; restore only when Strike returns to Neutral.
        action.heldHidden = deps.setHeldRangedVisible?.(action.itemKey, false) === true;
      }
      consumeSpecialAmmo(ammoPayload);
      // Living Gust can cancel the held action through knockdown; finish only after release/visibility/ammo settlement.
      const enchantment = volley.find(projectile => projectile?.rangedEnchantment)?.rangedEnchantment;
      if (enchantment) window.EnchantmentSystem?.finishLivingGustImpact?.(enchantment);
      if (playerAction !== action) return;
    }
    if (action.t < action.durationS) return;
    if (action.kind === 'load') {
      setLoaded(action.itemKey, true);
      setRangedLoadRegenBlocked(deps?.player, false);
    }
    restoreHeldThrownWeapon(action);
    if (action.def?.rangedType === 'thrown') window.ProceduralHandGripRuntime?.clear?.();
    playerAction = null;
    deps.refreshActionBar?.();
  }

  function opaqueSpriteBounds(image) {
    if (!image || typeof image !== 'object') return null;
    if (opaqueSpriteBoundsCache.has(image)) return opaqueSpriteBoundsCache.get(image);
    const width = Number(image.naturalWidth || image.width) || 0;
    const height = Number(image.naturalHeight || image.height) || 0;
    if (!(width > 0 && height > 0)) return null;
    let bounds = null; // Transparent padding must not enlarge the terrain collision radius.
    try {
      const canvas = document.createElement('canvas'); // One transient 2D alpha read per unique decoded sprite, never per projectile frame.
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0, width, height);
      const rgba = ctx.getImageData(0, 0, width, height).data;
      let minX = width, maxX = -1, minY = height, maxY = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (rgba[(y * width + x) * 4 + 3] < 32) continue; // Match the visible, nontransparent silhouette rather than PNG canvas corners.
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      if (maxX >= minX && maxY >= minY) bounds = { minX, maxX, minY, maxY, width, height, widthFraction: (maxX - minX + 1) / width, heightFraction: (maxY - minY + 1) / height };
    } catch (_) { /* Tainted third-party preview textures retain the existing conservative radius. */ }
    opaqueSpriteBoundsCache.set(image, bounds);
    return bounds;
  }

  function opaqueProjectileRadiusWorld(def, plane, visualScaleX = 1) {
    const original = Math.max(0, Number(def.projectileRadiusPx) || 0) / deps.TILE * PROJECTILE_COLLIDER_SCALE; // Shared reduced radius for arrows, darts and throws.
    const bounds = plane?.userData?.opaqueBounds;
    if (def.rangedType !== 'thrown' || !bounds) return original;
    const widthWorld = (Number(plane.geometry?.parameters?.width) || 0) * Math.abs(Number(plane.scale?.x) || 1) * Math.abs(visualScaleX);
    return Math.min(original, Math.max(0.006, (widthWorld * bounds.widthFraction) / 2 * PROJECTILE_COLLIDER_SCALE)); // Thin visible metal pixels, not the mostly transparent sprite plane, determine cliff clearance.
  }

  function projectileCollisionRadiusWorld(p) {
    return opaqueProjectileRadiusWorld(p.def, p.mesh?.userData?.projectilePlane, Number(p.visual?.scale?.x) || 1);
  }

  function projectileAimRadiusWorld(def) {
    return def?.rangedType === 'thrown' ? (thrownRadiusByDefinition.get(def) ?? Math.max(0, Number(def.projectileRadiusPx) || 0) / deps.TILE * PROJECTILE_COLLIDER_SCALE)
      : Math.max(0, Number(def?.projectileRadiusPx) || 0) / deps.TILE * PROJECTILE_COLLIDER_SCALE; // Aim/LOS degrade safely before the image finishes decoding.
  }

  // Retain bounded retired GPU resources without sharing mutable live shots.
  const projectileMaterialPool = []; // Used by projectile sprite acquire/release.
  const projectileGeometryPool = []; // Used by exact-dimension plane/collider acquire/release.
  const projectileGeometryKeys = new WeakMap(); // Ownership and dimensions.
  const pooledProjectileMaterials = new WeakSet(); // Ownership of sprite materials.
  const PROJECTILE_POOL_LIMIT = 16;
  const projectilePoolStats = { materialReuses: 0, geometryReuses: 0, overflowDisposals: 0 };
  function projectilePoolSnapshot() {
    const trailGpu = window.CombatProjectileTrails?.debugSnapshot(); // Include extracted ribbon pool in the existing mobile report.
    return { ...projectilePoolStats, overflowDisposals: projectilePoolStats.overflowDisposals + (trailGpu?.overflowDisposals ?? 0),
      materials: projectileMaterialPool.length, geometries: projectileGeometryPool.length,
      trails: trailGpu?.pooled ?? 0, trailReuses: trailGpu?.reused ?? 0, trailGpu };
  }
  function acquireProjectileMaterial(texture) {
    const material = projectileMaterialPool.pop();
    if (material) {
      projectilePoolStats.materialReuses++;
      material.map = texture;
      material.opacity = 1;
      material.visible = true;
      material.transparent = true;
      return material;
    }
    const fresh = new THREE.MeshBasicMaterial({ map: texture, transparent: true, alphaTest: 0.08, side: THREE.DoubleSide });
    pooledProjectileMaterials.add(fresh);
    return fresh;
  }
  function acquireProjectileGeometry(key, create) {
    const index = projectileGeometryPool.findIndex(geometry => projectileGeometryKeys.get(geometry) === key);
    if (index >= 0) {
      projectilePoolStats.geometryReuses++;
      return projectileGeometryPool.splice(index, 1)[0];
    }
    const geometry = create();
    projectileGeometryKeys.set(geometry, key);
    return geometry;
  }
  function releaseProjectileGeometry(geometry) {
    if (!geometry) return;
    if (projectileGeometryKeys.has(geometry) && projectileGeometryPool.length < PROJECTILE_POOL_LIMIT) {
      projectileGeometryPool.push(geometry);
    } else { geometry.dispose?.(); projectilePoolStats.overflowDisposals++; }
  }
  function releaseProjectileMaterial(material) {
    if (!material) return;
    material.map?.dispose?.();
    if (pooledProjectileMaterials.has(material) && projectileMaterialPool.length < PROJECTILE_POOL_LIMIT) {
      material.map = null; // Per-shot textures remain independently owned.
      projectileMaterialPool.push(material);
    } else { material.dispose?.(); projectilePoolStats.overflowDisposals++; }
  }

  function createProjectileMesh(def, radiusPx, textureSource = null, sourceTransform = null) {
    const root = new THREE.Group();
    root.name = 'rangedProjectile';
    const collider = new THREE.Mesh(
      acquireProjectileGeometry('collider:' + radiusPx / deps.TILE, () => new THREE.SphereGeometry(radiusPx / deps.TILE, 8, 6)),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    collider.name = 'hiddenProjectileCollider';
    collider.userData.rangedCollider = true;
    root.add(collider);

    // visual owns the immutable launch frame sampled at release.
    // facePivot owns visual-only PNG motion: spinning weapons rotate it around
    // local Z, while non-spinning projectiles may use its local-Y camera
    // readability twist. Neither path can steer the projectile trajectory.
    const visual = new THREE.Group();
    visual.name = 'projectileLaunchFrame';
    const facePivot = new THREE.Group();
    facePivot.name = 'projectileCameraDeadzoneVisual';
    visual.add(facePivot);

    const spinningWeapon = def.projectileVisualStyle === 'spinningWeapon';
    const weaponSprite = spinningWeapon || def.projectileVisualStyle === 'weapon';
    const sourcePlaneWidth = Number(sourceTransform?.planeWidth); // Used to clone the held weapon plane's authored geometry at the release frame.
    const sourcePlaneHeight = Number(sourceTransform?.planeHeight); // Used with sourcePlaneWidth so the projectile starts with the held silhouette exactly.
    const hasExactSourcePlane = weaponSprite && sourcePlaneWidth > 0 && sourcePlaneHeight > 0; // Used to bypass guessed weapon dimensions when the live held plane supplied them.
    let plane = null;
    let pendingAspect = 1;
    let pendingOpaqueBounds = null; // Delayed image decode may precede the plane mesh constructor; applied as soon as it exists.
    const updateAspect = loadedTexture => {
      if (root.userData.projectileRetired || !weaponSprite) return; // Delayed image load cannot touch a retired shot.
      const imageW = Math.max(1, Number(loadedTexture?.image?.width) || Number(loadedTexture?.image?.naturalWidth) || 1);
      const imageH = Math.max(1, Number(loadedTexture?.image?.height) || Number(loadedTexture?.image?.naturalHeight) || 1);
      pendingAspect = imageH / imageW;
      if (plane && !hasExactSourcePlane) plane.scale.y = pendingAspect;
      if (def.rangedType === 'thrown') {
        pendingOpaqueBounds = opaqueSpriteBounds(loadedTexture?.image);
        if (plane) {
          plane.userData.opaqueBounds = pendingOpaqueBounds;
          if (pendingOpaqueBounds) thrownRadiusByDefinition.set(def, opaqueProjectileRadiusWorld(def, plane)); // Makes future actor LOS/reticle rays honor the same opaque width.
        }
      }
    };
    let texture = null;
    if (textureSource?.clone) {
      texture = textureSource.clone();
      texture.needsUpdate = true;
      updateAspect(texture);
    } else {
      texture = new THREE.TextureLoader().load(def.projectileSprite, updateAspect);
    }
    texture.magFilter = texture.minFilter = THREE.NearestFilter;
    const longArrow = def.projectileSprite.includes('arrow_long');
    const weaponWidth = Math.max(0.08, Number(def.projectileVisualWidthWorld) || 0.5);
    const projectilePlaneWidth = hasExactSourcePlane ? sourcePlaneWidth : (weaponSprite ? weaponWidth : (longArrow ? 0.09 : 0.065)); // Used by this projectile's one visual plane.
    const projectilePlaneHeight = hasExactSourcePlane ? sourcePlaneHeight : (weaponSprite ? weaponWidth : (longArrow ? 0.72 : 0.38)); // Generic PNG aspect path now matches the stowed and held torch art without redundant scaling.
    plane = new THREE.Mesh(
      acquireProjectileGeometry('plane:' + projectilePlaneWidth + ':' + projectilePlaneHeight,
        () => new THREE.PlaneGeometry(projectilePlaneWidth, projectilePlaneHeight)),
      acquireProjectileMaterial(texture)
    );
    if (weaponSprite && !hasExactSourcePlane) plane.scale.y = pendingAspect;
    plane.userData.opaqueBounds = pendingOpaqueBounds;
    if (def.rangedType === 'thrown' && pendingOpaqueBounds) thrownRadiusByDefinition.set(def, opaqueProjectileRadiusWorld(def, plane));
    // Do not pre-rotate this plane. Its raw local +Y/+Z axes are the sampled
    // PNG plane axes: the launch quaternion supplies the exact Strike transform
    // and spinning weapons rotate only this child around local Z afterward.
    plane.renderOrder = deps.heldObjectRenderOrder || 1.5;
    facePivot.add(plane);
    root.add(visual);
    root.userData.projectilePlane = plane; // Dungeon Fire reads the exact authored PNG plane for pixel-anchored fire visuals.
    root.userData.collider = collider;
    root.userData.visual = visual;
    root.userData.facePivot = facePivot;
    root.userData.spinningWeapon = spinningWeapon;
    return root;
  }

  function activeCameraWorldPosition(out = _projectileCameraWorld) {
    const camera = deps.getActiveCamera?.();
    if (!camera) return null;
    camera.updateWorldMatrix?.(true, false);
    return camera.getWorldPosition?.(out) || null;
  }

  function flightVisualQuaternion(direction, origin, out = new THREE.Quaternion()) {
    // Existing arrow art is authored tip-at-bottom: the legacy -90° plane +
    // yaw math made local +Y point opposite travel. Preserve that asset basis
    // while replacing only the broken whole-projectile camera billboard.
    const forward = _projectileFlightDir.copy(direction).multiplyScalar(-1).normalize(); // local +Y = sprite top/back; local -Y = travel/tip
    const cameraPos = activeCameraWorldPosition();
    if (cameraPos) _projectileFaceNormal.copy(cameraPos).sub(origin);
    else _projectileFaceNormal.copy(_projectileWorldUp);
    // Camera-facing normal must stay perpendicular to the projectile's long axis.
    _projectileFaceNormal.addScaledVector(forward, -_projectileFaceNormal.dot(forward));
    if (_projectileFaceNormal.lengthSq() < AIM_EPSILON) {
      _projectileFaceNormal.copy(_projectileWorldUp).addScaledVector(forward, -_projectileWorldUp.dot(forward));
    }
    if (_projectileFaceNormal.lengthSq() < AIM_EPSILON) _projectileFaceNormal.set(0, 0, 1).addScaledVector(forward, -forward.z); // Keep even nearly vertical shots exactly perpendicular.
    _projectileFaceNormal.normalize(); // local +Z = sprite face normal
    _projectileFrameRight.crossVectors(forward, _projectileFaceNormal).normalize(); // x × y = z when x = y × z
    _projectileBasisMatrix.makeBasis(_projectileFrameRight, forward, _projectileFaceNormal);
    return out.setFromRotationMatrix(_projectileBasisMatrix);
  }

  function fishingMaceSpinRateRad() {
    const sharedRate = Number(window.Fishing?.projectileVisuals?.maceSpinRateDeg); // Same authored rate used by the fishing mace while outbound.
    const rateDeg = Number.isFinite(sharedRate) ? sharedRate : FISHING_MACE_SPIN_RATE_DEG_FALLBACK;
    return THREE.MathUtils.degToRad(rateDeg);
  }

  function projectileAfflictionBonuses(def, team, ammoPayload) {
    if (team === 'player') return { ...(ammoPayload?.afflictionBonuses || {}) };
    const configured = def.afflictionBonuses;
    if (configured && typeof configured === 'object') return { ...configured };
    return { ...(window.ResourceSystem?.afflictionBonusesForTag?.(def.damageType || 'sharp') || {}) };
  }

  function projectileTrailColors(afflictionBonuses, overrides) {
    if (Array.isArray(overrides) && overrides.length) {
      return overrides.slice(0, PROJECTILE_TRAIL_MAX_LANES).map(entry => {
        const raw = entry.color ?? window.ResourceRings?.AFFLICTION_COLORS?.[entry.id] ?? 0xffffff;
        return { id: entry.id, color: window.ResourceRings?.neonizeColor?.(raw) ?? raw };
      });
    }
    const ids = Object.keys(afflictionBonuses || {}).filter(id => Number(afflictionBonuses[id]) > 0);
    if (!ids.length) return [{ id: 'plain', color: 0xffffff }];
    return ids.slice(0, PROJECTILE_TRAIL_MAX_LANES).map(id => {
      const raw = window.ResourceRings?.AFFLICTION_COLORS?.[id];
      const color = raw == null ? 0xffffff : (window.ResourceRings?.neonizeColor?.(raw) ?? raw);
      return { id, color };
    });
  }

  function createProjectileTrails(scene, colorEntries, radiusPx, x, y, z) {
    const trail = window.CombatProjectileTrails?.create(scene, colorEntries, Math.max(0.012, radiusPx / deps.TILE * 0.32),
      (deps.heldObjectRenderOrder || 1.5) - 0.01, x, y, z); // Preserve the original trail width, layer and first muzzle point.
    return trail ? [trail] : [];
  }

  function updateProjectileTrails(p) {
    window.CombatProjectileTrails?.update(p.trailMeshes[0], p.x / deps.TILE, p.mesh.position.y - 0.01, p.y / deps.TILE);
  }

  function projectileFiniteStat(value, fallback, min = 0) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.max(min, numeric) : fallback;
  }

  function projectileFlightStats(def) {
    return {
      speedMultiplier: projectileFiniteStat(def?.projectileSpeedMultiplier, DEFAULT_PROJECTILE_SPEED_MULTIPLIER, 0.05),
      dropStartTiles: projectileFiniteStat(def?.projectileDropStartTiles, Infinity, 0),
      gravityWorldS2: projectileFiniteStat(def?.projectileGravityWorldS2, 0, 0),
      embedOnTerrain: def?.projectileEmbedOnTerrain === true,
      persistS: projectileFiniteStat(def?.projectilePersistS, DEFAULT_PROJECTILE_EMBED_PERSIST_S, 0.05),
      maxEmbedded: Math.max(1, Math.round(projectileFiniteStat(def?.projectileMaxEmbedded, DEFAULT_PROJECTILE_MAX_EMBEDDED, 1))),
      fadeS: projectileFiniteStat(def?.projectileFadeS, DEFAULT_PROJECTILE_EMBED_FADE_S, 0.05),
    };
  }

  function sameProjectilePersistenceOwner(a, b) {
    if (a?.owner || b?.owner) return a?.owner === b?.owner;
    return a?.team === b?.team;
  }

  function setProjectileVisualOpacity(p, opacity) {
    const alpha = Math.max(0, Math.min(1, Number(opacity) || 0));
    p.visual?.traverse?.(child => {
      const materials = Array.isArray(child.material) ? child.material : (child.material ? [child.material] : []);
      for (const material of materials) {
        if (!material.transparent) {
          material.transparent = true;
          material.needsUpdate = true; // Only the first switch to transparency changes the shader variant.
        }
        if (material.opacity !== alpha) material.opacity = alpha; // Subsequent fades only update the opacity uniform.
      }
    });
  }

  function disposeProjectileTrails(p) {
    for (const trail of p.trailMeshes || []) window.CombatProjectileTrails?.release(trail);
    p.trailMeshes = [];
  }

  function startProjectileFade(p, reason = 'lifetime', durationS = p?.projectileFadeS || DEFAULT_PROJECTILE_EMBED_FADE_S) {
    if (!p || p.dead || p.fading) return false;
    p.fading = true;
    p.fadeReason = reason;
    p.fadeElapsedS = 0;
    p.fadeDurationS = Math.max(0.05, Number(durationS) || DEFAULT_PROJECTILE_EMBED_FADE_S);
    return true;
  }

  function enforceEmbeddedProjectileCap(p, reserveForIncomingShot = false) {
    if (!p?.embedOnTerrain) return;
    const cap = Math.max(1, Number(p.projectileMaxEmbedded) || DEFAULT_PROJECTILE_MAX_EMBEDDED);
    const peers = projectiles
      .filter(other => other !== p && !other.dead && other.embedded && !other.fading && other.itemKey === p.itemKey && sameProjectilePersistenceOwner(other, p))
      .sort((a, b) => (a.launchSerial || 0) - (b.launchSerial || 0));
    const consumesSlot = reserveForIncomingShot || p.embedded; // The newly fired/inserting projectile itself counts toward the cap even though it is excluded from the peer list.
    const allowedExisting = Math.max(0, cap - (consumesSlot ? 1 : 0));
    while (peers.length > allowedExisting) startProjectileFade(peers.shift(), 'capacity');
  }

  function shaftCoverT(start, end, radius) {
    return window.WorldCollision ? window.WorldCollision.shaftSegmentHit(start, end, radius, segmentHitboxInterval) : window.DevRandomRuin?.shaftSegmentHit?.(start, end, radius, segmentHitboxInterval) ?? null;
  }

  // Elevated floors are DynamicSurfaces support planes, not necessarily voxel solids.
  function dynamicSupportHitT(start, end, radiusWorld) {
    const sweep = window.DynamicSurfaces?.sweep;
    return sweep ? sweep(() => sweptSupportHitT(start, end, radiusWorld)) : sweptSupportHitT(start, end, radiusWorld);
  }
  function sweptSupportHitT(start, end, radiusWorld) {
    const sample = (window.WorldCollision || window.DynamicSurfaces)?.sampleSupport;
    if (typeof sample !== 'function') return null;
    const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.2)); // Fine samples catch small ledges and steep shots.
    for (let i = 1; i <= steps; i++) {
      const a = (i - 1) / steps, b = i / steps, m = (a + b) / 2;
      const y0 = start.y + dy * a, y1 = start.y + dy * b;
      const support = sample(start.x + dx * m, start.z + dz * m, {
        minY: Math.min(y0, y1) - radiusWorld - 0.01,
        maxY: Math.max(y0, y1) + radiusWorld + 0.01,
        pad: radiusWorld,
      });
      const floorY = Number(support?.y); // Actual dynamic floor elevation, including stacked rooms and balconies.
      if (!support || !Number.isFinite(floorY)) continue;
      if (Math.min(y0, y1) > floorY + radiusWorld + 0.01 || Math.max(y0, y1) < floorY - radiusWorld - 0.01) continue;
      return Math.abs(y1 - y0) < AIM_EPSILON ? a
        : a + (b - a) * THREE.MathUtils.clamp((floorY - y0) / (y1 - y0), 0, 1);
    }
    return null;
  }

  // The same finite 3D terrain/door sweep is used by the live projectile and the
  // player's hit predictor. Both evaluate the actual shot altitude at every sample.
  function steppedTerrainImpact(start, end, radiusWorld, liquidSourceTile = null) {
    const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
    const samples = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.1)); // Conservative, sub-tile sweeps prevent tunnelling between frames.
    const projectileRadiusPx = radiusWorld * deps.TILE; // Converts the same shot radius for the original world-to-pixel occupancy interface.
    // Solve ordinary ground once; retain native doors, furniture, displaced
    // cliff cover, and custom ground overrides.
    const groundY = liquidSourceTile && deps.liquidSourceGroundY ? deps.liquidSourceGroundY : deps.worldSurfaceY; // Exact ground only for explicit basin fills.
    const groundT = !liquidSourceTile && deps.projectileGridGround === true
      ? window.WorldCollision?.gridGroundSegmentHit?.(start,end,radiusWorld,deps.worldSurfaceY,deps.TILE,deps.getCurrentArea())
      : undefined; // Preview adapters are not assumed tile-constant.
    const contact = t => {
      const x = THREE.MathUtils.lerp(start.x, end.x, t), z = THREE.MathUtils.lerp(start.z, end.z, t);
      const y = THREE.MathUtils.lerp(start.y, end.y, t);
      const xPx = x * deps.TILE, zPx = z * deps.TILE;
      // The projectile cushion is inappropriate for a precise refill just above an authored hill.
      if (groundT === undefined && y - radiusWorld <= groundY(xPx, zPx) + (liquidSourceTile ? 0 : 0.08)) return 'ground';
      if (window.InteriorDoorTiles?.blocksBox?.(deps.getCurrentArea(), x, z, radiusWorld, y)) return 'door';
      return !deps.canOccupyAt(xPx, zPx, projectileRadiusPx, y, 'projectile', null, liquidSourceTile) ? 'solid-tile' : null;
    };
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      // Known ground contact bounds the remaining native cover search.
      const limit = groundT != null ? Math.min(t,groundT) : t; // Earliest possible ground impact.
      if (!contact(limit)) {
        if(groundT != null && groundT<=t)return {kind:'ground',t:groundT};
        continue;
      }
      let lo = (i - 1) / samples, hi = limit;
      for (let k = 0; k < 8; k++) {
        const mid = (lo + hi) / 2;
        if (contact(mid)) hi = mid; else lo = mid;
      }
      if(groundT != null && groundT<=hi)return {kind:'ground',t:groundT};
      return { kind: contact(hi) || 'solid-tile', t: hi };
    }
    return null;
  }

  // Does anything that stops shots stand between two bodies, at height `y`? For blows (js/combat/melee-cover.js). What
  // either of them is standing in or pressed into does not count, only what has open space on both sides of it.
  const SWING_RADIUS = 0.06, SWING_STEP = 0.12; // Together they miss nothing in between.
  function swingBlocked(from, to, y) {
    if (!deps?.canOccupyAt) return false;
    const start = { x: from.x, y, z: from.z }, end = { x: to.x, y, z: to.z }, area = deps.getCurrentArea();
    const shaftT = shaftCoverT(start, end, SWING_RADIUS);
    if (shaftT !== null && shaftT > 0.001 && shaftT < 0.985) return true;
    const sight = window.NearbyVolumeCollision?.segmentSightHit;
    for (let i = 0, ignored = null; sight && i < 3; i++) {
      const hit = sight(start, end, SWING_RADIUS, ignored);
      if (!hit) break;
      if (hit.t > 0.001) {
        const back = sight(end, start, SWING_RADIUS, ignored);
        if (!back || back.object !== hit.object || back.t > 0.001) return true;
      }
      if (!hit.object || hit.object === ignored) break;
      ignored = hit.object;
    }
    const dx = to.x - from.x, dz = to.z - from.z, steps = Math.ceil(Math.hypot(dx, dz) / SWING_STEP);
    let open = false, shut = false; // Seen open space; seen something solid after it.
    for (let i = 0; i <= steps; i++) {
      const x = from.x + dx * i / steps, z = from.z + dz * i / steps, px = x * deps.TILE, pz = z * deps.TILE;
      const solid = deps.worldSurfaceY?.(px, pz) >= y || window.InteriorDoorTiles?.blocksBox?.(area, x, z, SWING_RADIUS, y)
        || !deps.canOccupyAt(px, pz, SWING_RADIUS * deps.TILE, y, 'projectile');
      if (solid) shut = open;
      else if (shut) return true;
      else open = true;
    }
    return false;
  }

  // A descending finite projectile touches the top of a voxel at its radius
  // before its center crosses a registered support plane. Reconcile those two
  // reports only when the collision really lies on that support's top.
  function liquidImpactSurfaceY(kind,point,radius,startY,endY,area) {
    if(kind==='ground')return deps.worldSurfaceY(point.x*deps.TILE,point.z*deps.TILE);
    if(kind!=='floor'&&kind!=='solid-tile')return null;
    const support=(window.WorldCollision||window.DynamicSurfaces)?.sampleSupport?.(point.x,point.z,{area,minY:point.y-radius-.04,maxY:point.y+.04,pad:0});
    const y=support?.y;
    if(!Number.isFinite(y))return null;
    if(kind==='floor')return endY<startY?y:null; // Upward contact is the underside, not a wettable top.
    if(endY>=startY||startY<y+radius-.025||endY>y+radius+.025)return null;
    return Math.abs(point.y-(y+radius))<=.04?y:null; // A lateral wall hit remains a wall hit.
  }

  // The jug uses the same finite terrain and support sweep as ranged projectiles.
  function traceLiquidSegment(start,end,liquidSourceTile=null) {
    if(!deps)return null;
    const radius=.015;
    const shaftT=shaftCoverT(start,end,radius),floorT=dynamicSupportHitT(start,end,radius);
    let first=steppedTerrainImpact(start,end,radius,liquidSourceTile);
    if(shaftT!==null&&(!first||shaftT<=first.t))first={kind:'solid-tile',t:shaftT};
    if(floorT!==null&&(!first||floorT<first.t))first={kind:'floor',t:floorT};
    if(!first)return null;
    const x=THREE.MathUtils.lerp(start.x,end.x,first.t),z=THREE.MathUtils.lerp(start.z,end.z,first.t),y=THREE.MathUtils.lerp(start.y,end.y,first.t);
    const surfaceY=first.kind==='ground'&&liquidSourceTile&&deps.liquidSourceGroundY
      ? deps.liquidSourceGroundY(x*deps.TILE,z*deps.TILE) // Match the exact height actually used to obstruct this refill.
      : liquidImpactSurfaceY(first.kind,{x,y,z},radius,start.y,end.y,deps.getCurrentArea());
    if(Number.isFinite(surfaceY)){first.y=surfaceY;if(first.kind==='solid-tile')first.kind='floor';}
    else if(first.kind==='floor')first.kind='solid-tile'; // Never wet the top of a ceiling hit from below.
    return first;
  }

  // A shot loosed from up on a barricade flies past that wall (BattleBarricades.shotPass).
  const pastColliders = (ids, run) => ids ? window.WorldCollision.ignoring(ids, run) : run();
  function terrainImpactForSegment(start, end, radiusWorld) {
    const shaftT = shaftCoverT(start, end, radiusWorld); // True voxel wall collision across stories.
    const floorT = dynamicSupportHitT(start, end, radiusWorld); // Registered support slabs intercept shots across stories.
    let first = steppedTerrainImpact(start, end, radiusWorld);
    if (shaftT !== null && (!first || shaftT <= first.t)) first = { kind: 'solid-tile', t: shaftT };
    if (floorT !== null && (!first || floorT < first.t)) first = { kind: 'floor', t: floorT };
    return first;
  }

  function terrainImpactForStep(p) {
    const start = _projectileHitStart.set(p.prevX / deps.TILE, p.prevWorldY, p.prevY / deps.TILE);
    const end = _projectileHitEnd.set(p.x / deps.TILE, p.worldY, p.y / deps.TILE);
    const radiusWorld = projectileCollisionRadiusWorld(p);
    return pastColliders(p.passIds, () => terrainImpactForSegment(start, end, radiusWorld)); // Terrain, floors, walls, and doors all sweep the visible opaque projectile width.
  }

  // Thrown payloads (flasks, carried burdens) fly and collide like thrown weapons but
  // drop far harder. The caller owns the visual and what happens at the contact point.
  const THROWN_PAYLOAD = Object.freeze({
    speedPxS: 900, // Thrown-weapon launch speed.
    dropStartTiles: 1, gravityWorldS2: 22, // Heavy: thrown weapons hold true for 6 tiles and fall at 8.5.
    radiusWorld: 0.12, stepS: 1 / 60, maxS: 6,
  });
  const _payloadStart = new THREE.Vector3(), _payloadEnd = new THREE.Vector3();

  function createThrownFlight({ origin, direction, owner = null, team = 'player', areaId = null, radius = THROWN_PAYLOAD.radiusWorld, ignoreObject = null } = {}) {
    if (!deps || !origin || !direction) return null;
    const length = Math.hypot(direction.x, direction.y, direction.z);
    if (!(length > AIM_EPSILON)) return null;
    const speed = THROWN_PAYLOAD.speedPxS / deps.TILE / length;
    return { owner, team, radius, ignoreObject, passIds: window.BattleBarricades?.shotPass(owner) || null, areaId: areaId ?? deps.getCurrentArea(), x: origin.x, y: origin.y, z: origin.z,
      vx: direction.x * speed, vy: direction.y * speed, vz: direction.z * speed, traveled: 0, ageS: 0 };
  }

  function thrownContact(f, start, end, actors) {
    const radius = f.radius;
    const terrain = pastColliders(f.passIds, () => terrainImpactForSegment(start, end, radius));
    let first = terrain ? { kind: terrain.kind, t: terrain.t } : null;
    const limit = first?.t ?? 1;
    const take = (hit, t) => { if (hit && t <= limit + AIM_EPSILON && (!first || t <= first.t)) first = { ...hit, t }; };
    const cover = pastColliders(f.passIds, () => window.NearbyVolumeCollision?.segmentHit?.(start, end, radius, false, f.ignoreObject) || null); // Also reads declared colliders.
    if (cover) take({ kind: 'cover', coverHit: cover }, cover.t);
    const cask = window.Shattercasks?.projectileHit?.(start, end, radius, limit, f.areaId, f.ignoreObject) || null;
    if (cask) take({ kind: 'shattercask', shatterHit: cask }, cask.t);
    if (actors) { // Same admission as weapon projectiles: players strike hostiles; hostiles strike players, pets and each other.
      const hostile = nearestHostileHit(start, end, radius, f.areaId, f.owner);
      if (hostile) take({ kind: 'actor', actor: hostile.creature }, hostile.interval.enter);
      if (f.team !== 'player') {
        for (const pl of deps.players || window.ActorRegistry?.getPlayers?.() || [deps.player]) {
          if (!pl || pl === f.owner || !projectileTargetEligible(pl, f.areaId, true)) continue;
          const interval = segmentHitboxInterval(start, end, actorHitbox(pl), radius);
          if (interval) take({ kind: 'actor', actor: pl }, interval.enter);
        }
        const pet = nearestPlayerCompanionHit(start, end, radius, f.areaId);
        if (pet) take({ kind: 'actor', actor: pet.creature }, pet.interval.enter);
      }
    }
    return first;
  }

  // Moves the flight forward and returns the first contact, or null while airborne.
  function advanceThrownFlight(f, dt, actors = true) {
    let left = Math.max(0, dt);
    while (left > 1e-9) {
      const h = Math.min(THROWN_PAYLOAD.stepS, left); left -= h;
      f.ageS += h;
      const start = _payloadStart.set(f.x, f.y, f.z);
      // Drop onset uses 3D distance, so a steep lob still comes back down.
      const g = f.traveled >= THROWN_PAYLOAD.dropStartTiles ? THROWN_PAYLOAD.gravityWorldS2 : 0;
      const end = _payloadEnd.set(f.x + f.vx * h, f.y + f.vy * h - 0.5 * g * h * h, f.z + f.vz * h);
      f.vy -= g * h;
      f.traveled += start.distanceTo(end);
      const contact = thrownContact(f, start, end, actors);
      f.x = start.x + (end.x - start.x) * (contact?.t ?? 1);
      f.y = start.y + (end.y - start.y) * (contact?.t ?? 1);
      f.z = start.z + (end.z - start.z) * (contact?.t ?? 1);
      if (!contact && f.ageS < THROWN_PAYLOAD.maxS) continue;
      const result = contact || { kind: 'expired', t: 1 };
      result.point = { x: f.x, y: f.y, z: f.z };
      if (result.kind === 'ground') { // The sweep stops a radius above the floor; report the floor itself.
        const ground = deps.worldSurfaceY(f.x * deps.TILE, f.z * deps.TILE);
        if (Number.isFinite(ground)) result.point.y = ground;
      }
      return result;
    }
    return null;
  }

  // advanceThrownFlight plus the world's own reaction to being struck.
  function stepThrownFlight(f, dt) {
    const contact = advanceThrownFlight(f, dt);
    if (contact?.coverHit) contact.coverHit.onImpact?.();
    if (contact?.shatterHit) window.Shattercasks.hitProjectile(contact.shatterHit, f.team === 'player', f.owner || deps.player, { knockbackPxS: 0, direction: { x: f.vx, z: f.vz } });
    return contact;
  }

  // Where this throw would land right now. No side effects; `actors: false` predicts world geometry only.
  function predictThrownFlight(options, { actors = true } = {}) {
    const f = createThrownFlight(options);
    if (!f) return null;
    const contact = advanceThrownFlight(f, THROWN_PAYLOAD.maxS + THROWN_PAYLOAD.stepS, actors);
    return contact && { ...contact, timeS: f.ageS };
  }

  // NPC throws: the launch pitch whose dropping path passes through the aim point
  // (45 degrees, the longest lob, when it is out of reach).
  function thrownLobDirection(origin, point) {
    const dx = point.x - origin.x, dz = point.z - origin.z, distance = Math.hypot(dx, dz), rise = point.y - origin.y;
    if (!(distance > AIM_EPSILON)) return thrownAimDirection(origin, point);
    const speed = THROWN_PAYLOAD.speedPxS / deps.TILE, straight = THROWN_PAYLOAD.dropStartTiles;
    const heightAt = pitch => {
      const cos = Math.cos(pitch), sin = Math.sin(pitch), straightX = straight * cos;
      if (distance <= straightX) return distance * Math.tan(pitch);
      const t = (distance - straightX) / (speed * cos);
      return straight * sin + speed * sin * t - 0.5 * THROWN_PAYLOAD.gravityWorldS2 * t * t;
    };
    let low = Math.atan2(rise, distance), high = Math.max(low, Math.PI / 4);
    if (heightAt(high) > rise) {
      for (let i = 0; i < 20; i++) { const mid = (low + high) / 2; if (heightAt(mid) < rise) low = mid; else high = mid; }
    }
    return new THREE.Vector3(dx / distance * Math.cos(high), Math.sin(high), dz / distance * Math.cos(high));
  }

  // Hand-to-aim-point launch direction. A hostile under the camera ray takes the aim, as for thrown weapons.
  function thrownAimDirection(origin, point, ray = null) {
    const from = new THREE.Vector3(origin.x, origin.y, origin.z);
    let target = new THREE.Vector3(point.x, point.y, point.z);
    const camera = ray ? normalizedAimRay(ray) : null;
    if (camera) {
      const end = camera.origin.clone().addScaledVector(camera.direction, camera.origin.distanceTo(target));
      let nearest = null;
      for (const hostile of deps.hostileObjects) {
        if (!projectileTargetEligible(hostile, deps.getCurrentArea())) continue;
        const interval = segmentHitboxInterval(camera.origin, end, actorHitbox(hostile), THROWN_PAYLOAD.radiusWorld);
        if (interval && (!nearest || interval.enter < nearest.enter)) nearest = interval;
      }
      if (nearest) target = camera.origin.clone().lerp(end, (nearest.enter + nearest.exit) / 2);
    }
    const direction = target.sub(from);
    return direction.lengthSq() > AIM_EPSILON ? direction.normalize() : null;
  }

  function embedProjectile(p, impact) {
    if (!p?.embedOnTerrain || !impact) return false;
    const t = Math.max(0, Math.min(1, Number(impact.t) || 0));
    p.x = THREE.MathUtils.lerp(p.prevX, p.x, t);
    p.y = THREE.MathUtils.lerp(p.prevY, p.y, t);
    p.worldY = THREE.MathUtils.lerp(p.prevWorldY, p.worldY, t);
    if (impact.kind === 'ground') p.worldY = Math.max(p.worldY, deps.worldSurfaceY(p.x, p.y) + 0.08);
    p.mesh.position.set(p.x / deps.TILE, p.worldY, p.y / deps.TILE);
    updateProjectileVisual(p, 0); // Freeze the current arc-bent launch frame exactly where the projectile contacted terrain/cover.
    p.embedded = true;
    p.embeddedAgeS = 0;
    p.impactKind = impact.kind || 'terrain';
    p.vx = 0;
    p.vy = 0;
    p.vyWorld = 0;
    disposeProjectileTrails(p);
    enforceEmbeddedProjectileCap(p, false);
    return true;
  }

  function spawnProjectile(itemKey, x, y, angle, team, owner, ammoPayload = null, pitch = 0, shotOptions = null) {
    const def = defFor(itemKey);
    if (!def) return null;
    const scene = deps.getActiveScene();
    const sourceTransform = shotOptions?.sourceTransform || null;
    const mesh = createProjectileMesh(def, def.projectileRadiusPx, shotOptions?.textureSource || null, sourceTransform);
    const sourcePosition = sourceTransform?.position;
    const hasSourcePosition = Number.isFinite(sourcePosition?.x) && Number.isFinite(sourcePosition?.y) && Number.isFinite(sourcePosition?.z);
    const spawnX = hasSourcePosition ? sourcePosition.x * deps.TILE : x;
    const spawnY = hasSourcePosition ? sourcePosition.z * deps.TILE : y;
    const ownerCenterY = owner ? actorHitbox(owner)?.center?.y : NaN; // Live actor hitbox center is authoritative, including stacked ruin floors.
    const worldY = Number.isFinite(shotOptions?.worldY) ? shotOptions.worldY : hasSourcePosition ? sourcePosition.y : (Number.isFinite(ownerCenterY) ? ownerCenterY : ownerElevationY(owner, spawnX, spawnY) + 0.55);
    mesh.position.set(spawnX / deps.TILE, worldY, spawnY / deps.TILE);
    scene.add(mesh);

    const flightStats = projectileFlightStats(def); // Resolves every generic per-weapon flight/persistence stat exactly once at launch.
    const projectileSpeedPxS = def.speedPxS * flightStats.speedMultiplier * (team === 'player' ? (window.DoubleEdgedCombatTrinkets?.modifier?.('rangedProjectileSpeed') || 1) : 1); // Per-weapon speed multiplier; legacy definitions still receive the shared 1.15 fallback.
    const horizSpeedPxS = projectileSpeedPxS * Math.cos(pitch); // Used by the X/Z velocity components below.
    const direction = new THREE.Vector3(
      Math.cos(angle) * Math.cos(pitch),
      Math.sin(pitch),
      Math.sin(angle) * Math.cos(pitch)
    ).normalize();
    const flightAlignedSpear = def.projectileWeaponShapeKey === 'fishingspear'; // Straight spears share the raw tip-down arrow basis, independent of the held animation.
    const preserveSourceOrientation = !flightAlignedSpear && shotOptions?.preserveSourceOrientation && sourceTransform?.quaternion?.isQuaternion; // Only other throws inherit the sampled release facing.
    const baseVisualQuaternion = preserveSourceOrientation
      ? sourceTransform.quaternion.clone()
      : flightVisualQuaternion(direction, mesh.position, new THREE.Quaternion());
    const fallbackEndFlip = !flightAlignedSpear && !sourceTransform && def.rangedType === 'thrown' && def.toolEndFlip === true;
    if (fallbackEndFlip) {
      // Unsampled enemy/fallback throws have no held plane quaternion to copy.
      // Tool End Flip is now a visible in-plane 180° turn, so reproduce it on
      // the projectile's local PNG-plane normal—not around its length axis.
      baseVisualQuaternion.multiply(_projectileFallbackEndFlipQuaternion);
    }
    const projectileBasisDeg = flightAlignedSpear ? 0 : (Number(def.projectileBasisDeg) || 0); // Projectile-only in-plane correction; does not modify the held throw spin or Tool End Flip.
    if (projectileBasisDeg) {
      _projectileBasisQuaternion.setFromAxisAngle(_projectileLocalPlaneZ, THREE.MathUtils.degToRad(projectileBasisDeg));
      baseVisualQuaternion.multiply(_projectileBasisQuaternion);
    }
    const launchTransformMode = preserveSourceOrientation ? 'held-strike-plane' : 'flight-frame'; // Used by the mobile-safe ranged debug snapshot to identify exact held-transform launches.
    mesh.userData.visual.quaternion.copy(baseVisualQuaternion);
    if (shotOptions?.preserveSourceOrientation && sourceTransform?.scale?.isVector3) {
      mesh.userData.visual.scale.copy(sourceTransform.scale);
      if (flightAlignedSpear) mesh.userData.visual.scale.y = Math.abs(mesh.userData.visual.scale.y); // A signed held scale must not reverse the tip-down flight axis.
    }
    if (Number.isFinite(shotOptions?.visualScale)) {
      mesh.userData.visual.scale.setScalar(Math.min(3, Math.max(.1, shotOptions.visualScale))); // Explicit, bounded Neutral scale replaces an oversized held throw transform for the adventuring torch.
    }

    const afflictionBonuses = projectileAfflictionBonuses(def, team, ammoPayload);
    const trailColors = projectileTrailColors(afflictionBonuses, ammoPayload?.trailColors);
    const p = {
      itemKey, def, team, owner, mesh,
      showOnly: shotOptions?.showOnly === true, // Another co-op window's shot: drawn here, hits nobody.
      passIds: window.BattleBarricades?.shotPass(owner) || null, // Decided at release; stepping down mid-flight changes nothing.
      visual: mesh.userData.visual, facePivot: mesh.userData.facePivot,
      dungeonFire: shotOptions?.dungeonFire === true, // Only the first projectile in a player volley receives this one-shot enchantment.
      x: spawnX, y: spawnY, prevX: spawnX, prevY: spawnY, worldY, prevWorldY: worldY,
      vx: Math.cos(angle) * horizSpeedPxS, vy: Math.sin(angle) * horizSpeedPxS,
      vyWorld: Math.sin(pitch) * (projectileSpeedPxS / deps.TILE),
      projectileSpeedPxS,
      rangedTrinketDamageMultiplier: team === 'player' ? (window.TrinketSystem?.combatMultiplier?.('rangedDamage') ?? window.DoubleEdgedCombatTrinkets?.modifier?.('rangedDamage') ?? 1) : 1, // Snapshot equipment only; other sources remain independent at impact.
      projectileSpeedMultiplier: flightStats.speedMultiplier,
      dropStartPx: Number.isFinite(flightStats.dropStartTiles) ? flightStats.dropStartTiles * deps.TILE : Infinity,
      projectileDropStartTiles: flightStats.dropStartTiles,
      projectileGravityWorldS2: flightStats.gravityWorldS2,
      embedOnTerrain: flightStats.embedOnTerrain && !SPECIAL_AMMO_TYPES[ammoPayload?.specialAmmoId]?.shatter, // Shattershot leaves nothing wedged.
      shatter: SPECIAL_AMMO_TYPES[ammoPayload?.specialAmmoId]?.shatter || null, // Bursts on impact; see shatterProjectile().
      shatterGroup: shotOptions?.shatterGroup || null,
      ammoShare: 1 / Math.max(1, Math.round(Number(def.projectileCount) || 1)), // Venom dose per projectile.
      projectilePersistS: flightStats.persistS,
      projectileMaxEmbedded: flightStats.maxEmbedded,
      projectileFadeS: flightStats.fadeS,
      launchDirection: direction.clone(),
      launchSerial: ++projectileSerial,
      embedded: false, embeddedAgeS: 0, fading: false, fadeElapsedS: 0, fadeDurationS: 0, fadeReason: null, impactKind: null,
      angle, pitch, distancePx: 0, flightDistancePx: 0,
      effectiveRangePx: def.rangeTiles * deps.TILE,
      maxDistancePx: def.rangeTiles * deps.TILE * RANGE_FALLOFF_DISTANCE_MULTIPLIER,
      areaId: deps.getCurrentArea(), dead: false,
      baseVisualQuaternion,
      launchTransformMode,
      lockLaunchAlignment: !flightAlignedSpear && def.projectileLockLaunchAlignment === true,
      fallbackEndFlip, // Reports whether a legacy unsampled throw actually applied an end flip.
      faceTwistRad: 0,
      spinRad: 0,
      spinRateRad: mesh.userData.spinningWeapon ? fishingMaceSpinRateRad() : 0,
      afflictionBonuses, trailAfflictionIds: trailColors.map(entry => entry.id),
      masteryDamageMultiplier: ammoPayload?.masteryDamageMultiplier ?? 1, headshotMastery: ammoPayload?.headshotMastery || null, // Release-time scalar and conditional package shared by the volley.
      ammoId: ammoPayload?.ammoId || 'enemy',
      specialAmmoId: ammoPayload?.specialAmmoId || null,
      knockbackMul: Number(ammoPayload?.knockbackMul) || 1,
      footingDamageMultiplier: Number(ammoPayload?.footingDamageMultiplier) || 0,
      damageScale: Number.isFinite(Number(shotOptions?.damageScale)) ? Math.max(0, Math.min(1, Number(shotOptions.damageScale))) : 1,
      forceHeadshot: team==='player' && shotOptions?.forceHeadshot===true, // Quick-throw classifies only a physically accepted projectile impact as a headshot.
      stagedTarget: shotOptions?.stagedTarget || null, // NPC-vs-NPC staged duel: only this actor (and the player) can be struck.
      trailMeshes: createProjectileTrails(scene, trailColors, def.projectileRadiusPx, spawnX / deps.TILE, worldY, spawnY / deps.TILE),
    };
    projectiles.push(p);
    if (!p.showOnly) window.CoopCreatures?.noteShot(p);
    if (p.dungeonFire) window.DungeonFire?.attachProjectile?.(p); // Visual and collision zone are owned by this projectile until disposal.
    if (p.embedOnTerrain) enforceEmbeddedProjectileCap(p, true); // "More than three fired": reserve a visual slot at launch, fading the oldest embedded copy immediately when needed.
    return p;
  }

  function throwAdventuringTorch(visual = null) {
    if (!deps?.player) return null;
    const heldTransform = visual?.sourceTransform || null; // Release-frame hand position remains authoritative for spawn, not for projectile artwork size/orientation.
    const sourceTransform = heldTransform?.position ? { position: heldTransform.position } : null; // Never copy the held throw's enlarged scale or world-space quaternion onto a flying torch.
    const textureSource = visual?.textureSource || null; // Keep the precise colored torch PNG.
    window.HobunjiRangedCameraFocus?.invalidateAimTarget?.('torch-release', true); // Same fresh surface resolution as ordinary ranged release.
    const aim = playerAimSolution('torch',sourceTransform?.position); // Reuses the normal reticle/launch solver for fallback and valid muzzle coordinates.
    if (!aim?.origin || !aim?.direction) return null;
    const dir = aim.direction; // The shared reticle solver converges the camera ray on the held hand's release position, including close-up parallax.
    const aimSource = aim.targetPoint ? (aim.reticleTarget ? 'camera-hitbox' : 'camera-reticle') : 'fallback-facing'; // Reports whether a valid camera ray or the ordinary facing fallback solved the shot.
    const angle = Math.atan2(dir.z, dir.x);
    const pitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
    const authoredScale = Number(window.WeaponToolStances?.poses?.torchHold?.scale ?? window.HeldActionAnimations?.torchIdle?.poses?.neutral?.scale) || 1; // Same bounded neutral multiplier as the visible belt torch.
    const projectile = spawnProjectile('torch', aim.origin.x * deps.TILE, aim.origin.z * deps.TILE,
      angle, 'player', deps.player, null, pitch, {
        textureSource, sourceTransform, visualScale: authoredScale, preserveSourceOrientation: false, dungeonFire: true,
      }); // The flight-frame quaternion makes the PNG point along the actual world trajectory; the sampled hand frame cannot steer it.
    if (projectile) {
      const outcome = window.ResourceSystem?.createAttackOutcome?.(projectile.owner, aim.reticleTarget); // Single thrown torch uses the same terminal impact owner.
      if (outcome) projectile.attackOutcomeGroup = { outcome, remaining: 1, cancelled: false };
      lastTorchThrow = {
        origin: { x: projectile.mesh.position.x, y: projectile.mesh.position.y, z: projectile.mesh.position.z },
        direction: { x: dir.x, y: dir.y, z: dir.z },
        visualScale: projectile.visual.scale.x, launchTransformMode: projectile.launchTransformMode,
        planeWidth: projectile.mesh.userData.projectilePlane?.geometry?.parameters?.width || 0,
        planeHeight: projectile.mesh.userData.projectilePlane?.geometry?.parameters?.height || 0,
        aimSource, rayAuthority: aim.cameraRaySource, // On-device proof that the aim came from the live centered camera rather than a ranged-slot wrapper.
        targetPoint: aim.targetPoint ? { x: aim.targetPoint.x, y: aim.targetPoint.y, z: aim.targetPoint.z } : null, // Grounded reticle convergence point for the mobile projectile diagnostic.
      }; // Inspect trajectory and scale from Pixel Probe without a desktop console.
      playRangedActionSfx('torch','fire'); // The hatchet's swing-3 at 2× pitch sounds on the actual strike.
    }
    return projectile;
  }

  // A shot fired in another co-op window (js/coop-creatures.js). `shot`: x, y, h (world height), a (angle), up (pitch), player.
  function showShot(itemKey, shot) {
    return spawnProjectile(itemKey, shot.x, shot.y, shot.a, shot.player ? 'player' : 'enemy', null, null, shot.up, { worldY: shot.h, showOnly: true });
  }

  function spawnVolley(itemKey, x, y, angle, team, owner, ammoPayload = null, pitch = 0, shotOptions = null) {
    const def = defFor(itemKey);
    if (!def) return [];
    const count = Math.max(1, Math.round(def.projectileCount));
    const spread = THREE.MathUtils.degToRad(def.spreadDeg || 0);
    const made = [];
    if (SPECIAL_AMMO_TYPES[ammoPayload?.specialAmmoId]?.shatter === 'groundFire') shotOptions = { ...shotOptions, shatterGroup: { firePoints: [] } }; // Lets one volley share its fire patches.
    for (let i = 0; i < count; i++) {
      const u = count === 1 ? 0.5 : i / (count - 1);
      const projectileOptions = shotOptions?.dungeonFire === true && i > 0
        ? { ...shotOptions, dungeonFire:false }
        : shotOptions; // A spread volley consumes one brazier charge, not one charge per arrow/dart.
      made.push(spawnProjectile(itemKey, x, y, angle + (u - 0.5) * spread, team, owner, ammoPayload, pitch, projectileOptions));
    }
    const outcome = window.ResourceSystem?.createAttackOutcome?.(owner, shotOptions?.intendedTarget || shotOptions?.stagedTarget); // A scatterbow volley is one attack, not one opportunity per pellet.
    if (team === 'player' && itemKey !== 'torch' && made.some(Boolean)) {
      const enchantment = window.EnchantmentSystem?.prepareRangedAttack?.(owner || deps.player, itemKey);
      if (enchantment) for (const projectile of made) if (projectile) projectile.rangedEnchantment = enchantment; // One committed enchantment context per volley.
    }
    if (outcome) {
      const active = made.filter(Boolean); // A failed spawn is not a committed attack.
      const group = { outcome, remaining: active.length, cancelled: false };
      for (const projectile of active) projectile.attackOutcomeGroup = group;
    }
    lastEvent = `${team}:${itemKey}:volley-${count}`;
    return made;
  }

  function avatarNodeForActor(actor) {
    if (!actor) return null;
    if (actor === deps.player) return deps.getPlayerAvatarGroup?.() || null;
    if (actor.avatarGroup?.isObject3D) return actor.avatarGroup;
    const remoteBody = actor.isNetworkPlayer ? window.RemotePlayerAvatar?.getWalker?.(actor) : null; // A co-op player's body belongs to RemotePlayerAvatar, not to the entity.
    if (remoteBody) return avatarNodeForActor(remoteBody);
    if (actor.avatarRef?.group?.isObject3D) return actor.avatarRef.group;
    let found = null;
    actor.root?.traverse?.(child => {
      if (!found && Number.isFinite(child.userData?.portraitModelHeight)) found = child;
    });
    return found;
  }

  function positiveNumber(...values) {
    for (const value of values) {
      const number = Number(value);
      if (Number.isFinite(number) && number > 0) return number;
    }
    return null;
  }

  function hitboxPoseMatches(node, pose) {
    let index = 0; // Checks the full inherited transform without updating matrices on a cache hit.
    for (; node; node = node.parent) {
      const saved = pose?.[index++]; // Captured entries are reused across builds rather than allocated every frame.
      if (!saved || saved.node !== node || node.matrixAutoUpdate === false
        || saved.px !== node.position?.x || saved.py !== node.position?.y || saved.pz !== node.position?.z
        || saved.qx !== node.quaternion?.x || saved.qy !== node.quaternion?.y || saved.qz !== node.quaternion?.z || saved.qw !== node.quaternion?.w
        || saved.sx !== node.scale?.x || saved.sy !== node.scale?.y || saved.sz !== node.scale?.z) return false;
    }
    return index === pose?.length;
  }

  function captureHitboxPose(node, pose = []) {
    let index = 0; // Truncation releases ancestors when a portrait changes scene or rig ownership.
    for (; node; node = node.parent) {
      const saved = pose[index] || (pose[index] = {}); // Reuse one metadata record per ancestor across rendered frames.
      saved.node = node;
      saved.px = node.position?.x; saved.py = node.position?.y; saved.pz = node.position?.z;
      saved.qx = node.quaternion?.x; saved.qy = node.quaternion?.y; saved.qz = node.quaternion?.z; saved.qw = node.quaternion?.w;
      saved.sx = node.scale?.x; saved.sy = node.scale?.y; saved.sz = node.scale?.z;
      index++;
    }
    pose.length = index;
    return pose;
  }

  function actorHitbox(actor) {
    if (!deps || !actor) return null;
    if (typeof actor.__targetableHitbox === 'function') return actor.__targetableHitbox(); // Stand-in actors from js/targetables.js (burdens, props) share this one melee/lunge geometry.
    const now = performance.now();
    const frame = deps.getFrameSerial?.(); // Game-owned frame identity survives slow frames where a 16 ms wall-clock cache expires mid-batch.
    const avatarNode = avatarNodeForActor(actor); // Direct avatar handles are cheap; live pose changes must invalidate even inside the same frame.
    const rider = actor.avatarRef?.riderMount?.upper; // Compound upper-body collision follows its independently placed portrait.
    const riderPlane = rider?.userData?.neckRig?.skinnedPlane;
    const poseNode = riderPlane || avatarNode; // Includes the rider, saddle, and enclosing avatar transforms in the existing cache check.
    const cached = actorHitboxCache.get(actor);
    const sameFrame = Number.isFinite(frame) ? cached?.frame === frame : cached && now - cached.at < ACTOR_HITBOX_CACHE_MS; // Standalone tools keep the bounded time fallback.
    const crouch = actor.crouchLevel || 0;
    if (sameFrame && cached.crouch === crouch && cached.x === actor.x && cached.y === actor.y && cached.node === avatarNode
      && hitboxPoseMatches(poseNode, cached.pose)) {
      actorHitboxReuses++;
      return cached.value;
    }
    actorHitboxBuilds++;
    const portraitWidth = positiveNumber(
      avatarNode?.userData?.portraitModelWidth,
      actor.avatarRef?.modelWidth,
      actor.visualModelWidth,
      actor.def?.modelWidth,
      deps.playerRadius ? (deps.playerRadius * 2 / deps.TILE) : null,
      0.6,
    );
    const portraitHeight = positiveNumber(
      avatarNode?.userData?.portraitModelHeight,
      actor.avatarRef?.modelHeight,
      actor.halfHeight ? actor.halfHeight * 2 : null,
      actor.def?.modelHeight,
      portraitWidth,
    );
    const worldPosition = new THREE.Vector3();
    const bodyScale = new THREE.Vector3(1, 1, 1);
    let verticalOffset = 0;
    if (avatarNode) {
      avatarNode.updateWorldMatrix?.(true, false);
      avatarNode.getWorldPosition(worldPosition);
      avatarNode.getWorldScale(bodyScale);
      const placementRatio = Number(avatarNode.userData?.portraitVerticalPlacementRatio);
      if (Number.isFinite(placementRatio)) {
        verticalOffset = (placementRatio - 0.5) * portraitHeight;
      } else {
        const planeOffset = Number(actor.avatarRef?.frontPlane?.position?.y);
        if (Number.isFinite(planeOffset)) verticalOffset = planeOffset;
      }
      worldPosition.y += verticalOffset * Math.abs(bodyScale.y);
    } else {
      worldPosition.set(
        (Number(actor.x) || 0) / deps.TILE,
        deps.worldSurfaceY(Number(actor.x) || 0, Number(actor.y) || 0) + portraitHeight / 2,
        (Number(actor.y) || 0) / deps.TILE,
      );
    }
    const horizontalScale = Math.max(Math.abs(bodyScale.x), Math.abs(bodyScale.z), AIM_EPSILON);
    const verticalScale = Math.max(Math.abs(bodyScale.y), AIM_EPSILON);
    const width = portraitWidth * horizontalScale;
    const height = portraitHeight * verticalScale;
    const depth = Math.max(HITBOX_MIN_DEPTH_TILES, width);
    const halfWidth = width / 2, halfHeight = height / 2, halfDepth = depth / 2;
    const feetY = worldPosition.y - (avatarNode ? verticalOffset * verticalScale : 0) - halfHeight; // The avatar node is anchored at half the body's height.
    const standingCenterAboveFeet = worldPosition.y - feetY;
    const standing = { centerAboveFeet: standingCenterAboveFeet, topY: worldPosition.y + halfHeight }; // Before any crouch.
    if (crouch) worldPosition.y -= window.PlayerCrouch?.bodyDrop?.(actor, standingCenterAboveFeet, height) || 0; // The pose is only drawn at render time (js/player-crouch.js).
    const box = new THREE.Box3(
      new THREE.Vector3(worldPosition.x - halfWidth, worldPosition.y - halfHeight, worldPosition.z - halfDepth),
      new THREE.Vector3(worldPosition.x + halfWidth, worldPosition.y + halfHeight, worldPosition.z + halfDepth),
    );
    if (crouch && box.min.y < feetY) { box.min.y = feetY; worldPosition.y = (feetY + box.max.y) / 2; } // Folded down onto the floor, not through it.
    // Preserve the original body bounds and extend them to the actual rider
    // portrait. No per-projectile skin sampling: head precision is still
    // resolved only after the actor wins the collision query.
    let riderBox = null; // A separate component avoids a giant solid box between displaced body and rider.
    if (riderPlane?.getWorldPosition && riderPlane?.getWorldScale) {
      const riderWidth = positiveNumber(rider.userData.portraitModelWidth);
      const riderHeight = positiveNumber(rider.userData.portraitModelHeight);
      if (riderWidth && riderHeight) {
        riderPlane.updateWorldMatrix?.(true, false);
        const at = riderPlane.getWorldPosition(new THREE.Vector3());
        const scale = riderPlane.getWorldScale(new THREE.Vector3());
        const rw = riderWidth * Math.max(Math.abs(scale.x), Math.abs(scale.z), AIM_EPSILON) / 2;
        const rh = riderHeight * Math.max(Math.abs(scale.y), AIM_EPSILON) / 2;
        const rd = Math.max(HITBOX_MIN_DEPTH_TILES / 2, rw);
        riderBox = new THREE.Box3(new THREE.Vector3(at.x-rw,at.y-rh,at.z-rd),new THREE.Vector3(at.x+rw,at.y+rh,at.z+rd));
      }
    }
    const parts = riderBox ? [{box:box.clone()},{box:riderBox}] : null; // Used by swept queries; bounding union remains available for diagnostics.
    if (riderBox) box.union(riderBox);
    const size = riderBox ? box.getSize(new THREE.Vector3()) : null; // Overall extent bounds the incoming ray for compound headshot classification.
    const value = {
      actor, box, parts, center: riderBox ? box.getCenter(new THREE.Vector3()) : worldPosition.clone(), width:size?.x ?? width, height:size?.y ?? height, depth:size?.z ?? depth,
      portraitWidth, portraitHeight, verticalOffset, standing,
      bodyScale: { x: bodyScale.x, y: bodyScale.y, z: bodyScale.z },
    };
    actorHitboxCache.set(actor, { at: now, frame, crouch, x: actor.x, y: actor.y, node: avatarNode,
      pose: captureHitboxPose(poseNode, cached?.pose), value });
    return value;
  }

  function segmentHitboxInterval(start, end, hitbox, radius = 0) {
    if (!hitbox?.box) return null;
    if (hitbox.parts) {
      let nearest = null; // Return only the earliest real component, not empty space between them.
      for (const part of hitbox.parts) {
        const interval = segmentHitboxInterval(start,end,part,radius);
        if (interval && (!nearest || interval.enter < nearest.enter)) nearest = interval;
      }
      return nearest;
    }
    let enter = 0, exit = 1;
    for (const axis of ['x', 'y', 'z']) {
      const delta = end[axis] - start[axis];
      const min = hitbox.box.min[axis] - radius;
      const max = hitbox.box.max[axis] + radius;
      if (Math.abs(delta) < AIM_EPSILON) {
        if (start[axis] < min || start[axis] > max) return null;
        continue;
      }
      let a = (min - start[axis]) / delta;
      let b = (max - start[axis]) / delta;
      if (a > b) [a, b] = [b, a];
      enter = Math.max(enter, a);
      exit = Math.min(exit, b);
      if (enter > exit) return null;
    }
    return exit >= 0 && enter <= 1 ? { enter: Math.max(0, enter), exit: Math.min(1, exit) } : null;
  }

  // Cache the five authored UV samples on each geometry, not each actor pose.
  // The rig may retessellate or replace geometry for a baby/size warp.
  const headSampleCache = new WeakMap();
  function animalHeadSamples(plane, frame) {
    const geo = plane.geometry;
    const uv = geo?.attributes?.hobunjiRigSourceUv || geo?.attributes?.uv;
    const pos = geo?.attributes?.position, index = geo?.index;
    if (!uv || !pos || !index) return null;
    const key = [frame.x, frame.y, frame.width, frame.height].join(',');
    let cached = headSampleCache.get(geo);
    if (!cached || cached.key !== key || cached.uv !== uv || cached.index !== index) {
      const u = frame.x + frame.width / 2, v = frame.y + frame.height / 2;
      const points = [[u,v],[frame.x,v],[frame.x+frame.width,v],[u,frame.y],[u,frame.y+frame.height]];
      const sourceUV = !!geo.attributes.hobunjiRigSourceUv;
      const topV = i => sourceUV ? uv.getY(i) : 1-uv.getY(i);
      const specs = points.map(([x,y]) => {
        for (let i=0;i<index.count;i+=3) {
          const a=index.getX(i), b=index.getX(i+1), c=index.getX(i+2);
          const ax=uv.getX(a), ay=topV(a), bx=uv.getX(b), by=topV(b), cx=uv.getX(c), cy=topV(c);
          if (x<Math.min(ax,bx,cx)-1e-6 || x>Math.max(ax,bx,cx)+1e-6 || y<Math.min(ay,by,cy)-1e-6 || y>Math.max(ay,by,cy)+1e-6) continue;
          const d=(by-cy)*(ax-cx)+(cx-bx)*(ay-cy);
          if (Math.abs(d)<1e-12) continue;
          const wa=((by-cy)*(x-cx)+(cx-bx)*(y-cy))/d, wb=((cy-ay)*(x-cx)+(ax-cx)*(y-cy))/d, wc=1-wa-wb;
          if (Math.min(wa,wb,wc)>=-1e-5) return { vertices:[a,b,c], weights:[wa,wb,wc] };
        }
        return null;
      });
      cached={ key, uv, index, specs }; headSampleCache.set(geo,cached);
    }
    if (cached.specs.some(spec=>!spec)) return null;
    plane.updateWorldMatrix?.(true,false);
    plane.updateMatrixWorld?.(true);
    plane.skeleton?.update?.();
    const skin = plane.applyBoneTransform || plane.boneTransform;
    if (plane.isSkinnedMesh && !skin) return null;
    const scratch = new THREE.Vector3(); // Only allocated on an actual actor impact.
    return cached.specs.map(spec=>{
      const out=new THREE.Vector3();
      for(let i=0;i<3;i++){
        const vertex=spec.vertices[i];
        scratch.fromBufferAttribute(pos,vertex);
        if(plane.isSkinnedMesh) skin.call(plane,vertex,scratch);
        out.addScaledVector(scratch,spec.weights[i]);
      }
      return plane.localToWorld(out);
    });
  }

  // Only the winning actor contact resolves head geometry. No pixel reads or
  // extra pose sampling during flight, broad-phase scans or ordinary melee.
  function headshotZone(actor) {
    if (!actor || actor.__targetableHitbox) return null;
    const node = avatarNodeForActor(actor);
    const api = window.PNGPlaneAvatar;
    const headRoot = actor.avatarRef?.riderMount?.upper || node; // Resolve the real articulated rider, not the enclosing lower-body wrapper.
    const root = headRoot && (api?.resolveSkinnedPortraitRoot?.(headRoot) || headRoot);
    const rig = root?.userData?.neckRig;
    if (rig?.available && rig.detectionMethod === 'head-sprite-alpha-centroid' && rig.headCentroidPx) {
      const resolve = api?.resolveSkinnedPixelWorldPosition;
      const center = resolve?.(root, rig.headCentroidPx);
      const bounds = rig.headBoundsPx;
      if (!center || !bounds) return null;
      // Sample from the same live skinned surface as the visible centroid.
      const x = rig.headCentroidPx.x, y = rig.headCentroidPx.y;
      const dx = Math.max(1, (bounds.right - bounds.left) / 2);
      const dy = Math.max(1, (bounds.bottom - bounds.top) / 2);
      const horizontal = resolve(root, { x: Math.min(bounds.right,x+dx), y });
      const vertical = resolve(root, { x, y: Math.min(bounds.bottom,y+dy) });
      const left = resolve(root, { x: Math.max(bounds.left,x-dx), y });
      const top = resolve(root, { x, y: Math.max(bounds.top,y-dy) });
      if (!horizontal || !vertical || !left || !top) return null;
      const radius = Math.min((center.distanceTo(horizontal)+center.distanceTo(left))/2, (center.distanceTo(vertical)+center.distanceTo(top))/2);
      return Number.isFinite(radius) && radius > 0 ? { center, radius, source: 'head-sprite-alpha-centroid' } : null;
    }
    // A missing humanoid head mask is not permission to substitute a generic animal crop.
    if (rig?.available || actor.isBandit || actor === deps.player || window.ActorRegistry?.isPlayer?.(actor)) return null;
    const ref = actor.avatarRef;
    const kind = actor.creatureKey || actor.animalKey || actor.speciesKey || node?.userData?.creatureKind || actor.def?.key || actor.def?.id;
    const frame = kind && window.AnimalChatheadFrame?.frameForKind?.(kind)?.frame;
    const plane = ref?.frontPlane;
    if (!frame || !plane?.localToWorld || !plane?.worldToLocal) return null;
    const width = positiveNumber(ref.modelWidth, actor.modelWidth, node?.userData?.portraitModelWidth, plane.geometry?.parameters?.width, actor.def?.modelWidth);
    const height = positiveNumber(ref.modelHeight, actor.modelHeight, node?.userData?.portraitModelHeight, plane.geometry?.parameters?.height, actor.halfHeight && actor.halfHeight * 2);
    if (!width || !height) return null;
    // Sample the rendered head rectangle through its actual skin weights and
    // mirrored-front convention. Warped baby geometry retains source UVs.
    let samples = animalHeadSamples(plane, frame);
    if (!samples) {
      if (plane.isSkinnedMesh) return null; // Missing live skin data must not award a speculative headshot.
      const point=(u,v)=>plane.localToWorld(new THREE.Vector3((u-.5)*width,(.5-v)*height,0));
      plane.updateWorldMatrix?.(true,false);
      const u=frame.x+frame.width/2,v=frame.y+frame.height/2;
      samples=[point(u,v),point(frame.x,v),point(frame.x+frame.width,v),point(u,frame.y),point(u,frame.y+frame.height)];
    }
    const [center,left,right,top,bottom]=samples;
    const horizontal=right.clone().sub(left), vertical=top.clone().sub(bottom);
    const halfWidth=horizontal.length()/2;
    if (!(halfWidth>AIM_EPSILON)) return null;
    horizontal.normalize();
    vertical.addScaledVector(horizontal,-vertical.dot(horizontal));
    const halfHeight=vertical.length()/2;
    if (!(halfHeight>AIM_EPSILON)) return null;
    vertical.normalize();
    const normal=horizontal.clone().cross(vertical).normalize();
    return { center, axes:[horizontal,vertical,normal], halfWidth,halfHeight,source:'animal-chathead-box' };
  }

  // Body collision is a coarse AABB, so its near face can be well in front
  // of the portrait. Classify the incoming ray across that actor volume,
  // rather than demanding a tiny frame's sweep already reached the skull.
  // This never selects a different actor or advances the real projectile.
  // Quick-throw is a single native projectile, not a direct hit or a ranged-slot swap.
  function launchQuickThrow(itemKey, offhand, preferredTarget=null) {
    const def=defFor(itemKey), owner=deps?.player;
    if(!owner||owner.health<=0||def?.rangedType!=='thrown'||!offhand||playerAction)return false;
    const origin=offhand.getWorldPosition(new THREE.Vector3());
    if(![origin.x,origin.y,origin.z].every(Number.isFinite))return false;
    const range=def.rangeTiles, area=deps.getCurrentArea();
    const aim=deps.getPlayerAimAngle();
    if(!Number.isFinite(range)||range<=0||!Number.isFinite(aim))return false;
    const pointFor=target=>{
      if(!target||target.health<=0||target.areaId!==area||target._denHidden||target._downed||target.isCompanion||target.banditCompanion)return null;
      // Cheap planar rejection before sampling the skinned head. The extra two tiles allow for large portraits.
      if(Number.isFinite(target.x)&&Number.isFinite(target.y)&&Math.hypot(target.x/deps.TILE-origin.x,target.y/deps.TILE-origin.z)>range+2)return null;
      const point=headshotZone(target)?.center||actorHitbox(target)?.center;
      if(!point||point.distanceTo(origin)>range||point.distanceToSquared(origin)<AIM_EPSILON)return null;
      return point;
    };
    let target=preferredTarget,point=pointFor(target);
    if(!point||!hasLineOfSight(owner,target,true)){
      target=null;point=null;
      let best=Infinity;
      for(const candidate of deps.hostileObjects){
        const at=pointFor(candidate);
        if(!at)continue;
        const dx=at.x-origin.x,dz=at.z-origin.z;
        const error=Math.abs(Math.atan2(Math.sin(Math.atan2(dz,dx)-aim),Math.cos(Math.atan2(dz,dx)-aim)));
        if(error>Math.PI/2)continue;
        const score=error+at.distanceTo(origin)/range*.25; // Prefer the aimed-at actor, with distance as a bounded tie-breaker.
        if(score>=best||!hasLineOfSight(owner,candidate,true))continue;
        best=score;target=candidate;point=at;
      }
    }
    if(!target||!point)return false;
    const direction=point.clone().sub(origin).normalize();
    const geometry=offhand.geometry?.parameters||{};
    const sourceTransform={position:origin,planeWidth:geometry.width,planeHeight:geometry.height}; // Use authored offhand plane dimensions without inheriting its mirrored idle rotation.
    const payload=playerAmmoPayload(itemKey);
    const volley=spawnVolley(itemKey,owner.x,owner.y,Math.atan2(direction.z,direction.x),'player',owner,payload,Math.asin(THREE.MathUtils.clamp(direction.y,-1,1)),{
      sourceTransform,textureSource:offhand.material?.map||null,forceHeadshot:true,intendedTarget:target,
    });
    if(!volley.some(Boolean))return false;
    consumeSpecialAmmo(payload);
    playRangedActionSfx(itemKey,'fire');
    const enchantment=volley.find(p=>p?.rangedEnchantment)?.rangedEnchantment;
    if(enchantment)window.EnchantmentSystem?.finishLivingGustImpact?.(enchantment);
    lastEvent='player:'+itemKey+':quick-throw';
    return true;
  }

  function headshotForImpact(actor, start, end, radius) {
    const zone = headshotZone(actor);
    const body = zone && actorHitbox(actor);
    if (!body?.box) return false;
    const direction = end.clone().sub(start);
    const length = direction.length();
    if (length <= AIM_EPSILON) return false;
    direction.multiplyScalar(1 / length);
    const far = end.clone().addScaledVector(direction, Math.hypot(body.width, body.height, body.depth) + radius * 2);
    let crossing;
    if (body.parts) {
      // A projectile that first strikes the lower body must not be awarded a
      // headshot by extending its trajectory through the rider behind it.
      const lowerHit = segmentHitboxInterval(start,end,body.parts[0],radius);
      const riderHit = segmentHitboxInterval(start,end,body.parts[1],radius);
      if (!riderHit || (lowerHit && lowerHit.enter < riderHit.enter)) return false;
      crossing = segmentHitboxInterval(start,far,body.parts[1],radius);
    } else {
      crossing = segmentHitboxInterval(start,far,body,radius);
    }
    if (!crossing) return false;
    const a = start.clone().lerp(far, crossing.enter), b = start.clone().lerp(far, crossing.exit);
    if (zone.axes) {
      // Project the sweep into the live head frame, not the unposed body plane.
      const project = p => {
        const offset = p.clone().sub(zone.center);
        return { x:offset.dot(zone.axes[0]), y:offset.dot(zone.axes[1]), z:offset.dot(zone.axes[2]) };
      };
      const depth = Math.min(zone.halfWidth,zone.halfHeight);
      const box = { min:{x:-zone.halfWidth,y:-zone.halfHeight,z:-depth},
        max:{x:zone.halfWidth,y:zone.halfHeight,z:depth} };
      return !!segmentHitboxInterval(project(a),project(b),{box},radius);
    }
    const delta = b.clone().sub(a);
    const t = Math.max(0, Math.min(1, zone.center.clone().sub(a).dot(delta) / Math.max(AIM_EPSILON, delta.lengthSq())));
    return a.addScaledVector(delta, t).distanceToSquared(zone.center) <= (zone.radius + radius) ** 2;
  }

  function impactPower(p, actor, start, end, radius) {
    const headshot = p.itemKey !== 'torch' && (p.forceHeadshot===true || headshotForImpact(actor, start, end, radius));
    const multiplier = headshot ? HEADSHOT_MULTIPLIER : 1;
    lastHeadshot = { itemKey: p.itemKey, target: actor?.id || actor?.name || actor?.creatureKey || null, headshot, multiplier, radius, conditionalMastery: headshot && !!p.headshotMastery };
    const bonus = headshot && p.team === 'player' ? p.headshotMastery : null; // No body-shot or NPC headshot inherits the player's conditional build.
    const afflictions = p.afflictionBonuses || {};
    const enchantmentPower = p.rangedEnchantment?.modifiers?.affliction ?? 1;
    const resolved = headshot || enchantmentPower !== 1
      ? Object.fromEntries(Object.entries(afflictions).map(([id, value]) => [id, value * multiplier * enchantmentPower]))
      : afflictions;
    if (bonus) for (const [id, value] of Object.entries(bonus.quickBonusAfflictions || {})) resolved[id] = (resolved[id] || 0) + value * multiplier * enchantmentPower;
    const scaled = Object.fromEntries(Object.entries(resolved).map(([id, value]) => [id, value * RANGED_POWER_SCALE])); // Buildup follows Attack Power, not damage, so it is scaled here.
    return { headshot, multiplier, afflictionBonuses: scaled, headshotMastery: bonus };
  }

  function actorDebugHitbox(label, actor) {
    const hitbox = actorHitbox(actor);
    if (!hitbox) return null;
    return {
      label,
      center: { x: hitbox.center.x, y: hitbox.center.y, z: hitbox.center.z },
      size: { width: hitbox.width, height: hitbox.height, depth: hitbox.depth },
      portrait: { width: hitbox.portraitWidth, height: hitbox.portraitHeight, verticalOffset: hitbox.verticalOffset },
      bodyScale: { ...hitbox.bodyScale },
    };
  }

  // deps.worldSurfaceY(x, y) is pure terrain height at that column — correct
  // on the ground, but blind to a shooter standing somewhere else entirely
  // (a tree branch). deps.getActorWorldY reads the actor's live rendered
  // mesh height instead (which already tracks onBranch/climbing elevation —
  // see game.js's updatePlayerMesh), so a shooter up a tree fires from the
  // branch, not from the ground far below it.
  function ownerElevationY(owner, x, y) {
    const rendered = owner ? Number(deps.getActorWorldY?.(owner)) : NaN;
    return Number.isFinite(rendered) ? rendered : deps.worldSurfaceY(x, y);
  }

  function projectileOriginFromPosition(rawPosition) {
    const x = Number(rawPosition?.x); // Used below as the launch origin X when a live held-weapon transform is available.
    const y = Number(rawPosition?.y); // Used below as the launch origin Y when a live held-weapon transform is available.
    const z = Number(rawPosition?.z); // Used below as the launch origin Z when a live held-weapon transform is available.
    return [x, y, z].every(Number.isFinite) ? new THREE.Vector3(x, y, z) : null;
  }

  function playerProjectileOrigin(itemKey = deps?.getEquippedRangedKey?.(), sourcePosition = null) {
    const sampledOrigin = projectileOriginFromPosition(sourcePosition); // Reuses the exact release-frame position later handed to spawnProjectile.
    if (sampledOrigin) return sampledOrigin;
    try {
      const heldPosition = itemKey === 'torch' ? null : deps?.getHeldRangedWorldTransform?.(itemKey)?.position; // A missing torch mesh must not sample the still-equipped ranged slot.
      const heldOrigin = projectileOriginFromPosition(heldPosition); // Converts the held plane's world position into the Vector3 language used by trajectory math.
      if (heldOrigin) return heldOrigin;
    } catch (_) { /* Fall through to the legacy center-height origin when the held visual is unavailable. */ }
    const centerY = actorHitbox(deps.player)?.center?.y; // Fallback projectile launch uses the player's true portrait center, not an extra body-height offset.
    return new THREE.Vector3(
      deps.player.x / deps.TILE,
      Number.isFinite(centerY) ? centerY : ownerElevationY(deps.player, deps.player.x, deps.player.y) + 0.55,
      deps.player.y / deps.TILE,
    );
  }

  function normalizedAimRay(rawRay) {
    const origin = rawRay?.origin;
    const direction = rawRay?.direction;
    if (![origin?.x, origin?.y, origin?.z, direction?.x, direction?.y, direction?.z].every(Number.isFinite)) return null;
    const dir = new THREE.Vector3(direction.x, direction.y, direction.z);
    if (dir.lengthSq() < AIM_EPSILON) return null;
    return {
      origin: new THREE.Vector3(origin.x, origin.y, origin.z),
      direction: dir.normalize(),
    };
  }

  function interactionAimRay() {
    const raw = window.InteractionTargeting?.geometryReady()
      ? window.InteractionTargeting.getRay()
      : (deps?.getPlayerInteractionRay?.() || deps?.getPlayerAimRay?.());
    return normalizedAimRay(raw);
  }
  function focusCandidates(candidates, maxDistanceWorld = 24) {
    return window.InteractionTargeting?.geometryReady()
      ? window.InteractionTargeting.focusCandidates(candidates, maxDistanceWorld)
      : focusBoxCandidates(candidates, maxDistanceWorld); // Standalone editor/test compatibility; one box-intersection implementation.
  }
  function focusBoxCandidates(candidates, maxDistanceWorld = 24, acceptHit = null) {
    const cameraRay = interactionAimRay();
    const distance = Math.max(0.01, Number(maxDistanceWorld) || 24);
    if (!cameraRay || !Array.isArray(candidates) || !candidates.length) return null;
    const rayEnd = cameraRay.origin.clone().addScaledVector(cameraRay.direction, distance);
    let nearest = null;
    const filteredHits = acceptHit ? [] : null; // Only visibility-filtered queries need nearest-first sorting of actual intersections.
    for (const candidate of candidates) {
      const hitbox = candidate?.hitbox?.box ? candidate.hitbox
        : candidate?.box?.isBox3 ? { box: candidate.box }
        : candidate?.box?.min && candidate?.box?.max ? { box: candidate.box }
        : null;
      const interval = segmentHitboxInterval(cameraRay.origin, rayEnd, hitbox);
      if (!interval || (nearest && interval.enter >= nearest.interval.enter)) continue;
      const middle = (interval.enter + interval.exit) / 2;
      const hit = {
        candidate, interval,
        rayOrigin: cameraRay.origin, // Used by world interaction occlusion to test the actual reticle segment.
        rayDirection: cameraRay.direction, // Reuse the actual interaction ray for player-relative reach/facing checks.
        distanceWorld: interval.enter * distance,
        point: cameraRay.origin.clone().lerp(rayEnd, middle),
      };
      if (filteredHits) filteredHits.push(hit);
      else nearest = hit;
    }
    if (!filteredHits) return nearest;
    filteredHits.sort((a,b) => a.interval.enter-b.interval.enter); // Stable sort preserves authored tie order.
    return filteredHits.find(acceptHit) || null; // Expensive geometry sight only for nearest candidates until one is clear.
  }

  function focusedHostile(maxDistanceWorld = 24) {
    if (!deps?.hostileObjects) return null;
    const candidates = [];
    for (const hostile of deps.hostileObjects) {
      if (hostile.health <= 0 || hostile.areaId !== deps.getCurrentArea() || hostile._denHidden) continue;
      const hitbox = actorHitbox(hostile);
      if (hitbox) candidates.push({ type: 'hostile', id: hostile.id || hostile.name || hostile.def?.id, data: hostile, hitbox });
    }
    return focusCandidates(candidates, maxDistanceWorld);
  }

  function meleeReachCheck(attacker, target, verticalAllowanceWorld = 0.4) {
    const attackerHitbox = actorHitbox(attacker);
    const targetHitbox = actorHitbox(target);
    if (!attackerHitbox || !targetHitbox) return { reachable: true, verticalGap: 0, allowance: verticalAllowanceWorld };
    const a = attackerHitbox.box, b = targetHitbox.box;
    const verticalGap = a.max.y < b.min.y ? b.min.y - a.max.y
      : b.max.y < a.min.y ? a.min.y - b.max.y
      : 0;
    const allowance = Math.max(0, Number(verticalAllowanceWorld) || 0);
    return { reachable: verticalGap <= allowance, verticalGap, allowance, attackerHitbox, targetHitbox };
  }
  function canMeleeReach(attacker, target, verticalAllowanceWorld = 0.4) {
    return meleeReachCheck(attacker, target, verticalAllowanceWorld).reachable;
  }

  function playerAimSolution(itemKey = deps?.getEquippedRangedKey?.(), launchPosition = null) {
    const def = defFor(itemKey);
    if (!def || !deps?.player) return null;
    const origin = playerProjectileOrigin(itemKey, launchPosition); // Uses the exact release-frame spawn point so the computed trajectory and visible projectile share one origin.
    let direction = null;
    let targetPoint = null;
    let reticleTarget = null;
    const centeredRay = itemKey === 'torch' ? normalizedAimRay(deps.getPlayerInteractionRay?.()) : null; // Torch never inherits a stale equipped-slot ray.
    const focused = centeredRay && typeof window !== 'undefined' ? window.HobunjiRangedCameraFocus?.rangedInteractionAimTarget?.(itemKey, origin) : null; // Same first-surface resolver as a hatchet, with the actual torch launch origin.
    const focusedRay = focused ? normalizedAimRay({ origin, direction: focused.direction }) : null; // Match the ordinary weapon's muzzle-converged ray before hostile-volume refinement.
    const cameraRay = itemKey === 'torch' ? focusedRay || centeredRay : normalizedAimRay(deps.getPlayerAimRay?.());
    const aimRadius = projectileAimRadiusWorld(def); // Reticle prediction shares the decoded opaque hitbox once the projectile art has loaded.
    if (cameraRay) {
      const cameraToMuzzle = origin.clone().sub(cameraRay.origin);
      const rayDistance = Math.max(def.rangeTiles + 2, cameraToMuzzle.length() + def.rangeTiles + 2);
      const rayEnd = cameraRay.origin.clone().addScaledVector(cameraRay.direction, rayDistance);
      let nearest = null;
      for (const hostile of deps.hostileObjects) {
        if (hostile.health <= 0 || hostile.areaId !== deps.getCurrentArea() || hostile._denHidden) continue;
        const interval = segmentHitboxInterval(cameraRay.origin, rayEnd, actorHitbox(hostile), aimRadius);
        if (!interval || (nearest && interval.enter >= nearest.interval.enter)) continue;
        nearest = { hostile, interval };
      }
      if (nearest) {
        const middle = (nearest.interval.enter + nearest.interval.exit) / 2;
        targetPoint = cameraRay.origin.clone().lerp(rayEnd, middle);
        reticleTarget = nearest.hostile;
      } else {
        const alongMuzzle = cameraToMuzzle.dot(cameraRay.direction);
        targetPoint = focusedRay && focused.point ? focused.point.clone() : cameraRay.origin.clone().addScaledVector(cameraRay.direction, Math.max(1, alongMuzzle + def.rangeTiles));
      }
      direction = targetPoint.clone().sub(origin);
      if (direction.lengthSq() < AIM_EPSILON) direction = cameraRay.direction.clone();
      else direction.normalize();
    }
    if (!direction) {
      const angle = deps.getPlayerAimAngle();
      const pitch = deps.getPlayerAimPitch?.() || 0;
      const horizontal = Math.cos(pitch);
      direction = new THREE.Vector3(Math.cos(angle) * horizontal, Math.sin(pitch), Math.sin(angle) * horizontal).normalize();
    }
    return {
      itemKey, origin, direction, targetPoint, reticleTarget,
      cameraRaySource: focusedRay ? 'shared-ranged-surface' : centeredRay ? 'camera-centered-interaction' : cameraRay ? 'ranged-aim-fallback' : 'facing-fallback', // Mobile torch diagnostics distinguish the actual input ray.
      angle: Math.atan2(direction.z, direction.x),
      pitch: Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1)),
      aimRadiusPx: aimRadius * deps.TILE,
    };
  }

  function shotSegment(solution, def) {
    const horizontal = Math.hypot(solution.direction.x, solution.direction.z);
    const travel = def.rangeTiles / Math.max(horizontal, AIM_EPSILON);
    return {
      start: solution.origin.clone(),
      end: solution.origin.clone().addScaledVector(solution.direction, travel),
    };
  }

  const activeAmmoDebuffActors = new Set(); // Only afflicted actors need per-frame movement-sensitive shrapnel and expiry updates.
  let nextAmmoDebuffDiscoveryAt = 0; // Low-frequency recovery for effects loaded from saves/legacy writers.
  function applySpecialAmmoDebuff(entity, ammoId, multiplier = 1, share = 1) {
    if (!entity || !ammoId) return;
    const now = performance.now();
    if (!entity._rangedAmmoDebuffs) entity._rangedAmmoDebuffs = {};
    if (ammoId === 'shrapnel') {
      extendAmmoDebuff(entity._rangedAmmoDebuffs, 'shrapnel', now, SHRAPNEL_DURATION_MS * multiplier);
      entity._rangedAmmoDebuffs.shrapnelX = entity.x;
      entity._rangedAmmoDebuffs.shrapnelY = entity.y;
    } else if (ammoId === 'concussive') {
      extendAmmoDebuff(entity._rangedAmmoDebuffs, 'disorient', now, DISORIENT_DURATION_MS * multiplier);
    }
    const timed = SPECIAL_AMMO_TYPES[ammoId];
    for (const [id, amount] of Object.entries(timed?.afflictions || {})) window.ResourceSystem?.addAffliction?.(entity, id, amount * RANGED_POWER_SCALE * multiplier * share);
    if (timed?.timedDebuff) window.ResourceSystem?.applyTimedDebuff?.(entity, timed.timedDebuff, timed.durationS * multiplier, { source: timed.label });
    if (Object.keys(entity._rangedAmmoDebuffs).length) activeAmmoDebuffActors.add(entity); // Activation is event-driven.
  }

  function applySticky(entity, durationMs = 2200) {
    if (!entity) return;
    if (!entity._rangedAmmoDebuffs) entity._rangedAmmoDebuffs = {};
    const duration = Math.max(0, Math.min(15000, Number(durationMs) || 0)); // Used to bound impact Sticky duration.
    extendAmmoDebuff(entity._rangedAmmoDebuffs, 'sticky', performance.now(), duration);
    if (duration > 0) activeAmmoDebuffActors.add(entity); // Sticky cleanup runs only while the actor is affected.
  }
  function extendAmmoDebuff(state, key, now, durationMs) {
    const untilKey = key + 'Until'; // Existing authoritative expiry field used by movement and cleanup.
    const expiry = now + durationMs; // Only a longer application replaces the effective window.
    if (expiry > (state[untilKey] || 0)) {
      state[untilKey] = expiry;
      state[key + 'DurationMs'] = durationMs; // HUD denominator for this actual application, including headshots.
    }
  }
  function movementSpeedMultiplier(entity) {
    return entity?._rangedAmmoDebuffs?.stickyUntil > performance.now() ? .2 : 1;
  }
  function movementDirectionMultiplier(entity) {
    return entity?._rangedAmmoDebuffs?.disorientUntil > performance.now() ? -1 : 1;
  }

  function updateEntityAmmoDebuffs(entity) {
    const state = entity?._rangedAmmoDebuffs;
    if (!state) return;
    const now = performance.now();
    if (state.shrapnelUntil > now) {
      const lastX = Number.isFinite(state.shrapnelX) ? state.shrapnelX : entity.x;
      const lastY = Number.isFinite(state.shrapnelY) ? state.shrapnelY : entity.y;
      const movedTiles = Math.hypot(entity.x - lastX, entity.y - lastY) / Math.max(1, deps.TILE);
      if (movedTiles > 0 && !(entity.knockbackT > 0)) {
        window.ResourceSystem?.addAffliction?.(entity, 'bleedingHealth', movedTiles * 5);
        window.ResourceSystem?.addAffliction?.(entity, 'woundedStamina', movedTiles * 4);
      }
      state.shrapnelX = entity.x;
      state.shrapnelY = entity.y;
    } else {
      delete state.shrapnelUntil;
      delete state.shrapnelDurationMs;
      delete state.shrapnelX;
      delete state.shrapnelY;
    }
    if (!(state.disorientUntil > now)) { delete state.disorientUntil; delete state.disorientDurationMs; }
    if (!(state.stickyUntil > now)) { delete state.stickyUntil; delete state.stickyDurationMs; }
    if (!Object.keys(state).length) delete entity._rangedAmmoDebuffs;
  }

  function updateAmmoDebuffs() {
    const nowMs = performance.now(); // Legacy effects are discovered periodically instead of rescanning the entire roster each frame.
    if (nowMs >= nextAmmoDebuffDiscoveryAt) {
      nextAmmoDebuffDiscoveryAt = nowMs + 1500;
      if (deps.player?._rangedAmmoDebuffs) activeAmmoDebuffActors.add(deps.player);
      for (const entity of deps.hostileObjects) if (entity?._rangedAmmoDebuffs) activeAmmoDebuffActors.add(entity);
    }
    for (const entity of activeAmmoDebuffActors) {
      if (entity._rangedAmmoDebuffs) updateEntityAmmoDebuffs(entity); // Active shrapnel still samples each frame's movement.
      if (!entity._rangedAmmoDebuffs || entity.health <= 0) activeAmmoDebuffActors.delete(entity);
    }
  }

  // A staged duel shot (js/combat/npc-duel-staging.js) tests its one intended
  // target instead of sweeping every hostile in the area each flight frame.
  function projectileTargetEligible(target, areaId, playerTarget = false) {
    // Downed players remain physical targets: damagePlayer alone owns bleed-out shortening.
    if (!target || !(target.health > 0) || target._denHidden || (target._downed && !playerTarget) || target._timeKnockedOut || target._deathTransitionStarted || target.stableRole === 'shoulderPet') return false;
    const targetArea = playerTarget || window.ActorRegistry?.isPlayer?.(target) ? (window.ActorRegistry?.areaOf?.(target) ?? target.areaId) : target.areaId; // Local area comes from the registry, not stale entity data.
    return !targetArea || targetArea === areaId;
  }
  function stagedTargetHit(target, start, end, projectileRadius, areaId) {
    if (!projectileTargetEligible(target, areaId)) return null;
    const interval = segmentHitboxInterval(start, end, actorHitbox(target), projectileRadius);
    return interval ? { creature: target, interval } : null;
  }

  function nearestHostileHit(start, end, projectileRadius, areaId, exclude = null, candidates = deps.hostileObjects) {
    let nearest = null;
    const sweepCandidates = candidates.query?.(start, end, projectileRadius) ?? candidates; // Grid rejects only definitely distant actors; exact live narrow phase remains authoritative.
    for (const c of sweepCandidates) {
      if (c === exclude || (exclude && c.id != null && c.id === exclude.id) || !projectileTargetEligible(c, areaId) || (candidates !== deps.hostileObjects && !deps.hostileObjects.has(c))) continue;
      const interval = segmentHitboxInterval(start, end, actorHitbox(c), projectileRadius);
      if (!interval || (nearest && interval.enter >= nearest.interval.enter)) continue;
      nearest = { creature: c, interval };
    }
    return nearest;
  }

  function nearestPlayerCompanionHit(start, end, projectileRadius, areaId) {
    let nearest = null; // Finds the first player-owned ground companion crossed by this enemy projectile.
    const combatDeps = window.Combat?.deps; // Shared combat state owns the player and his pets, even if ranged injection omitted them.
    const companions = deps.companionObjects || combatDeps?.companionObjects; // Reuse the live roster instead of allocating a projectile-specific list.
    const player = deps.player || combatDeps?.player; // Distinguishes player-owned ground companions from NPC-owned hounds.
    for (const c of companions || []) {
      if (c.stableRole !== 'companion' || c.isCompanion !== true || c.banditCompanion ||
          (c.master && c.master !== player && !window.ActorRegistry?.isPlayer?.(c.master)) ||
          c._downed || c._deathTransitionStarted || c.health <= 0 ||
          (c.areaId && c.areaId !== areaId)) continue; // Shoulder pets, mounts, NPC hounds, downed pets and enemy allies cannot intercept shots.
      const interval = segmentHitboxInterval(start, end, actorHitbox(c), projectileRadius);
      if (!interval || (nearest && interval.enter >= nearest.interval.enter)) continue;
      nearest = { creature: c, interval };
    }
    return nearest;
  }

  // 1 out to effectiveRangePx (the weapon's tuned range), then a linear
  // taper down to RANGE_FALLOFF_MIN_FRACTION at maxDistancePx (where the
  // projectile actually despawns — see updateProjectiles). A shot that
  // hits within its intended range always deals full damage; one that
  // outran it lands weaker the further past that point it's traveled.
  function projectileFalloffMultiplier(p, t = 1) {
    const distancePx = p.flightDistancePx - (p.stepFlightDistancePx || 0) * (1 - t); // Use the same 3D distance as the range cap, sampled at the actual contact.
    if (distancePx <= p.effectiveRangePx) return 1;
    const tailPx = Math.max(1, p.maxDistancePx - p.effectiveRangePx);
    const beyondPx = Math.min(tailPx, distancePx - p.effectiveRangePx);
    return 1 - (beyondPx / tailPx) * (1 - RANGE_FALLOFF_MIN_FRACTION);
  }

  function playProjectileImpactSfx(p, segmentT = 1, hitCover = false) {
    if (p.showOnly) return; // Its own co-op window reports the sound.
    const t = Math.max(0, Math.min(1, Number(segmentT) || 0));
    const x = p.prevX + (p.x - p.prevX) * t;
    const y = p.prevY + (p.y - p.prevY) * t;
    const worldY = p.prevWorldY + (p.worldY - p.prevWorldY) * t; // Swept contact height, not the ground below the projectile.
    if (hitCover && p.def?.rangedType === 'thrown' && p.def?.dmgType === 'sharp' && !p.shatter) {
      window.AudioSystem?.playThrownCoverChopSfx?.(x, y, p.areaId, worldY); // Sharp thrown blades striking cover use the wood-chop recording with world-space falloff.
      return;
    }
    if (p.shatter) return; // The shatter cue replaces the arrow/blade hit.
    if (p.def?.rangedType === 'thrown') {
      // Thrown weapons reuse the melee impact family (sharp/blunt) of the same weapon instead of the arrow-hit cue.
      window.AudioSystem?.playWeaponHitSfx?.(p.def.dmgType, x, y, p.areaId, undefined, 'medium', false, worldY);
      return;
    }
    window.AudioSystem?.playRangedImpactSfx?.(x, y, p.areaId, p.def?.rangedType === 'blowgun' ? 2 : 1, worldY); // Same arrow hit, twice the pitch for darts only.
  }

  // Bursts a Shattershot projectile at its swept contact point. Direct impact damage has already been applied.
  function shatterProjectile(p, segmentT = 1) {
    const ammo = SPECIAL_AMMO_TYPES[p.specialAmmoId];
    if (!ammo?.shatter) return false;
    const t = Math.max(0, Math.min(1, Number(segmentT) || 0));
    const x = (p.prevX + (p.x - p.prevX) * t) / deps.TILE;
    const z = (p.prevY + (p.y - p.prevY) * t) / deps.TILE;
    const y = p.prevWorldY + (p.worldY - p.prevWorldY) * t;
    const area = p.areaId;
    const share = 1 / Math.max(1, Math.round(Number(p.def.projectileCount) || 1)); // One charge buys one burst's worth across a volley.
    const attacker = p.owner || deps.player;
    const now = performance.now();
    if (now - lastShatterSfxAt >= SHATTER_SFX_GAP_MS) {
      lastShatterSfxAt = now;
      window.AudioSystem?.playObjectSfxKeyAt?.('flaskImpact', x, z, area, y, SHATTER_SFX);
    }
    const flask = window.AlchemySystem?.RECIPE_DEFS?.[ammo.flaskRecipeId];
    if (ammo.shatter === 'blast') {
      const amount = Number(flask?.amount) || 10.5;
      window.Shattercasks?.blastFromFlask?.(area, x, z, {
        y, radius: ammo.radiusTiles, terrainRadius: ammo.radiusTiles, silent: true, // The quieter shatter cue above replaces the flask boom.
        damage: amount * share * RANGED_POWER_SCALE, minimumDamage: 2.5 * share * RANGED_POWER_SCALE, knockbackPxS: 68 * share * RANGED_POWER_SCALE, footingDamage: 7.5 * share * RANGED_POWER_SCALE, afflictionScale: 0.31 * share * RANGED_POWER_SCALE,
        reason: ammo.label, responsibleActor: attacker, killCreditAttacker: attacker, sourceId: p.itemKey,
        extraTargets: deps.companionObjects || window.Combat?.deps?.companionObjects,
      });
    } else {
      // Overlapping patches each burn on their own timer, so volley pellets landing together light only one.
      const lit = p.shatterGroup?.firePoints;
      if (!lit?.some(point => point.area === area && Math.hypot(point.x - x, point.y - y, point.z - z) < 1)) {
        lit?.push({ area, x, y, z });
        window.PersistentGroundFire?.ignite?.({ area, x, z, y, radius: ammo.radiusTiles, seconds: ammo.fireSeconds, burn: ammo.fireBurn, projectDown: true, source: 'fireFlask', killCreditAttacker: attacker });
      }
    }
    window.AlchemyFlasks?.shatterBurst?.(ammo.flaskRecipeId, { area, x, y, z, radiusTiles: ammo.radiusTiles });
    lastShatter = { ammoId: ammo.id, area, x, y, z, share };
    return true;
  }

  function projectileHit(p, maxSegmentT = 1, candidates = deps.hostileObjects) {
    const start = _projectileHitStart.set(p.prevX / deps.TILE, p.prevWorldY, p.prevY / deps.TILE);
    const end = _projectileHitEnd.set(p.x / deps.TILE, p.worldY, p.y / deps.TILE);
    const projectileRadius = projectileCollisionRadiusWorld(p); // Same opaque-pixel hitbox used by terrain, actors and breakable cover.
    const segmentLimit = Math.max(0, Math.min(1, Number(maxSegmentT) || 0));
    const findCover = () => window.NearbyVolumeCollision?.segmentHit?.(start, end, projectileRadius) || null; // Reads declared colliders too.
    const rawCoverHit = p.passIds ? window.WorldCollision.ignoring(p.passIds, findCover) : findCover();
    const coverHit = rawCoverHit && rawCoverHit.t <= segmentLimit + AIM_EPSILON ? rawCoverHit : null;
    if (p.showOnly) return coverHit ? { kind: 'cover', t: coverHit.t } : null;
    const shatterHit = window.Shattercasks?.projectileHit?.(start,end,projectileRadius,segmentLimit,p.areaId) || null; // Same swept-segment interval as actor/terrain impact: no tunneling or hitting a vase behind cover.
    const impactAt = t => { // Contact-specific damage and knockback; never sample the end-of-frame distance.
      const falloff = projectileFalloffMultiplier(p, t);
      const scaledDamage = p.def.damage * RANGED_POWER_SCALE * falloff * (Number.isFinite(p.damageScale) ? p.damageScale : 1) * (p.rangedEnchantment?.modifiers?.damage ?? 1);
      const damage = p.team === 'player' && p.def.rangedType === 'thrown' ? Math.max(0, scaledDamage) : Math.max(1, scaledDamage);
      const knockbackPxS = p.def.knockbackPxS * RANGED_POWER_SCALE * p.knockbackMul * falloff * (p.rangedEnchantment?.modifiers?.knockback ?? 1);
      return { damage, knockbackPxS };
    };
    if (p.team === 'player') {
      let nearest = nearestHostileHit(start, end, projectileRadius, p.areaId, null, candidates);
      if (nearest && nearest.interval.enter > segmentLimit + AIM_EPSILON) nearest = null;
      const fireLimit = Math.min(segmentLimit, coverHit?.t ?? segmentLimit, shatterHit?.t ?? segmentLimit, nearest?.interval.enter ?? segmentLimit);
      window.DungeonFire?.contactProjectile?.(p, start, end, fireLimit, projectileRadius); // Fire-reactive mechanisms obey the same swept, occlusion-capped projectile path.
      if (p.itemKey === 'torch' && p.dungeonFire) {
        // Player projectiles return from this branch. Torch contacts must run here,
        // before cover/actor early returns, and only up to the first physical hit.
        window.BanditCamps?.igniteTorchSegment?.(p.areaId,start,end,fireLimit,projectileRadius);
        window.TribeCamps?.igniteTorchSegment?.(p.areaId,start,end,fireLimit,projectileRadius);
        window.RuinedForts?.igniteTorchSegment?.(p.areaId,start,end,fireLimit,projectileRadius);
        window.BattleBarricades?.igniteTorchSegment(p.areaId,start,end,fireLimit,projectileRadius,p.passIds);
        window.DevRandomRuinHitPuzzles?.contactAdventuringTorchSegment?.(start,end,fireLimit,projectileRadius);
      }
      if (coverHit && (!nearest || coverHit.t <= nearest.interval.enter) && (!shatterHit || coverHit.t <= shatterHit.t)) {
        playProjectileImpactSfx(p, coverHit.t, true);
        return { kind: 'cover', t: coverHit.t, coverHit };
      }
      if (shatterHit && (!nearest || shatterHit.t <= nearest.interval.enter)) {
        window.Shattercasks.hitProjectile(shatterHit, true, p.owner || deps.player, {knockbackPxS:impactAt(shatterHit.t).knockbackPxS,direction:{x:end.x-start.x,z:end.z-start.z}}); // The player projectile branch proves wearer ownership for Flaskmaster; enemy projectiles never pass true.
        playProjectileImpactSfx(p,shatterHit.t);
        return {kind:'actor',t:shatterHit.t,shattercask:true};
      }
      if (!nearest) return null;
      const c = nearest.creature;
      const { damage, knockbackPxS } = impactAt(nearest.interval.enter);
      const power = impactPower(p, c, start, end, projectileRadius); // Winning actor only, after all cover checks.
      const healthBefore = Math.max(0, Number(c?.health) || 0); // Used after damage to detect the exact lethal ranged transition even though RangedWeapons owns its own damageCreature reference.
      // RangedWeapons.init receives separate deps from Combat.init. Use the live Combat damage adapter for player shots so wearable combat modifiers, skill/mastery interceptors, and damage attribution see the same hit. Enemy friendly-fire remains on the original independent callback.
      const playerDamageCreature = window.Combat?.deps?.damageCreature || deps.damageCreature; // Live player-shot damage route; the bare callback is a safe fallback during isolated module tests.
      const applyPlayerHit = () => playerDamageCreature(c, damage * (p.masteryDamageMultiplier ?? 1) * power.multiplier * Math.max(0, 1 + (power.headshotMastery?.stats?.damageMul || 0)), p.prevX, p.prevY, knockbackPxS * power.multiplier * Math.max(0, 1 + (power.headshotMastery?.stats?.knockbackMul || 0)), { tag: 'sharp', ranged: true, headshot: power.headshot, rangedHeadshotMastery: power.headshotMastery, rangedItemKey: p.itemKey, ammoId: p.ammoId, attacker: p.owner || deps.player, rangedTrinketDamageMultiplier: p.rangedTrinketDamageMultiplier, afflictionBonuses: power.afflictionBonuses, attackPower: Number(p.def?.attackPower) || 12, footingDamageMultiplier: p.footingDamageMultiplier });
      const applied = p.attackOutcomeGroup && window.ResourceSystem?.withAttackOutcome
        ? window.ResourceSystem.withAttackOutcome(p.attackOutcomeGroup.outcome, applyPlayerHit) : applyPlayerHit();
      if (applied === false) return { kind: 'actor', t: nearest.interval.enter, actor: c, rejected: true }; // Physical interception is distinct from a successful hit.
      playProjectileImpactSfx(p, nearest.interval.enter);
      const actualDamage = Math.max(0, healthBefore - Math.max(0, Number(c?.health) || 0));
      const es = window.EnchantmentSystem;
      if (p.itemKey !== 'torch' && es?.applyRangedImpact) es.applyRangedImpact(p.owner || deps.player, c, p.itemKey, actualDamage, power.headshot, p.rangedEnchantment);
      else if (p.itemKey !== 'torch') es?.applyRangedSpiritHeal?.(p.owner || deps.player, c, p.itemKey, actualDamage); // Compatibility with older standalone combat fixtures.
      applySpecialAmmoDebuff(c, p.specialAmmoId, power.multiplier, p.ammoShare);
      const killed = healthBefore > 0 && Math.max(0, Number(c?.health) || 0) <= 0; // Used to route mastery only on kills, matching mastery-policy's combat progression contract.
      const masteryPolicy = window.HobunjiMasteryPolicy; // Used to bypass the absent production awardRangedMastery callback while retaining it as a compatibility fallback.
      if (killed && typeof masteryPolicy?.recordRangedKill === 'function') masteryPolicy.recordRangedKill(p.itemKey, c, healthBefore);
      else deps.awardRangedMastery?.(p.itemKey);
      return { kind: 'actor', t: nearest.interval.enter, actor: c };
    }

    // Any player the segment crosses can be struck, nearest first — not only the local avatar.
    // Remote players are skipped when known to be in another area (the local one never is: single-player behaviour is unchanged).
    let playerInterval = null, struckPlayer = deps.player;
    for (const pl of deps.players || window.ActorRegistry?.getPlayers?.() || [deps.player]) {
      if (!pl || pl === p.owner || !projectileTargetEligible(pl, p.areaId, true)) continue;
      if (pl !== deps.player && p.areaId != null && window.ActorRegistry?.areaOf?.(pl) != null && window.ActorRegistry.areaOf(pl) !== p.areaId) continue;
      const iv = segmentHitboxInterval(start, end, actorHitbox(pl), projectileRadius);
      if (iv && iv.enter <= segmentLimit + AIM_EPSILON && (!playerInterval || iv.enter < playerInterval.enter)) { playerInterval = iv; struckPlayer = pl; }
    }
    let friendly = p.stagedTarget
      ? stagedTargetHit(p.stagedTarget, start, end, projectileRadius, p.areaId)
      : nearestHostileHit(start, end, projectileRadius, p.areaId, p.owner, candidates);
    if (friendly && friendly.interval.enter > segmentLimit + AIM_EPSILON) friendly = null;
    let nearest = playerInterval ? { kind: 'player', interval: playerInterval, actor: struckPlayer } : null;
    const petHit = nearestPlayerCompanionHit(start, end, projectileRadius, p.areaId); // Ground companions are separate actors, not part of the player hitbox.
    if (petHit && petHit.interval.enter <= segmentLimit + AIM_EPSILON &&
        (!nearest || petHit.interval.enter < nearest.interval.enter)) {
      nearest = { kind: 'companion', interval: petHit.interval, actor: petHit.creature };
    }
    if (friendly && (!nearest || friendly.interval.enter < nearest.interval.enter)) {
      nearest = { kind: 'hostile', interval: friendly.interval, actor: friendly.creature };
    }
    const fireLimit = Math.min(segmentLimit, coverHit?.t ?? segmentLimit, shatterHit?.t ?? segmentLimit, nearest?.interval.enter ?? segmentLimit);
    window.DungeonFire?.contactProjectile?.(p, start, end, fireLimit, projectileRadius); // Enemy-held Dungeon Fire remains visual-only; the module rejects non-player projectiles.
    if (coverHit && (!nearest || coverHit.t <= nearest.interval.enter) && (!shatterHit || coverHit.t <= shatterHit.t)) {
      playProjectileImpactSfx(p, coverHit.t, true);
      return { kind: 'cover', t: coverHit.t, coverHit };
    }
    if (shatterHit && (!nearest || shatterHit.t <= nearest.interval.enter)) {
      window.Shattercasks.hitProjectile(shatterHit, false, p.owner, {knockbackPxS:impactAt(shatterHit.t).knockbackPxS,direction:{x:end.x-start.x,z:end.z-start.z}});
      playProjectileImpactSfx(p,shatterHit.t);
      return {kind:'actor',t:shatterHit.t,shattercask:true};
    }
    if (!nearest) return null;
    const { damage, knockbackPxS } = impactAt(nearest.interval.enter);
    const power = impactPower(p, nearest.actor, start, end, projectileRadius); // NPC and player targets use the same headshot classification.
    if (nearest.kind === 'hostile' || nearest.kind === 'companion') {
      const friendlyFire = nearest.kind === 'hostile'; // A ground pet hit is hostile damage, not allied-projectile friendly fire.
      const applyActorHit = () => deps.damageCreature(nearest.actor, damage * power.multiplier, p.prevX, p.prevY, knockbackPxS * power.multiplier, {
        tag: 'sharp', ranged: true, headshot: power.headshot, rangedItemKey: p.itemKey, ammoId: p.ammoId,
        friendlyFire, attacker: p.owner || undefined, afflictionBonuses: power.afflictionBonuses,
        attackPower: Number(p.def?.attackPower) || 12, footingDamageMultiplier: p.footingDamageMultiplier,
      });
      const applied = p.attackOutcomeGroup && window.ResourceSystem?.withAttackOutcome
        ? window.ResourceSystem.withAttackOutcome(p.attackOutcomeGroup.outcome, applyActorHit) : applyActorHit();
      if (applied === false) return { kind: 'actor', t: nearest.interval.enter, actor: nearest.actor, rejected: true };
      playProjectileImpactSfx(p, nearest.interval.enter);
      if (friendlyFire) friendlyFireHits++;
      applySpecialAmmoDebuff(nearest.actor, p.specialAmmoId, power.multiplier, p.ammoShare);
      if (friendlyFire) lastEvent = `friendly-fire:${p.owner?.id || 'enemy'}->${nearest.actor.id || nearest.actor.name || 'hostile'}`; // Preserve the established friendly-fire diagnostic format.
      else lastEvent = `enemy-pet-hit:${p.owner?.id || 'enemy'}->${nearest.actor.id || nearest.actor.name || 'creature'}`; // Separate mobile-readable proof of hits on the player's ground pet.
      return { kind: 'actor', t: nearest.interval.enter, actor: nearest.actor };
    }
    const playerHitOpts = { tag: 'sharp', ranged: true, headshot: power.headshot, afflictionBonuses: power.afflictionBonuses, attackPower: Number(p.def?.attackPower) || 12, footingDamageMultiplier: p.footingDamageMultiplier, attacker: p.owner || null };
    const applyRangedPlayerHit = () => window.DamageAuthority ? window.DamageAuthority.hit(nearest.actor, damage * power.multiplier, p.prevX, p.prevY, knockbackPxS * power.multiplier, playerHitOpts) : deps.damagePlayer(damage * power.multiplier, p.prevX, p.prevY, knockbackPxS * power.multiplier, playerHitOpts); // Actual victim's damage authority.
    const applied = p.attackOutcomeGroup && window.ResourceSystem?.withAttackOutcome
      ? window.ResourceSystem.withAttackOutcome(p.attackOutcomeGroup.outcome, applyRangedPlayerHit) : applyRangedPlayerHit();
    if (applied === false) return { kind: 'actor', t: nearest.interval.enter, actor: nearest.actor, rejected: true };
    playProjectileImpactSfx(p, nearest.interval.enter);
    applySpecialAmmoDebuff(nearest.actor, p.specialAmmoId, power.multiplier, p.ammoShare);
    return { kind: 'actor', t: nearest.interval.enter, actor: nearest.actor };
  }

  // Projectile orientation begins from the exact immutable launch frame.
  // Authored projectile gravity may rotate that whole launch frame only by the
  // physical trajectory delta as the shot arcs downward; camera movement never
  // steers it. Spinning thrown weapons still rotate only the PNG child around
  // local Z, while non-spinning projectiles retain the small camera-readability
  // twist around their long axis.
  function updateProjectileVisual(p, dt) {
    p.visual.quaternion.copy(p.baseVisualQuaternion);
    if (p.projectileGravityWorldS2 > 0 && p.launchDirection?.isVector3) {
      _projectileCurrentFlightDir.set(p.vx / deps.TILE, p.vyWorld, p.vy / deps.TILE);
      if (_projectileCurrentFlightDir.lengthSq() > AIM_EPSILON) {
        _projectileCurrentFlightDir.normalize();
        _projectileTrajectoryDeltaQuaternion.setFromUnitVectors(p.launchDirection, _projectileCurrentFlightDir);
        p.visual.quaternion.premultiply(_projectileTrajectoryDeltaQuaternion); // Bend the sampled held transform along the ballistic arc while preserving its authored relative roll/facing.
      }
    }
    if (p.spinRateRad) {
      p.spinRad = (p.spinRad + p.spinRateRad * dt) % (Math.PI * 2);
      p.facePivot.rotation.y = 0;
      p.facePivot.rotation.z = p.spinRad;
      return;
    }
    p.facePivot.rotation.z = 0;
    if (p.lockLaunchAlignment) {
      p.facePivot.rotation.y = 0; // Legacy authored locked projectiles keep their launch-frame facing.
      return;
    }

    const cameraPos = activeCameraWorldPosition();
    if (!cameraPos || !p.facePivot) return;
    _projectileCameraDir.copy(cameraPos).sub(p.mesh.position);
    if (_projectileCameraDir.lengthSq() < AIM_EPSILON) return;
    _projectileInverseQuaternion.copy(p.visual.quaternion).invert();
    _projectileLocalCameraDir.copy(_projectileCameraDir).applyQuaternion(_projectileInverseQuaternion);
    // local +Y is sprite length. Project camera direction into XZ so this
    // adjustment is only a face/readability twist around that long axis.
    _projectileLocalCameraDir.y = 0;
    if (_projectileLocalCameraDir.lengthSq() < AIM_EPSILON) return;
    _projectileLocalCameraDir.normalize();
    const targetTwist = Math.atan2(_projectileLocalCameraDir.x, _projectileLocalCameraDir.z);
    const diff = deps.angleDiff(targetTwist, p.faceTwistRad);
    let desiredTwist = p.faceTwistRad;
    if (Math.abs(diff) > PROJECTILE_PERP_DEAD_RAD) {
      desiredTwist += diff - Math.sign(diff) * PROJECTILE_PERP_DEAD_RAD;
    }
    p.faceTwistRad += deps.angleDiff(desiredTwist, p.faceTwistRad) * Math.min(1, dt * 10);
    p.facePivot.rotation.y = p.faceTwistRad;
  }

  function settleProjectileAttack(p, cancelled = false) {
    const group = p.attackOutcomeGroup; // Cleared once at the real terminal impact/range/retirement boundary.
    if (!group) return;
    p.attackOutcomeGroup = null;
    group.cancelled ||= cancelled;
    if (--group.remaining === 0) window.ResourceSystem?.finishAttackOutcome?.(group.outcome, group.cancelled && !group.outcome.contact);
  }

  function disposeProjectile(p) {
    if (!p || p.dead) return;
    settleProjectileAttack(p, true); // Area transfers and owner retirement are not misses.
    window.DungeonFire?.disposeProjectile?.(p); // Remove attached embers and detached flame zones before projectile geometry is released.
    p.dead = true;
    p.mesh.userData.projectileRetired = true;
    p.mesh.parent?.remove(p.mesh);
    p.mesh.traverse(child => {
      releaseProjectileGeometry(child.geometry);
      releaseProjectileMaterial(child.material);
    });
    disposeProjectileTrails(p);
  }

  function updateProjectiles(dt) {
    if (!projectiles.length) return;
    const area = deps.getCurrentArea(); // All live projectiles below are from this area.
    const roster = deps.hostileObjects;
    const broadphase = window.CombatProjectileBroadphase;
    const rosterSize = roster?.size;
    let index = null, useGrid = false; // Build lazily only for a populated, multi-shot frame.
    if (broadphase && rosterSize > 32) {
      let flying = 0;
      for (const p of projectiles) if (!p.dead && !p.embedded && !p.stagedTarget && p.areaId === area && ++flying >= 4) { useGrid = true; break; }
    }
    function invalidateGrid() {
      if (index) broadphase.invalidate();
      index = null;
      // Any callback can move, spawn, revive or retire an actor; all subsequent
      // sweeps in this synchronous pass must consult the full current roster.
      useGrid = false;
    }
    for (const p of projectiles) {
      if (p.dead) continue;
      if (p.areaId !== area) { invalidateGrid(); disposeProjectile(p); continue; }

      if (p.embedded) {
        if (p.dungeonFire || p.fading) invalidateGrid(); // Retirement and fire callbacks may change live state.
        window.DungeonFire?.updateProjectile?.(p, dt); // Embedded burning weapons retain a short-lived flame until their normal fade/disposal.
        p.embeddedAgeS += dt;
        const normalFadeDurationS = Math.min(p.projectileFadeS, p.projectilePersistS);
        if (!p.fading && p.embeddedAgeS >= Math.max(0, p.projectilePersistS - normalFadeDurationS)) {
          invalidateGrid();
          startProjectileFade(p, 'lifetime', normalFadeDurationS);
        }
        if (p.fading) {
          p.fadeElapsedS += dt;
          setProjectileVisualOpacity(p, 1 - p.fadeElapsedS / Math.max(0.05, p.fadeDurationS));
          if (p.fadeElapsedS >= p.fadeDurationS) disposeProjectile(p);
        }
        continue;
      }

      p.prevX = p.x; p.prevY = p.y; p.prevWorldY = p.worldY;
      const dx = p.vx * dt, dy = p.vy * dt;
      const horizontalStepPx = Math.hypot(dx, dy);
      const priorDistancePx = p.distancePx;
      p.x += dx;
      p.y += dy;
      p.distancePx += horizontalStepPx;

      let gravityDt = 0;
      if (p.projectileGravityWorldS2 > 0 && p.distancePx > p.dropStartPx && horizontalStepPx > AIM_EPSILON) {
        const postDropPx = Math.max(0, p.distancePx - Math.max(priorDistancePx, p.dropStartPx));
        gravityDt = dt * Math.max(0, Math.min(1, postDropPx / horizontalStepPx));
      }
      p.worldY += p.vyWorld * dt - 0.5 * p.projectileGravityWorldS2 * gravityDt * gravityDt;
      if (gravityDt > 0) p.vyWorld -= p.projectileGravityWorldS2 * gravityDt;
      const stepLength = Math.hypot(dx, dy, (p.worldY - p.prevWorldY) * deps.TILE); // Full 3D range consumes vertical travel as well.
      const remaining = Math.max(0, p.maxDistancePx - p.flightDistancePx);
      const stepFraction = stepLength > 0 ? Math.min(1, remaining / stepLength) : 1; // Limit the *collision segment*, not only its lifetime.
      if (stepFraction < 1) {
        p.x = p.prevX + dx * stepFraction;
        p.y = p.prevY + dy * stepFraction;
        p.worldY = THREE.MathUtils.lerp(p.prevWorldY, p.worldY, stepFraction);
      }
      p.stepDistancePx = horizontalStepPx * stepFraction; // Horizontal distance still controls the authored gravity/drop onset.
      p.stepFlightDistancePx = stepLength * stepFraction; // Actual clipped 3D sweep used by contact falloff.
      p.distancePx = priorDistancePx + p.stepDistancePx;
      p.flightDistancePx = Math.min(p.maxDistancePx, p.flightDistancePx + p.stepFlightDistancePx);

      p.mesh.position.set(p.x / deps.TILE, p.worldY, p.y / deps.TILE);
      updateProjectileVisual(p, dt);
      if (p.dungeonFire) invalidateGrid(); // Fire mechanisms may synchronously affect the roster.
      window.DungeonFire?.updateProjectile?.(p, dt); // Keeps thrown metal-pixel embers and upright arrow flames attached to the live trajectory.

      const sweptTerrainImpact = terrainImpactForStep(p); // Uses the same height-aware collision for player and hostile shots.
      if (roster?.size !== rosterSize) invalidateGrid();
      if (useGrid && !index && !p.stagedTarget) index = broadphase.create(roster, actor => projectileTargetEligible(actor, area), actorHitbox);
      const hit = projectileHit(p, sweptTerrainImpact?.t ?? 1, index || roster); // Ground/solid terrain caps the actor sweep so a curved shot cannot damage something behind the first terrain contact.
      if (hit?.kind === 'actor') {
        invalidateGrid();
        if (hit.shattercask && p.attackOutcomeGroup) p.attackOutcomeGroup.outcome.contact = true; // A struck burden is not empty air.
        settleProjectileAttack(p);
        if (p.shatter) shatterProjectile(p, hit.t);
        disposeProjectile(p);
        continue;
      }
      const terrainImpact = hit?.kind === 'cover' ? hit : sweptTerrainImpact;
      if (terrainImpact) {
        invalidateGrid();
        settleProjectileAttack(p);
        hit?.coverHit?.onImpact?.(p); // A cover target reacts only once the live sweep selects it as the impact.
        const fraction = THREE.MathUtils.clamp(Number(terrainImpact.t) || 0, 0, 1); // Collision fraction identifies the last real terrain impact in world coordinates.
        lastTerrainImpact = {
          team: p.team, kind: terrainImpact.kind, weapon: p.itemKey, area: p.areaId,
          coverKind: terrainImpact.coverHit?.kind ?? null, coverKey: terrainImpact.coverHit?.key ?? null, // Mobile diagnostics identify which cover or dungeon target stopped the shot.
          x: THREE.MathUtils.lerp(p.prevX, p.x, fraction) / deps.TILE,
          y: THREE.MathUtils.lerp(p.prevWorldY, p.worldY, fraction),
          z: THREE.MathUtils.lerp(p.prevY, p.y, fraction) / deps.TILE,
        };
        // Only a burning adventuring torch's real ground/support collision starts the 3x3 tile fire.
        if(p.itemKey==='torch'&&p.dungeonFire&&p.team==='player'&&hit?.kind!=='cover'){
          const point=lastTerrainImpact;
          const floorY=liquidImpactSurfaceY(terrainImpact.kind,point,projectileCollisionRadiusWorld(p),p.prevWorldY,p.worldY,p.areaId);
          if(Number.isFinite(floorY))window.PersistentGroundFire?.ignite?.({area:p.areaId,x:point.x,z:point.z,y:floorY,square3x3:true,source:'adventuringTorch',killCreditAttacker:p.owner||deps.player});
        }
        if (hit?.kind !== 'cover') playProjectileImpactSfx(p, terrainImpact.t, true);
        if (p.shatter) shatterProjectile(p, terrainImpact.t);
        if (hit?.coverHit?.consume || !embedProjectile(p, terrainImpact)) disposeProjectile(p);
        continue;
      }
      if (p.flightDistancePx >= p.maxDistancePx) {
        invalidateGrid();
        settleProjectileAttack(p);
        disposeProjectile(p);
        continue;
      }
      updateProjectileTrails(p);
    }
    for (let i = projectiles.length - 1; i >= 0; i--) if (projectiles[i].dead) projectiles.splice(i, 1);
  }

  // Real vertical aim for a bandit's shot — targetPlayer.x/y (horizontal)
  // alone can't tell a level shot from one that needs to climb toward a
  // player up a tree. Mirrors playerAimSolution's own pitch derivation and
  // reuses the same muzzle-height convention as spawnProjectile's origin.
  // Staged duels aim from the two fighters' ground heights instead of building
  // both portrait hitboxes every frame; the arc reads the same at a distance.
  function stagedAimPitch(c, target) {
    const fromY = Number(deps.worldSurfaceY?.(c.x, c.y)) || 0;
    const toY = Number(deps.worldSurfaceY?.(target.x, target.y)) || 0;
    return Math.atan2(toY - fromY, Math.max(Math.hypot(target.x - c.x, target.y - c.y) / deps.TILE, AIM_EPSILON));
  }

  // Staged sight refreshes on a timer: in a duel both fighters keep moving, so
  // the movement-invalidated cache in banditLosStatus missed nearly every frame.
  const STAGED_LOS_REFRESH_MS = 900;
  function stagedLosStatus(c, target, def) {
    const now = performance.now();
    const area = deps.getCurrentArea?.();
    const cached = c._rangedStagedLos;
    if (cached && cached.target === target && cached.area === area && now - cached.at < STAGED_LOS_REFRESH_MS) return cached.result;
    const result = computeBanditLos(c, target, def);
    c._rangedStagedLos = { at: now, area, target, result };
    c._rangedLosDebug = { ...result, staged: true, at: now };
    return result;
  }

  // Both fighters offscreen: no load/fire animation or projectile, only the
  // same cadence, stamina and a damage roll.
  function abstractBanditVolley(c, target, itemKey, def, staging) {
    const aimAngle = Math.atan2(target.y - c.y, target.x - c.x);
    c.facing = aimAngle;
    if (c._rangedCooldownT > 0) return { aimAngle, moving: false, handled: true };
    if (def.rangedType !== 'thrown' && !isLoaded(itemKey, c)) {
      spendRangedLoadStamina(c, itemKey, def);
      setLoaded(itemKey, true, c);
      c._rangedCooldownT = Math.max(0.18, Number(def.reloadDurationS) || 0);
      return { aimAngle, moving: false, handled: true };
    }
    if (def.rangedType !== 'thrown') setLoaded(itemKey, false, c);
    const chargeS = def.rangedType === 'thrown' ? Math.max(0, Number(def.chargeWindupS) || 0) : 0;
    if (chargeS > 0) {
      // Hidden throws commit the same full pose cost as visible throws; ResourceSystem applies the actor's own perk once.
      window.ResourceSystem?.spendStamina?.(c, chargeStaminaCostForPose(1), `${def.label} charge`, {
        actionKind: 'offensiveHeldCharge', abilityId: 'thrownWeapon',
      });
    }
    c._rangedCooldownT = chargeS + Math.max(0.01, Number(def.fireDurationS) || 0.01) + 0.55; // Same cadence as a visible fire action plus its 0.55 s recovery.
    if (staging.rollAbstractHit(target)) {
      const count = Math.max(1, Math.round(def.projectileCount || 1));
      deps.damageCreature(target, Math.max(1, def.damage * RANGED_POWER_SCALE * count), c.x, c.y, def.knockbackPxS * RANGED_POWER_SCALE, {
        tag: 'sharp', ranged: true, rangedItemKey: itemKey, friendlyFire: true, attacker: c, stagedDuel: true, attackPower: Number(def.attackPower) || 12, footingDamageMultiplier: 0, // Ordinary NPC projectiles have zero Footing damage in the visible path too.
      });
    }
    return { aimAngle, moving: false, handled: true };
  }

  function banditAimPitch(c, targetPlayer) {
    const { start, end } = banditLosSegment(c, targetPlayer); // Shot pitch and NPC sight use the same world-space portrait centers.
    return Math.atan2(end.y - start.y, Math.max(Math.hypot(end.x - start.x, end.z - start.z), AIM_EPSILON));
  }

  function beginBanditAction(c, kind, targetPlayer, staged = false) {
    const itemKey = c.def.rangedWeaponKey;
    const def = defFor(itemKey);
    if (!def) return;
    c._rangedMode = true;
    const isThrownFire = kind === 'fire' && def.rangedType === 'thrown'; // NPC throws combine the authored held windup and release in one attack, without a crossbow-style load action.
    const chargeDurationS = isThrownFire ? Math.max(0, Number(def.chargeWindupS) || 0) : 0; // Used by release timing and the held spear/hatchet/dagger/kylie pose.
    const fireDurationS = Math.max(0.01, Number(def.fireDurationS) || 0.01); // Remaining release/recovery time after a thrown charge.
    const durationS = kind === 'fire' ? chargeDurationS + fireDurationS : def.reloadDurationS; // Crossbow, scatterbow and blowgun loading remains independent.
    const releaseAtS = kind === 'fire' ? chargeDurationS + fireDurationS * fireReleaseFrac(def) : null; // NPCs preserve their charge windup, then release on the first firing tick.
    c._rangedAction = { kind, t: 0, durationS, chargeDurationS, releaseAtS, fired: false, paidChargeCost: 0 };
    if (kind === 'load') {
      spendRangedLoadStamina(c, itemKey, def);
      setRangedLoadRegenBlocked(c, true);
    }
    // Reload starts at the current facing; the active action advances aim at the shared rate.
    c._rangedAimAngle = kind === 'load' ? (c.facing || 0) : Math.atan2(targetPlayer.y - c.y, targetPlayer.x - c.x);
    c._rangedAimPitch = kind === 'load' ? (c._rangedAimPitch || 0) : (staged ? stagedAimPitch(c, targetPlayer) : banditAimPitch(c, targetPlayer));
    if (kind === 'load') playRangedActionSfx(itemKey, 'load', c);
    lastEvent = `${c.id}:${itemKey}:${kind}-start`;
  }

  function banditLosSegment(c, targetPlayer) {
    const shooter = actorHitbox(c);
    const target = actorHitbox(targetPlayer);
    const start = shooter?.center?.clone?.() || new THREE.Vector3(c.x / deps.TILE, deps.worldSurfaceY(c.x, c.y) + 0.55, c.y / deps.TILE);
    const end = target?.center?.clone?.() || new THREE.Vector3(targetPlayer.x / deps.TILE, deps.worldSurfaceY(targetPlayer.x, targetPlayer.y) + 0.55, targetPlayer.y / deps.TILE);
    return { start, end };
  }

  function sightObjectIsVisible(object) {
    for (let node = object; node; node = node.parent) if (node.visible === false) return false;
    return true;
  }

  function sceneGeometrySightBlock(segment, ignoredOwner = null) {
    const obstacles = deps.getSightOccluders?.() || [];
    if (!obstacles.length) return null;
    _enemySightDirection.subVectors(segment.end, segment.start);
    const distance = _enemySightDirection.length();
    if (!(distance > 0.05)) return null;
    _enemySightDirection.multiplyScalar(1 / distance);
    _enemySightRaycaster.set(segment.start, _enemySightDirection);
    _enemySightRaycaster.near = 0.02;
    _enemySightRaycaster.far = Math.max(0.02, distance - 0.03); // Ignore the observer and target's own surface volumes.
    _enemySightHits.length = 0;
    _enemySightRaycaster.intersectObjects(obstacles, true, _enemySightHits);
    const hit = _enemySightHits.find(entry => entry?.object && sightObjectIsVisible(entry.object) && !belongsToInteractionOwner(entry.object,ignoredOwner));
    return hit ? { clear: false, kind: 'geometry', id: hit.object.name || 'opaque-geometry' } : null;
  }

  function belongsToInteractionOwner(object,owner) {
    if(!owner)return false;
    for(let node=object;node;node=node.parent)if(node===owner)return true;
    return false;
  }

  // Opt-in for world mechanisms: ordinary social/hostile focus keeps its existing rules.
  function interactionSightClear(hit,owner) {
    if(!hit?.rayOrigin||!hit?.rayDirection||!Number.isFinite(hit.distanceWorld))return false;
    const distance=Math.max(0,hit.distanceWorld-.035); // End just before the selected volume, not inside its own solid geometry.
    if(distance<.04)return true;
    const start=hit.rayOrigin,end=start.clone().addScaledVector(hit.rayDirection,distance);
    const shaftT=shaftCoverT(start,end,0);
    if(shaftT!==null&&shaftT<.985)return false;
    if(sceneGeometrySightBlock({start,end},owner))return false;
    const coverQuery=window.NearbyVolumeCollision?.segmentSightHit||window.NearbyVolumeCollision?.segmentHit;
    const cover=coverQuery?.call(window.NearbyVolumeCollision,start,end,0,owner);
    if(cover&&cover.t<.985&&!belongsToInteractionOwner(cover.object,owner))return false;
    const floorT=dynamicSupportHitT(start,end,0);
    return floorT===null||floorT>=.985;
  }

  function computeBanditLos(c, targetPlayer, def) {
    const segment = banditLosSegment(c, targetPlayer);
    const radiusWorld = projectileAimRadiusWorld(def); // Narrow thrown weapons may see/shoot across a cliff edge that their transparent PNG plane overlaps.
    const shaftT = shaftCoverT(segment.start, segment.end, radiusWorld); // Enemy sight uses the same occupied cells as shots.
    if (shaftT !== null && shaftT < 0.985) return { clear: false, kind: 'tile', id: 'shaft-wall' };
    const geometryHit = sceneGeometrySightBlock(segment);
    if (geometryHit) return geometryHit;
    const coverQuery = window.NearbyVolumeCollision?.segmentSightHit || window.NearbyVolumeCollision?.segmentHit;
    const coverHit = def.structuralOnly ? null : coverQuery?.call(window.NearbyVolumeCollision, segment.start, segment.end, radiusWorld) || null; // Prefer the setting-independent sight query; older isolated previews can still use the projectile query.
    if (coverHit && coverHit.t < 0.985) return { clear: false, kind: 'cover', id: coverHit.object?.name || coverHit.key || coverHit.kind || 'cover' };
    const supportT = dynamicSupportHitT(segment.start, segment.end, radiusWorld); // Stacked floor slabs occlude genuine sightlines.
    if (supportT !== null && supportT < 0.985) return { clear: false, kind: 'floor', id: 'elevated-floor' };

    let ally = null;
    for (const other of (def.ignoreActors ? [] : (deps.hostileObjects || []))) {
      if (other === c || other === targetPlayer || (c.id != null && other.id === c.id) || other.health <= 0 || (other.areaId && other.areaId !== deps.getCurrentArea())) continue; // The opposing tribe hunter is the intended target, not an allied blocker.
      const interval = segmentHitboxInterval(segment.start, segment.end, actorHitbox(other), radiusWorld);
      if (!interval || interval.enter <= 0.02 || interval.enter >= 0.985 || (ally && interval.enter >= ally.interval.enter)) continue;
      ally = { actor: other, interval };
    }
    if (ally) return { clear: false, kind: 'ally', id: ally.actor.id || ally.actor.name || 'ally' };

    const dxPx = (segment.end.x - segment.start.x) * deps.TILE;
    const dyPx = (segment.end.z - segment.start.z) * deps.TILE;
    const dWorldY = segment.end.y - segment.start.y;
    const distancePx = Math.hypot(dxPx, dyPx);
    const terrainStepTiles = Math.max(0.15, Number(def.losTerrainStepTiles) || BANDIT_LOS_TERRAIN_STEP_TILES);
    const stepPx = deps.TILE * terrainStepTiles; // Sight uses quarter-tile samples so a narrow wall crossing cannot fall between coarse projectile samples.
    if (distancePx > 0.001) {
      const ux = dxPx / distancePx, uy = dyPx / distancePx;
      const sampleCount = Math.max(2, Math.ceil(distancePx / stepPx)); // Always inspect at least the midpoint, including very close doorways.
      const firstT=1/sampleCount,lastT=(sampleCount-1)/sampleCount; // Preserve the original endpoint exclusions.
      const groundT = deps.projectileGridGround === true
        ? window.WorldCollision?.gridGroundSegmentHit?.(
          {x:(c.x+dxPx*firstT)/deps.TILE,y:segment.start.y+dWorldY*firstT,z:(c.y+dyPx*firstT)/deps.TILE},
          {x:(c.x+dxPx*lastT)/deps.TILE,y:segment.start.y+dWorldY*lastT,z:(c.y+dyPx*lastT)/deps.TILE},
          radiusWorld,deps.worldSurfaceY,deps.TILE,deps.getCurrentArea())
        : undefined; // Unproven or continuous floor adapters still sample.
      const groundAtT=groundT==null?groundT:firstT+(lastT-firstT)*groundT; // Original sightline fraction.
      for (let i = 1; i < sampleCount; i++) {
        const travel = distancePx * i / sampleCount;
        const x = c.x + ux * travel;
        const y = c.y + uy * travel;
        const rayWorldY = segment.start.y + dWorldY * (travel / distancePx); // AI visibility uses the same finite-height cover check as projectile flight.
        if (window.InteriorDoorTiles?.blocksBox?.(deps.getCurrentArea(), x / deps.TILE, y / deps.TILE, radiusWorld, rayWorldY, !!def.structuralOnly)) {
          return { clear: false, kind: 'door', id: 'closed-interior-door' }; // Closed authored doors are separate from the terrain grid and need their own opaque test.
        }
        if(groundAtT!==undefined){
          if(groundAtT!==null&&groundAtT<=i/sampleCount+1e-12)return {clear:false,kind:'ground',id:'raised-terrain'};
        }else{
          const groundY=deps.worldSurfaceY?.(x,y); // Continuous/native floor fallback.
          if(Number.isFinite(groundY)&&rayWorldY-radiusWorld<=groundY+.08)return {clear:false,kind:'ground',id:'raised-terrain'};
        }
        if (typeof deps.canOccupyAt === 'function' && !deps.canOccupyAt(x, y, radiusWorld * deps.TILE, rayWorldY, 'projectile')) {
          return { clear: false, kind: 'tile', id: 'solid-tile' };
        }
      }
    }
    return { clear: true, kind: 'clear', id: null };
  }

  function banditLosStatus(c, targetPlayer, def) {
    const now = performance.now();
    const cached = c._rangedLosCache;
    const moved = cached ? Math.hypot(c.x - cached.x, c.y - cached.y) : Infinity;
    const targetMoved = cached ? Math.hypot(targetPlayer.x - cached.tx, targetPlayer.y - cached.ty) : Infinity;
    const area = deps.getCurrentArea?.(); // Prevents visibility caching across scenes that reuse map coordinates.
    const shooterWorldY = actorHitbox(c)?.center?.y; // Updated when a stationary shooter climbs or jumps.
    const targetWorldY = actorHitbox(targetPlayer)?.center?.y;
    const heightStable = cached && Number.isFinite(shooterWorldY) && Number.isFinite(targetWorldY)
      && Math.abs(shooterWorldY - cached.shooterWorldY) < 0.04 && Math.abs(targetWorldY - cached.targetWorldY) < 0.04;
    if (cached && cached.area === area && cached.target === targetPlayer && heightStable
      && now - cached.at < BANDIT_LOS_CACHE_MS && moved < deps.TILE * 0.08 && targetMoved < deps.TILE * 0.08) return cached.result;
    const result = computeBanditLos(c, targetPlayer, def);
    c._rangedLosCache = { at: now, area, target: targetPlayer, x: c.x, y: c.y, tx: targetPlayer.x, ty: targetPlayer.y, shooterWorldY, targetWorldY, result };
    c._rangedLosDebug = { ...result, at: now };
    return result;
  }

  // Rare placement query: reuse real world occluders but not moving humanoids.
  function hasTerrainLineOfSight(observer,x,y,height=.55){
    if(!deps||!observer||!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(height)||!deps.worldSurfaceY)return true;
    const surface=deps.worldSurfaceY(x,y);
    if(!Number.isFinite(surface))return true;
    const target={x,y,__targetableHitbox:()=>({center:new THREE.Vector3(x/deps.TILE,surface+height,y/deps.TILE)})};
    return computeBanditLos(observer,target,{projectileRadiusPx:0,losTerrainStepTiles:.25,ignoreActors:true}).clear===true;
  }
  function hasLineOfSight(observer, target, forceRefresh = false) {
    if (!deps || !observer || !target) return true; // Missing optional runtime dependencies must not make every hostile blind.
    const now = performance.now();
    const area = deps.getCurrentArea?.() ?? null;
    const cached = observer._enemyVisibilityLosCache;
    const observerWorldY = actorHitbox(observer)?.center?.y ?? null; // Climbing/jumping changes visibility even when the actor's ground-plane X/Z does not move.
    const targetWorldY = actorHitbox(target)?.center?.y ?? null; // Height changes must invalidate cached wall/cover intersections too.
    const moved = cached ? Math.hypot(observer.x - cached.x, observer.y - cached.y) : Infinity;
    const targetMoved = cached ? Math.hypot(target.x - cached.tx, target.y - cached.ty) : Infinity;
    const observerHeightMoved = cached && Number.isFinite(observerWorldY) && Math.abs(observerWorldY - cached.observerWorldY) > 0.04;
    const targetHeightMoved = cached && Number.isFinite(targetWorldY) && Math.abs(targetWorldY - cached.targetWorldY) > 0.04;
    if (!forceRefresh && cached && cached.area === area && cached.target === target && now - cached.at < BANDIT_LOS_CACHE_MS
      && moved < deps.TILE * 0.08 && targetMoved < deps.TILE * 0.08 && !observerHeightMoved && !targetHeightMoved) return cached.clear;
    const result = computeBanditLos(observer, target, { projectileRadiusPx: 0, losTerrainStepTiles: 0.25 });
    observer._enemyVisibilityLosCache = {
      at: now, area, target, x: observer.x, y: observer.y, tx: target.x, ty: target.y,
      observerWorldY, targetWorldY, clear: !!result.clear,
    }; // Area, actor identity, and vertical pose prevent stale LOS across doors, target switches, or climbing.
    observer._enemyVisibilityLosDebug = { ...result, at: now }; // Available to mobile combat diagnostics without allocating a full scene report.
    return !!result.clear;
  }

  // Is an actor hidden from the player by a wall, a floor or a closed door?
  // Presentation (particles, the Quick Attack cue) treats that as off-screen.
  // Hidden needs both views blocked: from the player's own body, and from the
  // camera to the middle, head and either side of the actor. That way a camera
  // swinging behind a wall never drops the cues of someone in plain view. Small
  // cover (trees, props) and barred jail doors hide nobody.
  const HIDDEN_CACHE_MS = 160, HIDDEN_QUERY = { projectileRadiusPx: 0, losTerrainStepTiles: 0.25, ignoreActors: true, structuralOnly: true };
  const _viewer = { x: 0, y: 0, center: null, __targetableHitbox() { return this; } };
  const _viewed = { x: 0, y: 0, center: null, __targetableHitbox() { return this; } };
  function hiddenFromView(actor) {
    const player = deps?.player;
    if (!player || !actor || actor === player || !deps.worldSurfaceY || !Number.isFinite(actor.x + actor.y)) return false;
    const now = performance.now(), area = deps.getCurrentArea?.() ?? null, cached = actor._hiddenFromView;
    if (cached && cached.area === area && now - cached.at < HIDDEN_CACHE_MS) return cached.hidden;
    const hidden = !computeBanditLos(player, actor, HIDDEN_QUERY).clear && !cameraSees(actor);
    actor._hiddenFromView = { at: now, area, hidden };
    return hidden;
  }
  function cameraSees(actor) {
    const from = deps.getCameraPosition?.(), center = actorHitbox(actor)?.center;
    if (!from || !center) return false; // No camera to ask: the player's own view decides.
    _viewer.center = (_viewer.center || new THREE.Vector3()).copy(from);
    _viewer.x = from.x * deps.TILE; _viewer.y = from.z * deps.TILE;
    const dx = center.x - from.x, dz = center.z - from.z, flat = Math.hypot(dx, dz) || 1;
    for (const [side, up] of [[0, 0], [0, 0.35], [-0.3, 0], [0.3, 0]]) {
      _viewed.center = (_viewed.center || new THREE.Vector3()).set(center.x - dz / flat * side, center.y + up, center.z + dx / flat * side);
      _viewed.x = _viewed.center.x * deps.TILE; _viewed.y = _viewed.center.z * deps.TILE;
      if (computeBanditLos(_viewer, _viewed, HIDDEN_QUERY).clear) return true;
    }
    return false;
  }

  function repositionBanditForLos(c, targetPlayer, def, dt, los, staged = false) {
    const dx = targetPlayer.x - c.x, dy = targetPlayer.y - c.y;
    const distance = Math.hypot(dx, dy) || 1;
    const nx = dx / distance, ny = dy / distance;
    if (c._rangedLosSide !== 1 && c._rangedLosSide !== -1) c._rangedLosSide = ((String(c.id || '').length + Math.floor(c.x / deps.TILE)) & 1) ? 1 : -1;
    const side = c._rangedLosSide;
    const strafePx = deps.TILE * BANDIT_LOS_STRAFE_TILES;
    const targetX = c.x - ny * side * strafePx + nx * deps.TILE * 0.08;
    const targetY = c.y + nx * side * strafePx + ny * deps.TILE * 0.08;
    const beforeX = c.x, beforeY = c.y;
    const moving = deps.moveCreatureToward(c, targetX, targetY, c.def.chaseSpeed, dt);
    if (Math.hypot(c.x - beforeX, c.y - beforeY) < 0.01) c._rangedLosSide = -side;
    c._rangedAimAngle = Math.atan2(targetPlayer.y - c.y, targetPlayer.x - c.x);
    c._rangedAimPitch = staged ? stagedAimPitch(c, targetPlayer) : banditAimPitch(c, targetPlayer);
    c.facing = c._rangedAimAngle;
    if (staged) { losRepositions++; return moving; } // Skip the per-frame debug object copy as well.
    c._rangedLosDebug = { ...(c._rangedLosDebug || los), repositioning: true, side: c._rangedLosSide, at: performance.now() };
    losRepositions++;
    return moving;
  }

  function ledgesBlockMeleeApproach(c, target) {
    if (!deps?.worldSurfaceY || !target || !Number.isFinite(c.x) || !Number.isFinite(target.x)) return false;
    const fromY = deps.worldSurfaceY(c.x, c.y), toY = deps.worldSurfaceY(target.x, target.y); // Both actors' actual ground support levels, not model height or sprite plane size.
    if (!Number.isFinite(fromY) || !Number.isFinite(toY)) return false;
    if (Math.abs(fromY - toY) > 0.65) return true;
    const distancePx = Math.hypot(target.x - c.x, target.y - c.y);
    const steps = Math.min(12, Math.max(2, Math.ceil(distancePx / (deps.TILE * 0.4)))); // Bounded local probe only when evaluating close-range melee.
    let previousX = c.x, previousY = c.y; // The world navigation gate uses the previous support tile to reject abrupt height changes.
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = c.x + (target.x - c.x) * t, y = c.y + (target.y - c.y) * t;
      const support = deps.worldSurfaceY(x, y);
      if (Number.isFinite(support) && (support < Math.min(fromY, toY) - 0.65 || support > Math.max(fromY, toY) + 0.65)) return true; // Open gaps and intervening raised ridges block direct melee.
      if (deps.creatureCanEnterTile?.(c.def, x, y, previousX, previousY, c, true) === false) return true; // Reuse the real navigation gate with the actor and prior coordinate, not a directionless tile query.
      previousX = x; previousY = y;
    }
    return false;
  }

  function updateBanditAI(c, dt, targetPlayer, distToPlayer) {
    const itemKey = c.def?.rangedWeaponKey;
    const def = defFor(itemKey);
    if (!def || !targetPlayer) return null;
    c._rangedCooldownT = Math.max(0, (c._rangedCooldownT || 0) - dt);
    // NPC-vs-NPC fight the player is not part of (js/combat/npc-duel-staging.js).
    const staging = window.NpcDuelStaging;
    const staged = !!staging?.engage?.(c, targetPlayer);
    const action = c._rangedAction;
    if (action) {
      const previousActionT = action.t; // Prevent aim from advancing beyond the actual release instant.
      action.t += dt;
      if (action.kind !== 'fire' || ((c.rosterRecord?.mountSpecies || c.avatarRef?.riderMount) && !action.fired)) {
        const yaw = Math.atan2(targetPlayer.y - c.y, targetPlayer.x - c.x); // Mounted shooters track until release; unmounted fire owns its initial aim.
        const pitch = staged ? stagedAimPitch(c, targetPlayer) : banditAimPitch(c, targetPlayer); // Desired vertical aim.
        const combat = window.Combat; // Shared tracking and recovery owner.
        const distanceTiles = Math.hypot(targetPlayer.x - c.x, targetPlayer.y - c.y) / deps.TILE; // Tracking distance.
        const recovery = combat?.postAttackTurnMultiplier?.(c) ?? 1; // Recovery speed.
        const trackingDt = action.kind === 'fire' ? Math.min(dt, Math.max(0, (action.releaseAtS ?? action.durationS * fireReleaseFrac(def)) - previousActionT)) : dt; // Only the pre-release portion may track.
        const currentYaw = c._rangedAimAngle ?? c.facing ?? 0; // Previous aim.
        const yawDelta = Math.atan2(Math.sin(yaw - currentYaw), Math.cos(yaw - currentYaw)); // Shortest yaw error.
        const pitchDelta = pitch - (c._rangedAimPitch || 0); // Pitch error.
        c._rangedAimAngle = currentYaw + (combat?.alignmentTurnStep?.(yawDelta, trackingDt, distanceTiles, recovery) ?? yawDelta);
        c._rangedAimPitch = (c._rangedAimPitch || 0) + (combat?.alignmentTurnStep?.(pitchDelta, trackingDt, distanceTiles, recovery) ?? pitchDelta);
      }
      c.facing = c._rangedAimAngle ?? c.facing ?? 0; // Rendered aim and projectile yaw share one owner.
      if (action.kind === 'fire' && action.chargeDurationS > 0) {
        const chargePose = Math.max(0, Math.min(1, action.t / action.chargeDurationS)); // NPC thrown holds spend against the same pose-based cost curve as player Charged Breaker.
        const targetPaid = chargeStaminaCostForPose(chargePose);
        const segmentCost = Math.max(0, targetPaid - (Number(action.committedChargeCost) || 0)); // Track the pre-discount target independently of actual Stamina consumed.
        if (segmentCost > 0) {
          const payment = window.ResourceSystem?.spendStamina?.(c, segmentCost, `${def.label} charge`, {
            actionKind: 'offensiveHeldCharge', abilityId: 'thrownWeapon',
          });
          action.committedChargeCost = targetPaid; // One charged slice per visible pose, even when modifiers discount or tax the spend.
          action.paidChargeCost = (Number(action.paidChargeCost) || 0) + paymentTotal(payment);
        }
      }
      if (action.kind === 'fire' && !action.fired && action.t >= (action.releaseAtS ?? action.durationS * fireReleaseFrac(def))) {
        action.fired = true;
        if (c.isTribeHunter) c._tribeChargeS = 5; // Tribe hunters throw once, then get 5s to rush in with the melee weapon.
        if (def.rangedType !== 'thrown') setLoaded(itemKey, false, c); // A thrown weapon never enters the reload state; a fresh throwable is available after recovery.
        playRangedActionSfx(itemKey, 'fire', c);
        spawnVolley(itemKey, c.x, c.y, c._rangedAimAngle, 'bandit', c, null, c._rangedAimPitch || 0, staged ? { stagedTarget: targetPlayer } : { intendedTarget: targetPlayer });
        if (staged) staging.noteStagedShot();
      }
      if (action.t >= action.durationS) {
        if (action.kind === 'load') {
          setLoaded(itemKey, true, c);
          setRangedLoadRegenBlocked(c, false);
        }
        c._rangedAction = null;
        c._rangedCooldownT = action.kind === 'fire' ? 0.55 : 0.18;
      }
      return { aimAngle: c._rangedAimAngle, moving: false, handled: true };
    }

    const minRange = deps.TILE * 2.25;
    const maxRange = rangedAttackRadiusPx(c); // Stand-ground firing uses the full projectile travel envelope, not the home leash or a chase-to-range threshold.
    // distToPlayer is horizontal-only, so a target hiding straight overhead
    // (up a tree) reads as "close" even though melee can't actually touch
    // them — only drop to melee once melee could really land the hit.
    const ledgeSeparated = !staged && distToPlayer < minRange && ledgesBlockMeleeApproach(c, targetPlayer); // Don't switch to an impossible melee path just because two ledges are horizontally close.
    c._rangedLedgeSeparation = ledgeSeparated; // Read by mobile NPC ranged diagnostics.
    if (!c.rampartPost && distToPlayer < minRange && (staged || canMeleeReach(c, targetPlayer)) && !ledgeSeparated) { c._rangedMode = false; return null; } // A staged duel skips the ledge/reach probes.
    if (c._tribeChargeS > 0 && !c.rampartPost && !staged) {
      c._tribeChargeS -= dt; // Time-boxed, so a target the charge cannot reach gets thrown at again.
      // Height only: the straight-line obstacle probe would cancel the charge behind every tree the pathing can walk around.
      const rise = deps.worldSurfaceY ? Math.abs(deps.worldSurfaceY(c.x, c.y) - deps.worldSurfaceY(targetPlayer.x, targetPlayer.y)) : 0;
      if (!(rise > 0.65)) { c._rangedMode = false; return null; } // The melee AI owns the approach and the swing.
      c._tribeChargeS = 0;
    }
    c._rangedMode = true;
    const aimAngle = Math.atan2(targetPlayer.y - c.y, targetPlayer.x - c.x);
    const ordinaryBandit = c.enemyLoadoutKind?.startsWith('bandit:') === true; // Special archer/caster encounter variants retain their authored ranged standoff behavior.
    if (distToPlayer > maxRange) {
      if (!ordinaryBandit && !c.isTribeHunter) return { aimAngle, moving: false, handled: true, holdingRange: true };
      const moving = deps.moveCreatureToward(c, targetPlayer.x, targetPlayer.y, c.def.chaseSpeed, dt); // Out-of-range bandits close ground rather than stand outside their shooting envelope.
      c._banditTactic = 'ranged-pursuit';
      return { aimAngle, moving, handled: true, holdingRange: !moving };
    }

    if (staged && staging.bothHidden(c, targetPlayer)) return abstractBanditVolley(c, targetPlayer, itemKey, def, staging);
    const closeRange = Math.max(minRange * 1.45, Math.min(maxRange * 0.65, deps.TILE * 4.75)); // Keep a firing standoff without allowing ranged troops to stand across the entire hostile aggro radius.
    if ((ordinaryBandit || c.isTribeHunter) && !staged && distToPlayer > closeRange) {
      const approachSeconds = c._rangedApproachS || 0; // Capped sprint between shots; ensures they still periodically fire at a fleeing opponent.
      if (c._rangedCooldownT > 0 || approachSeconds < 1.15) {
        const moving = deps.moveCreatureToward(c, targetPlayer.x, targetPlayer.y, c.def.chaseSpeed, dt);
        c._rangedApproachS = approachSeconds + dt;
        if (moving) {
          c._banditTactic = 'ranged-pursuit';
          return { aimAngle, moving, handled: true, chasingRange: true };
        }
      }
    }
    if (c._rangedCooldownT <= 0) c._rangedApproachS = 0; // Once a shot is available, an obstructed approach falls back to ordinary sight/reload/shot logic.

    if (def.rangedType !== 'thrown' && !isLoaded(itemKey, c)) {
      if (c._rangedCooldownT <= 0) beginBanditAction(c, 'load', targetPlayer, staged);
      return { aimAngle, moving: false, handled: true };
    }

    const los = staged ? stagedLosStatus(c, targetPlayer, def) : banditLosStatus(c, targetPlayer, def);
    if (!los.clear) {
      const moving = repositionBanditForLos(c, targetPlayer, def, dt, los, staged);
      return { aimAngle: c._rangedAimAngle, moving, handled: true, seekingLos: true };
    }
    if (!staged) c._rangedLosDebug = { ...los, repositioning: false, at: performance.now() };
    if (c._rangedCooldownT <= 0) {
      const delta = Math.atan2(Math.sin(aimAngle - (c.facing || 0)), Math.cos(aimAngle - (c.facing || 0))); // Align before starting a shot.
      const step = window.Combat?.alignmentTurnStep?.(delta, dt, distToPlayer / deps.TILE, window.Combat?.postAttackTurnMultiplier?.(c) ?? 1) ?? delta; // Rate-limited yaw.
      c.facing = (c.facing || 0) + step;
      if (Math.abs(delta - step) <= Math.PI / 90) {
        c.facing = aimAngle;
        beginBanditAction(c, 'fire', targetPlayer, staged);
      }
      return { aimAngle: c.facing, moving: false, handled: true };
    }
    return { aimAngle, moving: false, handled: true };
  }

  function updateBanditVisual(c) {
    const holder = c._banditRangedToolHolder;
    if (!holder) return;
    holder.visible = !!c._rangedMode;
    if (!holder.visible) return;
    const θ = Math.PI / 2 - (c.facing ?? c._rangedAimAngle ?? 0); // Same logical-facing to visual-yaw basis as the player and bandit melee.
    const action = c._rangedAction;
    const def = defFor(c.def.rangedWeaponKey);
    if (!def) return;
    const thrown = def.rangedType === 'thrown'; // Used here to distinguish a visible held windup from a released projectile.
    if (thrown && action?.kind === 'fire' && action.fired) { holder.visible = false; return; } // Do not render a duplicate weapon in the NPC's hand after the projectile leaves it.
    const actionPose = action ? poseForAction(def, action.kind) : null;
    const neutral = thrown ? (def.chargePose?.neutral || actionPose?.neutral) : (actionPose?.neutral || idlePose(c.def.rangedWeaponKey, c));
    holder.scale.setScalar(Number.isFinite(Number(neutral?.scale)) ? Math.max(0.1, Number(neutral.scale)) : 1);
    let pose = neutral;
    if (action) {
      if (thrown && action.kind === 'fire' && action.chargeDurationS > 0 && action.t < action.chargeDurationS) {
        pose = lerpPose(def.chargePose?.neutral || def.firePose.neutral, def.chargePose?.windup || def.firePose.neutral, action.t / action.chargeDurationS);
      } else {
        const releaseT = thrown && action.kind === 'fire' ? Math.max(0, action.t - action.chargeDurationS) : action.t; // Starts at the authored held windup, then continues through strike/recovery.
        const releaseDurationS = thrown && action.kind === 'fire' ? Math.max(0.01, action.durationS - action.chargeDurationS) : action.durationS;
        pose = poseAtAction(def, action.kind, Math.min(1, releaseT / releaseDurationS), c.def.rangedWeaponKey,c._rangedGripKeyframeCache||={});
      }
    }
    const group = c.avatarRef.group;
    const bodyYawRad = THREE.MathUtils.degToRad(pose.bodyYaw || 0); // Shared idle head counter-turn follows the authored ranged stance.
    window.BanditCombat?.setBanditBodyYaw?.(c, bodyYawRad);
    const vθ = θ + bodyYawRad;
    group.rotation.y = vθ - (c.def.aimAngleOffset || 0);
    c.groupRot = group.rotation.y;
    const attach = window.SharedAttackPose;
    if (pose.headRelative && attach && c.avatarRef?.group) {
      // Head-anchored: the weapon's aperture mates with the species mouth point and the head supplies rotation and scale.
      const headFrame = c._banditHeadFrame ||= attach.createHeadFrame(THREE);
      if (attach.headFrame(headFrame, c.avatarRef.group)) {
        const weaponKey = c.def.rangedWeaponKey, userData = c.avatarRef.group.userData || {};
        if (c._banditApertureKey !== weaponKey) { // Resolved once per weapon, not per frame.
          c._banditApertureKey = weaponKey;
          c._banditAperture = window.HobunjiHandToolGrips?.apertureHolderPointForTool?.(weaponKey, 'ranged', { speciesId: userData.speciesId, gender: userData.gender }) || null;
        }
        attach.placeAtMouth(holder, headFrame, pose, Number.isFinite(Number(neutral?.scale)) ? Number(neutral.scale) : 1, c._banditAperture);
        window.BanditCombat?.applyRiderMount?.(c, holder);
        return;
      }
    }
    const rx = Math.cos(vθ), rz = -Math.sin(vθ), fx = Math.sin(vθ), fz = Math.cos(vθ);
    // Converted portrait root is model-center anchored; keep its raw hand scan.
    const modelHeight = Number(c.avatarRef?.modelHeight ?? group.userData?.portraitModelHeight) || 0.9;
    const handAttachY = Number(c.avatarRef?.handAttachY ?? group.userData?.handAttachY);
    const floorY = group.position.y - modelHeight / 2; // Converted bandit group is centered vertically.
    const baseY = floorY + (Number.isFinite(handAttachY) ? handAttachY : modelHeight / 2); // Raw hand anchor used by shared Y mapping.
    const baseX = Number(c.avatarRef.handAttachX ?? group.userData?.handAttachX ?? -0.34);
    holder.position.set(c.x / deps.TILE + rx * (baseX + pose.x) + fx * pose.z, baseY + pose.y, c.y / deps.TILE + rz * (baseX + pose.x) + fz * pose.z);
    const armLength = Number(c.avatarRef?.armLength ?? group.userData?.armLength); // Anatomical reach retained only as a backwards-compatible fallback.
    const poseOrbitScale = c.avatarRef?.poseOrbitAxes ?? group.userData?.poseOrbitAxes ?? Number(c.avatarRef?.poseOrbitScale ?? group.userData?.poseOrbitScale); // Per-axis { x, y, z } when the species authored one.
    const speciesId = c.avatarRef?.speciesId || group.userData?.speciesId || null; // Used by the shared portrait-height ratio.
    const gender = c.avatarRef?.gender || group.userData?.gender || 'male';
    const scaler = window.HobunjiSpeciesPoseScale;
    const poseModelHeight = c.avatarRef.poseModelHeight || modelHeight;
    const rigScaleY = c.avatarRef.poseRigScaleY || 1;
    const poseFrame = c.avatarRef._poseFrameCache ||= {}; // Per-avatar sphere/height cache (species-pose-scaling.js), shared with the melee swing.
    if (scaler?.transformPosePoint) {
      scaler.transformPosePoint(holder.position, {
        cx: group.position.x, cy: floorY + Number(c.avatarRef?.poseCentroidY ?? group.userData?.poseCentroidY ?? poseModelHeight / 2), cz: group.position.z, floorY, baseY,
        speciesId, gender, modelHeight:poseModelHeight, rigScaleY,
        armLength, poseOrbitScale, yawRad: vθ,
        gripAvatar:c.avatarRef.handRigAvatarRoot, // Same anatomical limits as the melee pose.
        gripPose:pose,gripToolKey:c.def.rangedWeaponKey,gripContext:'ranged',
        orbitOffset: window.HobunjiCharacterSpine?.orbitOffsetWorld(c.avatarRef?.spine, c.avatarRef?.rigScale?.x, rigScaleY) || null, // Same curled orbit centre as the melee swing.
      }, poseFrame);
    } else {
      scaler?.scalePointAroundCentroid?.(holder.position, group.position.x, group.position.y, group.position.z, armLength, poseOrbitScale, vθ);
    }
    c._rangedPoseCentroidScale = scaler?.scaleForPose?.(poseOrbitScale, armLength) ?? 1; // Debug only; projectile/reticle orientation remains untouched.
    c._rangedPoseHeightScale = poseFrame.heightRatio ?? scaler?.heightMetrics?.(speciesId, gender, poseModelHeight, rigScaleY)?.heightRatio ?? 1; // Debug proof that ranged bandits share player/editor authored-Y semantics.
    holder.rotation.set(THREE.MathUtils.degToRad(pose.pitch), vθ + THREE.MathUtils.degToRad(pose.yaw), THREE.MathUtils.degToRad(pose.roll), 'YXZ');
    if (attach && Math.abs(holder.scale.x - 1) > 1e-9) { // Hand-aligned: scale pivots on the main-hand grip, matching the player and the editor.
      const weaponKey = c.def.rangedWeaponKey, userData = group.userData || {};
      if (c._banditGripKey !== weaponKey) {
        c._banditGripKey = weaponKey;
        c._banditGrip = window.HobunjiHandToolGrips?.primaryGripHolderPointForTool?.(weaponKey, 'ranged', { speciesId: userData.speciesId, gender: userData.gender }) || null;
      }
      attach.anchorScaleAtPoint(holder, c._banditGrip, holder.scale.x);
    }
    window.BanditCombat?.applyRiderMount?.(c, holder); // Compound mounted riders hold the weapon from their saddle.
  }

  function cancelBanditAction(c) {
    if (c) {
      if (c._rangedAction?.kind === 'load') setRangedLoadRegenBlocked(c, false);
      c._rangedAction = null;
      c._rangedMode = false;
      delete c._rangedLosCache;
      delete c._rangedLosDebug;
    }
  }
  function retireOwnerProjectiles(owner) {
    if(!owner)return 0;
    let removed=0; // Explicit encounter teardown also retires airborne and embedded projectiles from these actors only.
    for(const p of projectiles)if(!p.dead&&p.owner===owner){disposeProjectile(p);removed++;}
    return removed;
  }
  function disposeOwner(c) { cancelBanditAction(c); if (c?._banditRangedToolHolder) c._banditRangedToolHolder.parent?.remove(c._banditRangedToolHolder); }

  function computeWouldHitTarget(key = deps?.getEquippedRangedKey?.()) {
    const def = defFor(key); // The held torch is ready without a ranged magazine or load state.
    if (!def || (key !== 'torch' && !isLoaded(key))) return null;
    const origin = key === 'torch' ? window.AdventuringTools?.getThrowAimOrigin?.() : null; // Sample only at the existing throttled HUD cadence.
    const solution = playerAimSolution(key, origin);
    if (!solution) return null;
    const { start, end } = shotSegment(solution, def);
    const radiusWorld = projectileAimRadiusWorld(def); // Same alpha-tight radius as live thrown projectiles after their PNG decodes.
    let first = null;
    const areaId = deps.getCurrentArea(); // Same hidden/downed/area admission as live projectiles.
    for (const actor of deps.hostileObjects) {
      if (!projectileTargetEligible(actor, areaId)) continue;
      const interval = segmentHitboxInterval(start, end, actorHitbox(actor), radiusWorld);
      if (interval && (!first || interval.enter < first.t)) first = { kind: 'hostile', t: interval.enter };
    }
    const shatter = window.Shattercasks?.projectileHit?.(start, end, radiusWorld, 1, deps.getCurrentArea());
    if (shatter && (!first || shatter.t < first.t)) first = { kind: 'shattercask', t: shatter.t };
    if (!first) return null;

    // A steep trajectory consumes range vertically too. Do not show a hit for a
    // target beyond the live projectile's 3D maximum flight envelope.
    const shotDistance = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z) * first.t;
    if (shotDistance > def.rangeTiles * RANGE_FALLOFF_DISTANCE_MULTIPLIER) return null;

    const targetPoint = start.clone().lerp(end, first.t); // Only the segment BEFORE the first candidate may obstruct it.
    const blocked = pastColliders(window.BattleBarricades?.shotPass(deps.player), () => {
      const cover = window.NearbyVolumeCollision?.segmentHit?.(start, targetPoint, radiusWorld); // Also reads declared colliders.
      return (cover && cover.t < 1 - AIM_EPSILON) || shaftCoverT(start, targetPoint, radiusWorld) !== null
        || dynamicSupportHitT(start, targetPoint, radiusWorld) !== null || !!steppedTerrainImpact(start, targetPoint, radiusWorld);
    });
    return blocked ? null : first.kind;
  }
  function wouldHitTarget(){
    const now=performance.now();
    const key = window.AdventuringTools?.isThrowAiming?.() ? 'torch' : deps?.getEquippedRangedKey?.(); // Same active item as the HUD, independent of the combat slot.
    const area = deps?.getCurrentArea?.(); // Same scene identity used by projectile collision.
    if(key===wouldHitCacheKey && area===wouldHitCacheArea && now-wouldHitCacheAt<WOULD_HIT_CACHE_MS){
      wouldHitCacheHits++;return wouldHitCacheValue;
    }
    wouldHitCacheAt=now;
    wouldHitCacheKey=key;
    wouldHitCacheArea=area;
    wouldHitCacheValue=computeWouldHitTarget(key);
    return wouldHitCacheValue;
  }
  function wouldHitHostile(){return wouldHitTarget()==='hostile';}
  function wouldHitShattercask(){return wouldHitTarget()==='shattercask';}

  function updateBanditAimLabel() {
    if (!deps?.isWeaponAiming?.()) {
      updateBanditAimLabel.nextDecisionAt = 0; // Instantly reacquire when aim is re-enabled.
      window.WorldPopupText?.clearAimLabel?.();
      return;
    }
    const nowMs = typeof performance === 'undefined' ? 0 : performance.now(); // Compatible with isolated runtime/test contexts without a browser clock.
    if (nowMs < (updateBanditAimLabel.nextDecisionAt || 0)) return;
    updateBanditAimLabel.nextDecisionAt = nowMs + 80; // Cosmetic target choice only; world label presentation stays frame-accurate.
    const focused = focusedHostile(deps.getAimLabelRangeWorld?.() ?? 14);
    const bandit = focused?.candidate?.data;
    if (!bandit?.isBandit || !bandit.avatarRef?.group) {
      window.WorldPopupText?.clearAimLabel?.();
      return;
    }
    // Shared combat AI does not imply bandit identity; keep non-bandit names alone.
    if (bandit.rootledoot || bandit.rootledootBig || bandit.enemyClass === 'rootledoot') {
      window.WorldPopupText?.setAimLabel?.(bandit.avatarRef.group, bandit.def?.label || bandit.name);
      return;
    }
    if (bandit.isTribeHunter || bandit.isPorakanekiHunter || bandit.isOmgurkuHunter || bandit.isBarbarian) {
      window.WorldPopupText?.setAimLabel?.(bandit.avatarRef.group, bandit.name || bandit.def?.label);
      return;
    }
    const rank = bandit.combatRoleLabel || window.BanditCombat?.RANK_LABEL?.[bandit.banditRank] ||
      String(bandit.banditRank || 'bandit').replace(/\b\w/g, letter => letter.toUpperCase());
    window.WorldPopupText?.setAimLabel?.(bandit.avatarRef.group, (bandit.name || 'Bandit') + (bandit.combatRoleLabel ? ' - ' : ' · ') + rank);
  }

  function update(dt) { updatePlayerAction(dt); updateProjectiles(dt); window.DungeonFire?.updateHeldVisual?.(dt); updateAmmoDebuffs(); updateBanditAimLabel(); }
  function playerLockRangePx(itemKey) { return (defFor(itemKey)?.rangeTiles || 7) * (deps?.TILE || 64); }

  window.RangedWeapons = {
    showShot,
    actorDebuffEntries,
    createThrownFlight, stepThrownFlight, predictThrownFlight, thrownAimDirection, thrownLobDirection,
    init, applyConfig, traceLiquidSegment, throwAdventuringTorch, launchQuickThrow, startPlayerAction, cancelPlayerAction, playerActionLabel,
    triggerPlayerVisual, playerWindupPoseProgress, releasePlayerHold, cancelPlayerHold, playerAttackSpeed,
    playerActionState: () => playerAction, // Borrowed read-only live state for animation consumers; unlike __rangedDebug this does not allocate/copy every frame.
    isPlayerThrownFireThroughStrike, fireReleaseFrac, fireWindupFrac, // Shared firing timeline for weapon animation and direct shoulder/hand drivers.
    isLoaded, setLoaded, update, updateBanditAI, updateBanditVisual,
    beginBanditAction, // Shared timing/charge setup for isolated loadout animation previews.
    POWER_SCALE: RANGED_POWER_SCALE, STAMINA_SCALE: RANGED_STAMINA_SCALE,
    rangedLoadStaminaCost, chargeStaminaCostForPose, // Shared balance helpers used by thrown-charge payment and regression coverage.
    cancelBanditAction, disposeOwner, retireOwnerProjectiles, playerLockRangePx, playerIdlePose: itemKey => idlePose(itemKey),
    isPlayerAttacking: () => playerAction?.kind === 'fire', // Lets shared body-facing logic distinguish firing from the visually similar reload action.
    hitchContext(area) {
      // Read only a bounded prefix on exceptional captures. Unlike the general
      // debug snapshot, this cannot initialize or normalize player ammo state.
      const limit = Math.min(projectiles.length, 128); // Maximum flight records examined per hitch.
      let embedded = 0, flying = 0, trailMeshes = 0, inArea = 0;
      const rows = []; // Up to 24 live local flights; primitive fields only.
      for (let i = 0; i < limit; i++) {
        const p = projectiles[i];
        if (!p || p.dead || p.areaId !== area) continue;
        inArea++;
        trailMeshes += p.trailMeshes?.length || 0;
        if (p.embedded) { embedded++; continue; }
        flying++;
        if (rows.length < 24) rows.push({ itemKey: typeof p.itemKey === 'string' ? p.itemKey.slice(0,120) : null,
          team: typeof p.team === 'string' ? p.team.slice(0,40) : null,
          x: Number.isFinite(p.x) ? p.x : null, y: Number.isFinite(p.y) ? p.y : null,
          vx: Number.isFinite(p.vx) ? p.vx : null, vy: Number.isFinite(p.vy) ? p.vy : null });
      }
      return { trackedProjectiles: projectiles.length, inspected: limit, truncated: limit < projectiles.length,
        inArea, embeddedProjectiles: embedded, flyingProjectiles: flying, trailMeshes, rows };
    },
    debugProjectileColliders: () => projectiles.filter(p => !p.dead && !p.embedded && p.areaId === deps?.getCurrentArea()).map(p => ({
      x: p.x / deps.TILE, y: p.worldY, z: p.y / deps.TILE, radius: projectileCollisionRadiusWorld(p),
      previous: { x: p.prevX / deps.TILE, y: p.prevWorldY, z: p.prevY / deps.TILE },
    })),
    wouldHitHostile,wouldHitShattercask, playerAimSolution, swingBlocked, actorHitbox, segmentHitboxInterval, headshotForImpact, hasLineOfSight, hasTerrainLineOfSight, hiddenFromView,
    focusCandidates, focusedHostile, interactionSightClear, meleeReachCheck, canMeleeReach,
    ammoChoices, activeAmmoId, setActiveAmmo, cycleAmmo, ammoActionLabel,
    engagementRangePx, rangedAttackRadiusPx,
    setBasicEffect, setSpecialSlot, isSpecialAmmoUnlocked, unlockSpecialAmmo, specialAmmoCount, grantSpecialAmmo, rollSpecialAmmoLoot,
    applySpecialAmmoDebuff,applySticky,movementSpeedMultiplier,movementDirectionMultiplier,
    equippedRangedKey: () => deps?.getEquippedRangedKey?.() || null,
    devBumpMastery: itemKey => deps?.devBumpToolMasteryLevel?.(itemKey),
    getLoadoutView: itemKey => ({ itemKey, mastery: rangedMastery(itemKey), loadout: JSON.parse(JSON.stringify(ammoLoadout(itemKey))), unlockedSpecialAmmo: [...(ensureAmmoState()?.unlockedSpecialAmmo || [])], specialAmmo: specialAmmoCount(), specialAmmoMax: SPECIAL_AMMO_MAX }),
    BASIC_AMMO_EFFECTS, SPECIAL_AMMO_TYPES,
    get lastTorchThrow() { return lastTorchThrow ? { ...lastTorchThrow } : null; }, // Public launch snapshot consumed by AdventuringTools' mobile debug report.
    get config() { return CONFIG; },
  };
  window.__rangedDebug = {
    get projectilePool() { return projectilePoolSnapshot(); }, // Read only when mobile diagnostics are opened.
    get hitboxWork() { return { builds: actorHitboxBuilds, reuses: actorHitboxReuses }; }, // Shared CPU-work evidence, available without browser devtools.
    get projectiles() { return projectiles.map(p => ({ itemKey: p.itemKey, team: p.team, ammoId: p.ammoId, x: p.x, y: p.y, vx: p.vx, vy: p.vy, worldY: p.worldY, vyWorld: p.vyWorld, distancePx: p.distancePx, flightDistancePx: p.flightDistancePx, projectileSpeedPxS: p.projectileSpeedPxS, projectileSpeedMultiplier: p.projectileSpeedMultiplier, projectileDropStartTiles: p.projectileDropStartTiles, projectileGravityWorldS2: p.projectileGravityWorldS2, lockLaunchAlignment: p.lockLaunchAlignment, embedded: p.embedded, embeddedAgeS: p.embeddedAgeS, impactKind: p.impactKind, fading: p.fading, fadeReason: p.fadeReason, launchTransformMode: p.launchTransformMode, facingSource: p.launchTransformMode === 'held-strike-plane' ? 'sampled-held-plane' : (p.fallbackEndFlip ? 'config-flip-fallback' : 'flight-frame'), spinAxis: p.spinRateRad ? 'png-local-z' : null, collisionRadiusWorld: projectileCollisionRadiusWorld(p), opaqueBounds: p.mesh?.userData?.projectilePlane?.userData?.opaqueBounds || null, trailAfflictionIds: [...p.trailAfflictionIds] })); },
    get playerAction() { return playerAction ? { ...playerAction, def: undefined, releaseAtS: playerAction.durationS * fireReleaseFrac(playerAction.def) } : null; },
    get lastEvent() { return lastEvent; },
    get lastAudioEvent() { return lastAudioEvent; },
    get lastTerrainImpact() { return lastTerrainImpact ? { ...lastTerrainImpact } : null; }, // Mobile debug: where and why the previous shot was blocked.
    get lastTorchThrow() { return lastTorchThrow ? { ...lastTorchThrow } : null; }, // Actual launch vector, sprite size, and source shown in mobile diagnostics.
    get heldVisualState() { return deps?.getHeldRangedVisualState?.() || null; },
    get aimPitchDeg() { return THREE.MathUtils.radToDeg(playerAimSolution()?.pitch ?? deps?.getPlayerAimPitch?.() ?? 0); },
    get aimSolution() {
      const aim = playerAimSolution();
      return aim ? {
        angleDeg: THREE.MathUtils.radToDeg(aim.angle), pitchDeg: THREE.MathUtils.radToDeg(aim.pitch),
        origin: { x: aim.origin.x, y: aim.origin.y, z: aim.origin.z },
        direction: { x: aim.direction.x, y: aim.direction.y, z: aim.direction.z },
        reticleTarget: aim.reticleTarget?.id || aim.reticleTarget?.name || aim.reticleTarget?.def?.id || null,
      } : null;
    },
    get actorHitboxes() {
      return [
        actorDebugHitbox('player', deps?.player),
        ...[...(deps?.hostileObjects || [])].filter(c => c.health > 0 && c.areaId === deps.getCurrentArea()).map((c, index) => actorDebugHitbox(c.id || c.name || `hostile-${index}`, c)),
        ...(deps?.npcWalkers || []).filter(npc => npc.area === deps.getCurrentArea()).map((npc, index) => actorDebugHitbox(npc.id || npc.name || `npc-${index}`, npc)),
      ].filter(Boolean);
    },
    get focusedHostile() {
      const focus = focusedHostile();
      return focus ? { id: focus.candidate.id || null, distanceWorld: focus.distanceWorld } : null;
    },
    get banditLos() {
      return [...(deps?.hostileObjects || [])].filter(c => c.health > 0 && c._rangedLosDebug).map(c => ({ id: c.id || c.name, ...c._rangedLosDebug }));
    },
    get npcRangedActions() {
      return [...(deps?.hostileObjects || [])].filter(c => c.health > 0 && c.def?.rangedWeaponKey).slice(0, 24).map(c => ({
        id: c.id || c.name, weapon: c.def.rangedWeaponKey, attackRadiusTiles: rangedAttackRadiusPx(c) / (deps?.TILE || 1), type: defFor(c.def.rangedWeaponKey)?.rangedType || 'reloadable',
        ledgeSeparated: !!c._rangedLedgeSeparation, action: c._rangedAction?.kind || 'idle', phase: c._rangedAction?.fired ? 'released' : (c._rangedAction?.kind === 'fire' ? 'windup' : c._rangedAction?.kind || 'idle'),
        chargedForS: c._rangedAction?.chargeDurationS || 0, releaseAtS: c._rangedAction?.releaseAtS ?? null, loaded: c._rangedLoaded !== false,
      })); // Mobile debug: inspect up to 24 active humanoids without holding references to unloaded actors.
    },
    get lastMeleeHeightBlock() { return deps?.getLastMeleeHeightBlock?.() || null; },
    get wouldHitHostile() { return wouldHitHostile(); },
    setPlayerLoaded: (itemKey, loaded) => setLoaded(itemKey, loaded),
    firePlayer: (itemKey) => startPlayerAction(itemKey),
    idlePose: itemKey => ({ ...idlePose(itemKey) }),
    snapshot: () => ({
      latestChange: 'Crossbow/scatterbow use the revised firing reach and matching unloaded rest offset; reload gestures and timings unchanged.',
      lastHeadshot,
      staminaCosts: { loadFraction: DEFAULT_RANGED_LOAD_STAMINA_FRACTION, thrownChargeReady: chargeStaminaCostForPose(window.Combat?.chargedBreakerData?.MIN_READY_POSE ?? HELD_CHARGE_MIN_READY_POSE), thrownChargeFull: chargeStaminaCostForPose(1), thrownChargeReadyPose: window.Combat?.chargedBreakerData?.MIN_READY_POSE ?? HELD_CHARGE_MIN_READY_POSE },
      lastEvent, lastAudioEvent, lastTerrainImpact: lastTerrainImpact ? { ...lastTerrainImpact } : null, lastTorchThrow, fireTriggerToProjectileMaxMs: MAX_FIRE_TRIGGER_TO_PROJECTILE_S * 1000, projectileDeadzoneDeg: PROJECTILE_PERP_DEAD_DEG, defaultProjectileSpeedMultiplier: DEFAULT_PROJECTILE_SPEED_MULTIPLIER,
      equippedRanged: deps?.getEquippedRangedKey?.() || null,
      activeAmmo: activeAmmoId(), lastShatter, specialAmmo: specialAmmoCount(), specialAmmoMax: SPECIAL_AMMO_MAX,
      playerDebuffs: { ...(deps?.player?._rangedAmmoDebuffs || {}) },
      playerStickySpeedMultiplier: movementSpeedMultiplier(deps?.player),
      activeProjectiles: projectiles.length,
      embeddedProjectiles: projectiles.filter(p => p.embedded && !p.dead).length,
      fadingEmbeddedProjectiles: projectiles.filter(p => p.embedded && p.fading && !p.dead).length,
      activeTrailMeshes: projectiles.reduce((sum, p) => sum + (p.trailMeshes?.length || 0), 0),
      projectilePool: projectilePoolSnapshot(),
      friendlyFireHits, losRepositions, wouldHitCacheHits,
      loaded: Object.fromEntries(playerLoaded),
    }),
  };
})();
