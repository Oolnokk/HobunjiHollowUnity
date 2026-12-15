// Additional ranged archetypes and dual-role melee/ranged weapon bridge.
//
// Thrown weapons reuse the existing held flask windup/release pose language and
// fire on input release. Blowguns keep the normal ranged load/fire state machine
// while owning copied, independently editable load/fire pose data.
(() => {
  'use strict';

  const VERSION = 18;
  const PATCH_RETRY_MS = 50; // Used while game.js finishes constructing generated metal weapon definitions.
  const PATCH_RETRY_LIMIT = 160; // Used to stop the bootstrap poll after roughly eight seconds instead of polling forever.
  const THROWN_TYPE = 'thrown';
  const BLOWGUN_TYPE = 'blowgun';
  const THROWN_PROJECTILE_DEFAULTS = Object.freeze({
    speedMultiplier: 1.25, // Slightly faster than the legacy/global 1.15 projectile pace.
    dropStartTiles: 6, // Reticle remains a trustworthy straight-line guide through roughly six horizontal tiles.
    gravityWorldS2: 8.5, // After dropStartTiles, the projectile bends downward progressively rather than snapping to a fixed lower angle.
    embedOnTerrain: true,
    persistS: 10,
    maxEmbedded: 3,
    fadeS: 0.65,
  });
  const STRAIGHT_PROJECTILE_DEFAULTS = Object.freeze({
    speedMultiplier: 1.15,
    dropStartTiles: Infinity,
    gravityWorldS2: 0,
    embedOnTerrain: false,
    persistS: 10,
    maxEmbedded: 3,
    fadeS: 0.65,
  });
  const BLOWGUN_FIRE_SPEED_MULTIPLIER = 2; // Scales only B'shuakauitl firing action time, preserving its authored strike/hold phase ratios and separate load time.
  const BLOWGUN_AFFLICTION_SCALE = 4; // Reciprocal direct-damage divisor and affliction buildup multiplier; shared by all blowgun registrations.
  const BLOWGUN_AFFLICTION_EFFECT_IDS = Object.freeze([
    'bleedingHealth', 'woundedStamina', 'congealedHealth', 'infectedStamina',
    'windedStamina', 'bruisedHealth', 'shatteredStamina', 'poisonedHealth', 'poisonedStamina', 'poisonedFooting', 'scentMarkedHealth',
  ]); // Used by Blowgun mastery to offer the full authored affliction set instead of a physical-damage-biased subset.
  const KYLIE_BLUNT_EFFECT_IDS = Object.freeze([
    'bruisedHealth', 'windedStamina', 'congealedHealth', 'shatteredStamina', 'knockback',
  ]); // Used by Kylie ranged mastery so its options mirror the game's blunt affliction family rather than sharp-style buildup.
  const DUAL_ROLE_SHAPES = Object.freeze({ kylie: THROWN_TYPE, dagger: THROWN_TYPE, fishingspear: THROWN_TYPE, hatchet: THROWN_TYPE, bshuakauitl: BLOWGUN_TYPE });
  const END_FLIPPED_THROW_SHAPES = new Set(['dagger', 'fishingspear']); // Uses the shared visible 180° in-plane tip↔handle flip from game/editor; no pose-channel rewrite.
  const NON_RANGED_SHAPES = new Set(['daggerSword']); // Used by rangedTypeFor() to hard-block dagger-swords even if stale or external code tags one with rangedType.
  const patchedItems = new Set(); // Registered ranged keys for diagnostics.
  const registeredDefinitions = new Map(); // NPC ensure calls reuse identical definition/config objects; explicit rebuilds still honor in-place tuning.
  let reusedNpcRegistrations = 0; // Mobile diagnostic counter for eliminated NPC registration work.
  const scaledAfflictionAliases = new Map(); // Used to carry per-shot buildup scaling through the existing projectile affliction map without changing raw damage.
  let thrownCharge = null; // Used to retain the active hold-release input until its matching release arrives.
  let pendingThrownHold = null; // Used to remember a thrown press that arrived (and is still held) while the previous throw was animating, so Neutral starts the next windup.
  let lastRelease = null; // Used by the mobile-accessible debug snapshot to explain the most recent thrown release.
  let wrapperInstalled = false; // Used to avoid wrapping RangedWeapons.startPlayerAction more than once.
  let inputBridgeInstalled = false; // Used to avoid duplicate global release listeners after hot reloads.
  let ammoProfileInstalled = false; // Used to install weapon-specific mastery choices only once while keeping the old ranged API compatible.
  let afflictionBridgeInstalled = false; // Used to avoid wrapping ResourceSystem.addAffliction more than once.
  let baseStartPlayerAction = null; // Used to invoke the original ranged fire state machine after a thrown hold releases.
  let basePlayerActionLabel = null; // Used to preserve ordinary crossbow/blowgun action labels.
  let baseSetBasicEffect = null; // Used by the profile-aware mastery validator after checking the current weapon's allowed choices.
  let baseAddAffliction = null; // Used by the scaled-affliction alias bridge to reach the normal ResourceSystem implementation.
  let baseBasicAmmoEffects = null; // Holds the ranged system's original effect objects so its closure-private payload builder can keep using them.
  let baseBasicAmmoDescriptors = []; // Immutable-ish plain copies used to build filtered UI/mastery choice lists without triggering affliction alias getters.

  function clonePose(pose = {}) {
    return {
      ...pose,
      shoulderAim: pose.shoulderAim ? { ...pose.shoulderAim } : undefined,
      secondaryGrip: pose.secondaryGrip ? { ...pose.secondaryGrip } : undefined,
    };
  }
  function clonePoseSet(source = {}) {
    return {
      neutral: clonePose(source.neutral),
      windup: clonePose(source.windup),
      strike: clonePose(source.strike),
    };
  }

  function withScale(pose, scale) { return { ...clonePose(pose), scale }; }

  function sharedThrowAnimation(shapeKey = null) {
    if (shapeKey === 'fishingspear' && window.HeldActionAnimations?.weaponThrowSpearSpin) return window.HeldActionAnimations.weaponThrowSpearSpin;
    return window.HeldActionAnimations?.weaponThrowSpin || {
      name: 'Weapon Throw (Spin)',
      style: 'chop',
      sequence: 'attack',
      durationS: 1.04,
      windupFrac: 0.49,
      strikeFrac: 0.57,
      holdFrac: 0.82,
      poses: {
        neutral: { x: -0.04, y: 0.29, z: -0.1, pitch: 47, yaw: 107, bodyYaw: -55, roll: 88, shoulderAim: { grip: true, palmNormal: true } },
        windup: { x: 0.41, y: 0.37, z: 0.42, pitch: -180, yaw: 139, bodyYaw: -152, roll: -92, shoulderAim: { grip: false, palmNormal: false } },
        strike: { x: -0.57, y: 0.33, z: 0.17, pitch: -25, yaw: -65, bodyYaw: 63, roll: -88, shoulderAim: { grip: true, palmNormal: false } },
      },
    };
  }

  const BLOWGUN_READY_FALLBACK = Object.freeze({
    x: 0, y: 0, z: 0, pitch: -180, yaw: 0, roll: 4, bodyYaw: 0, headRelative: true,
  }); // Used by the fire-pose defaults and missing-animation fallback: the mouth anchors the weapon and its barrel points along the head-forward ray.

  // Editable authored copies. These intentionally do not alias the Crossbow or
  // Drink objects: later tuning can change Blowgun without changing either source.
  const BLOWGUN_LOAD_POSE = {
    neutral: { x: 0, y: 0, z: 0, pitch: 10.31, yaw: 0, bodyYaw: 0, roll: 0, scale: 1.30 }, // Unloaded rest = the thrust-style rest a shovel uses in the shovel slot; syncBlowgunStance keeps it on SharedAttackPose's value.
    windup: { x: 0, y: -0.17, z: 0.09, pitch: 77, yaw: 0, bodyYaw: -10, roll: 0, scale: 1.30 },
    strike: { x: 0, y: 0.18, z: 0.08, pitch: -11, yaw: 0, bodyYaw: 7, roll: 0, scale: 1.30 },
  };
  const BLOWGUN_FIRE_POSE = {
    neutral: { ...BLOWGUN_READY_FALLBACK, scale: 1.30 },
    windup: { ...BLOWGUN_READY_FALLBACK, roll: 0, scale: 1.30 },
    strike: { ...BLOWGUN_READY_FALLBACK, scale: 1.30 },
  };

  function syncBlowgunStance() {
    const authored = window.HeldActionAnimations?.blowgunReady; // Uploaded blowgun tuning now owns its endpoints independently of drinking.
    const strike = BLOWGUN_READY_FALLBACK; // Missing authored data never inherits Drink's off-axis yaw.
    const shovelRest = window.SharedAttackPose?.STYLE_NEUTRAL_POSE?.thrust; // The one authority for the pose a shovel idles in outside the weapon slot.
    if (shovelRest) Object.assign(BLOWGUN_LOAD_POSE.neutral, { x: shovelRest.x, y: shovelRest.y, z: shovelRest.z, pitch: shovelRest.pitch, yaw: shovelRest.yaw, roll: shovelRest.roll, bodyYaw: shovelRest.bodyYaw });
    for (const phase of ['neutral', 'windup', 'strike']) {
      Object.assign(BLOWGUN_FIRE_POSE[phase], withScale(authored?.poses?.[phase] || strike, 1.30));
    }
  }

  function crossbowDefaults() {
    const crossbow = window.RangedWeapons?.config?.crossbow || {};
    return {
      projectileCount: Number(crossbow.projectileCount) || 1,
      spreadDeg: Number(crossbow.spreadDeg) || 0,
      damage: Number(crossbow.damage) || 16,
      speedPxS: Number(crossbow.speedPxS) || 720,
      rangeTiles: Number(crossbow.rangeTiles) || 9,
      projectileRadiusPx: Number(crossbow.projectileRadiusPx) || 7,
      knockbackPxS: Number(crossbow.knockbackPxS) || 130,
      staminaCost: Number(crossbow.staminaCost) || 10,
    };
  }

  function finiteOr(value, fallback) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
  }

  function authoredEffectIds(toolDef, fallback) {
    return Array.isArray(toolDef?.rangedBasicAmmoEffectIds) && toolDef.rangedBasicAmmoEffectIds.length
      ? [...toolDef.rangedBasicAmmoEffectIds]
      : [...fallback];
  }

  function projectileStatsForTool(toolDef, defaults = STRAIGHT_PROJECTILE_DEFAULTS) {
    const authoredEmbed = toolDef?.rangedProjectileEmbedOnTerrain;
    return {
      speedPxS: Number.isFinite(Number(toolDef?.rangedProjectileSpeedPxS)) ? Math.max(1, Number(toolDef.rangedProjectileSpeedPxS)) : null,
      projectileSpeedMultiplier: Math.max(0.05, finiteOr(toolDef?.rangedProjectileSpeedMultiplier, defaults.speedMultiplier)),
      projectileDropStartTiles: Math.max(0, finiteOr(toolDef?.rangedProjectileDropStartTiles, defaults.dropStartTiles)),
      projectileGravityWorldS2: Math.max(0, finiteOr(toolDef?.rangedProjectileGravityWorldS2, defaults.gravityWorldS2)),
      projectileEmbedOnTerrain: authoredEmbed == null ? defaults.embedOnTerrain : authoredEmbed === true,
      projectilePersistS: Math.max(0.05, finiteOr(toolDef?.rangedProjectilePersistS, defaults.persistS)),
      projectileMaxEmbedded: Math.max(1, Math.round(finiteOr(toolDef?.rangedProjectileMaxEmbedded, defaults.maxEmbedded))),
      projectileFadeS: Math.max(0.05, finiteOr(toolDef?.rangedProjectileFadeS, defaults.fadeS)),
    };
  }

  function thrownConfig(itemKey, toolDef) {
    const base = crossbowDefaults();
    const projectileStats = projectileStatsForTool(toolDef, THROWN_PROJECTILE_DEFAULTS);
    const shapeKey = shapeKeyFor(itemKey, toolDef);
    const animation = sharedThrowAnimation(shapeKey);
    const throwPoses = clonePoseSet(animation?.poses);
    const projectileSpins = animation?.projectileSpin !== false; // Generic Spin Throw tumbles in flight; the fishing spear's dedicated animation is the sole authored opt-out.
    const scale = Number(toolDef?.rangedScale) || 1.05;
    const releaseDurationS = Math.max(0.12, (animation.durationS || 1.04) * (1 - (animation.windupFrac ?? 0.49)));
    const releaseAtFrac = Math.max(0.01, Math.min(0.98,
      ((animation.releaseFrac ?? animation.strikeFrac ?? 0.57) - (animation.windupFrac ?? 0.49)) /
      Math.max(0.01, 1 - (animation.windupFrac ?? 0.49))
    ));
    const holdFrac = Math.max(releaseAtFrac, Math.min(0.99,
      ((animation.holdFrac ?? 0.82) - (animation.windupFrac ?? 0.49)) /
      Math.max(0.01, 1 - (animation.windupFrac ?? 0.49))
    ));
    const config = {
      ...base,
      ...projectileStats,
      speedPxS: projectileStats.speedPxS || base.speedPxS,
      label: toolDef?.label || 'Thrown Weapon',
      rangedType: THROWN_TYPE,
      attackPower: finiteOr(toolDef?.rangedAttackPower, window.WeaponShapeStats?.forKey?.(itemKey, toolDef)?.attackPower ?? 12), // Shared shape Attack Power also applies to thrown weapons.
      dmgType: toolDef?.dmgType === 'blunt' ? 'blunt' : 'sharp', // Used by RangedWeapons.playProjectileImpactSfx so a thrown hit sounds like the same weapon's melee hit.
      inputMode: 'hold-release',
      gripMode: animation.gripMode || 'palm-parallel',
      toolEndFlip: animation.toolEndFlip === true || END_FLIPPED_THROW_SHAPES.has(shapeKey),
      heldSpin: true,
      heldSpinBasisDeg: Number(animation.spinBasisDeg) || 0,
      heldSpinRevolutions: Math.max(0, Number(animation.spinRevolutions) || 2.5),
      throwDurationS: Number(animation.durationS) || 1.04,
      throwWindupFrac: Number.isFinite(Number(animation.windupFrac)) ? Number(animation.windupFrac) : 0.49,
      throwStrikeFrac: Number.isFinite(Number(animation.strikeFrac)) ? Number(animation.strikeFrac) : 0.57,
      throwHoldFrac: Number.isFinite(Number(animation.holdFrac)) ? Number(animation.holdFrac) : 0.82,
      projectileSprite: toolDef?.sprite || 'assets/toolsprites/kylie.png',
      projectileVisualStyle: projectileSpins ? 'spinningWeapon' : 'weapon',
      projectileWeaponShapeKey: shapeKey,
      projectileVisualWidthWorld: projectileSpins ? 0.5 : null,
      projectileSpinSource: projectileSpins ? 'fishingMace' : null,
      projectileLockLaunchAlignment: animation.projectileLockAlignment === true,
      projectileBasisDeg: Number(animation.projectileBasisDeg) || 0, // Carries an authored in-plane projectile correction independently of held spin and Tool End Flip.
      fireDurationS: releaseDurationS,
      fireSequence: 'attack',
      fireWindupFrac: 0,
      fireAtFrac: releaseAtFrac,
      fireHoldFrac: holdFrac,
      reloadDurationS: 0.01,
      reloadSequence: 'attack',
      reloadWindupFrac: 0,
      reloadStrikeFrac: 0.01,
      reloadHoldFrac: 0.01,
      // Idle uses the true neutral. Release starts from the already-held windup.
      loadPose: {
        neutral: withScale(throwPoses.neutral, scale),
        windup: withScale(throwPoses.neutral, scale),
        strike: withScale(throwPoses.neutral, scale),
      },
      firePose: {
        neutral: withScale(throwPoses.windup, scale),
        windup: withScale(throwPoses.windup, scale),
        strike: withScale(throwPoses.strike, scale),
      },
      chargePose: {
        neutral: withScale(throwPoses.neutral, scale),
        windup: withScale(throwPoses.windup, scale),
        // Release resumes at the held Windup boundary and must actually travel
        // to the authored Strike. Pointing Strike back at Windup made the hand
        // rig continue its release behavior while the visible weapon holder had
        // no Windup→Strike rotation to perform.
        strike: withScale(throwPoses.strike, scale),
      },
      chargeWindupS: Math.max(0.05, (animation.durationS || 1.04) * (animation.windupFrac ?? 0.49)),
    };
    if (shapeKey === 'kylie' || Array.isArray(toolDef?.rangedBasicAmmoEffectIds)) {
      config.basicAmmoEffectIds = authoredEffectIds(toolDef, KYLIE_BLUNT_EFFECT_IDS);
      config.afflictionProfile = toolDef?.rangedAfflictionProfile || 'blunt';
    }
    if (Number.isFinite(Number(toolDef?.rangedDamage))) config.damage = Number(toolDef.rangedDamage);
    return config;
  }

  function blowgunConfig(toolDef) {
    const base = crossbowDefaults();
    const animation = window.HeldActionAnimations?.blowgunReady; // Uses the complete authored loaded/fire export, including timing and grip mode.
    const projectileStats = projectileStatsForTool(toolDef, STRAIGHT_PROJECTILE_DEFAULTS);
    const afflictionScale = Math.max(1, finiteOr(toolDef?.rangedAfflictionScale, BLOWGUN_AFFLICTION_SCALE)); // One effective ratio drives both damage and buildup, including authored overrides.
    const baseDamage = Math.max(0, finiteOr(toolDef?.rangedDamage, base.damage)); // Authored rangedDamage is the unscaled damage, defaulting to the ordinary crossbow.
    return {
      ...base,
      ...projectileStats,
      speedPxS: projectileStats.speedPxS || base.speedPxS,
      damage: baseDamage / afflictionScale,
      label: toolDef?.label || 'Blowgun',
      rangedType: BLOWGUN_TYPE,
      attackPower: finiteOr(toolDef?.rangedAttackPower, 18), // B'shuakauitl is a status weapon, deliberately not a damaging dart.
      afflictionProfile: toolDef?.rangedAfflictionProfile || BLOWGUN_TYPE,
      basicAfflictionScale: afflictionScale,
      basicAmmoEffectIds: authoredEffectIds(toolDef, BLOWGUN_AFFLICTION_EFFECT_IDS),
      inputMode: 'load-fire',
      projectileSprite: toolDef?.rangedProjectileSprite || 'assets/toolsprites/arrow_short.png',
      reloadDurationS: 1.04,
      reloadSequence: 'attack',
      reloadWindupFrac: 0.55,
      reloadStrikeFrac: 0.56,
      reloadHoldFrac: 0.692,
      gripMode: animation?.gripMode || 'palm-parallel',
      fireDurationS: (animation?.durationS ?? 1.04) / BLOWGUN_FIRE_SPEED_MULTIPLIER,
      fireSequence: animation?.sequence || 'attack',
      fireWindupFrac: animation?.windupFrac ?? 0.05,
      fireAtFrac: animation?.strikeFrac ?? 0.08,
      fireHoldFrac: animation?.holdFrac ?? 0.17,
      firePose: clonePoseSet(BLOWGUN_FIRE_POSE),
      loadPose: clonePoseSet(BLOWGUN_LOAD_POSE),
    };
  }

  function toolDefinitions() { return window.Combat?.deps?.TOOL_ITEM_DEFS || null; }

  function shapeKeyFor(itemKey, def) {
    if (def?.shapeKey) return def.shapeKey;
    if (DUAL_ROLE_SHAPES[itemKey]) return itemKey;
    return null;
  }

  function rangedTypeFor(itemKey, def) {
    const shapeKey = shapeKeyFor(itemKey, def); // Used to apply both the explicit melee-only denylist and the shared dual-role lookup.
    if (NON_RANGED_SHAPES.has(shapeKey)) return null;
    return def?.rangedType || DUAL_ROLE_SHAPES[shapeKey] || null;
  }

  function addSlot(def, slot) {
    if (!Array.isArray(def.slots)) def.slots = [];
    if (!def.slots.includes(slot)) def.slots.push(slot);
  }

  function allowedBasicEffectIds(itemKey) {
    const configured = window.RangedWeapons?.config?.[itemKey]?.basicAmmoEffectIds;
    if (Array.isArray(configured) && configured.length) return configured;
    return baseBasicAmmoDescriptors.map(effect => effect.id);
  }

  function basicAmmoEffectsFor(itemKey = window.RangedWeapons?.equippedRangedKey?.()) {
    const allowed = new Set(allowedBasicEffectIds(itemKey));
    const config = window.RangedWeapons?.config?.[itemKey] || {};
    const highBuildup = Number(config.basicAfflictionScale) > 1;
    const shotNoun = config.rangedType === BLOWGUN_TYPE ? 'dart' : (config.rangedType === THROWN_TYPE ? 'throw' : 'shot');
    return baseBasicAmmoDescriptors
      .filter(effect => allowed.has(effect.id) && (!effect.onlyRangedType || effect.onlyRangedType === config.rangedType))
      .map(effect => ({
        ...effect,
        desc: highBuildup && effect.afflictionId
          ? `Each ${shotNoun} applies very high ${effect.label} buildup.`
          : effect.desc,
      }));
  }

  function sanitizeBasicLoadout(itemKey) {
    const effects = window.Combat?.deps?.getGearInventory?.()?.rangedAmmoLoadouts?.[itemKey]?.basicEffects;
    if (!effects) return false;
    const allowed = new Set(allowedBasicEffectIds(itemKey));
    let changed = false;
    for (const rank of [1, 3, 5]) {
      if (effects[rank] && !allowed.has(effects[rank])) {
        effects[rank] = null;
        changed = true;
      }
    }
    if (changed) window.Combat?.deps?.saveGearInventory?.();
    return changed;
  }

  function aliasToken(value) {
    return String(value || 'ranged').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'ranged';
  }

  function installAfflictionScalingBridge() {
    const rs = window.ResourceSystem;
    if (!rs?.AFFLICTIONS || typeof rs.addAffliction !== 'function') return false;
    if (afflictionBridgeInstalled) return true;
    baseAddAffliction = rs.addAffliction.bind(rs);
    rs.addAffliction = function rangedScaledAddAffliction(entity, id, amount, options) {
      const alias = scaledAfflictionAliases.get(id);
      if (!alias) return baseAddAffliction(entity, id, amount, options);
      return baseAddAffliction(entity, alias.realId, amount * alias.scale, options);
    };
    afflictionBridgeInstalled = true;
    return true;
  }

  function ensureScaledAfflictionAlias(realId, scale, profile) {
    if (!(scale > 1) || !realId) return realId;
    if (!installAfflictionScalingBridge()) return realId;
    const rs = window.ResourceSystem;
    const realDef = rs?.AFFLICTIONS?.[realId];
    if (!realDef) return realId;
    const roundedScale = Math.round(scale * 1000) / 1000;
    const aliasId = `__ranged_${aliasToken(profile)}_${String(roundedScale).replace('.', '_')}x_${realId}`;
    if (!scaledAfflictionAliases.has(aliasId)) {
      scaledAfflictionAliases.set(aliasId, { realId, scale: roundedScale, profile: profile || 'ranged' });
      rs.AFFLICTIONS[aliasId] = { ...realDef, rangedAliasFor: realId, rangedScale: roundedScale };
      const colors = window.ResourceRings?.AFFLICTION_COLORS;
      if (colors && Object.prototype.hasOwnProperty.call(colors, realId)) {
        try { colors[aliasId] = colors[realId]; } catch (_) { /* Cosmetic color table may be frozen; white trail fallback is harmless. */ }
      }
    }
    return aliasId;
  }

  function scaledAfflictionId(realId) {
    const ranged = window.RangedWeapons;
    const itemKey = ranged?.equippedRangedKey?.();
    const config = ranged?.config?.[itemKey];
    const scale = Number(config?.basicAfflictionScale) || 1;
    return scale > 1 ? ensureScaledAfflictionAlias(realId, scale, config?.afflictionProfile || config?.rangedType || itemKey) : realId;
  }

  function installAmmoProfiles() {
    const ranged = window.RangedWeapons;
    if (!ranged) return false;
    if (ammoProfileInstalled) {
      installAfflictionScalingBridge();
      return true;
    }
    if (!Array.isArray(ranged.BASIC_AMMO_EFFECTS) || typeof ranged.setBasicEffect !== 'function') return false;

    baseBasicAmmoEffects = ranged.BASIC_AMMO_EFFECTS;
    baseBasicAmmoDescriptors = baseBasicAmmoEffects.map(effect => ({
      id: effect.id,
      label: effect.label,
      desc: effect.desc,
      afflictionId: effect.afflictionId || null,
      onlyRangedType: effect.onlyRangedType || null,
      knockbackMul: effect.knockbackMul || 0,
    }));

    for (const effect of baseBasicAmmoEffects) {
      const descriptor = baseBasicAmmoDescriptors.find(entry => entry.id === effect.id);
      if (!descriptor?.afflictionId) continue;
      const realId = descriptor.afflictionId;
      Object.defineProperty(effect, 'afflictionId', {
        configurable: true,
        enumerable: true,
        get: () => scaledAfflictionId(realId),
      });
    }

    baseSetBasicEffect = ranged.setBasicEffect.bind(ranged);
    ranged.setBasicEffect = function profileAwareSetBasicEffect(itemKey, rank, effectId) {
      if (!basicAmmoEffectsFor(itemKey).some(effect => effect.id === effectId)) return false;
      return baseSetBasicEffect(itemKey, rank, effectId);
    };
    ranged.basicAmmoEffectsFor = basicAmmoEffectsFor;
    Object.defineProperty(ranged, 'BASIC_AMMO_EFFECTS', {
      configurable: true,
      enumerable: true,
      get: () => basicAmmoEffectsFor(ranged.equippedRangedKey?.()),
    });
    installAfflictionScalingBridge();
    ammoProfileInstalled = true;
    return true;
  }

  function patchItem(itemKey, def, npcOnly = false) {
    const shapeKey = shapeKeyFor(itemKey, def);
    const type = rangedTypeFor(itemKey, def);
    if (!def || !type || (type !== THROWN_TYPE && type !== BLOWGUN_TYPE)) return false;
    const ranged = window.RangedWeapons;
    if (!ranged?.config) return false;
    const previous = registeredDefinitions.get(itemKey);
    if (npcOnly && previous?.def === def && previous.config === ranged.config[itemKey] && previous.type === type) {
      reusedNpcRegistrations++;
      return false;
    }
    addSlot(def, 'ranged');
    def.rangedType = type;
    if (!def.animStyle) def.animStyle = 'ranged'; // Do not invoke the slot-aware setter on an already registered melee style.
    const config = type === THROWN_TYPE ? thrownConfig(itemKey, def) : blowgunConfig(def);
    ranged.config[itemKey] = config;
    registeredDefinitions.set(itemKey, { def, config, type });
    // Registration is not a gameplay reload/unload. Never overwrite an existing player's state.
    if (!npcOnly) sanitizeBasicLoadout(itemKey);
    patchedItems.add(itemKey);
    return !!shapeKey;
  }

  function patchGeneratedDefinitions({ npcOnly = false, keys = null } = {}) {
    const defs = toolDefinitions();
    if (!defs || !window.RangedWeapons?.config) return false;
    installAmmoProfiles();
    syncBlowgunStance();
    let changed = 0;
    for (const [itemKey, def] of keys ? keys.map(key => [key, defs[key]]) : Object.entries(defs)) {
      if (!def) continue;
      const type = rangedTypeFor(itemKey, def);
      if (!type) continue;
      if (patchItem(itemKey, def, npcOnly)) changed++;
    }
    if (!patchedItems.size) return false;
    if (changed && !npcOnly) {
      window.WeaponToolStances?.refreshDefinitions?.();
      window.Combat?.deps?.refreshActionBar?.();
    }
    if (changed) window.__farmLog?.(`[ranged-archetypes] patched ${changed} dual-role generated weapon definition(s).`, 'combat');
    return true;
  }

  function isThrown(itemKey) {
    return window.RangedWeapons?.config?.[itemKey]?.rangedType === THROWN_TYPE;
  }

  function beginThrownCharge(itemKey, source = 'ranged-action', pointerId = null) {
    if (window.GameplayInputRouter?.isAttackBlocked?.()) return false; // Prevent held throws starting under a contextual override.
    window.BandageSystem?.cancel?.('attack');
    if (!isThrown(itemKey)) return false;
    if (thrownCharge?.itemKey === itemKey) return true;
    if (window.RangedWeapons?.playerActionState?.()) {
      // Previous throw still animating: keep this held press queued and begin
      // the next windup the frame that throw returns to Neutral (see
      // resumePendingThrownHold). Its release clears the queue instead.
      pendingThrownHold = { itemKey, source, pointerId };
      return false;
    }
    pendingThrownHold = null;
    const def = window.RangedWeapons.config[itemKey];
    const attackSpeed = window.RangedWeapons.playerAttackSpeed?.(itemKey) || 1; // One tempo snapshot for the charge and its remaining release.
    thrownCharge = { itemKey, source, pointerId, startedAt: performance.now(), attackSpeed, paidChargeCost: 0, committedChargeCost: 0 }; // Tracks actual and pre-tax committed Stamina separately.
    window.RangedWeapons.setLoaded?.(itemKey, false);
    const totalS = Math.max(0.05, (Number(def.throwDurationS) || ((def.chargeWindupS || 0.5096) + (def.fireDurationS || 0.5304))) / attackSpeed);
    window.RangedWeapons.triggerPlayerVisual?.(totalS, {
      startedAtMs: thrownCharge.startedAt,
      sequence: 'attack',
      pose: def.chargePose,
      gripMode: def.gripMode,
      toolEndFlip: def.toolEndFlip === true,
      alignToReticle: true,
      held: true,
      windupFrac: def.throwWindupFrac ?? 0.49,
      strikeFrac: def.throwStrikeFrac ?? 0.57,
      holdFrac: def.throwHoldFrac ?? 0.82,
    });
    window.Combat?.deps?.refreshActionBar?.();
    lastRelease = { type: 'charge-start', itemKey, source, at: Date.now() };
    return true;
  }

  function thrownChargeCostForPose(poseCharge, itemKey) {
    const ranged = window.RangedWeapons;
    const effects = window.CombatProgression?.getEffects?.(itemKey, 'chargedBreaker') || { stats: {} }; // Reuses the charged-attack stamina modifier for the weapon currently being held.
    const shapeStats = window.WeaponShapeStats?.current?.() || { efficiency: 1 }; // Matches Charged Breaker's weapon-efficiency adjustment for the same pose-cost curve.
    const staminaCostMul = 1 + (Number(effects.stats?.staminaCostMul) || 0);
    const baseCost = ranged?.chargeStaminaCostForPose?.(poseCharge, staminaCostMul)
      ?? (() => { const pose = Math.max(0, Math.min(1, Number(poseCharge) || 0)); return (pose < 0.48 ? 0 : 24 + 30 * (pose - 0.48) / 0.52) * staminaCostMul; })(); // Backward-compatible fallback for isolated editor/test hosts without the runtime helper.
    return Math.max(0, baseCost / Math.max(0.05, Number(shapeStats.efficiency) || 1));
  }

  function payThrownChargeStamina(charge, poseCharge, reason = 'Thrown weapon charge') {
    if (!charge) return 0;
    const targetPaid = thrownChargeCostForPose(poseCharge, charge.itemKey);
    const remainder = Math.max(0, targetPaid - (Number(charge.committedChargeCost) || 0)); // Compare against committed pre-ResourceSystem cost, never the perk-discounted amount.
    if (!(remainder > 0)) return 0;
    const payment = window.ResourceSystem?.spendStamina?.(
      window.Combat?.deps?.player,
      remainder,
      reason,
      { actionKind: 'offensiveHeldCharge', abilityId: 'thrownWeapon' },
    );
    const paid = Math.max(0, Number(payment?.enhancedPaid || 0) + Number(payment?.spent || 0) + Number(payment?.excess || 0));
    charge.committedChargeCost = targetPaid; // Guarantees the same visible pose cannot be billed twice after discounts or enhanced Stamina.
    charge.paidChargeCost = (Number(charge.paidChargeCost) || 0) + paid;
    return paid;
  }

  function updateThrownChargeStamina() {
    const charge = thrownCharge;
    if (!charge) return;
    const player = window.Combat?.deps?.player; // Same actor whose held-charge Stamina transaction is being funded.
    const poseCharge = Number(window.RangedWeapons?.playerWindupPoseProgress?.());
    if (Number.isFinite(poseCharge)) payThrownChargeStamina(charge, Math.max(0, Math.min(1, poseCharge)), 'Thrown weapon charge (holding)');
    const hasEnhancedStamina = (window.ResourceSystem?.getEnhancedResources?.(player, 'stamina', {
      actionKind: 'offensiveHeldCharge', abilityId: 'thrownWeapon',
    }) || []).length > 0;
    if (player?.stamina <= 0 && !hasEnhancedStamina) releaseThrownCharge('stamina-depleted'); // Mirrors Charged Breaker's automatic release when neither ordinary nor enhanced Stamina can fund another charge segment.
  }

  function releaseThrownCharge(source = 'release') {
    if (window.GameplayInputRouter?.isAttackBlocked?.()) {
      cancelThrownCharge('contextual-input'); // Cancellation must not commit a throw or carry charge into the next press.
      return false;
    }
    const charge = thrownCharge;
    if (!charge) {
      // Released before the previous throw reached Neutral: nothing to throw.
      if (pendingThrownHold) { pendingThrownHold = null; lastRelease = { type: 'pending-hold-dropped', source, at: Date.now() }; }
      return false;
    }
    thrownCharge = null;
    const ranged = window.RangedWeapons;
    if (!ranged?.config?.[charge.itemKey] || typeof baseStartPlayerAction !== 'function') return false;
    const heldMs = Math.max(0, performance.now() - charge.startedAt);
    const liveCharge = Number(ranged.playerWindupPoseProgress?.());
    const timeFallback = Math.max(0, Math.min(1, heldMs / Math.max(1, (Number(ranged.config[charge.itemKey]?.chargeWindupS) || 0.5096) * 1000 / (charge.attackSpeed || 1))));
    const poseCharge = Number.isFinite(liveCharge) ? Math.max(0, Math.min(1, liveCharge)) : timeFallback;
    payThrownChargeStamina(charge, poseCharge, 'Thrown weapon charge (release)'); // Catch up the final partial frame exactly once, matching Charged Breaker's release settlement.

    // Same release contract as current Charged Breaker: freeze the charge at
    // the exact visible Neutral→Windup percentage, slice Windup/Strike to that
    // amplitude, then start directly at the Windup→Strike boundary.
    const releasedAtMs = performance.now(); // Both the visual release and projectile state begin at this exact boundary.
    ranged.releasePlayerHold?.({ poseProgress: poseCharge, startedAtMs: releasedAtMs });

    // Force the existing projectile state machine into fire without starting a
    // second animation. Raw projectile damage is scaled by the released pose percent.
    ranged.setLoaded?.(charge.itemKey, true);
    const fired = baseStartPlayerAction(charge.itemKey, { damageScale: poseCharge, suppressVisual: true, attackSpeed: charge.attackSpeed, startedAtMs: releasedAtMs });
    if (!fired) {
      ranged.setLoaded?.(charge.itemKey, false);
      ranged.cancelPlayerHold?.();
    }
    lastRelease = { type: fired ? 'released' : 'release-failed', itemKey: charge.itemKey, source, heldMs: Math.round(heldMs), poseCharge, at: Date.now() };
    window.__farmLog?.(`[ranged-archetypes] ${charge.itemKey} ${fired ? 'released' : 'release failed'} at ${Math.round(poseCharge * 100)}% visible windup (${source}).`, 'combat');
    return fired;
  }

  function cancelThrownCharge(reason = 'cancel') {
    pendingThrownHold = null;
    if (!thrownCharge) return false;
    const itemKey = thrownCharge.itemKey;
    thrownCharge = null;
    window.RangedWeapons?.setLoaded?.(itemKey, false);
    window.RangedWeapons?.cancelPlayerAction?.();
    window.RangedWeapons?.cancelPlayerHold?.();
    lastRelease = { type: 'cancelled', itemKey, source: reason, at: Date.now() };
    return true;
  }

  // Called each ranged update while a press is queued: once the previous
  // throw's playerAction has cleared (Strike back to Neutral), start the next
  // held windup immediately with the same input source/pointer.
  function resumePendingThrownHold() {
    const pending = pendingThrownHold;
    if (!pending || window.RangedWeapons?.playerActionState?.()) return false;
    if (window.GameplayInputRouter?.isAttackBlocked?.()) { pendingThrownHold = null; return false; }
    pendingThrownHold = null;
    if (window.RangedWeapons?.equippedRangedKey?.() !== pending.itemKey) return false;
    return beginThrownCharge(pending.itemKey, `${pending.source}-held-repeat`, pending.pointerId);
  }

  function installRangedWrapper() {
    const ranged = window.RangedWeapons;
    if (!ranged || wrapperInstalled) return !!ranged;
    baseStartPlayerAction = ranged.startPlayerAction.bind(ranged);
    basePlayerActionLabel = ranged.playerActionLabel.bind(ranged);
    ranged.startPlayerAction = function archetypeAwareStart(itemKey) {
      if (isThrown(itemKey)) return beginThrownCharge(itemKey);
      return baseStartPlayerAction(itemKey);
    };
    ranged.playerActionLabel = function archetypeAwareLabel(itemKey) {
      if (!isThrown(itemKey)) return basePlayerActionLabel(itemKey);
      if (thrownCharge?.itemKey === itemKey) return `Release ${ranged.config[itemKey]?.label || 'Throw'}`;
      if (window.__rangedDebug?.playerAction?.itemKey === itemKey) return `Throwing ${ranged.config[itemKey]?.label || 'Weapon'}…`;
      return `Throw ${ranged.config[itemKey]?.label || 'Weapon'}`;
    };
    if (typeof ranged.update === 'function') {
      const baseUpdate = ranged.update.bind(ranged);
      ranged.update = function archetypeAwareUpdate(dt) {
        const result = baseUpdate(dt);
        if (window.GameplayInputRouter?.isAttackBlocked?.() && thrownCharge) cancelThrownCharge('contextual-input');
        else updateThrownChargeStamina();
        if (pendingThrownHold) resumePendingThrownHold();
        return result;
      };
    }
    wrapperInstalled = true;
    return true;
  }

  function installInputBridge() {
    if (inputBridgeInstalled || typeof window === 'undefined') return;
    inputBridgeInstalled = true;

    // Native arch and semantic input own thrown presses and releases. This module only provides the charge API.
    // A lost release (alt-tab, app switch) must not leave the player parked in the
    // charging windup pose forever — same convention as combat-input.js's abortAllPresses.
    window.addEventListener('blur', () => { if (thrownCharge || pendingThrownHold) cancelThrownCharge('window-blur'); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && (thrownCharge || pendingThrownHold)) cancelThrownCharge('visibility-hidden');
    });

  }

  function bootstrap() {
    installRangedWrapper();
    installAmmoProfiles();
    installAfflictionScalingBridge();
    installInputBridge();
    let attempts = 0;
    const patchTimer = setInterval(() => {
      attempts++;
      installRangedWrapper();
      installAmmoProfiles();
      installAfflictionScalingBridge();
      if (patchGeneratedDefinitions() || attempts >= PATCH_RETRY_LIMIT) clearInterval(patchTimer);
    }, PATCH_RETRY_MS);
  }

  function equippedBlowgunTiming() {
    const ranged = window.RangedWeapons; // Used by mobile diagnostics to inspect the real live weapon config.
    const itemKey = ranged?.equippedRangedKey?.(); // Identifies the currently equipped ranged weapon for the timing snapshot.
    const def = ranged?.config?.[itemKey]; // Reads the generated archetype config actually consumed by player and NPC action scheduling.
    if (def?.rangedType !== BLOWGUN_TYPE) return null;
    return { fireDurationS: def.fireDurationS, triggerToShotS: def.fireDurationS * def.fireAtFrac, reloadDurationS: def.reloadDurationS };
  }

  window.HobunjiRangedWeaponArchetypes = {
    version: VERSION,
    patchGeneratedDefinitions,
    beginThrownCharge,
    releaseThrownCharge,
    cancelThrownCharge,
    isThrown,
    basicAmmoEffectsFor,
    activeThrownChargeItemKey: () => thrownCharge?.itemKey || null,
    // True while a thrown charge is held OR a held press is queued behind the
    // current throw animation — input release paths route to releaseThrownCharge.
    ownsThrownInput: () => !!(thrownCharge || pendingThrownHold),
    animations: {
      // These are mutable authored copies on purpose: the user can tune/export
      // Blowgun without changing the Crossbow or Drink source animations.
      blowgunLoad: BLOWGUN_LOAD_POSE,
      blowgunFire: BLOWGUN_FIRE_POSE,
      thrown: () => clonePoseSet(sharedThrowAnimation().poses),
    },
    debugSnapshot: () => ({
      version: VERSION,
      patchedItems: [...patchedItems],
      reusedNpcRegistrations,
      equippedRanged: window.RangedWeapons?.equippedRangedKey?.() || null,
      equippedType: window.RangedWeapons?.config?.[window.RangedWeapons?.equippedRangedKey?.()]?.rangedType || null,
      equippedBasicEffects: basicAmmoEffectsFor().map(effect => effect.id),
      scaledAfflictionAliases: Object.fromEntries([...scaledAfflictionAliases].map(([id, value]) => [id, { ...value }])),
      thrownCharge: thrownCharge ? { ...thrownCharge, heldMs: Math.round(performance.now() - thrownCharge.startedAt) } : null,
      lastRelease,
      blowgunBaseDamage: crossbowDefaults().damage, // Unscaled default used by blowgunConfig.
      blowgunRawDamage: crossbowDefaults().damage / BLOWGUN_AFFLICTION_SCALE,
      equippedBlowgunBalance: (() => {
        const config = window.RangedWeapons?.config?.[window.RangedWeapons?.equippedRangedKey?.()]; // Effective values for the mobile debug report, not a per-frame query.
        return config?.rangedType === BLOWGUN_TYPE ? { rawDamage: config.damage, attackPower: config.attackPower, afflictionScale: config.basicAfflictionScale, baseDamage: config.damage * config.basicAfflictionScale } : null;
      })(),
      blowgunAfflictionScale: BLOWGUN_AFFLICTION_SCALE,
      blowgunFireSpeedMultiplier: BLOWGUN_FIRE_SPEED_MULTIPLIER, // Exposes the effective firing-time scale in mobile debug without changing editor-authored pose data.
      blowgunFireTiming: equippedBlowgunTiming(), // Reports actual trigger-to-shot delay plus load/recovery timing when a blowgun is equipped.
      blowgunLoadSfx: window.AudioSystem?.combatSfxConfig?.()?.blowgunLoad?.url || null, // Identifies the real active dart-loading recording in mobile debug.
      blowgunLoadSource: 'crossbow-load-copy', blowgunLoadNeutralSource: 'shovel-thrust-rest',
      blowgunStanceSource: window.HeldActionAnimations?.blowgunReady ? 'blowgun-authored-mouth-to-reticle' : 'blowgun-head-forward-fallback',
    }),
  };
  window.__rangedArchetypeDebug = window.HobunjiRangedWeaponArchetypes;

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  else bootstrap();
})();
