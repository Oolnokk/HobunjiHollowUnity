// Shared species/gender weapon-pose orbit scaling.
//
// Attack poses remain authored in Mao'ao space. When the attachment rig has
// both shoulder targets, the weapon orbit is centred on their 3D midpoint.
// Its final diameter is twice the rendered arm reach plus the 3D shoulder
// separation. Older species-orbit multipliers remain only as fallback for
// characters whose shoulder geometry is unavailable.
//
// An entry is either one number (the same X/Y/Z multiplier: spherical scaling)
// or { x, y, z } for deliberately non-spherical, independently authored axes:
//   x  lateral (side-to-side) distance of the weapon from the body centre
//   z  forward/back distance
//   y  multiplier around the body centroid after rigger-derived body-height
//      mapping (1 = exactly the rigger's height mapping)
// A missing axis in an object is 1. X/Z are the pose's own axes, i.e. they turn
// with the character's facing (pass `yawRad` when the point is in world space).
(() => {
  'use strict';

  const CONFIG_ID = 'speciesPoseOrbitScales';
  const CONFIG_PATH = 'config/combat/species-pose-orbit-scales.json';
  const MAO_AO_ARM_LENGTH = 0.558; // Legacy fallback baseline only.
  const DEFAULT_CONFIG = Object.freeze({
    schema: 'hobunji_species_pose_orbit_scales.v1',
    species: Object.freeze({
      'mao-ao': Object.freeze({ male: 1, female: 0.9 }),
      'engh-sho': Object.freeze({ male: 0.7, female: 0.65 }),
      kenkari: Object.freeze({ male: 0.5, female: 0.4 }),
      rakakoan: Object.freeze({ male: 0.5, female: 0.4 }),
      mashtzarr: Object.freeze({ male: 0.8, female: 0.65 }),
      tletingan: Object.freeze({ male: 0.5, female: 0.47 }),
      nuhongan: Object.freeze({ male: 0.5, female: 0.47 }), // Same startup orbit as the authored JSON, even before its asynchronous load.
      longoran: Object.freeze({ male: 0.5, female: 0.47 }), // Avoid transient fallback to anatomy during avatar construction.
    }),
  });
  const ALIASES = Object.freeze({ ghoul: 'mao-ao' });
  const ORBIT_PARENTS = Object.freeze({'mao-ao-skeleton':'mao-ao','maskbound-guardian':'mao-ao','harlyao':'engh-sho','harlyao-skeleton':'harlyao','omgurku':'engh-sho'});
  const listeners = new Set();
  const clone = value => JSON.parse(JSON.stringify(value));

  function normalizeSpeciesId(value) {
    const key = String(value || '').trim().toLowerCase().replace(/_/g, '-');
    return ALIASES[key] || key;
  }
  function normalizeGender(value) {
    return String(value || 'male').trim().toLowerCase() || 'male';
  }
  function validScale(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  // Accepts a number or { x, y, z }; returns the axes, or null when the value is not usable.
  function axesFromValue(value) {
    const uniform = validScale(value);
    if (uniform != null) return { x: uniform, y: uniform, z: uniform };
    if (!value || typeof value !== 'object') return null;
    const x = validScale(value.x), y = validScale(value.y), z = validScale(value.z);
    if (x == null && y == null && z == null) return null;
    return { x: x ?? 1, y: y ?? 1, z: z ?? 1 };
  }
  // What is stored/exported: a plain number stays a number, an object keeps only its valid axes.
  function sanitizeEntry(value) {
    const uniform = validScale(value);
    if (uniform != null) return uniform;
    if (!value || typeof value !== 'object') return null;
    const out = {};
    for (const axis of ['x', 'y', 'z']) {
      const n = validScale(value[axis]);
      if (n != null) out[axis] = n;
    }
    return Object.keys(out).length ? out : null;
  }
  function normalizeConfig(raw) {
    const next = clone(DEFAULT_CONFIG);
    if (raw?.schema) next.schema = String(raw.schema);
    for (const [speciesId, genders] of Object.entries(raw?.species || {})) {
      const key = normalizeSpeciesId(speciesId);
      if (!key || !genders || typeof genders !== 'object') continue;
      next.species[key] = { ...(next.species[key] || {}) };
      for (const [gender, value] of Object.entries(genders)) {
        const entry = sanitizeEntry(value);
        if (entry != null) next.species[key][normalizeGender(gender)] = entry;
      }
    }
    next.schema = 'hobunji_species_pose_orbit_scales.v1';
    return next;
  }

  let config = normalizeConfig(DEFAULT_CONFIG);

  function scaleForArmLength(armLength) {
    const reach = Number(armLength);
    return Number.isFinite(reach) && reach > 0 ? reach / MAO_AO_ARM_LENGTH : 1;
  }
  // Per-axis orbit for a poseOrbitScale value (number or { x, y, z }); null falls back to arm length.
  function axesForPose(poseOrbitScale, armLength) {
    const arm = scaleForArmLength(armLength);
    return axesFromValue(poseOrbitScale) ?? { x: arm, y: arm, z: arm };
  }
  // Scalar compatibility view: a number now affects all three axes; an explicit object exposes X here.
  function scaleForPose(poseOrbitScale, armLength) {
    return axesForPose(poseOrbitScale, armLength).x;
  }
  function resolveAxes(speciesId, gender, armLength = null) {
    const key = normalizeSpeciesId(speciesId);
    const authored = axesFromValue(resolveAuthored(key, gender));
    return authored ?? axesForPose(null, armLength);
  }
  function resolveScale(speciesId, gender, armLength = null) {
    return resolveAxes(speciesId, gender, armLength).x;
  }
  // The stored entry exactly as authored (number or object), or null: lets inheritance copy it without flattening.
  function resolveAuthored(speciesId, gender) {
    let key = normalizeSpeciesId(speciesId);
    const g = normalizeGender(gender);
    while (key) {
      const entry = config.species?.[key]?.[g];
      if (entry != null) return clone(entry);
      key = ORBIT_PARENTS[key];
    }
    return null;
  }
  function setScale(speciesId, gender, value) {
    const key = normalizeSpeciesId(speciesId);
    const g = normalizeGender(gender);
    const entry = sanitizeEntry(value);
    if (!key || entry == null) return false;
    if (!config.species[key]) config.species[key] = {};
    config.species[key][g] = entry;
    const scale = axesFromValue(entry);
    for (const listener of listeners) {
      try { listener({ speciesId: key, gender: g, scale: scale.x, axes: scale, config: clone(config) }); } catch {}
    }
    return true;
  }
  function replaceConfig(raw) {
    config = normalizeConfig(raw);
    for (const listener of listeners) {
      try { listener({ kind: 'replace', config: clone(config) }); } catch {}
    }
    return clone(config);
  }
  function getConfig() { return clone(config); }
  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  // A numeric species orbit scale then scales the resulting X/Y/Z vector
  // about the visual centroid isotropically, AFTER the rigger maps portrait
  // height onto the character. Explicit axis scales can instead form an ellipsoid.
  //
  // PNGPlaneAvatar has already baked portraitScale + portraitVerticalPlacement
  // into modelHeight / handAttachY. HobunjiCharacterRigScale then scales the
  // assembled character around floor Y=0. Head scale/Y offset, age hunch, hand
  // scale, and foot scale are separate presentation layers and do not belong here.
  function resolveRigScaleY(speciesId, gender, explicit = null) {
    const direct = validScale(explicit);
    if (direct != null) return direct;
    const key = normalizeSpeciesId(speciesId);
    const g = normalizeGender(gender);
    const live = validScale(window.HobunjiCharacterRigScale?.scaleFor?.(key, g)?.y);
    if (live != null) return live;
    const profile = validScale(window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.[`${key}::${g}`]?.anatomy?.rigScaleY);
    if (profile != null) return profile;
    return validScale(window.HobunjiCharacterRigScaleDefaults?.scaleFor?.(key, g)?.y) ?? 1;
  }

  function portraitModelHeightFor(speciesId, gender, fallback = null) {
    const explicit = validScale(fallback);
    if (explicit != null) return explicit;
    const png = window.PNGPlaneAvatar;
    const cfg = window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar || {};
    const baseHeight = validScale(cfg.worldModelWidth) ?? validScale(cfg.modelWidth) ?? 0.9;
    const portraitScale = validScale(png?.avatarScaleMultiplierFor?.({ speciesId, gender }))
      ?? (() => {
        const key = normalizeSpeciesId(speciesId);
        const g = normalizeGender(gender);
        const raw = cfg.portraitScaleBySpecies?.[key];
        return validScale(raw && typeof raw === 'object' ? (raw[g] ?? raw.default) : raw) ?? 1;
      })();
    return baseHeight * portraitScale;
  }

  function heightMetrics(speciesId, gender, modelHeight = null, rigScaleY = null) {
    const targetModelHeight = portraitModelHeightFor(speciesId, gender, modelHeight);
    const targetRigScaleY = resolveRigScaleY(speciesId, gender, rigScaleY);
    const referenceModelHeight = portraitModelHeightFor('mao-ao', 'male');
    const referenceRigScaleY = resolveRigScaleY('mao-ao', 'male');
    const effectiveHeight = targetModelHeight * targetRigScaleY;
    const referenceHeight = referenceModelHeight * referenceRigScaleY;
    return {
      modelHeight: targetModelHeight,
      rigScaleY: targetRigScaleY,
      effectiveHeight,
      referenceModelHeight,
      referenceRigScaleY,
      referenceHeight,
      heightRatio: referenceHeight > 0 ? effectiveHeight / referenceHeight : 1,
    };
  }

  // Scales the horizontal offset (dx, dz) by sx along the pose's lateral axis and sz along its forward axis.
  // yawRad is the facing of the pose frame when the point is in world space (right = (cos, -sin), forward =
  // (sin, cos), as game.js builds its vRX/vFX); 0/omitted means the coordinates already ARE the pose frame
  // (editor rig space, avatar-local previews). Equal scales are rotation-invariant, so they skip the frame.
  function scaleHorizontal(dx, dz, sx, sz, yawRad) {
    const yaw = Number(yawRad);
    if (sx === sz || !Number.isFinite(yaw) || yaw === 0) return [dx * sx, dz * sz];
    const c = Math.cos(yaw), n = Math.sin(yaw);
    const a = (dx * c - dz * n) * sx; // lateral
    const b = (dx * n + dz * c) * sz; // forward
    return [a * c + b * n, -a * n + b * c];
  }

  // Compatibility surface retained for older callers. The uniform orbit
  // multiplier uses this same X/Y/Z centroid; transformPosePoint additionally
  // adjusts the vertical frame for actual portrait and body proportions.
  function scalePointAroundCentroid(point, cx, cy, cz, armLength, poseOrbitScale, yawRad = 0) {
    if (!point) return point;
    const axes = axesForPose(poseOrbitScale, armLength);
    const x = Number(point.x), y = Number(point.y), z = Number(point.z);
    if (![x, y, z, cx, cz].every(Number.isFinite)) return point;
    const [dx, dz] = scaleHorizontal(x - cx, z - cz, axes.x, axes.z, yawRad);
    const nextY = axes.y === 1 || !Number.isFinite(cy) ? y : cy + (y - cy) * axes.y;
    if (typeof point.set === 'function') point.set(cx + dx, nextY, cz + dz);
    else { point.x = cx + dx; point.y = nextY; point.z = cz + dz; }
    return point;
  }

  function unscalePointAroundCentroid(point, cx, cy, cz, armLength, poseOrbitScale, yawRad = 0) {
    if (!point) return point;
    const axes = axesForPose(poseOrbitScale, armLength);
    const x = Number(point.x), y = Number(point.y), z = Number(point.z);
    if (![x, y, z, cx, cz].every(Number.isFinite) || !(axes.x > 0) || !(axes.y > 0) || !(axes.z > 0)) return point;
    const [dx, dz] = scaleHorizontal(x - cx, z - cz, 1 / axes.x, 1 / axes.z, yawRad);
    const nextY = axes.y === 1 || !Number.isFinite(cy) ? y : cy + (y - cy) / axes.y;
    if (typeof point.set === 'function') point.set(cx + dx, nextY, cz + dz);
    else { point.x = cx + dx; point.y = nextY; point.z = cz + dz; }
    return point;
  }

  // World displacement of the orbit centre by a hunched spine (options.orbitOffset, from HobunjiCharacterSpine.orbitOffsetWorld), in the pose
  // frame: x sideways, y vertical (negative = lower), z forward. Null/absent for an upright character.
  const NO_ORBIT_OFFSET = Object.freeze({ x: 0, y: 0, z: 0 });
  function orbitOffsetOf(options) {
    const offset = options?.orbitOffset;
    return offset && [offset.x, offset.y, offset.z].every(Number.isFinite) ? offset : NO_ORBIT_OFFSET;
  }
  // The same offset with its horizontal part turned into world X/Z by the pose frame's facing (right = (cos, -sin), forward = (sin, cos));
  // yawRad 0/omitted means the coordinates already ARE the pose frame.
  function orbitShift(options, out) {
    const offset = orbitOffsetOf(options), yaw = Number(options?.yawRad) || 0;
    const c = Math.cos(yaw), n = Math.sin(yaw);
    out.x = offset.x * c + offset.z * n;
    out.y = offset.y;
    out.z = -offset.x * n + offset.z * c;
    return out;
  }
  const orbitShiftScratch = { x: 0, y: 0, z: 0 };

  // Resolve the exact shoulder targets used by ProceduralHandShoulderAim (the
  // attachment-rig profile is its first-choice source). Read live: rig-author
  // edits must affect the orbit without an avatar rebuild.
  function shoulderTargetsFor(speciesId, gender) {
    const characters = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters;
    const alias = window.hobunjiTransformSpeciesId?.(speciesId) || normalizeSpeciesId(speciesId);
    let key = alias;
    while (key) {
      const profile = characters?.[`${key}::${normalizeGender(gender)}`];
      const left = profile?.anchors?.leftHandShoulder?.position;
      const right = profile?.anchors?.rightHandShoulder?.position;
      if (left && right && [left.x, left.y, left.z, right.x, right.y, right.z]
        .every(value => Number.isFinite(value))) return { profile, left, right };
      key = ORBIT_PARENTS[key];
    }
    return null;
  }

  // Arm reach is solved in the portrait rig's Y/Z plane. When the character
  // has a non-uniform final X/Y scale, depth (Z) follows X while arm height
  // follows Y. Reproject the cached final rig reach by its actual components,
  // instead of multiplying the entire diagonal arm by rigScaleY.
  function renderedArmReach(reach, options, profile, rigX, rigY) {
    const modelHeight = validScale(options.modelHeight);
    const floorY = Number(options.floorY) || 0;
    const rawHandY = Number(options.baseY) - floorY;
    const posteriorY = modelHeight != null
      ? window.HOBUNJI_ATTACHMENT_RIG_MATH?.characterPosteriorY?.(profile?.posteriorRule, modelHeight, rawHandY)
      : null;
    if (!Number.isFinite(posteriorY)) return reach * rigY;
    const armOffset = Number(profile?.anatomy?.armLengthHeightPercentOffset);
    const wristY = posteriorY - modelHeight * (Number.isFinite(armOffset) ? armOffset : 0) / 100;
    const sourcePortraitScale = validScale(profile?.anatomy?.portraitScale);
    const activePortraitScale = validScale(options.portraitScaleMultiplier);
    const factor = sourcePortraitScale != null && activePortraitScale != null
      ? activePortraitScale / sourcePortraitScale : 1;
    const sourcePlacement = Number(profile?.anatomy?.portraitVerticalPlacementRatio);
    const activePlacement = Number(options.portraitVerticalPlacementRatio);
    const placementShift = Number.isFinite(sourcePlacement) && Number.isFinite(activePlacement)
      ? modelHeight * (activePlacement - sourcePlacement) : 0;
    let original = 0, rendered = 0, count = 0;
    for (const side of ['left', 'right']) {
      const shoulder = profile?.anchors?.[`${side}HandShoulder`]?.position;
      if (!shoulder) continue;
      const dy = wristY - (shoulder.y * factor + placementShift);
      const dz = -shoulder.z * factor;
      const length = Math.hypot(dy, dz);
      if (!(length > 1e-6)) continue;
      original += length;
      rendered += Math.hypot(dy * rigY, dz * rigX);
      count++;
    }
    return count && original > 0 ? reach * rendered / original : reach * rigY;
  }

  // Return the *rendered* sphere, not the old authored species scale. All
  // positions use the same floor-relative, pose-facing frame as the shoulder
  // targets; the optional spine shift is applied once, after this mapping.
  // armLength is the completed rigger reach (PNGPlaneAvatar.userData.armLength),
  // before the whole-character Y scale. The shoulder gap is a true 3D distance.
  // The part of the sphere that does not depend on where the character stands
  // or faces: shoulder midpoint (rig space), rig scales and the orbit scale.
  function shoulderOrbitFrame(options = {}, reference = referenceOrbitRadius) {
    const speciesId = options.speciesId, gender = options.gender;
    const shoulders = shoulderTargetsFor(speciesId, gender);
    const reach = validScale(options.armLength);
    if (!shoulders || reach == null) return null;
    const rigY = resolveRigScaleY(speciesId, gender, options.rigScaleY);
    const authoredRig = window.HobunjiCharacterRigScale?.scaleFor?.(speciesId, gender);
    const defaultRigY = resolveRigScaleY(speciesId, gender);
    const explicitRigX = validScale(options.rigScaleX);
    const rigX = explicitRigX ?? (
      Math.abs(rigY - defaultRigY) < 1e-8 ? validScale(authoredRig?.x) ?? 1 : rigY
    ); // If a caller supplies a different Y frame (e.g. world-space NPC), keep the two axes in that same frame.
    const { left, right } = shoulders;
    const midX = (left.x + right.x) / 2, midY = (left.y + right.y) / 2, midZ = (left.z + right.z) / 2;
    const shoulderGap = Math.hypot((left.x - right.x) * rigX, (left.y - right.y) * rigY, (left.z - right.z) * rigX);
    const finalArmLength = renderedArmReach(reach, options, shoulders.profile, rigX, rigY); // Complete 3D arm reach after X/Y rig scaling.
    const diameter = 2 * finalArmLength + shoulderGap;
    const referenceRadius = typeof reference === 'function' ? reference() : null;
    if (!(diameter > 0) || (reference !== null && !(referenceRadius > 0))) return null;
    // Keep the legacy midpoint envelope for portable authoring/inversion.
    // Its radius is NOT the reach of either individual arm. Cache both
    // unscaled shoulders and the side-specific anatomical limits separately.
    const math = window.HOBUNJI_ATTACHMENT_RIG_MATH;
    const rawHandY = Number(options.baseY) - (Number(options.floorY) || 0);
    const posteriorY = math?.characterPosteriorY?.(shoulders.profile?.posteriorRule, options.modelHeight, rawHandY); // Unscaled, floor-relative hip for posterior-relative grips.
    const avatar = options.gripAvatar; // Actual built avatar, when available; its individual dimensions supersede adult defaults.
    const data = avatar?.userData;
    const sideLength = side => validScale(math?.characterArmLength?.(shoulders.profile, options.modelHeight,
      rawHandY, side, data?.portraitScaleMultiplier ?? options.portraitScaleMultiplier,
      data?.portraitVerticalPlacementRatio ?? options.portraitVerticalPlacementRatio));
    const leftLength = sideLength('left'), rightLength = sideLength('right');
    const mean = leftLength && rightLength ? (leftLength + rightLength) / 2 : null;
    const space = window.HobunjiCharacterPortraitAnchorSpace;
    const metrics = avatar && space?.metricsForAvatarRoot?.(avatar, shoulders.profile);
    function arm(side, fallback, length) {
      // The individual shoulder can differ from the shared authored envelope,
      // especially for age, portrait-scale overrides and instance-specific rigs.
      const instance = data?.instanceHandShoulders?.[side];
      const bound = !finitePoint(instance) && metrics
        ? space.resolveAnchor?.(shoulders.profile, side+'HandShoulder', metrics) : null;
      const anchor = finitePoint(instance) ? instance : finitePoint(bound) ? bound : fallback;
      const measured = validScale(data?.armLengthBySide?.[side]);
      return { x:anchor.x, y:anchor.y, z:anchor.z, reach:measured ?? (mean ? reach*length/mean : reach) };
    }
    return { midX, midY, midZ, posteriorY, rigX, rigY, diameter, shoulderGap, finalArmLength, referenceRadius,
      left: arm('left', left, leftLength),
      right: arm('right', right, rightLength),
      scale: referenceRadius > 0 ? diameter / (2 * referenceRadius) : null };
    // A null reference requests the actual measured orbit, independent of Mao'ao anatomy.
  }

  // Rendered orbit radius of the canonical Mao'ao male: the denominator of every character's orbit scale.
  // It depends on no caller input, only on live config. null when that config is incomplete.
  function referenceOrbitRadius() {
    const reference = shoulderTargetsFor('mao-ao', 'male');
    const referenceHeight = portraitModelHeightFor('mao-ao', 'male');
    const referenceReach = validScale(window.HOBUNJI_ATTACHMENT_RIG_MATH?.characterArmLength?.(
      reference?.profile, referenceHeight, referenceHeight / 2, null,
      reference?.profile?.anatomy?.portraitScale, reference?.profile?.anatomy?.portraitVerticalPlacementRatio
    ));
    if (!reference || referenceReach == null) return null;
    const refRigY = resolveRigScaleY('mao-ao', 'male');
    const refRigX = validScale(window.HobunjiCharacterRigScale?.scaleFor?.('mao-ao', 'male')?.x) ?? 1;
    const refGap = Math.hypot(
      (reference.left.x - reference.right.x) * refRigX,
      (reference.left.y - reference.right.y) * refRigY,
      (reference.left.z - reference.right.z) * refRigX
    );
    const referenceArmLength = renderedArmReach(referenceReach, {
      speciesId: 'mao-ao', gender: 'male', modelHeight: referenceHeight,
      floorY: 0, baseY: referenceHeight / 2,
      portraitScaleMultiplier: reference?.profile?.anatomy?.portraitScale,
      portraitVerticalPlacementRatio: reference?.profile?.anatomy?.portraitVerticalPlacementRatio,
    }, reference.profile, refRigX, refRigY); // Reference must undergo the exact same 3D arm projection.
    return referenceArmLength + refGap / 2;
  }

  function shoulderOrbitGeometry(options = {}, frame = shoulderOrbitFrame(options)) {
    if (!frame) return null;
    const { midX, midY, midZ, rigX, rigY } = frame;
    const yaw = Number(options.yawRad) || 0, cos = Math.cos(yaw), sin = Math.sin(yaw);
    const cx = Number(options.cx) || 0, cz = Number(options.cz) || 0, floorY = Number(options.floorY) || 0;
    const shift = orbitShift(options, orbitShiftScratch); // The finished 3D center follows the spine; do not shift the posed tool a second time.
    const unshiftedX = cx + (midX * cos + midZ * sin) * rigX;
    const unshiftedZ = cz + (-midX * sin + midZ * cos) * rigX;
    const center = {
      x: unshiftedX + shift.x,
      y: floorY + midY * rigY + shift.y,
      z: unshiftedZ + shift.z,
    }; // Actual final sphere centre, including the hunched shoulders.
    const rawCenter = {
      x: unshiftedX,
      y: floorY + midY,
      z: unshiftedZ,
    }; // X/Z input hand bases are already rig-scaled; input Y is still unscaled.
    return {
      center, rawCenter, diameter: frame.diameter, radius: frame.diameter / 2,
      shoulderGap: frame.shoulderGap, finalArmLength: frame.finalArmLength, referenceRadius: frame.referenceRadius,
      scale: frame.scale,
    };
  }

  const POSE_FRAME_CACHE_MS = 1000;
  const POSE_FRAME_KEYS = ['speciesId', 'gender', 'armLength', 'rigScaleY', 'rigScaleX', 'modelHeight', 'portraitScaleMultiplier', 'portraitVerticalPlacementRatio', 'poseOrbitScale', 'gripAvatar'];
  function sameInput(a, b) {
    return Object.is(a, b) || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a))); // Object.is: an absent orbit scale arrives as NaN.
  }
  // The reference radius for cached callers: shared by every character, refreshed on the same window.
  let referenceRadiusAt = -Infinity, referenceRadiusValue = null;
  function sharedReferenceRadius() {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - referenceRadiusAt >= POSE_FRAME_CACHE_MS) { referenceRadiusValue = referenceOrbitRadius(); referenceRadiusAt = now; }
    return referenceRadiusValue;
  }
  // Fills cache with { orbit, axes, metrics, heightRatio } for these options, reusing it while still valid.
  function cachedPoseFrame(cache, options, rawHandY, normalized = false) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let valid = cache.inputs && cache.normalized === normalized && now - cache.at < POSE_FRAME_CACHE_MS && sameInput(cache.rawHandY, rawHandY);
    for (let i = 0; valid && i < POSE_FRAME_KEYS.length; i++) valid = sameInput(cache.inputs[i], options[POSE_FRAME_KEYS[i]]);
    if (valid) return cache;
    const inputs = cache.inputs ||= [];
    for (let i = 0; i < POSE_FRAME_KEYS.length; i++) inputs[i] = options[POSE_FRAME_KEYS[i]];
    cache.rawHandY = rawHandY;
    cache.at = now;
    cache.normalized = normalized; // Do not reuse a legacy reference-dependent frame for a normalized pose (or vice versa).
    cache.orbit = shoulderOrbitFrame(options, normalized ? null : sharedReferenceRadius);
    if (!normalized) {
      cache.axes = axesForPose(options.poseOrbitScale, options.armLength);
      cache.metrics = heightMetrics(options.speciesId, options.gender, options.modelHeight, options.rigScaleY);
      cache.heightRatio = cache.metrics.heightRatio;
    }
    return cache;
  }

  // Applies the complete weapon-position mapping. baseY is the UNSCALED
  // floor-relative hand/tool anchor produced by PNGPlaneAvatar. That anchor
  // already includes portrait scale, vertical placement, and real opaque-art
  // grounding. The rigger's whole-body Y scale is applied around floorY, then
  // authored pose displacement from that hand anchor is mapped by the ratio
  // of the character's real height to the canonical Mao'ao-male height. The
  // orbit uses the midpoint of the two shoulder targets and a sphere radius
  // of final arm reach plus half the shoulder gap. The old centroid/axes are
  // retained for assets missing an attachment-rig shoulder pair.
  //
  // cache (optional): one plain object per character for callers that place a
  // weapon every frame (bandits, NPC held equipment, the player). The facing- and position-independent part
  // (shoulder sphere, rig scales, height metrics) is rebuilt only when the
  // character's inputs change or POSE_FRAME_CACHE_MS has passed, so live config
  // edits (rig author, orbit scales) still reach a fighter within that time.
  // Callers that run once after an edit (editors, previews) pass no cache.
  function transformPosePoint(point, options = {}, cache = null) {
    if (!point) return point;
    if(cache)cache.gripPercentActive=false;
    if(!options.gripPose)clearGripProjection(options.gripHolderPosition||point);
    if(options.gripPose && projectGripPose(point,options,cache))return point;
    const x = Number(point.x), y = Number(point.y), z = Number(point.z);
    const cx = Number(options.cx) || 0, cz = Number(options.cz) || 0;
    const floorY = Number(options.floorY) || 0, baseY = Number(options.baseY);
    if (![x, y, z, cx, cz, floorY, baseY].every(Number.isFinite)) return point;
    const frame = cache ? cachedPoseFrame(cache, options, baseY - floorY) : null;
    const orbit = shoulderOrbitGeometry(options, frame ? frame.orbit : shoulderOrbitFrame(options)); // Geometry-led sphere replaces authored scale when both shoulders exist.
    if (orbit) {
      const factor = orbit.scale, center = orbit.center, source = orbit.rawCenter;
      const nx = center.x + (x - source.x) * factor;
      const ny = center.y + (y - source.y) * factor;
      const nz = center.z + (z - source.z) * factor;
      if (typeof point.set === 'function') point.set(nx, ny, nz);
      else { point.x = nx; point.y = ny; point.z = nz; }
      return point;
    }
    // Missing/incomplete shoulders: preserve the older config and height mapper.
    const shift = orbitShift(options, orbitShiftScratch);
    const cy = Number.isFinite(options.cy) ? options.cy : baseY;
    const axes = frame ? frame.axes : axesForPose(options.poseOrbitScale, options.armLength);
    const metrics = frame ? frame.metrics : heightMetrics(options.speciesId, options.gender, options.modelHeight, options.rigScaleY);
    const scaledBaseY = floorY + (baseY - floorY) * metrics.rigScaleY;
    const [dx, dz] = scaleHorizontal(x - cx, z - cz, axes.x, axes.z, options.yawRad);
    const scaledCentroidY = scaledBaseY + (cy - baseY) * metrics.heightRatio;
    const nextY = scaledCentroidY + shift.y + (y - cy) * metrics.heightRatio * axes.y;
    if (typeof point.set === 'function') point.set(cx + dx + shift.x, nextY, cz + dz + shift.z);
    else { point.x = cx + dx + shift.x; point.y = nextY; point.z = cz + dz + shift.z; }
    return point;
  }

  function untransformPosePoint(point, options = {}) {
    if (!point) return point;
    const x = Number(point.x), y = Number(point.y), z = Number(point.z);
    const cx = Number(options.cx) || 0, cz = Number(options.cz) || 0;
    const floorY = Number(options.floorY) || 0, baseY = Number(options.baseY);
    if (![x, y, z, cx, cz, floorY, baseY].every(Number.isFinite)) return point;
    const orbit = shoulderOrbitGeometry(options); // Inverts the same measured sphere used by gameplay/editor.
    if (orbit) {
      const factor = orbit.scale, center = orbit.center, source = orbit.rawCenter;
      const nx = source.x + (x - center.x) / factor;
      const ny = source.y + (y - center.y) / factor;
      const nz = source.z + (z - center.z) / factor;
      if (typeof point.set === 'function') point.set(nx, ny, nz);
      else { point.x = nx; point.y = ny; point.z = nz; }
      return point;
    }
    const shift = orbitShift(options, orbitShiftScratch); // Legacy fallback retains the original spine-relative inverse.
    const cy = Number.isFinite(options.cy) ? options.cy : baseY;
    const axes = axesForPose(options.poseOrbitScale, options.armLength);
    const metrics = heightMetrics(options.speciesId, options.gender, options.modelHeight, options.rigScaleY);
    if (!(axes.x > 0) || !(axes.y > 0) || !(axes.z > 0) || !(metrics.heightRatio > 0)) return point;
    const scaledBaseY = floorY + (baseY - floorY) * metrics.rigScaleY;
    const [dx, dz] = scaleHorizontal(x - cx - shift.x, z - cz - shift.z, 1 / axes.x, 1 / axes.z, options.yawRad);
    const scaledCentroidY = scaledBaseY + (cy - baseY) * metrics.heightRatio;
    const nextY = cy + (y - scaledCentroidY - shift.y) / (metrics.heightRatio * axes.y);
    if (typeof point.set === 'function') point.set(cx + dx, nextY, cz + dz);
    else { point.x = cx + dx; point.y = nextY; point.z = cz + dz; }
    return point;
  }


  // Signed Cartesian percentages of the measured shoulder-midpoint sphere.
  // Unlike the legacy transform, these never read the Mao'ao reference rig.
  // The caller may reuse an output point and its per-character pose cache.
  const ORBIT_PERCENT_SPACE = 'shoulder-orbit-percent.v1'; // Older holder-origin draft format.
  const GRIP_ORBIT_PERCENT_SPACE = 'shoulder-orbit-grip-percent.v1'; // The material primary grip is the weapon origin.
  function measuredOrbit(options = {}, cache = null) {
    const rawHandY = Number(options.baseY) - (Number(options.floorY) || 0);
    const frame = cache ? cachedPoseFrame(cache, options, rawHandY, true).orbit : shoulderOrbitFrame(options, null);
    return shoulderOrbitGeometry(options, frame);
  }
  function finitePoint(point) {
    return !!point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
  }
  function writePoint(out, x, y, z) {
    if (![x,y,z].every(Number.isFinite)) return null;
    const result = out || {}; // Optional destination avoids allocations in pose playback.
    if (typeof result.set === 'function') result.set(x,y,z);
    else { result.x=x; result.y=y; result.z=z; }
    return result;
  }
  function pointFromOrbitPercent(percent, options = {}, out = null, cache = null) {
    if (!finitePoint(percent)) return null;
    const orbit = measuredOrbit(options, cache);
    if (!orbit) return null; // No invented radius for an incomplete rig.
    const yaw = Number(options.yawRad) || 0, c = Math.cos(yaw), n = Math.sin(yaw);
    const unit = orbit.radius / 100; // Physical distance represented by one authored percent.
    return writePoint(out,
      orbit.center.x + (percent.x*c + percent.z*n)*unit,
      orbit.center.y + percent.y*unit,
      orbit.center.z + (-percent.x*n + percent.z*c)*unit);
  }
  function pointToOrbitPercent(point, options = {}, out = null, cache = null) {
    if (!finitePoint(point)) return null;
    const orbit = measuredOrbit(options, cache);
    if (!orbit) return null;
    const yaw = Number(options.yawRad) || 0, c = Math.cos(yaw), n = Math.sin(yaw);
    const dx = point.x-orbit.center.x, dz = point.z-orbit.center.z;
    const unit = 100/orbit.radius; // Inverse of the actual target orbit, not the legacy multiplier.
    return writePoint(out, (dx*c-dz*n)*unit, (point.y-orbit.center.y)*unit, (dx*n+dz*c)*unit);
  }

  // Capture the affine conversion of OLD hand-anchor offsets on a standing,
  // unrotated canonical male Mao'ao preview. The captured origin/radius are
  // migration provenance; normalized runtime placement never uses them.
  function captureLegacyOrbitCalibration(anchor, options = {}, primaryGrip = null) {
    if (!finitePoint(anchor) || (Number(options.yawRad)||0) !== 0 || options.orbitOffset != null) return null;
    const orbit = shoulderOrbitGeometry(options);
    if (!orbit || !(orbit.referenceRadius > 0)) return null;
    const unitsPerPercent = orbit.referenceRadius/100;
    if (primaryGrip !== null && !finitePoint(primaryGrip)) return null;
    return {
      space: primaryGrip === null ? ORBIT_PERCENT_SPACE : GRIP_ORBIT_PERCENT_SPACE,
      ...(primaryGrip === null ? {} : { primaryGrip:clone(primaryGrip), renderedUnitsPerPercent:orbit.radius/100 }),
      originPercent: {
        x:(anchor.x-orbit.rawCenter.x)/unitsPerPercent,
        y:(anchor.y-orbit.rawCenter.y)/unitsPerPercent,
        z:(anchor.z-orbit.rawCenter.z)/unitsPerPercent,
      },
      unitsPerPercent,
    };
  }
  // Only the canonical male Mao'ao can produce portable migration drafts.
  // Other preview rigs may use the same affine map for editing their live grip
  // in percentages while the legacy animation storage is still in place.
  function captureLegacyMaoCalibration(anchor, options = {}, primaryGrip = null) {
    if (normalizeSpeciesId(options.speciesId) !== 'mao-ao' || normalizeGender(options.gender) !== 'male') return null;
    return captureLegacyOrbitCalibration(anchor,options,primaryGrip);
  }
  function validCalibration(calibration) {
    return (calibration?.space === ORBIT_PERCENT_SPACE ||
      (calibration?.space === GRIP_ORBIT_PERCENT_SPACE && finitePoint(calibration.primaryGrip) &&
        Number.isFinite(calibration.renderedUnitsPerPercent) && calibration.renderedUnitsPerPercent > 0)) &&
      finitePoint(calibration.originPercent) && Number.isFinite(calibration.unitsPerPercent) && calibration.unitsPerPercent > 0;
  }
  // Rotate a holder-local material point in the same YXZ order as SharedAttackPose
  // (roll, then pitch, then yaw when applied to a vector). No THREE dependency.
  function rotatedGripForPose(grip, pose, scale = 1, out = null) {
    if (!finitePoint(grip) || !pose || !Number.isFinite(scale) || scale <= 0) return null;
    const pitch=Number(pose.pitch ?? 0)*Math.PI/180, yaw=Number(pose.yaw ?? 0)*Math.PI/180,
      roll=Number(pose.roll ?? 0)*Math.PI/180;
    if (![pitch,yaw,roll].every(Number.isFinite)) return null;
    const cr=Math.cos(roll), sr=Math.sin(roll), cp=Math.cos(pitch), sp=Math.sin(pitch), cy=Math.cos(yaw), sy=Math.sin(yaw);
    const x=grip.x*cr-grip.y*sr, y=grip.x*sr+grip.y*cr;
    const py=y*cp-grip.z*sp, pz=y*sp+grip.z*cp;
    return writePoint(out,(x*cy+pz*sy)*scale,py*scale,(-x*sy+pz*cy)*scale);
  }
  // Final grip-origin placement: pose percentages locate the hand's material
  // point; the holder is offset by the *fully scaled* rotated grip. Never
  // apply the legacy anchorScaleAtPoint compensation a second time.
  function holderFromGripOrbitPercent(percent, options, rotatedScaledGrip, out = null, cache = null) {
    if (!finitePoint(rotatedScaledGrip)) return null;
    const point=pointFromOrbitPercent(percent,options,out,cache);
    return point && writePoint(point,point.x-rotatedScaledGrip.x,point.y-rotatedScaledGrip.y,point.z-rotatedScaledGrip.z);
  }
  function gripOrbitPercentFromHolder(holderPoint, options, rotatedScaledGrip, out = null, cache = null) {
    if (!finitePoint(holderPoint) || !finitePoint(rotatedScaledGrip)) return null;
    const gripPoint=writePoint(out,holderPoint.x+rotatedScaledGrip.x,holderPoint.y+rotatedScaledGrip.y,holderPoint.z+rotatedScaledGrip.z);
    return pointToOrbitPercent(gripPoint,options,out,cache);
  }
  function migrationGripPercent(pose,calibration) {
    if (calibration.space !== GRIP_ORBIT_PERCENT_SPACE) return {x:0,y:0,z:0};
    // The old holder is already shifted by -(scale-1)*Q*g. Its visible
    // primary grip therefore lies at old mapped XYZ + Q*g, regardless of scale.
    return rotatedGripForPose(calibration.primaryGrip,pose,1/calibration.renderedUnitsPerPercent);
  }
  function legacyPoseToOrbitPercent(pose, calibration, out = null) {
    if (!finitePoint(pose) || !validCalibration(calibration)) return null;
    const origin = calibration.originPercent, unit = calibration.unitsPerPercent;
    const grip=migrationGripPercent(pose,calibration);
    if (!grip) return null;
    return writePoint(out, origin.x+pose.x/unit+grip.x, origin.y+pose.y/unit+grip.y, origin.z+pose.z/unit+grip.z);
  }
  function orbitPercentToLegacyPose(percent, calibration, out = null) {
    if (!finitePoint(percent) || !validCalibration(calibration)) return null;
    const origin = calibration.originPercent, unit = calibration.unitsPerPercent;
    const grip=migrationGripPercent(percent,calibration); // Uses the same authored orientation during reverse conversion.
    if (!grip) return null;
    return writePoint(out, (percent.x-origin.x-grip.x)*unit, (percent.y-origin.y-grip.y)*unit, (percent.z-origin.z-grip.z)*unit);
  }

  // Reauthor an endpoint, not an interpolated frame. Clamp independent axes
  // rather than projecting onto the surface of the sphere; angles and all
  // other authored channels remain unchanged. Return the original object
  // unchanged if no coordinate needs editing.
  const GRIP_PERCENT_MIN = -100, GRIP_PERCENT_MAX = 100;
  // Shared authoring control adapter: both editor panels change the same
  // underlying legacy record and keep the material grip fixed during rotation.
  function boundedGrip(value) {
    return Math.max(GRIP_PERCENT_MIN,Math.min(GRIP_PERCENT_MAX,value));
  }
  // Only the shipped Light height migrates. Custom heights stay editable.
  function authoredGripPercent(pose, calibration, out=null) {
    const percent=legacyPoseToOrbitPercent(pose,calibration,out); // Reuse playback scratch.
    if(!percent)return null;
    if(Number.isFinite(pose.gripYPercent))percent.y=boundedGrip(pose.gripYPercent);
    return percent;
  }
  function editGripPercentChannel(pose, calibration, channel, value) {
    if (!pose || !Number.isFinite(value) || !['x','y','z','pitch','yaw','roll'].includes(channel)) return null;
    const percent=authoredGripPercent(pose,calibration);
    if (!percent || calibration.space !== GRIP_ORBIT_PERCENT_SPACE) return null;
    const translation=['x','y','z'].includes(channel);
    const next=translation?{...pose,...percent,[channel]:Math.max(GRIP_PERCENT_MIN,Math.min(GRIP_PERCENT_MAX,value))}
      :{...pose,...percent,[channel]:value};
    const raw=orbitPercentToLegacyPose(next,calibration);
    if (!raw) return null;
    if(channel==='y' && Number.isFinite(pose.gripYPercent))return {...pose,y:raw.y,gripYPercent:next.y};
    return translation?{...pose,[channel]:raw[channel]}:{...pose,[channel]:value,...raw};
  }
  function clampAuthoredGripPose(pose, calibration, overrides = null) {
    if (pose?.headRelative || pose?.posteriorRelative || calibration?.space !== GRIP_ORBIT_PERCENT_SPACE) return null;
    const percent = authoredGripPercent(pose,calibration);
    if (!percent) return null;
    const target = {};
    const changedAxes = [];
    for (const axis of ['x','y','z']) {
      const requested = overrides?.[axis] ?? percent[axis];
      if (!Number.isFinite(requested)) return null;
      target[axis] = Math.max(GRIP_PERCENT_MIN,Math.min(GRIP_PERCENT_MAX,requested));
      if (Math.abs(target[axis]-percent[axis]) > 1e-9) changedAxes.push(axis);
    }
    if (!changedAxes.length) return {pose, percent:target, changedAxes};
    const raw=orbitPercentToLegacyPose({...pose,...target},calibration);
    if (!raw) return null;
    const result={...pose}; // Preserve exact authored in-range values, including other axes.
    for (const axis of changedAxes) result[axis]=raw[axis];
    return {pose:result,percent:target,changedAxes};
  }

  // Deliberately use a distinct draft kind: old runtime/template loaders must
  // not mistake a 100-percent position for 100 world units. Only holder XYZ
  // are converted; angles, scale, grip, elbows and mouth-relative data are not.

  // Canonical migration source. Capture the same unadorned 256px male Mao'ao
  // portrait used by the Attack Editor; never substitute the current actor's
  // scanned hand anchor. Reference calibration is shared, not per-character.
  const canonicalSourceUrl = typeof document !== 'undefined' ? document.currentScript?.src : null;
  let canonicalGripFrame = null, canonicalFramePromise = null, canonicalRetryAt = 0;
  let gripProfileOwner = null, unsubscribeGripProfiles = null;
  const canonicalCalibrations = new Map(), targetGrips = new Map();
  let gripGeneration = 0; // Invalidates endpoint caches after authored grip changes.
  function invalidateGripAuthoring() {
    canonicalCalibrations.clear(); targetGrips.clear(); gripGeneration++;
  }
  function setCanonicalGripFrame(frame) {
    if (!frame || ![frame.x,frame.y,frame.cy,frame.modelHeight,frame.armLength].every(Number.isFinite) ||
        !(frame.modelHeight > 0) || !(frame.armLength > 0)) return false;
    if (canonicalGripFrame && ['x','y','cy','modelHeight','armLength'].every(key=>canonicalGripFrame[key]===frame[key])) return true;
    canonicalGripFrame = Object.freeze({...frame}); invalidateGripAuthoring();
    return true;
  }
  async function measureCanonicalGripFrame() {
    const preview=window.NpcAvatarPreview, png=window.PNGPlaneAvatar;
    if (!preview?.buildProfileFromNpcExport || !preview?.renderProfileToCanvas || !png?.avatarPlacementRatioFor || !png?.avatarScaleMultiplierFor || typeof document==='undefined') return false;
    const speciesId='mao-ao', gender='male';
    const exported={schema:'npc_avatar_editor_export.v1',source:'attack-animation-editor default',appearance:{speciesId,gender,cosmetics:{}},equippedCosmetics:[],appliedDyes:{}};
    if(canonicalSourceUrl && typeof URL!=='undefined') await preview.ensurePortraitCosmetics?.({assetBase:new URL('../assets/',canonicalSourceUrl).href,configBase:new URL('../config/',canonicalSourceUrl).href});
    const profile=preview.buildProfileFromNpcExport(exported);
    if(!profile)return false;
    const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
    await preview.renderProfileToCanvas(canvas,profile);
    if(canonicalGripFrame)return true; // An exact editor measurement may have arrived during the load.
    const pixels=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,256,256).data;
    const cfg=window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar||{};
    const threshold=cfg.handAttachAlphaThreshold??8;
    let top=256,bottom=-1;
    for(let y=0;y<256;y++)for(let x=0;x<256;x++)if(pixels[(y*256+x)*4+3]>threshold){top=Math.min(top,y);bottom=Math.max(bottom,y);}
    if(bottom<0)return false;
    const row=Math.round((top+bottom)/2);let col=0;
    while(col<256&&pixels[(row*256+col)*4+3]<=threshold)col++;
    if(col===256)return false;
    const options={profile,speciesId,gender};
    const portraitScale=png.avatarScaleMultiplierFor(options), placement=png.avatarPlacementRatioFor(options);
    const h=(cfg.worldModelWidth??0.9)*portraitScale;
    const rigX=validScale(window.HobunjiCharacterRigScale?.scaleFor?.(speciesId,gender)?.x)??1;
    const y=h*(0.5+placement-bottom/256), x=h*(col/256-0.5)*rigX;
    const profileRig=window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.['mao-ao::male'];
    const armLength=window.HOBUNJI_ATTACHMENT_RIG_MATH?.characterArmLength?.(profileRig,h,y,null,portraitScale,placement);
    return setCanonicalGripFrame({x,y,cy:h*placement,modelHeight:h,armLength,poseOrbitScale:1});
  }
  function ensureCanonicalGripFrame() {
    if(canonicalGripFrame)return Promise.resolve(true);
    if(canonicalFramePromise)return canonicalFramePromise;
    if(typeof document==='undefined'||Date.now()<canonicalRetryAt||!window.NpcAvatarPreview||!window.PNGPlaneAvatar)return null;
    canonicalFramePromise=measureCanonicalGripFrame().catch(error=>{
      window.__farmLog?.('[grip-orbit] canonical portrait measurement failed: '+error.message,'warn');return false;
    }).then(ok=>{canonicalFramePromise=null;if(!ok)canonicalRetryAt=Date.now()+5000;return ok;});
    return canonicalFramePromise;
  }
  function gripApi() {
    const api=window.HobunjiHandToolGrips;
    if(api!==gripProfileOwner){
      unsubscribeGripProfiles?.();gripProfileOwner=api;
      unsubscribeGripProfiles=api?.subscribe?.(invalidateGripAuthoring)||null;
      invalidateGripAuthoring();
    }
    return api;
  }
  function resolvedGrip(toolKey,context,speciesId,gender,offhand=false) {
    const api=gripApi();
    if(!api||!toolKey)return null;
    const key=api.toolKeyFor?.(toolKey)||toolKey;
    const id=[key,context,speciesId,gender,offhand].join('|');
    if(targetGrips.has(id))return targetGrips.get(id);
    const identity={speciesId,gender};
    const point=offhand?api.offhandPrimaryGripForTool?.(key,context,identity)?.position:api.primaryGripHolderPointForTool?.(key,context,identity);
    if(!finitePoint(point))return null;
    const result=Object.freeze({x:point.x,y:point.y,z:point.z});
    targetGrips.set(id,result);return result;
  }
  function canonicalGripCalibrationFor(toolKey,context='melee',mirrorSign=1,offhand=false) {
    if(!canonicalGripFrame){ensureCanonicalGripFrame();return null;}
    const api=gripApi(), frame=canonicalGripFrame;
    if(!api||!toolKey)return null;
    const key=api.toolKeyFor?.(toolKey)||toolKey;
    const mirror=mirrorSign<0?-1:1, id=[key,context,mirror,offhand].join('|');
    if(canonicalCalibrations.has(id))return canonicalCalibrations.get(id);
    const grip=resolvedGrip(key,context,'mao-ao','male',offhand);
    if(!grip)return null;
    const anchor={x:frame.x*mirror*(offhand?-1:1),y:frame.y,z:0};
    const calibration=captureLegacyMaoCalibration(anchor,{cx:0,cy:frame.cy,cz:0,floorY:0,baseY:frame.y,
      speciesId:'mao-ao',gender:'male',modelHeight:frame.modelHeight,armLength:frame.armLength,poseOrbitScale:frame.poseOrbitScale},grip);
    if(calibration)canonicalCalibrations.set(id,calibration);
    return calibration;
  }
  const gripAngleScratch={}, gripPercentScratch={}, rotatedGripScratch={}; // Shared synchronous placement scratch; never retained by callers.
  function gripAngles(pose,out) {
    out.x=pose.x;out.y=pose.y;out.z=pose.z;out.gripYPercent=pose.gripYPercent;
    out.pitch=pose.pitch??(Number(pose.pitchRad)||0)*180/Math.PI;
    out.yaw=pose.yaw??(Number(pose.yawRad)||0)*180/Math.PI;
    out.roll=pose.roll??(Number(pose.rollRad)||0)*180/Math.PI;
    return out;
  }
  function canonicalPercentForPose(pose,toolKey,context='melee',mirrorBlend=1,offhand=false,out=null) {
    if(!pose||pose.headRelative||pose.posteriorRelative)return null;
    if(finitePoint(pose.gripPercent))return writePoint(out,pose.gripPercent.x,pose.gripPercent.y,pose.gripPercent.z);
    const calibration=canonicalGripCalibrationFor(toolKey,context,1,offhand);
    if(!calibration)return null;
    const p=authoredGripPercent(gripAngles(pose,gripAngleScratch),calibration,out);
    if(p)p.x+=(canonicalGripFrame.x*(offhand?-1:1))*(mirrorBlend-1)/calibration.unitsPerPercent;
    return p;
  }

  // Compile bounded, canonical grip keyframes once per authored pose set and
  // weapon. Sampling no longer moves a rotated holder's arbitrary origin.
  // Legacy position/angle channels remain available to collision/path math;
  // only the normalized grip coordinate drives the rendered placement.
  const gripPoseChannels=['x','y','z','pitch','yaw','roll'];
  const gripPhases=['neutral','windup','strike','returnNeutral'];
  function gripSourceUnchanged(cache,poses,styleNeutral,returnNeutral){
    const values=cache.sourceChannels||(cache.sourceChannels=[]);let i=0,same=true;
    for(const value of [poses.neutralMirrorSign,poses.returnNeutralMirrorSign,poses.headRelative]){
      if(!Object.is(values[i],value))same=false;values[i++]=value;
    }
    for(const phase of gripPhases){
      const p=phase==='returnNeutral'?(returnNeutral||poses.returnNeutral):poses[phase];
      if(!Object.is(values[i],p?.headRelative))same=false;
      values[i++]=p?.headRelative;
      if(!Object.is(values[i],p?.gripYPercent))same=false;
      values[i++]=p?.gripYPercent;
      for(const key of gripPoseChannels){
        const value=p?.[key]??poses.neutral?.[key]??styleNeutral?.[key]??0;
        if(!Object.is(values[i],value))same=false;values[i++]=value;
      }
      for(const key of ['x','y','z']){
        const value=p?.gripPercent?.[key];if(!Object.is(values[i],value))same=false;values[i++]=value;
      }
    }
    return same;
  }
  function compileGripKeyframes(poses,styleNeutral,options={}) {
    if(!poses||poses.headRelative||poses.neutral?.headRelative||poses.neutral?.posteriorRelative)return null;
    const tool=options.toolKey,context=options.context||'melee',sign=options.sign===-1?-1:1;
    const power=Number.isFinite(options.power)?options.power:1;
    const baseMirror=options.baseMirror??1,offhand=!!options.offhand;
    const calibration=canonicalGripCalibrationFor(tool,context,1,offhand);
    if(!calibration)return null;
    const merged={...styleNeutral,...poses.neutral};
    const hasMirror=poses.neutralMirrorSign!=null||poses.returnNeutralMirrorSign!=null;
    const result={}; // Four canonical endpoints including opposite-side recovery.
    for(const phase of ['neutral','windup','strike','returnNeutral']){
      const raw=phase==='returnNeutral'?(options.returnNeutral||poses.returnNeutral||merged):poses[phase]||merged;
      if(raw.headRelative||raw.posteriorRelative)return null;
      const endpoint={...raw};
      for(const key of gripPoseChannels){
        const neutral=Number(merged[key])||0, value=Number(raw[key]??neutral);
        if(!Number.isFinite(value))return null;
        const scaled=phase==='windup'||phase==='strike'?neutral+(value-neutral)*power:value;
        endpoint[key]=['x','yaw','roll'].includes(key)?scaled*sign:scaled;
      }
      const mirror=hasMirror?(phase==='neutral'?(poses.neutralMirrorSign===-1?-1:1):
        phase==='returnNeutral'?(poses.returnNeutralMirrorSign===-1?-1:1):sign):baseMirror;
      const percent=canonicalPercentForPose(endpoint,tool,context,mirror,offhand);
      if(!percent)return null;
      for(const axis of ['x','y','z']){
        if(finitePoint(raw.gripPercent)){
          const neutralPercent=result.neutral?.percent[axis]??0; // Already mirrored.
          const target=raw.gripPercent[axis]*(axis==='x'?sign:1);
          percent[axis]=phase==='windup'||phase==='strike'?neutralPercent+(target-neutralPercent)*power:target;
        }
        percent[axis]=boundedGrip(percent[axis]);
      }
      result[phase]={percent,raw:endpoint};
    }
    result.unitsPerPercent=calibration.unitsPerPercent;
    return result;
  }
  // Caller owns cache (one per live actor/editor) and output. No allocations
  // on unchanged keyframe sets; editor revisions explicitly invalidate cache.
  function sampleGripKeyframes(out,poses,styleNeutral,t,wf,sf,hf,sequence,options={},cache=null) {
    if(!out)return null;
    const previous=out.gripPercent;
    delete out.gripPercent; // Shared scratch samples must not leak across weapons/actors.
    if(!poses||out.headRelative||!window.SharedAttackPose?.sequencedPoseLerp)return null;
    const generation=gripGeneration;
    const unchanged=cache&&gripSourceUnchanged(cache,poses,styleNeutral,options.returnNeutral);
    let compiled=unchanged&&cache.source===poses&&cache.generation===generation&&
      cache.returnNeutral===options.returnNeutral&&cache.toolKey===options.toolKey&&cache.context===options.context&&
      cache.sign===options.sign&&cache.power===options.power&&cache.baseMirror===options.baseMirror&&
      cache.offhand===options.offhand&&cache.revision===options.revision?cache.compiled:null;
    if(!compiled){
      if(cache)cache.compiled=null; // A failed recompile must never revive the previous endpoints.
      compiled=compileGripKeyframes(poses,styleNeutral,options);
      if(!compiled)return null;
      if(cache)Object.assign(cache,{source:poses,generation:gripGeneration,returnNeutral:options.returnNeutral,compiled,
        toolKey:options.toolKey,context:options.context,sign:options.sign,power:options.power,
        baseMirror:options.baseMirror,offhand:options.offhand,revision:options.revision});
    }
    const {neutral,windup,strike,returnNeutral}=compiled;
    const lerp=window.SharedAttackPose.sequencedPoseLerp;
    const result=previous||{}; // The same three-number sample can be reused for the lifetime of the holder.
    for(const axis of ['x','y','z']){
      let value=lerp(sequence,t,wf,sf,hf,windup.percent[axis],strike.percent[axis],neutral.percent[axis],returnNeutral.percent[axis]);
      // Retain the authored strike-path curvature (the legacy sampler is the
      // path owner). The curved displacement is expressed in canonical units.
      if(poses.strike?.path&&sequence==='attack'&&t>wf&&t<sf&&Number.isFinite(out[axis])){
        const straight=lerp(sequence,t,wf,sf,hf,windup.raw[axis],strike.raw[axis],neutral.raw[axis],returnNeutral.raw[axis]);
        value+=(out[axis]-straight)/compiled.unitsPerPercent;
      }
      result[axis]=boundedGrip(value);
    }
    out.gripPercent=result;
    return result;
  }

  // The live placement consumes actual grip coordinates, not a species-specific
  // multiplier. Input angles are the holder-local angles BEFORE world yaw and
  // camera pitch. Existing scale-pivot and reticle rotation hooks remain owners
  // of their later transforms, so subtract the unscaled material grip here.
  // Positions identify individual holders, including actors sharing a weapon.
  // Retain only their latest successful projection for the independent hand.
  const holderFrames=new WeakMap();
  function clearGripProjection(holderPosition) {
    const frame=holderFrames.get(holderPosition);
    if(frame)frame.active=false;
  }
  const liveReachScratch = new WeakMap(); // Reuse two vectors per preview rig, not per rendered frame.
  function gripReachDebugFor(holderPosition) {
    const frame = holderFrames.get(holderPosition);
    if (!frame?.active || frame.generation !== gripGeneration) return null;
    return { primary: frame.reach, counterpart: frame.cache?.gripPercentActive ? frame.cache.gripReach : null };
  }

  // Clamp the material grip, NOT the holder's origin or an independent hand.
  // The percent envelope stays portable; the resolved translation respects
  // the owning arm. Measure in unscaled anatomical space, so unequal X/Y
  // character scaling cannot produce a longer diagonal arm.
  function constrainMaterialGrip(point, options, frame, orbit, side, debug) {
    if (debug) {
      debug.side = side;
      debug.requested = writePoint(debug.requested, point.x, point.y, point.z);
    }
    let distance, reach, source;
    const liveRig = options.gripRig;
    if (liveRig?.parent?.worldToLocal && liveRig.parent.localToWorld &&
        liveRig.shoulderPositionLocal && typeof point.clone==='function' &&
        (!options.gripSpace || (options.gripSpace.localToWorld && options.gripSpace.worldToLocal))) {
      let scratch = liveReachScratch.get(liveRig);
      if (!scratch) {
        scratch = { grip: point.clone(), shoulder: point.clone() };
        liveReachScratch.set(liveRig, scratch);
      }
      const liveReach = validScale(liveRig.armLengthForSide?.(side));
      const shoulder = liveRig.shoulderPositionLocal(side, scratch.shoulder);
      if (liveReach && finitePoint(shoulder)) {
        scratch.grip.copy(point);
        options.gripSpace?.localToWorld(scratch.grip);
        liveRig.parent.worldToLocal(scratch.grip);
        const dx = scratch.grip.x - shoulder.x, dy = scratch.grip.y - shoulder.y, dz = scratch.grip.z - shoulder.z;
        const length = Math.hypot(dx,dy,dz); // Reject transient invalid/singular parent transforms instead of poisoning holder coordinates.
        if (Number.isFinite(length)) {
          distance = length;
          reach = liveReach;
          source = 'live-hand-rig';
          if (distance > reach) {
            const ratio = reach / distance;
            scratch.grip.set(shoulder.x+dx*ratio, shoulder.y+dy*ratio, shoulder.z+dz*ratio);
            liveRig.parent.localToWorld(scratch.grip);
            options.gripSpace?.worldToLocal(scratch.grip);
            if (finitePoint(scratch.grip)) point.copy(scratch.grip);
            else source = null; // Profile-based reach remains a valid fallback.
          }
        }
      }
    }
    if (!source) {
      const anchor = frame[side];
      const yaw = Number(options.yawRad)||0, c=Math.cos(yaw), n=Math.sin(yaw);
      const ax=anchor.x-frame.midX, az=anchor.z-frame.midZ;
      const sx=orbit.center.x+(ax*c+az*n)*frame.rigX;
      const sy=orbit.center.y+(anchor.y-frame.midY)*frame.rigY;
      const sz=orbit.center.z+(-ax*n+az*c)*frame.rigX;
      const dx=point.x-sx,dy=point.y-sy,dz=point.z-sz;
      distance=Math.hypot((dx*c-dz*n)/frame.rigX,dy/frame.rigY,(dx*n+dz*c)/frame.rigX);
      reach=anchor.reach;
      source='attachment-profile';
      if(distance>reach){
        const ratio=reach/distance;
        writePoint(point,sx+dx*ratio,sy+dy*ratio,sz+dz*ratio);
      }
    }
    if(debug){
      debug.source=source;
      debug.armLength=reach;
      debug.requestedLength=distance;
      debug.resolvedLength=Math.min(distance,reach);
      debug.clamped=distance>reach;
      debug.resolved=writePoint(debug.resolved,point.x,point.y,point.z);
    }
  }

  function projectCounterpart(point,holderPosition,pose,offhand=true) {
    const frame=holderFrames.get(holderPosition); // World frame in play, rig frame in editor.
    if(!frame?.active || frame.generation!==gripGeneration || !pose || pose.headRelative || pose.posteriorRelative)return false;
    const options=Object.assign(frame.counterpart,frame.source); // Reused across hand updates.
    options.gripScale=1;
    options.gripTargetPose=null;
    options.gripMirrorBlend=1;
    options.gripPose=pose;
    options.gripOffhand=offhand;
    frame.cache.gripPercentActive=false;
    if(!projectGripPose(point,options,frame.cache))return false;
    frame.space?.localToWorld(point);
    return true;
  }
  // Posterior-relative ranged grips (crossbow, scatterbow) hang from the hip
  // instead of scaling a Mao'ao hand offset by arm reach, because the weapon
  // keeps its size on every body: a scaled-down offset drags a full-size stock
  // through a small torso. Channels, in the pose's own facing frame:
  //   x  world units sideways from the gripping hand's own shoulder (negative = away from the body on the right)
  //   y  fraction of the hip-to-shoulder height above the hip
  //   z  world units in front of the shoulder
  // The arm-reach limit still applies to the result. Only placement is
  // posterior-relative; aiming stays with the reticle frame of the caller.
  function isPosteriorGrip(pose,options) {
    return pose?.posteriorRelative===true && options.gripContext==='ranged';
  }
  const posteriorGripScratch={};
  function posteriorGripFrame(options,anatomy,orbit,offhand) {
    if(!Number.isFinite(anatomy.posteriorY))return null;
    const anchor=offhand?anatomy.left:anatomy.right;
    const f=posteriorGripScratch;
    f.x=(anchor.x-anatomy.midX)*anatomy.rigX; // Relative to the orbit centre, in facing axes.
    f.z=(anchor.z-anatomy.midZ)*anatomy.rigX;
    f.hipY=(Number(options.floorY)||0)+anatomy.posteriorY*anatomy.rigY;
    f.rise=orbit.center.y+(anchor.y-anatomy.midY)*anatomy.rigY-f.hipY;
    return Math.abs(f.rise)>1e-6?f:null;
  }
  function projectGripPose(point,options={},cache=null) {
    if(cache)cache.gripPercentActive=false;
    const owner=options.gripHolderPosition||point; // Actor-local key, never the shared projection scratch.
    if(!options.counterpart)clearGripProjection(owner);
    if(!point)return false;
    const pose=options.gripPose, key=options.gripToolKey;
    const posterior=isPosteriorGrip(pose,options);
    if(!pose||!key||pose.headRelative||(pose.posteriorRelative&&!posterior))return false;
    const context=options.gripContext||'melee',offhand=!!options.gripOffhand;
    const mirror=options.gripMirrorBlend??pose.mirrorBlend??1;
    const percent=posterior?null:canonicalPercentForPose(pose,key,context,mirror,offhand,gripPercentScratch);
    if(!percent&&!posterior)return false;
    if(percent){percent.x=boundedGrip(percent.x);percent.y=boundedGrip(percent.y);percent.z=boundedGrip(percent.z);}
    const grip=resolvedGrip(key,context,options.speciesId,options.gender,offhand);
    if(!grip)return false;
    const local=rotatedGripForPose(grip,gripAngles(options.gripTargetPose||pose,gripAngleScratch),options.gripScale??1,rotatedGripScratch);
    if(!local)return false;
    const yaw=Number(options.yawRad)||0,c=Math.cos(yaw),n=Math.sin(yaw),x=local.x,z=local.z;
    local.x=x*c+z*n;local.z=-x*n+z*c;
    const orbitCache=cache?(cache.gripOrbitFrame||={}):null;
    const rawHandY=Number(options.baseY)-(Number(options.floorY)||0);
    const anatomy=orbitCache?cachedPoseFrame(orbitCache,options,rawHandY,true).orbit:shoulderOrbitFrame(options,null);
    if(!anatomy)return false;
    const orbit=shoulderOrbitGeometry(options,anatomy);
    const unit=orbit.radius/100;
    if(posterior){
      const hip=posteriorGripFrame(options,anatomy,orbit,offhand);
      if(!hip)return false;
      const px=hip.x+(Number(pose.x)||0),pz=hip.z+(Number(pose.z)||0);
      if(!writePoint(point,orbit.center.x+px*c+pz*n,hip.hipY+(Number(pose.y)||0)*hip.rise,orbit.center.z-px*n+pz*c))return false;
    } else if(!writePoint(point,orbit.center.x+(percent.x*c+percent.z*n)*unit,
      orbit.center.y+percent.y*unit,orbit.center.z+(-percent.x*n+percent.z*c)*unit))return false;
    let ownerFrame=null; // One diagnostic record per holder; independent offhand samples use their own cache.
    if(!options.counterpart && owner?.isVector3){
      ownerFrame=holderFrames.get(owner);
      if(!ownerFrame){
        ownerFrame={counterpart:{counterpart:true},cache:{},reach:{}};
        holderFrames.set(owner,ownerFrame);
      }
    }
    const debug=cache?(cache.gripReach||={}):ownerFrame?.reach;
    constrainMaterialGrip(point,options,anatomy,orbit,offhand?'left':'right',debug);
    if(!writePoint(point,point.x-local.x,point.y-local.y,point.z-local.z))return false;
    if(cache)cache.gripPercentActive=true;
    if(ownerFrame){
      ownerFrame.active=true;
      ownerFrame.generation=gripGeneration;
      ownerFrame.space=options.gripSpace;
      ownerFrame.source=options;
      ownerFrame.reach=debug;
      // A previous counterpart must not be shown as the current pose.
      ownerFrame.cache.gripPercentActive=false;
    }
    return true;
  }
  // Editor gizmo inversion returns canonical raw channels for compatibility
  // with the existing path/timing/undo code; the stored percent export is the
  // same point independent of which species is being previewed.
  function readCanonicalGripPose(point,pose,options,out=null) {
    const posterior=isPosteriorGrip(options.gripPose,options);
    if(!pose||pose.headRelative||(pose.posteriorRelative&&!posterior))return null;
    const context=options.gripContext||'melee',offhand=!!options.gripOffhand;
    if(posterior){ // Exact inverse of the hip placement (before the reach limit, which has none).
      const grip=resolvedGrip(options.gripToolKey,context,options.speciesId,options.gender,offhand);
      const anatomy=grip&&shoulderOrbitFrame(options,null);
      const orbit=anatomy&&shoulderOrbitGeometry(options,anatomy);
      const hip=orbit&&posteriorGripFrame(options,anatomy,orbit,offhand);
      const local=hip&&rotatedGripForPose(grip,gripAngles(pose,gripAngleScratch),options.gripScale??1,rotatedGripScratch);
      if(!local)return null;
      const yaw=Number(options.yawRad)||0,c=Math.cos(yaw),n=Math.sin(yaw);
      const dx=point.x-orbit.center.x,dz=point.z-orbit.center.z;
      return writePoint(out,dx*c-dz*n+local.x-hip.x,(point.y+local.y-hip.hipY)/hip.rise,dx*n+dz*c+local.z-hip.z);
    }
    const calibration=canonicalGripCalibrationFor(options.gripToolKey,context,options.gripMirrorBlend??1,offhand);
    const grip=resolvedGrip(options.gripToolKey,context,options.speciesId,options.gender,offhand);
    if(!calibration||!grip)return null;
    const angles=gripAngles(pose,gripAngleScratch);
    const local=rotatedGripForPose(grip,angles,options.gripScale??1,rotatedGripScratch);
    if(!local)return null;
    const yaw=Number(options.yawRad)||0,c=Math.cos(yaw),n=Math.sin(yaw),x=local.x,z=local.z;
    local.x=x*c+z*n;local.z=-x*n+z*c;
    const percent=gripOrbitPercentFromHolder(point,options,local,gripPercentScratch);
    if(!percent)return null;
    angles.x=boundedGrip(percent.x);angles.y=boundedGrip(percent.y);angles.z=boundedGrip(percent.z);
    return orbitPercentToLegacyPose(angles,calibration,out);
  }

  const LEGACY_ANIMATION_KINDS = new Set(['hobunji_attack_animation','hobunji_held_action_animation']);
  function migrateLegacyAnimation(animation, calibration, { reauthorBounds = false, forceLightY = true } = {}) {
    if (!validCalibration(calibration) || !animation || animation.translationSpace ||
        !LEGACY_ANIMATION_KINDS.has(animation.kind) || (animation.version ?? 1) !== 1 ||
        animation.headRelative || animation.posteriorRelative || animation.poses?.neutral?.headRelative) return null;
    const poses = {};
    // Explicit authoring migration (rather than lossless compatibility import)
    // emits bounded grip coordinates suitable for the new animation format.
    const overrides = forceLightY && animation.actionId === 'light_idle' ? {y:-100} : null;
    const convert = pose => reauthorBounds
      ? clampAuthoredGripPose(pose,calibration,overrides)?.percent
      : legacyPoseToOrbitPercent(pose,calibration);
    for (const [phase, pose] of Object.entries(animation.poses || {})) {
      if (pose?.headRelative || pose?.posteriorRelative) return null;
      const percent = convert(pose);
      if (!percent) return null; // Require fully resolved channels, not sparse legacy templates.
      poses[phase] = { ...clone(pose), ...percent };
      if(reauthorBounds)delete poses[phase].gripYPercent;
    }
    if (!poses.neutral || !poses.windup || !poses.strike) return null;
    const gripOrigin=calibration.space === GRIP_ORBIT_PERCENT_SPACE;
    const draft = { ...clone(animation), version:gripOrigin?3:2, kind:'hobunji_orbit_percent_animation',
      sourceKind:animation.kind, sourceVersion:animation.version ?? 1,
      translationSpace:calibration.space, migrationCalibration:clone(calibration), poses };
    if (animation.returnNeutral != null) {
      const percent = !animation.returnNeutral.headRelative && convert(animation.returnNeutral);
      if (!percent) return null;
      draft.returnNeutral = { ...clone(animation.returnNeutral), ...percent };
      if(reauthorBounds)delete draft.returnNeutral.gripYPercent;
    }
    return draft;
  }
  function restoreLegacyAnimation(animation) {
    if (animation?.kind !== 'hobunji_orbit_percent_animation' ||
        !LEGACY_ANIMATION_KINDS.has(animation.sourceKind) || animation.sourceVersion !== 1 ||
        !validCalibration(animation.migrationCalibration) || animation.translationSpace !== animation.migrationCalibration.space ||
        animation.version !== (animation.translationSpace === GRIP_ORBIT_PERCENT_SPACE ? 3 : 2)) return null;
    const poses = {};
    for (const [phase, pose] of Object.entries(animation.poses || {})) {
      if (pose?.headRelative || pose?.posteriorRelative) return null;
      const raw = orbitPercentToLegacyPose(pose, animation.migrationCalibration);
      if (!raw) return null;
      poses[phase] = { ...clone(pose), ...raw };
    }
    if (!poses.neutral || !poses.windup || !poses.strike || animation.headRelative || animation.posteriorRelative) return null;
    const { sourceKind, sourceVersion, migrationCalibration, translationSpace, ...rest } = animation;
    const legacy = { ...clone(rest), kind:sourceKind, version:sourceVersion, poses };
    if (rest.returnNeutral != null) {
      const raw = !rest.returnNeutral.headRelative && orbitPercentToLegacyPose(rest.returnNeutral,migrationCalibration);
      if (!raw) return null;
      legacy.returnNeutral = { ...clone(rest.returnNeutral), ...raw };
    }
    return legacy;
  }

  function repoConfigUrl() {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return CONFIG_PATH;
    const scriptUrl = document.currentScript?.src || '';
    try { return new URL('../' + CONFIG_PATH, scriptUrl).href; } catch { return CONFIG_PATH; }
  }
  let loadGeneration = 0; // Used to prevent an older repo fetch from overwriting a newer LocalDB-selected source.
  let readyPromise = Promise.resolve(getConfig()); // Always points at the newest selected-source load for callers that await .ready.

  async function loadConfig() {
    const generation = ++loadGeneration; // Identifies this request so only the newest source selection may publish its result.
    try {
      const loaded = window.LocalDBOverrides?.loadDatabase
        ? await window.LocalDBOverrides.loadDatabase(CONFIG_ID)
        : (typeof window.fetch === 'function'
          ? await window.fetch(repoConfigUrl()).then(resp => {
              if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
              return resp.json();
            })
          : null);
      if (loaded && generation === loadGeneration) replaceConfig(loaded);
    } catch (error) {
      if (generation === loadGeneration) {
        console.warn?.('[species-pose-scale] Could not load authored orbit scales; using legacy-compatible defaults.', error);
      }
    }
    return getConfig();
  }
  function reloadFromDatabaseSource() {
    readyPromise = loadConfig();
    return readyPromise;
  }
  readyPromise = loadConfig();

  window.HobunjiSpeciesPoseScale = Object.freeze({
    CONFIG_ID,
    CONFIG_PATH,
    MAO_AO_ARM_LENGTH,
    get ready() { return readyPromise; },
    reloadFromDatabaseSource,
    scaleForArmLength, // Compatibility/debug only; new pose consumers should use explicit poseOrbitScale.
    scaleForPose,
    axesForPose,
    axesFromValue,
    resolveScale,
    resolveAxes,
    resolveAuthored,
    resolveRigScaleY,
    portraitModelHeightFor,
    shoulderTargetsFor, // Authored left/right shoulder points; the Kurraya hangs from these.
    heightMetrics,
    shoulderOrbitGeometry, // Shared rig-derived sphere geometry for gameplay and editor diagnostics.
    ORBIT_PERCENT_SPACE,
    GRIP_ORBIT_PERCENT_SPACE,
    rotatedGripForPose,
    holderFromGripOrbitPercent,
    gripOrbitPercentFromHolder,
    clampAuthoredGripPose,
    editGripPercentChannel,
    GRIP_PERCENT_MIN,
    GRIP_PERCENT_MAX,
    measuredOrbit,
    pointFromOrbitPercent,
    pointToOrbitPercent,
    captureLegacyMaoCalibration,
    captureLegacyOrbitCalibration,
    legacyPoseToOrbitPercent,
    orbitPercentToLegacyPose,
    migrateLegacyAnimation,
    restoreLegacyAnimation,
    setCanonicalGripFrame,
    ensureCanonicalGripFrame,
    canonicalGripCalibrationFor,
    canonicalPercentForPose,
    compileGripKeyframes,
    sampleGripKeyframes,
    projectGripPose,
    projectCounterpart,
    clearGripProjection, // Invalidate independent grip state when a head-relative action bypasses projection.
    gripReachDebugFor, // Mobile/editor diagnostics: requested vs resolved anatomical reach.
    readCanonicalGripPose,
    get gripAuthoringGeneration(){return gripGeneration;},
    get canonicalGripReady(){return !!canonicalGripFrame;},
    get canonicalGripFrame(){return canonicalGripFrame;},
    setScale,
    replaceConfig,
    getConfig,
    subscribe,
    scalePointAroundCentroid,
    unscalePointAroundCentroid,
    transformPosePoint,
    untransformPosePoint,
  });
})();
